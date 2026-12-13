# 选项页多语言适配真值说明

更新时间：2026-12-13
适用范围：`src/options/**`。跨 Options、content、background、export、onboarding、trial 与 parser 的 production copy 总规则见 [`i18n-production-copy-governance.md`](./i18n-production-copy-governance.md)。

维护页的诊断报告由 `maintenance:diagnose` 收集当前表单和 widget 草稿，再经 `buildDiagnosticsReport` 生成。报告默认只包含配置是否存在、数量、受限枚举、数值与端口冲突等检查结果，不序列化原始配置，不显示凭据、用户名、Vault 名称/标识、路径、端点、自定义文本或无效枚举原文。隐私提示、已配置用户名状态及未知值提示均由 runtime catalog 翻译。诊断不会修改草稿或存储；“复制配置”仍是包含密钥的完整备份，两者不可混用。扩展报告时应只增加明确可公开的检查结果，不能把用户配置放进 `rawBlock` 或消息参数；只清除 `apiKey` 无法覆盖自定义 YAML、模板或端点中的私人内容。

## 当前真值

- `Options` production 路径的可见文案必须走 `Messages` -> `src/i18n/catalog/messages/<lang>/runtime.json` / `schema.json` -> `src/i18n/generated/locales/*.generated.ts` 链路。
- production Stitch schema、builder 与 setting/resource/runtime surface copy 现在以 `SchemaContext.messages` / `SchemaContext.t(key, fallback)` 为主消费面；`src/options/app/**` 中的 shell/runtime helper 也必须读取当前语言 `Messages`，不能再把中文 preview copy 当 English fallback。
- `src/options/stitch/content.ts` 仍承载结构性 content truth，但 production body copy 不得靠手写中文默认值维持；native language labels 仅允许保留在语言选择器 option 文本中。
- Options 若消费 background/content 返回的 user-visible 状态，必须解析 `messageDescriptor`、`errorDescriptor`、`labelDescriptor` 或 `userMessageDescriptor`，并用当前 `Messages` 格式化；不要把 legacy `message` / `userMessage` 字段当成新的中文生产 fallback。
- 设置页按 `RELEASE_LANGUAGE_ORDER` 展示 57 项语言和地区变体。乌尔都语、阿拉伯语、波斯语、希伯来语使用从右到左的界面布局。
- 新增语言时，在 `src/i18n/catalog/releaseLanguageNames.ts` 登记代码和名称，在 `languages.ts` 设置需要的地区别名、回退语言及书写方向，并在 `portHints.json` 保留可替换的 `{httpsPort}` 和 `{httpPort}`。商店简介、运行时界面和设置页文案分别维护在同一语言目录的 `static.json`、`runtime.json` 和 `schema.json` 中。
- Chrome 商店支持其中 55 项，包括澳大利亚英语（`en_AU`）。乌尔都语（`ur`）及香港繁体中文（`zh-HK`）在扩展内提供；构建时仅为 Chrome 支持的语言生成 `_locales` 目录。
- production selector 禁止出现非 canonical `es` 与 dev-test-only `qps-ploc`。

## 术语选择

- `vault` 指存放笔记、附件和配置的文件夹。翻译仓库选择器、路径和保存失败提示时，优先核对对应语言的 Obsidian 用词。[Obsidian 术语表](https://github.com/obsidianmd/obsidian-translations/blob/master/terms.txt)
- `clip` 在保存按钮上表示把页面或所选内容保存为笔记。`highlight` 指在阅读模式中标记的一段文字。检查这两类操作时，可参照同语言的 Web Clipper 按钮和提示。[Web Clipper 语言资源](https://github.com/obsidianmd/obsidian-clipper/tree/main/src/_locales)
- `Finish & export` 会结束本次会话并导出笔记。翻译要保留两个动作。阿拉伯语采用「إنهاء وتصدير」，其中「تصدير」是软件导出文件时使用的动词性名词。[阿拉伯语文件导出用例](https://support.microsoft.com/ar-sa/excel/get-started/import-or-export-text-txt-or-csv-files)

## English residual rule

- English residual 检查以 production language selector 为边界：允许 selector option 内保留 native language names，例如 `简体中文`、`繁體中文`。
- selector 之外的 production settings/body/resource/runtime 文案在 English 下不得残留中文。
- 当前基线由 `tests/utils/optionsI18nTextAssertions.ts` 中的 `collectTextExcludingLanguageOptions()` / `expectNoChineseSettingsCopy()` 实现；任何未来规则放宽都必须先证明仍能拦截非 selector 残留。

## 当前验证锚点

- `tests/e2e/optionsLanguageSwitch.test.ts`
  - 验证 selector values 精确等于 `RELEASE_LANGUAGE_ORDER`
  - 验证 production selector 不包含 `es` / `qps-ploc`
  - 验证 `zh-CN -> en` 后六个 primary settings panels 都切到 English copy
- `tests/e2e/multilingualExpansion.test.ts`
  - 验证 release locale expansion 与 language normalization 仍匹配 release truth
- `tests/unit/options/productionStitchShell*.test.ts`
  - 验证 shell re-render、schema context 与 current messages 更新链路
- `tests/unit/options/schemaI18nParity.test.ts`
  - 验证 generated schema/runtime locale parity 与 representative key 覆盖
- `tests/unit/options/productionStitchSchemaPresence.test.ts`
  - 验证 production shell 暴露完整 selector values，且不包含 `qps-ploc`

## 未来修改 Options 文案的必跑命令

新增或修改 production Options copy 时，至少完成以下步骤：

1. 在 `src/i18n/catalog/messages/en/runtime.json` 或对应 `schema.json` 添加 English baseline key。
2. 在全部 release locale 的对应 catalog source 中补齐同名 key。
3. 运行 `npm run i18n:catalog:generate`，刷新 generated locale artifacts。
4. 确保 schema/builders 通过 `SchemaContext.t()`，shell/runtime helper 通过当前 `Messages` 读取新文案；不要引入新的 hardcoded body copy。
5. 补齐最小回归测试，至少覆盖 schema/render/runtime 中受影响的 production owner。
6. 运行以下命令并保留结果：
   - `npm run i18n:catalog:check`
   - `npm run audit:locales:report`
   - `npm run build:dev`
   - `npm run test:i18n`
   - `npm run audit:i18n-hardcoded-user-copy:check`
   - `node scripts/run-bounded-command.mjs --profile vitest-v1 -- run --config vitest.unit.config.ts tests/unit/i18n/hardcodedSurfaceCoverage.test.ts`
   - `node scripts/run-bounded-command.mjs --profile vitest-v1 -- run --config vitest.unit.config.ts tests/unit/options/productionStitchShell*.test.ts tests/unit/options/schemaI18nParity.test.ts tests/unit/options/productionStitchSchemaPresence.test.ts`
   - `node scripts/run-bounded-command.mjs --profile vitest-v1 -- run --config vitest.e2e.config.ts tests/e2e/optionsLanguageSwitch.test.ts tests/e2e/multilingualExpansion.test.ts`
   - `npm run verify:stitch-secondary`

- 若 copy length、layout 或 modal/runtime preview 明显变化，再追加：
  - `npm run visual:stitch`
  - `npm run visual:test`

## 当前剩余风险

- 旧 preview HTML、历史归档文档与 compatibility-only 模块里仍可能保留示例性硬编码文本，但它们不构成 `Options` production truth。
- 若未来只补 catalog source、不补 English residual 测试或 `SchemaContext.t()`/`Messages` 消费链验证，中文回流仍可能在 selector 之外复发。
- 若未来 connection/storage/error 等跨边界 payload 新增可见字段，但没有 descriptor sibling，会被 `audit:i18n-hardcoded-user-copy:check` 作为 descriptor-boundary regression 阻塞。
