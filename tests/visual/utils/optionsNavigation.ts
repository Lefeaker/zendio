import { expect, type Page } from '@playwright/test';

export async function openOptionsNavigation(page: Page): Promise<void> {
  await expect(page.locator('.app')).toBeVisible();
  if (!(await page.evaluate(() => window.matchMedia('(max-width: 760px)').matches))) return;
  // The mobile controller is imported after the shell mounts. Wait for its real button.
  const trigger = page.locator('[data-mobile-navigation-trigger]');
  await expect(trigger).toBeVisible();
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
}
