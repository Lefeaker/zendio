import { expect, test, type Page } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import { createGeneratedPreview } from './utils/generatedPreview';

const BASE = `http://127.0.0.1:${process.env.PLAYWRIGHT_WEB_SERVER_PORT ?? '4181'}`;
const generatedPreview = createGeneratedPreview();

async function setPreviewTheme(page: Page, theme: 'dark' | 'light'): Promise<void> {
  await page.evaluate((themeName) => {
    document.documentElement.dataset.previewTheme = themeName;
    document.documentElement.dataset.theme = themeName;
    document.body.dataset.previewTheme = themeName;
  }, theme);
}

async function readTaskSupportLogoFilters(page: Page): Promise<string[]> {
  return page.locator('.task-support-logo').evaluateAll((logos) =>
    logos.map((logo) => {
      if (!(logo instanceof HTMLElement)) {
        throw new Error('task support logo is not an HTMLElement');
      }
      return window.getComputedStyle(logo).filter;
    })
  );
}

test.describe('Stitch task success surface layout', () => {
  test.beforeAll(() => {
    generatedPreview.build();
  });

  test.afterAll(() => {
    generatedPreview.dispose();
  });

  test('preview task-success schema exposes the Stitch prompt structure', async ({ page }) => {
    await page.goto(pathToFileURL(generatedPreview.build()).toString());
    await page.waitForSelector('.app');

    await page.locator('[data-footer-panel="task-success"]').click();

    const modal = page.locator('.resource-modal').first();
    await expect(modal).toHaveClass(/resource-modal--task-success/);
    await expect(page.locator('.task-success-window')).toBeVisible();
    await expect(page.locator('.task-success-body')).toBeVisible();
    await expect(page.locator('[data-role="task-progress"]')).toHaveCount(1);
    await expect(page.locator('.task-support-link')).toHaveCount(2);
    await expect(page.locator('.task-support-strip')).not.toContainText('GitHub');
    await expect(page.locator('.task-feedback-card')).toBeVisible();
    await expect(page.locator('.toast-preview-stack')).toHaveCount(0);
    await expect(page.locator('.prompt-toast.like')).toHaveCount(0);
    await expect(page.locator('.prompt-toast.dislike')).toHaveCount(0);

    await setPreviewTheme(page, 'light');
    await expect(page.locator('.task-support-logo')).toHaveCount(2);
    expect(await readTaskSupportLogoFilters(page)).toEqual(['none', 'none']);

    await setPreviewTheme(page, 'dark');
    const darkLogoFilters = await readTaskSupportLogoFilters(page);
    expect(darkLogoFilters).toHaveLength(2);
    expect(darkLogoFilters.every((filter) => filter !== 'none')).toBe(true);
  });

  test('production support prompt mounts the task-success Stitch runtime surface', async ({
    page
  }) => {
    await page.goto(`${BASE}/content-orchestrator-harness.html`);
    await expect(page.getByText('Harness ready')).toBeVisible();

    await page.getByRole('button', { name: 'Show Support Prompt' }).click();

    await expect(page.getByText('SupportPrompt mounted')).toBeVisible({ timeout: 10000 });
    const prompt = page.locator('[data-stitch-surface="task-success"]').first();
    await expect(prompt).toHaveCount(1);
    await expect(prompt).toHaveClass(/stitch-runtime-surface/);
    await expect(page.locator('.task-success-window')).toHaveCount(1);
    await expect(page.locator('.resource-modal-overlay--task-success')).toHaveCount(1);
    await expect(page.locator('.task-success-body')).toHaveCount(1);
    await expect(page.locator('[data-role="like-btn"]')).toHaveCount(1);
    await expect(page.locator('[data-role="dislike-btn"]')).toHaveCount(1);
    await expect(page.locator('.task-support-link')).toHaveCount(2);
    await expect(page.locator('.task-support-qr')).toHaveCount(0);
    const wechatReward = page.locator('[data-role="wechat-reward-btn"]').first();
    await expect(wechatReward).toHaveAttribute('aria-haspopup', 'dialog');
    await expect(page.locator('.task-support-strip')).not.toContainText('GitHub');
    await expect(page.locator('.task-feedback-label')).toHaveCount(0);
    await expect(page.locator('.task-feedback-row [data-role="dismiss-text"]')).toHaveCount(1);
    await expect(page.locator('.toast-preview-stack')).toHaveCount(0);
    await expect(page.locator('.prompt-toast.like')).toHaveCount(0);
    await expect(page.locator('.prompt-toast.dislike')).toHaveCount(0);
    const modal = page.locator('.resource-modal--task-success').first();
    await expect(modal).toHaveClass(/floating-bottom-right/);
    const rect = await modal.boundingBox();
    const viewport = page.viewportSize();
    expect(rect).toBeTruthy();
    expect(viewport).toBeTruthy();
    if (!rect || !viewport) {
      throw new Error('missing task success modal rect');
    }
    const headerRect = await page.locator('.task-success-header').first().boundingBox();
    expect(headerRect).toBeTruthy();
    if (!headerRect) {
      throw new Error('missing task success header rect');
    }
    expect(Math.abs(rect.width - headerRect.width)).toBeLessThanOrEqual(4);
    expect(rect.width).toBeLessThanOrEqual(Math.min(520, viewport.width - 16));
    expect(rect.x + rect.width).toBeGreaterThan(viewport.width - 48);
    expect(rect.y + rect.height).toBeGreaterThan(viewport.height - 48);

    const progressRect = await page.locator('[data-role="task-progress"]').first().boundingBox();
    const stripRect = await page.locator('.task-support-strip').first().boundingBox();
    const feedbackRect = await page.locator('.task-feedback-card').first().boundingBox();
    expect(progressRect).toBeTruthy();
    expect(stripRect).toBeTruthy();
    expect(feedbackRect).toBeTruthy();
    if (!progressRect || !stripRect || !feedbackRect) {
      throw new Error('missing task-success progress, strip, or feedback rect');
    }
    expect(Math.round(progressRect.y - (headerRect.y + headerRect.height))).toBe(0);
    expect(Math.round(feedbackRect.y - (progressRect.y + progressRect.height))).toBe(0);
    const controls = page.locator('.task-feedback-row :is(button, a)');
    await expect(controls).toHaveCount(4);
    await expect(page.locator('.task-success-header .surface-window-title')).toHaveCount(0);
    const actionRect = await page.locator('.task-feedback-row .surface-action-row').boundingBox();
    if (!actionRect) throw new Error('Missing feedback buttons');
    expect(actionRect.x + actionRect.width).toBeLessThan(stripRect.x);
    expect(actionRect.y).toBeCloseTo(stripRect.y, 0);
    const icons = controls.locator('svg, img');
    await expect(icons).toHaveCount(4);
    for (const icon of await icons.all()) {
      await expect(icon).toBeVisible();
      await expect(icon).toHaveCSS('width', '20px');
      await expect(icon).toHaveCSS('height', '20px');
    }
    expect(
      Math.round(rect.y + rect.height - (feedbackRect.y + feedbackRect.height))
    ).toBeLessThanOrEqual(2);

    await wechatReward.click();
    await expect(page.locator('.task-support-qr')).toHaveCount(0);
    const rewardToast = page.locator('.support-prompt-toast.reward-qr').first();
    await expect(rewardToast).toHaveClass(/prompt-toast/);
    await expect(rewardToast).toHaveClass(/is-visible/);
    await expect(page.locator('[data-role="wechat-reward-qr-image"]')).toHaveAttribute(
      'src',
      /icons\/wechat-reward-qr\.jpg/
    );
    const rewardToastRect = await rewardToast.boundingBox();
    expect(rewardToastRect).toBeTruthy();
    if (!rewardToastRect) {
      throw new Error('missing WeChat reward toast rect');
    }
    expect(rewardToastRect.x + rewardToastRect.width).toBeGreaterThan(viewport.width - 48);
    expect(rewardToastRect.y + rewardToastRect.height).toBeGreaterThan(viewport.height - 48);
    await page.evaluate(() => {
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    });
    await expect(page.locator('.support-prompt-toast.reward-qr')).toHaveCount(0);

    await page.locator('[data-role="dislike-btn"]').click();
    await expect(page.locator('[data-role="github-link"]')).toHaveCount(1);
    const toast = page.locator('.support-prompt-toast.dislike').first();
    await expect(toast).toHaveClass(/prompt-toast/);
    await expect(toast).toHaveClass(/is-visible/);
    const toastRect = await toast.boundingBox();
    expect(toastRect).toBeTruthy();
    if (!toastRect) {
      throw new Error('missing dislike toast rect');
    }
    expect(Math.abs(toastRect.width - rewardToastRect.width)).toBeLessThanOrEqual(2);
    expect(toastRect.x + toastRect.width).toBeGreaterThan(viewport.width - 48);
    expect(toastRect.y + toastRect.height).toBeGreaterThan(viewport.height - 48);
  });
});
