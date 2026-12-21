# 平台、UI 宿主与领域边界基线

日期：2026-12-20

当前技术栈：TypeScript、esbuild、Vitest、Playwright、ESLint、Prettier、CSS selector gate、Zod、Stitch runtime CSS、WebExtension APIs。长期架构契约由本仓维护。工作区旧计划只用于追溯。

## 1. Composition Root 与平台调用边界

通用容器与作用域由 `src/shared/di/registry.ts` 提供。原注册入口 `src/shared/di/serviceRegistry.ts` 保留 token 和单例顺序，具体仓储工厂由 `src/infrastructure/repositories/repositoryFactories.ts` 提供。两个浏览器共用 `src/platform/downloadLifecycle.ts` 管理下载资源、超时、迟到 ID 与完成检测。

配置页和后台分别使用 `src/shared/config/vaultRouterIdentity.ts` 中的规则 ID 和 Vault ID 逻辑。两类 ID 保持原有格式。连接探测、写入与 REST 客户端共用 `src/shared/restCandidates.ts` 生成目标地址。平台层通过 `src/platform/shared/sessionDraftMessenger.ts` 提供草稿消息发送函数，保留浏览器回退，重置平台时解除旧实例绑定。内容端负责页面所有权、租约和消息语义。

正式 composition root 保持不变：

- `src/background/index.ts`
- `src/content/index.ts`
- `src/onboarding/index.ts`
- `src/options/index.ts -> src/options/runtimeEntry.ts -> src/options/app/bootstrap.ts -> src/options/app/productionStitchShell.ts`
- `src/platform/services.ts`

Options runtime 在 Chrome storage 可用分支将调用方的 storage、messaging、tabs、runtime 显式交给 `registerRepositories`。非 Chrome 分支动态加载 `src/platform/preview/optionsRepository.ts` 的 `configurePreviewOptionsRuntime`；该 owner 依次安装 preview platform services、fallback repositories 与内存 Options repository，再返回同一组 services。两个分支完成后，选定的 storage/runtime 才进入 Options bootstrap；runtimeEntry 不直接调用旧 fallback 注册代替 preview composition。

`npm run audit:repository-composition:report` 通过 TypeScript AST 检查上述实际函数、分支、导入 owner、服务连线与顺序；回归用例直接读取当前源码并在内存中注入反例。其他入口注册与 registry 禁止隐式 fallback 的原有检查保留。这是静态 composition 证据，不能替代浏览器中的持久化与交互验收。

`audit:platform-boundary:report` 将函数形参及其闭包中的同名引用与全局 API 区分开。计算方法名在外层作用域求值，方法自身的形参不能屏蔽其中的全局引用。非约定目录中的平台类型标为 `type-contract-review`，需要检查类型边界。直接运行时访问仍标为 `migration-needed`，包括平台发送函数中的 Chrome 回退。该报告保留提示性质。

验证命令：`npm run audit:platform-services:report`

DeepSeek 虚拟列表采集要求连续两次采样稳定。新窗口必须与已收集的消息有连续重叠。遇到缺口时最多回查三层中间位置，无法确认完整性时停止导出。同一会话结束采集后恢复原视口。

AI 对话的文档准备阶段持有来源页面与快照。它在导出的克隆节点上按原文档基址解析相对和协议相对的普通链接，来源没有 HTTP(S) 基址时使用请求 URL。转移到独立文档后，解析器直接读取已经定下的链接目标。原页面、绝对链接和笔记内部锚点保持原样；链接解析不参与图片请求。Grok、DeepSeek 和 ChatGPT 的重复采样比较实际导出的链接目标，忽略被对应解析器丢弃的控件和代码块中的链接。

## 2. UI 分层边界

- `src/ui/foundation/*`：横切真值，不承载业务。
- `src/ui/primitives/*`：统一基础语义，不感知仓储与 feature 生命周期。
- `src/ui/stitch-runtime/*` / `src/ui/stitch-surfaces/*`：neutral runtime 与共享 surface graph。
- `src/ui/foundation/style-host/*`：共享样式注入边界；`src/ui/hosts/*` 只保留 content focus 与 shared host contract helper。
- `src/ui/domains/usage-chart/*`：当前唯一保留的共享 usage-chart 实现；该精确 owner
  不授权恢复通用 `patterns` 或其他 generic domain。

## 3. neutral shared UI 与 feature owner 的依赖方向

允许：

- `Options section / content session / presentation` → `src/ui/stitch-runtime/*` /
  `src/ui/stitch-surfaces/*` / retained primitives and foundation helpers
- exact `usage-chart` owner → `src/ui/primitives/*` / `src/ui/foundation/*`
- feature-local Options / Clipper / Reader / Video UI → shared neutral runtime or primitives, without recreating a generic host layer

禁止：

- shared `src/ui/*` → `src/options/*` or `src/content/*` feature implementation
- `foundation / primitives / neutral runtime` 反向依赖 feature 或 repository

## 4. 宿主与 style host 边界

- `src/ui/foundation/style-host/index.ts` 承接 stylesheet bridge 真值
- `src/ui/hosts/content/contentDialogFocus.ts` 只承接共享 focus lifecycle；`src/ui/hosts/shared/contract.ts` 只承接 host type contract
- Options modal 由 `src/options/stitch/render/renderStitchView.ts` 经 neutral runtime 渲染
- Clipper host 由 `src/content/clipper/components/clipperDialogHostAdapter.ts` feature-local 挂载；Reader / Video panel 分别由 `src/content/reader/ui/ReaderDialogPanel.ts` 与 `src/content/video/ui/VideoDialogPanel.ts` 拥有
- 阅读和视频面板共用 `src/content/shared/panels/sessionPanelController.ts`。它负责挂载、样式加载、折叠恢复、列表更新和资源释放。两个业务面板注入内容和事件绑定，分别处理高亮与视频采集。完成操作依次等待批注草稿、笔记编辑器的待处理内容，再调用业务导出回调。
- 视频面板的新增备注框在创建时间点时就可输入。等待保存和输入法组合结束后，`src/content/video/ui/videoNoteEntry.ts` 只向本次创建返回的记录 ID 移交文字和选区。期间刷新列表要保留新增框内容，切换到其他编辑器时不能抢回焦点。创建失败时保留当前面板内的输入供重试，并阻止遗漏这段文字的导出。
- 视频面板在没有记录时显示计数 0，新增行展示输入提示。无视频、保存失败和恢复操作的提示仍由各自的状态处理。
- `src/ui/stitch-surfaces/builders/sessionView.ts` 组装标题栏、列表和底栏。`src/ui/stitch-runtime/styles/session.css` 汇总阅读与视频的样式依赖，面板专用变量集中在 `runtime/session-tokens.css`。播放器速记浮窗直接挂在宿主文档中，样式变量限定在浮窗内。
- `scripts/build-preview.mjs` 生成的 `runtime.html` 使用当前 Options 样式入口，与扩展按面板打包的样式做浏览器对照。`index.html` 及原有独立预览继续使用冻结的参考样式。
- Reader / Video session panel 的固定 shell、named refs 与 keyed item reconciliation 继续由 `src/ui/stitch-runtime/render/{renderRuntimeSurface,keyedSessionList}.ts` 提供；Reader 使用 `src/ui/stitch-runtime/render/rootActionDispatcher.ts`，Video 的 cross-realm-safe event bindings 由 `src/content/video/ui/videoDialogPanelEvents.ts` feature owner 持有；feature facade 只注入 surface content、回调与生命周期，routine update 不得替换 shadow root、完整 window 或未变化 item
- Reader / Video action 成功、失败、取消、dismiss、supersede 与 late completion 继续由 feature session/mutation owner 决定；neutral renderer 只负责稳定 DOM、可访问 status 与幂等 dispose，不得持久化业务状态或发送 telemetry
- Options routine update 通过 feature callback 进入 lazy `src/ui/stitch-runtime/render/sectionInvalidation.ts` runtime chunk；该 neutral owner 只接受 `theme`、`sidebar`、`resource-modal`、六个 section owner、`locale-schema` 与显式 `all-invariant-recovery` 的闭合集合，不得把未知 caller 降级为整页重建
- Options feature 层负责 scope-to-action、success/failure/cancel/dismiss/dispose/retry/late-completion 与 rollback 语义；neutral invalidator 只合并 pending scopes、保存/恢复 focus/selection/scroll 并在 dispose 后 no-op。普通 section invalidation 保留 `.main`、sidebar、未变化 section、modal 与 YAML widget 身份
- Options invalidation loader 拒绝或 owned root 缺失时只进入已枚举 `all-invariant-recovery`；privacy 字段共享同一串行 persistence owner，连接/文件夹/usage 等异步完成使用 active generation guard。dirty YAML 只在 `output`、`locale-schema`、`all-invariant-recovery` 或最终 collect/teardown 边界 flush/destroy；durable import 成功后先重置完整 draft/state/domain/widget truth，再对所有依赖 owner 做全量 invalidation，即使 analytics transfer 随后失败也不得保留 stale DOM
- `src/content/shared/panels/styleSheetManager.ts` 与 `src/content/clipper/shared/styleSheetManager.ts` 只能经由 foundation/style-host 访问 shadow bridge

## 5. Repository 与状态边界

- `IOptionsRepository`、`IMessagingRepository`、`IYamlRepository` 仍是正式主合同
- `productionStitchShell.ts` 是当前 Options 生产 UI 适配入口
- 旧 Options layout shell 与最终旧 section/form 兼容源码已退役；retired Options 兼容类不得重新接入生产启动链
- retired Options compatibility classes 与旧 preview runtime 不得作为 experimental shell、fallback shell 或 verification shortcut 恢复
- session / UI state 禁止重新使用 `window.__aiob*` 全局变量传递

设置补丁无法确认时，原编辑保留给用户复核，不能并入其他字段的自动保存。后来的同字段修改即使等于上次读到的值，也要等这次修改获得确认后才能清除。查证中的修改与显示复核提示后的修改遵循同一规则。

YAML 覆盖配置在组装后订阅设置仓储。显式更新和仓储通知优先于尚未返回的首次读取。设置页与 YAML 订阅通过 `acceptInitial` 在首次快照返回时检查是否仍需初始化。首次快照与存储变更合并时按变更处理，其他页面的更新必须仍能送达。重置后即使原订阅的回调或请求迟到，也不能更新新实例。测试需同时覆盖延迟注册、重置、读取失败和后续正常更新。

## 5.1 Content Session Mutation 与 Draft Terminal 边界

- `src/content/sessionMutations/sessionMutationTransaction.ts` 是 reader / video 会话中“乐观 UI 变更 -> 持久化 -> commit/rollback”合同的共享边界；reader 通过 `ReaderSession.runDraftMutation` 进入该边界，video 通过 `runVideoCaptureMutationTransaction` 适配同一共享 runner。
- Reader / video 的 draft-backed mutation 不得在 durable save 成功前发送成功 telemetry，也不得在 save 失败后保留已回滚的 UI / DOM / draft 状态。
- 阅读备注在排队或保存期间允许继续输入。提交和回滚只能处理本次快照，不能覆盖晚到的新输入或接管另一条高亮的编辑器。测试分别核对面板草稿和持久化内容，包括清空以及改回旧值。
- 新建阅读锚点时，选区首节点明确位于记录结构之外才可跳过记录索引。新索引不生成历史匹配键，读取旧草稿和重绘后导出仍须兼容历史格式。全文导出按阶段对克隆文档的标记分组，恢复标记后重新取节点，移除包装后再处理脚注。
- 阅读恢复先核对页面身份。记录按同一容器内引文前的字段和链接、外层记录及标题定位，再在记录中精确匹配唯一引文。沿用 64 字符 `block`，`r3:` 不依赖粗体或表头，排除整列相同的说明和逐行递增的序号，列中只有部分相同的地区仍参与归属。单条记录前新增同级记录时，移动的标签也必须在本条内完整且唯一。旧 `r2:` 必须整对摘要相符，不能从其它记录补齐。`r1:` 和无版本摘要另核实主体与本地上下文，`s1:` 只按未变快照恢复。无版本的两字段摘要只有在已核实的原始窗口覆盖完整唯一主体且邻接摘要相符时才提供额外位置证据。公共粗体说明不具备这种证明力。恢复和导出克隆在插入标记之前统一检查区间冲突，歧义项提示未能定位并保留独立摘录和来源。
- 每个截图缓存键可以被多份独立稿件引用。后台在同一草稿队列内读取全部有效记录，并在缓存事务提交前阻止换主和删除交错。活动、可恢复及待确认稿都保护原图。清理、替换和限额淘汰只能处置无引用项，最后一份引用解除后照常回收。若原图不可读，保留引用并提示，用户先选择不附图，再次选择才从当前画面截图。
- 视频备注的先后顺序按当前片段上的提交身份判断。较早的保存完成时，如果有后续提交或仍有不同的草稿，保留新输入与暂停状态，不得用旧回执结束编辑。失败时只能恢复本次写入的旧值，保留等待中的用户输入。两个面板都按行跟踪最新在途提交及之后的实际输入。每次应用或回滚后根据该输入和新正文重新计算差异，不能从差异消失推断用户没有重新输入。最后一次提交完成或该行删除后释放对应状态。
- 视频导出先保存结果未知标记。收到写入成功回复后保存已确认标记，并再次核对正文。只有已确认的同一修订、相同完整内容且无待写操作时，终结前才省略重复保存，仍须精确读取、终结和移除。
- 视频恢复成功后继续写已认领的 draftId 和修订。离页时先提交未入队的编辑并冲刷已有队列，释租后到达的隐藏通知不能重启保存。阅读或视频的活动稿保存仍在途时，即使没有下一笔输入，离页释租请求携带后继快照与前一笔请求号。后台校验已提交回执与当前键、修订、租约、文档和所有者后原子写入并释租。前序未提交时，只有请求明确提供原修订，且后台证实记录摘要与该修订的回执吻合、租约和所有者未变时，才可在原记录上更新。迟到的前序请求或回复不能覆盖已交接版本。释放回复丢失时只对原键、原租约与同一修订重放请求。终结只处理本次认领的稿件，不能凭同一网址、内容或捕捉 ID 清理其他记录。
- 仅同一键、同一租约、从待写修订开始连续确认的续租，才能证明原保存已无法提交。此后使用新请求号重建最新输入。续租冲突时，原保存可能已成功，只能以原请求重试。续租和保存同时争用一个修订且回执未知时，离页请求可附带一个 `competingSaveId`。后台核对唯一有效的前序及其结果摘要。两笔均未提交时仍须验证未变的原修订和所有权。
- 未确认保存的重试不能因缺少记录而重新创建草稿。活动编辑器确实遭遇容量淘汰时，只有重建请求会额外携带原活动记录 `evicted`。后台写入前核对键、原持有者、文档、修订和仍然有效的结果摘要。已被其他页面接管、终结、历史过期、同一时刻的回执淘汰无法排除或旧客户端的 `recreate-` 请求缺少凭据时，拒绝重建。编辑器显示保存失败时，先保留本地输入，不能把它当作已可从存储恢复。
- 普通保存先在页面按完整记录预算打包。压缩未结束就离开时，页面提交最新原文，后台先校验所有权和结构，再按原预算打包。已经压缩的请求不会重复归档。页面只在不可恢复的 `pagehide` 交接并释放，取消导航保留面板和租约，缓存页面保留活动所有权。旧浏览器的原生受信通知即使没有缓存标识也按离页处理。网页脚本派发的事件不论有无缓存标识、取值如何，均不得销毁宿主或释放租约。脚本构造的 PageTransitionEvent 默认也会携带 false。续租未返回、保存回复丢失和未知导出期间的新输入均沿用原稿。续租回复未知时保留原操作身份，在下次写入或续租时使用原请求确认，不能按任意读到的新修订继续写。后台保留未知导出的操作 ID、快照和附件进度。
- 首笔保存尚未收到租约时，仅允许携带前序请求号、修订 1 和空租约的交接。当前租约或当前发送方有受信文档标识时两者必须一致。两端均无文档标识时，页面用 Web Crypto 生成的首笔私有 UUID 作为交接凭据，初次保存仅发送其摘要作为创建请求标识，退出时提交原凭据。后台验证摘要以及页面、标签页、框架和窗口归属。无法核实凭据、旧版不支持、换主或记录不匹配时拒绝交接，保留已写入版本。存储索引和草稿不包含凭据原文。
- 首个保存未被后台受理时，原页需要携带私有创建凭据和此前查无草稿的请求号。仅在一次租约时长内发出的同页首笔保存携带该证明。后台核对同一标签页、框架、模式和网址的有效空结果回执，且原键不存在、无后续写入历史，才允许在原键创建可恢复稿。删除后迟到的原请求、凭据到期、索引丢失或同一时刻的回执淘汰无法排除时，不从缺失记录推断可以创建。
- 阅读和视频的常规草稿清空与自动保存走同一写入队列。删除回执到达、旧身份清理完成后，才用最新内容构造下一次保存。重放未确认的写入时也要遵守这一顺序。
- Notebook 的 `notebook` 保留用户编辑的完整 Markdown。`notebookFootnotes` 按生成的脚注编号记录高亮或视频片段 ID，空槽为手写引用保留编号，编辑视图和导出用同一映射。单独修改已关联的高亮文字时，关联随该次修改保留。整篇替换时不能只靠编号认领新正文。视频时间戳与截图按 capture ID 绑定。旧草稿缺少 ID 时使用高亮文本与定位链接匹配。不要按新增行数与删除行数配对媒体或批注。
- Reader 和 Video 保存草稿时，`largeComments.ts` 按序列化后的整份有效载荷、页面标题、规范网址、草稿 ID 和旧版清理信息计算字节，另留 8 KiB 给后台生成的租约、修订等字段。离页交接沿用在途保存的页面信息。接近预算时可合并压缩多条短批注及笔记正文，真实或无法确定的 `aiob-attachment:` 附件目标保留明文，正文仅提及孤立协议名时可打包，截图引用和导出回执也必须可见。继续兼容明文和两种已有归档，保留 32 MiB 解压上限。后台仍按完整记录的 512 KiB 上限裁决，超限时保留上次写入并报告失败。
- `notebookStorage.ts` 只在持久化时压缩较长的基线。可选字段 `notebookBaseParts` 包含原文片段和指向同一条记录正文的 UTF-16 起点及长度，读取时还原 `notebookBase`，兼容完整基线及早期追加式笔记。导出快照继续使用展开的正文和基线。回退至不支持此字段的版本前，应先在支持版本恢复并导出新草稿。
- 全文受控标记用 `inlineMarks` 中的高亮 ID 和 UTF-16 起点定位。同一高亮分成多段时只在最后一段补引用。视图中的内嵌脚注回写到文末时要换算位置，撤销同步恢复归属。失去定位时保留手写正文，新批注随带来源的摘录单列。
- 全文首次编辑保留用户正文，`notebookMeta.reader` 标识后续按主动摘录合并，`notebookBase` 跟踪生成的摘录行。完成时只从当前设置生成元数据，不重新读取网页正文。自由正文与新增摘录冲突时保留编辑，并将新增摘录单列。列表与笔记本按 ID 投影可识别的批注，无法定位的自由文本不反写列表。
- `notebookMeta` 是可选的草稿辅助信息。损坏的基线片段回退为独立正文，不能因为可选字段损坏就删除整个草稿。条数限制只作用于结构化条目和对应帧槽，保留手写文本并记录恢复数量。编辑稿本身仍受原有字节上限约束。首次视频导出和恢复使用同一正文引用范围。代码示例、转义和未知帧标记应保留。
- 切换至 Notebook 前等待列表已提交的修改完成。仅由可唯一定位的高亮和脚注定义共同确认批注归属。代码围栏与未关联脚注不参与逐行更新。隐藏时间戳时按帧槽保持关联，撤销时恢复可见状态。旧全文或基线异常的编辑稿以恢复时已有的摘录为基线，后续新增操作可继续合入。
- 时间链接是否由系统生成，以包含待确认批注的生成正文和对应帧槽为准。编辑时只平移未被改写的链接区间，撤销时恢复原区间。相同网址、编号或时间均不能让手写链接继承捕捉 ID。隐藏、撤销和重做在投影正文前同步设置可见性，由同一笔草稿保存提交，避免旧操作单独排队覆盖最后一次编辑。
- 视频备注写回以同一帧槽之前的完整记录为边界。用编辑前正文和本次替换范围确认归属，允许在末尾一次插入多行。恢复和列表替换按完整行匹配，不能因为末行恰好等于旧备注就舍弃生成的时间链接。
- 视频续写保留原导出的截图引用。加载预览时若有未决导出，未命中缓存也不清理原引用。新快照只对实际导出范围内的截图引用做一致性校验，仍核对全部正文、条目和目的地。只有用户取消且收到明确的内容拒绝时才允许跳过被拒绝的草稿写入，清理仍校验已持有的键、版本和租约。
- Vault 的后台文档发现可以共享，失去所有等待者后允许重新发现，不能自动重放原生写入。设置页收到绑定回执后须核对权威状态，不能依据当前对象是否换过引用判断是否有新写入。
- 完成操作等待图片粘贴队列，失败须用户确认。扩展后台启动、草稿清理和新图片入库时回收过期图片，保留活动草稿和有效可恢复草稿中的引用。读取失败不得作为删除依据。
- `src/content/sessionDrafts/sessionDraftRepository.ts` 是 session draft restore 选择的唯一仓储边界；`discarded` 与 `exported` 属于 terminal 状态，允许留存在 exact storage key / index 中作为 cleanup evidence，但不得被 `loadLatest` 或 `listCandidates` 恢复。
- Reader / video cancel 与 export success 必须先写入 exact-key terminal draft envelope，再执行 cleanup / success analytics；terminal 写入失败必须保留 mounted session 与 retryable visible state。
- 已知 exact storage key 时不得用 draft id 做清理范围，因为同一 `draftId` 可能与不同 page / owner context 的 durable draft 共存。
- 草稿恢复调度与 Reader / Video 接收端共享同一套规范化页面身份。切页使认领失效时，释放旧租约并重新调度当前页面的恢复。
- 普通剪藏与视频提示从配置订阅的首份快照初始化，BFCache 恢复后重新订阅。Reader、Video 与视频提示共用内容端语言资源，各自的生命周期结束时取消订阅。

## 5.2 截图缓存与后台草稿服务

- 内容脚本只发送受保护的截图消息类型。旧后台不识别时不得降级为普通消息，读取也可能删除过期图。新后台对旧页面和新页面一律在草稿队列内核实引用，无法核实时拒绝操作。无法读取原图的会话在导出前提示重新加载扩展与页面，已成功的写入不能因缓存清理失败而重发。

- 旧引用失配时保留有效的新截图。按引用删除需要在同一 IndexedDB 读写事务或旧存储串行队列中重新核对版本。仅确认缺失或无效时才清除草稿引用。消息、存储或序列化故障保留引用，禁止后台补帧覆盖原图。
- 后台首次加载完整索引和草稿后，精确读取及续租可仅加载目标正文。沿用单写入者和完整索引，校验目标记录及其版本。遇到索引变化、迁移、待清理项或目标异常，恢复全量校验。
- Reader 和普通剪藏通过同一发送函数核对消息预算与保存回执。Video 按自身信封检查。目标写入与回执之间中断时保留未知状态和草稿，普通完成操作不得自动重写。

- 视频笔记用 `zendio-frame:` 标记中的记录 ID 关联时间戳、备注与截图。相同秒数和相同链接可以对应多条记录。即使没有截图，也要保留标记到导出前，单条删除与草稿合并都要区分这些记录。
- 当自动恢复正在为当前文档领取草稿时，视频悬浮入口、快捷键和控制栏速记等待领取完成并复用已有会话。会话存在时隐藏悬浮入口，保留控制栏速记，面板按按钮位置避让。普通播放器按页面未滚动时的按钮位置预留空间，避免正文滚动时面板在编辑中突然换边。
- 阅读和视频模式使用 Shift 划词时，正文中的新拖选从鼠标按下处开始。保留表单、编辑区和链接的原生操作，避免将面板中上次编辑的光标当作新摘录的起点。
- 恢复草稿可先显示备注。导出在生成快照前等待本次恢复所需的原图读取完成，超时或原图不可用时保留草稿。切换页面后不允许旧读取触发新会话的导出。
- 截图只使用已解码画面的原生尺寸。隐藏播放器有 1 像素的布局框，不能据此判断视频已经就绪。主动截图时，当前画面与取整后的时间戳在同一秒即可使用。需要跳转时只能调整隐藏播放器，并等待定位完成。
- `src/shared/videoScreenshotCache/` 拥有截图值模型、缓存引用、仓储端口、消息协议和纯索引策略；不依赖 content、background 或 storage adapter。截图与页面 capture 的组合仍在 `src/content/video/types.ts`。
- `src/infrastructure/videoScreenshotCache/` 实现仓储、IndexedDB Blob store 和旧 storage.local 适配器。旧索引读写及串行队列属于该适配器；共享 policy 只计算保留/移除集合。数据库名、版本、storage key 与消息格式保持兼容。
- `src/background/services/videoScreenshotCacheService.ts` 组合仓储并处理消息；`src/content/video/videoScreenshotCacheClientRepository.ts` 通过共享协议访问后台，页面不导入持久化实现。旧 content 缓存实现入口已移除。
- `src/background/listeners/sessionDraftMessages.ts` 负责请求解析、可信发送方与路由；`sessionDraftLegacyMigration.ts` 负责旧草稿校验、迁移提交和清理，`sessionDraftStoreMutations.ts` 统一 mutation identity 与转换描述，`sessionDraftOwnerLivenessProbe.ts` 持有实际存活探测。后台服务不再经 listener 反向获取这些实现。
- 终态结果类型由 `sessionDraftTerminalState.ts` 持有；引导步骤类型由 `practiceLessonTypes.ts` 持有。状态/类型模块不反向依赖消费它们的 finalizer 或 view。
- 选区处理、剪藏弹窗和选区 Markdown 转换共用 `clipFlowSelection` 的按需加载入口，异步提交使用已捕获的文本、HTML 和 Range。弹窗加载后再次检查页面可见性和扩展上下文。阅读导出和笔记编辑共用 `readerNotebook` 加载 Markdown 构建器。开发测试页面独立打包，避免测试入口改变应用分块。
- `src/dev/contentOrchestratorHarness.ts` 已直接加载 Reader / Video 会话，面板 factory 同样直接引用；不为已加载组件增加动态导入包装。该测试入口仍排除在生产构建之外。
- 回归沿用缓存 repository、IndexedDB 和草稿 store 单测，以及已安装扩展的 `videoScreenshotCacheMigration.browser.test.ts`、`videoScreenshotCacheOperations.browser.test.ts`、`sessionDraftConcurrency.browser.test.ts` 与 `sessionLifecycleRecovery.browser.test.ts`。

## 6. registry 式协调的当前口径

- `sectionRegistry.ts` 仅保留极少量兼容协调，不再接受新增职责
- 新增协作优先采用 typed controller、explicit callback 或 state-driven rendering
- Privacy 与 vault-router 的真实 Options UI 所有权在 `src/options/stitch/**`、`src/options/app/**`；Reader / Video 与 support prompt 的真实 UI 所有权在 `src/content/**` feature-local modules。共享 `src/ui/domains/*` 不再声明这些 owner；YAML 配置 UI 的当前 owner 是 `src/options/yaml-config-editor/**`。
- 旧 Options preview 验证源码已迁到 `tests/fixtures/options-preview/**`；retired preview 源树不再是生产或验证 owner
- `src/options/widgets/**` 不得重新获得非 YAML production UI ownership；非 YAML widget 只能在明确 owner 与删除条件下作为迁移资产保留。
- compatibility shells、barrel/type-only files 与 source aliases 不是 source-of-truth docs；它们必须有明确 owner 与删除条件，且删除前必须通过 Non-Production Code 3.0 六项 owner proof。
- `npm run quality` 当前强制执行 retired-code、production-shape、build-graph、non-production-source check 与 dependency-cruiser hard gates；架构边界变更必须保持这些 hard gates 为绿。
- `npm run audit:non-production-source:report` 是 inventory evidence，完成态必须退出 0；若出现 report blocker，必须逐 exact path 迁移、六证据删除或显式 retained-contract 分类。`npm run audit:non-production-source:check` 才是可接入 hard gate 的安全命令。
- 2026-05-21 owner-proof checkpoint：`src/options/app/changelogContent.ts` 与 `src/components/trial-notice.ts` 仍是 retained facade；`src/content/reader/highlightController.ts` 与 `src/content/runtime/contentClipOrchestrator.ts` 仍是 migrate-import-owner。它们不得进入 M6.2 删除批次，除非新的六项 owner proof 表明确标记 `delete-approved`。
- 2026-06-22 commercial capability boundary checkpoint：`src/components/trial-notice.ts` 继续是 retained facade，仍未获得 delete-approved 六项 owner proof；本 milestone 不删除、不挂载该组件。`src/background/trialLifecycle.ts`、`src/utils/trial-manager.ts` 与 `src/utils/trial-manager-ports.ts` 是 production-owned，因为 background startup imports the trial lifecycle path. Public Reader / Video / Options code must not import private entitlement, subscription, customer, payment, or Pro concepts.

## 7. 持续审计

- `npm run audit:platform-services:report`
- `npm run audit:repository-composition:report`
- `npm run audit:ui-architecture:report`
- `npm run audit:components:report`
- `npm run audit:imports:report`
