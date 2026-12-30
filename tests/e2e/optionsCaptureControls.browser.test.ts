import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { RELEASE_LANGUAGE_ORDER, type ReleaseLangCode } from '../../src/i18n/catalog/languages';
import { expect, type Locator, type Page } from '@playwright/test';
import type { StoredOptions } from '../../src/shared/types/options';
import { testWithExtension as test } from './utils/extensionFixture';

async function readOptions(page: Page) {
  return page.evaluate(async () => {
    const stored = await chrome.storage.sync.get<{ options?: StoredOptions }>('options');
    return stored.options;
  });
}

async function expectCapsule(group: Locator, count: number, fill: string) {
  await expect(group).toHaveClass(/segmented-control/);
  await expect(group).toHaveCSS('display', 'grid');
  await expect
    .poll(() =>
      group.evaluate((element) => {
        const buttons = [...element.querySelectorAll<HTMLButtonElement>('button')];
        const index = buttons.findIndex((button) => button.getAttribute('aria-pressed') === 'true');
        const track = getComputedStyle(element, '::before');
        const width = Number.parseFloat(track.width);
        return (
          Math.abs(
            new DOMMatrixReadOnly(track.transform).m41 -
              index * width * (getComputedStyle(element).direction === 'rtl' ? -1 : 1)
          ) < 1
        );
      })
    )
    .toBe(true);
  const geometry = await group.evaluate((element) => {
    const style = getComputedStyle(element);
    const track = getComputedStyle(element, '::before');
    return {
      gap: style.columnGap,
      border: style.borderTopStyle,
      radius: Number.parseFloat(style.borderRadius),
      height: element.getBoundingClientRect().height,
      fill: track.backgroundColor,
      widths: [...element.querySelectorAll('button')].map(
        (button) => button.getBoundingClientRect().width
      ),
      trackWidth: Number.parseFloat(track.width)
    };
  });
  expect(geometry.widths).toHaveLength(count);
  expect(Math.max(...geometry.widths) - Math.min(...geometry.widths)).toBeLessThan(1);
  expect(Math.abs(geometry.trackWidth - (geometry.widths[0] ?? 0))).toBeLessThan(2);
  expect(geometry.radius).toBeGreaterThanOrEqual(geometry.height / 2);
  expect(geometry.border).toBe('solid');
  expect(geometry.gap).toBe('0px');
  expect(geometry.fill).toBe(fill);
}

test('binding after another Options page renamed the vault preserves the committed name', async ({
  extensionPage,
  context
}) => {
  await extensionPage.evaluate(() =>
    chrome.storage.sync.set({
      language: 'en',
      options: {
        vaultRouter: {
          defaultVaultId: 'audit',
          vaults: [
            {
              id: 'audit',
              name: 'Before',
              vault: 'Before',
              httpsUrl: '',
              httpUrl: '',
              apiKey: '',
              enabled: true,
              isDefault: true
            }
          ],
          rules: []
        }
      }
    })
  );
  const open = async () => {
    const page = await context.newPage();
    await page.goto(new URL('/options/index.html', extensionPage.url()).href);
    await page.locator('[data-nav-panel="storage"]').click();
    const row = page.locator('.storage-vault-table-scroll tbody tr').first();
    return {
      page,
      name: row.locator('input[type=text]').first(),
      folder: row.locator('.local-folder-trigger')
    };
  };
  const first = await open();
  const second = await open();
  await expect(first.name).toHaveValue('Before');
  await first.page.evaluate(() => {
    Object.defineProperty(window, 'showDirectoryPicker', {
      value: async () => {
        await new Promise<void>((resolve) => {
          window.addEventListener('complete-picker', () => resolve(), { once: true });
          document.body.dataset.picker = 'waiting';
        });
        return (await navigator.storage.getDirectory()).getDirectoryHandle('ConcurrentFolder', {
          create: true
        });
      }
    });
  });
  await first.folder.click();
  await expect(first.page.locator('body')).toHaveAttribute('data-picker', 'waiting');
  await second.name.fill('After');
  await second.name.blur();
  const storedName = async () => (await readOptions(extensionPage))?.vaultRouter?.vaults[0]?.name;
  await expect.poll(storedName).toBe('After');
  await expect(first.name).toHaveValue('After');
  await first.page.evaluate(() => window.dispatchEvent(new Event('complete-picker')));
  // The first selection belonged to Before. Do not silently grant it to After.
  await expect(first.page.locator('[data-panel-id="storage"] .notice')).toHaveClass(/warning/);
  await expect(first.folder).not.toHaveClass(/is-selected/);
  await expect(first.name).toHaveValue('After');
  expect(await storedName()).toBe('After');
  await first.page.evaluate(() => delete document.body.dataset.picker);
  await first.folder.click();
  await expect(first.page.locator('body')).toHaveAttribute('data-picker', 'waiting');
  await first.page.evaluate(() => window.dispatchEvent(new Event('complete-picker')));
  await expect(first.folder).toContainText('ConcurrentFolder');
  const fresh = await open();
  await expect(fresh.folder).toContainText('ConcurrentFolder');
  await expect(fresh.name).toHaveValue('After');
  expect(await storedName()).toBe('After');
});

test('a blocked picker never promises an unconfigured REST fallback', async ({
  extensionPage,
  context
}) => {
  await extensionPage.evaluate(() => chrome.storage.sync.set({ language: 'en' }));
  const page = await context.newPage();
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showDirectoryPicker', {
      value: () => Promise.reject(new DOMException('Blocked', 'SecurityError'))
    });
  });
  await page.goto(new URL('/options/index.html', extensionPage.url()).href);
  await page.locator('[data-nav-panel="storage"]').click();
  await page.locator('.local-folder-trigger').first().click();
  const warning = page.locator('[data-panel-id="storage"] .notice');
  await expect(warning).toContainText('Install and enable');
  await expect(warning).not.toContainText('continues to use the REST API');
});

test('offers REST setup when a Chromium extension page has no directory picker', async ({
  extensionPage,
  context
}) => {
  await extensionPage.evaluate(() => chrome.storage.sync.set({ language: 'en' }));
  const page = await context.newPage();
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showDirectoryPicker', { value: undefined });
  });
  await page.goto(new URL('/options/index.html', extensionPage.url()).href);
  await page.locator('[data-nav-panel="storage"]').click();
  const panel = page.locator('[data-panel-id="storage"]');
  await expect(panel.locator('input[type="password"]').first()).toBeVisible();
  await expect(panel.locator('.local-folder-trigger')).toHaveCount(0);
  await expect(panel.locator('.option-support-note').first()).toContainText('Install and enable');
  await expect(panel.locator('.option-support-note a').first()).toHaveAttribute(
    'href',
    'https://github.com/coddingtonbear/obsidian-local-rest-api'
  );
});

test('saves and reconnects a local-folder-only vault after clearing its REST fields', async ({
  extensionPage,
  context
}) => {
  await extensionPage.evaluate(() => chrome.storage.sync.set({ language: 'en' }));
  const page = await context.newPage();
  // Replace only the picker with a native OPFS handle; binding, persistence,
  // permission queries and connection tests still run through production owners.
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showDirectoryPicker', {
      configurable: true,
      value: async () =>
        (await navigator.storage.getDirectory()).getDirectoryHandle('Local-only-vault', {
          create: true
        })
    });
  });
  await page.goto(new URL('/options/index.html', extensionPage.url()).href);
  await page.locator('[data-nav-panel="storage"]').click();
  const row = page.locator('.storage-vault-table-scroll tbody tr').first();
  await row.locator('.local-folder-trigger').click();
  await expect(row.locator('.local-folder-trigger')).toContainText('Local-only-vault');
  await expect(row.locator('.local-folder-trigger')).toHaveClass(/is-selected/);
  const textInputs = row.locator('input[type="text"]');
  await textInputs.nth(1).fill('');
  await textInputs.nth(2).fill('');
  await row.locator('input[type="password"]').fill('');
  await expect
    .poll(async () => (await readOptions(extensionPage))?.vaultRouter?.vaults[0]?.httpsUrl)
    .toBe('');
  await expect
    .poll(async () => (await readOptions(extensionPage))?.vaultRouter?.vaults[0]?.httpUrl)
    .toBe('');
  const saved = await readOptions(extensionPage);
  expect(saved?.vaultRouter?.vaults[0]).toMatchObject({ httpsUrl: '', httpUrl: '', apiKey: '' });

  await page.reload();
  await page.locator('[data-nav-panel="storage"]').click();
  await expect(row.locator('.local-folder-trigger')).toContainText('Local-only-vault');
  await expect(textInputs.nth(1)).toHaveValue('');
  await expect(textInputs.nth(2)).toHaveValue('');
  await page.locator('[data-action-id="storage:testConnection"]').click();
  const notice = page.locator('[data-panel-id="storage"] .notice');
  await expect(notice).toHaveClass(/success/);
  await expect(notice).toContainText('✅ Local Folder');
  await expect(notice).toContainText('— REST API (HTTPS)');
  await expect(notice).toContainText('— REST API (HTTP)');
  await expect(notice).not.toContainText('❌');
});

test('persists segmented selection and export choices and presents the v0.4.1 changelog', async ({
  extensionPage,
  context
}, testInfo) => {
  await extensionPage.evaluate(() => chrome.storage.sync.set({ language: 'zh-CN' }));
  const page = await context.newPage();
  await page.goto(new URL('/options/index.html', extensionPage.url()).href);
  await page.locator('[data-nav-panel="capture-behavior"]').click();
  const trigger = page.locator('.selection-trigger-inline > .chips');
  const exportChoices = page.locator('[data-panel-id="capture-behavior"] .chips').filter({
    has: page.locator('button[data-value="full"]')
  });
  await expect(trigger.locator('button')).toHaveText(['关闭', '直接', '辅助键']);
  await expect(exportChoices.locator('button')).toHaveText(['全文', '仅高亮']);
  await expect(page.locator('.selection-trigger-inline select')).toHaveCount(0);
  const fill = await trigger.evaluate(
    (element) => getComputedStyle(element, '::before').backgroundColor
  );

  for (const mode of ['direct', 'disabled', 'modifier']) {
    await trigger.locator(`[data-value="${mode}"]`).click();
    await expect(trigger.locator('[aria-pressed="true"]')).toHaveAttribute('data-value', mode);
    await expectCapsule(trigger, 3, fill);
    await expect
      .poll(async () => (await readOptions(extensionPage))?.fragmentClipper?.selectionTriggerMode)
      .toBe(mode);
    if (mode === 'modifier') await expect(page.locator('.modifier-key-choices')).toBeVisible();
    else await expect(page.locator('.modifier-key-choices')).toBeHidden();
  }
  await page.locator('.modifier-key-choices [data-value="shift"]').click();
  await expect(trigger.locator('[data-value="modifier"]')).toHaveAttribute('aria-pressed', 'true');
  for (const mode of ['full', 'highlights', 'full']) {
    const button = exportChoices.locator(`[data-value="${mode}"]`);
    await button.focus();
    await button.press('Space');
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await expectCapsule(exportChoices, 2, fill);
    await expect
      .poll(async () => (await readOptions(extensionPage))?.readingSession?.exportMode)
      .toBe(mode);
  }
  await page.reload();
  await page.locator('[data-nav-panel="capture-behavior"]').click();
  await expect(trigger.locator('[data-value="modifier"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.modifier-key-choices [data-value="shift"]')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(exportChoices.locator('[data-value="full"]')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  expect(await extensionPage.evaluate(() => chrome.runtime.getManifest().version)).toBe('0.4.1');
  await page.locator('[data-footer-panel="changelog"]').click();
  const latest = page.locator('.release-card').first();
  await expect(latest).toContainText('v0.4.1');
  await expect(latest).toContainText('2026-12-25');
  await expect(latest.locator('.release-summary')).toHaveText(
    '修复了用快捷键导出时可能遗漏最后一条批注的问题。'
  );
  await expect(latest.locator('li')).toHaveText([
    '在阅读或视频面板中修改批注后，可以直接导出，无需先按回车确认。',
    '连续编辑后刷新或关闭页面，重新打开草稿时能更可靠地恢复最近的修改。',
    '修复了导入或保存设置时，迟到的回复可能覆盖新修改的问题。'
  ]);
  const v040 = page.locator('.release-card').nth(1);
  await expect(v040).toContainText('v0.4.0');
  await expect(v040).toContainText('2026-12-14');
  await expect(v040.locator('.release-summary')).toHaveText(
    '在 Markdown 笔记本里编辑阅读和视频笔记。'
  );
  await expect(v040.locator('li')).toHaveText([
    '导出前可以直接编辑正文、修改批注和粘贴图片。',
    '在阅读和视频面板中切换摘录列表与笔记本，手写脚注保留原编号。',
    '重新打开草稿时，批注和截图恢复更可靠。同一秒的多条视频笔记也能分别保存。',
    '新增对 Brave、Opera、Vivaldi 和 Comet 桌面版的支持。'
  ]);
  const current = page.locator('.release-card').nth(2);
  await expect(current).toContainText('v0.3.5');
  await expect(current).toContainText('2026-11-01');
  await expect(current.locator('.release-summary')).toHaveText(
    'AI 对话保存更完整，图片也能一起带走。'
  );
  await expect(current.locator('li')).toHaveCount(5);
  await expect(current).toContainText('普通 Grok 对话保存');
  await expect(current).toContainText('同次保存中，相同文件只存一份');
  await expect(current).toContainText('消息遗漏或重复');
  await expect(current).toContainText('必要正文或图片缺失时明确报错');
  await expect(current).toContainText(
    '符合条件的视频保存可在重开后沿用原截图、时间和已确认附件续存'
  );
  await page.screenshot({ path: testInfo.outputPath('v041-changelog-zh-CN.png') });
  const v034 = page.locator('.release-card').nth(3);
  await expect(v034).toContainText('v0.3.4');
  await expect(v034).toContainText('2026-10-20');
  await expect(v034.locator('.release-summary')).toHaveText('新来的朋友你们好啊。');
  await expect(v034.locator('li')).toHaveCount(6);
  await expect(v034).toContainText('真实保存练习');
  await expect(v034).toContainText('保留已完成的附件');
  await expect(v034).toContainText('附件示例保持原文');
  await expect(v034).toContainText('完整备份仍保留全部设置');
  const v033 = page.locator('.release-card').nth(4);
  await expect(v033).toContainText('v0.3.3');
  await expect(v033).toContainText('2026-10-09');
  await expect(v033.locator('.release-summary')).toHaveText('好的产品不只是产品好');
  await expect(v033.locator('li')).toHaveCount(4);
  await expect(v033).toContainText('全新实操教程');
  await expect(v033).toContainText('20 个可选专题');
  await expect(v033).toContainText('AI 辅助快速配置');
  const v032 = page.locator('.release-card').nth(5);
  await expect(v032).toContainText('v0.3.2');
  await expect(v032).toContainText('2026-09-14');
  await expect(v032.locator('.release-summary')).toHaveText('怎么还有漏？？？');
  await expect(v032.locator('li')).toHaveCount(6);
  await expect(v032).toContainText('选中文字、计数与页面高亮及时同步显示');
  await expect(v032).toContainText('高亮残留或重新出现');
  await expect(v032).toContainText('配置仓库');
  await expect(v032).toContainText('调整面板宽高');
  await expect(v032).toContainText('悬停可查看完整内容');
  await expect(v032).toContainText('保留原有隐私选择');
  const v031 = page.locator('.release-card').nth(6);
  await expect(v031).toContainText('v0.3.1');
  await expect(v031.locator('.release-summary')).toHaveText('忘忘忘忘忘…忘记补了');
  await expect(v031.locator('li')).toHaveCount(4);
  await expect(v031).toContainText('笔记标题和文件名会同步更新');
  await expect(v031).toContainText('Microsoft Edge');
  await expect(v031).toContainText('按钮文字保持单行');
  const v030 = page.locator('.release-card').nth(7);
  await expect(v030).toContainText('v0.3.0');
  await expect(v030).toContainText('生活是创作的一部分，创作也是生活的一部分');
  await expect(v030.locator('li')).toHaveCount(8);
  await expect(v030).toContainText('避免结束清理重试重复导出');
  await expect(v030).toContainText('仅绑定本地目录');
  await expect(page.locator('.release-card')).toHaveCount(11);
});

test('persists an RTL interface language and restores LTR when switching back', async ({
  extensionPage,
  context
}) => {
  const page = await context.newPage();
  await page.goto(new URL('/options/index.html', extensionPage.url()).href);
  await page.locator('[data-nav-panel="overview"]').click();
  const select = page.locator('[data-panel-id="overview"] .interface-theme-grid select');
  await expect(select.locator('option')).toHaveCount(57);
  await select.selectOption('ar');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect
    .poll(() => page.evaluate(async () => (await chrome.storage.sync.get('language')).language))
    .toBe('ar');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(select).toHaveValue('ar');
  await select.selectOption('en-GB');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-GB');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await select.selectOption('ur');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('[data-panel-id="overview"] h1')).toHaveText('جائزہ');
  await select.selectOption('zh-HK');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await expect(page.locator('[data-panel-id="overview"] h1')).toHaveText('概覽');
  await select.selectOption('en-AU');
  await expect
    .poll(() => page.evaluate(async () => (await chrome.storage.sync.get('language')).language))
    .toBe('en-AU');
  await page.reload();
  await expect(select).toHaveValue('en-AU');
});

// Read the reviewed source labels independently of the extension's built locale and fallbacks.
const triggerLabels = z.object({
  fragmentSelectionTriggerModeDisabled: z.string().min(1),
  fragmentSelectionTriggerModeDirect: z.string().min(1),
  fragmentSelectionTriggerModeModifier: z.string().min(1)
});

test.describe(() => {
  // Each language owns its profile and screenshots. Keep both themes in the same context.
  if (process.env.npm_lifecycle_event === 'test:e2e:browser:architecture') {
    test.describe.configure({ mode: 'parallel' });
  }
  for (const language of RELEASE_LANGUAGE_ORDER) registerLanguageLayout(language);
});

function registerLanguageLayout(language: ReleaseLangCode) {
  test(`keeps segmented controls readable in both themes and on narrow screens (${language})`, async ({
    extensionPage,
    context
  }, testInfo) => {
    const source = new URL(
      `../../src/i18n/catalog/messages/${language}/runtime.json`,
      import.meta.url
    );
    const labels = triggerLabels.parse(JSON.parse(await readFile(source, 'utf8')));
    const direction = ['ar', 'fa', 'he', 'ur'].includes(language) ? 'rtl' : 'ltr';
    const page = await context.newPage();
    const root = page.locator('html');
    await extensionPage.evaluate((value) => chrome.storage.sync.set({ language: value }), language);
    await page.goto(new URL('/options/index.html', extensionPage.url()).href);
    await page.bringToFront();
    for (const theme of ['light', 'dark']) {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.locator('[data-nav-panel="overview"]').click();
      await expect(root).toHaveAttribute('lang', language);
      await expect(root).toHaveAttribute('dir', direction);
      await expect(page.locator('.interface-theme-grid select')).toHaveValue(language);
      const themeButton = page.locator(`.interface-theme-grid .chips [data-value="${theme}"]`);
      await themeButton.click();
      await expect(themeButton).toHaveAttribute('aria-pressed', 'true');
      await expect(root).toHaveAttribute('data-theme', theme);
      await expect(root).toHaveCSS('color-scheme', theme);
      const themeControl = page.locator('.interface-theme-grid .segmented-control');
      const fill = await themeControl.evaluate(
        (element) => getComputedStyle(element, '::before').backgroundColor
      );
      await expectCapsule(themeControl, 3, fill);
      await page.locator('[data-nav-panel="capture-behavior"]').click();
      const panel = page.locator('[data-panel-id="capture-behavior"]');
      const trigger = panel.locator('.selection-trigger-inline > .chips');
      await expect(trigger).toHaveCSS('direction', direction);
      await expect(trigger.locator('button:visible')).toHaveText(
        [
          labels.fragmentSelectionTriggerModeDisabled,
          labels.fragmentSelectionTriggerModeDirect,
          labels.fragmentSelectionTriggerModeModifier
        ],
        { useInnerText: true }
      );
      for (const width of [1280, 1100, 800, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(trigger.locator('button')).toHaveCount(3);
        const overflow = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLButtonElement>('.segmented-control button')]
            .map((button) => {
              const box = button.getBoundingClientRect();
              const group = button.parentElement?.getBoundingClientRect();
              return {
                text: button.textContent,
                singleLine: getComputedStyle(button).whiteSpace === 'nowrap',
                height: box.height,
                inside: !!group && box.left >= group.left && box.right <= group.right + 1,
                inViewport: box.left >= 0 && box.right <= window.innerWidth + 1,
                unclipped: button.scrollWidth <= button.clientWidth
              };
            })
            .filter(
              (item) =>
                !item.singleLine ||
                item.height > 28 ||
                !item.inside ||
                !item.inViewport ||
                !item.unclipped
            )
        );
        expect(overflow, `${language}, ${theme}, ${width}px`).toEqual([]);
        await expectCapsule(trigger, 3, fill);
        await expectCapsule(
          panel.locator('.chips').filter({ has: page.locator('button[data-value="full"]') }),
          2,
          fill
        );
        await expectCapsule(panel.locator('.highlight-theme-control'), 5, fill);
        await expectCapsule(themeControl, 3, fill);
        await expectCapsule(panel.locator('.modifier-key-choices .segmented-control'), 3, fill);
        const colors = panel.locator('.highlight-theme-control button');
        for (let index = 0; index < 5; index++) {
          const color = colors.nth(index);
          await expect(color).toHaveAccessibleName(await color.innerText());
        }
        if (width === 1280 || width === 390) {
          await panel
            .locator('.card')
            .first()
            .screenshot({
              path: testInfo.outputPath(`${language}-${theme}-${width}-reading.png`)
            });
          await panel.locator('.selection-trigger-inline').screenshot({
            path: testInfo.outputPath(`${language}-${theme}-${width}-trigger.png`)
          });
        }
      }
    }
  });
}

test('keeps resource modal focus frames neutral', async ({ extensionPage, context }) => {
  const page = await context.newPage();
  await page.goto(new URL('/options/index.html', extensionPage.url()).href);
  for (const resource of ['changelog', 'support', 'suggestions', 'contact']) {
    await page.locator(`[data-footer-panel="${resource}"]`).click();
    const dialog = page.locator('.resource-modal-overlay > .resource-modal');
    await expect(dialog).toBeFocused();
    console.log(
      resource,
      await dialog.evaluate((element) => ({
        outline: getComputedStyle(element).outline,
        border: getComputedStyle(element).borderColor
      }))
    );
    await expect(dialog).toHaveCSS('outline-style', 'none');
    await page.locator('.resource-modal-overlay').click({ position: { x: 4, y: 4 } });
    await expect(dialog).toHaveCount(0);
  }
});

test('animates stable compact trigger, modifier and highlight capsules', async ({
  extensionPage,
  context
}, testInfo) => {
  await extensionPage.evaluate(() => chrome.storage.sync.set({ language: 'zh-CN' }));
  const page = await context.newPage();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(new URL('/options/index.html', extensionPage.url()).href);
  await page.locator('[data-nav-panel="capture-behavior"]').click();
  const trigger = page.locator('.selection-trigger-inline > .segmented-control');
  const original = await trigger.elementHandle();
  if (!original) throw new Error('Missing trigger control');
  async function transition(group: Locator, value: string) {
    const result = await group.evaluate(async (element, nextValue) => {
      const before = getComputedStyle(element, '::before').transform;
      const button = [...element.querySelectorAll<HTMLButtonElement>('button')].find(
        (item) => item.dataset.value === nextValue
      );
      if (!button) throw new Error('Missing segment');
      button.click();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      getComputedStyle(element, '::before').getPropertyValue('transform');
      return {
        connected: element.isConnected,
        before,
        transitions: element
          .getAnimations({ subtree: true })
          .filter((animation) => animation instanceof CSSTransition).length
      };
    }, value);
    expect(result.connected).toBe(true);
    expect(result.transitions).toBeGreaterThan(0);
    await expect(group.locator(`[data-value="${value}"]`)).toHaveAttribute('aria-pressed', 'true');
    await expect
      .poll(() => group.evaluate((element) => element.getAnimations({ subtree: true }).length))
      .toBe(0);
  }
  await transition(trigger, 'direct');
  await transition(trigger, 'modifier');
  await expect(page.locator('.modifier-key-choices')).toBeVisible();
  const modifier = page.locator('.modifier-key-choices .segmented-control');
  await expect(modifier.locator('button')).toHaveCount(3);
  await transition(modifier, 'alt');
  await transition(modifier, 'shift');
  const highlight = page.locator('.highlight-theme-control');
  await expect(highlight.locator('button')).toHaveCount(5);
  await expect(highlight.locator('[data-value="gradient"]')).toHaveText('渐变蓝紫');
  await transition(highlight, 'purple');
  await transition(highlight, 'gradient');
  const caption = page.locator('.segmented-field .segment-caption');
  for (const value of ['neonYellow', 'neonGreen', 'neonOrange', 'gradient']) {
    const button = highlight.locator(`[data-value="${value}"]`);
    await button.focus();
    await button.press('Space');
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await expect(caption).toHaveText(await button.innerText());
    await expect
      .poll(async () => (await readOptions(extensionPage))?.readingSession?.highlightTheme)
      .toBe(value);
  }
  await transition(trigger, 'direct');
  await expect
    .poll(async () => (await readOptions(extensionPage))?.fragmentClipper?.selectionTriggerMode)
    .toBe('direct');
  expect(await original.evaluate((element) => element.isConnected)).toBe(true);
  await transition(trigger, 'modifier');
  const compact = await page.evaluate(() => {
    const toggle = document.querySelector<HTMLElement>('.switch');
    if (!toggle) throw new Error('Missing toggle reference');
    const reference = toggle.getBoundingClientRect().height;
    return [...document.querySelectorAll<HTMLElement>('.segmented-control')]
      .filter((element) => element.getBoundingClientRect().height > 0)
      .map((element) => ({
        height: element.getBoundingClientRect().height,
        font: Number.parseFloat(
          getComputedStyle(element.querySelector('button') ?? element).fontSize
        ),
        reference
      }));
  });
  expect(compact.length).toBeGreaterThanOrEqual(5);
  for (const dimensions of compact) {
    expect(dimensions.height).toBeLessThanOrEqual(dimensions.reference + 4);
    expect(dimensions.font).toBeLessThanOrEqual(13);
  }
  await trigger.screenshot({ path: testInfo.outputPath('compact-trigger.png') });
  await modifier.screenshot({ path: testInfo.outputPath('compact-modifiers.png') });
  await highlight.screenshot({ path: testInfo.outputPath('compact-highlight-colors.png') });
  await page.locator('[data-footer-panel="changelog"]').click();
  await expect(page.locator('.release-card').first().locator('.release-summary')).toHaveText(
    '修复了用快捷键导出时可能遗漏最后一条批注的问题。'
  );
});
