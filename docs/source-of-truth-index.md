# Source of Truth 索引

按任务查阅对应入口。执行前核对实际检出的脚本、调用链和消费者。版本、语言、预算与 CI 任务集合均从当前实现读取。

## 正式入口

- 工程命令、类型与门禁：[`engineering-entrypoints.md`](./engineering-entrypoints.md)
- 文档状态治理：[`document-status-governance.md`](./document-status-governance.md)
- i18n production copy 治理：[`i18n-production-copy-governance.md`](./i18n-production-copy-governance.md)
- GA telemetry 事件与字段真值：[`ga4-telemetry-reference.md`](./ga4-telemetry-reference.md)
- GA docs / dashboard contract checker：`node scripts/run-bounded-command.mjs --profile npm-script-standard-v1 -- audit:ga:docs`
- GA analytics public-safe 运维流程：[`analytics-operations-runbook.md`](./analytics-operations-runbook.md)
- Firefox 兼容与 AMO 发布：[`firefox-compatibility-guide.md`](./firefox-compatibility-guide.md)
- 商业能力边界：[`commercial-capability-boundary.md`](./commercial-capability-boundary.md)
- 使用协议：[`terms-of-use.md`](./terms-of-use.md)
- 隐私政策：[`privacy-policy.md`](./privacy-policy.md)
- 性能与热点真值、手动真实负载入口 `test:e2e:browser:performance`：[`performance-baseline.md`](./performance-baseline.md)
- 架构边界：[`architecture-boundaries.md`](./architecture-boundaries.md)
- 设计系统治理：[`design-system-governance.md`](./design-system-governance.md)
- Options 主链说明：[`../src/options/README.md`](../src/options/README.md)
- 新手实操引导与完成依据：[`onboarding-learning.md`](./onboarding-learning.md)
- 视频截图附件模板：[`video-screenshot-attachment-location.md`](./video-screenshot-attachment-location.md)

## 当前执行主线

| 问题                 | 先查哪里                                                                                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 运行时与命令         | `.nvmrc`、`scripts/config/runtimePolicy.mjs`、`scripts/config/commandBoundaryProfiles.mjs`                                                                   |
| CI 与发布            | `.github/workflows/`、`scripts/config/releaseRequiredCiJobs.mjs`、`scripts/sync-release-metadata.mjs`。版本来源为 `package.json`                             |
| 设置和跨页保存       | `src/options/app/optionsDraftSession.ts`、`optionsControllerDurability.ts`。区分编辑、准入和权威版本，确认晚到回复的作用范围                                 |
| 本地 Vault 和隐私    | `optionsMutationCoordinator.ts`、`deviceLocalVaultRecoveryTransaction.ts`。区分本机授权、可同步配置、提交和清理                                              |
| Reader / Video       | 从实际面板追到 session、草稿、导出和目的地。显式选择、延迟元数据、回执与重试分别核对                                                                         |
| 附件和连接           | 用 `attachmentOutputIntegrity.browser.test.ts`、`downloadsOperationDeadline.browser.test.ts`、`optionsConnectionRecovery.browser.test.ts` 定位写入与恢复路径 |
| 共享界面与文案       | `tools/ui-production-ownership.json`、`src/ui/` 和 `src/i18n/catalog/messages/`。按当前生成器核对发布语言、派生资源和布局                                    |
| 性能、类型和构建预算 | 查当前报告及其输入，区分开发、生产、真实工作负载和安装包                                                                                                     |

## 历史与归档

- [历史工程索引、验收与预算记录](./archive/engineering-history.md)只用于追溯

- `archive/status-*`、历史 milestone 文档、旧迁移方案只用于追溯
- `archive/legacy-options-assets/` 与 `reference-fixtures/legacy-options/` 仅作参考夹具
- 看到 `archive` / `legacy` / `compatibility` / `retired` 时，默认不要把它当成生产真值
- dated execution / batch：[`project-stabilization-plan-2026-04-13.md`](./project-stabilization-plan-2026-04-13.md)、[`current-delivery-batches-2026-04-13.md`](./current-delivery-batches-2026-04-13.md)
- historical backlog / handoff：[`long-term-maintenance-backlog-2026-03-29.md`](./long-term-maintenance-backlog-2026-03-29.md)、[`release-readiness-handoff-2026-05-20.md`](./release-readiness-handoff-2026-05-20.md)

## 使用规则

- 想知道“现在该跑什么命令”，先看 [`engineering-entrypoints.md`](./engineering-entrypoints.md)
- 想知道“production user-visible copy 如何加 key、传 descriptor、跑 CJK hard gate 或英文 uncatalogued-copy hard gate”，先看 [`i18n-production-copy-governance.md`](./i18n-production-copy-governance.md)
- 想知道“当前 telemetry 事件、字段、分类与隐私边界”，先看 [`ga4-telemetry-reference.md`](./ga4-telemetry-reference.md)
- 想知道“GA dashboard / proxy / DebugView / retention 的 public-safe 运维流程”，先看 [`analytics-operations-runbook.md`](./analytics-operations-runbook.md)
- 想知道“现在包体和热点是多少”，先看 [`performance-baseline.md`](./performance-baseline.md)
- 如果新增正式入口、门禁口径或批次归属规则，必须同步更新本页与 [`README.md`](./README.md)
