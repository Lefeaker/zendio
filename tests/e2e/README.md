# Zendio 集成与浏览器测试

- Vitest 项目 `e2e` 在受控平台和仓库环境中检查跨模块行为。默认测试入口同时收集 `unit` 和 `e2e`。
- Playwright 单独运行 Reader、Video 和 `*.browser.test.ts`。需要浏览器安装、跨页持久化或原生文件输出时，优先检查最终页面、草稿及实际文件。
- `performance/installedRecovery.config.ts` 使用已有的 Chrome 生产构建，检查中断恢复和附件内容。运行开发构建测试后需要重新构建生产包。

执行命令见[工程入口](../../docs/engineering-entrypoints.md)，套件范围见[集成测试指南](../../docs/E2E-TESTING-GUIDE.md)。
