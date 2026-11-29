import { expect, test, type Page } from '@playwright/test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { fixture } from '../../support/browser/browser-fixture';
import { openApplicationMenu } from '../../support/electron/application-menu';
import type { TestApplication } from '../../support/electron/electron-app';

const pagesAt = (app: TestApplication, url: string) => app.evaluate(({ webContents }, url) => webContents.getAllWebContents().filter(wc => wc.getURL() === url).length, url);
/** Click a row of the open application menu, in the shell or in the native layer over a web page. */
async function chooseRow(app: TestApplication, page: Page, id: string) {
  const layers = () => [page, ...app.windows().filter(layer => layer.url().includes('menu-overlay=1'))];
  const row = (layer: Page) => layer.locator(`[data-menu-item-id="${id}"]`);
  await expect.poll(async () => (await Promise.all(layers().map(layer => row(layer).isVisible().catch(() => false)))).includes(true)).toBe(true);
  for (const layer of layers()) if (await row(layer).isVisible().catch(() => false)) { await expect(row(layer)).toBeEnabled(); await row(layer).click(); return; }
}

test('the last run’s web tabs return on request after a quit, and by themselves after a crash', async () => {
  test.setTimeout(180_000);
  const f = await fixture(false);
  try {
    const first = `${f.origin}/first`, second = `${f.origin}/second`;
    const research = () => f.page.getByRole('tab', { name: /Research page/ }), next = () => f.page.getByRole('tab', { name: /Second page/ });
    await f.page.evaluate(url => window.marktex.openLink(url), first);
    await expect(research()).toHaveAttribute('aria-selected', 'true');
    await f.page.evaluate(url => window.marktex.openLink(url), second);
    await expect(next()).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => pagesAt(f.app, second)).toBe(1);
    // The list of open tabs is written a moment after it changes.
    await f.page.waitForTimeout(1200);

    // A quit ends the session: the next start is empty, as before.
    await f.restart();
    await expect(f.page.getByRole('button', { name: 'Open Web Page', exact: true })).toBeVisible();
    await expect(research()).toHaveCount(0); await expect(next()).toHaveCount(0);
    expect(await pagesAt(f.app, first) + await pagesAt(f.app, second)).toBe(0);
    // "Reopen Closed Web Tab" brings the last run's tabs back: the last one is shown, the others load when selected.
    await openApplicationMenu(f.page, 'File');
    await chooseRow(f.app, f.page, 'menu-reopen-web');
    await expect(next()).toHaveAttribute('aria-selected', 'true');
    await expect(research()).toBeVisible();
    await expect.poll(() => pagesAt(f.app, second)).toBe(1);
    expect(await pagesAt(f.app, first)).toBe(0);
    await research().click();
    await expect(research()).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => pagesAt(f.app, first)).toBe(1);
    // Asked again, there is nothing more to bring back.
    const tabs = await f.page.getByRole('tab').count();
    await openApplicationMenu(f.page, 'File');
    await chooseRow(f.app, f.page, 'menu-reopen-web');
    await f.page.waitForTimeout(800);
    expect(await f.page.getByRole('tab').count()).toBe(tabs);
    await f.page.waitForTimeout(1200);

    // The application is killed: its tabs come back without being asked for, asleep until they are selected.
    await f.crash();
    await expect(research()).toBeVisible();
    await expect(next()).toBeVisible();
    expect(await pagesAt(f.app, first) + await pagesAt(f.app, second)).toBe(0);
    await next().click();
    await expect(next()).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => pagesAt(f.app, second)).toBe(1);
    expect(await pagesAt(f.app, first)).toBe(0);
    await f.page.waitForTimeout(1200);

    // A second crash loses nothing either: the tab that still sleeps is kept as well.
    await f.crash();
    await expect(research()).toBeVisible();
    await expect(next()).toBeVisible();
    // After the user quits, the session is over again.
    await f.page.waitForTimeout(1200);
    await f.restart();
    await expect(f.page.getByRole('button', { name: 'Open Web Page', exact: true })).toBeVisible();
    await expect(research()).toHaveCount(0);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('a download cut off by a crash continues from the bytes on disk, or starts again when the server cannot vouch for them', async () => {
  test.setTimeout(180_000);
  const size = 300_000, half = 120_000;
  const content = Buffer.from(Array.from({ length: size }, (_, index) => index % 251));
  const ranges: Array<{ url: string; range?: string; validator?: string }> = [];
  let hold = true;
  const respond = (req: IncomingMessage, res: ServerResponse) => {
    if (req.url !== '/vouched.bin' && req.url !== '/plain.bin') return false;
    const vouched = req.url === '/vouched.bin';
    ranges.push({ url: req.url, range: req.headers.range, validator: req.headers['if-range'] as string | undefined });
    res.setHeader('content-type', 'application/octet-stream');
    res.setHeader('content-disposition', `attachment; filename="${req.url.slice(1)}"`);
    // Only this file's server names the version it sends, which is what lets a browser continue it later.
    if (vouched) { res.setHeader('etag', '"version-1"'); res.setHeader('accept-ranges', 'bytes'); }
    const range = vouched ? /^bytes=(\d+)-$/.exec(req.headers.range ?? '') : null;
    if (range && req.headers['if-range'] === '"version-1"') {
      const start = Number(range[1]);
      res.writeHead(206, { 'content-range': `bytes ${start}-${size - 1}/${size}`, 'content-length': size - start });
      res.end(content.subarray(start)); return true;
    }
    res.setHeader('content-length', size);
    if (hold) res.write(content.subarray(0, half)); else res.end(content);
    return true;
  };
  const f = await fixture(false, undefined, { respond });
  try {
    const saveInRoot = () => f.app.evaluate(({ session }, root) => {
      session.fromPartition('persist:setdown-browser').on('will-download', (_event, item) => { if (!item.getSavePath()) item.setSavePath(`${root}/${item.getFilename()}`); });
    }, f.root);
    const openList = async () => {
      await f.page.getByRole('button', { name: 'Toggle Folder Tools' }).click();
      await f.page.getByRole('button', { name: 'Browser', exact: true }).click();
      await f.page.getByRole('button', { name: 'Downloads', exact: true }).click();
    };
    const received = (name: string) => f.page.evaluate(async name => (await window.marktex.browser.downloads()).find(item => item.name === name)?.received ?? 0, name);
    await saveInRoot();
    await f.page.evaluate(url => window.marktex.openLink(url), `${f.origin}/first`);
    await expect(f.page.getByRole('tab', { name: /Research page/ })).toBeVisible();
    await openList();
    await f.app.evaluate(({ webContents }, origin) => {
      const page = webContents.getAllWebContents().find(wc => wc.getURL() === `${origin}/first`)!;
      page.downloadURL(`${origin}/vouched.bin`); page.downloadURL(`${origin}/plain.bin`);
    }, f.origin);
    const vouched = () => f.page.locator('.download').filter({ hasText: 'vouched.bin' }), plain = () => f.page.locator('.download').filter({ hasText: 'plain.bin' });
    await expect(vouched()).toHaveAttribute('data-state', 'progressing');
    await expect(plain()).toHaveAttribute('data-state', 'progressing');
    await expect.poll(() => received('vouched.bin')).toBe(half);
    await expect.poll(() => received('plain.bin')).toBe(half);
    // The list is written a moment after it changes.
    await f.page.waitForTimeout(1500);

    await f.crash();
    hold = false;
    expect((await stat(path.join(f.root, 'vouched.bin'))).size).toBe(half);
    await saveInRoot();
    await openList();
    await expect(vouched()).toHaveAttribute('data-state', 'interrupted');
    await expect(plain()).toHaveAttribute('data-state', 'interrupted');
    // Continuing is offered only where it can be done.
    await expect(plain().getByRole('button', { name: 'Resume download: plain.bin', exact: true })).toHaveCount(0);
    const before = ranges.length;
    await vouched().getByRole('button', { name: 'Resume download: vouched.bin', exact: true }).click();
    await expect(vouched()).toHaveAttribute('data-state', 'completed');
    expect(Buffer.compare(await readFile(path.join(f.root, 'vouched.bin')), content)).toBe(0);
    // The server was asked for the rest only, on condition that the file is still the same version.
    expect(ranges.slice(before)).toEqual([{ url: '/vouched.bin', range: `bytes=${half}-`, validator: '"version-1"' }]);
    await expect(vouched()).toHaveCount(1);

    await plain().getByRole('button', { name: 'Download again: plain.bin', exact: true }).click();
    await expect(f.page.locator('.download[data-state="completed"]').filter({ hasText: 'plain.bin' })).toHaveCount(1);
    await expect(plain()).toHaveCount(1);
    expect(Buffer.compare(await readFile(path.join(f.root, 'plain.bin')), content)).toBe(0);
    expect(ranges.at(-1)).toEqual({ url: '/plain.bin', range: undefined, validator: undefined });
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});
