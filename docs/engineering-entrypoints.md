# 工程命令与入口

从用户操作与预期结果选择测试。表中列的是检索起点，同一任务可跨行。先读当前 [package.json](../package.json) 的实际展开、[profile 白名单](../scripts/config/commandBoundaryProfiles.mjs) 和[对应 CI](../.github/workflows/ci.yml)。跨仓组合使用实际公共输入的运行时和脚本。

修改测试前先读[测试变更规则](./TESTING-RULES.md)。分层和证据要求见[测试策略](./TESTING-STRATEGY.md)。

## 按行为选择检查

| 要证明的结果                         | 执行入口或观察点                                                                                                                                                   |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 类型与 lint                          | `npm-script-standard-v1` 分别执行 `typecheck:app`、`typecheck:tests`、`lint`。严格检查为 `typecheck:strict`                                                        |
| 逻辑与集成                           | `vitest-v1` 用下方 unit 或 e2e 配置。Vitest e2e 排除浏览器专项、Reader 和 Video 面板流程                                                                           |
| YAML 配置交互                        | `test:e2e:browser` 只跑 YAML 交互                                                                                                                                  |
| 设置跨页面保存、草稿恢复、下载、附件 | `test:e2e:browser:state`。例如两页同时编辑要从真实表单触发，重载后回读                                                                                             |
| 控件、焦点、增量渲染、面板           | `test:e2e:browser:architecture`。截图无法确认输入是否被覆盖                                                                                                        |
| 视频、监听器、导出标题和去向         | `test:e2e:browser:video`。核对实际文件名、正文、目的地与数量                                                                                                       |
| Reader、目录写入、迁移冒烟           | 分别用 `test:e2e:browser:reader-panel`、`test:e2e:browser:local-vault`、`test:e2e:browser:smoke`                                                                   |
| 视觉、国际化                         | `visual:test` 的范围是 tests/visual。文案与布局检查还需 runtime、`i18n:lint`、`validate:i18n:budgets`、`layout:report`，按需检查 `i18n:catalog:check` 和真实窄窗口 |
| 特定浏览器、性能                     | `test:e2e:browser:firefox` 或 `test:e2e:browser:performance`。用户指定 profile 时确认真实安装目录与产物，保留草稿和既有记录                                        |
| 文档与治理                           | 检查变更路径和命令、下方文档分类检查，按主题运行相关审计                                                                                                           |
| 构建、manifest、分发                 | 对各受影响目标分别构建和检查产物。保留 PR 和发布要求，包括归档、安装与对应 CI                                                                                      |

### 阅读和视频笔记的回归检查

哔哩哔哩分 P 的回归用例由 `videoListenerScope.browser.test.ts` 注册，在 `test:e2e:browser:video` 中执行。复测时把页面地址、选集、实际画面和存储回执分开控制，沿用 `videoMultipartChecks.ts` 和 `videoPlaybackEvidenceChecks.ts` 的夹具。

- 同一 BV 的不同分 P 可以在同一秒记笔记。跨 BV 时延迟旧草稿的写入，在写入完成前提交新速记，检查旧稿可读、新稿不含旧记录，确认后文字仍在且只提交一次。
- Chromium 只在桌面哔哩哔哩 BV 视频页的主框架启用分 P 桥接。页面主环境只读播放器身份信息，不传媒体地址。隔离环境在文档启动时监听真实加载和视频帧，采集时复核播放器节点、分 P、唯一 CID 映射、实际媒体和当前选集。测试时用安装的扩展检验两个执行环境，不能只模拟内部的核对结果。清单先更新、晚到的旧帧、缺失接口和暂停时无新帧都必须有拒绝或手动核对路径。
- 对相同时长的两集分别记录同一秒，验证单个草稿、单个文件和实际 JPEG 像素。快速切换时检查跳过的集没有记录，自动连播时等待选集与新画面对齐。产品代码不拦截媒体请求、不保存签名地址，也不强行播放来获得确认。
- 画面是否可信取决于这次媒体加载。首次出帧和后续使它失效的事件共用同一条加载记录。打开或关闭笔记面板不能改变画面归属。没有文档级观察器时由会话接管观察，缺少连续证据时保留人工核对。
- 分别在打开面板前后复用 MediaSource，覆盖资源记录容量为 0、已满和仍有空间的情况。让另一集的分段在清空缓冲区之前或之后到达。单独预加载或普通拖动不能切换分 P。异 CID 请求后换帧应撤销旧确认，核对前检查记录数和待补图引用，核对后检查 Markdown 链接及对应 JPEG 的像素。
- 暂时取下同一视频节点再挂回。让异 CID 换帧完全发生在文档外，再单独让同 CID 的跳转在文档内开始、在文档外结束。前者不能沿用旧确认，后者应能直接记录目标秒数。由文档先处理传播到它的事件，节点只补接传播路径不经过文档的事件，随加载结束或会话解除绑定释放。
- 恢复尚未补图的时间点时，验证跳转过程中提前到达的 `timeupdate` 不会取到另一集的画面。即使浏览器此时已报告 `seeking=false`，也要在同一次加载的 `seeked` 完成归属核对后才允许补图。回到原分 P 后检查下载的图片像素。
- 时间点需要已有可解码画面。对照空播放器和真正解码到第 0 秒的播放器，只有后者可以写入 00:00。仅测试编辑或分组时，显式提供模拟的播放时钟，媒体归属用例使用实际解码。
- 请求、时长和地址都无法独立证明画面归属。若播放器在同一资源内无可观察信号地换帧，扩展无法辨认。复审时区分可复现的错写和这种能力边界，记录触发顺序、对照版本和实际输出。相同候选已通过的场景复用结果。

- 定位与全文导出分别检查。用相邻章节中的相同引文测试原文保留、原句删除、同章节重复和同网址重绘。没有可靠位置时，检查文末的独立摘录。核对实际 Markdown 中的正文标记、引用和脚注定义，不能只核对文件头的计数或成功提示。对应单测为 `readerSessionDrafts.test.ts` 和 `reader/exporter.test.ts`。
- 编辑第二行后依次切换笔记本、摘录和笔记本，再做整条替换或删除。检查生成的时间点与截图标识一一对应，手写内容仍在。删完最后一条时分别验证空正文和保留独立笔记两种情况。对应单测为 `notebookDocument.test.ts` 和 `reader/ReaderSession.test.ts`。
- 以可压缩和不易压缩的中文分别测列表和笔记本。以重载读回、最终文件和原文逐字相等作为通过条件。草稿仍有 512 KiB 存储预算，按编码后字节计算。检查原格式读取、超限提示、图片引用和备份。对应单测为 `sessionDraftRepository.test.ts`。
- 安装扩展后用 `sessionPanelsIncremental.browser.test.ts` 检查中英文标题、条数和笔记本标签。白底与条纹背景使用相同网页和面板，复核实际模糊、标题可见宽度、手动尺寸和窄窗口按钮。在 320 × 230 的德语视频面板中检查两个按钮的完整可见区域和实际点击。预览原型与已安装扩展分别验收。
- 域名分流用 `vaultRoutingParity.test.ts` 同时检查预览和后台。以规则本身、子域、前缀相似域及以其他域名结尾的地址为对照，再核对实际目录。

草稿容量的仓储测试以整条记录的 UTF-8 字节数为准。生成基线可以由已保留的摘录和批注重建。完整负载加标题、地址、草稿标识、旧记录清理信息和 8 KiB 预留仍超限时，检查现有压缩格式和 `detached` 恢复路径。批注、未提交改动、用户正文与图片引用均要保留。仅在正文中提到 `aiob-attachment:` 协议名允许压缩。实际或无法判定的附件目标保持明文。32 MiB 解码上限独立生效。

截图缓存引用与正式批注的兼容边界不同。后台保留只有截图的时间点行，要求截图引用有效，页面键和摘录 ID 与当前记录匹配。此类行没有文字槽，打包和解包不得补造批注。Reader 缺失批注、非字符串批注以及无有效引用的无文字行均被拒绝。检查 `videoScreenshotCacheBackgroundClient.test.ts` 中的最后一份引用清理和 `sessionDraftRepository.test.ts` 中的混合压缩。独立旧视频数据迁移仍经 `legacyVideoCapture.ts` 原格式校验。

在安装恢复组核对 `@recovery/notebook/replacement/` 和 `@recovery/notebook/literal`。前者选取 3,000 字，分别提交 164,000、168,000、170,000 和 176,000 字批注，改为 19 字符正文。逐项重开并比对原批注和新正文。170,000 字场景再新增摘录，检查脚注编号和唯一下载，确认旧文没有重新出现。后者验证协议名作为普通文字时的重开与文件正文。真正超限时另用状态组的备份、缩短重试和取消用例核对旧稿保护。

安装版的 `@recovery/export/` 组沿用状态组测试体。Reader 和 Video 在列表改写、清空、两行输入、切到笔记本、再切回列表后完成。等待保存时再按快捷键和 Escape，仍只能写一份。首次导出回执丢失后，区分重新保存、清空后再保存、先确认旧文件再完成新稿。用实际下载 ID 区分两次写入，检查文件内容和草稿清理。Reader 另测 Control 和 Meta 快捷键。

`@recovery/edit/` 扣住第一笔真实保存的回执，第二次回车后改回原值或改为第三个值。验证焦点保留、失焦、立即完成和丢失回执后重试。再提交 A、B、A 后输入 B，分别失焦重开或立即完成。用 `sessionCommentDrafts.test.ts` 枚举多层待提交编辑、空值和撤销。`@recovery/exit/` 交叉检查短文与 18 万字批注、刷新与关闭、回车与自动保存的在途回复以及普通退出。首笔租约未送达时单独检查原文档身份，覆盖接管和前序失败的单测见 `sessionDraftStore.test.ts`。无可信文档标识时，提交首笔请求的私有创建凭据，缺失或不匹配时拒绝交接并保留已写入版本。

`@recovery/handoff/` 组在 Reader 和 Video 中覆盖未知导出后编辑、保存回执丢失后刷新或长文关闭、续租成功回执未返、真实取消导航后继续编辑、网页脚本发出的普通隐藏通知及默认 PageTransitionEvent以及可恢复的页面生命周期事件。脚本和缓存事件后都要回读两次后续输入，核对原稿键和租约未变，再刷新验证。缓存用例主动分派 `pagehide.persisted` 和 `pageshow`，不能据此证明浏览器实际命中 BFCache。重开检查原稿键、唯一记录、新租约、最终文件和清理。确认旧导出后必须还能单独完成新稿。

`@recovery/write/` 在两个面板各验证十四条路径。分别在请求未送达、后台存储写入抛错、首个保存未受理、真实续租丢回执或明确拒写时继续编辑或立即刷新。单次编辑后直接离页要区分未送达、已提交、已拒写以及错误回调未返回。再测写入失败后跨过一到两次实际续租再编辑，分别在离页或继续输入前回读。真实续租按原 10 秒定时器执行，这六条交错用例单路合计等待八次续租。保留故障标记、独立存储读取、原稿键与租约核对、重开后的正文、下载和清理。`sessionDraftRepository.test.ts` 以真实消息和内存仓储枚举首笔保存、已有稿保存与续租，交叉四种故障以及退出、再次失败、继续编辑和改回旧值共 48 种顺序。另用同一租约的五种首写结果、零至三次定时续租和十种后续操作，枚举 200 种交错顺序。包括留页逐次保存、再次失败、连续续租失答、返回原值和放行迟到请求。`sessionDraftStore.test.ts` 单独验证写入前后抛错、迟到请求、删除、过期和另一页接管。

对上述场景继续检查第二次操作，避免只覆盖首次成功。

- 在同一标题下用不同的站点标签交换两段原文，分别刷新网页和原地重绘。核对原段落、导出的引用和孤立摘录，禁止仅凭当前唯一句误挂批注。旧草稿没有段落摘要时继续验证已有上下文摘要。站名和原句间增加超过 80 字的相同说明，再单独测试只增加前言和整组调序。
- 将带编号的时间链接、连续空行贴入同秒的两条视频备注，只编辑第二条的末行，再切换、刷新和导出。核对全部原文、链接和换行次数。隐藏时间戳后分别修改首、中、末行，对照直接导出和重开草稿，确保整条替换后没有旧行残留。
- 编辑全文笔记本后，从列表删除有批注或无批注的高亮。一起核对正文的高亮标记、计数、脚注和手写内容。清空批注时保留高亮，删除高亮时保留普通正文。用相同引文反向选取，在正文前后再手写同文标记，分别删除第一处、第二处和全部，刷新后再编辑并核对位置。对应单测还包括 `readerAnnotations.test.ts`。
- 对已压缩的笔记本，重开后从摘录列表追加一字、修改多处。分别验证已确认文本和待保存版本的还原，继续覆盖真正超限时的备份和重试。
- 320 px 宽度下切换中英文并对照德文和阿拉伯文。核对标题可见宽高、行数、计数与操作按钮，再切回宽屏。检查已安装扩展的常规与高对比度样式。

## 运行检查

按下方环境说明准备依赖。profile 每次接收一个准入脚本名。浏览器分组与视觉检查用 `npm-script-browser-v1`，常规审计、i18n lint 和布局报告用 `npm-script-standard-v1`，runtime 与文字预算用 `npm-script-quick-v1`。完整套件与单文件示例如下。

```bash
node scripts/run-bounded-command.mjs --profile npm-script-quick-v1 -- verify:runtime
node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- typecheck:app
node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- typecheck:tests
node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- lint
node scripts/run-bounded-command.mjs --profile vitest-v1 -- run --config vitest.unit.config.ts
node scripts/run-bounded-command.mjs --profile vitest-v1 -- run --config vitest.e2e.config.ts
node scripts/run-bounded-command.mjs --profile npm-script-browser-v1 -- test:e2e:browser:state
node scripts/run-bounded-command.mjs --profile playwright-v1 -- test tests/e2e/optionsCrossContextMutation.browser.test.ts --project=chromium-desktop
```

本地反复编辑应用时，可单独执行 `node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- typecheck:app:local`。该命令只在本工作树的 `tmp/quality/typecheck-app.tsbuildinfo` 复用 TypeScript 诊断缓存。同一工作树内串行使用，怀疑缓存异常时运行上面的完整检查。提交验收、CI 和发布仍使用原有独立检查。

默认入口 `node scripts/run-bounded-command.mjs --profile vitest-v1 -- run` 同时运行 unit 和 e2e 两个具名项目，分别复用 CI 的初始化、别名和收集规则。可以在 `run` 后同时指定两类文件。覆盖率使用上面的单元测试命令并追加 `--coverage`。Playwright 单独执行。`test:ci` 仅涵盖部分任务，完整范围以 [CI 工作流](../.github/workflows/ci.yml) 为准。CI 拒绝 `test.only` 和 `test.describe.only`。视觉和浏览器交互任务保留一次重试，GitHub 注解与日志会标出重试后通过的用例。

[环境分流](../tests/setup/unitEnvironment.ts)让工程脚本、工具及指定的纯规则文件直接使用 Node，不预装模拟平台、仓库和国际化 fetch。其他单元测试保留产品初始化。挂载 Options 主界面时在每次测试的准备阶段调用 [setupProductionStitchShellTest](../tests/unit/options/productionStitchShell.helpers.ts)，由它安装并清理页面资产。在多个目录间移动文件时复核环境和分片归属。改变运行时政策时，既要验证规则表，也要单独运行真实准入用例。

全量单元分片用 `node scripts/run-test-shards.mjs unit`，具名分组仍可单跑，例如 `node scripts/run-test-shards.mjs unit content`。完整运行先按业务归属收集文件，再拆成七个调度批次。脚本与其他工具分开，排序后的内容与组件测试交替进入两个批次。内部批次名不能作为命令参数。单元与集成的多批次运行关闭 Vitest 结果缓存，避免并发写入同一路径。显式单组、默认运行和单元覆盖率沿用原缓存行为。

macOS 的全量单元分片用 Vitest 的 `forks` 进程池隔离执行。旧调度和新调度都曾在 Node 24 的工作线程中触发 V8 标记阶段崩溃。每批同一时间只运行一个测试工作进程，同时最多三批，失败时由原协调器取消其余批次。具名单组、默认全量、覆盖率、集成和其他平台的进程池设置保持不变。

质量与预检分别执行 `node scripts/quality-check.mjs`、`node scripts/verify-preflight.mjs`。Options / Stitch 的专项检查用 `node scripts/run-bounded-command.mjs --profile stitch-secondary-v1`。分片使用已有 runner。先处理首个失败，区分取消、未启动和断言失败。

预检先确认运行时，再运行应用、测试和严格模式三项类型检查，最多两项并行。三项都通过后，才按原顺序执行元数据、文案、lint、构建和审计。任何类型检查失败都会阻止下游启动。独立执行构建图测试时，在测试私有目录内验证默认报告未被改写以及指定输出正确生成，不需要备份或还原当前构建报告。

本地 quality 与 CI 的 Static release surface 都用 `node scripts/run-bounded-command.mjs --profile node-script-standard-v1 -- tools/report-dependency-cruiser-coverage.mjs` 重新扫描依赖。它核对锁文件、工具身份及 HEAD 中的 `.dependency-cruiser.cjs`、`tsconfig.app.json` 和 `tsconfig.base.json`，按应用别名解析 src 下的 TS、TSX 和 JS，包含仅类型引用。图损坏、模块不足 400、依赖边不足 300、存在未解析引用或任何规则违规均会阻断。修改上述配置后在干净的候选提交上验证。

`node scripts/run-bounded-command.mjs --profile dependency-cruiser-v1` 输出同一范围的原始 JSON，供 Static reporting audits 和本地诊断使用。命令成功仅表示生成了报告。检查结论以锁定扫描的退出码为准。

CI 的 Static style and locale audits 通过 `lint:type-any:ratchet` 核对类型债务预算。Static release surface 在自己的检出里先生成生产构建图，再执行 `audit:non-production-source:check`。更改 CI 时用 `audit:ci-workflow:check` 核对所有必跑步骤和复合安装操作。架构报告、PR 评论与制品上传各自保留原有执行条件。

CI 的 Static preflight 在预检内部通过 `i18n:catalog:check` 核对生成资产。前五项成功后才运行这一步，失败时检查预检输出中的 `i18n-catalog-check`。单独诊断可用 `node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- i18n:catalog:check`。Quality 独立运行时保留目录核对。开发和生产构建的产物审计不能互相替代。

预览冻结检查由 `scripts/preview-freeze-check.mjs` 核对本次生成的 HTML、CSS、JavaScript 和独立预览页面的 SHA-256，并逐字比较 Options 源入口与构建入口。全新检出可直接执行。工作区有 `future/options-component-preview 2` 时还会核对原始参考文件，缺失或改动均会失败。报告写入当前仓库的 `.tmp/preview-freeze-current/report.json`。更新摘要前先审阅产物差异并独立复建，保留原始参考摘要。

本地开发构建用 `node scripts/run-bounded-command.mjs --profile npm-script-build-v1 -- build:dev`。watch 只监听构建。按目标用自动化或已加载该产物的实际页面观察交互。先完成质量检查，再用同一构建 profile 的 `build:fast` 生成 Chrome 生产输出，`package:ci` 打包已有输出。不同任务避免同时覆盖同一 dist。

CI 的 Browser smoke flow 在 `other` 分片先跑迁移冒烟，所有分片各自用 `build:fast` 重建 Chrome 生产包并执行恢复测试。任一步失败都会阻断该分片及发布。单独执行本地 `test:e2e:browser:smoke` 只验证迁移。恢复测试要求已有 Chrome 生产包，发现开发用的 content orchestrator 页面会拒绝执行。测试读取实际下载、浏览器本地目录和测试 REST 服务接收的字节，暂停首个附件的确认并终止后台，重启后检查草稿和文件。该配置不启动开发构建服务。架构报告的命令结果单列于 CI 的 Static reporting audits 摘要，报告仍为非阻塞检查。

```bash
node scripts/run-bounded-command.mjs --profile playwright-v1 -- test --config=tests/e2e/performance/installedRecovery.config.ts
```

### 草稿状态模型与故障复现

在仓库要求的 Node 环境里运行 `node scripts/test-resilience.mjs`。命令沿用 `vitest-v1` 边界，和其他受控命令一样需要移除代理环境变量。常规单元测试和覆盖率也会执行相同的 12 条确定性历史。

[状态模型](../tests/unit/background/sessionDraftSequence.test.ts)让两个页面使用同一草稿 ID。从真实后台仓储的读回结果检查各自最新已提交的文字和版本。重启后台、续租、请求重放、异页写入、提交前拒写或提交后丢失回执交错时，不能覆盖另一个页面，也不能重复写入。在重试前另外核对落盘内容。测试只替换底层存储、时间和租约 ID，安装包重启和最终文件仍由下方浏览器回归负责。

[夜间任务](../.github/workflows/resilience.yml)每晚单独跑 1,024 条历史，支持手动启动。失败先保留日志中的种子、缩减后的 `Counterexample` 和对应版本。在**同一版本**下复现某一批，例如 `ZENDIO_MODEL_SEED=512041 node scripts/test-resilience.mjs`。复现整个任务则用日志开头的种子并加 `ZENDIO_MODEL_RUNS=1024`。种子必须是有符号 32 位整数，历史数量为 12 到 1,024。只有模型专用命令接收这两个参数。确定新故障后将最短有效序列并入已有回归，在原版本确认失败，再核对修复和相邻操作。重跑成功仍需保留首败。

### 保存、退出和恢复回归

[生产恢复配置](../tests/e2e/performance/installedRecovery.config.ts)按稳定标签收集。加 `--list` 可检查清单。正式运行还会核对每条结果，缺失、重复、意外增加或跳过都会使任务失败。若看到 `Installed recovery contract failed`，按诊断中的文件和标签检查相应注册与[场景清单](../tests/e2e/performance/installedRecoveryReporter.ts)，不要覆盖配置中的报告器。

开发包用下列命令单独运行两种编辑器和设置页的关键组合。需要完整状态组时使用上面的 `test:e2e:browser:state`，它同时收集这些测试和其他故障恢复路径。安装恢复单路运行相同测试体，验证生产包及固定清单。排查写入和导入可将下方筛选改为 `recovery/(write/|handoff/(reader|video)/default-event|options/import/)`。只查同代交接、跨续租的失败写入和设置反转时，使用 `recovery/(write/(reader|video)/(.*-only|io-renew-.*|offline-renew-wait)|options/reversal/)`。禁止将筛选参数传给完整安装恢复命令，缺少清单项时报告器会拒绝通过。

```bash
node scripts/run-bounded-command.mjs --profile playwright-v1 -- test tests/e2e/sessionLifecycleRecovery.browser.test.ts tests/e2e/sessionNotebookRecovery.browser.test.ts tests/e2e/optionsCrossContextMutation.browser.test.ts --project=chromium-desktop -g 'recovery/(edit|exit|handoff|write|export|options|notebook/(replacement|literal))/?.*'
```

设置用 `@recovery/options/reversal/` 检查补丁已提交、后台重启且通知未到时，用户手动改回原值、立即刷新或另一页先关再开。三种情况都检查本页确实发出新补丁。另在 `yamlOverridesFlow.test.ts` 组合 27 种写入、查证、通知、重试、跨页更新和退出顺序。

设置用 `@recovery/options/import/` 验证导入前修改、首个请求确为整体替换、另一页更新、回复丢失、滞后通知、退出、明确拒写及后台重启。检查后续补丁只包含仍属本页的字段，同时回读备份和两页状态。其余 `@recovery/options/` 验证同字段反转、跨字段修改、读剪贴板和整份配置替换期间退出。校验故障实际命中，核对后台存储、另页、重开、导出 JSON 和下一次保存。第一笔写入被拒绝时不得恢复旧表单覆盖另一页。另在本页通知延迟时，由另一页把已提交字段改回，再在本页排队不同字段。分别保留成功回复、丢失已提交回复、丢失回复后重启后台，核对传输中是否重放过期字段。另用集成测试 `yamlOverridesFlow.test.ts` 和单元测试 `optionsController.test.ts` 区分通知与回执到达顺序。保留首次失败、当时的实际版本、耗时和复测结果。等待输入框、消息发送、写入、回执、关闭和最终文件各属不同阶段，未到达目标操作的超时不能推断写入内容错误。

### 视觉回归

[CI 视觉配置](../playwright.visual-ci.config.ts)只用于 GitHub Actions 的三个 visual 任务。独立的 YAML 任务已覆盖三个设备，Browser smoke flow 已覆盖桌面迁移。CI 视觉矩阵继续运行平板与手机迁移。复现某个 CI 任务时用下列命令，将项目名按需替换为 `chromium-tablet` 或 `chromium-mobile`。单独执行这条命令不会补跑专用任务。

```bash
node scripts/run-bounded-command.mjs --profile playwright-v1 -- test --config=playwright.visual-ci.config.ts --project=chromium-desktop
```

本地 `node scripts/run-browser-test-shards.mjs visual` 继续使用[完整视觉配置](../playwright.config.ts)，包含 YAML 和迁移。AI 配置、桌面 Vault 和引导用例自行启动持久化浏览器，在 Chromium 桌面项目执行一次。使用 Playwright 设备上下文的布局测试仍跑桌面、平板、手机。桌面项目还在高对比度下比对剪藏、Reader、Video 和任务反馈的深浅色控件，避免宿主字体与背后页面影响像素。跨语言内容、遮挡和窗口几何继续由交互与布局断言检查。

```bash
node scripts/run-bounded-command.mjs --profile playwright-v1 -- test tests/visual/preview.runtime.alignment.spec.ts --project=chromium-desktop --grep=baseline
```

基准图在 [`tests/visual/__snapshots__`](../tests/visual/__snapshots__/)。失败时先看 `tests/visual/__output__` 下的 expected、actual、diff。确认设计调整后才在本地给上面的命令追加 `--update-snapshots`，逐张审查变更并在不带更新参数时复测。CI 禁止自动补图。

## 读 CI 测试结果

在原任务日志中查找 `zendio-test-run`。每行前缀之后是 JSON，按 `run` 关联同一次测试进程。CI 的单元覆盖率、Vitest 集成与 Playwright 项目保留原报告，并补充以下信息。

| 记录    | 如何解读                                                                                                                                                                                                              |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `start` | 初始状态为 `incomplete`。若日志中没有对应的 `end`，先排查任务终止、进程崩溃和日志缺失                                                                                                                                 |
| `case`  | 记录失败、跳过、重试等异常路径。用例 ID 是摘要，重命名或移动文件后可能变化。排查具体错误时仍看同组的原生报告                                                                                                          |
| `end`   | 结合退出码与运行器状态检查结果。`passed`、`failed`、`skipped`、`interrupted`、`notStarted` 按终态计数。`firstFailed`、`retries`、`recovered` 分别是首次失败的用例数、额外尝试次数、重试恢复的用例数，不能再加到总数里 |

比较相同任务、套件与设备时，同时看首次失败和最终失败。`durationMs` 从报告器建立计至运行器退出，`runnerMaxRssKiB` 只计运行器自身的进程峰值。任务排队、安装、构建、其他进程和整机资源应另行核对。运行器启动前的失败、整个作业取消以及独立的 Firefox XPI 冒烟仍需查看 CI 状态和专用结果文件。

### 查看测试关注项

本地默认 Vitest、独立单元与集成、分片、Playwright 视觉和交互、Chrome 安装恢复都在当前检出目录的 `tmp/quality/test-watch.jsonl` 追加记录。每行一个 JSON，文件不进 Git。使用 CI 模式时查原作业日志，测试事件前缀为 `zendio-test-run`，lint 记录前缀为 `zendio-watch`。两种环境都可搜索 `"watch":`。本地查看最近的失败、重试恢复和 lint 增长可执行

```bash
rg '"firstFailed":true|"status":"failed"|"aboveReference":true' tmp/quality/test-watch.jsonl | tail -30
```

| 固定标记                                          | 观察范围                                                                                                                                                                                                                          |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session-counter`、`usage-init`                   | Reader 与 Video 的中英文计数器、Options 初始使用统计                                                                                                                                                                              |
| `notebook-download`、`video-draft`                | 笔记手工引用与围栏示例的原生下载、截图写入与草稿保存顺序                                                                                                                                                                          |
| `release-uuid`、`workflow-mutations`、`copy-scan` | Firefox 发布证据、CI 工作流变体、生产文案扫描                                                                                                                                                                                     |
| `uncatalogued-scan`、`video-status`               | 在独立 Node 进程扫描生产图中的英文文案、连续 100 次视频状态刷新并保持已挂载列表                                                                                                                                                   |
| `draft-sequence`                                  | 草稿状态模型按种子批次运行的多页面读写与故障恢复                                                                                                                                                                                  |
| `yaml-url`                                        | 预览库的无效地址及无端口地址回退                                                                                                                                                                                                  |
| `lint-warnings`                                   | `lint:warnings-guard` 在本地 Quality 或 CI 中记录总量、规则超预算数和不安全赋值数。133 条为 2026-12-15 的实测参考值，`aboveReference` 只提示增长。是否阻断仍由[原有预算](../tools/baselines/lint-warnings.json)和 ESLint 错误决定 |

普通通过的测试只累计到 `end.watchSamples`。它记录各标记的收集数量，含跳过和未启动项。异常 `case` 记录带有对应的 `watch`。先按 `run` 和 `id` 关联同次运行与具体用例，再看 `firstFailed` 和 `recovered`。未标记的异常仍有摘要 ID。标记表示观察场景，不判定失败原因。

`time` 是写出记录的 UTC 时间。`observedAt` 是报告器第一次接到该用例失败信号的时间，Playwright 按尝试采样，Vitest 在收到用例结果时采样。非 Windows 系统同时记录当时的一分钟平均负载 `load1m`。机器负载不能单独证明超时原因。用例记录在测试组结束时写出，强杀可能只留下 `start`。覆盖默认 reporter、Playwright 列举模式及独立性能测量不保证产生记录。不同工作树、临时副本与 CI 的记录各自保存，清理本地临时目录会移除历史。

### State 资源与恢复耗时

State 和生产恢复分别在独立 runner 上运行 `reader`、`video` 和 `other` 三个分片。保留单命令 23 分钟上限。按[稳定标签](../tests/e2e/performance/recoveryShards.ts)分配 Reader 和 Video，剩余内容全部归入 `other`，包括开发版无恢复标签的用例。State 额外把 `@recovery/options/` 放入 `reader`，让这两个文件可并行。生产恢复只有一个 worker，Options 在 `other`。生产报告器按独立清单逐项核对文件、标签及唯一成功结果。六个任务均须通过，[发布检查](../scripts/config/releaseRequiredCiJobs.mjs)不接受缺片、跳过或失败。

不设 `ZENDIO_RECOVERY_SHARD` 时，本地原命令仍选择全集。在本地重放单个分片时，把下面的 `reader` 换成对应名称。不同构建按顺序执行，避免覆盖正在使用的产物。

```bash
ZENDIO_RECOVERY_SHARD=reader node scripts/run-bounded-command.mjs --profile npm-script-browser-v1 -- test:e2e:browser:state
node scripts/run-bounded-command.mjs --profile npm-script-build-v1 -- build:fast
ZENDIO_RECOVERY_SHARD=reader node scripts/run-bounded-command.mjs --profile playwright-v1 -- test --config=tests/e2e/performance/installedRecovery.config.ts
```

State 保持两个 worker，按文件分配。[会话生命周期](../tests/e2e/sessionLifecycleRecovery.browser.test.ts)覆盖草稿、附件续传和三种中断目的地。[笔记本](../tests/e2e/sessionNotebookRecovery.browser.test.ts)独立验证编辑、撤销、重载与导出。两者共享[逐例准备](../tests/e2e/utils/sessionRecoveryHarness.ts)。生产安装恢复使用单个 worker。各组用例以[正式清单](../tests/e2e/performance/installedRecoveryReporter.ts)为准。报告器逐项核对测试文件和标签，要求每项只运行一次且通过。移动测试后原始 Playwright 用例 ID 可能改变，跨版本比较要按迁移前后的标题及生产标签对齐。

在 State 和生产恢复的 `zendio-test-run` 记录中按同一个 `run` 查找两类事件。仅列举用例不计入运行。

- `resources` 记录报告器加载、收集完成、首例、每个文件最后一次结果和整组结束时的主进程 RSS、堆、累计峰值和累计 CPU 毫秒数。`atMs` 相对进程时间原点。文件按文件名摘要区分，`durationMs` 为各次尝试用时之和。用 `last.atMs` 对照文件完成次序。`maxStepChars` 只统计步骤标题长度。Linux 另从收集完成起每两秒采样一次报告器和后代的 RSS 总和，`treePeak` 包含采样时刻与进程数。共享页可能重复计数，瞬时峰值也可能漏采。`treeSamples` 为零时没有进程树证据。
- `recovery` 按目的地及重试序号记录中断用例的实际阶段耗时。先比较 `setup`、`prepare`、`submit`、`durable`，再定位 `stop`、`reload`、`inject`、`worker`、`notice`、`verify` 与清理。阶段未到达时不填零。用 `longestMs` 和 `longestLine` 辅助定位慢操作。比较前核对构建模式和设备，不将等待超时自动归因为内存问题。

## 推荐运行环境

- Node.js 版本以本次检出的 `.nvmrc` 为准。
- npm 版本和发行文件身份以 `scripts/config/runtimePolicy.mjs` 为准。
- Playwright 本地安装：`node scripts/run-bounded-command.mjs --profile playwright-install-v1 -- chromium-with-deps`；CI 使用分离的 `playwright-host-deps-platform-v1` 与 `playwright-browser-install-v1`
  CI 使用同一发行版。升级运行时先独立验证接受目标版本、拒绝旧版本与配置注入，再执行项目验证。

Linux 的 `playwright-v1` 与 `npm-script-browser-v1` child 统一固定使用 `LANG=C.UTF-8` / `LC_ALL=C.UTF-8`，以便 Chromium 的原生 Downloads 与 File System Access 正确处理中文等非 ASCII 文件名。该策略同时覆盖直接 Playwright 命令和 CI 的浏览器 npm scripts，`run-playwright.mjs` 会将它传递给实际 CLI/browser 子进程。其他工具及平台保留固定 `C` locale；调用方的 locale 值不能覆盖该策略。不要通过改写中文文件名来绕过测试进程的字符编码问题。

已有匹配依赖时沿用安装时的私有配置，按固定 profile 要求移除当前命令环境中不允许的代理变量。无需为每项检查重装。

本地依赖安装由 `local-install-v1` 执行 fresh lock-exact `npm ci`。默认无参数仍使用直连；需要本机 HTTP 代理时，可显式执行 `node scripts/run-bounded-command.mjs --profile local-install-v1 -- --proxy=loopback-7890`，仅选择固定 `http://127.0.0.1:7890`。先提供新的、当前用户所有且为空的 mode700 `ZENDIO_LOCAL_ATTEMPT_ROOT`，并移除 ambient HTTP(S)/ALL/NO_PROXY 及其小写变量；选择器不会允许继承环境代理。该模式只给 npm leaf 增加固定 proxy/https-proxy CLI 参数，私有 mode600 npm configs 保持为空；不改变 registry、TLS 校验、凭据、Node/npm、630 秒预算或 CI/release 边界，不自动切换路线或重试。安装成功后仍须执行项目验证和正常 Husky 提交检查，不能将安装成功等同于验收通过。

Playwright 浏览器安装默认直连。需要本地代理时，先按上文使用 `local-install-v1` 创建私有目录，保留同一个绝对路径 `ZENDIO_LOCAL_ATTEMPT_ROOT`，并清除环境中的代理变量。在同一终端中执行下列命令。首次安装时创建空缓存，第二个浏览器可复用该目录。

```bash
export ZENDIO_PLAYWRIGHT_ATTEMPT_ROOT="${ZENDIO_LOCAL_ATTEMPT_ROOT:?}"
export NPM_CONFIG_USERCONFIG="$ZENDIO_LOCAL_ATTEMPT_ROOT/install/npm-userconfig"
export NPM_CONFIG_GLOBALCONFIG="$ZENDIO_LOCAL_ATTEMPT_ROOT/install/npm-globalconfig"
export PLAYWRIGHT_BROWSERS_PATH="$ZENDIO_LOCAL_ATTEMPT_ROOT/playwright-browsers"
mkdir -m 700 "$PLAYWRIGHT_BROWSERS_PATH"
node scripts/run-bounded-command.mjs --profile playwright-install-v1 -- chromium-with-deps --proxy=loopback-7890
node scripts/run-bounded-command.mjs --profile playwright-install-v1 -- firefox-with-deps --proxy=loopback-7890
```

该选项为本地 Playwright 安装进程设置 `HTTPS_PROXY=http://127.0.0.1:7890`，子进程会继承该变量。Linux 上，`--with-deps` 会先启动系统依赖安装进程。提权后能否保留该变量、包管理器能否使用它，取决于本机配置。保留 Playwright 下载源、TLS 校验和 1,380 秒执行预算。后续测试可复用浏览器缓存，代理不会传给测试。CI、发布作业和携带商店凭据的环境均不能选择该代理。

所有 direct tool 与 CI/project command 必须经 `scripts/run-bounded-command.mjs` 的固定 profile，或经 `quality-check.mjs`、`verify-preflight.mjs`、两个 shard runner 之一的 direct-root grammar。禁止 `npx`、bare tool、shell/data interpolation、ambient concurrency/env/cwd、caller-selected timeout/descriptor/output policy 与第二套 spawn/queue owner。

## 其他 Chromium 桌面浏览器

Vivaldi、Opera、Perplexity Comet、Brave 共用 Chrome 的 MV3 构建和扩展包。在 macOS 的 `/Applications` 安装对应浏览器后，可单独验证现有 Chrome 生产构建。执行前确认 `build/dist/manifest.json` 的后台入口是 `background.service_worker`。部分 Firefox 构建命令也写入 `build/dist`，切换目标后需重新构建。

```bash
node scripts/run-bounded-command.mjs --profile npm-script-build-v1 -- build:fast
node scripts/run-bounded-command.mjs --profile playwright-v1 -- test --config=playwright.chromium-desktop.config.ts
```

在第二条命令后加 `--project=brave`、`--project=opera`、`--project=comet` 或 `--project=vivaldi` 可单独验证。目标浏览器必须已安装。每项使用新的临时配置目录，重启时复用该目录，完成后清理。可按文件分别运行同一配置中的两组测试。

- `tests/visual/learning.onboarding.spec.ts` 检查设置和练习指引，剪藏真实网页选区，回读下载的 Markdown，重启确认学习进度，再分别检查中文、日文、德文和深色模式。Vivaldi 使用 `--disable-vivaldi` 运行引擎测试，须另在默认界面验证扩展入口和剪藏。
- `tests/visual/desktop-vault.spec.ts` 检查默认目录选择能力，使用独立本机 REST 测试服务验证重启后的写入。提供目录选择器的环境以浏览器私有目录句柄替代操作系统选择对话框，通过设置页绑定，再重启写入并回读。两条路径均比对 Markdown 链接、JPEG 字节和下载列表。Brave 当前默认没有选择器，目录用例检查 REST 引导，不计入本地写入通过数。浏览器版本改变默认能力时应实测后更新测试预期，生产逻辑仍按能力选择。

发布前另在默认界面验证商店安装、工具栏、右键菜单和截图，并使用真实 Obsidian 测试仓库验证目录授权或 REST 服务。重启后核对文件和附件，再清除目录绑定。Comet 以普通网页为范围，不包含原生助手侧栏。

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

## 浏览器测试范围

`test:e2e:browser:state` 的截图缓存回归还包含 `videoScreenshotCacheOperations.browser.test.ts`：通过真实后台消息保存并回读原生 JPEG，记录 IndexedDB 查询次数与原始耗时样本。仅断言普通保存不扫描无关 Blob 行及使用一次开库，不设置耗时阈值；已有旧库升级/重启恢复用例继续保留。

`test:e2e:browser:state` 同时覆盖 `attachmentOutputIntegrity.browser.test.ts`、`downloadsOperationDeadline.browser.test.ts` 与 `optionsConnectionRecovery.browser.test.ts`。它们分别检查已安装扩展的真实附件文件及链接、整批下载时限与晚到 ID、设置页连接测试的认证判断和超时恢复。Downloads 用例通过[扩展夹具](../tests/e2e/utils/extensionFixture.ts)获取独立 profile，由[上下文启动器](../tests/e2e/utils/extensionContext.ts)写入原生下载目录配置。不能用 CDP 下载路径设置代替原生 `chrome.downloads` 的目录配置。故障时钟或回调注入在测试及证据中明确标注。

- `node scripts/run-bounded-command.mjs --profile playwright-v1 -- test tests/e2e/<file> --project=chromium-desktop` retains the verified Playwright runner behavior and selects `playwright.reader.config.ts` when no explicit `--config` is supplied.
- `playwright.reader.config.ts` starts the local Playwright web server, runs `build:dev`, and launches the lock-matched bundled Chromium without a system-browser channel or executable override, so reader/video browser E2E tests do not depend on a pre-existing `build/dist` or system Chrome.
- Visual browser tests remain owned by `playwright.config.ts` and `tests/visual/**`; all Chromium projects use the lock-matched bundled browser without a channel override.
- `playwright.bundled-chromium.config.ts` is the local-only collection for an already-provisioned lock-matched Playwright Chromium cache. Its canonical `node scripts/run-browser-test-shards.mjs bundled` route acquires the existing Playwright build lease, builds `build/dist-u02c2-bundled-chromium`, then runs the five-file browser E2E leaf before the six-file visual leaf across fixed ports `43103` / `43104` while retaining that lease and isolated outputs for the entire lifecycle. Both leaves derive their file selectors from the config's exact `testMatch` paths. This local run supplements the canonical CI suites. The E2E leaf includes the idle-content CSS pack route; extension leaves select the full bundled Chromium with `headless: false` plus Chromium `--headless=new`, without a channel or executable override.

## 文档状态治理

- 当前 Markdown 状态、分类边界与维护流程见 [`document-status-governance.md`](./document-status-governance.md)。
- 检查清单与当前 Git 跟踪 Markdown 是否一致：

```bash
node scripts/run-bounded-command.mjs --profile node-script-standard-v1 -- tools/report-active-document-contract.mjs --report
node scripts/run-bounded-command.mjs --profile node-script-standard-v1 -- tools/report-active-document-contract.mjs --check
```

- `audit:active-documents:{report,check}` 是以上 direct tool 的维护型 package aliases；`quality` 与 CI Static preflight 使用 check alias，并始终按当前 tree 动态要求 tracked/classified 相等且 findings 为空，不冻结某次分类计数或摘要。

## 发布与遥测边界

Chrome、Edge 和 Firefox 分别核对目标 workflow、实际候选提交、必需 CI、最终包和商店状态。详见 [Firefox 兼容与 AMO](./firefox-compatibility-guide.md) 和下方 Edge 章节。Firefox 使用独立的 XPI、源码归档和原生验证。核对当前 `.github/workflows/release-firefox-amo.yml` 的渠道、首次运行限制和已有上传记录。超时先查远端，已上传的操作不能盲目重试。

`build/dist` is a single-browser-target output. Run the Chrome Local Vault release
audit immediately after the Chrome production build, then rebuild for Firefox
before running the Firefox audit; do not reuse a Firefox build for Chrome audit or
a Chrome build for Firefox audit. `build:fast` / `build:firefox:fast` are only
acceptable when a surrounding standalone quality gate has already passed.

The three public store workflows build the standalone host. A tag or manual
dispatch must also match the exact lowercase main commit recorded in the
repository variable `ZENDIO_HOST_ONLY_RELEASE_SHA`. Leave this unset for
composed distributions. The workflows then fail before building or accessing
store credentials. Only set it when the standalone package itself has been
approved for **all three** store channels. Clear it after that release. Previous
tags may still contain older workflow definitions. Keep inactive store credentials
out of those environments.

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
`node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:chrome-webstore-release:check`.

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

## 正式代码入口

- foundation：`src/ui/foundation/*`
- primitives：`src/ui/primitives/*`
- neutral runtime / surfaces：`src/ui/stitch-runtime/*`、`src/ui/stitch-surfaces/*`
- retained shared host helpers：`src/ui/foundation/style-host/*`、`src/ui/hosts/content/contentDialogFocus.ts`、`src/ui/hosts/shared/contract.ts`
- exact retained usage-chart owner：`src/ui/domains/usage-chart/*`；不授权恢复 generic domain/pattern layer
- Options mainline audit：`audit:options-mainline:report` 使用 TypeScript AST 检查生产 patch/ack 链：persistence 的 readonly patches 与 store Promise 传递、controller 等待保存后才确认 intent/报告成功、store 等待 repository.patch 并返回经规范化的 authoritative acknowledgement。此静态契约忽略格式与注释差异；retired repository/sectionRegistry、single persistence adapter 和 section 直接写入限制继续生效。section 禁止直写的 source rule 由生产扫描与合成故障测试共用；测试直接提供源文本，不虚构退役目录中的文件消费者。行为正确性仍由 Options persistence/controller 的单元与浏览器路径验证。
- Options 主链：`src/options/index.ts -> src/options/runtimeEntry.ts -> src/options/app/bootstrap.ts`
- Options 持久化：`optionsDraftSession.ts` 持有 authoritative snapshot/revision 与逐路径 edit generation；`optionsController.ts` 经 `optionsStore.save()` 发送 scoped patch，`optionsControllerDurability.ts` 串行处理普通写入与可取消的退出。不可恢复的 `pagehide` 在页面仍能发消息时提交尚未交付的本地字段，交由后台按顺序写入。它不等待剪贴板和先前回执，也不重放已发送的编辑或导入前旧表单。普通补丁和整体替换结果未知时，通过原请求身份和操作类型只读查证，不能重放导入前的旧字段。后台按扩展、受信文档、标签页、框架和请求号保留最近 128 笔提交状态，不存字段内容。查证通过后重读现值，只结清对应编辑代。文档身份缺失、记录被淘汰或后台重启后无法确认时，隔离原编辑并提示用户复核保存或重新编辑。失败 admission 由新的用户交互或显式 bounded flush 重新接纳；dirty intent 清空时同步丢弃 blocked/pending 状态。`productionStitchAuthoritativeRebase.ts` 负责 mounted view 的局部重投影与 dirty/invalid widget 保护，不能用完整旧 draft 覆盖远端快照
- 设置导入从读取剪贴板前记录本页的编辑代次。等待期间照常收集输入，等替换完成再生成保存补丁。成功时只丢弃导入前的编辑，失败时保留未保存输入。若替换期间观察到更新，控制器采用最新快照并叠加本页的新编辑。设置页与复制备份共用这份草稿，无效的 YAML 输入仅留在编辑器。双页回归见 `optionsCrossContextMutation.browser.test.ts`。
- Local Vault 事务：`src/background/services/optionsMutationCoordinator.ts` 的 FIFO 在 mutation 前完成 privacy、Local Vault recovery 与 migration；初始化失败后允许下一次外部请求重新进入 barrier。`src/shared/config/deviceLocalVaultCleanupJournal.ts` 与 `deviceLocalVaultRecovery{Schema,Codec,Transaction}.ts` 持有 v3 journal；`deviceLocalVaultBindingCommitter.ts`、`deviceLocalVaultAuthoritativePublication.ts`、`deviceLocalVaultCleanupExecutor.ts` 分别负责 binding、repository publication 与 commit 后 cleanup。对应 unit 入口在 `tests/unit/background/optionsMutationCoordinator.test.ts`、`tests/unit/infrastructure/ChromeOptionsRepository.test.ts` 和 `tests/unit/shared/deviceLocalVault*.test.ts`
- Video bootstrap：`src/content/clipper/services/selectionController.ts` 调用 `src/content/video/application/videoSessionPort.ts` 的 `resolveVideoDestinationBootstrap()`，先 await session start，再 ingest capture；选择来源由 `destinationBootstrap.provenance` 显式携带。专项 unit 入口为 `tests/unit/content/selectionController.test.ts` 与 `tests/unit/content/video/VideoSession.test.ts`
- content 主链：`src/content/index.ts -> src/content/runtime/*`
- 动态导出目标事件：`surfaceChrome.ts` 将选择 action 绑定在稳定的 `.export-destination-options` 容器；实时 reconciliation 克隆新按钮时不会复制原生监听器，因此 Clipper 从真实事件目标解析容器内未禁用的按钮。Reader/Video 克隆 surface template 后仍由各自现有根事件 owner 单次分发，不额外绑定选择监听。回归入口为 `exportDestinationState.test.ts`、`clipperDialog.test.ts` 与 `sessionPanelsIncremental.browser.test.ts`；覆盖新增 Vault 的嵌套点击、显式 A 在默认值变为 B 后保留，以及首个 Video 视图和持久化 draft。

## 已降级为兼容壳的入口

- `src/content/video/session.ts`
- `src/content/video/platforms/bilibiliPlatform.ts`

## AI 对话附件

AI message images use the existing attachment writers; see the message-image
contract in `en/guides/AI_CHAT_PARSER_MAINTENANCE.md`. The browser state suite also
runs `aiChatImageAttachments.browser.test.ts`, which starts at the production AI
extractor and inspects REST, native download and local-vault bytes and links.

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
`Zendio-v<version>-edge.zip`, with the same license preparation,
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

## 历史与归档

[历史检查、预算和阶段结果](./archive/engineering-history.md)仅供追溯。当前预算以对应工具和报告为准。
