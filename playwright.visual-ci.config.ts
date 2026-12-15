import { defineConfig } from '@playwright/test';
import visual from './playwright.config';

// Only the CI visual matrix has sibling YAML (all devices) and smoke (desktop) jobs.
// The full local suite and both sibling jobs use playwright.config.ts directly.
const dedicatedTests: Record<string, string[]> = {
  'chromium-desktop': [
    '**/tests/visual/yaml-config.interaction.spec.ts',
    '**/tests/visual/migration-harness.spec.ts'
  ],
  'chromium-tablet': ['**/tests/visual/yaml-config.interaction.spec.ts'],
  'chromium-mobile': ['**/tests/visual/yaml-config.interaction.spec.ts']
};

export default defineConfig({
  ...visual,
  projects: visual.projects?.map((project) => {
    const dedicated = dedicatedTests[project.name ?? ''];
    if (!dedicated) return project;
    return { ...project, testIgnore: [project.testIgnore ?? [], dedicated].flat() };
  })
});
