# E2E Testing Guide

## Canonical commands

All executable test tools run through the Node 24.21.0 command boundary. The
boundary resolves the tracked profile, absolute executable, argv, canonical
repository cwd, closed environment, descriptor policy, output limits and
cancellation behavior. Do not replace these routes with `npx`, a bare binary,
a shell command chain or a caller-selected timeout/concurrency value.

### Vitest flow tests

The default `vitest-v1 -- run` route loads both named projects. Each uses its
own setup files and collection rules. Select the integration project alone with
the following command.

```bash
node scripts/run-bounded-command.mjs --profile vitest-v1 -- run --config vitest.e2e.config.ts
```

A single registered E2E shard uses the direct coordinator and remains
single-process:

```bash
node scripts/run-test-shards.mjs e2e options
```

All E2E shards use the fixed `vitest-shards-v1` policy:

```bash
node scripts/run-test-shards.mjs e2e
```

The named Vitest groups are stable selection boundaries. Running all unit
shards schedules seven batches under the existing three-worker limit. A named
group still runs its complete original selection in a single leaf. Multi-batch
unit and integration runs disable the Vitest result cache to avoid concurrent
writers. The default and coverage commands retain their normal cache behavior.

On macOS only, parallel unit batches run in separate Vitest fork processes
to avoid the observed Node worker-thread crash during V8 marking. A named
unit group and the default, coverage and E2E commands keep their configured pools.

### Browser interaction harness

```bash
node scripts/run-bounded-command.mjs --profile npm-script-browser-v1 -- test:e2e:browser
```

The State and Architecture npm routes each run at most two Playwright workers
against one development build. Distinct profiles, download locations and per-test
outputs keep workers independent. Architecture can schedule languages separately,
while both themes for one language share its test context. The standalone reader
configuration defaults to one worker. Do not rebuild the same dist during a run.

The fixed browser shard coordinator owns the YAML, reader-panel and smoke
descriptors, uses at most two live leaves, and allocates separate result and
HTML-report directories:

```bash
node scripts/run-browser-test-shards.mjs e2e
```

The required Browser smoke matrix runs the migration harness once in `other`.
Every shard builds its own Chrome production bundle before installed recovery.
All six Smoke and State jobs must pass. For a [single shard](./engineering-entrypoints.md#state-资源与恢复耗时)
set `ZENDIO_RECOVERY_SHARD` to `reader`, `video` or `other` on the test command.
Leave it unset for the complete suite. Run these in order without an intervening development build.

```bash
node scripts/run-bounded-command.mjs --profile npm-script-build-v1 -- build:fast
node scripts/run-bounded-command.mjs --profile playwright-v1 -- test --config=tests/e2e/performance/installedRecovery.config.ts
```

The production selection uses stable `@recovery/` tags on the shared tests.
Keep tags unchanged when editing titles. The [recovery reporter](../tests/e2e/performance/installedRecoveryReporter.ts)
checks each required file and tag, including each interruption destination.
Listing checks membership. Execution also requires one passing result per case.
Keep the reporter enabled when adding other reporters.

A Chromium service worker target can outlive its execution context. For the
first install, read the extension ID from the running worker before checking
that exactly one onboarding page opened automatically. For interrupted writes,
reload the page after stopping the worker, then verify that its old marker is
gone before timing the recovery notice. The recovered draft must retain its
key and export operation, acquire a new lease and avoid a second write.

### Extension fixtures

Use [extensionFixture](../tests/e2e/utils/extensionFixture.ts) for the browser
context and extension page. Development flows use the orchestrator harness.
Installed flows open the extension's Options page. The downloads variants keep
native download preferences and failure traces. [Context startup](../tests/e2e/utils/extensionContext.ts)
removes its private profile even if launch throws, leaving downloads in the test output.
The installed recovery and workload commands require the fixed `build/dist` path.

Import [Options data](../tests/e2e/utils/extensionOptions.ts),
[content runtime helpers](../tests/e2e/utils/contentRuntime.ts) or
[Reader articles](../tests/e2e/utils/readerArticle.ts) directly. Reserve
[video helpers](../tests/e2e/utils/videoListenerScopeHarness.ts) for video-specific operations.

### Visual regression suite

```bash
node scripts/run-browser-test-shards.mjs visual
```

The visual registry is fixed to `chromium-desktop`, `chromium-tablet` and
`chromium-mobile`. A caller cannot select an executable, browser channel,
environment, cwd, output path, shell, TTY or concurrency.

[CI visual projects](../playwright.visual-ci.config.ts) omit YAML on all three
devices and migration smoke on desktop. Those cases run in the dedicated jobs.
The local command above still runs the entire visual collection. Compare the
union of jobs by file, test title and device before changing any selection.
Viewport width alone does not identify the device or its pointer capabilities.

The AI configuration, desktop Vault and onboarding specs launch their own
persistent contexts with explicit viewport changes. They run once on desktop.
Device-driven layout and interaction checks run across the matrix. The desktop
project also compares light and dark control screenshots against the checked-in
[baselines](../tests/visual/__snapshots__/). See the [engineering commands](engineering-entrypoints.md#视觉回归)
for isolated comparisons and reviewed updates. CI rejects focused Playwright
tests. Check the GitHub annotations for failures that passed on retry.

### Local bundled Chromium acceptance

`playwright.bundled-chromium.config.ts` is the local-only acceptance config for
the lock-matched Playwright Chromium cache. The canonical `bundled` coordinator
splits the configured collection into browser E2E and visual files. Both leaves
use the repository-local Playwright CLI with no
system-browser fallback, fixed ports (`43103` / `43104`), one fixed coordinator-built
dist and isolated output/report directories. The coordinator acquires the
existing Playwright build lease, creates that dist from a fresh `build:dev`,
and holds the lease until both leaves finish. The visual leaf depends on the
E2E leaf, so an E2E failure prevents visual admission without leaving a live
Playwright web server or releasing the dist to another lease-aware build.

The extension leaves select Playwright's full bundled Chromium with
`headless: false`, then use Chromium's own `--headless=new` mode. They do not
set a browser channel or executable path and therefore never fall back to a
system browser.

```bash
PLAYWRIGHT_BROWSERS_PATH=/absolute/cache/path \
  node scripts/run-browser-test-shards.mjs bundled
```

The cache must already contain the locked revisions. This route never installs
browsers, does not consume a caller-prebuilt dist, does not accept
caller-selected ports/dist/output paths, and does not replace the existing CI
visual routes. The standard Chromium visual projects also use the lock-matched
bundled browser without a channel override.

## Current focus areas

### Options flows

Representative files:

- `tests/e2e/optionsCrossContextMutation.browser.test.ts`
- `tests/e2e/optionsConnectionRecovery.browser.test.ts`
- `tests/e2e/optionsIncrementalRender.browser.test.ts`
- `tests/e2e/optionsLanguageSwitch.test.ts`
- `tests/e2e/optionsNavigationLazyLoad.test.ts`
- `tests/e2e/yamlOverridesFlow.test.ts`

### Content flows

Representative files:

- `tests/e2e/clipperFlow.test.ts`
- `tests/e2e/readerPanelFlow.test.ts`
- `tests/e2e/videoPanelFlow.test.ts`
- `tests/e2e/supportPromptFlow.test.ts`
- `tests/e2e/content-scripts-repository.test.ts`

### Site-oriented checks

- AI chat extraction flows under `tests/e2e/*AiChatFlow.test.ts`
- `tests/e2e/videoPanelFlow.test.ts`
- `tests/e2e/content-scripts-repository.test.ts`

## Adding a flow test

Follow the [test change rules](./TESTING-RULES.md) for duplicate checks,
fixture reuse, collection and evidence. The [testing strategy](./TESTING-STRATEGY.md)
explains which failures require an installed browser.

Use `tests/unit` for isolated logic, `tests/e2e` for repository wiring or
cross-module interaction, and Playwright when browser rendering or layout is
part of acceptance. Keep each flow narrow and assert stable repository state,
messages, accessible DOM roles/labels or visible status.

Every runnable Vitest file must have exactly one registered shard owner.
For browser additions, verify the actual collection and update explicit
descriptors and their contract tests where needed. Reuse the existing runner.

## Failure behavior

The first shard failure closes admission, concurrently cancels every live
sibling and waits for all child closes and stdout/stderr/FD4/FD5 drains.
Never-started leaves are reported as cancelled. A successful late event cannot
clear the first failure.

CI runs Vitest E2E and browser checks in separate jobs. Identify whether the
failure is in the product, test, environment or evidence before changing code.
Review snapshot and fixture changes against the expected behavior.
