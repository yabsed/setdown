import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { LOCAL_PAGE_SCHEME, LocalPages } from './local-pages';

let root: string, pages: LocalPages;
const page = (file: string) => `view-page:${pathToFileURL(file).href}`;
const get = (url: string, headers: Record<string, string> = {}, method = 'GET') => pages.handle(new Request(url, { method, headers }));
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'setdown-local-pages-'));
  await mkdir(path.join(root, 'site', 'img'), { recursive: true });
  await writeFile(path.join(root, 'site', 'index.html'), '<!doctype html><link rel="stylesheet" href="style.css"><p>0123456789</p>');
  await writeFile(path.join(root, 'site', 'style.css'), 'p { color: red }');
  await writeFile(path.join(root, 'site', 'app.js'), 'window.ran = true');
  await writeFile(path.join(root, 'site', 'img', 'a b#1.png'), 'png');
  await writeFile(path.join(root, 'site', 'font.woff2'), 'font');
  await writeFile(path.join(root, 'secret.txt'), 'TOP-SECRET');
  pages = new LocalPages(path.join(root, 'profile', 'local.key'));
});
afterEach(() => rm(root, { recursive: true, force: true }));

test('gives each file an address of its own and shows the page address in its place', async () => {
  const index = path.join(root, 'site', 'index.html'), internal = pages.internal(`${page(index)}?a=1#top`);
  const url = new URL(internal);
  expect(url.protocol).toBe(`${LOCAL_PAGE_SCHEME}:`); expect(url.hostname).toMatch(/^k[0-9a-f]{40}$/);
  expect(url.pathname).toBe(pathToFileURL(index).pathname); expect(url.search).toBe('?a=1'); expect(url.hash).toBe('#top');
  expect(pages.owns(internal)).toBe(true); expect(pages.loads(internal)).toBe(true);
  expect(pages.display(internal)).toBe(`${page(index)}?a=1#top`);
  // Another file is another site; the same file keeps its address, also for a later run with the same profile.
  expect(new URL(pages.internal(page(path.join(root, 'site', 'other.html')))).hostname).not.toBe(url.hostname);
  expect(new LocalPages(path.join(root, 'profile', 'local.key')).internal(page(index))).toBe(pages.internal(page(index)));
  expect(new LocalPages(path.join(root, 'other-profile', 'local.key')).internal(page(index))).not.toBe(pages.internal(page(index)));
  expect((await stat(path.join(root, 'profile', 'local.key'))).mode & 0o777).toBe(0o600);
  // A web address is nobody's page file.
  expect(pages.display('https://example.com/a.html')).toBe('https://example.com/a.html');
  expect(pages.loads('file:///etc/passwd')).toBe(false); expect(pages.loads('https://example.com/a.mhtml')).toBe(false);
  expect(() => pages.internal('file:///home/me/page.html')).toThrow(); expect(() => pages.internal('view-page:file:///etc/passwd')).toThrow();
});
test('a web archive loads from its real file address, where Chromium keeps its scripts off', () => {
  const archive = path.join(root, 'saved page.mhtml'), file = pathToFileURL(archive).href;
  expect(pages.internal(page(archive))).toBe(file);
  expect(pages.loads(file)).toBe(true); expect(pages.owns(file)).toBe(false);
  expect(pages.display(file)).toBe(page(archive));
});
test('serves a file only under its own key and sends a page to its neighbours by redirect', async () => {
  const index = pages.internal(page(path.join(root, 'site', 'index.html'))), key = new URL(index).hostname;
  // Before any page was shown, nobody holds a key: a guess gets nothing, not even for a file that exists.
  const css = `${LOCAL_PAGE_SCHEME}://${key}${pathToFileURL(path.join(root, 'site', 'style.css')).pathname}`;
  expect((await get(css)).status).toBe(404);
  const shown = await get(index);
  expect(shown.status).toBe(200); expect(shown.headers.get('content-type')).toBe('text/html');
  expect(shown.headers.get('cache-control')).toBe('no-store'); expect(shown.headers.get('access-control-allow-origin')).toBeNull();
  expect(await shown.text()).toContain('0123456789');
  // The page's relative address arrives under the page's key and is answered with the file's own address.
  const redirect = await get(`${index.replace('index.html', 'app.js')}?v=2`);
  expect(redirect.status).toBe(307);
  const own = redirect.headers.get('location')!;
  expect(new URL(own).hostname).not.toBe(key); expect(own.endsWith('/app.js?v=2')).toBe(true);
  expect(await (await get(own)).text()).toBe('window.ran = true');
  // A style sheet is answered where it was asked for: the fonts it names are then asked for at the page's site too.
  const sheet = await get(`${css}?v=2`);
  expect(sheet.status).toBe(200); expect(sheet.headers.get('content-type')).toBe('text/css');
  expect(await sheet.text()).toBe('p { color: red }');
  // The same goes for a file anywhere else: it can be shown, and its site is not the page's site.
  const secret = await get(`${LOCAL_PAGE_SCHEME}://${key}${pathToFileURL(path.join(root, 'secret.txt')).pathname}`);
  expect(secret.status).toBe(307); expect(new URL(secret.headers.get('location')!).hostname).not.toBe(key);
  expect((await get(secret.headers.get('location')!)).headers.get('access-control-allow-origin')).toBeNull();
  // A key that was never issued, a missing file and a folder bring nothing.
  expect((await get(`${LOCAL_PAGE_SCHEME}://k${'0'.repeat(40)}${pathToFileURL(path.join(root, 'secret.txt')).pathname}`)).status).toBe(404);
  expect((await get(pages.internal(page(path.join(root, 'site', 'missing.html'))))).status).toBe(404);
  expect((await get(`${LOCAL_PAGE_SCHEME}://${key}${pathToFileURL(path.join(root, 'site')).pathname}`)).status).toBe(307);
  expect((await get(index, {}, 'POST')).status).toBe(405);
  expect(await readFile(path.join(root, 'secret.txt'), 'utf8')).toBe('TOP-SECRET');
});
test('names with spaces and reserved characters, fonts and byte ranges', async () => {
  const index = pages.internal(page(path.join(root, 'site', 'index.html')));
  await get(index);
  const image = await get(pages.internal(page(path.join(root, 'site', 'index.html'))).replace('index.html', 'img/a%20b%231.png'));
  const location = image.headers.get('location')!;
  expect(image.status).toBe(307);
  const served = await get(location);
  expect(served.headers.get('content-type')).toBe('image/png'); expect(await served.text()).toBe('png');
  // A font is used only when it comes from the page's own site: it is answered there, with no redirect.
  const font = await get(index.replace('index.html', 'font.woff2'));
  expect(font.status).toBe(200); expect(font.headers.get('content-type')).toBe('font/woff2');
  expect(font.headers.get('access-control-allow-origin')).toBeNull();
  const size = (await stat(path.join(root, 'site', 'index.html'))).size;
  const part = await get(index, { range: 'bytes=2-5' });
  expect(part.status).toBe(206); expect(part.headers.get('content-range')).toBe(`bytes 2-5/${size}`); expect(await part.text()).toBe('doct');
  const tail = await get(index, { range: 'bytes=-4' });
  expect(tail.status).toBe(206); expect(await tail.text()).toBe('</p>');
  const open = await get(index, { range: `bytes=${size - 2}-` });
  expect(await open.text()).toBe('p>'); expect(open.headers.get('content-length')).toBe('2');
  const beyond = await get(index, { range: `bytes=${size}-` });
  expect(beyond.status).toBe(416); expect(beyond.headers.get('content-range')).toBe(`bytes */${size}`);
  const head = await get(index, {}, 'HEAD');
  expect(head.status).toBe(200); expect(head.headers.get('content-length')).toBe(String(size)); expect(await head.text()).toBe('');
});
