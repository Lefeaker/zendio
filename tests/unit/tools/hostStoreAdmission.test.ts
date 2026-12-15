import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect } from 'vitest';
import { parse } from 'yaml';

it.each(['chrome-webstore', 'edge-addons', 'firefox-amo'])(
  'only admits the approved host-only revision for %s',
  (store) => {
    const workflow = parse(readFileSync('.github/workflows/release-' + store + '.yml', 'utf8')) as {
      jobs: Record<string, { steps: { env: Record<string, string>; run: string }[] }>;
    };
    const step = workflow.jobs['release-attempt-policy'].steps[0];
    expect(step.env.HOST_ONLY_SHA).toBe('${{ vars.ZENDIO_HOST_ONLY_RELEASE_SHA }}');
    const root = mkdtempSync(join(tmpdir(), 'host-admission-'));
    const sha = 'a'.repeat(40);
    try {
      const admit = (approved: string, attempt = 1) => {
        return spawnSync(
          'bash',
          ['-c', step.run.replaceAll('${{ github.run_attempt }}', String(attempt))],
          {
            env: {
              GITHUB_OUTPUT: join(root, 'output'),
              RAW_EXPECTED_SHA: sha,
              RAW_CHANNEL: 'listed',
              HOST_ONLY_SHA: approved
            }
          }
        ).status;
      };
      expect(admit('')).toBe(1);
      expect(admit('b'.repeat(40))).toBe(1);
      expect(admit('*')).toBe(1);
      expect(admit(sha, 2)).toBe(1);
      expect(admit(sha)).toBe(0);
      expect(readFileSync(join(root, 'output'), 'utf8').split('release_sha=' + sha)).toHaveLength(
        2
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
);
