import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildZipFixture } from '../../utils/zipFixtureBuilder';
import {
  type CommandBoundaryProfileId,
  resolveCommandProfile
} from '../../../scripts/config/commandBoundaryProfiles.mjs';
import { runBoundedCommand, startBoundedCommand } from '../../../scripts/utils/boundedCommand.mjs';
import {
  canonicalArtifactJson,
  createFirefoxReleaseArtifactManifest,
  verifyFirefoxReleaseArtifactManifest
} from '../../../scripts/utils/firefoxReleaseArtifactManifest.mjs';
import {
  FIREFOX_AMO_API_BASE_URL,
  FIREFOX_SUBMISSION_LIMITS,
  submitVerifiedFirefoxXpi
} from '../../../scripts/utils/firefoxExactXpiSubmit.mjs';
import {
  STANDALONE_SYNTHETIC_CONFIG,
  validateReleasePublicBuildConfig
} from '../../../scripts/utils/releasePublicBuildConfig.mjs';
import {
  type RequestValue,
  canonicalJsonBytes,
  cleanEnvironment,
  temporaryRoot,
  sha256,
  installAttemptConfigs,
  spawnAfter
} from './commandBoundaryFixtures';
import { releaseAttemptFixture } from './commandAttemptFixtures';

type FirefoxMutation = 'upload' | 'version-submit' | 'source-patch';
const UUID_FAILURE_MODES: ('mismatch' | 'malformed' | 'timeout' | 'pre-publication')[] = [
  'mismatch',
  'malformed',
  'timeout',
  'pre-publication'
];
const UUID_OPTIONAL_EVIDENCE: ('absent' | 'present')[] = ['absent', 'present'];
const FIREFOX_CHANNELS: ('listed' | 'unlisted')[] = ['listed', 'unlisted'];
const UUID_RACES: ('appearance' | 'disappearance' | 'replacement' | 'byte-drift')[] = [
  'appearance',
  'disappearance',
  'replacement',
  'byte-drift'
];

function rewriteCanonicalOwnedJson(
  path: string,
  mutate: (value: Record<string, RequestValue>) => void
) {
  const value: Record<string, RequestValue> = JSON.parse(readFileSync(path, 'utf8'));
  mutate(value);
  const sorted = Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, value[key]])
  );
  writeFileSync(path, `${JSON.stringify(sorted)}\n`);
  chmodSync(path, 0o600);
}

function bindingAuthorityFields(path: string): string {
  return readFileSync(path, 'utf8').replace(
    /"state(?:Device|Inode|Mode|Size|Sha256)":"[^"]*",?/gu,
    ''
  );
}

function publishFirefoxUuidEvidence(
  statePath: string,
  channel: 'listed' | 'unlisted' = 'listed',
  uploadUuid = 'upload-uuid'
): { path: string; sha256: string } {
  const path = join(dirname(statePath), 'web-ext-upload/upload-uuid.json');
  const bytes = canonicalJsonBytes({ channel, uploadUuid, xpiCrcHash: 'e'.repeat(64) });
  writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
  chmodSync(path, 0o600);
  return { path, sha256: createHash('sha256').update(bytes).digest('hex') };
}

function writeStoreTerminalState(
  statePath: string,
  terminal: {
    outcome: 'pre-mutation-failure' | 'unknown-submission-state' | 'success';
    started?: 'upload' | 'publish' | 'version-submit' | 'source-patch';
    completed?: 'upload' | 'publish' | 'version-submit' | 'source-patch';
    uuidEvidence?: 'present' | 'absent';
    channel?: 'listed' | 'unlisted';
    signedXpiSha256?: string | null;
  }
) {
  let uploadUuidSha256: string | null = null;
  if (statePath.endsWith('/submission-state.json')) {
    const channel = terminal.channel ?? 'listed';
    const laterPrefix = ['version-submit', 'source-patch'].includes(terminal.started ?? '');
    const defaultPresent =
      laterPrefix || terminal.outcome === 'success' || terminal.completed !== undefined;
    if ((terminal.uuidEvidence ?? (defaultPresent ? 'present' : 'absent')) === 'present') {
      uploadUuidSha256 = publishFirefoxUuidEvidence(statePath, channel).sha256;
    }
  }
  rewriteCanonicalOwnedJson(statePath, (value) => {
    value.outcome = terminal.outcome;
    value.mutationInvoked = terminal.outcome !== 'pre-mutation-failure';
    value.retrySafe = terminal.outcome === 'pre-mutation-failure';
    value.errorCode =
      terminal.outcome === 'pre-mutation-failure'
        ? 'PRE_MUTATION_FAILURE'
        : terminal.outcome === 'success'
          ? null
          : 'UNKNOWN_SUBMISSION_STATE';
    value.recovery =
      terminal.outcome === 'pre-mutation-failure'
        ? 'retry'
        : terminal.outcome === 'success'
          ? 'none'
          : 'reconcile';
    if (value.browser === 'firefox') value.channel = terminal.channel ?? 'listed';
    if (terminal.outcome !== 'pre-mutation-failure') {
      if (value.browser !== 'firefox') {
        value.itemId = 'fixture-item';
        value.publisherIdFingerprint = 'a'.repeat(64);
        value.packageVersion = '1.0.0';
        value.archiveSha256 = 'b'.repeat(64);
        value.terminalResult = terminal.outcome === 'success' ? 'PENDING_REVIEW' : null;
        if (value.browser === 'edge') {
          value.uploadOperationId = '11111111-1111-1111-1111-111111111111';
          value.publishOperationId =
            terminal.started === 'publish' ? '22222222-2222-2222-2222-222222222222' : null;
        }
      } else {
        value.geckoId = 'fixture@example.test';
        value.xpiSha256 = 'c'.repeat(64);
        value.sourceArchiveSha256 = 'd'.repeat(64);
        value.uploadUuidSha256 = uploadUuidSha256;
        value.signedXpiSha256 = terminal.signedXpiSha256 ?? null;
        value.terminalResult = terminal.outcome === 'success' ? value.channel : null;
      }
    }
    delete value.lastStartedOperation;
    delete value.lastCompletedOperation;
    if (terminal.started) value.lastStartedOperation = terminal.started;
    if (terminal.completed) value.lastCompletedOperation = terminal.completed;
    value.stage = terminal.started
      ? terminal.started === terminal.completed
        ? `${terminal.started}-completed`
        : `${terminal.started}-started`
      : 'preflight';
  });
}

async function initializedStoreFixture(browser: 'chrome' | 'edge' | 'firefox') {
  const fixture = releaseAttemptFixture(browser, browser !== 'firefox' ? 'publish' : 'submit');
  installAttemptConfigs(fixture.attemptRoot);
  const manifest = join(fixture.attemptRoot, 'manifest.json');
  writeFileSync(manifest, `${browser}-bound-manifest`, { mode: 0o600 });
  const expectedManifestSha256 = sha256(manifest);
  const leaf = resolveCommandProfile('fixture-v1', ['success'], {
    environment: cleanEnvironment()
  });
  const verification = await runBoundedCommand(
    { profileId: `${browser}-verify-v1`, arguments: [] },
    {
      environment: fixture.environment,
      resolveProfile: () => ({
        ...leaf,
        profileId: `${browser}-verify-v1`,
        env: fixture.environment,
        commandContext: {
          attemptRoot: fixture.attemptRoot,
          browser,
          transport: 'github-artifact-v1',
          manifestPath: manifest,
          expectedManifestSha256
        }
      })
    }
  );
  if (!verification.ok) throw new Error('TEST_VERIFICATION_FAILED');
  const initialized = await runBoundedCommand(
    { profileId: 'release-state-init-v1', arguments: ['--browser', browser] },
    { environment: fixture.environment }
  );
  if (!initialized.ok) throw new Error('TEST_STATE_INIT_FAILED');
  const stateRoot = join(fixture.attemptRoot, 'store-state', browser);
  return {
    browser,
    fixture,
    manifest,
    expectedManifestSha256,
    statePath: join(
      stateRoot,
      browser !== 'firefox' ? 'publish-state.json' : 'submission-state.json'
    ),
    bindingPath: join(fixture.attemptRoot, 'receipts', `${browser}-state-binding.json`),
    uuidPath: join(stateRoot, 'web-ext-upload/upload-uuid.json')
  };
}

async function createFirefoxSubmissionBinding(attemptRoot: string) {
  const releaseDir = join(attemptRoot, 'adapter-release');
  const distDir = join(attemptRoot, 'adapter-dist');
  const sourceDir = join(attemptRoot, 'adapter-source');
  for (const path of [releaseDir, distDir, sourceDir]) mkdirSync(path, { mode: 0o700 });
  const publicConfig = validateReleasePublicBuildConfig({
    configMode: 'standalone-synthetic',
    environment: {
      ZENDIO_GA_MEASUREMENT_ID: STANDALONE_SYNTHETIC_CONFIG.measurementId,
      ZENDIO_GA_TRANSPORT_MODE: STANDALONE_SYNTHETIC_CONFIG.transportMode,
      ZENDIO_GA_PROXY_ENDPOINT: STANDALONE_SYNTHETIC_CONFIG.proxyEndpoint
    }
  });
  const version = publicConfig.policy.sentry.release;
  const extensionManifest = `${JSON.stringify({
    name: 'fixture',
    version,
    browser_specific_settings: { gecko: { id: 'fixture@example.test' } }
  })}\n`;
  writeFileSync(join(distDir, 'manifest.json'), extensionManifest);
  writeFileSync(join(sourceDir, 'README.md'), '# source\n');
  const xpiPath = join(releaseDir, 'fixture.xpi');
  const sourceArchivePath = join(releaseDir, 'fixture-source.zip');
  writeFileSync(xpiPath, buildZipFixture([{ path: 'manifest.json', content: extensionManifest }]));
  writeFileSync(sourceArchivePath, buildZipFixture([{ path: 'README.md', content: '# source\n' }]));
  chmodSync(xpiPath, 0o600);
  chmodSync(sourceArchivePath, 0o600);
  const manifest = await createFirefoxReleaseArtifactManifest({
    releaseDir,
    distDir,
    xpiPath,
    sourceArchivePath,
    git: { head: 'a'.repeat(40), tree: 'b'.repeat(40) },
    packageMetadata: { version, manifestVersion: version, geckoId: 'fixture@example.test' },
    toolchain: {
      node: 'v24.21.0',
      npm: '11.19.0',
      amoClient: 'direct-v5',
      bidiAdapter: 'webdriver-bidi-v1',
      geckodriver: '0.37.1',
      ws: '8.21.0',
      lockSha256: publicConfig.esbuild.lockSha256,
      esbuild: publicConfig.esbuild
    },
    gaConfig: {
      raw: publicConfig.rawValues,
      fingerprints: publicConfig.rawFingerprints,
      aggregateSha256: publicConfig.fingerprint
    },
    buildEnvironment: {
      policy: publicConfig.policy.id,
      policyDigest: publicConfig.policyDigest,
      defaults: publicConfig.policy,
      configMode: 'standalone-synthetic'
    }
  });
  const manifestPath = join(releaseDir, 'manifest.json');
  writeFileSync(manifestPath, canonicalArtifactJson(manifest), { mode: 0o600 });
  chmodSync(manifestPath, 0o600);
  return {
    binding: await verifyFirefoxReleaseArtifactManifest({
      manifestPath,
      transportMode: 'local-private-v1',
      expectedAttemptRoot: attemptRoot
    }),
    sourceArchivePath,
    xpiPath
  };
}

function storeLeafSpec(
  initialized: Awaited<ReturnType<typeof initializedStoreFixture>>,
  childSuccess: boolean
) {
  const leaf = resolveCommandProfile('fixture-v1', childSuccess ? ['success'] : ['exit', '7'], {
    environment: cleanEnvironment()
  });
  return {
    ...leaf,
    profileId:
      initialized.browser === 'firefox' ? 'firefox-submit-v1' : `${initialized.browser}-publish-v1`,
    env: initialized.fixture.environment,
    argv:
      initialized.browser === 'firefox'
        ? [...leaf.argv, '--saved-upload-uuid-path', initialized.uuidPath]
        : leaf.argv,
    commandContext: {
      attemptRoot: initialized.fixture.attemptRoot,
      browser: initialized.browser,
      statePath: initialized.statePath,
      manifestPath: initialized.manifest,
      expectedManifestSha256: initialized.expectedManifestSha256
    }
  };
}

function pendingFirefoxStoreLeafSpec(
  initialized: Awaited<ReturnType<typeof initializedStoreFixture>>,
  delayMs = '700'
) {
  const leaf = resolveCommandProfile('fixture-v1', ['delay', delayMs], {
    environment: cleanEnvironment()
  });
  return {
    ...leaf,
    profileId: 'firefox-submit-v1',
    env: initialized.fixture.environment,
    argv: [...leaf.argv, '--saved-upload-uuid-path', initialized.uuidPath],
    commandContext: {
      attemptRoot: initialized.fixture.attemptRoot,
      browser: 'firefox',
      statePath: initialized.statePath,
      manifestPath: initialized.manifest,
      expectedManifestSha256: initialized.expectedManifestSha256
    }
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Edge release command boundary', () => {
  it('confines credentials to Edge mutation and rejects reruns, local invocation and bare routes', () => {
    const fixture = releaseAttemptFixture('edge', 'publish');
    const manifest = join(fixture.attemptRoot, 'manifest.json');
    const args = [
      '--publish',
      '--artifact-manifest',
      manifest,
      '--state-file',
      join(fixture.attemptRoot, 'store-state/edge/publish-state.json'),
      '--transport-mode',
      'github-artifact-v1'
    ];
    const environment = {
      ...fixture.environment,
      ZENDIO_EXPECTED_RELEASE_MANIFEST_SHA256: 'a'.repeat(64),
      EDGE_CLIENT_ID: 'client',
      EDGE_API_KEY: 'key',
      EDGE_PRODUCT_ID: 'product'
    };
    const spec = resolveCommandProfile('edge-publish-v1', args, { environment });
    expect(spec.commandContext).toMatchObject({
      browser: 'edge',
      attemptRoot: fixture.attemptRoot
    });
    expect(spec.env.EDGE_API_KEY).toBe('key');
    expect(() =>
      resolveCommandProfile('edge-publish-v1', args, {
        environment: { ...environment, GITHUB_RUN_ATTEMPT: '2' }
      })
    ).toThrow();
    expect(() =>
      resolveCommandProfile('edge-publish-v1', args, { environment: cleanEnvironment() })
    ).toThrow();
    expect(() =>
      resolveCommandProfile(
        'edge-verify-v1',
        ['--manifest', manifest, '--transport-mode', 'github-artifact-v1'],
        { environment }
      )
    ).toThrow('STORE_CREDENTIAL_FORBIDDEN');
    expect(() =>
      resolveCommandProfile('edge-publish-v1', args, {
        environment: { ...environment, CWS_CLIENT_ID: 'unrelated-secret' }
      })
    ).toThrow('STORE_CREDENTIAL_FORBIDDEN');
    expect(() =>
      resolveCommandProfile('node-script-standard-v1', ['scripts/publish-edge-addons.mjs'], {
        environment: cleanEnvironment()
      })
    ).toThrow('NODE_SCRIPT_FIXED_OWNER_REQUIRED');
  });

  it.each([true, false])('validates terminal Edge operation evidence (valid=%s)', async (valid) => {
    const value = await initializedStoreFixture('edge');
    const spec = storeLeafSpec(value, true);
    const result = await runBoundedCommand(
      { profileId: 'edge-publish-v1', arguments: [] },
      {
        resolveProfile: () => spec,
        spawnOperation: spawnAfter(() => {
          writeStoreTerminalState(value.statePath, {
            outcome: 'success',
            started: 'publish',
            completed: 'publish'
          });
          if (!valid)
            rewriteCanonicalOwnedJson(value.statePath, (state) => {
              state.publishOperationId = null;
            });
        })
      }
    );
    expect(result.ok).toBe(valid);
    if (!valid) expect(result.terminalReason).toBe('EDGE_STATE_OPERATION_INVALID');
    if (valid)
      await expect(
        runBoundedCommand(
          { profileId: 'release-state-check-v1', arguments: ['--browser', 'edge'] },
          { environment: value.fixture.environment }
        )
      ).resolves.toMatchObject({ ok: true });
  });

  it('requires a bound Edge verification receipt before initializing submission state', async () => {
    const value = await initializedStoreFixture('edge');
    expect(JSON.parse(readFileSync(value.statePath, 'utf8'))).toMatchObject({
      browser: 'edge',
      store: 'edge-addons-v1',
      artifactRole: 'extension-zip',
      uploadOperationId: null,
      publishOperationId: null
    });
    expect(value.statePath).toContain('/store-state/edge/publish-state.json');
    await expect(
      runBoundedCommand(
        { profileId: 'release-state-check-v1', arguments: ['--browser', 'edge'] },
        { environment: value.fixture.environment }
      )
    ).resolves.toMatchObject({ ok: true });
    rewriteCanonicalOwnedJson(value.statePath, (state) => {
      state.uploadOperationId = 'unexpected';
    });
    await expect(
      runBoundedCommand(
        { profileId: 'release-state-check-v1', arguments: ['--browser', 'edge'] },
        { environment: value.fixture.environment }
      )
    ).resolves.toMatchObject({ ok: false });
  });
});

describe('bounded command ownership', () => {
  it('preserves only current public GA config for the four release build profiles', () => {
    const root = realpathSync(temporaryRoot());
    installAttemptConfigs(root);
    const browsersPath = join(root, 'playwright-browsers');
    mkdirSync(browsersPath, { mode: 0o700 });
    chmodSync(browsersPath, 0o700);
    const gaEnvironment = {
      ZENDIO_GA_MEASUREMENT_ID: 'G-BOUNDARY-UNIT-TEST',
      ZENDIO_GA_TRANSPORT_MODE: 'proxy',
      ZENDIO_GA_PROXY_ENDPOINT: 'https://ga-proxy.unit.test/collect'
    };
    const environment = cleanEnvironment({
      ZENDIO_LOCAL_ATTEMPT_ROOT: root,
      NPM_CONFIG_USERCONFIG: join(root, 'install/npm-userconfig'),
      NPM_CONFIG_GLOBALCONFIG: join(root, 'install/npm-globalconfig'),
      ZENDIO_PLAYWRIGHT_ATTEMPT_ROOT: root,
      PLAYWRIGHT_BROWSERS_PATH: browsersPath,
      ...gaEnvironment
    });
    const originalEnvironment = { ...environment };
    const cases: Array<[CommandBoundaryProfileId, string[]]> = [
      ['release-runtime-check-v1', ['--check', '--config-mode', 'standalone-synthetic']],
      [
        'isolated-build-v1',
        [
          '--run-isolated-build',
          '--config-mode',
          'standalone-synthetic',
          '--browser',
          'chrome',
          '--dist-dir',
          join(root, 'isolated-dist'),
          '--temp-dir',
          join(root, 'isolated-temp')
        ]
      ],
      [
        'chrome-prepare-v1',
        [
          '--config-mode',
          'standalone-synthetic',
          '--attempt-root',
          root,
          '--dist-dir',
          join(root, 'chrome-dist'),
          '--release-dir',
          join(root, 'chrome-release'),
          '--result-json',
          join(root, 'chrome-result.json')
        ]
      ],
      [
        'firefox-prepare-v1',
        [
          '--config-mode',
          'standalone-synthetic',
          '--transport-mode',
          'local-private-v1',
          '--attempt-root',
          root,
          '--dist-dir',
          join(root, 'firefox-dist'),
          '--release-dir',
          join(root, 'firefox-release'),
          '--result-json',
          join(root, 'firefox-result.json')
        ]
      ]
    ];

    for (const [profileId, args] of cases) {
      const profile = resolveCommandProfile(profileId, args, { environment });
      expect(profile.env).toMatchObject(gaEnvironment);
      expect(
        Object.keys(profile.env)
          .filter((key) => key.includes('_GA_'))
          .sort()
      ).toEqual(Object.keys(gaEnvironment).sort());
      expect(environment).toEqual(originalEnvironment);
      expect(() =>
        resolveCommandProfile(profileId, args, {
          environment: { ...environment, HTTPS_PROXY: 'https://unrelated-proxy.unit.test' }
        })
      ).toThrow('ENVIRONMENT_FORBIDDEN');
      expect(() =>
        resolveCommandProfile(profileId, args, {
          environment: {
            ...environment,
            AIIINOB_GA_PROXY_ENDPOINT: 'https://legacy-proxy.unit.test/collect'
          }
        })
      ).toThrow('ENVIRONMENT_FORBIDDEN');
    }
  });

  it('keeps the actions token and Chrome/Firefox credentials exclusive to their fixed profiles', () => {
    const fixedFileOperation = () => resolve('tests/fixtures/bounded-command/child.mjs');
    const chrome = releaseAttemptFixture('chrome', 'publish');
    const chromeManifest = join(chrome.attemptRoot, 'manifest.json');
    const chromeState = join(chrome.attemptRoot, 'store-state/chrome/publish-state.json');
    const chromeEnvironment = {
      ...chrome.environment,
      CWS_CLIENT_ID: 'client',
      CWS_CLIENT_SECRET: 'secret',
      CWS_EXTENSION_ID: 'extension',
      CWS_PUBLISHER_ID: 'publisher',
      CWS_REFRESH_TOKEN: 'refresh',
      ZENDIO_EXPECTED_RELEASE_MANIFEST_SHA256: 'a'.repeat(64)
    };
    const chromeProfile = resolveCommandProfile(
      'chrome-publish-v1',
      [
        '--publish',
        '--artifact-manifest',
        chromeManifest,
        '--state-file',
        chromeState,
        '--transport-mode',
        'github-artifact-v1'
      ],
      {
        environment: chromeEnvironment,
        operations: { fixedTrackedFileOperation: fixedFileOperation }
      }
    );
    expect(
      Object.keys(chromeProfile.env)
        .filter((key) => key.startsWith('CWS_'))
        .sort()
    ).toEqual([
      'CWS_CLIENT_ID',
      'CWS_CLIENT_SECRET',
      'CWS_EXTENSION_ID',
      'CWS_PUBLISHER_ID',
      'CWS_REFRESH_TOKEN'
    ]);
    expect(chromeProfile.env).not.toHaveProperty('ZENDIO_EXPECTED_RELEASE_MANIFEST_SHA256');
    expect(chromeProfile.env).not.toHaveProperty('WEB_EXT_API_KEY');
    expect(() =>
      resolveCommandProfile(
        'chrome-publish-v1',
        [
          '--publish',
          '--artifact-manifest',
          chromeManifest,
          '--state-file',
          chromeState,
          '--transport-mode',
          'github-artifact-v1'
        ],
        {
          environment: {
            ...chromeEnvironment,
            ZENDIO_GA_PROXY_ENDPOINT: 'https://ga-proxy.unit.test/collect'
          },
          operations: { fixedTrackedFileOperation: fixedFileOperation }
        }
      )
    ).toThrow('ENVIRONMENT_FORBIDDEN');

    expect(() =>
      resolveCommandProfile(
        'chrome-verify-v1',
        ['--manifest', chromeManifest, '--transport-mode', 'github-artifact-v1'],
        {
          environment: chromeEnvironment,
          operations: { fixedTrackedFileOperation: fixedFileOperation }
        }
      )
    ).toThrow('STORE_CREDENTIAL_FORBIDDEN');

    const firefox = releaseAttemptFixture('firefox', 'submit');
    const firefoxProfile = resolveCommandProfile(
      'firefox-submit-v1',
      [
        '--artifact-manifest',
        join(firefox.attemptRoot, 'manifest.json'),
        '--transport-mode',
        'github-artifact-v1',
        '--submission-state-file',
        join(firefox.attemptRoot, 'store-state/firefox/submission-state.json'),
        '--saved-upload-uuid-path',
        join(firefox.attemptRoot, 'store-state/firefox/web-ext-upload/upload-uuid.json'),
        '--channel',
        'listed'
      ],
      {
        environment: {
          ...firefox.environment,
          WEB_EXT_API_KEY: 'key',
          WEB_EXT_API_SECRET: 'secret',
          ZENDIO_EXPECTED_RELEASE_MANIFEST_SHA256: 'b'.repeat(64)
        },
        operations: { fixedTrackedFileOperation: fixedFileOperation }
      }
    );
    expect(firefoxProfile.env).toMatchObject({
      WEB_EXT_API_KEY: 'key',
      WEB_EXT_API_SECRET: 'secret'
    });
    expect(firefoxProfile.env).not.toHaveProperty('CWS_CLIENT_ID');

    const prepare = releaseAttemptFixture('chrome', 'prepare');
    const provenance = resolveCommandProfile(
      'release-provenance-v1',
      [
        'scripts/utils/releaseCiProvenance.mjs',
        '--prepare-authorization',
        '--expected-sha',
        'c'.repeat(40),
        '--required-jobs-source',
        'scripts/config/releaseRequiredCiJobs.mjs',
        '--authorization-record',
        join(prepare.attemptRoot, 'authorization.json')
      ],
      {
        environment: { ...prepare.environment, GITHUB_TOKEN: 'actions-token' },
        operations: { fixedTrackedFileOperation: fixedFileOperation }
      }
    );
    expect(provenance.env).toMatchObject({ GITHUB_TOKEN: 'actions-token' });
    expect(provenance.env).not.toHaveProperty('CWS_CLIENT_SECRET');
    expect(() =>
      resolveCommandProfile(
        'release-provenance-v1',
        ['scripts/utils/releaseArtifactManifest.mjs', '--validate-upload-artifact-id', '1'],
        {
          environment: { ...prepare.environment, GITHUB_TOKEN: 'actions-token' },
          operations: { fixedTrackedFileOperation: fixedFileOperation }
        }
      )
    ).toThrow('RELEASE_TOKEN_FORBIDDEN');
  });

  it('owns the seven release action-output keys without caller-selected output names', async () => {
    const fixture = releaseAttemptFixture('chrome', 'prepare');
    const manifest = join(fixture.attemptRoot, 'manifest.json');
    const zip = join(fixture.attemptRoot, 'release.zip');
    const resultPath = join(fixture.attemptRoot, 'result.json');
    writeFileSync(manifest, 'manifest-bytes', { mode: 0o600 });
    writeFileSync(zip, 'zip-bytes', { mode: 0o600 });
    writeFileSync(resultPath, canonicalJsonBytes({ manifestPath: manifest, zipPath: zip }), {
      mode: 0o600
    });

    const metadata = await runBoundedCommand(
      {
        profileId: 'release-job-outputs-v1',
        arguments: ['--browser', 'chrome', '--result-json', resultPath]
      },
      { environment: fixture.environment }
    );
    expect(metadata.ok).toBe(true);
    expect(
      readFileSync(fixture.output, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => line.split('=')[0])
    ).toEqual([
      'release_sha',
      'release_tree',
      'package_sha256',
      'lock_sha256',
      'release_manifest_sha256'
    ]);
    const selected = await runBoundedCommand(
      {
        profileId: 'release-result-field-v1',
        arguments: ['--browser', 'chrome', '--result-json', resultPath, '--field', 'zipPath']
      },
      { environment: fixture.environment }
    );
    expect(selected).toMatchObject({ ok: true, terminalReason: 'success' });
    expect(selected.output.stdout.text).toBe(zip);

    const actionCases: [string, string, string][] = [
      ['--validate-upload-artifact-id', '123', 'artifact_id=123\n'],
      [
        '--normalize-upload-artifact-digest',
        'a'.repeat(64),
        `artifact_digest=sha256:${'a'.repeat(64)}\n`
      ]
    ];
    for (const [mode, raw, expected] of actionCases) {
      const actionFixture = releaseAttemptFixture('chrome', 'prepare');
      const args = ['scripts/utils/releaseArtifactManifest.mjs', mode, raw];
      writeFileSync(actionFixture.output, expected, { flag: 'a' });
      const result = await runBoundedCommand(
        { profileId: 'release-provenance-v1', arguments: args },
        {
          environment: actionFixture.environment,
          resolveProfile(profileId, profileArgs) {
            const resolved = resolveCommandProfile('release-provenance-v1', profileArgs, {
              environment: actionFixture.environment,
              operations: {
                fixedTrackedFileOperation: () => resolve('tests/fixtures/bounded-command/child.mjs')
              }
            });
            return {
              ...resolved,
              argv: [resolve('tests/fixtures/bounded-command/child.mjs'), 'success']
            };
          }
        }
      );
      expect(result.ok).toBe(true);
      expect(readFileSync(actionFixture.output, 'utf8')).toBe(expected);
    }
  });

  it('publishes verification receipts, initializes isolated store state, and blocks cross-store use', async () => {
    const fixture = releaseAttemptFixture('chrome', 'publish');
    const manifest = join(fixture.attemptRoot, 'download/manifest.json');
    mkdirSync(join(fixture.attemptRoot, 'download'), { mode: 0o700 });
    writeFileSync(manifest, 'verified-manifest', { mode: 0o600 });
    const expectedManifestSha256 = sha256(manifest);
    const verifyEnvironment = {
      ...fixture.environment,
      ZENDIO_EXPECTED_RELEASE_MANIFEST_SHA256: expectedManifestSha256
    };
    const leaf = resolveCommandProfile('fixture-v1', ['success'], {
      environment: cleanEnvironment()
    });
    const verification = await runBoundedCommand(
      {
        profileId: 'chrome-verify-v1',
        arguments: ['--manifest', manifest, '--transport-mode', 'github-artifact-v1']
      },
      {
        environment: verifyEnvironment,
        resolveProfile: () => ({
          ...leaf,
          profileId: 'chrome-verify-v1',
          env: verifyEnvironment,
          commandContext: {
            attemptRoot: fixture.attemptRoot,
            browser: 'chrome',
            transport: 'github-artifact-v1',
            manifestPath: manifest,
            expectedManifestSha256
          }
        })
      }
    );
    expect(verification.ok).toBe(true);

    const initialized = await runBoundedCommand(
      { profileId: 'release-state-init-v1', arguments: ['--browser', 'chrome'] },
      { environment: fixture.environment }
    );
    const statePath = join(fixture.attemptRoot, 'store-state/chrome/publish-state.json');
    expect(initialized.ok).toBe(true);
    expect(existsSync(statePath)).toBe(true);

    const checked = await runBoundedCommand(
      { profileId: 'release-state-check-v1', arguments: ['--browser', 'chrome'] },
      { environment: fixture.environment }
    );
    expect(checked).toMatchObject({ ok: true, terminalReason: 'success' });
    expect(checked.output.stdout.text).toContain('"browser":"chrome"');

    const storeLeaf = {
      ...leaf,
      profileId: 'chrome-publish-v1',
      env: fixture.environment,
      commandContext: {
        attemptRoot: fixture.attemptRoot,
        browser: 'chrome',
        statePath,
        manifestPath: manifest,
        expectedManifestSha256
      }
    };
    await expect(
      startBoundedCommand(
        { profileId: 'chrome-publish-v1', arguments: [] },
        {
          resolveProfile: () => storeLeaf,
          spawnOperation: spawnAfter(() => {
            writeStoreTerminalState(statePath, {
              outcome: 'success',
              started: 'publish',
              completed: 'publish'
            });
          })
        }
      ).completion
    ).resolves.toMatchObject({ ok: true });
    await expect(
      runBoundedCommand(
        { profileId: 'release-state-check-v1', arguments: ['--browser', 'chrome'] },
        { environment: fixture.environment }
      )
    ).resolves.toMatchObject({ ok: true });
    for (const commandContext of [
      { ...storeLeaf.commandContext, manifestPath: join(fixture.attemptRoot, 'other.json') },
      { ...storeLeaf.commandContext, expectedManifestSha256: '0'.repeat(64) }
    ]) {
      expect(() =>
        startBoundedCommand(
          { profileId: 'chrome-publish-v1', arguments: [] },
          { resolveProfile: () => ({ ...storeLeaf, commandContext }) }
        )
      ).toThrow();
    }
    writeFileSync(manifest, 'tampered-after-state-init');
    expect(() =>
      startBoundedCommand(
        { profileId: 'chrome-publish-v1', arguments: [] },
        { resolveProfile: () => storeLeaf }
      )
    ).toThrow('ARTIFACT_RECEIPT_MANIFEST_INVALID');

    expect(() =>
      startBoundedCommand(
        { profileId: 'firefox-submit-v1', arguments: [] },
        {
          resolveProfile: () => ({
            ...leaf,
            profileId: 'firefox-submit-v1',
            commandContext: {
              attemptRoot: fixture.attemptRoot,
              browser: 'firefox',
              statePath: join(fixture.attemptRoot, 'store-state/firefox/submission-state.json')
            }
          })
        }
      )
    ).toThrow();

    const failedFixture = releaseAttemptFixture('chrome', 'publish');
    const failedManifest = join(failedFixture.attemptRoot, 'manifest.json');
    writeFileSync(failedManifest, 'failed-manifest', { mode: 0o600 });
    const failedLeaf = resolveCommandProfile('fixture-v1', ['exit', '7'], {
      environment: cleanEnvironment()
    });
    const failed = await runBoundedCommand(
      { profileId: 'chrome-verify-v1', arguments: [] },
      {
        environment: failedFixture.environment,
        resolveProfile: () => ({
          ...failedLeaf,
          profileId: 'chrome-verify-v1',
          commandContext: {
            attemptRoot: failedFixture.attemptRoot,
            browser: 'chrome',
            transport: 'github-artifact-v1',
            manifestPath: failedManifest,
            expectedManifestSha256: sha256(failedManifest)
          }
        })
      }
    );
    expect(failed.ok).toBe(false);
    expect(
      existsSync(join(failedFixture.attemptRoot, 'receipts/chrome-artifact-verification.json'))
    ).toBe(false);

    const racedFixture = releaseAttemptFixture('chrome', 'publish');
    const racedManifest = join(racedFixture.attemptRoot, 'manifest.json');
    writeFileSync(racedManifest, 'raced-manifest', { mode: 0o600 });
    const racedDigest = sha256(racedManifest);
    const racedVerification = await runBoundedCommand(
      { profileId: 'chrome-verify-v1', arguments: [] },
      {
        environment: racedFixture.environment,
        resolveProfile: () => ({
          ...leaf,
          profileId: 'chrome-verify-v1',
          env: racedFixture.environment,
          commandContext: {
            attemptRoot: racedFixture.attemptRoot,
            browser: 'chrome',
            transport: 'github-artifact-v1',
            manifestPath: racedManifest,
            expectedManifestSha256: racedDigest
          }
        })
      }
    );
    expect(racedVerification.ok).toBe(true);
    const foreign = realpathSync(temporaryRoot());
    symlinkSync(foreign, join(racedFixture.attemptRoot, 'store-state'));
    const raced = await runBoundedCommand(
      { profileId: 'release-state-init-v1', arguments: ['--browser', 'chrome'] },
      { environment: racedFixture.environment }
    );
    expect(raced).toMatchObject({ ok: false, terminalReason: 'RELEASE_STATE_ROOT_PREEXISTS' });
  });

  it('rejects verifier swap/restore, parent symlinks, stale identity, and rebound state tampering', async () => {
    const leaf = resolveCommandProfile('fixture-v1', ['delay', '80'], {
      environment: cleanEnvironment()
    });
    const swapped = releaseAttemptFixture('chrome', 'publish');
    const swappedParent = join(swapped.attemptRoot, 'download');
    mkdirSync(swappedParent, { mode: 0o700 });
    const swappedManifest = join(swappedParent, 'manifest.json');
    const replacement = join(swappedParent, 'replacement.json');
    const held = join(swappedParent, 'held.json');
    writeFileSync(swappedManifest, 'stable-manifest', { mode: 0o600 });
    writeFileSync(replacement, 'stable-manifest', { mode: 0o600 });
    const swappedDigest = sha256(swappedManifest);
    const pending = runBoundedCommand(
      { profileId: 'chrome-verify-v1', arguments: [] },
      {
        environment: swapped.environment,
        resolveProfile: () => ({
          ...leaf,
          profileId: 'chrome-verify-v1',
          env: swapped.environment,
          commandContext: {
            attemptRoot: swapped.attemptRoot,
            browser: 'chrome',
            transport: 'github-artifact-v1',
            manifestPath: swappedManifest,
            expectedManifestSha256: swappedDigest
          }
        })
      }
    );
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
    renameSync(swappedManifest, held);
    renameSync(replacement, swappedManifest);
    renameSync(swappedManifest, replacement);
    renameSync(held, swappedManifest);
    await expect(pending).resolves.toMatchObject({
      ok: false,
      terminalReason: 'RELEASE_MANIFEST_CHANGED'
    });

    const linked = releaseAttemptFixture('chrome', 'publish');
    const foreign = realpathSync(temporaryRoot());
    const foreignManifest = join(foreign, 'manifest.json');
    writeFileSync(foreignManifest, 'linked-manifest', { mode: 0o600 });
    symlinkSync(foreign, join(linked.attemptRoot, 'download'));
    await expect(
      runBoundedCommand(
        { profileId: 'chrome-verify-v1', arguments: [] },
        {
          environment: linked.environment,
          resolveProfile: () => ({
            ...leaf,
            profileId: 'chrome-verify-v1',
            env: linked.environment,
            commandContext: {
              attemptRoot: linked.attemptRoot,
              browser: 'chrome',
              transport: 'github-artifact-v1',
              manifestPath: join(linked.attemptRoot, 'download/manifest.json'),
              expectedManifestSha256: sha256(foreignManifest)
            }
          })
        }
      )
    ).rejects.toThrow('RELEASE_PATH_PARENT_INVALID');

    async function initializedFixture() {
      const fixture = releaseAttemptFixture('chrome', 'publish');
      const manifest = join(fixture.attemptRoot, 'manifest.json');
      writeFileSync(manifest, 'bound-manifest', { mode: 0o600 });
      const expectedManifestSha256 = sha256(manifest);
      const verification = await runBoundedCommand(
        { profileId: 'chrome-verify-v1', arguments: [] },
        {
          environment: fixture.environment,
          resolveProfile: () => ({
            ...resolveCommandProfile('fixture-v1', ['success'], {
              environment: cleanEnvironment()
            }),
            profileId: 'chrome-verify-v1',
            env: fixture.environment,
            commandContext: {
              attemptRoot: fixture.attemptRoot,
              browser: 'chrome',
              transport: 'github-artifact-v1',
              manifestPath: manifest,
              expectedManifestSha256
            }
          })
        }
      );
      if (!verification.ok) throw new Error('TEST_VERIFICATION_FAILED');
      const initialized = await runBoundedCommand(
        { profileId: 'release-state-init-v1', arguments: ['--browser', 'chrome'] },
        { environment: fixture.environment }
      );
      if (!initialized.ok) throw new Error('TEST_STATE_INIT_FAILED');
      return { fixture, manifest };
    }

    const stale = await initializedFixture();
    rewriteCanonicalOwnedJson(
      join(stale.fixture.attemptRoot, 'receipts/chrome-artifact-verification.json'),
      (value) => {
        value.releaseSha = '0'.repeat(40);
      }
    );
    await expect(
      runBoundedCommand(
        { profileId: 'release-state-check-v1', arguments: ['--browser', 'chrome'] },
        { environment: stale.fixture.environment }
      )
    ).resolves.toMatchObject({ ok: false, terminalReason: 'ARTIFACT_RECEIPT_INVALID' });

    const tampered = await initializedFixture();
    const statePath = join(tampered.fixture.attemptRoot, 'store-state/chrome/publish-state.json');
    const bindingPath = join(tampered.fixture.attemptRoot, 'receipts/chrome-state-binding.json');
    rewriteCanonicalOwnedJson(statePath, (value) => {
      value.stage = 'tampered';
    });
    rewriteCanonicalOwnedJson(bindingPath, (value) => {
      value.stateSha256 = sha256(statePath);
      value.stateSize = String(lstatSync(statePath).size);
    });
    await expect(
      runBoundedCommand(
        { profileId: 'release-state-check-v1', arguments: ['--browser', 'chrome'] },
        { environment: tampered.fixture.environment }
      )
    ).resolves.toMatchObject({ ok: false, terminalReason: 'RELEASE_STATE_TERMINAL_INVALID' });
  });

  const terminalCases: Array<{
    browser: 'chrome' | 'firefox';
    childSuccess: boolean;
    terminal: Parameters<typeof writeStoreTerminalState>[1];
  }> = [
    {
      browser: 'chrome',
      childSuccess: false,
      terminal: { outcome: 'pre-mutation-failure' }
    },
    {
      browser: 'chrome',
      childSuccess: false,
      terminal: { outcome: 'unknown-submission-state', started: 'upload' }
    },
    {
      browser: 'chrome',
      childSuccess: false,
      terminal: {
        outcome: 'unknown-submission-state',
        started: 'upload',
        completed: 'upload'
      }
    },
    {
      browser: 'chrome',
      childSuccess: false,
      terminal: {
        outcome: 'unknown-submission-state',
        started: 'publish',
        completed: 'upload'
      }
    },
    {
      browser: 'chrome',
      childSuccess: false,
      terminal: {
        outcome: 'unknown-submission-state',
        started: 'publish',
        completed: 'publish'
      }
    },
    {
      browser: 'chrome',
      childSuccess: true,
      terminal: { outcome: 'success', started: 'publish', completed: 'publish' }
    },
    {
      browser: 'firefox',
      childSuccess: false,
      terminal: { outcome: 'pre-mutation-failure' }
    },
    {
      browser: 'firefox',
      childSuccess: false,
      terminal: { outcome: 'unknown-submission-state', started: 'upload' }
    },
    {
      browser: 'firefox',
      childSuccess: false,
      terminal: {
        outcome: 'unknown-submission-state',
        started: 'upload',
        completed: 'upload'
      }
    },
    {
      browser: 'firefox',
      childSuccess: false,
      terminal: {
        outcome: 'unknown-submission-state',
        started: 'version-submit',
        completed: 'upload'
      }
    },
    {
      browser: 'firefox',
      childSuccess: false,
      terminal: {
        outcome: 'unknown-submission-state',
        started: 'version-submit',
        completed: 'version-submit'
      }
    },
    {
      browser: 'firefox',
      childSuccess: false,
      terminal: {
        outcome: 'unknown-submission-state',
        started: 'source-patch',
        completed: 'version-submit'
      }
    },
    {
      browser: 'firefox',
      childSuccess: false,
      terminal: {
        outcome: 'unknown-submission-state',
        started: 'source-patch',
        completed: 'source-patch'
      }
    },
    {
      browser: 'firefox',
      childSuccess: true,
      terminal: {
        outcome: 'success',
        started: 'source-patch',
        completed: 'source-patch'
      }
    }
  ];

  it.each(terminalCases)('reseals terminal case before completion is visible (%j)', async (row) => {
    const initialized = await initializedStoreFixture(row.browser);
    const beforeBinding = bindingAuthorityFields(initialized.bindingPath);
    const spec = storeLeafSpec(initialized, row.childSuccess);
    const result = await startBoundedCommand(
      { profileId: spec.profileId, arguments: [] },
      {
        resolveProfile: () => spec,
        spawnOperation: spawnAfter(() => {
          writeStoreTerminalState(initialized.statePath, row.terminal);
        })
      }
    ).completion;
    expect(result, JSON.stringify(row)).toMatchObject({ ok: row.childSuccess });
    const bindingBeforeCheck = readFileSync(initialized.bindingPath);
    const checked = await runBoundedCommand(
      { profileId: 'release-state-check-v1', arguments: ['--browser', row.browser] },
      { environment: initialized.fixture.environment }
    );
    expect(checked.ok).toBe(true);
    expect(readFileSync(initialized.bindingPath)).toEqual(bindingBeforeCheck);
    const afterBinding = readFileSync(initialized.bindingPath, 'utf8');
    expect(bindingAuthorityFields(initialized.bindingPath)).toBe(beforeBinding);
    expect(afterBinding).toContain(`"stateSha256":"${sha256(initialized.statePath)}"`);
  });

  it('enforces closed browser-specific store identity and exact listed/unlisted terminal evidence', async () => {
    const invalidRows: Array<{
      browser: 'chrome' | 'firefox';
      mutate: (value: Record<string, RequestValue>) => void;
    }> = [
      { browser: 'chrome', mutate: (value) => delete value.archiveSha256 },
      { browser: 'chrome', mutate: (value) => (value.WEB_EXT_API_SECRET = 'forbidden') },
      { browser: 'firefox', mutate: (value) => (value.itemId = 'cross-browser') },
      { browser: 'firefox', mutate: (value) => (value.terminalResult = 'unlisted') }
    ];
    for (const row of invalidRows) {
      const initialized = await initializedStoreFixture(row.browser);
      const spec = storeLeafSpec(initialized, true);
      const result = await startBoundedCommand(
        { profileId: spec.profileId, arguments: [] },
        {
          resolveProfile: () => spec,
          spawnOperation: spawnAfter(() => {
            writeStoreTerminalState(initialized.statePath, {
              outcome: 'success',
              started: row.browser === 'chrome' ? 'publish' : 'source-patch',
              completed: row.browser === 'chrome' ? 'publish' : 'source-patch'
            });
            rewriteCanonicalOwnedJson(initialized.statePath, row.mutate);
          })
        }
      ).completion;
      expect(result.ok, row.browser).toBe(false);
    }

    const unlisted = await initializedStoreFixture('firefox');
    const unlistedSpec = storeLeafSpec(unlisted, true);
    const unlistedResult = await startBoundedCommand(
      { profileId: unlistedSpec.profileId, arguments: [] },
      {
        resolveProfile: () => unlistedSpec,
        spawnOperation: spawnAfter(() => {
          writeStoreTerminalState(unlisted.statePath, {
            outcome: 'success',
            started: 'source-patch',
            completed: 'source-patch',
            channel: 'unlisted',
            signedXpiSha256: 'f'.repeat(64)
          });
        })
      }
    ).completion;
    expect(unlistedResult.ok).toBe(true);
    expect(JSON.parse(readFileSync(unlisted.statePath, 'utf8'))).toMatchObject({
      channel: 'unlisted',
      terminalResult: 'unlisted',
      signedXpiSha256: 'f'.repeat(64)
    });
  });

  it.each(UUID_FAILURE_MODES)(
    'accepts real adapter upload-completed unknown evidence after UUID %s failure',
    async (failureMode) => {
      const initialized = await initializedStoreFixture('firefox');
      const artifact = await createFirefoxSubmissionBinding(initialized.fixture.attemptRoot);
      const spec = pendingFirefoxStoreLeafSpec(initialized);
      const handle = startBoundedCommand(
        { profileId: 'firefox-submit-v1', arguments: [] },
        { resolveProfile: () => spec }
      );
      const events: string[] = [];
      const metadata = Object.freeze({ channel: 'listed', id: artifact.binding.geckoId });
      const mutationJournal = {
        beforeMutation: vi.fn((operation: FirefoxMutation): Promise<void> => {
          events.push(`before:${operation}`);
          rewriteCanonicalOwnedJson(initialized.statePath, (value) => {
            value.channel = 'listed';
            value.geckoId = artifact.binding.geckoId;
            value.xpiSha256 = sha256(artifact.xpiPath);
            value.sourceArchiveSha256 = sha256(artifact.sourceArchivePath);
            value.lastStartedOperation = operation;
            value.stage = `${operation}-started`;
          });
          return Promise.resolve();
        }),
        afterMutation: vi.fn((operation: FirefoxMutation): Promise<void> => {
          events.push(`after:${operation}`);
          rewriteCanonicalOwnedJson(initialized.statePath, (value) => {
            value.lastCompletedOperation = operation;
            value.stage = `${operation}-completed`;
          });
          return Promise.resolve();
        }),
        mutationInvoked: vi.fn((operation: FirefoxMutation): Promise<void> => {
          events.push(`invoked:${operation}`);
          rewriteCanonicalOwnedJson(initialized.statePath, (value) => {
            value.outcome = 'unknown-submission-state';
            value.mutationInvoked = true;
            value.retrySafe = false;
            value.errorCode = 'UNKNOWN_SUBMISSION_STATE';
            value.recovery = 'reconcile';
          });
          return Promise.resolve();
        })
      };
      const uuidParent = dirname(initialized.uuidPath);
      const fetchMock = vi.fn((url: URL, init?: RequestInit): Promise<Response> => {
        const method = init?.method ?? 'GET';
        if (method === 'POST' && url.pathname.endsWith('/addons/upload/')) {
          events.push('request:upload');
          return Promise.resolve(
            new Response(JSON.stringify({ uuid: 'upload-uuid' }), { status: 200 })
          );
        }
        if (method === 'GET' && url.pathname.endsWith('/addons/upload/upload-uuid/')) {
          events.push('request:validation');
          if (failureMode === 'pre-publication') chmodSync(uuidParent, 0o500);
          if (failureMode === 'malformed')
            return Promise.resolve(new Response('{', { status: 200 }));
          return Promise.resolve(
            new Response(
              JSON.stringify({
                processed: failureMode !== 'timeout',
                valid: failureMode !== 'timeout',
                uuid: failureMode === 'mismatch' ? 'different-uuid' : 'upload-uuid',
                validation: { errors: 0 }
              }),
              { status: 200 }
            )
          );
        }
        throw new Error(`unexpected:${method}:${url.href}`);
      });
      vi.stubGlobal('fetch', fetchMock);

      if (failureMode === 'timeout') vi.useFakeTimers();
      const submission = submitVerifiedFirefoxXpi({
        binding: artifact.binding,
        transportMode: 'local-private-v1',
        channel: 'listed',
        id: artifact.binding.geckoId,
        amoBaseUrl: FIREFOX_AMO_API_BASE_URL,
        submissionSource: artifact.sourceArchivePath,
        savedUploadUuidPath: initialized.uuidPath,
        downloadDir: join(dirname(initialized.statePath), 'downloads'),
        credentials: { apiKey: 'key', apiSecret: 'secret' },
        mutationJournal
      });
      const rejection = expect(submission).rejects.toMatchObject({
        code: 'unknown-submission-state',
        retrySafe: false
      });
      if (failureMode === 'timeout') {
        await vi.waitFor(() => expect(events).toContain('request:validation'));
        await vi.advanceTimersByTimeAsync(FIREFOX_SUBMISSION_LIMITS.validationTotalMs);
      }
      await rejection;
      if (failureMode === 'timeout') vi.useRealTimers();
      chmodSync(uuidParent, 0o700);
      expect(events.slice(0, 5)).toEqual([
        'before:upload',
        'request:upload',
        'invoked:upload',
        'after:upload',
        'request:validation'
      ]);
      expect(events.filter((event) => event === 'request:validation')).toHaveLength(
        failureMode === 'timeout' ? FIREFOX_SUBMISSION_LIMITS.validationAttempts : 1
      );
      expect(events.filter((event) => event.startsWith('before:'))).toEqual(['before:upload']);
      expect(metadata).toEqual({ channel: 'listed', id: artifact.binding.geckoId });
      expect(existsSync(initialized.uuidPath)).toBe(false);
      expect(handle.cancel('cancelled')).toBe(true);
      await expect(handle.completion).resolves.toMatchObject({
        ok: false,
        terminalReason: 'cancelled'
      });
      await expect(
        runBoundedCommand(
          { profileId: 'release-state-check-v1', arguments: ['--browser', 'firefox'] },
          { environment: initialized.fixture.environment }
        )
      ).resolves.toMatchObject({ ok: true, terminalReason: 'success' });
    }
  );

  it.each(UUID_OPTIONAL_EVIDENCE)(
    'accepts upload-completed unknown state with %s correlated UUID evidence',
    async (uuidEvidence) => {
      const initialized = await initializedStoreFixture('firefox');
      const spec = storeLeafSpec(initialized, false);
      const result = await startBoundedCommand(
        { profileId: spec.profileId, arguments: [] },
        {
          resolveProfile: () => spec,
          spawnOperation: spawnAfter(() => {
            writeStoreTerminalState(initialized.statePath, {
              outcome: 'unknown-submission-state',
              started: 'upload',
              completed: 'upload',
              uuidEvidence
            });
          })
        }
      ).completion;
      expect(result).toMatchObject({ ok: false, terminalReason: 'nonzero' });
      expect(existsSync(initialized.uuidPath)).toBe(uuidEvidence === 'present');
      await expect(
        runBoundedCommand(
          { profileId: 'release-state-check-v1', arguments: ['--browser', 'firefox'] },
          { environment: initialized.fixture.environment }
        )
      ).resolves.toMatchObject({ ok: true });
    }
  );

  it.each(FIREFOX_CHANNELS)(
    'reseals real adapter %s success only with matching durable UUID and terminal evidence',
    async (channel) => {
      const initialized = await initializedStoreFixture('firefox');
      const artifact = await createFirefoxSubmissionBinding(initialized.fixture.attemptRoot);
      const spec = pendingFirefoxStoreLeafSpec(initialized, '500');
      const handle = startBoundedCommand(
        { profileId: 'firefox-submit-v1', arguments: [] },
        { resolveProfile: () => spec }
      );
      const events: string[] = [];
      const mutationJournal = {
        beforeMutation: vi.fn((operation: FirefoxMutation): Promise<void> => {
          events.push(`before:${operation}`);
          rewriteCanonicalOwnedJson(initialized.statePath, (value) => {
            value.channel = channel;
            value.geckoId = artifact.binding.geckoId;
            value.xpiSha256 = sha256(artifact.xpiPath);
            value.sourceArchiveSha256 = sha256(artifact.sourceArchivePath);
            if (operation !== 'upload') value.uploadUuidSha256 = sha256(initialized.uuidPath);
            value.lastStartedOperation = operation;
            value.stage = `${operation}-started`;
          });
          return Promise.resolve();
        }),
        afterMutation: vi.fn((operation: FirefoxMutation): Promise<void> => {
          events.push(`after:${operation}`);
          rewriteCanonicalOwnedJson(initialized.statePath, (value) => {
            value.lastCompletedOperation = operation;
            value.stage = `${operation}-completed`;
          });
          return Promise.resolve();
        }),
        mutationInvoked: vi.fn((operation: FirefoxMutation): Promise<void> => {
          events.push(`invoked:${operation}`);
          rewriteCanonicalOwnedJson(initialized.statePath, (value) => {
            value.outcome = 'unknown-submission-state';
            value.mutationInvoked = true;
            value.retrySafe = false;
            value.errorCode = 'UNKNOWN_SUBMISSION_STATE';
            value.recovery = 'reconcile';
          });
          return Promise.resolve();
        })
      };
      const signedBytes = readFileSync(artifact.xpiPath);
      const signedDigest = createHash('sha256').update(signedBytes).digest('hex');
      const fetchMock = vi.fn((url: URL, init?: RequestInit): Promise<Response> => {
        const method = init?.method ?? 'GET';
        if (method === 'POST' && url.pathname.endsWith('/addons/upload/')) {
          events.push('request:upload');
          return Promise.resolve(
            new Response(JSON.stringify({ uuid: 'upload-uuid' }), { status: 200 })
          );
        }
        if (method === 'GET' && url.pathname.endsWith('/addons/upload/upload-uuid/')) {
          events.push('request:validation');
          return Promise.resolve(
            new Response(
              JSON.stringify({
                processed: true,
                valid: true,
                uuid: 'upload-uuid',
                validation: { errors: 0 }
              }),
              { status: 200 }
            )
          );
        }
        if (method === 'PUT') {
          events.push('request:version-submit');
          return Promise.resolve(
            new Response(
              JSON.stringify({ version: { id: 42, edit_url: 'https://example.test/edit' } }),
              { status: 200 }
            )
          );
        }
        if (method === 'PATCH') {
          events.push('request:source-patch');
          return Promise.resolve(new Response('{}', { status: 200 }));
        }
        if (method === 'GET' && url.pathname.endsWith('/versions/42/')) {
          events.push('request:approval');
          return Promise.resolve(
            new Response(
              JSON.stringify({
                file: {
                  status: 'public',
                  hash: `sha256:${signedDigest}`,
                  url: 'https://addons.mozilla.org/firefox/downloads/file/7/signed.xpi'
                }
              }),
              { status: 200 }
            )
          );
        }
        if (method === 'GET' && url.pathname === '/firefox/downloads/file/7/signed.xpi') {
          events.push('request:signed-xpi');
          return Promise.resolve(new Response(signedBytes, { status: 200 }));
        }
        throw new Error(`unexpected:${method}:${url.href}`);
      });
      vi.stubGlobal('fetch', fetchMock);

      await expect(
        submitVerifiedFirefoxXpi({
          binding: artifact.binding,
          transportMode: 'local-private-v1',
          channel,
          id: artifact.binding.geckoId,
          amoBaseUrl: FIREFOX_AMO_API_BASE_URL,
          submissionSource: artifact.sourceArchivePath,
          savedUploadUuidPath: initialized.uuidPath,
          downloadDir: join(dirname(initialized.statePath), 'downloads'),
          credentials: { apiKey: 'key', apiSecret: 'secret' },
          mutationJournal
        })
      ).resolves.toEqual(
        channel === 'listed'
          ? { id: artifact.binding.geckoId }
          : {
              id: artifact.binding.geckoId,
              downloadedFiles: ['signed.xpi'],
              signedXpiSha256: signedDigest
            }
      );
      rewriteCanonicalOwnedJson(initialized.statePath, (value) => {
        value.outcome = 'success';
        value.errorCode = null;
        value.recovery = 'none';
        value.terminalResult = channel;
        value.signedXpiSha256 = channel === 'unlisted' ? signedDigest : null;
      });
      await expect(handle.completion).resolves.toMatchObject({
        ok: true,
        terminalReason: 'success'
      });
      expect(events.slice(0, 13)).toEqual([
        'before:upload',
        'request:upload',
        'invoked:upload',
        'after:upload',
        'request:validation',
        'before:version-submit',
        'request:version-submit',
        'invoked:version-submit',
        'after:version-submit',
        'before:source-patch',
        'request:source-patch',
        'invoked:source-patch',
        'after:source-patch'
      ]);
      await expect(
        runBoundedCommand(
          { profileId: 'release-state-check-v1', arguments: ['--browser', 'firefox'] },
          { environment: initialized.fixture.environment }
        )
      ).resolves.toMatchObject({ ok: true });
    }
  );

  describe('Firefox UUID state/file correlation', { meta: { watch: 'release-uuid' } }, () => {
    const rows: Array<{
      name: string;
      terminal: Parameters<typeof writeStoreTerminalState>[1];
      mutate?: (initialized: Awaited<ReturnType<typeof initializedStoreFixture>>) => void;
      childSuccess?: boolean;
    }> = [
      {
        name: 'upload-started-present',
        terminal: {
          outcome: 'unknown-submission-state',
          started: 'upload',
          uuidEvidence: 'present'
        }
      },
      {
        name: 'upload-completed-null-present',
        terminal: {
          outcome: 'unknown-submission-state',
          started: 'upload',
          completed: 'upload',
          uuidEvidence: 'absent'
        },
        mutate: (initialized) => publishFirefoxUuidEvidence(initialized.statePath)
      },
      {
        name: 'upload-completed-digest-absent',
        terminal: {
          outcome: 'unknown-submission-state',
          started: 'upload',
          completed: 'upload'
        },
        mutate: (initialized) => rmSync(initialized.uuidPath)
      },
      {
        name: 'wrong-digest',
        terminal: {
          outcome: 'unknown-submission-state',
          started: 'upload',
          completed: 'upload'
        },
        mutate: (initialized) =>
          rewriteCanonicalOwnedJson(initialized.statePath, (value) => {
            value.uploadUuidSha256 = '0'.repeat(64);
          })
      },
      {
        name: 'wrong-channel',
        terminal: {
          outcome: 'unknown-submission-state',
          started: 'upload',
          completed: 'upload'
        },
        mutate: (initialized) => {
          const bytes = canonicalJsonBytes({
            channel: 'unlisted',
            uploadUuid: 'upload-uuid',
            xpiCrcHash: 'e'.repeat(64)
          });
          writeFileSync(initialized.uuidPath, bytes);
          chmodSync(initialized.uuidPath, 0o600);
          rewriteCanonicalOwnedJson(initialized.statePath, (value) => {
            value.uploadUuidSha256 = createHash('sha256').update(bytes).digest('hex');
          });
        }
      },
      {
        name: 'noncanonical-evidence',
        terminal: {
          outcome: 'unknown-submission-state',
          started: 'upload',
          completed: 'upload'
        },
        mutate: (initialized) => {
          const bytes = Buffer.from(
            `${JSON.stringify({ channel: 'listed', uploadUuid: 'upload-uuid', xpiCrcHash: 'e'.repeat(64) })}\n`
          );
          writeFileSync(initialized.uuidPath, bytes);
          chmodSync(initialized.uuidPath, 0o600);
          rewriteCanonicalOwnedJson(initialized.statePath, (value) => {
            value.uploadUuidSha256 = createHash('sha256').update(bytes).digest('hex');
          });
        }
      },
      {
        name: 'extra-secret-field',
        terminal: {
          outcome: 'unknown-submission-state',
          started: 'upload',
          completed: 'upload'
        },
        mutate: (initialized) => {
          const bytes = canonicalJsonBytes({
            apiSecret: 'forbidden',
            channel: 'listed',
            uploadUuid: 'upload-uuid',
            xpiCrcHash: 'e'.repeat(64)
          });
          writeFileSync(initialized.uuidPath, bytes);
          chmodSync(initialized.uuidPath, 0o600);
          rewriteCanonicalOwnedJson(initialized.statePath, (value) => {
            value.uploadUuidSha256 = createHash('sha256').update(bytes).digest('hex');
          });
        }
      },
      {
        name: 'wrong-mode',
        terminal: {
          outcome: 'unknown-submission-state',
          started: 'upload',
          completed: 'upload'
        },
        mutate: (initialized) => chmodSync(initialized.uuidPath, 0o644)
      },
      {
        name: 'linked-evidence',
        terminal: {
          outcome: 'unknown-submission-state',
          started: 'upload',
          completed: 'upload'
        },
        mutate: (initialized) => linkSync(initialized.uuidPath, `${initialized.uuidPath}.alias`)
      },
      {
        name: 'symlink-replacement',
        terminal: {
          outcome: 'unknown-submission-state',
          started: 'upload',
          completed: 'upload'
        },
        mutate: (initialized) => {
          const target = `${initialized.uuidPath}.replacement`;
          writeFileSync(target, readFileSync(initialized.uuidPath), { mode: 0o600 });
          rmSync(initialized.uuidPath);
          symlinkSync(target, initialized.uuidPath);
        }
      },
      {
        name: 'version-started-without-evidence',
        terminal: {
          outcome: 'unknown-submission-state',
          started: 'version-submit',
          completed: 'upload',
          uuidEvidence: 'absent'
        }
      },
      {
        name: 'success-without-evidence',
        terminal: {
          outcome: 'success',
          started: 'source-patch',
          completed: 'source-patch',
          uuidEvidence: 'absent'
        },
        childSuccess: true
      }
    ];

    it.each(rows)('rejects $name', async (row) => {
      const initialized = await initializedStoreFixture('firefox');
      const spec = storeLeafSpec(initialized, row.childSuccess ?? false);
      const result = await startBoundedCommand(
        { profileId: spec.profileId, arguments: [] },
        {
          resolveProfile: () => spec,
          spawnOperation: spawnAfter(() => {
            writeStoreTerminalState(initialized.statePath, row.terminal);
            row.mutate?.(initialized);
          })
        }
      ).completion;
      expect(result.ok, row.name).toBe(false);
      expect(result.terminalReason, row.name).toMatch(/UUID|RELEASE_JSON/u);
    });

    it('rejects UUID evidence before upload in release-state-check', async () => {
      const preflight = await initializedStoreFixture('firefox');
      const published = publishFirefoxUuidEvidence(preflight.statePath);
      rewriteCanonicalOwnedJson(preflight.statePath, (value) => {
        value.uploadUuidSha256 = published.sha256;
      });
      await expect(
        runBoundedCommand(
          { profileId: 'release-state-check-v1', arguments: ['--browser', 'firefox'] },
          { environment: preflight.fixture.environment }
        )
      ).resolves.toMatchObject({ ok: false, terminalReason: 'FIREFOX_UUID_EVIDENCE_INVALID' });
    });
  });

  it.each(UUID_RACES)(
    'release-state-check rejects UUID %s after binding publication',
    async (race) => {
      const initialized = await initializedStoreFixture('firefox');
      const uuidEvidence = race === 'appearance' ? 'absent' : 'present';
      const spec = storeLeafSpec(initialized, false);
      const result = await startBoundedCommand(
        { profileId: spec.profileId, arguments: [] },
        {
          resolveProfile: () => spec,
          spawnOperation: spawnAfter(() => {
            writeStoreTerminalState(initialized.statePath, {
              outcome: 'unknown-submission-state',
              started: 'upload',
              completed: 'upload',
              uuidEvidence
            });
          })
        }
      ).completion;
      expect(result).toMatchObject({ ok: false, terminalReason: 'nonzero' });

      if (race === 'appearance') publishFirefoxUuidEvidence(initialized.statePath);
      else if (race === 'disappearance') rmSync(initialized.uuidPath);
      else if (race === 'replacement') {
        const bytes = canonicalJsonBytes({
          channel: 'listed',
          uploadUuid: 'replacement-uuid',
          xpiCrcHash: 'e'.repeat(64)
        });
        writeFileSync(initialized.uuidPath, bytes);
        chmodSync(initialized.uuidPath, 0o600);
      } else {
        writeFileSync(initialized.uuidPath, '{}\n');
        chmodSync(initialized.uuidPath, 0o600);
      }

      await expect(
        runBoundedCommand(
          { profileId: 'release-state-check-v1', arguments: ['--browser', 'firefox'] },
          { environment: initialized.fixture.environment }
        )
      ).resolves.toMatchObject({ ok: false });
    }
  );

  it.each(UUID_RACES)('binding reseal rejects close-boundary UUID %s races', async (race) => {
    const initialized = await initializedStoreFixture('firefox');
    const uuidEvidence = race === 'appearance' ? 'absent' : 'present';
    const spec = storeLeafSpec(initialized, false);
    const result = await startBoundedCommand(
      { profileId: spec.profileId, arguments: [] },
      {
        resolveProfile: () => spec,
        spawnOperation: spawnAfter(
          () => {
            writeStoreTerminalState(initialized.statePath, {
              outcome: 'unknown-submission-state',
              started: 'upload',
              completed: 'upload',
              uuidEvidence
            });
          },
          () => {
            if (race === 'appearance') publishFirefoxUuidEvidence(initialized.statePath);
            else if (race === 'disappearance') rmSync(initialized.uuidPath);
            else if (race === 'replacement') {
              const bytes = canonicalJsonBytes({
                channel: 'listed',
                uploadUuid: 'replacement-uuid',
                xpiCrcHash: 'e'.repeat(64)
              });
              writeFileSync(initialized.uuidPath, bytes);
              chmodSync(initialized.uuidPath, 0o600);
            } else {
              writeFileSync(initialized.uuidPath, '{}\n');
              chmodSync(initialized.uuidPath, 0o600);
            }
          }
        )
      }
    ).completion;
    expect(result.ok).toBe(false);
    expect(result.terminalReason).toMatch(/UUID|RELEASE_JSON/u);
  });

  describe('rejects unrefreshed, reordered, cross-browser, result-mismatched, and CAS-drift states', () => {
    const invalidCases: Array<{
      browser: 'chrome' | 'firefox';
      childSuccess: boolean;
      terminal?: Parameters<typeof writeStoreTerminalState>[1];
    }> = [
      {
        browser: 'chrome',
        childSuccess: false,
        terminal: { outcome: 'unknown-submission-state', started: 'publish' }
      },
      {
        browser: 'firefox',
        childSuccess: false,
        terminal: {
          outcome: 'unknown-submission-state',
          started: 'upload',
          completed: 'source-patch'
        }
      },
      {
        browser: 'chrome',
        childSuccess: false,
        terminal: { outcome: 'unknown-submission-state', started: 'version-submit' }
      },
      {
        browser: 'chrome',
        childSuccess: false,
        terminal: { outcome: 'success', started: 'publish', completed: 'publish' }
      },
      {
        browser: 'chrome',
        childSuccess: true,
        terminal: { outcome: 'unknown-submission-state', started: 'upload' }
      },
      {
        browser: 'firefox',
        childSuccess: true,
        terminal: { outcome: 'pre-mutation-failure' }
      },
      { browser: 'chrome', childSuccess: false }
    ];
    it.each(invalidCases)('keeps the original binding for %j', async (row) => {
      const initialized = await initializedStoreFixture(row.browser);
      const bindingBefore = readFileSync(initialized.bindingPath);
      const spec = storeLeafSpec(initialized, row.childSuccess);
      const result = await startBoundedCommand(
        { profileId: spec.profileId, arguments: [] },
        {
          resolveProfile: () => spec,
          spawnOperation: spawnAfter(() => {
            if (row.terminal) writeStoreTerminalState(initialized.statePath, row.terminal);
          })
        }
      ).completion;
      expect(result.ok).toBe(false);
      expect(readFileSync(initialized.bindingPath), JSON.stringify(row)).toEqual(bindingBefore);
      if (row.terminal) {
        const checked = await runBoundedCommand(
          { profileId: 'release-state-check-v1', arguments: ['--browser', row.browser] },
          { environment: initialized.fixture.environment }
        );
        expect(checked.ok).toBe(false);
      }
    });

    it('rejects a terminal state written without refreshing the binding', async () => {
      const unrefreshed = await initializedStoreFixture('chrome');
      writeStoreTerminalState(unrefreshed.statePath, {
        outcome: 'success',
        started: 'publish',
        completed: 'publish'
      });
      await expect(
        runBoundedCommand(
          { profileId: 'release-state-check-v1', arguments: ['--browser', 'chrome'] },
          { environment: unrefreshed.fixture.environment }
        )
      ).resolves.toMatchObject({ ok: false, terminalReason: 'RELEASE_STATE_BINDING_INVALID' });
    });

    it('rejects binding drift before compare-and-swap', async () => {
      const bindingDrift = await initializedStoreFixture('chrome');
      const driftSpec = storeLeafSpec(bindingDrift, true);
      const driftResult = await startBoundedCommand(
        { profileId: driftSpec.profileId, arguments: [] },
        {
          resolveProfile: () => driftSpec,
          spawnOperation: spawnAfter(() => {
            writeStoreTerminalState(bindingDrift.statePath, {
              outcome: 'success',
              started: 'publish',
              completed: 'publish'
            });
            rewriteCanonicalOwnedJson(bindingDrift.bindingPath, (value) => {
              value.stateSha256 = '0'.repeat(64);
            });
          })
        }
      ).completion;
      expect(driftResult).toMatchObject({
        ok: false,
        terminalReason: 'RELEASE_STATE_BINDING_CAS_MISMATCH'
      });
    });

    it('rejects an occupied next binding path', async () => {
      const casBlocked = await initializedStoreFixture('chrome');
      const casSpec = storeLeafSpec(casBlocked, true);
      const casResult = await startBoundedCommand(
        { profileId: casSpec.profileId, arguments: [] },
        {
          resolveProfile: () => casSpec,
          spawnOperation: spawnAfter(() => {
            writeStoreTerminalState(casBlocked.statePath, {
              outcome: 'success',
              started: 'publish',
              completed: 'publish'
            });
            writeFileSync(`${casBlocked.bindingPath}.next`, 'occupied', { mode: 0o600 });
          })
        }
      ).completion;
      expect(casResult.ok).toBe(false);
    });

    it('rejects a manifest digest changed at child close', async () => {
      const lateMutation = await initializedStoreFixture('chrome');
      const lateSpec = storeLeafSpec(lateMutation, true);
      const lateResult = await startBoundedCommand(
        { profileId: lateSpec.profileId, arguments: [] },
        {
          resolveProfile: () => lateSpec,
          spawnOperation: spawnAfter(
            () => {
              writeStoreTerminalState(lateMutation.statePath, {
                outcome: 'success',
                started: 'publish',
                completed: 'publish'
              });
            },
            () => {
              rewriteCanonicalOwnedJson(lateMutation.statePath, (value) => {
                value.manifestSha256 = '0'.repeat(64);
              });
            }
          )
        }
      ).completion;
      expect(lateResult.ok).toBe(false);
    });

    it('rejects a same-inode same-size state edit', async () => {
      const rebound = await initializedStoreFixture('chrome');
      const reboundSpec = storeLeafSpec(rebound, true);
      await startBoundedCommand(
        { profileId: reboundSpec.profileId, arguments: [] },
        {
          resolveProfile: () => reboundSpec,
          spawnOperation: spawnAfter(() => {
            writeStoreTerminalState(rebound.statePath, {
              outcome: 'success',
              started: 'publish',
              completed: 'publish'
            });
          })
        }
      ).completion;
      const beforeTamper = lstatSync(rebound.statePath);
      rewriteCanonicalOwnedJson(rebound.statePath, (value) => {
        value.manifestSha256 = `${String(value.manifestSha256).slice(0, -1)}0`;
      });
      const afterTamper = lstatSync(rebound.statePath);
      expect({ inode: afterTamper.ino, size: afterTamper.size }).toEqual({
        inode: beforeTamper.ino,
        size: beforeTamper.size
      });
      await expect(
        runBoundedCommand(
          { profileId: 'release-state-check-v1', arguments: ['--browser', 'chrome'] },
          { environment: rebound.fixture.environment }
        )
      ).resolves.toMatchObject({ ok: false });
    });

    it('rejects an identical replacement file', async () => {
      const replaced = await initializedStoreFixture('chrome');
      const replacement = join(dirname(replaced.statePath), 'replacement.json');
      writeFileSync(replacement, readFileSync(replaced.statePath), { mode: 0o600 });
      chmodSync(replacement, 0o600);
      renameSync(replacement, replaced.statePath);
      await expect(
        runBoundedCommand(
          { profileId: 'release-state-check-v1', arguments: ['--browser', 'chrome'] },
          { environment: replaced.fixture.environment }
        )
      ).resolves.toMatchObject({ ok: false, terminalReason: 'RELEASE_STATE_BINDING_INVALID' });
    });
  });
});
