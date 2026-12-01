# 工程命令与入口

最后更新：2026-10-16

## 推荐运行环境

- Node.js：`.nvmrc` pins `24.21.0`；package engines allow `>=24.21 <25`
- npm：validated `11.19.0`；package engines allow `>=11.19 <12`
- Playwright 本地安装：`node scripts/run-bounded-command.mjs --profile playwright-install-v1 -- chromium-with-deps`；CI 使用分离的 `playwright-host-deps-platform-v1` 与 `playwright-browser-install-v1`
  当前活动命令与发布 provenance 的精确运行时来自 `scripts/config/runtimePolicy.mjs`，并校验官方 Node 24.21.0 所附 npm 11.19.0 的 CLI/package SHA-256。CI 通过 `.nvmrc` 安装相同发行版；R02 历史审计 manifest 与证据继续保留原 Node 20 / npm 10 合同，不作为当前安装 profile 的来源。升级运行时先独立验证接受目标版本、拒绝旧版本与配置注入，再执行项目验证。

Linux 的 `playwright-v1` 与 `npm-script-browser-v1` child 统一固定使用 `LANG=C.UTF-8` / `LC_ALL=C.UTF-8`，以便 Chromium 的原生 Downloads 与 File System Access 正确处理中文等非 ASCII 文件名。该策略同时覆盖直接 Playwright 命令和 CI 的浏览器 npm scripts，`run-playwright.mjs` 会将它传递给实际 CLI/browser 子进程。其他工具及平台保留固定 `C` locale；调用方的 locale 值不能覆盖该策略。不要通过改写中文文件名来绕过测试进程的字符编码问题。

本地依赖安装由 `local-install-v1` 执行 fresh lock-exact `npm ci`。默认无参数仍使用直连；需要本机 HTTP 代理时，可显式执行 `node scripts/run-bounded-command.mjs --profile local-install-v1 -- --proxy=loopback-7890`，仅选择固定 `http://127.0.0.1:7890`。先提供新的、当前用户所有且为空的 mode700 `ZENDIO_LOCAL_ATTEMPT_ROOT`，并移除 ambient HTTP(S)/ALL/NO_PROXY 及其小写变量；选择器不会允许继承环境代理。该模式只给 npm leaf 增加固定 proxy/https-proxy CLI 参数，私有 mode600 npm configs 保持为空；不改变 registry、TLS 校验、凭据、Node/npm、630 秒预算或 CI/release 边界，不自动切换路线或重试。安装成功后仍须执行项目验证和正常 Husky 提交检查，不能将安装成功等同于验收通过。

所有 direct tool 与 CI/project command 必须经 `scripts/run-bounded-command.mjs` 的固定 profile，或经 `quality-check.mjs`、`verify-preflight.mjs`、两个 shard runner 之一的 direct-root grammar。禁止 `npx`、bare tool、shell/data interpolation、ambient concurrency/env/cwd、caller-selected timeout/descriptor/output policy 与第二套 spawn/queue owner。

## 本地 Firefox 构建

普通源码验收通过既有 build profile 执行固定入口，允许工作树中存在正在验证的改动：
构建沿用本地依赖安装时的 `ZENDIO_LOCAL_ATTEMPT_ROOT`（其中包含经过验证的空 npm 配置），或 CI 已绑定的配置；无需发布授权或干净提交。

```bash
node scripts/run-bounded-command.mjs --profile npm-script-build-v1 -- build:firefox
```

该入口先运行完整 quality，再构建 Firefox。已由外层 quality 验证的组合任务可使用
`build:firefox:isolated`，固定输出到 `build/dist-firefox`；`build:firefox:fast` 和
`build:firefox:dev` 也由同一 profile 接收。以上入口不接受调用方传入输出目录或其他参数。
它们提供本地构建验证，不生成发布授权。发布工件仍通过 `isolated-build-v1` 的干净提交、
私有 attempt 和配置验证；AMO prepare/verify/submit 边界不变。

## 文档状态治理

`test:e2e:browser:state` 的截图缓存回归还包含 `videoScreenshotCacheOperations.browser.test.ts`：通过真实后台消息保存并回读原生 JPEG，记录 IndexedDB 查询次数与原始耗时样本。仅断言普通保存不扫描无关 Blob 行及使用一次开库，不设置耗时阈值；已有旧库升级/重启恢复用例继续保留。

`test:e2e:browser:state` 同时覆盖 `attachmentOutputIntegrity.browser.test.ts`、`downloadsOperationDeadline.browser.test.ts` 与 `optionsConnectionRecovery.browser.test.ts`。它们分别检查已安装扩展的真实附件文件及链接、整批下载时限与晚到 ID、设置页连接测试的认证判断和超时恢复。Downloads 用例复用 `exportTitleSinks` 的独立 profile 和原生下载目录配置；不能用 CDP 下载路径设置代替原生 `chrome.downloads` 的目录配置。故障时钟或回调注入在测试及证据中明确标注。

- 当前 Markdown 状态、分类边界与维护流程见 [`document-status-governance.md`](./document-status-governance.md)。
- 检查清单与当前 Git 跟踪 Markdown 是否一致：

```bash
node scripts/run-bounded-command.mjs --profile node-script-standard-v1 -- tools/report-active-document-contract.mjs --report
node scripts/run-bounded-command.mjs --profile node-script-standard-v1 -- tools/report-active-document-contract.mjs --check
```

- `audit:active-documents:{report,check}` 是以上 direct tool 的维护型 package aliases；`quality` 与 CI Static preflight 使用 check alias，并始终按当前 tree 动态要求 tracked/classified 相等且 findings 为空，不冻结某次分类计数或摘要。

## 本轮统一门禁真值

`quality` 与 `verify:preflight` 失败时输出首个根因任务、固定 profile/参数、终止原因、退出码/信号及该任务 stdout/stderr 的有限摘要（每路最多 8 KiB）。被中止的并行任务和未启动任务单独列为 cancelled，不计为新的根因；保留原有 drain、超时和退出状态。输出裁剪不改变 runner 的捕获上限。质量检查、预检和测试分片根据任务结果返回退出码，超时或输出溢出时即使子进程退出码为 0，入口仍返回非零。取消过程中信号发送失败会进入诊断结果，随后继续有限时的清理，分别保留实际进程退出和管道排空的观察结果。

Locale source alignment仅忽略常规`.DS_Store`文件；同名目录、未知locale及其他异常条目仍失败。命令边界的CI单元夹具提供独立的根目录视图，避免开发者本地`.env.production.local`干扰模拟CI；真实CI根目录的`.env*`禁令不变。SIGTERM忽略场景的取消回归等待fixture确认处理器已安装，再检查SIGTERM至SIGKILL及pipe drain，不依赖固定50ms启动延时。

- `npm run quality`
  - 由 `scripts/quality-check.mjs` 的 dependency-aware task graph 执行；`quality-v1` 并发固定为 `3`，拒绝 `QUALITY_CONCURRENCY` 等环境覆盖
  - 显式包含 `verify:runtime`，运行 `scripts/verify-runtime.mjs` 校验当前 Node.js 满足 `package.json` 的 `engines.node`
  - 显式包含 `release:metadata:check`；版本号单一来源为 `package.json` 的 `version` 字段，该 gate 校验 `package-lock.json` root version、`public/manifest.json`、`public/manifest.firefox.json` 与 `src/i18n/catalog/messages/*/runtime.json` 的 `versionNumber` 均已由 `npm run release:metadata:sync` 同步
  - 显式包含 `typecheck:app`
  - 显式包含 `typecheck:tests`
  - 显式包含 `typecheck:strict`
  - 显式包含 `audit:ga:proxy-contract`、`audit:ga:docs` 与 `audit:ga:legacy-api`
  - 显式包含 `audit:chrome-webstore-release:check`，守住 Chrome Web Store 自动发布 workflow 必须绑定受保护 `chrome-webstore-release` Environment、使用 GA public config、archive-level GA 审计与显式 `--publish`
  - 显式包含唯一 typed `audit:github-actions-supply-chain:check` task；该 gate 以 `scripts/config/githubActionPins.mjs` 为五行 reviewed pin 真值，结构化扫描完整 Git-visible `.github/**/*.yml|yaml` 闭包，要求 external `uses:` 使用 full 40-hex commit 与同一行精确 `# vN` 注释，并递归验证本地 composite actions
  - `audit:ga:proxy-contract` check mode 以 source-derived contract 为当前真值，并刷新 ignored `build/reports/ga-proxy-contract.json` 供 `audit:ga:docs` 复用；stale / missing / invalid report 不得阻塞当前 source contract
  - 显式执行 production `build:fast` 后运行 `audit:release-surface:report`
  - 显式在 production `build:fast` 后运行 `audit:ga:client-secret` 与 `audit:ga:release-surface`
  - 显式只生成一次 `build/reports/production-build-graph.json`，随后复用该 graph 运行 i18n hardcoded user-copy、English uncatalogued-copy 与 non-production source hard gates；English uncatalogued-copy 仍依赖 CJK/descriptor hardcoded gate 先通过
  - 显式包含 `audit:locales:report`，在 i18n lint 与字符预算通过后校验 config、locale loaders、catalog runtime/static/schema source、generated locale modules 与 public `_locales` 一致
  - i18n 产品范围决策为 `release-13-languages`：release-supported human UI locales 为 `en`、`zh-CN`、`ja`、`de`、`fr`、`es-ES`、`es-419`、`it`、`ko`、`pt-BR`、`ru`、`zh-TW`
  - `qps-ploc` 分类为 `dev-test-only`；production build/package output 与 release-surface audit 不允许出现 `qps-ploc` loader/chunk 或 `_locales/qps-ploc/messages.json`
  - Chrome ZIP 与 Firefox XPI package 脚本会解包最终产物并通过 `tools/audit-release-archive.mjs` 复用 release-surface 审计
  - Firefox XPI package 脚本先执行 repository manifest/static checks，再通过 `firefox-addons-lint-v1` 对最终 dist 运行锁定的 `addons-linter 10.10.0 --self-hosted`，最后才创建 XPI 并做 archive audit；standalone 入口为 `npm run lint:firefox:addons`。tracked `@zendio/addons-linter-image-metadata-adapter 0.1.0` 只替代 addons-linter 所需的同步 `width` / `height` / `type` API，binary metadata 委托 audit-clean `probe-image-size 7.4.0`，SVG/CgBI compatibility 有界且 invalid fail closed；warnings/notices 可见但不作为 errors。Firefox source manifest 当前使用 `background.scripts`，声明 `browser_specific_settings.gecko.data_collection_permissions.required=["none"]` / `optional=["technicalAndInteraction"]`，并将 desktop / Android `strict_min_version` 统一为 `142.0`
  - `npm run test:i18n` 包含 `layout:report`；clean worktree 中需先运行 `npm run build:dev` 或 `npm run build` 生成 `build/dist`
  - CSS selector gate 通过 `node scripts/run-bounded-command.mjs --profile css-selector-v1 -- "src/options/**/*.css" "src/onboarding/**/*.css" "src/ui/**/*.css"` 覆盖 Options、onboarding 与 neutral UI；固定 first-party owner 使用 PostCSS 和 selector parser 执行 `selector-class-pattern`，保留 escaped class、nested selector 与语法错误检查
  - 显式包含 `lint:hardcoded`；当前 standalone 输出为 `0` hardcoded findings
  - 显式包含 `audit:i18n-hardcoded-user-copy:check`；生产用户可见文案只能来自 i18n catalog 或 `UserVisibleMessageDescriptor` key，background/content 边界只传 descriptor/code/params。当前 graph、scan、finding 与 allowlist rule 数值只由 fresh production graph 后的既有 report/check owner 动态产生，不在本条固化；治理细节见 [`i18n-production-copy-governance.md`](./i18n-production-copy-governance.md)
  - 显式包含 `audit:i18n-uncatalogued-user-copy:check`；英文 uncatalogued-copy audit 已作为 hard gate 接入 `quality`，覆盖 `normalizeToAppError` 的 raw English `defaultMessage` fallback、`subtitle` / `hint` / `body` 等 production-visible fields，并且不会把带编号的多词英文 UI title 误判为 technical token list；当前数值同样只接受 fresh graph-backed report/check 输出，不作为文档常量或 hard-gate threshold
  - 2026-08-30 tip-bound verification evidence（不是 threshold）：在 commit `134215ba78629718317164ec5cc1da3543842f19` / tree `9a2707468563049ffc7b02bd1ff1ba9748f1ead3` 上，fresh production graph `sourceCount=760`；CJK/descriptor report 与 check 均为 `scanned=731 findings=20 unexpected=0 staleAllowlist=0`，allowlist rules 为 `8`；English uncatalogued-copy report 与 check 均为 `scanned=727 findings=0 unexpected=0 staleAllowlist=0`，allowlist rules 为 `0`。后续 tree 的当前真值必须重新刷新 graph 并运行相同 owners，不得继承本次证据数字
  - 显式包含 `i18n:catalog:check`；catalog/generated artifact drift 会在 `quality`、`verify:preflight` 与 CI 中阻塞
  - `audit:design-system-doc:report` 只检查 tracked / non-ignored 的 active style guidance；被 `.gitignore` 标记的本地过程 archive 不进入当前样式真值口径
  - 显式包含 UI production ownership、design-token alignment、performance hotspot 与 active-document hard gates；content CSS packs check 复用同一 `build-fast` 结果后执行，不创建第二个 build owner
  - CSS selector gate 的 typed task 使用 Options、onboarding 与 neutral UI 三个现有 glob；active-document gate 动态消费 D01 schema/status/tool，不硬编码分类计数、Git OID 或报告摘要
  - `i18n:catalog:generate` 当前从 `src/i18n/catalog/messages/<lang>/{runtime,static,schema}.json` 生成 `src/i18n/generated/*`、`src/i18n/generated/locales/*.generated.ts` 与 `public/_locales/**`；`npm run i18n:generate` 保持原命令名，但现在只是兼容包装层，实际委托给 catalog generator
  - `public/_locales/**` 是当前 catalog-owned WebExtension static source；root `_locales/**` 已退役并删除，不参与 production build/package ownership
- `npm run verify:preflight`
  - canonical direct root 为 `node scripts/verify-preflight.mjs`，使用固定 concurrency `1` 保留 20-leaf 左到右顺序
  - 显式包含 `verify:runtime`
  - 显式包含 `typecheck:app`
  - 显式包含 `typecheck:tests`
  - 显式包含 `typecheck:strict`
  - 显式包含 `release:metadata:check`，并且在 `i18n:catalog:check` 前失败，防止版本元数据或 release catalog 版本号 drift 进入后续发布门禁
  - 显式包含 `i18n:catalog:check`
  - 显式包含 `audit:i18n-uncatalogued-user-copy:check`
  - 显式包含 `audit:ga:proxy-contract`、`audit:ga:docs` 与 `audit:ga:legacy-api`
  - 串行继续执行 `lint -- --quiet`、`build:dev`、`audit:ga:client-secret`、`audit:ga:release-surface` 与其他 `audit:*` 报告
- `npm run test*` 与 `npm run visual*`
  - `test`、`test:unit`、`test:e2e` 与 `test:coverage` 直接进入 `vitest-v1`；该 profile 在启动 locked Vitest leaf 前拥有 runtime guard，其余现有 browser/visual aliases 仍保留显式 runtime guard
  - literal npm aliases 只接受已绑定 exact package script、repo cwd、Node `v24.21.0` 与 npm `11.19.0` 的完整 npm-owned lifecycle projection；user-agent 仅允许无 provider 的 local form（包括 controller 使用的 exact `CI=1` notifier suppression）或由 exact `CI=true` / `GITHUB_ACTIONS=true` 唯一导出的 `ci/github-actions` form。projection 必须精确匹配 closed HOME、locked runtime、repo prefix 与 canonical mode-0600 `NPM_CONFIG_USERCONFIG` / `NPM_CONFIG_GLOBALCONFIG` pair。进入 managed child 前只移除这组已验证 lowercase projection，child spec 仍只传播 canonical uppercase pair；额外或伪造的 CI provider/suffix、registry、proxy、certificate、script-shell、loader、credential 与 npm config authority 一律 fail closed
  - 本地 PATH 指向不受支持 Node 版本时，先在 runtime guard 失败，不启动 Vitest / Playwright
  - canonical shard roots 为 `node scripts/run-test-shards.mjs <unit|e2e> [registered-shard]`；全组固定最多 `3` 个 Vitest leaf，显式单 shard 固定为 `1`，不读取 CPU 或环境并发
  - 生成式视觉预览由各 fixture 分别持有唯一临时目录；runtime alignment、task-success layout 与 Stitch parity fallback 在自身 teardown 中只清理自己的产物。`build-preview.mjs --outdir` 会重置目标目录，因此并发项目或工作进程不能共享生成目录；外部冻结参考预览保持只读。
  - 本地浏览器分片统一由 `node scripts/run-browser-test-shards.mjs <e2e|visual|bundled>` 持有一次构建和同一份租约，最多同时运行两个 Playwright 进程。`e2e` 和 `visual` 通过现有 `build:dev` 入口构建到 `build/dist-browser-shards`，从空目录和旧产物状态启动都重新构建。对应 npm 命令委托给同一入口。每个分片使用自己的端口和结果目录。构建失败时不启动测试。取消后若进程关闭或输出管道排空未得到确认，入口保留租约并报告清理失败。在重试前，先核对该次进程树已退出，再清理 `build/.playwright-build.lock`。
  - `test:e2e:browser:parallel` 当前覆盖 YAML interaction、reader-panel 与 migration smoke 三组 shard；local-vault 与 Firefox browser checks 仍保留为独立专项命令
  - `test:e2e:browser:state` 包含 `optionsCrossContextMutation.browser.test.ts` 的已安装扩展路径：两个真实 Options 页面、mounted form 的远端更新与 dirty path、冲突后的再次交互、page-exit flush，以及 Local Vault journal/restart/compensation 与 authoritative publication。`test:e2e:browser:architecture` 包含 `sessionPanelsIncremental.browser.test.ts` 的 Video 显式 Downloads 选择及 draft 恢复；完整 Video 回归仍使用 `test:e2e:browser:video`。这些专项入口不由只运行 YAML interaction 的 `test:e2e:browser` 替代
  - Reader / Video session panel 当前使用固定 shell、keyed item list 与一个 bounded root dispatcher；专项浏览器回归为 `tests/e2e/sessionPanelsIncremental.browser.test.ts`，要求 20-item / 100-update 下 shell、list、未变化 item、input、status、listener/style handle 身份稳定，并覆盖 screenshot/draft/collapse 的真实 Chromium 路径
- `npm run build*` 与 `npm run package*`
  - `build`、`build:firefox`、`build:prod:ga`、`build:firefox:prod:ga` 与 `build:firefox:prod:ga:ci` 直接进入 `scripts/build.mjs`，由其在 production build 进程内执行且仅执行一次完整 `quality`；任一 quality task 失败都必须在清理 `build/dist` 或开始构建前以非零状态 fail closed
  - `build:fast` / `build:firefox:fast`、dev、isolated 与 release replay 等明确由外层门禁持有的路线保留 `--skip-checks`；不得将它们替换为无外层 quality owner 的完整 production 入口
  - `package:ci` 与 `package:firefox:ci` 分别是已有 Chrome / Firefox build 的 packaging-only 入口；`package:firefox:ci` 只生成未签名 XPI，不获取凭据、不签名也不提交 AMO
  - `scripts/build.mjs` 从 `package.json` 读取版本号，并注入 `__ZENDIO_EXTENSION_VERSION__` / `__AIIINOB_EXTENSION_VERSION__` 作为 Options 等无 platform manifest 场景的版本 fallback；不要在 UI 代码中硬编码 release version
  - `scripts/build.mjs` 支持 `--outdir` / `BUILD_DIST_DIR`；`scripts/package.mjs` 与 `scripts/package-firefox.mjs` 支持 `--dist-dir`
  - `build:chrome:isolated` / `build:firefox:isolated` 与 `package:chrome:isolated` / `package:firefox:isolated` 使用独立 dist 目录，作为 Chrome / Firefox package 并行化的安全入口
  - Firefox AMO 自动发布入口为 `.github/workflows/release-firefox-amo.yml`；无凭据 `prepare` job 绑定 exact release SHA、required CI、Git tree、package/lock hash 与 immutable artifact ID/digest，执行 public GA config 验证、isolated Firefox build、AMO source archive、pinned geckodriver `0.37.1` + WebDriver BiDi exact-XPI smoke 和 archive audits。受保护 `submit` job 在 fresh runner 上重新验证/授权同一工件，并只在唯一 mutation step 向 first-party AMO API v5 adapter 注入 AMO credentials
- `.github/workflows/ci.yml`
  - 采用 16 个固定 job ID / 18 个 required display names 的拆分拓扑；G00 browser state/architecture jobs、required-job source 与 release provenance owners 保持不变
  - 使用 workflow-level `concurrency`，同一 PR / ref 的新 run 会取消旧 run
  - 每个 job 先运行 checkout 前 builtin-only bootstrap，随后使用 literal `ubuntu-24.04`；timeout taxonomy 为 Static preflight `60`、Package extension `35`、其他 generic `30`、browser/visual `60` 分钟
  - `.github/actions/setup-node-deps` 禁用 setup-node package-manager cache，并只调用 `github-ci-install-v1` 输出 attempt root 与两个 private npm config；`.github/actions/setup-playwright` 不使用 default cache，而是按顺序调用 fixed Chromium host-deps/platform 与 bounded browser-install profile
  - 官方 JavaScript actions 使用 `scripts/config/githubActionPins.mjs` 中 2026-08-28 reviewed 的 Node 24-compatible full commits；workflow 同行 `# v6` / `# v7` / `# v8` 只保留 human review alias，不是 executable ref。`audit:github-actions-supply-chain:{report,check}` 是唯一 inventory 入口
  - `static-preflight` 保留 CI topology、test-suite ownership、i18n catalog 与 direct `verify-preflight` 前缀，随后按顺序执行 unmasked UI production ownership check、一次 production build、built chunk contract（`audit:build:report`）、content CSS packs check、design-token check、动态 active-document check 与 final GitHub Actions supply-chain check；performance 继续只由 `verify-preflight` 的既有 owner 执行，不重复接线，也不从 Static preflight 调用 `quality`
  - `static-release-surface` 显式运行 `build:fast` 与 `audit:release-surface:report`
  - `static-style-and-locale` 保留 locale source alignment、hardcoded config guard 与 lint warning guard，并以 direct CSS selector gate profile 覆盖 Options、onboarding 与 neutral UI 三个 canonical globs；`static-reporting-audits` 仅保留 report-only audit 的 per-step `continue-on-error`
  - `visual` 按 `chromium-desktop` / `chromium-tablet` / `chromium-mobile` matrix 拆分；Vitest E2E 与三组 browser E2E 拆成独立 job，失败报告 artifact 按 suite 命名
  - `package` job 通过 `needs: [static-preflight]` 提前启动，并继续使用 `npm run build:fast`，避免在 CI 后段通过 `npm run build` 重复触发完整 `quality`；测试、visual、release-surface 与静态拆分 job 仍应作为独立 required checks 参与合并判断
- `.github/workflows/release-firefox-amo.yml`
  - Firefox AMO 自动发布支持 tag `v*` 触发与 `workflow_dispatch` 手动触发；手动触发可选择 `listed` 或 `unlisted`，tag 触发默认 `listed`
  - Workflow 不写 GitHub release；三项 `ZENDIO_GA_*` public build values 来自冻结的 repository / organization Variables。AMO credentials 只来自受保护 `firefox-amo-release` Environment，并只暴露给 `firefox-submit-v1` mutation step；兼容环境变量名 `WEB_EXT_API_KEY` / `WEB_EXT_API_SECRET` 不表示依赖 `web-ext`
  - 无凭据 `prepare` 在 dependency setup 后、runtime/provenance/browser/build 前运行一次 unmasked supply-chain check；受保护 `submit` 不重复运行且不接收该 check 的额外 authority。Chrome release workflow 保持同一相对边界，publish 同样不包含该 step
  - `listed` 渠道使用零审核等待，成功表示 AMO 已接受并进入审核流程；`unlisted` 渠道使用有界等待，并要求唯一下载的 signed XPI 通过 SHA-256、manifest identity/version 与 release-surface 复核
  - first-party AMO API v5 adapter 复用已保存 upload UUID，等待 AMO upload validation 成功后提交 version，并上传 `<扩展名>-v<版本号>-source.zip`。源码包包含 `AMO_SOURCE_REVIEW.md` 与复现构建所需白名单输入，并拒绝 `.env*`、`node_modules/`、`build/`、`.worktrees/`、XPI/ZIP 与私钥类文件；upload/version/source mutation 开始后的未知响应必须进入 reconciliation，不得自动重试
  - `.github/workflows/release-firefox-amo.yml` 的核心契约由 `npm run audit:ci-workflow:check` 与 `tests/unit/tools/ciWorkflow.test.ts` 守住；不要把该 workflow 改回依赖本机 `.env.production.local` 的命令
- 2026-06-23 post-0.2.0 P07 performance observability truth：在 branch `codex/aiiinob-post-020-p07-performance-observability-2026-06-22` / source baseline commit `7495ab47` 重新采集 production `build:fast`、dev `build:dev`、`audit:build:report`、`audit:release-surface:report`、`audit:performance:report`、`audit:deps:report`、`audit:platform-boundary:report`、`audit:non-production-source:report`、`lint:type-any` 与 `lint:warnings-guard`；P07 后续只同步 docs、tool budget ratchets 与对应 tool test expectation。Fresh production build report 为 `content/runtime.js` raw `50,167` bytes、`onboarding/index.js` raw `1,130` bytes、chunks `86`；fresh dev report 为 `content/runtime.js` raw `58,694` bytes、`onboarding/index.js` raw `1,751` bytes、chunks `100`。Dev `content/runtime.js` remains above warning target `58,564` but below hard stop `58,752`; P07 intentionally did not loosen this build budget. `audit:release-surface:report` 为 `Files=180`、forbidden harness/pseudo-locale `none`；`audit:performance:report` 为 `sourceFiles=875`、`hotspotsOver250=111`、`registeredLineBudgets=149`，并将 36 个 stale line budgets 收紧到 fresh line count；`audit:deps:report` 为 `modules=993`、`dependencies=3032`、`violations=0`；`audit:platform-boundary:report` 为 total `141`；`audit:non-production-source:report` decision counts 为 `retain-production: 718`、`migrate-import-owner: 164`、`retain-production-facade: 17`；`lint:type-any` 为 overall `0/1187/1987/49/3`、src `0/666/715/8/0`、tests `0/521/1272/41/3`；`lint:warnings-guard` 当前 warning count 为 `157`（baseline `160`）。
- 2026-05-22 final exit gate 真值：在 Node `v20.20.2` / npm `10.8.2` 下，`quality`、`verify:preflight`、`test:unit`、`clean`、`build:dev`、`audit:build:report`、`audit:performance:report`、`verify:stitch-secondary`、`visual:test`、browser smoke、reader-panel、local-vault 均已通过；`build/dist/content/runtime.js` raw `54,554` bytes，低于当时 `57,600` stop gate
- 2026-05-24 M2.5 budget ratchet 真值：M2.1-M2.4 合入后，`audit:build:report` 的 `content/runtime.js` raw stop gate 收紧为 `56,320` bytes；chunk count 收紧为 `<= 112`；hotspot line budgets 以 `docs/performance-baseline.md` 为准
- 2026-06-07 video legacy recovery 真值：视频/阅读 draft 自动恢复入口改为 lazy `sessionDraftAutoRestore-*` chunk 后，`audit:build:report` 的 `content/runtime.js` raw stop gate 同步为 `57,344` bytes；chunk count 继续守住 `<= 112`；完整 build/hotspot 真值以 `docs/performance-baseline.md` 为准
- 2026-06-08 options i18n PR/main merge build-budget 真值：P14 12-language Options i18n final branch 与当前 main 的 video note stability / session draft lazy recovery 合并后，dev build `content/runtime.js` raw stop gate 同步为 `57,348` bytes，`onboarding/index.js` raw stop gate 同步为 `16,395` bytes，chunk count 同步为 `<= 114`；single/shared/locale/YAML chunk budgets 未放宽
- 2026-06-09 video screenshot/session stability final truth：`codex/aiiinob-video-asset-stability-2026-06-08-integration` 在 `fbc24294` 通过 `quality`、`verify:preflight`、P01 attachment + 视频专项 Vitest `11` 文件 / `201` tests、`videoListenerScope.browser.test.ts` Chromium `11` tests。截图准备队列已从 session runtime 静态路径拆为 lazy chunk，`audit:build:report` 当前 dev build chunk count 为 `116`；只同步 chunk count gate，不放宽 entry、single chunk、shared chunk、locale chunk 或 YAML chunk size budget。
- 2026-06-13 final combined integration 历史真值：当时 integration dev build exact stop gate 为 `content/runtime.js` raw `57,386` bytes、`onboarding/index.js` raw `16,459` bytes、`chunk count <= 118`；本次只同步结构债分支与 visible-tab screenshot/export 分支合并后的 dev chunk count，没有放宽 locale/single/shared/YAML budgets。P06 历史修复仍只在 `tests/unit/content/video/VideoSession.test.ts` 内收口 inherited full-file restored screenshot async wait 与 same-page owner-context harness race。
- 2026-06-13 final integration dependency-cycle truth：`audit:deps:report` 发现并阻塞了截图准备 queue/coordinator 循环与 i18n pseudo/runtime type 循环。最终修复将截图请求状态迁入 `videoScreenshotPreparationRequestStore.ts`，让 coordinator 只持有 queue interface；i18n `RuntimeMessages` 类型改由 `localeDefinition.ts` 从 generated messages 导出，pseudo locale/runtime service 不再从 `messages.ts` 回拉入口。复核后 `audit:deps:report` 为 `violations=0`，`audit:performance:report` 覆盖 `sourceFiles=755`、`hotspotsOver250=93`、`registeredLineBudgets=117`。
- 2026-06-17 video screenshot cache / English copy governance integration 真值：本轮以 current `main` 的 English uncatalogued-copy hard gate 为治理基线，并合入 hybrid video screenshot cache 分支的 background-owned IndexedDB Blob cache、metadata-only session drafts、Free restore `48h / 5 pages / 20 items`、single-capture deletion best-effort cache cleanup 与 persistent browser relaunch regression。`unlimitedStorage`、`message_serialization`、`tabCapture` 继续不得加入 manifest；当前开源路径不加入额外产品判断或恢复文案。
- 2026-06-18 GA telemetry production integration acceptance 真值：Fresh production `audit:build:report` 为 `content/runtime.js` raw `50,027` bytes、`onboarding/index.js` raw `10,023` bytes、chunks `104`；fresh dev report 为 `content/runtime.js` raw `58,508` bytes、`onboarding/index.js` raw `17,566` bytes、chunks `118`（onboarding 与 chunk count warning，未超过 hard stop）。`audit:release-surface:report` 为 `Files=173`、forbidden harness/pseudo-locale `none`；`audit:performance:report` 为 `sourceFiles=814`、`hotspotsOver250=108`、`registeredLineBudgets=136`。本轮只修复 activation persisted optional field normalization 与同步 exact current hotspot budgets；没有提高 build hard stop、single/shared chunk、locale chunk、YAML chunk size budget 或 GA secret/release-surface gate。
- 2026-06-20 Options/onboarding closeout 真值：首启页入口改为 lazy bootstrap，支持/建议/联系/更新日志/协议/隐私弹窗由 onboarding 专属轻量 renderer 承载，不再从 onboarding 导入完整 Options/Stitch schema registry 与 renderStitchView。Fresh dev `audit:build:report` 为 `content/runtime.js` raw `58,546` bytes、`onboarding/index.js` raw `1,827` bytes、chunks `122`（warning/hard `118 / 122`），Russian schema locale chunk 当前为 `66.8 KB`，locale chunk hard stop 同步为 `68 KB`；single/shared/YAML chunk size budgets 未放宽。`audit:performance:report` 为 `sourceFiles=823`、`hotspotsOver250=112`、`registeredLineBudgets=140`。
- 2026-06-25 AI chat parser productionization P09 repair 真值：Perplexity parser 选择器恢复为可读数组结构后显式纳入 `tools/report-performance-hotspots.mjs`，exact line budget 为 `src/third_party/ai-chat-exporter/platforms/perplexity.ts <= 281`；fresh `audit:performance:report` 为 `sourceFiles=843`、`hotspotsOver250=113`、`registeredLineBudgets=142`。本轮只同步 line-budget current truth，没有提高 build hard stop、single/shared chunk、locale chunk、YAML chunk size budget 或 runtime parser lazy boundary。
- 2026-05-26 M10 source-of-truth sync 真值：maintainability-debt M0-M10 合入后的 integration branch 上，`quality`、`verify:preflight`、`lint:type-any`、`audit:performance:report`、`audit:build:report`、`audit:compatibility-duplicates:check` 与 `audit:non-production-source:report` 均已重新采集；当前 type/warning/non-production source 数值见下文
- 2026-05-26 M10 budget ratchet 真值：`quality` 显式包含 `lint:type-any:ratchet`；`verify:preflight` 继续包含 `audit:performance:report`，且 performance report 覆盖当前全部 `src` >250 LOC 文件
- 2026-06-01 Plan 09 compatibility duplicate 真值：`quality` 显式包含 `audit:compatibility-duplicates:check`；当前 usage/rest compatibility candidate files 为 `0`，exact duplicate groups 为 `0`，allowlist entries 为 `0`，因此没有生产 allowlist。工具中的旧 `src/options/components/sections/usage*.ts` / `src/options/widgets/shared/usage/**` scope 是 retired compatibility reintroduction guard，只用于防止已退役 usage compatibility shells 被重新引入并复制，不代表当前生产 owner。
- 2026-08-24 command-boundary runtime truth：`test`、`test:unit`、`test:e2e`、`test:coverage` 由 `vitest-v1` 内部先执行 runtime guard，再启动 locked CLI；其他现有 test/browser/visual aliases 保留显式 guard。Unsupported Node 会在任何 Vitest / Playwright leaf 前失败。
- 2026-05-25 post-gap runtime guard 真值：本轮验证使用 Node `v20.20.2` / npm `10.8.2`；`package.json` 与 `package-lock.json` root engines 要求 Node `>=20.19 <21`，`verify:runtime` 会读取 `package.json` 的 `engines.node` 并已接入 `quality` 与 `verify:preflight`
- 2026-08-27 Firefox release-tooling dependency-audit 真值：`web-ext`、`addons-linter` 与其 vulnerable `image-size` 链已从 direct/lock dependency graph 删除；AMO submission 由仓库 first-party API v5 adapter 承担，exact-XPI smoke 通过唯一新增 direct devDependency `ws 8.21.0` 驱动 WebDriver BiDi，并使用固定版本与 SHA-256 的官方 geckodriver `0.37.1`。Release acceptance 要求在 clean candidate 上分别执行 production `npm audit --omit=dev --audit-level=low --json` 与 all-dependency `npm audit --audit-level=low --json`，两者的 info/low/moderate/high/critical/total 必须全部为 `0`；不得通过 suppression、override pin 或 advisory 重分类制造通过
- 2026-08-27 U04A session-panel incremental-render 真值：Reader / Video compatibility selector patch owners 已删除；facade 分别为 `248` / `245` 行，controller/events 均低于 `250` 行，`contentOrchestratorHarness.ts` 为 `356` 行且仍低于 `359` hard budget。Fresh performance inventory 为 sourceFiles=`892`、hotspotsOver250=`101`、registeredLineBudgets=`145`；仅保留 accepted-base 的 `optionsMutationCoordinator` / `optionsStore` missing budgets 与 onboarding/runtimeMessages/localVaultPermissionFrame/usageStats 四项既有 overage，本节点没有新增 performance blocker或放宽这些旧 gate
- 2026-08-28 U04B Options section invalidation correction 真值：`src/ui/stitch-runtime/render/sectionInvalidation.ts` 持有 11-scope 闭合集合、reentrant scope coalescing、focus/input-selection/document-selection/scroll snapshot 与 dispose/late-completion no-op；Options feature caller 显式路由 owner scope，lazy loader 拒绝、owned root 缺失及 durable import 后的完整状态安装只进入已枚举 `all-invariant-recovery`。Privacy 字段共享串行 persistence owner，copy/import/connection/storage/usage async completion 使用 active generation guard，dirty YAML 只在 output/locale/full replacement 或最终 collect/teardown 边界 flush/destroy。Focused Options Vitest 为 `9` 文件 / `113` tests，Chromium `optionsIncrementalRender.browser.test.ts` 为 `3` tests，Options e2e shard为 `4` 文件 / `7` tests；Stitch parity visual 为 `31` passed / `2` skipped，preview runtime/layout 为 `31` passed。`verify:stitch-secondary` 的 preview-freeze drift 在 candidate 与 clean accepted base `99f90d3e` 相同；其 unit remainder为 candidate `3` failed / `147` passed，对比 base `8` failed / `136` passed，剩余三项均为同一 short-apiKey fixture 基线。UI ownership 为 `56 = 47 runtime + 9 compile`，dependency audit 为 `modules=1021 dependencies=3424 violations=0`；dev build 为 chunks=`114`、`runtimeEntry=291735 B <= 327680 B`、lazy `sectionInvalidation=5496 B`、split persistence=`19927 B`，production build 为 chunks=`99`、`runtimeEntry=143.9 KB`，release surface=`179` files 且无 harness / pseudo-locale。三项 typecheck 与 quiet lint 均通过；quality/preflight 只保留 accepted-base type-ratchet/performance 根因，U04B changed-file type-debt delta 为零且未放宽任何 gate。浏览器命令使用 locked local Playwright CLI 与 U04B 专属端口 `4181`，不使用 `npx` / `npm exec`
- 2026-06-16 i18n hardcoded P22/post-strict-gap type-ratchet 真值：P16-P22 与 post-P22 strict gap 合入 integration 后，`lint:type-any` 扫描 `1231` files，fresh overall `0/1148/1973/47/3`、src `0/628/695/9/0`、tests `0/520/1278/38/3`；`lint:type-any:ratchet` checked-in 上限同步为 overall `0/1148/1973/53/4`、src `0/628/695/9/0`、tests `0/520/1278/46/4`。本次只同步 accepted integration current truth，`any` 继续保持 `0`，`ts-expect-error` 未增加，non-null 上限未放宽。
- 2026-06-18 GA telemetry post-main type-ratchet 真值：GA integration 合入 current `origin/main` 后，`lint:type-any` 扫描 `1285` files，fresh overall `0/1190/1996/50/3`、src `0/668/715/9/0`、tests `0/522/1281/41/3`；`lint:type-any:ratchet` checked-in 上限同步为 exact current counts。`any` 继续保持 `0`，overall / tests 的 non-null 与 `ts-expect-error` 上限较旧值收紧；tests 下降不得抵消 src 增长。
- 2026-06-18 GA telemetry post-main quality 真值：`quality` fresh run 在 Node `v20.20.2` 下通过；`lint:warnings-guard` checked-in baseline 为 `160`，fresh warning count 为 `159`；`audit:non-production-source:check` decision counts 为 `retain-production: 685`、`migrate-import-owner: 137`、`retain-production-facade: 16`；`audit:deps:report` 输出 `modules=927`、`dependencies=2840`、`violations=0`。本次没有同步 warning baseline，也没有把 dependency / non-production source 报告改成新的 hard threshold。
- 2026-06-16 i18n hardcoded production-copy 真值：`audit:i18n-hardcoded-user-copy` 为报告命令；`audit:i18n-hardcoded-user-copy:check` 会先生成 `build/reports/production-build-graph.json`，再以 `--check` 运行 hardcoded user-copy audit，并已接入 `quality`。当前保留 allowlist 仅限 P21 site-native AI parser tokens；P13 regression matrix `tests/unit/i18n/hardcodedSurfaceCoverage.test.ts` 绑定 P03-P22 migrated surfaces 到 executable evidence，integration full `npm run test` 已通过 `391` files / `2477` tests。
- 2026-06-17 English uncatalogued-copy hard gate historical checkpoint：`audit:i18n-uncatalogued-user-copy:check` 当时会先刷新 production build graph，再扫描 production-reachable `src/**` 与 relevant `public/**` 中疑似英文 UI copy、translation fallback、descriptor-boundary payload、HTML/DOM text。P01-P07 迁移、P07d surface-localization owner split、P08 wiring、coverage follow-up 与 numbered-title follow-up 后，audit 当时输出 `scanned=578 findings=0 unexpected=0 staleAllowlist=0`，allowlist rules 为 `0`。这组日期化数字只保留为历史证据；当前 tree 必须运行 fresh graph-backed owner，且不得用 broad allowlist 掩盖产品 UI copy。
- 2026-06-17 English uncatalogued-copy build/performance 真值：coverage follow-up 将 Options/Stitch preview navigation seed 拆入 `src/options/stitch/previewNavigation.ts`，`src/options/stitch/content.ts` 当前为 `841` 行且 line budget 收紧为 `<= 841`。Production fast `audit:build:report` 当前输出 `content/runtime.js` raw `49,989` bytes、`onboarding/index.js` raw `9,974` bytes、chunk count `100`；dev `audit:build:report` 当前输出 `content/runtime.js` raw `58,489` bytes、`onboarding/index.js` raw `17,540` bytes、chunk count `114`；`audit:performance:report` 当前输出 `sourceFiles=803`、`hotspotsOver250=100`、`registeredLineBudgets=128`。完整当前热点与 line-budget 口径以 [`performance-baseline.md`](./performance-baseline.md)、`tools/report-build-splitting.mjs` 和 `tools/report-performance-hotspots.mjs` 为准，本次没有放宽 entry、single/shared chunk、locale chunk、YAML 或 line-budget hard gate。
- 2026-06-16 i18n hardcoded P15 preflight build-budget follow-up 前风险状态：`audit:build:report` 在 integration `ca8be48e` 上复现 post-P14 dev-build drift 后，同步 gates 为 `content/runtime.js` warning `58,564` raw bytes / hard stop `58,752`、`onboarding/index.js` warning `17,377` / hard stop `17,633`、release locale chunk hard stop `64 KB`、shared `chunk-*` top-three hard stops `213 KB` / `136 KB` / `133 KB`；当时 chunk count hard stop 为 `120`，single chunk `320 KB`、YAML `70 KB` 未变。该条保留风险来源，不再代表 follow-up 后当前 chunk count gate。
- 2026-06-16 i18n hardcoded follow-up build-budget 真值：AI chat runtime parser loaders 合并为一个 lazy `runtimePlatformParsers-*` boundary，并在 P3 follow-up 切断 `aiChatExtractor.ts -> parse.ts -> registry.ts -> platform parsers` 静态路径后，dev `audit:build:report` chunk count 从 `120` 降为 `101`；chunk count gate 收紧为 warning target `108` / hard stop `118`。`aiChatExtractor-*` 静态 import 图不再包含 platform parser implementation markers，platform parsers 只通过 `runtimeRegistry-*` 动态加载唯一 `runtimePlatformParsers-*`。本次没有提高任何 hard stop，也没有改变 entry/shared/locale/YAML size hard stops。
- 2026-05-29 Plan 11 G2/G3 governance 真值：`lint:hardcoded` 已接入 `quality` 与 CI；`audit:platform-boundary:report` 仍是 report-only standalone evidence，当前报告 `148` findings（composition-root `11`、offscreen-local-vault-permission-root `1`、platform-adapter `93`、shared-runtime-helper `23`、type-only `20`），不得当作 hard gate；全量 `npm audit --audit-level=low` 不是 `quality` hard gate，当前 dependency-audit 状态见上一条。
- 2026-05-29 Plan 11 G4 preflight 真值：`audit:imports:check` 已恢复为 green，当前输出 `No deep relative imports found.`；`verify:preflight` 不再因 `src/content/shared/panels/sessionPanelResizeAdapter.ts` 的深层相对导入失败
- 2026-06-01 Plan 09 final verification 真值：Node `v20.20.2` / npm `10.8.2` 下，YAML editor / Stitch host 的 `exactOptionalPropertyTypes` gap 已用窄范围类型安全修复收口；`typecheck:strict`、`quality`、`verify:preflight`、`build`、`verify:stitch-secondary` 均已重新通过。该修复未放宽门禁，preview freeze JS allowlist 仅刷新为精确 hash。
- 2026-06-03 video-mode structural repair 真值：P01-P06 合入后，`lint:type-any:ratchet` 已按当前实测同步为 overall `0/971/1616/41/4`、src `0/537/565/5/0`、tests `0/434/1051/36/4`；本次同步只反映新增视频/哔哩哔哩测试夹具的 current truth，同时收紧 overall assertions/non-null 与 src unknown/assertion 上限。
- 2026-06-04 i18n-v2 M11 type-ratchet 真值：M02-M10 accepted i18n generated source/test expansion 后，`lint:type-any:ratchet` 已按当前实测同步为 overall `0/991/1658/41/4`、src `0/549/579/5/0`、tests `0/442/1079/36/4`；M11 自身新增 gate test 不增加 type-debt 计数，`any` 与 `ts-expect-error` 上限未放宽。
- 2026-06-05 GA / i18n PR merge type-ratchet 真值：两个 PR 合并后的当前 `lint:type-any` 实测为扫描 `1071` files，overall `0/1084/1776/41/4`、src `0/588/606/5/0`、tests `0/496/1170/36/4`；`lint:type-any:ratchet` 的 checked-in 上限同步为 overall `0/1084/1776/41/4`、src `0/588/606/5/0`、tests `0/496/1170/36/4`，`any` 继续保持 `0`，`non-null` 与 `ts-expect-error` 上限保持原值。
- 2026-06-06 session-draft current-main reintegration type-ratchet 真值：session draft integration 重新基于当前 `origin/main` 合入并补齐 active video draft restore 回退后，`lint:type-any` 实测扫描 `1091` files，overall `0/1132/1845/53/4`、src `0/612/626/7/0`、tests `0/520/1219/46/4`；`lint:type-any:ratchet` 的 checked-in 上限同步为这些 current truth，`any` 继续保持 `0`，`ts-expect-error` 继续保持 `4`，不得用 tests 下降抵消 src 增长。
- 2026-06-07 video legacy recovery type-ratchet 真值：当前集成树 `lint:type-any` 实测扫描 `1111` files，overall `0/1125/1838/53/4`、src `0/612/622/7/0`、tests `0/513/1216/46/4`；`lint:type-any:ratchet` 的 checked-in 上限同步为这些 current truth，`any` 继续保持 `0`，`ts-expect-error` 继续保持 `4`。
- 2026-06-08 options i18n PR/main merge type-ratchet 真值：当前合并树 `lint:type-any` 实测扫描 `1133` files，fresh overall `0/1113/1819/38/4`、src `0/613/628/7/0`、tests `0/500/1191/31/4`；`lint:type-any:ratchet` 的 checked-in 上限守住 overall `0/1125/1838/53/4`、src `0/613/628/7/0`、tests `0/513/1216/46/4`，本次只同步 src merge truth，`any` 继续保持 `0`，`ts-expect-error` 继续保持 `4`。
- 2026-06-07 video note stability 修复真值：`codex/aiiinob-video-note-stability-2026-06-07-integration` 解决了视频时间戳备注在第 6 个及后续 capture 上因 live draft flush、未 scoped editor stop、runtime mutation 绕过 draft sync 而不稳定的问题；最终行为要求新增时间戳、切换其他时间戳截图状态、勾选评论区文字、删除其他 capture、pagehide/visibility persistence 与 export preparation 均不得丢失任一 timestamp note，且截图状态切换不得 seek/pause/play 可见视频。该集成树已通过 `quality`、`verify:preflight`、`test:unit`、`tests/e2e/videoPanelFlow.test.ts` Chromium desktop、reader-panel browser E2E 与独立 closeout audit；P05/P06 的窄 helper extraction / test hardening 已在 workspace plan 中补充记录。
- 2026-06-12 P01 audit truth gate verification：`report-build-splitting` 现已识别 `.generated-*` release locale chunks；generated locale modules 仅承载 non-schema runtime messages 与 WebExtension static messages，schema/options copy 改由 `schemaMessages.generated.ts` + `@i18n/messages` consumer path 提供，不再回灌到 content/runtime locale chunks。当时 dev build release locale chunks 全部低于 `60 KB`：`de 34.7 KB`、`es-419 34.6 KB`、`es-ES 34.7 KB`、`fr 35.5 KB`、`it 33.5 KB`、`ja 37.9 KB`、`ko 35.3 KB`、`pt-BR 34.1 KB`、`ru 48.4 KB`、`zh-CN 29.7 KB`、`zh-TW 29.2 KB`；`audit:build:report`、`audit:locales:report` 与 `audit:performance:report` 均通过。

## 当前推荐执行顺序

本地前置守门：

```bash
npm run release:metadata:check
npm run quality
npm run verify:preflight
npm run typecheck:strict
```

i18n production copy 守门：

```bash
npm run build:dev
npm run test:i18n
npm run audit:i18n-hardcoded-user-copy
npm run audit:i18n-hardcoded-user-copy:check
npm run audit:i18n-uncatalogued-user-copy
npm run audit:i18n-uncatalogued-user-copy:check
node scripts/run-bounded-command.mjs --profile vitest-v1 -- run --config vitest.unit.config.ts tests/unit/i18n/hardcodedSurfaceCoverage.test.ts
```

`audit:i18n-hardcoded-user-copy` 只打印当前报告；`audit:i18n-hardcoded-user-copy:check` 是 standalone hard gate。`quality` 会先生成 `build/reports/production-build-graph.json` 再直接调用底层 check 脚本以复用同一个 graph；手动直接运行 `node scripts/audit-i18n-hardcoded-user-copy.mjs --check` 前必须先刷新 graph，普通本地使用仍优先 npm script。

`audit:i18n-uncatalogued-user-copy` 打印英文 uncatalogued-copy 报告；`audit:i18n-uncatalogued-user-copy:check` 是 hard gate，并已由 `quality` 与 `verify:preflight` 调用。新增英文产品 UI copy 必须先进入 catalog 或 typed descriptor；`defaultMessage`、`subtitle`、`hint`、`body` 等真实可见字段不能作为 raw English escape hatch。

浏览器与交互验真：

```bash
npm run test:e2e:browser:local-vault
npm run test:e2e:browser:smoke
npm run test:e2e:browser
npm run test:e2e:browser:reader-panel
npm run test:e2e:browser:state
npm run test:e2e:browser:architecture
npm run test:e2e:browser:video
npm run test:e2e:browser:parallel
npm run verify:stitch-secondary
npm run visual:test
npm run visual:test:parallel
```

Reader/video browser E2E command truth:

- `node scripts/run-bounded-command.mjs --profile playwright-v1 -- test tests/e2e/<file> --project=chromium-desktop` retains the verified Playwright runner behavior and selects `playwright.reader.config.ts` when no explicit `--config` is supplied.
- `playwright.reader.config.ts` starts the local Playwright web server, runs `build:dev`, and launches the lock-matched bundled Chromium without a system-browser channel or executable override, so reader/video browser E2E tests do not depend on a pre-existing `build/dist` or system Chrome.
- Visual browser tests remain owned by `playwright.config.ts` and `tests/visual/**`; all Chromium projects use the lock-matched bundled browser without a channel override.
- `playwright.bundled-chromium.config.ts` is the local-only collection for an already-provisioned lock-matched Playwright Chromium cache. Its canonical `node scripts/run-browser-test-shards.mjs bundled` route acquires the existing Playwright build lease, builds `build/dist-u02c2-bundled-chromium`, then runs the five-file browser E2E leaf before the six-file visual leaf across fixed ports `43103` / `43104` while retaining that lease and isolated outputs for the entire lifecycle. Both leaves derive their file selectors from the config's exact `testMatch` paths. This local run supplements the canonical CI suites. The E2E leaf includes the idle-content CSS pack route; extension leaves select the full bundled Chromium with `headless: false` plus Chromium `--headless=new`, without a channel or executable override.

Local Vault / release handoff checks:

```bash
npm run release:metadata:check
npm run clean
npm run build
npm run audit:release-surface:report
npm run audit:local-vault-release:report -- --browser chrome
npm run package:ci
npm run build:firefox
npm run audit:release-surface:report
npm run audit:local-vault-release:report -- --browser firefox
npm run package:firefox:ci
npm run release:chrome -- --zip <release.zip>
```

`build/dist` is a single-browser-target output. Run the Chrome Local Vault release
audit immediately after the Chrome production build, then rebuild for Firefox
before running the Firefox audit; do not reuse a Firefox build for Chrome audit or
a Chrome build for Firefox audit. `build:fast` / `build:firefox:fast` are only
acceptable when a surrounding standalone quality gate has already passed.

Local `release:chrome*` aliases are build/dry-run diagnostics; they are not the
authoritative live-delivery path. `.github/workflows/release-chrome-webstore.yml`
owns Chrome Web Store delivery. It accepts only a fresh first workflow attempt,
then an unprivileged `prepare` job reads the three public `ZENDIO_GA_*` values from
frozen repository/organization Variables, validates exact SHA/required CI, builds
an isolated package, and uploads one immutable artifact without credentials or a
protected Environment.

The isolated build owner reserves missing private workspace directories inside the
verified attempt: `build/dist-chrome` with `build/tmp-chrome`, or
`build/dist-firefox` with `build/tmp-firefox`. Workflows pass those exact paths to
both build and artifact preparation. Existing directories must still be owned,
canonical and mode0700; nonempty temporary directories and existing outputs are
rejected. The install owner creates only the npm installation scope, so callers
must not rely on it to provision build directories.

The separate `publish` job binds `environment: chrome-webstore-release`, downloads
the artifact by ID with digest mismatch fail-closed behavior, reauthorizes the
exact SHA/tree/package/lock/artifact tuple, and injects Chrome credentials only
into the single `chrome-publish-v1 --publish` mutation step. Once upload or publish
has started, an unknown response is `unknown-submission-state` and requires store
reconciliation; do not retry the workflow attempt. The contract is guarded by
`npm run audit:chrome-webstore-release:check`.

Both store adapters persist state as compact, recursively key-sorted JSON with a
trailing newline, using the same `canonicalCompactJson` owner as the command
boundary. Atomic replacement, file sync and state binding checks remain required.
Submission success and workflow success are separate facts: if a post-submission
check fails, inspect the durable state and reconcile with the store before taking
any further action. A completed submission must never be repeated to clear a
workflow failure.

GA production release public config is loaded from ignored
`.env.production.local` only for explicit local owner diagnostics. GitHub release
prepare jobs read the same public values from repository/organization Variables;
they do not receive Environment secrets. Chrome credentials belong only in the
protected `chrome-webstore-release` Environment and are exposed only to the
single publish mutation step.
The reusable owner commands are:

```bash
npm run analytics:validate:prod
npm run analytics:validate:prod:required
npm run analytics:smoke:delivery
npm run build:prod:ga
npm run package:prod:ga
npm run package:firefox:prod:ga
npm run build:firefox:prod:ga:ci
npm run package:firefox:ci
npm run release:prod:ga
node scripts/run-ga-owner-smoke.mjs --mode proxy --event runtime_harness_open
node scripts/run-ga-owner-smoke.mjs --mode directDebug --event runtime_harness_open
```

The file must only contain public build config (`measurementId`,
`transportMode`, `proxyEndpoint`). GA `api_secret` remains server-only in the
Cloudflare Worker secret `GA4_API_SECRET`.
`directDebug` is also proxy-backed: it requires an owner debug proxy endpoint and
must not call Google debug endpoints directly from the extension.
Runtime `enabled` is live OR semantics (`analytics || errorReporting`), but actual
sendability stays event-scoped: usage/product events require `analytics` consent,
and `extension_error` requires `errorReporting` consent.
`analytics:validate:prod` is a static/public-config + owner env sanity check; it
now validates the tracked transport/consent contract, proxy-only negative guards,
and public env shape, but it still does not prove real GA property delivery,
DebugView visibility, or server-side `api_secret` injection. If
`.env.production.local` is absent, the validator still runs and reports missing
public values as warnings.
The Chrome prepare job fails closed on missing public repository/organization
Variables or non-`proxy` transport before any production package is built.
`analytics:validate:prod:required` runs the same contract but is the strict CI /
release automation entry: it does not load `.env.production.local`, requires
canonical `ZENDIO_GA_MEASUREMENT_ID` / `ZENDIO_GA_TRANSPORT_MODE` /
`ZENDIO_GA_PROXY_ENDPOINT`, and requires `ZENDIO_GA_TRANSPORT_MODE=proxy`. The
`build:firefox:prod:ga:ci` 不加载 `.env.production.local`；release prepare 只注入
public repository/organization Variables，构建完成后交给未签名、packaging-only
`package:firefox:ci`。
`audit:ga:proxy-contract` / `audit:ga:docs` / `audit:ga:legacy-api` are
deterministic static gates and are wired into `quality` and `verify:preflight`.
`audit:ga:client-secret` scans client runtime `src/**` plus the current
`build/dist` for secret-like GA tokens and direct Google Measurement Protocol
endpoints. `audit:ga:release-surface` scans the same `build/dist` surface and
can additionally check Chrome ZIP / Firefox XPI archives via repeated
`--archive <path>` arguments for secret/direct-endpoint leaks and debug success
log payload exposure. Neither gate requires live proxy success or owner-only
credentials.
`analytics:smoke:delivery` is an opt-in owner-run proxy acceptance smoke. It is
not wired into `quality`, `verify:preflight`, build, package, release, or CI.
By default it skips cleanly when the public env is incomplete; `--require-env`
turns incomplete env into failure; `--dry-run` prints only a redacted summary;
`--event-name` is limited to allowlisted synthetic events. It never accepts
`api_secret`, never prints event params, and refuses direct Google Measurement
Protocol hosts.
Successful production proxy sends are intentionally silent in the console. Only
`directDebug` emits `[analytics-events] Event sent (debug):` with a summary
(`eventName`, `transportMode`, `responseStatus`, validation message count) and
never logs event params.
`analytics_client_id` and `analytics_session_id` are local-only storage keys
until the relevant event-class consent and public config make a send possible;
`clearAllData()` / analytics data clear removes both ids.
Public-safe analytics operations are documented in
[`analytics-operations-runbook.md`](./analytics-operations-runbook.md). Real GA4
property links, Cloudflare account evidence, dashboard URLs, screenshots,
deployment records, rollback records, and owner platform incident notes belong
in private ops assets, not this product repository.

## GA / Video Targeted Checks

```bash
npm run analytics:validate:prod
npm run analytics:smoke:delivery -- --dry-run
npm run audit:ga:proxy-contract
npm run audit:ga:docs
npm run audit:ga:legacy-api
npm run audit:ga:client-secret
npm run audit:ga:release-surface
node scripts/run-ga-owner-smoke.mjs --mode proxy --event runtime_harness_open
node scripts/run-ga-owner-smoke.mjs --mode directDebug --event runtime_harness_open
node scripts/run-ga-owner-smoke.mjs --help
node scripts/run-bounded-command.mjs --profile vitest-v1 -- run --config vitest.unit.config.ts tests/unit/scripts/runGaOwnerSmoke.test.ts tests/unit/scripts/analyticsDeliverySmoke.test.ts
node scripts/run-bounded-command.mjs --profile vitest-v1 -- run --config vitest.unit.config.ts tests/unit/background/analyticsEvents.test.ts tests/unit/shared/errors/analytics/index.test.ts tests/unit/shared/errors/analyticsConfig.test.ts
node scripts/run-bounded-command.mjs --profile vitest-v1 -- run --config vitest.unit.config.ts tests/unit/content/video/videoScreenshotCacheRepository.test.ts tests/unit/content/video/videoScreenshotCacheBackgroundClient.test.ts tests/unit/content/video/VideoSession.test.ts tests/unit/content/video/videoFrameScreenshot.test.ts tests/unit/background/visibleTabScreenshot.test.ts tests/unit/background/runtimeMessages.test.ts
node scripts/run-bounded-command.mjs --profile npm-script-browser-v1 -- test:e2e:browser:video
```

Use these commands to validate the settled GA consent/transport contract and the
video screenshot intent-to-attachment path. `report-ga-docs-contract` binds
`ga4-telemetry-reference.md`, `google-analytics-dashboard-setup.md`, and
`analytics-operations-runbook.md` to the current schema / proxy contract and
public-safe secret guidance; it does not prove real GA property delivery,
DebugView visibility, owner retention settings, or server-side `api_secret`
injection.
`analytics:validate:prod` remains the static/public-config contract check, and
`analytics:smoke:delivery` only proves that an owner proxy accepted a synthetic
event under the current public env. For package/release surfaces, run
`npm run package:prod:ga` or `npm run package:firefox:prod:ga` first, then pass
the produced archive path(s) to
`npm run audit:ga:release-surface -- --archive <zip-or-xpi>`. Chrome ZIP and
Firefox XPI must be scanned against their own artifacts; do not reuse the wrong
browser target output. `run-ga-owner-smoke.mjs` is an owner CLI harness: it
rejects client-side secret env vars, sends only to the configured proxy endpoint,
and prints a redacted summary. Its local output proves request shape and local
proxy behavior only; it does not prove real GA property delivery, DebugView
visibility, or server-side `api_secret` injection unless the owner adds external
evidence. Screenshot attachment templates still plan only export-time output
paths / Markdown URLs; durable draft state persists `screenshotRequested` plus
metadata-only `screenshotRef`, while screenshot bytes now live in the
background-owned extension IndexedDB Blob cache. Legacy `storage.local` base64
cache rows are compatibility-only and are best-effort migrated/cleaned on valid
loads. Runtime message boundaries remain JSON-safe via serialized binary
content; cache hits restore without immediate visible-video seek; legacy
ref-less drafts plus missing/expired/corrupt refs fall back to low-concurrency
screenshot preparation. No idle zip/archive packing is implemented.

## 当前 Lint / Type 债务真值

2026-05-29 post-remediation governance truth:

- `npm run lint -- --quiet`：通过，当前没有 ESLint error。
- `npm run lint:warnings-guard`：2026-06-18 GA telemetry post-main quality fresh run 通过；checked-in baseline 为 `160`，当前 warning 总数为 `159`，gate 输出为 `Warning 总量下降 1 条（现在 159 条）`。当前规则族为 `@typescript-eslint/require-await: 111`、`@typescript-eslint/no-unsafe-assignment: 23`、`@typescript-eslint/no-unsafe-return: 6`、`@typescript-eslint/no-floating-promises: 1`、`@typescript-eslint/no-unsafe-member-access: 12`、`@typescript-eslint/no-unsafe-argument: 4`、`@typescript-eslint/no-unsafe-call: 1`、`@typescript-eslint/no-misused-promises: 1`。
- `npm run lint:warnings-report`：会重写 `tools/baselines/lint-warnings.json`，不得在普通里程碑中随手运行后遗留 diff；只在有意同步 warning truth 时运行。
- 当前 fresh warning 主要规则族：`require-await`（`111`）与 unsafe type warnings（`no-unsafe-assignment: 23`、`no-unsafe-return: 6`、`no-unsafe-argument: 4`、`no-unsafe-member-access: 12`、`no-unsafe-call: 1`）。
- `npm run lint:hardcoded`：通过；当前为 `0` hardcoded findings，且已接入 `quality` 与 CI。
- `npm run lint:type-any`：2026-06-18 GA telemetry post-main integration fresh run 扫描 `1285` files；fresh overall 为 `any: 0`、`unknown: 1190`、assertions `1996`、non-null assertions `50`、`ts-expect-error: 3`；src 为 `0/668/715/9/0`；tests 为 `0/522/1281/41/3`。
- `scripts/audit-types.mjs` 支持 overall 阈值参数 `--max-any`、`--max-unknown`、`--max-assertions`、`--max-non-null`、`--max-ts-expect-error`，并支持 scoped 阈值参数 `--max-src-*` / `--max-tests-*`。
- `npm run lint:type-any:ratchet`：checked-in 上限为 overall `0/1190/1996/50/3`、src `0/668/715/9/0`、tests `0/522/1281/41/3`，并已接入 `quality` 作为 type-debt hard gate；2026-06-18 GA telemetry post-main integration fresh run 通过。此次同步只反映 GA integration 合入 current `origin/main` 后的 exact current truth，`any` 继续为 `0`，overall / tests 的 non-null 与 `ts-expect-error` 上限较旧值收紧，且 tests 下降不得抵消 src 增长。
- `npm run audit:platform-boundary:report`：通过，当前为 `148` findings（composition-root `11`、offscreen-local-vault-permission-root `1`、platform-adapter `93`、shared-runtime-helper `23`、type-only `20`）；仍是 report-only，不得表述为 hard gate。
- `npm run audit:non-production-source:report`：在先运行 `npm run audit:production-build-graph:report` 后通过。P01 修复了 `resolveSourceImport()` 对 `?inline` / `#hash` specifier 的 owner 解析，`src/content/video/video-control-bar.css` 不再误报为 `migrate-test-owner`。当前 decision counts 为 `retain-production: 685`、`migrate-import-owner: 137`、`retain-production-facade: 16`。

## 当前构建预算真值

`npm run audit:build:report` 当前执行以下预算。2026-06-16 i18n hardcoded
follow-up 将 AI chat runtime parser per-platform wrapper chunks 合并到一个
lazy `runtimePlatformParsers-*` boundary，并在 P3 follow-up 切断
`aiChatExtractor.ts -> parse.ts -> registry.ts -> platform parsers` 静态路径
后，chunk count gate 已从 P15 的 warning `118` / hard stop `120` 收紧为
warning `108` / hard stop `118`；2026-06-20 Options/onboarding closeout 将
首启页 bootstrap 与轻量资源弹窗作为保留 lazy surface，同步为 warning `118`
/ hard stop `122`。entry/shared/YAML size gates 未放宽。

- `content/index.js <= 1 KB`
- `content/runtime.js`: warning target `58,564` raw bytes；hard stop `58,752` raw bytes
- `options/index.js <= 12 KB`
- `onboarding/index.js`: warning target `17,377` raw bytes；hard stop `17,633` raw bytes
- 任一 chunk `<= 320 KB`
- 最大 shared chunk `<= 213 KB`
- 第二大 shared chunk `<= 136 KB`
- 第三大 shared chunk `<= 133 KB`
- locale chunk `<= 68 KB`
- `yaml-config <= 70 KB`
- `chunk count`: warning target `118`；hard stop `122`
- 当前 `M4` 口径以“保住已验真的 retained set”为准，不再强制证明旧版单批文件数预算

2026-05-29 Plan 11 G3 dev build truth:

- `npm run verify:preflight` 后的 `npm run audit:build:report` 通过
- `build/dist/content/runtime.js`: `53.1 KB`（raw `54,375` bytes；raw stop gate `56,320`）
- `build/dist/options/index.js`: `997 B`
- `build/dist/onboarding/index.js`: `12.3 KB`
- chunks: `103`
- 2026-05-22 review gap patch 在 Node `v20.20.2` / npm `10.8.2` 下补跑并通过 Chrome `npm run build` -> `npm run audit:local-vault-release:report -- --browser chrome`、Firefox `npm run build:firefox` -> `npm run audit:local-vault-release:report -- --browser firefox`
- `src/shared/errors/analytics/analyticsConfig.ts` is tracked as a non-sensitive disabled default; clean checkout no longer needs a copied ignored local analytics file for typecheck/build.

2026-06-05 GA production telemetry P13 final build truth:

- `quality` 与 `verify:preflight` 在 Node `v20.20.2` 下通过
- `build/dist/content/runtime.js`: `54.9 KB`（raw `56,170` bytes；raw stop gate `56,320`）
- `build/dist/options/index.js`: `997 B`
- `build/dist/onboarding/index.js`: `15.8 KB`（raw `16,200` bytes）
- chunks: `109`
- GA content/onboarding telemetry now lives behind lazy `clipFlowAnalytics-*` / `onboardingAnalytics-*` chunks so entry bundles remain within the existing release gates.

2026-06-06 session-draft current-main reintegration build truth:

- `quality`、`verify:preflight`、Chrome `build`、Firefox `build:firefox`、release surface audits 与 Chrome/Firefox Local Vault release audits 在 Node `v20.20.2` 下通过
- dev `build/dist/content/runtime.js`: `54.9 KB`（raw `56,170` bytes；raw stop gate `56,320`）
- dev chunks: `110`
- Chrome production fast `build/dist/content/runtime.js`: `47.6 KB`
- Chrome production fast chunks: `91`
- 详细 build/hotspot 数值以 [`performance-baseline.md`](./performance-baseline.md) 为准

2026-06-08 options i18n PR/main merge build truth:

- `quality`、`verify:preflight`、Chrome `build:fast`、`build:dev` 与 `audit:build:report` 在 Node `v20.20.2` 下通过
- dev `build/dist/content/runtime.js`: `56.0 KB`（raw `57,348` bytes；raw stop gate `57,348`）
- dev chunks: `114`
- performance coverage: trackedSourceFiles=`726`、hotspotsOver250=`95`、registeredLineBudgets=`113`
- `sessionDraftAutoRestore-*` 作为 lazy chunk 承载页面进入后的 reader/video draft 自动恢复，不再把恢复实现本体压入 content 主入口

2026-06-09 video screenshot/session stability final build truth:

- `quality`、`verify:preflight`、P01 attachment + 视频专项 Vitest `11` 文件 / `201` tests 与 `videoListenerScope.browser.test.ts` Chromium `11` tests 在 Node `v20.20.2` 下通过
- dev `build/dist/content/runtime.js`: `56.0 KB`（raw `57,348` bytes；raw stop gate `57,348`）
- dev chunks: `116`
- shared Top 3: `134.9 KB` / `128.1 KB` / `82.8 KB`
- `chunks/runtimeEntry-*.js`: `240.5 KB`
- `chunks/videoSessionControllers-*.js`: `85.6 KB`
- `chunks/videoLazyRuntime-*.js`: `44.8 KB`
- `chunks/videoScreenshotPreparationQueue-*.js`: `18.0 KB`
- performance coverage: sourceFiles=`733`、hotspotsOver250=`94`、registeredLineBudgets=`113`
- `videoScreenshotPreparationQueue-*` 是截图准备实现的显式 lazy split；chunk count gate 只为该 split 与小型 shared screenshot-intent bridge 同步，entry/shared/locale/YAML size gates 未放宽

2026-06-17 video screenshot cache main integration build/type/regression historical checkpoint:

- 本轮集成保留 `node scripts/run-bounded-command.mjs --profile playwright-v1 -- test tests/e2e/videoPanelFlow.test.ts --project=chromium-desktop` 作为视频截图混合缓存 browser truth；该文件覆盖 reload、关闭页面后同 context 重开、关闭 persistent browser context 后用同一 `userDataDir` relaunch，以及删除 capture 后 IndexedDB cache entry 清理。
- P06 inherited restored-screenshot focused proof 与 P07 reader browser proof 继续作为历史补充证据；本轮不改变 production 截图 bytes owner，不把 Blob/data URL 写回 durable session draft。
- 该日期化 checkpoint 的 focused Vitest `5` 文件 / `79` tests、`VideoSessionDraftController.test.ts` `21` tests、`VideoSession.test.ts` `96` tests 与 Chromium `videoPanelFlow.test.ts` `3` tests 通过。`lint:type-any:ratchet` fresh overall `0/1141/1954/50/3`、src `0/627/692/9/0`、tests `0/514/1262/41/3`；`lint:warnings-guard` baseline `160`；English uncatalogued-copy audit 当时输出 `scanned=583 findings=0 unexpected=0 staleAllowlist=0`。
- Fresh build/performance truth 已由 2026-06-18 GA telemetry acceptance gap fix 重新同步到 [`performance-baseline.md`](./performance-baseline.md)：production `content/runtime.js` raw `50,027` bytes、`onboarding/index.js` raw `10,023` bytes、chunks `104`；dev `content/runtime.js` raw `58,508` bytes、`onboarding/index.js` raw `17,566` bytes、chunks `118`；release-surface `Files=173`；performance `sourceFiles=814`、`hotspotsOver250=108`、`registeredLineBudgets=136`。

## 核心命令

开发中的定向回归可使用现有固定入口，例如
`node scripts/run-bounded-command.mjs --profile vitest-v1 -- run --config vitest.unit.config.ts tests/unit/scripts/boundedCommand.test.ts`。
命令边界测试的 npm lifecycle fixture 直接读取当前 Node 与相邻 npm 的真实路径；每个用例仍创建独立 attempt/config，并调用生产 resolver 重新验证运行时身份和配置准入。构造测试输入不再额外执行一次完整 runtime discovery；没有缓存生产准入结果，也不缩减真实子进程、失败断言或最终全量门禁。

真实负载性能测量使用独立手动入口：先经 `npm-script-build-v1` 运行 `build:fast`，
再执行 `node scripts/run-bounded-command.mjs --profile npm-script-browser-v1 -- test:e2e:browser:performance`。
该入口以单 worker 测量生产产物，不自行重建或重试，不加入常规 CI 耗时门槛；采样边界、
原始输出和环境限制见 [`performance-baseline.md`](./performance-baseline.md)。

- `npm run build:dev`
- `npm run build`
- `npm run typecheck:app`
- `npm run typecheck:tests`
- `npm run typecheck:strict`
- `npm run test:unit`
- `npm run test:e2e`
- `npm run test:e2e:browser`
- `npm run test:e2e:browser:smoke`
- `npm run test:e2e:browser:reader-panel`
- `npm run test:coverage`
- `npm run test:i18n`
- `npm run lint:hardcoded`
- `npm run audit:locales:report`
- `npm run visual:test`
- `npm run verify:runtime`
- `npm run report:release-summary`
- `npm run audit:local-vault-release:report`
- `npm run audit:release-surface:report`

## 正式代码入口

- foundation：`src/ui/foundation/*`
- primitives：`src/ui/primitives/*`
- neutral runtime / surfaces：`src/ui/stitch-runtime/*`、`src/ui/stitch-surfaces/*`
- retained shared host helpers：`src/ui/foundation/style-host/*`、`src/ui/hosts/content/contentDialogFocus.ts`、`src/ui/hosts/shared/contract.ts`
- exact retained usage-chart owner：`src/ui/domains/usage-chart/*`；不授权恢复 generic domain/pattern layer
- Options mainline audit：`audit:options-mainline:report` 使用 TypeScript AST 检查生产 patch/ack 链：persistence 的 readonly patches 与 store Promise 传递、controller 等待保存后才确认 intent/报告成功、store 等待 repository.patch 并返回经规范化的 authoritative acknowledgement。此静态契约忽略格式与注释差异；retired repository/sectionRegistry、single persistence adapter 和 section 直接写入限制继续生效。section 禁止直写的 source rule 由生产扫描与合成故障测试共用；测试直接提供源文本，不虚构退役目录中的文件消费者。行为正确性仍由 Options persistence/controller 的单元与浏览器路径验证。
- Options 主链：`src/options/index.ts -> src/options/app/bootstrap.ts`
- Options 持久化：`optionsDraftSession.ts` 持有 authoritative snapshot/revision 与逐路径 edit generation；`optionsController.ts` 经 `optionsStore.save()` 发送 scoped patch，`optionsControllerDurability.ts` 串行持有写入与 page-exit flush。失败 admission 由新的用户交互或显式 bounded flush 重新接纳；dirty intent 清空时同步丢弃 blocked/pending 状态。`productionStitchAuthoritativeRebase.ts` 负责 mounted view 的局部重投影与 dirty/invalid widget 保护，不能用完整旧 draft 覆盖远端快照
- Local Vault 事务：`src/background/services/optionsMutationCoordinator.ts` 的 FIFO 在 mutation 前完成 privacy、Local Vault recovery 与 migration；初始化失败后允许下一次外部请求重新进入 barrier。`src/shared/config/deviceLocalVaultCleanupJournal.ts` 与 `deviceLocalVaultRecovery{Schema,Codec,Transaction}.ts` 持有 v3 journal；`deviceLocalVaultBindingCommitter.ts`、`deviceLocalVaultAuthoritativePublication.ts`、`deviceLocalVaultCleanupExecutor.ts` 分别负责 binding、repository publication 与 commit 后 cleanup。对应 unit 入口在 `tests/unit/background/optionsMutationCoordinator.test.ts`、`tests/unit/infrastructure/ChromeOptionsRepository.test.ts` 和 `tests/unit/shared/deviceLocalVault*.test.ts`
- Video bootstrap：`src/content/clipper/services/selectionController.ts` 调用 `src/content/video/application/videoSessionPort.ts` 的 `resolveVideoDestinationBootstrap()`，先 await session start，再 ingest capture；选择来源由 `destinationBootstrap.provenance` 显式携带。专项 unit 入口为 `tests/unit/content/selectionController.test.ts` 与 `tests/unit/content/video/VideoSession.test.ts`
- content 主链：`src/content/index.ts -> src/content/runtime/*`
- 动态导出目标事件：`surfaceChrome.ts` 将选择 action 绑定在稳定的 `.export-destination-options` 容器；实时 reconciliation 克隆新按钮时不会复制原生监听器，因此 Clipper 从真实事件目标解析容器内未禁用的按钮。Reader/Video 克隆 surface template 后仍由各自现有根事件 owner 单次分发，不额外绑定选择监听。回归入口为 `exportDestinationState.test.ts`、`clipperDialog.test.ts` 与 `sessionPanelsIncremental.browser.test.ts`；覆盖新增 Vault 的嵌套点击、显式 A 在默认值变为 B 后保留，以及首个 Video 视图和持久化 draft。

## 已降级为兼容壳的入口

- `src/content/video/session.ts`
- `src/content/video/platforms/bilibiliPlatform.ts`

## MCP / 本地浏览器调试入口

生产构建与发布包默认不包含 harness 入口；`build:dev` / dev server 保留以下 harness 页面用于本地浏览器调试：

- `http://localhost:4173/options/index.html`
- `http://localhost:4173/onboarding/index.html`
- `http://localhost:4173/content-orchestrator-harness.html`
- `http://localhost:4173/runtime-observability-harness.html`
- `http://localhost:4173/interaction-contract-harness.html`

## Microsoft Edge distribution

Edge shares Zendio's Chromium MV3 manifest, service worker, content runtime and
platform services. The existing browser detector recognizes `Edg/`; no parallel
Edge API adapter or additional permission is needed. Chrome and Firefox keep their
current build and release entrypoints.

From a checkout with the pinned Node/npm versions and installed dependencies:

```bash
node scripts/run-bounded-command.mjs --profile npm-script-build-v1 -- build:edge
node scripts/run-bounded-command.mjs --profile npm-script-build-v1 -- package:edge:ci
```

`build:edge` runs production quality checks, then writes `build/dist-edge` through
`scripts/build.mjs`. `package:edge:ci` packages that existing output as
`Zendio-All in Obsidian-v<version>-edge.zip`, with the same license preparation,
archive audit and harness/pseudo-locale exclusions as Chrome. `package:edge`
combines those two operations. `build:edge:fast` is for an outer owner that has
already completed the applicable quality checks; it does not certify a release.
The ordinary Edge package path does not invoke Chrome Web Store or AMO submission.

For an Edge store submission, put the same three public `ZENDIO_GA_*` values used
by release automation in ignored `.env.production.local`, then run:

```bash
node scripts/run-bounded-command.mjs --profile npm-script-build-v1 -- build:edge:prod:ga
node scripts/run-bounded-command.mjs --profile npm-script-build-v1 -- package:edge:ci
```

The production entry first runs the existing strict public-config validator. It
rejects missing canonical values, secrets and non-proxy transport before touching
the build output. It then runs the full quality owner and shared Chromium build.
The env file contains no store credentials or server-side GA API secret. The
ordinary `build:edge` entry remains suitable for sideloading with analytics off.

The protected GitHub Environment `edge-addons-release` holds `EDGE_CLIENT_ID` and
`EDGE_API_KEY` as secrets, plus `EDGE_PRODUCT_ID` and the three public `ZENDIO_GA_*`
variables. It requires maintainer review and permits `main` branches and `v*` tags.
These credentials support Microsoft's Publish API v1.1. The key visible on
2026-10-23 expires on **2026-11-24**; the maintainer must renew it in Partner Center
and update the Environment secret before expiry. Never print the key in logs.

`.github/workflows/release-edge-addons.yml` is the automatic package-update entry.
A new `v*` tag triggers it independently of Chrome and Firefox; manual dispatch
requires the exact current `main` SHA. It reuses the existing credential-free
Chromium prepare owner, required main CI and immutable artifact format. The
protected `edge-addons-release` job downloads the prepared artifact by ID, fails
on a digest mismatch, verifies it again and reauthorizes its source. Only
`edge-publish-v1` receives the Edge credentials. Existing Environment reviewer
approval is still required; automation does not bypass it.

The Edge adapter checks the shared MV3 manifest, version, store-controlled updates
and localized branding, uploads the ZIP once, waits for successful upload
processing, then submits certification notes once. It records the upload and
submission operation IDs in `zendio-edge-submission-state-v1`. `PENDING_REVIEW`
means submission accepted, not public availability. A timeout, rejection or unknown
response after mutation requires reconciliation; do not rerun the workflow or
try a second request encoding. Notes follow the form field in Microsoft's complete
PowerShell example; the documentation's JSON/plain-text descriptions differ.
The first future automatic submission must be checked in Partner Center to confirm
the notes and review status. Do not resubmit 0.3.4 to test the new workflow.

### Required manual fallback

For **every release**, account for Edge separately. If the automatic workflow is
absent, blocked, unsuccessful, has expired credentials, or lacks a confirmed
submission receipt, the release is not complete for Edge. First check Partner
Center and any saved operation IDs. If the intended version is already In review
or Live, record that state and do not upload again. Otherwise, upload the verified
versioned Chromium ZIP in the existing product's Packages page, confirm its
version and Complete status, review the draft, enter fresh certification notes,
click the final Publish action, and verify In review. Retain the package SHA-256
and distinguish the submitted version from the publicly available version.

Initial publication and listing metadata (descriptions, screenshots, markets and
privacy declarations) still require Partner Center; the API updates packages and
submits the current draft. Review pending listing changes before approving the
protected job. Build/package success and a GitHub Release are not Edge submission.
On **2026-10-23**, version **0.3.4** was submitted manually and confirmed **In review**;
**0.3.3** remained Live. This is independent of the first future automated submission.

Official API contracts: [overview and complete example](https://learn.microsoft.com/en-us/microsoft-edge/extensions/update/api/using-addons-api)
and [operation/status reference](https://learn.microsoft.com/en-us/microsoft-edge/extensions/update/api/addons-api-reference).

### Compatibility and store preparation

Microsoft's [Chrome extension porting guide](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/port-chrome-extension)
and [supported APIs](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/api-support)
were checked on 2026-09-12:

| Requirement                | Zendio implementation                                                                                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Supported extension APIs   | Uses the existing Chromium `chrome.*` namespace. Runtime, storage, tabs, scripting, action, context menus, downloads, notifications and MV3 offscreen APIs are supported. |
| MV3 background             | The shared manifest uses `background.service_worker`; Edge packaging rejects a Firefox background or Firefox-specific settings.                                           |
| Store update routing       | The generated manifest has no `update_url`; Edge packaging rejects an added value so the store controls updates.                                                          |
| Store name and description | Zendio branding is browser-neutral. Edge packaging checks every packaged locale and rejects Chrome branding in these fields.                                              |
| Native messaging           | Zendio does not use `connectNative`/`sendNativeMessage`, so no native-host `allowed_origins` migration is needed.                                                         |
| Local Vault access         | Uses the same user-selected folder, permission and offscreen write path as Chrome; REST remains available as fallback.                                                    |

For a real browser check, follow Microsoft's [sideloading instructions](https://learn.microsoft.com/en-us/microsoft-edge/extensions/getting-started/extension-sideloading):
open `edge://extensions`, enable Developer mode, choose **Load unpacked**, and select
`build/dist-edge`. Check Options persistence after reload, a local-only Vault,
selection clipping and comments, reader/video sessions, and header links opening
Options in a new tab. Also inspect the extension's error list and a saved Markdown
file; a loaded icon alone does not prove the write path.

Playwright's [extension testing documentation](https://playwright.dev/docs/chrome-extensions)
notes that branded Chrome and Edge removed the command-line flags used for loading
extensions. Bundled Chromium automation therefore remains a shared-runtime check;
it is not a substitute for native Edge sideload evidence.

Microsoft's [publishing guide](https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension)
requires a Partner Center developer account, the ZIP, listing metadata, permission
justifications and applicable privacy disclosures, followed by certification.
The local build/package commands do not perform those account or submission steps.
Use public production telemetry configuration only when explicitly preparing a
store release; a local build without it remains suitable for functional testing.

### AI message image capture verification

AI message images use the existing attachment writers; see the message-image
contract in `en/guides/AI_CHAT_PARSER_MAINTENANCE.md`. The browser state suite also
runs `aiChatImageAttachments.browser.test.ts`, which starts at the production AI
extractor and inspects REST, native download and local-vault bytes and links.

The feature adds three validated untrusted-message type boundaries: request guard,
RPC reply, and reply validator. The verified predecessor counted1189 `unknown`
uses (src667/tests522). The exact feature registration is overall1192/src670;
the test budget stays522 and every `any`, assertion, non-null and suppression
budget stays unchanged. Do not replace these `unknown` boundaries with unchecked
trusted types or hide them in aliases to reduce the count. Future growth still
fails the ratchet. Physical-line registrations separately cover the cohesive
transcript/image owners and generated error catalog; runtime, byte, window and
build chunk limits retain their existing policies.

### AI image audit correction budgets

The image audit follow-up registers the exact physical sizes of two existing
owners: `aiChatImagePreparation.ts` 288 lines (previously 283), and `kimi.ts` 306
(previously 258). The preparation owns same-source in-flight acquisition and
canonical-byte sharing; the Kimi parser owns common non-overlapping message roots
and complete body-fragment selection. The performance regression preserves both
previous registrations before checking historical budgets. Runtime, byte, window,
chunk, type and concurrency limits remain unchanged.

The PR #88 / AI chat integration additionally registers `chatgptMessages.ts` at
253 physical lines. Its existing message owner now shares body selection and
standalone role-header classification between inference and cleanup, and rejects
marked bodies with unresolved roles. The historical budget regression removes
this new registration before normalizing prior image, Reader and Video changes.
Other runtime, type and build limits remain unchanged.
