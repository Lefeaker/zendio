[English](README.md) | [日本語](README.ja-JP.md)

<p align="center">
  <a href="https://zendio.sxnian.com/"><img src="marketing/banner.png" alt="Zendio · 静心输入，深思输出。" width="100%" /></a>
</p>

# Zendio 0.4.0

**21 个网课平台** · **57 种语言及地区选项** · **本地 Markdown 笔记**

上网课、听视频播客时，把课件截图、时间点和自己的问题记在一起。复习时，点一下笔记里的链接，就能回到当时那一课。Zendio 也能把网页文章、阅读批注和 AI 对话整理成可编辑的 Markdown 文件，存进本地 Obsidian 仓库或下载目录。

**[安装 Chrome 版](https://chromewebstore.google.com/detail/eoohmbhdepgknfemajanfaejmonckgmo) · [安装 Edge 版](https://microsoftedge.microsoft.com/addons/detail/oogaldhpamhgeeloehndhcgjkijkbocm)**

[官网](https://zendio.sxnian.com/) · [0.4.0 更新说明](https://github.com/Lefeaker/zendio/releases/tag/zendio-0.4.0) · [反馈问题](https://github.com/Lefeaker/zendio/issues)

Chrome 和 Edge 商店的更新进度各自独立，可安装版本以商店页面为准。[Firefox 附加组件商店](https://addons.mozilla.org/firefox/addon/zendio/)仍提供旧版，尚未包含本次网课适配。

## 跟着一节网课做笔记

1. 在 Chrome 或 Edge 中打开支持的课时页。点击输入框外的空白处，按 **Alt+V** 打开视频面板。
2. 看到想再研究的课件时，记下时间点，写下问题，选择是否保留截图。
3. 点击面板右上角的 **⇄** 切换到 Markdown 正文，修改批注、粘贴图片。编辑时可以撤销和重做。
4. 结束会话并打开保存的笔记。复习时，点击时间戳链接回到原课时。

<details>
<summary>查看已适配的 21 个网课平台</summary>

- **在线课程** — Coursera、Udemy、edX、Khan Academy、Udacity、LinkedIn Learning、Pluralsight
- **开放课程与编程** — MIT OpenCourseWare、Open Yale Courses、Harvard CS50、freeCodeCamp、台湾大学开放式课程、新竹清华大学开放式课程
- **创意与技能** — Domestika、Skillshare、MasterClass
- **中文学习平台** — 中国大学 MOOC、学堂在线、慕课网、智慧树、国家中小学智慧教育平台

</details>

实际可用功能取决于课时页和播放器。部分课程需要登录或订阅，受保护的视频可能无法截图。

> **从源码构建前请注意**：0.4.0 的网课适配包含在 Chrome 和 Edge 商店版中。公开仓库及 GitHub 自动生成的 **Source code** 压缩包不包含这些适配。[发布页](https://github.com/Lefeaker/zendio/releases/tag/zendio-0.4.0)提供更新说明和商店链接，没有浏览器安装包。

## v0.4.0 更新

- Chrome 和 Edge 商店版新增 21 个网课平台的课时适配，支持时间点、截图和课时回链。
- 阅读和视频面板可以在摘录列表与 Markdown 笔记本之间切换。导出前可直接编辑正文、粘贴图片、修改批注，手写脚注保留原编号。
- 在支持的视频页中，焦点离开输入框后可按 Alt+V 打开视频模式。设置页的资源弹窗可按 Esc 关闭。
- 重开草稿时，时间戳和截图仍与对应视频关联。草稿超过 512 KiB 时，请在关闭页面前复制正文并另存图片。
- 直接写入本地目录时，遇到同名笔记会另存为 `笔记 (1).md` 等编号文件，同一网址重复保存也会保留旧文件。REST 仍写入模板指定的路径。
- 片段保存失败时会重新打开批注框。结果不确定时，请先核对保存位置，再决定是否重试。临时批注仅在当前页面保留，刷新前请先复制。
- 界面提供 57 种语言及地区选项，支持从右向左排版。在桌面 Chromium 浏览器中，可到「存储」查看当前可用的仓库连接方式。

[历史版本](https://github.com/Lefeaker/zendio/releases)

## 当前能力

- 设置与首次引导支持 57 种语言及地区变体、亮色 / 暗色 / 跟随系统主题，以及自适应控件。
- Chrome 和 Edge 可以直接写入你选择的本地目录。仅绑定本地目录即可作为可用仓库，无需填写 REST URL 或 API 密钥；Firefox 通过 Obsidian Local REST API 直接写入仓库。
- 不连接仓库也可以下载 Markdown 文件。
- 视频模式支持 YouTube 和哔哩哔哩上的长视频与视频播客，Chrome 和 Edge 商店版还支持网课笔记。
- 在阅读或视频面板右上角，点击折叠按钮左侧的 ⇄ 可以将整个内容区切换为 Markdown 笔记本。再次点击可返回高亮或时间戳列表。编辑区直接呈现要导出的正文，包括高亮、批注、时间戳和截图。可以在光标处粘贴图片，直接编辑正文或替换为自己的笔记。修改随会话草稿保存，导出时保留正文顺序，图片作为附件写入。YAML 仍由设置生成。视频时间戳第一次按退格或 Delete 会选中整条链接，再按一次移除。选中截图后按删除键即可隐藏，旁边的绿点会变橙；点击橙点可恢复截图。
- 图片粘贴失败时，完成操作会暂停。请核对正文，重新粘贴缺失的图片，再关闭错误提示并点击完成。关闭提示表示已确认，未插入的图片不会随正文导出。
- 开始编辑后，全文笔记保留当前正文。网页后来新增的段落不会自动进入笔记。手动新增的高亮会作为摘录加入，修改已关联的批注会同步到列表。摘录列表支持批注自动换行，按 Shift + Enter 插入换行，按 Enter 提交。速记浮窗可用 Esc 关闭，同一视频页面重新打开时保留尚未提交的文字。已有的手写脚注编号会留给正文，新批注会避开这些编号。反引号或波浪线围栏里的图片和批注示例按代码显示。图片粘贴失败的提醒会随草稿恢复。
- 批注不设固定字数上限。较大的批注会尝试无损压缩，每份会话草稿的完整存储上限为 512 KiB。若草稿保存失败，刷新可能丢失最新编辑。请先复制面板只读框中的 Markdown，再缩短正文或分段保存。复制的文字不包含图片文件。需要保留图片时，请在笔记本中右键另存已加载的图片，关闭页面前确认保存结果。若确定要放弃本次会话，点击取消也会清除已保存的该会话草稿。
- 阅读和视频草稿支持最近 48 小时内、最新 5 个页面、每页 20 条可恢复内容的自动恢复。此条数限制针对结构化摘录和截图控件。超出时，恢复后的笔记本会显示保留条数与原条数，手写文字不会因为条数限制被裁切。
- 文章、视频、片段、阅读会话和 AI 对话都拥有独立路径模板与 YAML 预览行为。
- 支持、提出建议、联系作者、更新日志、使用协议和隐私政策入口在选项页和首次引导页保持一致。

## 功能清单

### 网页剪藏

- 右键保存选中文本或整篇文章。
- 自动提取标题、URL、作者、捕获时间等元数据。
- 基于 Mozilla Readability 清洗正文，并保留任务列表、代码块、数学公式和表格。
- 生成 Text Fragment URL，便于一键回到原文位置。

### 片段评论

- 在剪藏浮窗内即时添加批注。按 Shift + Enter 换行。启用快捷键后，连按两次 Enter 进入阅读模式。保存位置菜单展开时，Esc 仅关闭菜单。输入框内保留系统选词快捷键，移到按钮后可用 Alt 加方向键移动浮窗。
- 评论与原文片段一起保存为结构化 Markdown。
- 多次剪藏同一页面时使用时间戳命名，避免覆盖。
- 焦点管理支持键盘操作，减少鼠标依赖。

### 阅读会话

- 将一个或多个页面的片段合并为一篇阅读笔记。
- 保留阅读顺序、来源页面和批注。
- 在保留窗口内重新打开浏览器或页面时恢复未保存草稿。

### 视频笔记

- 在支持的课时页或视频页记录时间点，之后从笔记直接回看。
- 保存评论、字幕或选中文本片段，并保留回跳链接。
- 用圆点标记每个时间戳是否已有截图；点击圆点即可切换截图状态。
- 导出截图附件，并支持单独配置附件目录、文件名和 Markdown URL。
- 视频笔记拥有独立的视频路径模板，不再复用文章或片段路径。

### AI 对话捕捉

- 支持导出 ChatGPT、Claude、Gemini、Copilot、Perplexity、通义千问、DeepSeek、Kimi、豆包、Monica、Grok（grok.com 普通对话）的对话。
- 采集 ChatGPT 和 Grok 长对话，并将页面可获取的图片保存为本地附件。支持纯图片消息、图库和重复图片位置；同次保存中相同文件只存一份。图片尺寸取决于平台提供的资源。
- 剥离平台界面噪音和反应条，同时保留对话结构与格式。
- 可选元数据能力只使用用户自己配置的提供方；基础剪藏和导出不依赖任何模型提供方。

### 多仓库路由

- 配置多个 Obsidian Vault 目标。
- 通过域名、关键词、URL、优先级和回退规则分流内容。普通域名规则 `example.com` 只匹配该域及其子域。如需匹配 `example.com.other.test` 这类地址，请显式使用通配符或 URL 模式。
- 在选项页测试连接，并通过配置诊断修复缺失字段。

### YAML 与模板控制

- 为文章、视频、片段、阅读会话和 AI 对话分别配置保存路径。
- 按内容类型配置 YAML 字段，并支持域名级映射规则。
- YAML 预览根据当前编辑状态和当前内容类型生成。

### 多语言

- 在[全部 57 种语言及地区选项](src/i18n/catalog/releaseLanguageNames.ts)中选择界面语言。阿拉伯语、希伯来语、波斯语和乌尔都语支持从右向左排版。
- 语言选择菜单使用各语言自己的名称显示。

## 安装与配置

1. **从商店安装**：使用上方入口安装，然后打开 Zendio 的选项页。
2. **选择保存位置**：
   - **Chrome / Edge 本地目录**：选择 Obsidian 仓库目录并授予访问权限。只使用本地目录时，REST URL 和 API 密钥可以留空。
   - **Obsidian Local REST API**：安装 [Obsidian 插件](https://github.com/coddingtonbear/obsidian-local-rest-api)，配置其地址和 API 密钥。这是 Firefox 直接写入仓库的方式，也可用于 Chrome / Edge。
   - **下载**：无需连接 Obsidian 或配置仓库，即可保存 Markdown。
3. **完成个性化设置**：选择语言和主题，再按需配置仓库路由、文件路径、YAML 字段、截图附件和模型提供方；检查可选的使用统计与错误诊断开关。

Vivaldi、Opera、Perplexity Comet 和 Brave 桌面版可使用 Chrome 应用商店。如果存储设置中没有「选择本地目录」，可改用下载目录或 Obsidian Local REST API。请在允许扩展访问的普通网页上测试。浏览器内置页面和 Comet 原生助手侧栏不在剪藏范围内。

从源码构建请遵循[工程指南](docs/engineering-entrypoints.md)中的固定环境与命令；[Edge 构建说明](docs/engineering-entrypoints.md#microsoft-edge-distribution)也在其中。

## 开发基线

- Node.js：`.nvmrc` 固定为 `24.21.0`；package engines 允许 `>=24.21 <25`。
- npm：当前验证版本为 `11.19.0`；package engines 允许 `>=11.19 <12`。
- `npm run test*` 与 `npm run visual*` 入口会先执行 `verify:runtime`。
- 常用本地门禁：
  - `npm run quality`
  - `npm run verify:preflight`
  - `npm run verify:stitch-secondary`
  - `npm run build`

## 权限说明

Chrome 和 Edge 商店版还会请求 `webNavigation` 权限，用于关联课时页与在新标签页打开的嵌入视频，让笔记保留原课时链接。升级时浏览器可能提示你确认这项权限。

| 权限                                      | 用途                                                                                      | 隐私边界                         |
| ----------------------------------------- | ----------------------------------------------------------------------------------------- | -------------------------------- |
| `activeTab`                               | 读取用户主动剪藏的页面内容                                                                | 仅在触发剪藏时使用               |
| `scripting`                               | 注入剪藏、阅读、视频和支持界面的内容脚本                                                  | 运行时代码开源可审查             |
| `storage`                                 | 保存设置、路由规则、本地 ID 和近期可恢复草稿                                              | 保存在浏览器扩展环境中           |
| `contextMenus`                            | 添加右键保存入口                                                                          | 不跟踪浏览历史                   |
| `notifications`                           | 显示完成或失败通知                                                                        | 仅本地可见                       |
| `downloads`                               | 用户请求时保存降级或导出文件                                                              | 只由用户操作触发                 |
| `offscreen`                               | 承载 Chromium 本地目录桥接和截图处理支持                                                  | 只用于浏览器支持的本地操作       |
| `host_permissions: <all_urls>`            | 在用户主动操作的页面上启用剪藏                                                            | 页面访问绑定到用户触发的捕捉流程 |
| `host_permissions: http(s)://127.0.0.1/*` | 调用 [Obsidian Local REST API](https://github.com/coddingtonbear/obsidian-local-rest-api) | 只与本机 Obsidian REST 端点通信  |

本地目录访问是可选的，并且仅适用于 Chromium。Zendio 不能写入任意本地路径：用户必须显式选择目录，写入范围受浏览器授予的目录句柄限制，也可以在选项页清除。

## 快速开始

1. 选中文本，右键选择 Zendio 保存入口。
2. 在浮窗中添加评论、标签或目标仓库。
3. 视频页面可通过 Zendio 视频面板添加时间戳笔记和截图状态。
4. 结束阅读或视频会话后导出 Markdown 笔记和附件。
5. 到仓库或下载目录打开 Markdown 文件，检查来源链接和附件。

## YAML 示例

**文章**

```markdown
---
type: article
title: '阅读笔记标题'
url: 'https://example.com'
author: '作者'
clipped_at: '2026-06-20T12:00:00'
tags: [clipping]
---

正文内容...
```

**视频**

```markdown
---
type: video
platform: 'Bilibili'
title: '视频笔记标题'
url: 'https://www.bilibili.com/video/example'
clipped_at: '2026-06-20T12:05:00'
tags: [video]
---

## 00:42

- 这一时间点的笔记
- 截图：`./assets/video-note-0042.png`
```

**片段**

```markdown
---
type: fragment
source_title: '原网页标题'
source_url: 'https://example.com/#:~:text=fragment'
comment: '我的批注'
clipped_at: '2026-06-20T12:10:00'
route: 'Research Vault'
---

> 选中的原文片段
```

**AI 对话**

```markdown
---
type: ai-chat
platform: 'ChatGPT'
started_at: '2026-06-20T13:00:00'
tags: [conversation, research]
---

### user

请帮我总结最近的论文进展。

### assistant

关键要点如下...
```

**阅读会话**

```markdown
---
type: reading-session
sources:
  - title: '文章 A'
    url: 'https://example.com/a'
  - title: '片段 B'
    url: 'https://example.com/b#fragment'
compiled_at: '2026-06-20T14:00:00'
---

1. 第一阶段阅读记录...
2. 第二阶段洞见...
```

## 支持与反馈

- 官网：[zendio.sxnian.com](https://zendio.sxnian.com/)
- Ko-fi：[ko-fi.com/xiannian](https://ko-fi.com/xiannian)
- 微信赞赏：可在 Zendio 的“支持”弹窗中查看
- 反馈：[GitHub Issues](https://github.com/Lefeaker/zendio/issues)、[Reddit](https://www.reddit.com/user/sxnian/) 或 [邮件](mailto:zendio@sxnian.com)

## 致谢与许可

- 灵感来源：[Readwise](https://github.com/readwiseio/obsidian-readwise)、[Sidebar Highlights](https://github.com/trevware/obsidian-sidebar-highlights)、[Dataview](https://github.com/blacksmithgu/obsidian-dataview)、[Obsidian Bases](https://obsidian.md/help/bases)
- 第三方组件：[AI Chat Exporter](https://github.com/revivalstack/chatgpt-exporter)、[Obsidian Web Clipper](https://github.com/obsidianmd/obsidian-clipper)、[Mozilla Readability](https://github.com/mozilla/readability)、[Turndown](https://github.com/mixmark-io/turndown)
- License：MIT，详见 `LICENSE`。
- 联系方式：[作者个人网站](https://zendio.sxnian.com/)、[GitHub](https://github.com/Lefeaker/zendio)、[Reddit](https://www.reddit.com/user/sxnian/) 或 [zendio@sxnian.com](mailto:zendio@sxnian.com)
