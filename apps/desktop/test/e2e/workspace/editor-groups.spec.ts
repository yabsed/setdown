import { electron } from '../../support/electron/electron-app';
import { expect, test, type Page, type Locator } from '@playwright/test';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { WebContentsView } from 'electron';
import type { MarkTexApi } from '../../../src/protocol/desktop-api';
import { dragTerminal } from '../../support/terminal/terminal-drag';
import { disposeApplication, focusApplication } from '../../support/electron/electron-app';
import { openApplicationMenu } from '../../support/electron/application-menu';
import { nativeInput } from '../../support/electron/native-input';
import { findOverlay, findOverlayVisible } from '../../support/browser/browser-fixture';

async function open(page: Page, file: string) {
  await page.evaluate(file => (window as unknown as { marktex: MarkTexApi }).marktex.openLink(`marktex-resource://file${file}`), file);
  await expect(page.getByRole('tab', { name: new RegExp(path.basename(file).replaceAll('.', '\\.')) })).toHaveAttribute('aria-selected', 'true');
}
async function drop(page: Page, name: string, groupIndex: number, side: 'right' | 'down' | 'strip') {
  const tab = page.locator('.document-tab').filter({ hasText: name });
  const data = await page.evaluateHandle(() => new DataTransfer());
  await tab.dispatchEvent('dragstart', { dataTransfer: data });
  const body = page.locator(side === 'strip' ? '.tab-strip' : '.group-body').nth(groupIndex);
  const box = (await body.boundingBox())!;
  const point = { clientX: box.x + box.width * (side === 'right' ? .98 : .5),
    clientY: box.y + box.height * (side === 'down' ? .98 : .5), dataTransfer: data };
  await body.dispatchEvent('dragover', point);
  await expect(page.locator(side === 'strip' ? '.tab-drop-indicator' : '.group-drop-overlay')).toBeVisible();
  await body.dispatchEvent('drop', point);
  await data.dispose();
}

test('wheel scrolls without selection; nested groups retain live native readers and collapse on close', async () => {
  test.setTimeout(90_000);
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-editor-groups-'));
  const first = path.join(root, 'first.md'), second = path.join(root, 'second.md'), third = path.join(root, 'third.md');
  await writeFile(first, '# First reader\n\nKeep this visible.\n');
  await writeFile(second, '# Second reader\n\nIndependent native reader.\n');
  await writeFile(third, '# Third reader\n\nOpen directly in the drop target.\n');
  const image = path.join(root, 'picture.png');
  await copyFile(path.resolve('../../docs/assets/image2.png'), image);
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const app = await electron.launch({ args: ['.', first], env: { ...env, XDG_CONFIG_HOME: path.join(root, 'config') } });
  const page = await app.firstWindow();
  await focusApplication(app);
  const visibleReaders = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children
    .filter(view => view.getVisible()).length);
  try {
    await expect.poll(visibleReaders).toBe(1);
    await open(page, second);
    await expect.poll(visibleReaders).toBe(1);
    await drop(page, 'second.md', 0, 'right');
    await expect(page.locator('.editor-group')).toHaveCount(2);
    await expect.poll(visibleReaders).toBe(2);
    await expect.poll(() => app.evaluate(async ({ BrowserWindow }) => Promise.all(
      BrowserWindow.getAllWindows()[0].contentView.children.filter(view => view.getVisible())
        .map(view => (view as WebContentsView).webContents.executeJavaScript('document.body.innerText')),
    ))).toEqual(expect.arrayContaining([expect.stringContaining('First reader'), expect.stringContaining('Second reader')]));
    await page.evaluate(folder => window.marktex.restoreProjectFolder(folder), root);

    // A terminal group must never be covered by either native reader, including
    // during BrowserWindow resizing and background-view bounds updates.
    await page.locator('.new-terminal-tab-button').nth(1).click();
    const terminal = page.getByRole('region', { name: 'Terminal', exact: true });
    await expect(terminal).toBeVisible();
    const terminalId = await page.locator('.document-tab[aria-selected="true"]').last().getAttribute('data-tab-id');
    await dragTerminal(page, page.locator(`[data-tab-id="${terminalId}"]`), page.locator('.group-body').nth(1), 'down');
    await expect(page.locator('.editor-group')).toHaveCount(3);
    await expect.poll(visibleReaders).toBe(2);
    const nativeLayoutMatches = async () => {
      const bodies = await page.locator('.editor-group:not([data-tab-kind="terminal"]) .group-body').evaluateAll(nodes => nodes.map(node => {
        const box = node.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height };
      }).sort((a, b) => a.x - b.x || a.y - b.y));
      const native = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children
        .filter(view => view.getVisible()).map(view => view.getBounds())
        .sort((a, b) => a.x - b.x || a.y - b.y));
      const panel = await terminal.boundingBox();
      return !!panel && bodies.length === native.length && bodies.every((body, index) => {
        const view = native[index];
        return Math.abs(body.x - view.x) <= 1 && Math.abs(body.y - view.y) <= 1
          && Math.abs(body.width - view.width) <= 1 && Math.abs(body.height - view.height) <= 1
          && (view.x + view.width <= panel.x + 1 || view.y + view.height <= panel.y + 1);
      });
    };
    await expect.poll(nativeLayoutMatches).toBe(true);
    const terminalTop = (await terminal.boundingBox())!.y;
    const liveResizeSamples = await app.evaluate(async ({ BrowserWindow }) => {
      const owner = BrowserWindow.getAllWindows()[0];
      const [startWidth, height] = owner.getSize();
      const samples: Array<Array<{ x: number; y: number; width: number; height: number }>> = [];
      const sample = () => samples.push(owner.contentView.children.filter(view => view.getVisible())
        .map(view => view.getBounds()).sort((a, b) => a.x - b.x || a.y - b.y));
      owner.on('resize', sample);
      for (const width of [startWidth + 180, startWidth - 140, startWidth + 60]) {
        owner.setSize(width, height);
        await new Promise(resolve => setTimeout(resolve, 80));
      }
      owner.off('resize', sample);
      return samples;
    });
    expect(liveResizeSamples.length).toBeGreaterThan(0);
    for (const sample of liveResizeSamples) {
      expect(sample).toHaveLength(2);
      expect(sample[0].x + sample[0].width).toBeLessThanOrEqual(sample[1].x + 1);
      expect(sample[1].y + sample[1].height).toBeLessThanOrEqual(terminalTop + 1);
    }
    for (const [width, height] of [[980, 720], [1220, 840], [1080, 760]]) {
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(size[0], size[1]), [width, height]);
      await expect.poll(nativeLayoutMatches).toBe(true);
      await expect.poll(visibleReaders).toBe(2);
    }
    await page.locator(`[data-tab-id="${terminalId}"]`).getByTitle('Close tab', { exact: true }).click();
    await expect(terminal).toBeHidden();

    // Opening a project file by dropping it in group 2 must never first paint a
    // tab in the focused/default group and move it on the next task.
    await page.evaluate(() => {
      const observed: string[] = [];
      const record = () => document.querySelectorAll<HTMLElement>('.editor-group').forEach(group => {
        if ([...group.querySelectorAll('.tab-name')].some(tab => tab.textContent === 'third.md')) {
          const id = group.dataset.groupId ?? '';
          if (observed.at(-1) !== id) observed.push(id);
        }
      });
      new MutationObserver(record).observe(document.querySelector('.editor-area')!, { subtree: true, childList: true, characterData: true });
      (window as typeof window & { __thirdTabGroups?: string[] }).__thirdTabGroups = observed;
    });
    const targetGroupId = await page.locator('.editor-group').nth(1).getAttribute('data-group-id');
    const targetBody = page.locator('.group-body').nth(1);
    const targetBox = (await targetBody.boundingBox())!;
    const fileTransfer = await page.evaluateHandle(file => {
      const transfer = new DataTransfer(); transfer.setData('application/x-setdown-project-file', file); return transfer;
    }, third);
    const filePoint = { clientX: targetBox.x + targetBox.width / 2, clientY: targetBox.y + targetBox.height * .55,
      dataTransfer: fileTransfer };
    await targetBody.dispatchEvent('dragover', filePoint);
    await targetBody.dispatchEvent('drop', filePoint);
    await expect(page.getByRole('tab', { name: /third\.md/ })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.editor-group')).toHaveCount(3);
    const openedGroup = page.locator('.editor-group').filter({ has: page.getByRole('tab', { name: /third\.md/ }) });
    const openedGroupId = await openedGroup.getAttribute('data-group-id');
    expect(openedGroupId).not.toBe(targetGroupId);
    await expect.poll(() => page.evaluate(() =>
      (window as typeof window & { __thirdTabGroups?: string[] }).__thirdTabGroups ?? [])).toEqual([openedGroupId]);
    const openedBounds = (await openedGroup.boundingBox())!;
    const retainedBounds = (await page.locator(`.editor-group[data-group-id="${targetGroupId}"]`).boundingBox())!;
    expect(openedBounds.x).toBeCloseTo(retainedBounds.x, 0);
    expect(openedBounds.width).toBeCloseTo(retainedBounds.width, 0);
    expect(openedBounds.y).toBeGreaterThan(retainedBounds.y);
    await page.getByRole('tab', { name: /third\.md/ }).getByTitle('Close tab', { exact: true }).click();
    await expect(page.locator('.editor-group')).toHaveCount(2);
    await fileTransfer.dispose();

    // DOM menus cover native readers only after every visible group has a
    // painted replacement, so neither the focused nor background group blanks.
    await openApplicationMenu(page, 'View');
    await expect(page.locator('.preview-frames[data-frozen="true"]')).toBeVisible();
    await expect(page.locator('.group-body[data-native-preview-frozen="true"]')).toHaveCount(1);
    expect(await page.locator('.group-body[data-native-preview-frozen="true"]').evaluate(node =>
      getComputedStyle(node).backgroundImage)).not.toBe('none');
    await page.keyboard.press('Escape');
    await expect(page.locator('.group-body[data-native-preview-frozen="true"]')).toHaveCount(0);
    await expect.poll(visibleReaders).toBe(2);
    await open(page, image);
    await drop(page, 'picture.png', 1, 'down');
    await expect(page.locator('.editor-group')).toHaveCount(3);
    await expect.poll(visibleReaders).toBe(2);
    await expect(page.getByRole('region', { name: 'Image reader', exact: true })).toBeVisible();
    const boxes = await page.locator('.editor-group').evaluateAll(nodes => nodes.map(node => {
      const box = node.getBoundingClientRect(); return { x: box.x, y: box.y, width: box.width, height: box.height };
    }));
    expect(boxes[0].width).toBeCloseTo(boxes[1].width, 0);
    expect(boxes[0].height).toBeCloseTo(boxes[1].height * 2, 0);
    expect(boxes[2].y).toBeGreaterThan(boxes[1].y);
    const imageBounds = (await page.getByRole('region', { name: 'Image reader', exact: true }).boundingBox())!;
    const imageBody = (await page.locator('.group-body').nth(2).boundingBox())!;
    expect(imageBounds.x).toBeCloseTo(imageBody.x, 0);
    expect(imageBounds.y).toBeCloseTo(imageBody.y, 0);
    expect(imageBounds.width).toBeCloseTo(imageBody.width, 0);
    expect(imageBounds.height).toBeCloseTo(imageBody.height, 0);
    await page.screenshot({ path: 'test-results/editor-groups.png' });
    const sash = page.locator('.group-sash.vertical');
    // Grab the vertical boundary away from its intersection with the horizontal sash.
    const sashBox = (await sash.boundingBox())!;
    const nativeWidths = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children
      .filter(view => view.getVisible()).map(view => view.getBounds()).sort((a, b) => a.x - b.x).map(box => box.width));
    const widthsBeforeResize = await nativeWidths();
    await page.mouse.move(sashBox.x + sashBox.width / 2, sashBox.y + sashBox.height * .3);
    await page.mouse.down();
    await expect(page.locator('.group-body[data-native-preview-frozen="true"]')).toHaveCount(0);
    await page.mouse.move(sashBox.x + 75, sashBox.y + sashBox.height * .3);
    // The live native readers follow the boundary before pointer-up. A stretched
    // capture cannot satisfy this because its WebContentsView keeps the old box.
    await expect.poll(async () => (await nativeWidths())[0]).toBeGreaterThan(widthsBeforeResize[0] + 30);
    await expect.poll(visibleReaders).toBe(2);
    await page.mouse.up();
    await expect(page.locator('.group-body[data-native-preview-frozen="true"]')).toHaveCount(0);
    await expect.poll(async () => (await page.locator('.editor-group').first().boundingBox())!.width).toBeGreaterThan(boxes[0].width + 30);
    await expect.poll(visibleReaders).toBe(2);
    await sash.dblclick({ position: { x: 2, y: 10 } });
    // Focusing the left source must leave the right reader and image in place.
    await page.locator('.document-tab').filter({ hasText: 'first.md' }).click();
    await page.getByRole('button', { name: 'Switch to Editor', exact: true }).click();
    await expect(page.locator('.shell')).toHaveAttribute('data-surface', 'editor');
    await expect.poll(visibleReaders).toBe(1);
    await page.locator('.document-tab').filter({ hasText: 'second.md' }).click();
    await page.getByRole('button', { name: 'Switch to Editor', exact: true }).click();
    await expect.poll(() => page.locator('.monaco-editor:visible').count()).toBe(2);
    await page.screenshot({ path: 'test-results/editor-groups-source.png' });
    // Clicking an unfocused editor must retain keyboard focus after reparenting.
    await page.locator('.group-editor-host .monaco-editor:visible').click();
    await expect(page.locator('.editor-group.focused .tab-name')).toHaveText('first.md');
    await page.keyboard.press('Control+End'); await page.keyboard.type('Direct group edit');
    await expect(page.locator('.focused-content .view-lines')).toContainText('Direct group edit');
    await page.keyboard.press('Control+z');
    await page.locator('.document-tab').filter({ hasText: 'second.md' }).click();
    // Model changes and Undo survive group focus and moving a tab back.
    await page.locator('.focused-content .monaco-editor').click();
    await page.keyboard.press('Control+End'); await page.keyboard.type('\nSecond edit');
    await page.locator('.document-tab').filter({ hasText: 'first.md' }).click();
    await page.locator('.document-tab').filter({ hasText: 'second.md' }).click();
    await page.locator('.focused-content .monaco-editor').click();
    await expect(page.locator('.focused-content .view-lines')).toContainText('Second edit');
    await page.keyboard.press('Control+z');
    await expect(page.locator('.focused-content .view-lines')).not.toContainText('Second edit');
    await page.locator('.document-tab').filter({ hasText: 'picture.png' }).getByTitle('Close tab', { exact: true }).click();
    await expect(page.locator('.editor-group')).toHaveCount(2);
    await drop(page, 'second.md', 0, 'strip');
    await expect(page.locator('.editor-group')).toHaveCount(1);
    // Fill a strip beyond its viewport; vertical wheel changes scrollLeft only. The strip's row is what scrolls.
    for (let i = 0; i < 14; i++) {
      const file = path.join(root, `document-${i}.txt`); await writeFile(file, `Document ${i}`); await open(page, file);
    }
    const list = page.locator('.tab-row');
    const selected = await page.locator('.document-tab[aria-selected="true"]').getAttribute('data-tab-id');
    await list.evaluate(node => { node.scrollLeft = 0; });
    await list.hover(); await page.mouse.wheel(0, 500);
    await expect.poll(() => list.evaluate(node => node.scrollLeft)).toBeGreaterThan(0);
    expect(await page.locator('.document-tab[aria-selected="true"]').getAttribute('data-tab-id')).toBe(selected);
    await page.mouse.wheel(0, -2000);
    await expect.poll(() => list.evaluate(node => node.scrollLeft)).toBe(0);
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('editing another visible source group preserves scroll and the newly clicked caret', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-group-focus-'));
  const first = path.join(root, 'first.cpp'), second = path.join(root, 'second.cpp');
  const source = (name: string) => Array.from({ length: 500 }, (_, i) => `// ${name} line ${i + 1}`).join('\n');
  await writeFile(first, source('first')); await writeFile(second, source('second'));
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const app = await electron.launch({ args: ['.', first], env: { ...env, XDG_CONFIG_HOME: path.join(root, 'config') } });
  const page = await app.firstWindow();
  const snapshot = (editor: Locator) => editor.evaluate(node => {
    const box = node.getBoundingClientRect();
    const lines = [...node.querySelectorAll<HTMLElement>('.line-numbers')]
      .map(line => ({ line: Number(line.textContent), y: line.getBoundingClientRect().y - box.y }))
      .filter(line => line.y >= 0 && line.y < box.height).sort((a, b) => a.y - b.y);
    return { firstLine: lines[0]?.line, offset: lines[0]?.y,
      cursor: Number(node.querySelector('.active-line-number')?.textContent) };
  });
  const scrollUp = async (editor: Locator, steps: number) => {
    await editor.locator('.monaco-editor').hover();
    // Chromium's native wheel input is normalized by Monaco into wheel steps.
    for (let i = 0; i < steps; i++) await page.mouse.wheel(0, -120);
    await editor.evaluate(() => new Promise<void>(resolve => {
      let frames = 12;
      const settle = () => { if (--frames === 0) resolve(); else requestAnimationFrame(settle); };
      requestAnimationFrame(settle);
    }));
  };
  const clickLine = async (editor: Locator) => {
    const target = await editor.evaluate(node => {
      const box = node.getBoundingClientRect();
      const line = [...node.querySelectorAll<HTMLElement>('.line-numbers')]
        .find(line => {
          const y = line.getBoundingClientRect().y;
          return y > box.y + box.height * .6 && y < box.y + box.height * .7;
        })!;
      const rect = line.getBoundingClientRect();
      return { line: Number(line.textContent), x: box.x + 130, y: rect.y + rect.height / 2 };
    });
    await page.mouse.click(target.x, target.y);
    return target.line;
  };
  try {
    await focusApplication(app);
    await expect(page.getByRole('textbox', { name: 'Editor content' })).toBeVisible();
    await open(page, second); await drop(page, 'second.cpp', 0, 'right');
    await expect(page.locator('.monaco-editor:visible')).toHaveCount(2);
    await page.locator('.focused-content .group-monaco-instance').evaluate(node => { node.dataset.testEditor = 'second'; });
    const secondEditor = page.locator('[data-test-editor="second"]');
    await secondEditor.getByRole('textbox', { name: 'Editor content' }).press('Control+End');
    await page.keyboard.type(' SECOND_EDIT');
    await expect(secondEditor.locator('.view-lines')).toContainText('SECOND_EDIT');
    await page.getByRole('tab', { name: /first\.cpp/ }).click();
    await page.locator('.focused-content .group-monaco-instance').evaluate(node => { node.dataset.testEditor = 'first'; });
    const firstEditor = page.locator('[data-test-editor="first"]');
    await firstEditor.getByRole('textbox', { name: 'Editor content' }).press('Control+End');
    await page.keyboard.type(' FIRST_EDIT');
    await expect(firstEditor.locator('.view-lines')).toContainText('FIRST_EDIT');

    // Scrolling a still-visible background group changes its live viewport,
    // while its saved deactivation position still points at the end of the file.
    await scrollUp(secondEditor, 60);
    await expect.poll(async () => (await snapshot(secondEditor)).firstLine).toBeLessThan(400);
    const beforeFirst = await snapshot(firstEditor), beforeSecond = await snapshot(secondEditor);
    const clickedSecond = await clickLine(secondEditor);

    await expect(page.locator('.editor-group.focused .tab-name')).toHaveText('second.cpp');
    await expect.poll(() => snapshot(secondEditor)).toEqual({ ...beforeSecond, cursor: clickedSecond });
    expect(await snapshot(firstEditor)).toEqual(beforeFirst);
    await page.keyboard.type(' CLICKED_SECOND');
    await expect(secondEditor.locator('.view-lines')).toContainText('CLICKED_SECOND');

    // Repeat in the other direction after editing; a group focus change must
    // preserve both viewports and put input on the line the user just clicked.
    await scrollUp(firstEditor, 40);
    await expect.poll(async () => (await snapshot(firstEditor)).firstLine).toBeLessThan(450);
    const firstScrolled = await snapshot(firstEditor), secondEdited = await snapshot(secondEditor);
    const clickedFirst = await clickLine(firstEditor);
    await expect(page.locator('.editor-group.focused .tab-name')).toHaveText('first.cpp');
    await expect.poll(() => snapshot(firstEditor)).toEqual({ ...firstScrolled, cursor: clickedFirst });
    expect(await snapshot(secondEditor)).toEqual(secondEdited);
    await page.keyboard.type(' CLICKED_FIRST');
    await expect(firstEditor.locator('.view-lines')).toContainText('CLICKED_FIRST');
  } catch (error) {
    await page.screenshot({ path: test.info().outputPath('group-focus.png') }).catch(() => {});
    throw error;
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('a group without focus still marks its selected tab', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-unfocused-tab-'));
  const first = path.join(root, 'first.md'), second = path.join(root, 'second.md'), third = path.join(root, 'third.md');
  for (const file of [first, second, third]) await writeFile(file, `# ${path.basename(file)}\n`);
  // Solarized Light: its hover color is 2/255 off the strip, which once painted an unfocused group's selected tab.
  await mkdir(path.join(root, 'config/Setdown'), { recursive: true });
  await writeFile(path.join(root, 'config/Setdown/reader-settings.json'), JSON.stringify({ previewTheme: 'solarized-light' }));
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const app = await electron.launch({ args: ['.', first], env: { ...env, XDG_CONFIG_HOME: path.join(root, 'config') } });
  const page = await app.firstWindow();
  try {
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'solarized-light');
    await open(page, second); await open(page, third);
    await drop(page, 'third.md', 0, 'right');
    await expect(page.locator('.editor-group')).toHaveCount(2);
    const left = page.locator('.editor-group').first(), right = page.locator('.editor-group').nth(1);
    await expect(right).toHaveClass(/focused/);
    await expect(left).not.toHaveClass(/focused/);
    const paint = (group: Locator, selector: string) => group.locator(selector).first().evaluate(node => {
      const style = getComputedStyle(node);
      return { background: style.backgroundColor, color: style.color };
    });
    const strip = await paint(left, '.tab-strip');
    const selected = await paint(left, '.document-tab[aria-selected="true"]');
    const other = await paint(left, '.document-tab[aria-selected="false"]');
    const focusedSelected = await paint(right, '.document-tab[aria-selected="true"]');
    // The selected tab stands out from the strip and its neighbours as it does in the focused group;
    // only its title is quieter there.
    expect(selected.background).toBe(focusedSelected.background);
    expect(selected.background).not.toBe(strip.background);
    expect(selected.background).not.toBe(other.background);
    expect(selected.color).not.toBe(focusedSelected.color);
  } catch (error) {
    await page.screenshot({ path: test.info().outputPath('unfocused-selected-tab.png') }).catch(() => {});
    throw error;
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('a preview is only ever placed in its own group while focus moves between groups', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-group-focus-preview-'));
  const text = path.join(root, 'package.json'), beside = path.join(root, 'beside.md'), readme = path.join(root, 'README.md');
  await writeFile(text, JSON.stringify({ name: 'focus', scripts: { start: 'run' } }, null, 2));
  await writeFile(beside, '# Beside\n\nThe reader of the left group.\n');
  await writeFile(readme, '# Readme\n\nThe reader of the right group.\n');
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const app = await electron.launch({ args: ['.', text], env: { ...env, XDG_CONFIG_HOME: path.join(root, 'config') } });
  const page = await app.firstWindow();
  type Placement = { tabId: string; x: number; foreground: boolean };
  try {
    await focusApplication(app);
    await open(page, beside); await open(page, readme);
    await drop(page, 'README.md', 0, 'right');
    await expect(page.locator('.editor-group')).toHaveCount(2);
    const left = page.locator('.editor-group').first(), right = page.locator('.editor-group').nth(1);
    const tabId = async (name: string) => (await page.locator('.document-tab').filter({ hasText: name }).getAttribute('data-tab-id'))!;
    const ids = { beside: await tabId('beside.md'), readme: await tabId('README.md') };
    // The shell is laid out for a newly focused group a moment after focus moves. A preview placed
    // by the previous layout is over the other group's document until then, so every rectangle
    // the shell asks main for is checked, not only where the previews end up.
    await app.evaluate(({ ipcMain }) => {
      const placements: Placement[] = [];
      (globalThis as unknown as { previewPlacements: Placement[] }).previewPlacements = placements;
      ipcMain.on('preview:show', (_event, message: { tabId: string | null; bounds: { x: number } | null; backgrounds?: Array<{ tabId: string; bounds: { x: number } }> }) => {
        for (const entry of message.backgrounds ?? []) placements.push({ tabId: entry.tabId, x: entry.bounds.x, foreground: false });
        if (message.tabId && message.bounds) placements.push({ tabId: message.tabId, x: message.bounds.x, foreground: true });
      });
    });
    const placements = () => app.evaluate(() => (globalThis as unknown as { previewPlacements: Placement[] }).previewPlacements);
    const role = async (id: string) => (await placements()).filter(placement => placement.tabId === id).pop()?.foreground;
    const body = (await right.locator('.group-body').boundingBox())!;
    // Real pointer input throughout: a native reader reports focus only when the window system
    // gives it focus, and a click sent to the shell page alone never takes it away again.
    const click = async (target: Locator | { x: number; y: number }) => {
      const box = 'x' in target ? { ...target, width: 0, height: 0 } : (await target.boundingBox())!;
      await nativeInput({ click: await app.evaluate(({ BrowserWindow }, point) => {
        const owner = BrowserWindow.getAllWindows()[0], bounds = owner.getContentBounds(), zoom = owner.webContents.getZoomFactor();
        return { x: bounds.x + point.x * zoom, y: bounds.y + point.y * zoom };
      }, { x: box.x + box.width / 2, y: box.y + box.height / 2 }) });
    };
    const focusRight = {
      tab: () => click(right.locator('.document-tab .tab-name').filter({ hasText: 'README.md' })),
      reader: () => click({ x: body.x + body.width / 2, y: body.y + body.height / 2 }),
    };
    for (const shown of ['package.json', 'beside.md']) for (const how of ['tab', 'reader'] as const) {
      await click(left.locator('.document-tab .tab-name').filter({ hasText: shown }));
      await expect(left, `${shown} takes focus`).toHaveClass(/focused/);
      await expect(left.locator('.document-tab[aria-selected="true"] .tab-name')).toHaveText(shown);
      await expect.poll(() => role(ids.readme), `README.md beside ${shown}`).toBe(false);
      if (shown === 'beside.md') await expect.poll(() => role(ids.beside)).toBe(true);
      await focusRight[how]();
      await expect(right, `focus moved by the ${how} from ${shown}`).toHaveClass(/focused/);
      await expect.poll(() => role(ids.readme), `README.md focused by its ${how} from ${shown}`).toBe(true);
      if (shown === 'beside.md') await expect.poll(() => role(ids.beside)).toBe(false);
    }
    const all = await placements();
    expect(all.filter(placement => placement.tabId === ids.readme && placement.x < body.x)).toEqual([]);
    expect(all.filter(placement => placement.tabId === ids.beside && placement.x >= body.x)).toEqual([]);
  } catch (error) {
    await page.screenshot({ path: test.info().outputPath('group-focus-preview.png') }).catch(() => {});
    throw error;
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('a key pressed in a native preview acts on that preview, and the shell keeps no focus of its own meanwhile', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-keyboard-owner-'));
  const source = path.join(root, 'source.md'), reading = path.join(root, 'reading.md');
  const sourceText = `# Source\n\n${Array.from({ length: 20 }, (_, i) => `Source paragraph ${i}.`).join('\n\n')}\n`;
  await writeFile(source, sourceText);
  await writeFile(reading, `# Reading\n\n${Array.from({ length: 3 }, (_, i) => `Reading paragraph ${i} holds a needle.`).join('\n\n')}\n`);
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const app = await electron.launch({ args: ['.', source], env: { ...env, XDG_CONFIG_HOME: path.join(root, 'config') } });
  const page = await app.firstWindow();
  try {
    await focusApplication(app);
    await open(page, reading);
    await drop(page, 'reading.md', 0, 'right');
    await expect(page.locator('.editor-group')).toHaveCount(2);
    const left = page.locator('.editor-group').first(), right = page.locator('.editor-group').nth(1);
    // Real input throughout: only the window system moves the keyboard between the shell and a native preview.
    const click = async (group: typeof left, fx = .5, fy = .5) => {
      const box = (await group.locator('.group-body').boundingBox())!;
      await nativeInput({ click: await app.evaluate(({ BrowserWindow }, point) => {
        const owner = BrowserWindow.getAllWindows()[0], bounds = owner.getContentBounds(), zoom = owner.webContents.getZoomFactor();
        return { x: bounds.x + point.x * zoom, y: bounds.y + point.y * zoom };
      }, { x: box.x + box.width * fx, y: box.y + box.height * fy }) });
    };
    /** Which contents the window system gives keys to. */
    const keyboard = () => app.evaluate(({ webContents }) => {
      const url = webContents.getFocusedWebContents()?.getURL() ?? '';
      return url.includes('browser-find-overlay=1') ? 'find' : url.startsWith('marktex-preview:') ? 'preview' : url.startsWith('file:') ? 'shell' : url;
    });
    /** What the shell document itself holds as its focused element. */
    const shellFocus = () => page.evaluate(() => document.activeElement === document.body ? 'none'
      : document.activeElement?.closest('.monaco-editor') ? 'editor' : 'other');
    // The focused group's editor is laid over its group, outside `.editor-group`: find editors by their text.
    const editor = (text: string) => page.locator('.monaco-editor .view-lines').filter({ hasText: text });
    const sourceEditor = editor('Source paragraph 0.');
    await click(left); await expect(left).toHaveClass(/focused/);
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('menu-toggle-surface')!.click());
    await expect(sourceEditor).toBeVisible();
    await click(left, .4, .5);
    await expect.poll(shellFocus).toBe('editor'); expect(await keyboard()).toBe('shell');

    // The editor's input is still the shell's focused element when another group becomes the focused
    // one. A click on that editor raises no focus event, and must make its group the focused one all the same.
    await right.locator('.group-body').dispatchEvent('focusin');
    await expect(right).toHaveClass(/focused/); expect(await shellFocus()).toBe('editor');
    await click(left, .4, .6);
    await expect(left).toHaveClass(/focused/);

    // The preview takes the keyboard: its group is the active one and the editor gives up the shell's focus,
    // so a later click on that editor raises a focus event and makes its group the active one again.
    await click(right);
    await expect(right).toHaveClass(/focused/); await expect.poll(keyboard).toBe('preview');
    await expect.poll(shellFocus).toBe('none');
    await click(left, .4, .5);
    await expect(left).toHaveClass(/focused/); await expect.poll(shellFocus).toBe('editor');
    await expect.poll(keyboard).toBe('shell');
    await click(right);
    await expect(right).toHaveClass(/focused/); await expect.poll(keyboard).toBe('preview');

    // A focus event inside the shell makes the left group the active one while the preview still
    // holds the keyboard. Find pressed in the preview must search the preview.
    const strayFocus = async () => {
      await left.locator('.group-body').dispatchEvent('focusin');
      await expect(left).toHaveClass(/focused/); expect(await keyboard()).toBe('preview');
    };
    await strayFocus();
    await nativeInput({ chord: ['Control_L', 'f'] });
    await expect.poll(() => findOverlayVisible(app)).toBe(true);
    await expect(right).toHaveClass(/focused/);
    const panel = await findOverlay(app), input = panel.getByRole('textbox', { name: 'Find in rendered document' });
    await expect(input).toBeFocused(); await expect.poll(keyboard).toBe('find');
    await nativeInput({ text: 'needle' });
    await expect(panel.locator('.find-count')).toHaveText('1 / 3');
    await expect(page.locator('.find-widget.visible')).toHaveCount(0);
    await nativeInput({ keys: ['Escape'] });
    await expect.poll(() => findOverlayVisible(app)).toBe(false); await expect.poll(keyboard).toBe('preview');

    // Escape pressed in the preview is its own: the source document of the other group stays in its
    // editor, and what is typed next does not reach it.
    await strayFocus();
    await nativeInput({ keys: ['Escape'] });
    await expect(right).toHaveClass(/focused/);
    await nativeInput({ text: 'zz' });
    await expect(sourceEditor).toBeVisible();
    await expect(editor('zz')).toHaveCount(0);
    await expect(left.locator('.document-tab[aria-selected="true"] .tab-dirty')).toHaveCount(0);

    // A menu accelerator pressed in the preview acts on the preview's document as well.
    await click(right); await expect.poll(keyboard).toBe('preview');
    await strayFocus();
    await nativeInput({ chord: ['Control_L', 'e'] });
    await expect(editor('Reading paragraph 0 holds a needle.')).toBeVisible();
    await expect(right).toHaveClass(/focused/);
    await expect(sourceEditor).toBeVisible();
    expect(await readFile(source, 'utf8')).toBe(sourceText);
  } catch (error) {
    await page.screenshot({ path: test.info().outputPath('keyboard-owner.png') }).catch(() => {});
    throw error;
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

test('real tab drags use strip padding and insertion positions while preserving source edits and Undo', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-strip-drop-'));
  const first = path.join(root, 'first.txt'), second = path.join(root, 'second.txt'), third = path.join(root, 'third.txt');
  for (const file of [first, second, third]) await writeFile(file, `${path.basename(file)} original\n`);
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const app = await electron.launch({ args: ['.', first], env: { ...env, XDG_CONFIG_HOME: path.join(root, 'config') } });
  const page = await app.firstWindow();
  try {
    await focusApplication(app); await open(page, second); await open(page, third);
    const thirdTab = page.getByRole('tab', { name: /third\.txt/ });
    await thirdTab.dragTo(page.getByRole('tab', { name: /first\.txt/ }), { targetPosition: { x: 5, y: 12 } });
    await expect(page.locator('.tab-name')).toHaveText(['third.txt', 'first.txt', 'second.txt']);
    await page.getByRole('tab', { name: /second\.txt/ }).click();
    const editor = page.locator('.focused-content').getByRole('textbox', { name: 'Editor content' });
    await editor.press('Control+End'); await editor.pressSequentially('KEEP_MY_UNDO');
    await drop(page, 'second.txt', 0, 'right');
    await expect(page.locator('.editor-group')).toHaveCount(2);
    const strip = page.locator('.tab-strip').first();
    const box = (await strip.boundingBox())!;
    await page.getByRole('tab', { name: /second\.txt/ }).dragTo(strip, { targetPosition: { x: box.width - 16, y: 2 } });
    await expect(page.locator('.editor-group')).toHaveCount(1);
    await expect(page.locator('.tab-name')).toHaveText(['third.txt', 'first.txt', 'second.txt']);
    await expect(page.locator('.focused-content .view-lines')).toContainText('KEEP_MY_UNDO');
    await editor.press('Control+z');
    await expect(page.locator('.focused-content .view-lines')).not.toContainText('KEEP_MY_UNDO');
    await expect(page.locator('.tab-drop-indicator')).toBeHidden();
    await expect(page.locator('.group-drop-overlay')).toBeHidden();
    await expect(page.locator('.tab-strip.is-drop-target')).toHaveCount(0);

    for (let i = 0; i < 12; i++) {
      const file = path.join(root, `overflow-${i}.txt`); await writeFile(file, `${i}`); await open(page, file);
    }
    const list = page.locator('.tab-row');
    await list.evaluate(node => node.scrollLeft = 0);
    const transfer = await page.evaluateHandle(() => new DataTransfer());
    await thirdTab.dispatchEvent('dragstart', { dataTransfer: transfer });
    const listBox = (await list.boundingBox())!;
    const hover = { clientX: listBox.x + listBox.width - 5, clientY: listBox.y + 12, dataTransfer: transfer };
    await list.dispatchEvent('dragover', hover);
    await expect(page.locator('.tab-drop-indicator')).toBeVisible();
    // One dragover followed by a stationary pointer keeps scrolling the strip.
    await expect.poll(() => list.evaluate(node => node.scrollLeft)).toBeGreaterThan(100);
    await page.screenshot({ path: test.info().outputPath('tab-insertion.png') });
    await page.keyboard.press('Escape');
    await thirdTab.dispatchEvent('dragend', hover);
    await expect(page.locator('.tab-drop-indicator')).toBeHidden();
    await expect(page.locator('.shell')).not.toHaveClass(/is-tab-dragging/);
    const stoppedAt = await list.evaluate(node => node.scrollLeft);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    expect(await list.evaluate(node => node.scrollLeft)).toBe(stoppedAt);
    await transfer.dispose();
  } finally { await disposeApplication(app); await rm(root, { recursive: true, force: true }); }
});

for (const boundaryLeave of [false, true]) for (const [cell, x, y, side] of [
  [1, .125, .25, 'left'], [2, .375, .25, 'up'], [5, .625, .25, 'up'], [6, .875, .25, 'right'],
  [3, .125, .75, 'left'], [4, .375, .75, 'down'], [7, .625, .75, 'down'], [8, .875, .75, 'right'],
] as const)
test(`real Markdown tab drag cell ${cell} splits ${side} with native boundary leave=${boundaryLeave}`, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-native-split-'));
  const first = path.join(root, 'first.md'), second = path.join(root, 'second.md');
  await writeFile(first, '# First native reader\n\nKeep this document.\n');
  await writeFile(second, '# Second native reader\n\nMove this document.\n');
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const app = await electron.launch({ args: ['.', first], env: { ...env, XDG_CONFIG_HOME: path.join(root, 'config') } });
  const page = await app.firstWindow();
  try {
    await focusApplication(app); await open(page, second);
    await page.evaluate(() => {
      const events: unknown[] = [];
      for (const type of ['pointerdown', 'pointerup', 'pointermove', 'mousedown', 'mouseup', 'mousemove', 'focus', 'blur', 'dragstart', 'dragover', 'dragleave', 'drop', 'dragend']) {
        window.addEventListener(type, event => {
          const e = event as DragEvent;
          events.push({ type, x: e.clientX, y: e.clientY, related: (e.relatedTarget as Element | null)?.className ?? null,
            target: (e.target as Element | null)?.className, dragging: document.querySelector('.shell')?.classList.contains('is-tab-dragging'),
            buttons: e.buttons, focused: document.hasFocus(), active: document.activeElement?.className });
        }, true);
      }
      (window as typeof window & { splitDragEvents: unknown[] }).splitDragEvents = events;
    });
    const tab = page.getByRole('tab', { name: /second\.md/ });
    // A selected tab is published before its native document finishes opening.
    // Start this drag scenario from the actual reader, after its focus/geometry
    // handoff, rather than racing startup with raw CDP mouse coordinates.
    await expect.poll(() => app.evaluate(async ({ BrowserWindow }) => Promise.all(
      BrowserWindow.getAllWindows()[0].contentView.children.filter(view => view.getVisible())
        .map(view => (view as WebContentsView).webContents.executeJavaScript('document.body.innerText')),
    ))).toEqual([expect.stringContaining('Second native reader')]);
    await tab.hover();
    const body = page.locator('.group-body').first();
    const bounds = (await body.boundingBox())!;
    const tabBox = (await tab.boundingBox())!;
    await page.mouse.move(tabBox.x + 30, tabBox.y + tabBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(tabBox.x + 45, tabBox.y + tabBox.height / 2, { steps: 3 });
    if (boundaryLeave) {
      // Native child-surface boundaries can produce a null relatedTarget even
      // inside the window. Reproduce that platform signal during a real drag.
      await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.filter(view => view.getVisible()).length)).toBe(0);
      await page.evaluate(point => window.dispatchEvent(new DragEvent('dragleave', {
        bubbles: true, cancelable: true, relatedTarget: null, clientX: point.x, clientY: point.y,
      })), { x: tabBox.x + 45, y: tabBox.y + tabBox.height / 2 });
      await expect(page.locator('.shell')).toHaveClass(/is-tab-dragging/);
      expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.filter(view => view.getVisible()).length)).toBe(0);
    }
    await page.mouse.move(bounds.x + bounds.width * x, bounds.y + bounds.height * y, { steps: 12 });
    const overlay = page.locator('.group-drop-overlay');
    await expect(overlay).toBeVisible();
    const guide = (await overlay.boundingBox())!;
    const horizontal = side === 'left' || side === 'right';
    expect(guide.x).toBeCloseTo(bounds.x + (side === 'right' ? bounds.width / 2 : 0), 0);
    expect(guide.y).toBeCloseTo(bounds.y + (side === 'down' ? bounds.height / 2 : 0), 0);
    expect(guide.width).toBeCloseTo(bounds.width / (horizontal ? 2 : 1), 0);
    expect(guide.height).toBeCloseTo(bounds.height / (horizontal ? 1 : 2), 0);
    await page.mouse.up();
    await expect(page.locator('.editor-group')).toHaveCount(2);
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.filter(view => view.getVisible()).length)).toBe(2);
    const moved = (await page.locator('.editor-group').filter({ has: tab }).boundingBox())!;
    const remaining = (await page.locator('.editor-group').filter({ hasNot: tab }).boundingBox())!;
    const axis = horizontal ? 'x' : 'y';
    if (side === 'left' || side === 'up') expect(moved[axis]).toBeLessThan(remaining[axis]);
    else expect(moved[axis]).toBeGreaterThan(remaining[axis]);
    expect(moved[horizontal ? 'width' : 'height']).toBeCloseTo(remaining[horizontal ? 'width' : 'height'], 0);
    await expect.poll(() => app.evaluate(async ({ BrowserWindow }) => Promise.all(
      BrowserWindow.getAllWindows()[0].contentView.children.filter(view => view.getVisible())
        .map(view => (view as WebContentsView).webContents.executeJavaScript('document.body.innerText')),
    ))).toEqual(expect.arrayContaining([expect.stringContaining('First native reader'), expect.stringContaining('Second native reader')]));
    await expect(page.locator('.shell')).not.toHaveClass(/is-tab-dragging/);
    await expect(page.locator('.group-drop-overlay')).toBeHidden();
  } finally {
    await page.mouse.up().catch(() => {});
    const events = await page.evaluate(() => (window as typeof window & { splitDragEvents?: unknown[] }).splitDragEvents).catch(() => []);
    await writeFile(test.info().outputPath('drag-events.json'), JSON.stringify(events, null, 2));
    await page.screenshot({ path: test.info().outputPath('native-split.png') }).catch(() => {});
    await disposeApplication(app); await rm(root, { recursive: true, force: true });
  }
});

test('Monaco find tooltip stays stable while hovering Close', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-find-hover-'));
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const app = await electron.launch({ args: ['.', path.resolve('test/fixtures/sample.md')],
    env: { ...env, XDG_CONFIG_HOME: root } });
  try {
    const page = await app.firstWindow();
    await focusApplication(app);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(710, 500));
    await page.locator('.new-tab-button').click();
    const editor = page.locator('.editor-surface').getByRole('textbox', { name: 'Editor content' });
    await editor.pressSequentially('dasfdsaf');
    await editor.press('Control+f');
    const find = page.locator('.find-widget.visible');
    await find.getByRole('textbox', { name: 'Find', exact: true }).fill('dasfdsaf');
    const sampleHover = async (name: string) => {
      const close = find.getByRole('button', { name: /^Close/ });
      await close.hover();
      await expect(page.locator('.monaco-hover.workbench-hover')).toHaveText('Close (Escape)');
      await expect(page.locator('.monaco-hover.workbench-hover')).toBeVisible();
      const stability = await close.evaluate(async element => {
        const rect = element.getBoundingClientRect();
        const hover = document.querySelector('.monaco-hover.workbench-hover')!;
        const initialRect = hover.getBoundingClientRect();
        const focused = document.activeElement;
        const start = performance.now();
        let frames = 0, replacements = 0, intercepted = 0, resized = 0, clipped = 0, focusChanges = 0;
        await new Promise<void>(resolve => {
          const frame = () => {
            frames++;
            if (document.querySelector('.monaco-hover.workbench-hover') !== hover) replacements++;
            if (document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) !== element) intercepted++;
            const currentRect = hover.getBoundingClientRect();
            if (currentRect.width !== initialRect.width || currentRect.height !== initialRect.height) resized++;
            // Playwright visibility alone does not catch ancestor clipping.
            for (const x of [currentRect.left + 4, currentRect.right - 4]) {
              for (const y of [currentRect.top + 4, currentRect.bottom - 4]) {
                if (!hover.contains(document.elementFromPoint(x, y))) clipped++;
              }
            }
            if (document.activeElement !== focused) focusChanges++;
            if (performance.now() - start >= 1500) resolve();
            else requestAnimationFrame(frame);
          };
          frame();
        });
        return { frames, replacements, intercepted, resized, clipped, focusChanges };
      });
      await writeFile(test.info().outputPath(`${name}.json`), JSON.stringify(stability, null, 2));
      await page.screenshot({ path: test.info().outputPath(`${name}.png`) });
      expect(stability.frames).toBeGreaterThan(1);
      expect(stability).toMatchObject({ replacements: 0, intercepted: 0, resized: 0, clipped: 0, focusChanges: 0 });
      await page.mouse.move(15, 400);
      await expect(page.locator('.monaco-hover.workbench-hover')).toBeHidden();
    };
    await sampleHover('single');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1400, 700));
    await drop(page, 'Untitled.md', 0, 'right');
    await editor.press('Control+f');
    await find.getByRole('textbox', { name: 'Find', exact: true }).fill('dasfdsaf');
    await sampleHover('split-active');
    await find.getByRole('button', { name: /^Close/ }).click();
    await expect(page.locator('.find-widget.visible')).toHaveCount(0);
  } finally {
    await disposeApplication(app);
    await rm(root, { recursive: true, force: true });
  }
});

test('Monaco find closes with its X button and keeps editor input usable', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-find-close-'));
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const app = await electron.launch({ args: ['.', path.resolve('test/fixtures/sample.md')],
    env: { ...env, XDG_CONFIG_HOME: root } });
  try {
    const page = await app.firstWindow();
    await focusApplication(app);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(710, 500));
    await page.locator('.new-tab-button').click();
    const editor = page.locator('.editor-surface').getByRole('textbox', { name: 'Editor content' });
    await editor.pressSequentially('Find close marker');
    await editor.press('Enter');
    await editor.pressSequentially('Second line');
    await editor.press('Control+f');
    const find = page.locator('.editor-surface .find-widget');
    await expect(find).toBeVisible();
    await find.getByRole('textbox', { name: 'Find', exact: true }).fill('dfa');
    await expect(find).toContainText('No results');
    const close = find.getByRole('button', { name: /^Close/ });
    await close.click();
    await expect(find).not.toHaveClass(/visible/);
    await expect(page.locator('.shell')).toHaveAttribute('data-surface', 'editor');
    await editor.press('Control+End');
    await editor.pressSequentially(' still editable');
    await expect(page.locator('.editor-surface .view-lines')).toContainText('still editable');
    await drop(page, 'Untitled.md', 0, 'right');
    await expect(page.locator('.editor-group')).toHaveCount(2);
    await editor.press('Control+f');
    await page.locator('.editor-surface .find-widget').getByRole('textbox', { name: 'Find', exact: true }).fill('dfa');
    await expect(page.locator('.editor-surface .find-widget')).toContainText('No results');
    await page.getByRole('tab', { name: /sample\.md/ }).click();
    const backgroundFind = page.locator('.group-editor-host .find-widget');
    await expect(backgroundFind).toHaveClass(/visible/);
    await backgroundFind.getByRole('button', { name: /^Close/ }).click();
    await expect(page.locator('.find-widget.visible')).toHaveCount(0);
    await expect(page.locator('.editor-group.focused .tab-name')).toHaveText(['Untitled.md']);
    await expect(page.locator('.shell')).toHaveAttribute('data-surface', 'editor');
    await editor.press('Control+End');
    await editor.pressSequentially(' after split');
    await expect(page.locator('.editor-surface .view-lines')).toContainText('still editable after split');
    await editor.press('Control+f');
    const keyboardClose = page.locator('.editor-surface .find-widget').getByRole('button', { name: /^Close/ });
    await keyboardClose.focus();
    await keyboardClose.press('Enter');
    await expect(page.locator('.find-widget.visible')).toHaveCount(0);
  } finally {
    await disposeApplication(app);
    await rm(root, { recursive: true, force: true });
  }
});
