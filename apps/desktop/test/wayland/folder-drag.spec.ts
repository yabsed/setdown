import { expect, test, type Page } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { disposeApplication, electron, focusApplication, type TestApplication } from '../support/electron/electron-app';
import { setMonitorScale, waylandInput } from '../support/electron/wayland-input';
import { FIRST_WEB_PAGE } from '../support/browser/first-web-page';

/**
 * On a Wayland desktop Setdown is an XWayland client, and most other
 * applications are native Wayland ones. A folder tab's file drag has to reach
 * them through the compositor's XDND bridge, so the receiver here is a native
 * Wayland process that knows nothing about the drag but what the compositor offers.
 *
 * On a scaled (HiDPI) monitor X11 coordinates are larger than the compositor's,
 * and Mutter places the bridge's window over the Wayland application in its
 * own: seen from X11 that window is not under the pointer. The drag must reach
 * the application all the same.
 */
type Fixture = { root: string; home: string; app: TestApplication; page: Page; errors: string[] };
async function launch(backend: 'x11' | 'wayland', prepare: (home: string) => Promise<void>, switches: string[] = []): Promise<Fixture> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-wayland-drag-'));
  const home = path.join(root, 'home');
  await mkdir(home, { recursive: true });
  await prepare(home);
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const app = await electron.launch({ args: [`--ozone-platform=${backend}`, ...switches, '.'], env: { ...env, HOME: home,
    XDG_CONFIG_HOME: path.join(root, 'config'), XDG_DATA_HOME: path.join(root, 'data'), SETDOWN_NATIVE_DIALOGS: '0' } });
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(String(error)));
  await focusApplication(app);
  await page.getByRole('button', { name: 'Browse Files', exact: true }).click();
  await expect(list(page)).toBeFocused();
  return { root, home, app, page, errors };
}
const list = (page: Page) => page.locator('.folder-content:not(.inactive) [data-folder-list]');
const row = (page: Page, name: string) => list(page).locator('.folder-row').filter({ has: page.locator('.folder-label', { hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) });
const labels = (page: Page) => list(page).locator('.folder-row .folder-label').allTextContents();
const status = (page: Page) => page.locator('.folder-content:not(.inactive) .folder-status');

if (process.env.SETDOWN_TEST_DISPLAY === 'xwayland') for (const scale of [1, 1.25]) test(`a folder tab drags files from XWayland into its own folders and into a native Wayland application at monitor scale ${scale}`, async () => {
  test.setTimeout(120_000);
  const input = await waylandInput();
  const fixtures: Fixture[] = [];
  try {
    const screenWidth = await setMonitorScale(scale);
    const target = await launch('wayland', async home => { await mkdir(path.join(home, 'inbox')); });
    fixtures.push(target);
    expect(await target.app.evaluate(({ app }) => app.commandLine.getSwitchValue('ozone-platform'))).toBe('wayland');
    // A native Wayland window does not know where it is; tiling puts it at a known place.
    await input.send({ keyDown: ['Super_L'], keys: ['Right'], keyUp: ['Super_L'] });
    await expect.poll(() => target.page.evaluate(() => innerWidth)).toBe(screenWidth / 2);
    const source = await launch('x11', async home => {
      await mkdir(path.join(home, 'sub'));
      await writeFile(path.join(home, 'keep.bin'), 'keep\n');
      await writeFile(path.join(home, 'photo.bin'), 'photo\n');
    // XWayland renders for the next whole scale. A desktop session tells X11 applications so; the bare compositor does not.
    }, [`--force-device-scale-factor=${Math.ceil(scale)}`]);
    fixtures.push(source);
    expect(await source.app.evaluate(({ screen }) => screen.getPrimaryDisplay().size.width)).toBe(screenWidth);
    const owner = await source.app.browserWindow(source.page);
    await owner.evaluate((window, width) => window.setBounds({ x: 0, y: 0, width, height: 700 }), screenWidth / 2 - 60);
    await expect.poll(() => owner.evaluate(window => window.getBounds().x)).toBe(0);
    await expect.poll(() => labels(source.page)).toEqual(['sub', 'keep.bin', 'photo.bin']);
    await expect.poll(() => labels(target.page)).toEqual(['inbox']);
    const fromSource = async (point: { x: number; y: number }) => {
      const bounds = await owner.evaluate(window => window.getContentBounds());
      return { x: bounds.x + point.x, y: bounds.y + point.y };
    };
    /** Press on a source row and carry it to a screen position; the caller releases. */
    const carry = async (name: string, to: { x: number; y: number }) => {
      const box = (await row(source.page, name).boundingBox())!;
      const from = await fromSource({ x: box.x + 70, y: box.y + box.height / 2 });
      await input.send({ pointer: [{ x: from.x - 30, y: from.y }, from], button: 'down' });
      await input.send({ pointer: [{ x: from.x + 10, y: from.y + 6 }, { x: from.x + 22, y: from.y + 14 },
        { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }, { x: to.x - 40, y: to.y - 3 }, { x: to.x - 4, y: to.y - 3 }, to] });
    };
    const release = async (over: { x: number; y: number }) => {
      await input.send({ pointer: [{ x: over.x + 2, y: over.y + 1 }, { x: over.x + 1, y: over.y }, over] });
      await input.send({ button: 'up' });
    };

    // Inside its own window the drag is still Setdown's own: the file moves into the folder under the pointer.
    const sub = (await row(source.page, 'sub').boundingBox())!;
    const overSub = await fromSource({ x: sub.x + sub.width / 2, y: sub.y + sub.height / 2 });
    await carry('keep.bin', overSub);
    await expect(status(source.page)).toContainText('Move into “sub”');
    await release(overSub);
    await expect.poll(() => readdir(path.join(source.home, 'sub'))).toEqual(['keep.bin']);
    await expect.poll(() => labels(source.page)).toEqual(['sub', 'photo.bin']);

    // Find the tiled Wayland window's origin with the pointer itself instead of assuming it.
    await target.page.evaluate(() => {
      addEventListener('mousemove', event => { (globalThis as { lastPointer?: { x: number; y: number } }).lastPointer = { x: event.clientX, y: event.clientY }; }, true);
    });
    const probe = { x: Math.round(screenWidth * .73), y: 510 };
    await input.send({ pointer: [{ x: probe.x - 10, y: probe.y - 10 }, probe] });
    await expect.poll(() => target.page.evaluate(() => (globalThis as { lastPointer?: unknown }).lastPointer)).toBeTruthy();
    const seen = await target.page.evaluate(() => (globalThis as { lastPointer?: { x: number; y: number } }).lastPointer!);
    const inbox = (await row(target.page, 'inbox').boundingBox())!;
    const overInbox = { x: probe.x - seen.x + inbox.x + inbox.width / 2, y: probe.y - seen.y + inbox.y + inbox.height / 2 };

    // The Wayland application sees real files while the pointer is over it. Escape gives the drag up.
    await carry('photo.bin', overInbox);
    await expect(status(target.page)).toContainText('into “inbox”');
    await expect(row(target.page, 'inbox')).toHaveClass(/drop-target/);
    // A real key press lasts: the compositor's drag grab swallows the release of a zero-length one.
    await input.send({ keyDown: ['Escape'] });
    await source.page.waitForTimeout(120);
    await input.send({ keyUp: ['Escape'] });
    await expect(row(target.page, 'inbox')).not.toHaveClass(/drop-target/);
    await release(overInbox);
    await source.page.waitForTimeout(500);
    expect(await readdir(path.join(target.home, 'inbox'))).toEqual([]);
    expect(await readFile(path.join(source.home, 'photo.bin'), 'utf8')).toBe('photo\n');

    // Dropped, the file arrives in the folder under the pointer with its contents.
    await carry('photo.bin', overInbox);
    await expect(status(target.page)).toContainText('into “inbox”');
    await release(overInbox);
    await expect.poll(() => readdir(path.join(target.home, 'inbox'))).toEqual(['photo.bin']);
    expect(await readFile(path.join(target.home, 'inbox', 'photo.bin'), 'utf8')).toBe('photo\n');
    await expect(source.page.locator('.shell')).not.toHaveClass(/is-tab-dragging/);
    expect(fixtures.flatMap(fixture => fixture.errors)).toEqual([]);
  } finally {
    await input.send({ button: 'up' }).catch(() => {});
    for (const [index, fixture] of fixtures.entries()) {
      await fixture.page.screenshot({ path: test.info().outputPath(`wayland-file-drag-${index}.png`) }).catch(() => {});
      await disposeApplication(fixture.app); await rm(fixture.root, { recursive: true, force: true });
    }
    await setMonitorScale(1).catch(() => {});
    await input.close();
  }
});

/**
 * A web page in a web tab of the same window is such a receiver too: it reads a
 * drag's files and nothing else. The Explorer tree and a folder tab both have to
 * hand it real files, from any part of a row. There Setdown runs the drag itself
 * (x11-file-drag.py), so its window still sees the release of every drag.
 */
if (process.env.SETDOWN_TEST_DISPLAY === 'xwayland') test('the Explorer and a folder tab drag real files from XWayland onto a web page of the same window', async () => {
  test.setTimeout(180_000);
  const input = await waylandInput();
  let events: string[] = [];
  const server = createServer((request, response) => {
    if (request.url?.startsWith('/log?')) { events.push(decodeURIComponent(request.url.slice(5))); response.end(); return; }
    response.setHeader('content-type', 'text/html');
    response.end(`<!doctype html><title>Drop page</title><body style="margin:0;height:100vh"><script>
      const log = text => fetch('/log?' + encodeURIComponent(text));
      let entered = false;
      addEventListener('dragenter', event => { if (!entered) { entered = true; log('enter ' + [...event.dataTransfer.types].join('|')); } });
      addEventListener('dragover', event => { if ([...event.dataTransfer.types].includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; } });
      addEventListener('dragleave', event => { if (!event.relatedTarget) entered = false; });
      addEventListener('drop', async event => {
        event.preventDefault(); entered = false;
        const files = [...event.dataTransfer.files];
        const texts = await Promise.all(files.map(file => file.text()));
        log('drop ' + files.map((file, index) => file.name + '=' + texts[index].trim()).sort().join(','));
      });
    </script>`);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-wayland-web-drag-'));
  const home = path.join(root, 'home'), work = path.join(home, 'work');
  await mkdir(path.join(work, 'sub'), { recursive: true });
  for (const name of ['a.md', 'b.md', 'c.md', 'd.md', 'e.md']) await writeFile(path.join(work, name), `# ${name}\n`);
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const app = await electron.launch({ args: ['--ozone-platform=x11', '.', path.join(work, 'a.md')], env: { ...env, HOME: home,
    XDG_CONFIG_HOME: path.join(root, 'config'), XDG_DATA_HOME: path.join(root, 'data'), SETDOWN_NATIVE_DIALOGS: '0' } });
  const errors: string[] = [];
  let page: Page | undefined;
  try {
    const window = page = await app.firstWindow();
    window.on('pageerror', error => errors.push(String(error)));
    await window.evaluate(folder => globalThis.window.marktex.restoreProjectFolder(folder), work);
    await window.reload();
    await window.getByRole('button', { name: 'Toggle Folder Tools' }).click();
    await window.getByRole('button', { name: 'Explorer', exact: true }).click();
    const entry = (name: string) => window.getByRole('treeitem', { name, exact: true });
    const selectedEntries = window.locator('.explorer-row[aria-selected="true"] .explorer-entry-name');
    await expect(entry('a.md')).toBeVisible();
    await focusApplication(app);
    const owner = await app.browserWindow(window);
    await owner.evaluate(window => window.setBounds({ x: 0, y: 0, width: 1500, height: 900 }));
    await expect.poll(() => owner.evaluate(window => window.getBounds().x)).toBe(0);

    // A web page on the left, the folder of the same files in a second group on the right.
    await window.evaluate(url => globalThis.window.marktex.openLink(url), `http://127.0.0.1:${(server.address() as { port: number }).port}/`);
    await expect(window.getByRole('tab', { name: /Drop page/ })).toHaveAttribute('aria-selected', 'true', FIRST_WEB_PAGE);
    await entry('a.md').click({ button: 'right' });
    await window.getByRole('menuitem', { name: 'Reveal in Folder Tab' }).click();
    await expect.poll(() => labels(window)).toEqual(['sub', 'a.md', 'b.md', 'c.md', 'd.md', 'e.md']);
    const transfer = await window.evaluateHandle(() => new DataTransfer());
    const folderTab = window.getByRole('tab', { name: /^work/ });
    await folderTab.dispatchEvent('dragstart', { dataTransfer: transfer });
    const body = (await window.locator('.group-body').first().boundingBox())!;
    const edge = { clientX: body.x + body.width * .98, clientY: body.y + body.height / 2, dataTransfer: transfer };
    await window.locator('.group-body').first().dispatchEvent('dragover', edge);
    await window.locator('.group-body').first().dispatchEvent('drop', edge);
    await folderTab.dispatchEvent('dragend', { dataTransfer: transfer });
    await transfer.dispose();
    await expect(window.locator('.editor-group')).toHaveCount(2);
    await expect.poll(() => labels(window)).toEqual(['sub', 'a.md', 'b.md', 'c.md', 'd.md', 'e.md']);
    await expect(window.locator('.editor-group').first().getByRole('tab', { name: /Drop page/ })).toHaveAttribute('aria-selected', 'true');

    const screen = async (point: { x: number; y: number }) => {
      const bounds = await owner.evaluate(window => window.getContentBounds());
      return { x: bounds.x + point.x, y: bounds.y + point.y };
    };
    const carry = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
      await input.send({ pointer: [{ x: from.x - 30, y: from.y }, from], button: 'down' });
      await input.send({ pointer: [{ x: from.x + 10, y: from.y + 6 }, { x: from.x + 22, y: from.y + 14 },
        { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }, { x: to.x - 40, y: to.y - 3 }, { x: to.x - 4, y: to.y - 3 }, to] });
    };
    const release = async (over: { x: number; y: number }) => {
      await input.send({ pointer: [{ x: over.x + 2, y: over.y + 1 }, { x: over.x + 1, y: over.y }, over] });
      await input.send({ button: 'up' });
    };
    const webBody = (await window.locator('.editor-group').first().locator('.group-body').boundingBox())!;
    const overWeb = await screen({ x: webBody.x + webBody.width / 2, y: webBody.y + webBody.height * .6 });
    /** Carry from a point of the window onto the page and drop: what did the page see? */
    const dropOnPage = async (from: { x: number; y: number }) => {
      events = [];
      await carry(await screen(from), overWeb);
      await expect.poll(() => events).toEqual(['enter Files']);
      await release(overWeb);
      await expect.poll(() => events.length).toBe(2);
      return events[1];
    };
    const inRow = async (name: string, x: number) => { const box = (await entry(name).boundingBox())!; return { x: box.x + box.width * x, y: box.y + box.height / 2 }; };

    // A folder tab: two rows selected, pressed far beside the name of one of them.
    await row(window, 'b.md').locator('.folder-label').click();
    await row(window, 'c.md').locator('.folder-label').click({ modifiers: ['Control'] });
    const folderRow = (await row(window, 'c.md').boundingBox())!;
    expect(await dropOnPage({ x: folderRow.x + folderRow.width - 40, y: folderRow.y + folderRow.height / 2 })).toBe('drop b.md=# b.md,c.md=# c.md');
    await expect(list(window).locator('.folder-marquee')).toHaveCount(0);
    await expect(list(window).locator('.folder-row.selected .folder-label')).toHaveText(['b.md', 'c.md']);

    // The Explorer: a row that was not selected is carried alone; pressed on one of a selection, all of it is.
    expect(await dropOnPage(await inRow('d.md', .6))).toBe('drop d.md=# d.md');
    await expect(selectedEntries).toHaveText(['d.md']);
    await entry('b.md').click({ modifiers: ['Control'] });
    await entry('c.md').click({ modifiers: ['Control'] });
    expect(await dropOnPage(await inRow('c.md', .8))).toBe('drop b.md=# b.md,c.md=# c.md,d.md=# d.md');
    // The release that ends the drag is not a click: the selection stands, and nothing was opened or moved.
    await expect(selectedEntries).toHaveText(['b.md', 'c.md', 'd.md']);
    await expect(window.getByRole('tab')).toHaveCount(3);
    expect((await readdir(work)).sort()).toEqual(['a.md', 'b.md', 'c.md', 'd.md', 'e.md', 'sub']);

    // Inside the tree the same drag still moves the files, and a selection dropped back on itself stays as it was.
    const self = await inRow('c.md', .4), aside = await inRow('c.md', .7);
    await carry(await screen(self), await screen(aside));
    await release(await screen(aside));
    await window.waitForTimeout(400);
    await expect(selectedEntries).toHaveText(['b.md', 'c.md', 'd.md']);
    await expect(window.getByRole('tab')).toHaveCount(3);
    const sub = await inRow('sub', .5), overSub = await screen(sub);
    await carry(await screen(await inRow('d.md', .6)), overSub);
    await expect(entry('sub')).toHaveClass(/is-drop-target/);
    await release(overSub);
    await expect.poll(async () => (await readdir(path.join(work, 'sub'))).sort()).toEqual(['b.md', 'c.md', 'd.md']);
    await expect(entry('sub')).not.toHaveClass(/is-drop-target/);
    await expect(window.locator('.shell')).not.toHaveClass(/is-tab-dragging/);
    expect(errors).toEqual([]);
  } finally {
    await input.send({ button: 'up' }).catch(() => {});
    await page?.screenshot({ path: test.info().outputPath('wayland-web-drag.png') }).catch(() => {});
    await disposeApplication(app); server.close(); await rm(root, { recursive: true, force: true });
    await input.close();
  }
});
