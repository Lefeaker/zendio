import { defineConfig } from '@playwright/test';

// Opt-in macOS check against an already built production extension.
export default defineConfig({
  forbidOnly: Boolean(process.env.CI),
  testDir: './tests',
  testMatch: ['**/visual/learning.onboarding.spec.ts','**/visual/desktop-vault.spec.ts'],
  grep: /desktop vault|installed onboarding learns from a real selection export/,
  workers: 1,
  outputDir: './build/reports/chromium-desktop',
  reporter: 'list',
  projects: ['Vivaldi', 'Opera', 'Comet', 'Brave Browser'].map((app) => ({
    name: app.split(' ')[0].toLowerCase(),
    // Allow for Vivaldi's slower extension reloads across the three locales.
    timeout: app === 'Vivaldi' ? 360000 : 120000,
    use: {
      browserName: 'chromium' as const,
      launchOptions: {
        // Vivaldi's own start page blocks Playwright's persistent context startup.
        // This exercises its Chromium engine only. Check the normal UI separately.
        args: app === 'Vivaldi' ? ['--disable-vivaldi'] : [],
        executablePath: `/Applications/${app}.app/Contents/MacOS/${app}`
      }
    }
  }))
});
