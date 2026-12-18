# Contributing to Zendio

[Build and test commands](docs/engineering-entrypoints.md) · [Testing rules](docs/TESTING-RULES.md) · [Architecture](docs/source-of-truth-index.md)

## English

Open a branch from main. Describe the problem, expected behavior and checks in your pull request. Link the release notes in CHANGELOG.md when publishing a new version.

- Current documentation status and maintenance rules live in [docs/document-status-governance.md](docs/document-status-governance.md).
- Node.js: `.nvmrc` pins `24.21.0`; package engines allow `>=24.21 <25`.
- npm: validated with `11.19.0`; package engines allow `>=11.19 <12`.
- `npm run test*` and `npm run visual*` entrypoints run `verify:runtime` first.
- Local bundled-Chromium acceptance uses the fixed two-leaf `node scripts/run-browser-test-shards.mjs bundled` route, `playwright.bundled-chromium.config.ts`, the repository-local Playwright CLI and an already-provisioned cache. The coordinator owns a fresh fixed-dist build and keeps the shared Playwright build lease through both leaves; it does not replace CI visual routes or use a system-browser fallback.
- Common local gates:
  - `npm run quality`
  - `npm run verify:preflight`
  - `npm run verify:stitch-secondary`
  - `npm run build`
- The common quality/CI path now hard-gates current UI production ownership, the canonical CSS selector scope, built content CSS packs, design-token alignment, performance hotspots, dynamic active-document governance, and the complete Git-visible GitHub Actions executable supply chain. External actions are accepted only at the reviewed full commit recorded in `scripts/config/githubActionPins.mjs` with its same-line `# vN` review alias; recursive local actions remain repository-owned composites. See [docs/engineering-entrypoints.md](docs/engineering-entrypoints.md) for the maintained entrypoints instead of duplicating their command grammar here.
- Firefox AMO automation lives in `.github/workflows/release-firefox-amo.yml`. Its credential-free prepare job binds the exact release SHA, CI provenance and immutable artifact, then runs repository static checks plus a pinned geckodriver `0.37.1` WebDriver BiDi exact-XPI smoke. The protected submit job is the only credentialed mutation boundary and uses the first-party AMO API v5 adapter for listed/unlisted submission, upload validation, source upload and signed-XPI retrieval.

## 中文

从 main 创建分支，在拉取请求中说明问题、预期行为和验证结果。发布新版本时，在 CHANGELOG.md 中补上发布说明链接。

- Node.js：`.nvmrc` 固定为 `24.21.0`；package engines 允许 `>=24.21 <25`。
- npm：当前验证版本为 `11.19.0`；package engines 允许 `>=11.19 <12`。
- `npm run test*` 与 `npm run visual*` 入口会先执行 `verify:runtime`。
- 常用本地门禁：
  - `npm run quality`
  - `npm run verify:preflight`
  - `npm run verify:stitch-secondary`
  - `npm run build`

## 日本語

main からブランチを作り、プルリクエストに問題、期待する動作、検証結果を記載してください。リリース時に CHANGELOG.md にリリースノートへのリンクを追加してください。

- Node.js: `.nvmrc` は `24.21.0`、package engines は `>=24.21 <25`。
- npm: 検証済みバージョンは `11.19.0`、package engines は `>=11.19 <12`。
- `npm run test*` と `npm run visual*` は先に `verify:runtime` を実行します。
- よく使うローカルゲート:
  - `npm run quality`
  - `npm run verify:preflight`
  - `npm run verify:stitch-secondary`
  - `npm run build`
