# Zendio Firefox 兼容性指南

## 📋 概述

本文档详细说明了 Zendio 项目对 Firefox 浏览器的兼容性支持，包括实现方案、使用方法和注意事项。

## 🔧 技术实现

### 1. 平台适配架构

Zendio 采用平台适配层模式，为不同浏览器提供统一的 API 接口：

```
src/platform/
├── chrome/          # Chrome 平台实现
├── firefox/         # Firefox 平台实现
├── interfaces/      # 统一接口定义
├── services.ts      # 平台服务配置
└── types.ts         # 类型定义
```

### 2. 主要差异处理

#### Manifest 文件差异

| 特性       | Chrome           | Firefox                                   |
| ---------- | ---------------- | ----------------------------------------- |
| Background | `service_worker` | `scripts` fallback for AMO MV3 validation |
| Action API | `action`         | `browserAction` (旧版)                    |
| 扩展 ID    | 自动生成         | 需要在 `browser_specific_settings` 中指定 |

#### API 差异

| API           | Chrome             | Firefox                             |
| ------------- | ------------------ | ----------------------------------- |
| 全局对象      | `chrome.*`         | `browser.*`                         |
| Promise 支持  | 需要 polyfill      | 原生支持                            |
| Scripting API | `chrome.scripting` | `browser.tabs.executeScript` (回退) |

> ℹ️ 0.2.0 的 Firefox release manifest 使用 `background.scripts`，避免 AMO
> 对 MV3 `background.service_worker` fallback 的阻断错误。Firefox manifest 同步声明
> `browser_specific_settings.gecko.data_collection_permissions`，并将桌面与 Android
> `strict_min_version` 设为 `142.0`。仓库内静态 manifest 契约会在创建 XPI 前验证这些
> 字段。本地 `addons-linter 10.10.0` 在 XPI 创建前对相同最终 dist 执行 bounded
> self-hosted lint；AMO upload validation 仍是商店提交阶段的独立权威校验。

#### Messaging 监听器契约

Chrome 与 Firefox 平台适配器使用同一套消息监听语义：

- 同步返回 `undefined` 表示当前监听器不响应，后续监听器仍可提供结果；异步
  `undefined` 已经占用响应通道，因此统一归一化为 JSON 安全的 `null`。
- 同步抛出和异步拒绝都只发送固定标记
  `{ __zendioTransportError: { code: 'MESSAGE_LISTENER_FAILED' } }`。标记不包含异常文本、
  堆栈、`cause`、原始拒绝值或用户数据。
- `send` 与 `sendToTab` 仅把上述精确标记转换为
  `MessageListenerInvocationError`；普通业务结果（包括 `{ error: string }`）保持成功结果，
  浏览器原生发送错误保持原始拒绝。
- Firefox 监听器直接返回原生 Promise，不组合 `sendResponse` 与 `return true`；Chrome
  继续使用回调和布尔 keepalive，并发送同一个归一化结果。
- 发送者字段只映射浏览器实际提供的 `id`、tab/window/frame ID、直接 URL 或
  `tab.url`。只有原生发送者确实提供 `origin` 时才复制该字段，不从 URL 推导安全源。
- 注销函数只移除注册时的精确包装监听器一次。注销前已经开始的异步响应仍会完成，
  但不会遗留新的监听器。

### 3. 浏览器检测

```typescript
import { detectBrowser, isFirefox } from '../shared/utils/browserDetection';

const browser = detectBrowser(); // 'firefox' | 'chrome' | 'edge' | ...
const isFF = isFirefox(); // boolean
```

## 🚀 构建和开发

### 开发环境

```bash
# Firefox 开发模式
npm run dev:firefox

# Firefox 构建
npm run build:firefox

# Firefox 快速构建（跳过检查）
npm run build:firefox:fast
```

### 安装测试

1. **Firefox 开发版安装**：

   ```bash
   # 构建 Firefox 版本
   npm run build:firefox

   # 打开 Firefox
   # 访问 about:debugging#/runtime/this-firefox
   # 点击 "临时载入附加组件"
   # 选择 build/dist/manifest.json
   ```

2. **Firefox 正式版安装**：
   - 需要签名的 .xpi 文件
   - 或使用 Firefox Developer Edition / Nightly

## 📦 打包与受保护发布

### 本地打包

```bash
# 构建 Firefox 版本并生成未签名 XPI
npm run package:firefox

# 对已生成的 isolated Firefox dist 单独运行同一个 bounded linter
npm run lint:firefox:addons
```

- 输出：`<扩展名>-v<版本号>.xpi`，位于仓库根目录，可用于开发者模式临时加载。
- 脚本会自动复制许可证文件，并复用 `manifest.firefox.json`。

### Mozilla AMO 受保护发布

本地脚本只构建、打包和验证无凭据工件。正式发布唯一入口是
`.github/workflows/release-firefox-amo.yml`：tag 事件固定使用 `listed`；手动事件必须提供
当前 `main` 的 exact `expected_sha`，并显式选择 `listed` 或 `unlisted`。

工作流先在无 Environment、无商店凭据的 `prepare` job 中完成同 SHA 的 CI provenance、
public GA config、isolated Firefox build、portable manifest、pinned geckodriver、exact-XPI smoke 和 immutable artifact
上传。受保护的 `submit` job 通过 `firefox-amo-release` Environment 审批后，在新 runner 上
重新安装锁定依赖，按 exact artifact ID/digest 下载并验证相同工件，再执行 fresh main/CI
reauthorization。AMO 凭据只在最后一个 `firefox-submit-v1` mutation step 可见，并由仓库自有的
AMO API v5 adapter 使用；prepare、verify 和 smoke 均不接收这些凭据。

- `listed` 使用零审核等待，成功意味着 AMO 已接受并进入审核流程。
- `unlisted` 使用有界等待，并要求唯一下载的 signed XPI 通过重新审计。
- upload、version submit 或 source patch 任一 mutation 开始后出现超时、连接丢失或未知响应，
  结果一律是 `unknown-submission-state`，不得 rerun job 或重试 CLI。owner 必须先在 AMO
  后台核对 exact add-on ID/version/channel，并记录 recovery decision。
- 只有 durable state 明确证明 mutation call count 为零的 pre-mutation failure，才允许通过新的、
  再次审批的手动 workflow run 重试；GitHub 的 Re-run jobs 永远不具备发布资格。
- Environment 只保存 AMO store credentials 和 reviewer policy；三项 `ZENDIO_GA_*` public
  build values 来自冻结的 repository/organization Variables。
- 已保存的 upload UUID 继续使用兼容路径 `store-state/firefox/web-ext-upload/upload-uuid.json`；
  这个目录名是历史状态格式，不表示运行时仍依赖 `web-ext`。

## 🎨 样式适配

### Firefox 特定样式

```css
/* Firefox 特定样式 */
.is-firefox {
  -moz-osx-font-smoothing: grayscale;
  scrollbar-width: thin;
}

.is-firefox-mobile {
  font-size: 18px;
}
```

### 样式加载

Firefox 特定样式会自动加载：

```typescript
// 自动添加浏览器类到 HTML
addBrowserClassToHtml(); // 添加 .is-firefox 类
```

## 🧪 测试

### 开发构建验证

构建沿用本地依赖安装时的 `ZENDIO_LOCAL_ATTEMPT_ROOT`（其中包含经过验证的空 npm 配置），或 CI 已绑定的配置；无需发布授权或干净提交。

在修改中的工作树执行 `node scripts/run-bounded-command.mjs --profile npm-script-build-v1 -- build:firefox`，
由生产构建执行完整 quality 后生成 Firefox 产物。若本轮已有外层 quality，使用同一 profile 的
`build:firefox:isolated` 可写入固定 `build/dist-firefox`，避免覆盖 Chromium 测试产物。
这些本地构建不授予发布资格；发布验收继续使用以下独立流程。

### 本地发布工件验证

普通 `package:firefox:isolated` 输出不能直接当作发布证据。以下本地合成配置验收始终是
`standalone-unproven`，不具备发布资格。`FIREFOX_ATTEMPT_ROOT` 指向既有 owner 已初始化的
私有 attempt；调用环境必须绑定该 attempt 的空 npm configs 与已验证 Firefox 输入，详见下文。
各步骤复用固定 command profiles，构建和临时输出都留在该 attempt 内：

```bash
node scripts/run-bounded-command.mjs --profile isolated-build-v1 -- \
  --run-isolated-build --config-mode standalone-synthetic --browser firefox \
  --dist-dir "$FIREFOX_ATTEMPT_ROOT/build/dist-firefox" \
  --temp-dir "$FIREFOX_ATTEMPT_ROOT/build/tmp-firefox"

node scripts/run-bounded-command.mjs --profile firefox-prepare-v1 -- \
  --config-mode standalone-synthetic \
  --transport-mode local-private-v1 \
  --attempt-root "$FIREFOX_ATTEMPT_ROOT" \
  --dist-dir "$FIREFOX_ATTEMPT_ROOT/build/dist-firefox" \
  --release-dir "$FIREFOX_ATTEMPT_ROOT/release" \
  --result-json "$FIREFOX_ATTEMPT_ROOT/prepare-result.json"

node scripts/run-bounded-command.mjs --profile firefox-verify-v1 -- \
  --manifest "$FIREFOX_ATTEMPT_ROOT/release/manifest.json" \
  --transport-mode local-private-v1

node scripts/run-bounded-command.mjs \
  --profile firefox-geckodriver-provision-v1 -- \
  --output-dir "$FIREFOX_ATTEMPT_ROOT/geckodriver"

node scripts/run-bounded-command.mjs \
  --profile firefox-smoke-v1 -- \
  --manifest "$FIREFOX_ATTEMPT_ROOT/release/manifest.json" \
  --transport-mode local-private-v1 \
  --result-json "$FIREFOX_ATTEMPT_ROOT/firefox-smoke-result.json"
```

`firefox-smoke-v1` 默认执行固定 `save-retry-v1` 保存回归；保留显式 `--scenario save-retry-v1` 参数与旧调用兼容，省略参数也不能跳过保存验证。其他场景名和重复参数会被拒绝，仍要求相同的 verified XPI、private attempt、browser 和 geckodriver 绑定。

该场景从已安装扩展的真实 Options 控件设置测试目的地，再由普通网页的 content loader 自动启动 Reader。首篇保存收到一次 HTTP 500 后，UI 高亮、同一持久化草稿和 `unknown` 保存记录必须保留，并显示面板内的恢复操作。再次点击普通“完成”不得发起写入；明确点击“已核对，重新保存”后才重试，第二篇含不同正文的文章也必须正常保存。接收端先把请求正文写入当前 attempt 的 `firefox-save-output/save-1.md` 和 `save-2.md`，再返回 HTTP 200。门槛读取这两个文件的完整内容，检查没有复用另一篇正文、拒绝/成功写入次数分别为 1/2，并在 smoke result 中保留文件字节数及 SHA-256。任一内容启动、保存、草稿或文件校验失败都会让命令失败，不能发布成功的 smoke result。

失败保留检查以保存前已确认持久化的初始草稿为前提：直接匹配当前页面的 active Reader 记录、完整高亮正文、同一 key/draftId 和不倒退的 revision，不能靠 index、receipt 或其他页面中出现的相同文本通过。支持提示弹窗仅在出现时关闭，恢复验收不依赖附属通知。条件轮询和轮询睡眠均受原有 smoke deadline 的取消边界约束；即使文件数量条件短路、没有发出 WebDriver 请求，超时后也必须停止轮询并完成原有浏览器/profile 清理。

保存目的地是隔离的 loopback REST fixture（result 中明确标为 `loopback-rest-fixture`），使用固定合成 key，无需真实 Obsidian 凭据。它证明 Firefox XPI 的内容入口、配置、Reader、后台保存链路和实际 Markdown 请求内容，不证明用户的 Obsidian 插件、HTTPS 证书或原生目录授权；后者仍需在明确的用户环境中单独验收。`test:e2e:browser:firefox` 的 YAML 页面检查也不能代替 exact-XPI 保存验收。

CI 的 `browser-firefox` job 同时运行 YAML 页面检查与 exact-XPI 保存验收：复用现有 host dependencies、锁定 Firefox 安装、isolated build、pinned geckodriver、prepare、verify 和 smoke owners。`acceptance-ci` 只接受已 bootstrap 的 `browser-firefox` / `browser-v1` 上下文、同一个私有 attempt、`standalone-synthetic` 配置与 `local-private-v1` 传输。它保留 host/install receipts 和 YAML 检查原有的 preview build lease；exact-XPI 使用独立私有 attempt、dist 与 profile。不接受商店凭据、owner public variables、发布授权或 submit。生成工件的 `releaseEligible` 始终为 `false`。成功和失败的 job 都上传 `browser-firefox-reports`，其中包含可获得的 smoke result、Markdown 输出及工件 manifest。正式 AMO prepare 继续使用独立的发布授权边界，也默认执行同一保存场景。

portable manifest 将 exact XPI、AMO source archive、dist inventory、Git tree、工具链和公开 GA 配置指纹绑定在一起。`local-private-v1` 仅接受 0700 目录和 0600 文件；工作流下载后的验证必须显式选择 `github-artifact-v1`，且不得由路径或文件 mode 自动推断 transport。

exact-XPI smoke 使用固定版本和 SHA-256 的官方 geckodriver `0.37.1` 启动锁匹配的
Playwright Firefox，并通过 WebDriver BiDi 安装同一 XPI。门禁依次验证 install 返回的 Gecko
ID、geckodriver system-access context 中 AddonManager 的相同 ID / manifest version / active state、
上述保存回归、uninstall、reinstall、再次 identity/state 验证，以及有界关闭和私有 profile 清理。system-access
只对当前私有 smoke session 开启，子进程环境不含 AMO 凭据。它不会把 unpacked source
directory 冒充 XPI 安装证据，也不会读取用户 Firefox profile、系统 Firefox 或默认浏览器缓存。
该阶段只做本地、无凭据验证；AMO submit、push 和 publish 不属于这个阶段。

Firefox 在 macOS 27 上即使使用新的 profile，启动时也可能访问个人配置的 `profiles.ini`。如果系统拒绝读取，浏览器会在页面断言之前卡住。详见 [Mozilla 的 geckodriver 启动问题记录](https://bugzilla.mozilla.org/show_bug.cgi?id=2078511)。

YAML 入口为每次运行新建私有目录。XPI 冒烟使用本次验收的私有 profile 根目录。两个入口均由脚本在各自目录下创建独立的 `MOZ_APP_DATA` 和 `MOZ_LOCAL_APP_DATA`，退出时一并清理。XPI 入口在校验驱动环境后把这两个目录直接传给 geckodriver。排查时先确认浏览器能建立会话，再排查页面或保存逻辑。无需给终端开放用户 Firefox 数据的访问权限。

本地 XPI 创建前先执行仓库自有的 manifest 与 release-surface 静态检查，包括 Firefox MV3
background、Gecko ID、最低版本、data-collection 声明、必需 background bundle 和 archive
inventory；随后由 `firefox-addons-lint-v1` 调用锁定的 `addons-linter 10.10.0`，固定
`--self-hosted --output=json --boring`。errors/command failure 阻断 package，warnings/notices 原样
可见。其 `image-size` 依赖通过 root `$image-size` override 指向 tracked、真实命名的
`@zendio/addons-linter-image-metadata-adapter 0.1.0`；adapter 不冒充上游补丁、不访问网络，binary
解析委托 `probe-image-size 7.4.0`，只保留 bounded SVG/CgBI compatibility。AMO validation 非成功、
超时或返回错误时仍不会进入 version/source mutation；不得用 audit suppression、warning 隐藏、
advisory 重分类或 caller-selected timeout/args 绕过任一层。

### 单元测试

```bash
# 运行 Firefox 特定测试
npm run verify:runtime && node scripts/run-bounded-command.mjs --profile vitest-v1 -- run --config vitest.unit.config.ts tests/unit/platform/firefox

# 运行所有测试
npm test
```

### E2E 测试

```bash
# Firefox E2E 测试（需要安装 Firefox）
npm run test:e2e:browser:firefox
```

## 📝 开发注意事项

### 1. API 使用

**✅ 推荐做法**：

```typescript
// 使用平台服务
import { getPlatformServices } from '../platform/services';

const services = getPlatformServices();
await services.storage.sync.set({ key: 'value' });
```

**❌ 避免直接使用**：

```typescript
// 不要直接使用浏览器 API
chrome.storage.sync.set({ key: 'value' }); // 在 Firefox 中不可用
```

### 2. 错误处理

```typescript
import { isFirefox } from '../shared/utils/browserDetection';

try {
  if (isFirefox()) {
    // Firefox 特定逻辑
  } else {
    // Chrome 特定逻辑
  }
} catch (error) {
  console.error('Browser-specific error:', error);
}
```

### 3. 功能检测

```typescript
import { getBrowserCapabilities } from '../shared/utils/browserDetection';

const capabilities = getBrowserCapabilities();
if (capabilities.serviceWorker) {
  // 使用 Service Worker 功能
}
```

## 🐛 常见问题

### 1. 扩展无法加载

**问题**：Firefox 提示 "无法加载扩展"

**解决方案**：

- 检查 `manifest.firefox.json` 语法
- 确保 `browser_specific_settings.gecko.id` 已设置
- 检查最低版本要求 `strict_min_version`
- 本地发布前运行 `npm run package:firefox`；该命令会在生成 XPI 前验证最终
  `build/dist` 的 Firefox manifest/background/release-surface，运行 bounded addons-linter，再审计 XPI inventory
- 可对 isolated dist 运行 `npm run lint:firefox:addons`；本地 lint/package 成功不等于 AMO 商店提交成功

### 2. API 不可用

**问题**：某些 Chrome API 在 Firefox 中不存在

**解决方案**：

- 使用平台适配层
- 添加功能检测
- 提供回退方案

### 3. 样式显示异常

**问题**：Firefox 中样式与 Chrome 不一致

**解决方案**：

- 检查 CSS 前缀（`-moz-` vs `-webkit-`）
- 使用 Firefox 特定样式文件
- 测试不同 Firefox 版本

## 📊 兼容性矩阵

| 功能       | Chrome | Firefox | 状态 |
| ---------- | ------ | ------- | ---- |
| 基础剪藏   | ✅     | ✅      | 完成 |
| 右键菜单   | ✅     | ✅      | 完成 |
| 快捷键     | ✅     | ✅      | 完成 |
| 通知       | ✅     | ✅      | 完成 |
| 选项页面   | ✅     | ✅      | 完成 |
| 多语言     | ✅     | ✅      | 完成 |
| 视频模式   | ✅     | ✅      | 完成 |
| 阅读器模式 | ✅     | ✅      | 完成 |

## 🔄 更新和维护

### 版本同步

Firefox 版本与 Chrome 版本保持同步：

- 版本号相同
- 功能特性一致
- 同时发布更新

### 测试流程

1. Chrome 版本开发完成
2. 运行 Firefox 兼容性测试
3. 修复 Firefox 特定问题
4. 同时发布两个版本

## 📚 参考资源

- [Firefox WebExtensions API](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions)
- [Firefox WebDriver BiDi WebExtension module](https://firefox-source-docs.mozilla.org/remote/WebDriverBiDi/webExtension.html)
- [Mozilla geckodriver releases](https://github.com/mozilla/geckodriver/releases)
- [AMO Add-ons API v5](https://mozilla.github.io/addons-server/topics/api/addons.html)
- [Chrome Extension API](https://developer.chrome.com/docs/extensions/)
- [WebExtensions Polyfill](https://github.com/mozilla/webextension-polyfill)
- [Browser Compatibility](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Browser_compatibility_for_manifest.json)

---

**维护者**：前端团队

**最后更新**：2026-08-26

**适用版本**：Zendio v0.2.0+

## Local release smoke with an existing Playwright browser

`firefox-prepare-v1`, `firefox-verify-v1`, and `firefox-smoke-v1` accept the existing
`PLAYWRIGHT_BROWSERS_PATH` input for a preverified, current-user-owned shared cache
in local `local-private-v1` runs. The admitted shared root is the OS account's
canonical default: `~/Library/Caches/ms-playwright` on macOS or
`~/.cache/ms-playwright` on Linux. Changing `HOME` for private test state does not
change that toolchain root. Arbitrary cache roots and CI/GitHub callers are rejected. Forwarded `HOME` and
`TMPDIR` must not target the shared cache or its descendants, including relative
paths and filesystem aliases. The ordinary account HOME may remain an ancestor
of the cache.

The command owner checks the locked Playwright packages and browser descriptor,
exact Firefox revision directory, empty `INSTALLATION_COMPLETE`, canonical owned
paths without group/other write access, and a native executable. It retains and
rechecks file identity and content hashes before execution. The smoke binds
Playwright's actual executable path to that input; the BiDi session must report the
locked Firefox version before any XPI installation. These checks consume a trusted,
previously verified local toolchain; they do not authenticate a downloaded browser
archive or substitute for real exact-XPI smoke evidence.

Browser binaries remain readonly inputs. The attempt root must be disjoint from
the shared cache in both containment directions. Fresh `home`, `tmp`, Firefox
profiles, output and result files remain inside the private attempt, and the npm
configuration files remain the attempt's exact empty private files. No browser
installation is performed by these consumers. The existing private
`<attempt>/playwright-browsers` route and CI installation receipts are unchanged;
protected artifact verification and signed submission keep their existing isolation.
Geckodriver continues to use the existing pinned provisioner and private attempt
location. Final acceptance still requires prepare, verify, and the actual packaged
XPI installation/bootstrap/uninstall/reinstall smoke.

## Release preparation directory and linter environment

The prepare workflow writes `<attempt>/release`; verification, exact-XPI smoke,
and artifact upload consume that same directory. The preparation owner requires
the `release` basename and preserves its existing no-replacement publication rules.

Public GA build settings remain available to the preparation process for artifact
identity validation. The linter command omits GA build settings without changing the parent environment.
It preserves the attempt root and npm configuration authority for the bounded command
profile, which validates those inputs before closing the child environment.
Ambient HTTP(S) proxies remain forbidden; this does not relax the generic command
execution policy or the protected signing/submission boundary.

## 文档身份与 AI 图片回退

Firefox 153 起提供 `MessageSender.documentId`、`tabs.sendMessage` 的文档目标和
`runtime.getDocumentId`。平台适配器以 `runtime.getDocumentId` 的原生可用性判断能否发送文档定向消息，
保留草稿租约的原始文档 ID。旧版本遇到带文档 ID 的租约仍拒绝降级到 frame 广播，避免误判另一个文档的存活状态。

支持范围内的 Firefox 142–152 没有原生文档 ID。Grok 跨域图片及 Kimi 签名图片的后台回退使用扩展
isolated world 中的随机文档 token：content 仅在回退时生成，background 按可信 sender 的 tab/frame
在同一 isolated world 读取，并在下载前后核对 token 和完整来源 URL。token 不写入 DOM、网页主世界或存储；
导航产生的新文档不能承接旧请求。有原生 documentId 时始终采用原生文档目标，token 不能绕过该校验。
图片域名、重定向、字节上限和截止时间规则保持一致。

相关回归覆盖 `sessionDraftDocumentOwnership.test.ts`、`aiChatImageSourceDocument.test.ts`、
`aiChatImageFetch.test.ts` 与 `aiChatImageResource.test.ts`。单元测试中的新版能力模拟不等同于新版 Firefox 实机验收。
