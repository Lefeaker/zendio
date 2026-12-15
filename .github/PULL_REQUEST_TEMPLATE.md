# 改动与影响

说明用户可观察的变化、涉及的模块和主要风险。

# 验证

参考[工程入口](../docs/engineering-entrypoints.md)。列出检查对象、结果和未覆盖项，标明不适用的原因。

- [ ] 涉及测试体系时，按[测试变更规则](../docs/TESTING-RULES.md)说明查重与取舍、实际执行入口和结果。改变执行范围时附耗时、覆盖差异及例外。
- [ ] 质量与预检通过（`node scripts/quality-check.mjs`、`node scripts/verify-preflight.mjs`）
- [ ] 相关单元、集成、浏览器、视觉及多语言检查覆盖实际改动
- [ ] 涉及 Options / Stitch / runtime UI 时通过 `node scripts/run-bounded-command.mjs --profile stitch-secondary-v1`，核对相关 Options 文档、共享控件和现有样式体系
- [ ] 涉及构建、manifest 或发布链路时完成 Chrome 和 Firefox 构建、受影响的包与发布检查
- [ ] 对照当前 CI 和任务要求，说明尚未完成的验证或交付步骤
