import { expect, test, type Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { electron, disposeApplication, focusApplication } from '../test/support/electron/electron-app';
import { nativeInput } from '../test/support/electron/native-input';

// Exploration only: who gets Ctrl+F when a source editor is in the left group and a draft's
// rendered preview is in the right group. PROBE_OUT = output folder for screenshots.
const out = process.env.PROBE_OUT!;
test('find focus probe', async () => {
  test.setTimeout(300_000);
  await mkdir(out, { recursive: true });
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-find-focus-'));
  const left = path.join(root, 'left.md');
  await writeFile(left, `# Left\n\n${Array.from({ length: 30 }, (_, i) => `Left paragraph ${i} with the word needle in it.`).join('\n\n')}\n`);
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const app = await electron.launch({ args: ['.', left], env: { ...env, XDG_CONFIG_HOME: path.join(root, 'config') } });
  const page = await app.firstWindow();
  const note = (label: string, value: unknown) => console.log(`== ${label} ${JSON.stringify(value)}`.slice(0, 3000));
  const menu = (id: string) => app.evaluate(({ Menu }, id) => Menu.getApplicationMenu()!.getMenuItemById(id)!.click(), id);
  const state = async (label: string) => {
    const main = await app.evaluate(({ webContents, BrowserWindow }) => {
      const name = (url: string) => url.includes('browser-find-overlay') ? 'FIND-OVERLAY' : url.startsWith('marktex-preview:') ? `preview:${url.slice(-12)}` : url.startsWith('file:') ? 'shell' : url.slice(0, 40);
      const focused = webContents.getFocusedWebContents();
      const window = BrowserWindow.getAllWindows()[0];
      const views = window.contentView.children.filter(view => view.getVisible()).map(view => {
        const bounds = view.getBounds(); return `${'webContents' in view ? name((view as Electron.WebContentsView).webContents.getURL()) : 'view'}@${bounds.x},${bounds.y} ${bounds.width}x${bounds.height}`; });
      return { focused: focused ? name(focused.getURL()) : null, views };
    });
    const shell = await page.evaluate(() => {
      const describe = (el: Element | null) => el ? `${el.localName}${el.id ? '#' + el.id : ''}.${String((el as HTMLElement).className).slice(0, 60)}[${el.getAttribute('aria-label') ?? ''}]` : null;
      const groups = [...document.querySelectorAll('.editor-group')].map(group => ({
        focused: group.classList.contains('focused'), tab: group.querySelector('.document-tab[aria-selected="true"] .tab-name')?.textContent,
        monacoFind: !!group.querySelector('.find-widget.visible'),
      }));
      const visible = (el: Element) => { const box = el.getBoundingClientRect(); return box.width > 0 && box.height > 0; };
      const finds = [...document.querySelectorAll('[role="search"], input[type="search"], .find-widget.visible, [class*="find"]')].filter(visible)
        .map(el => `${el.localName}.${String((el as HTMLElement).className).slice(0, 50)}`).slice(0, 8);
      return { active: describe(document.activeElement), findOpen: document.querySelector<HTMLElement>('[data-find-open]')?.dataset.findOpen, groups, finds };
    });
    note(label, { main, shell });
    await promisify(execFile)('import', ['-window', 'root', path.join(out, `${label.replace(/[^a-z0-9]+/gi, '-')}.png`)]);
  };
  const point = async (box: { x: number; y: number; width: number; height: number }, fx = .5, fy = .5) => app.evaluate(({ BrowserWindow }, p) => {
    const owner = BrowserWindow.getAllWindows()[0], bounds = owner.getContentBounds(), zoom = owner.webContents.getZoomFactor();
    return { x: bounds.x + p.x * zoom, y: bounds.y + p.y * zoom };
  }, { x: box.x + box.width * fx, y: box.y + box.height * fy });
  const click = async (page: Page, selector: string, index: number, fx = .5, fy = .5) => {
    const box = (await page.locator(selector).nth(index).boundingBox())!;
    await nativeInput({ click: await point(box, fx, fy) });
    await page.waitForTimeout(500);
  };
  const find = async () => { await nativeInput({ chord: ['Control_L', 'f'] }); await page.waitForTimeout(900); };
  const escape = async () => { await nativeInput({ keys: ['Escape'] }); await page.waitForTimeout(900); };
  try {
    await focusApplication(app);
    await expect(page.getByRole('tab', { name: /left\.md/ })).toBeVisible();
    await page.waitForTimeout(1500);
    await menu('menu-toggle-surface');
    await expect(page.locator('.monaco-editor').first()).toBeVisible();
    await menu('menu-new-document');
    await expect(page.locator('.tab-name')).toHaveText(['left.md', 'Untitled.md']);
    await page.waitForTimeout(800);
    await page.keyboard.insertText(`# Draft\n\n${Array.from({ length: 12 }, (_, i) => `Draft paragraph ${i} holds a needle too.`).join('\n\n')}\n`);
    await page.waitForTimeout(500);
    // Move the draft into a group of its own on the right.
    const tab = page.locator('.document-tab').filter({ hasText: 'Untitled.md' });
    const data = await page.evaluateHandle(() => new DataTransfer());
    await tab.dispatchEvent('dragstart', { dataTransfer: data });
    const body = page.locator('.group-body').first(), box = (await body.boundingBox())!;
    const target = { clientX: box.x + box.width * .98, clientY: box.y + box.height * .5, dataTransfer: data };
    await body.dispatchEvent('dragover', target); await body.dispatchEvent('drop', target); await data.dispose();
    await expect(page.locator('.editor-group')).toHaveCount(2);
    await page.waitForTimeout(800);
    await state('0 split');
    // The draft becomes a rendered preview: click its editor, then Escape.
    await click(page, '.group-body', 1); await escape();
    await page.waitForTimeout(1200);
    await state('1 draft rendered by Escape');
    await find(); await state('2 find right after Escape'); await escape(); await state('2b after closing');
    // The reported order: work in the left editor, then go to the draft and search.
    await click(page, '.group-body', 0, .4, .5); await state('3 clicked left editor');
    await click(page, '.group-body', 1, .5, .5); await state('4 clicked right preview');
    await find(); await state('5 find in right preview');
    await escape(); await state('5b after Escape');
    // Again, to see whether a second visit behaves like the first.
    await click(page, '.group-body', 0, .4, .5); await state('6 clicked left editor again');
    await click(page, '.group-body', 1, .5, .6); await state('7 clicked right preview again');
    await find(); await state('8 find in right preview again');
    await escape(); await state('8b closed');
    // The left group becomes the active one without the window system moving the keyboard: what a
    // focus event inside the shell does while a native preview holds the keyboard.
    await page.evaluate(() => document.querySelector('.editor-group .group-body')!.dispatchEvent(new FocusEvent('focusin', { bubbles: true })));
    await page.waitForTimeout(700);
    await state('9 left group activated by a shell focus event, keyboard still in the preview');
    await find(); await state('10 find in the preview that holds the keyboard');
    await nativeInput({ text: 'zz' }); await page.waitForTimeout(500);
    const leftText = () => page.evaluate(() => [...document.querySelectorAll('.editor-group')][0].querySelector('.monaco-editor .view-lines')?.textContent?.slice(0, 120));
    note('left editor text', await leftText());
    await state('11 after typing zz');
    await escape(); await escape(); await state('12 closed again');
    // Escape pressed in the preview is forwarded to the shell, which then holds the keyboard.
    await click(page, '.group-body', 0, .4, .5); await state('13 clicked left editor');
    await click(page, '.group-body', 1, .5, .5); await state('14 clicked right preview');
    await escape(); await state('15 Escape in the preview');
    await nativeInput({ text: 'qq' }); await page.waitForTimeout(500);
    note('left editor text after qq', await leftText());
    await state('16 after typing qq');
    await click(page, '.group-body', 0, .4, .5); await state('17 clicked left editor once more');
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});
