import { expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { fixture, evaluatePage, captureNativeMenus, chooseNativeMenu, pageContextMenu } from '../../support/browser/browser-fixture';
import { openApplicationMenu } from '../../support/electron/application-menu';
import type { TestApplication } from '../../support/electron/electron-app';

/** One site's port as a browser meets it: it counts the TLS greetings it receives and answers plain HTTP itself. */
async function plainSite(title: string, secure: 'refuse' | 'silent') {
  const sockets = new Set<net.Socket>(), seen = { secure: 0, plain: [] as string[] };
  const server = net.createServer(socket => {
    sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => undefined);
    socket.once('data', chunk => {
      // A TLS handshake record. "silent" keeps the connection open and says nothing, like a firewall that drops port 443.
      if (chunk[0] === 0x16) { seen.secure++; if (secure === 'refuse') socket.destroy(); return; }
      seen.plain.push(String(chunk).split(' ')[1]);
      const body = `<!doctype html><title>${title}</title><h1>${title}</h1>`;
      socket.end(`HTTP/1.1 200 OK\r\ncontent-type: text/html; charset=utf-8\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`);
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { port: (server.address() as net.AddressInfo).port, seen,
    pages: () => seen.plain.filter(url => url !== '/favicon.ico'),
    close() { for (const socket of sockets) socket.destroy(); return new Promise<void>(resolve => server.close(() => resolve())); } };
}
/** Record what the application asks in a message box, and answer with `globalThis.boxAnswer`. */
async function captureMessageBoxes(app: TestApplication) {
  await app.evaluate(({ dialog }) => {
    const state = globalThis as { boxes?: Array<{ message: string; detail?: string; buttons?: string[] }>; boxAnswer?: number };
    state.boxes = []; state.boxAnswer = 0;
    dialog.showMessageBox = (async (_owner: unknown, options: Electron.MessageBoxOptions) => {
      state.boxes!.push({ message: options.message, detail: options.detail, buttons: options.buttons });
      return { response: state.boxAnswer!, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  });
  return {
    answer: (response: number) => app.evaluate((_electron, response) => { (globalThis as { boxAnswer?: number }).boxAnswer = response; }, response),
    asked: () => app.evaluate(() => (globalThis as { boxes?: Array<{ message: string; detail?: string; buttons?: string[] }> }).boxes!),
  };
}

test('a name typed without a scheme is tried over HTTPS first, and over HTTP when that brings no page', async () => {
  test.setTimeout(120_000);
  const refusing = await plainSite('Plain site', 'refuse'), silent = await plainSite('Silent site', 'silent'), device = await plainSite('Device page', 'refuse');
  const f = await fixture(false, undefined, { realSecure: true,
    switches: () => [`--host-resolver-rules=MAP plain.setdown-test.org 127.0.0.1:${refusing.port}, MAP silent.setdown-test.org 127.0.0.1:${silent.port}, MAP nas 127.0.0.1:${device.port}`] });
  try {
    await f.page.evaluate(url => window.marktex.openLink(url), `${f.origin}/first`);
    await expect(f.page.getByRole('tab', { name: /Research page/ })).toHaveAttribute('aria-selected', 'true');
    const address = f.page.getByRole('textbox', { name: 'Address or file path', exact: true });
    const type = async (text: string) => { await address.fill(text); await address.press('Enter'); };
    const failed = f.page.locator('.editor-group.focused .browser-empty');

    // The site answers on its HTTP port only: the secure attempt fails, and the same address is opened over HTTP.
    await type('plain.setdown-test.org/docs');
    await expect(f.page.getByRole('tab', { name: 'Plain site' })).toHaveAttribute('aria-selected', 'true');
    await expect(address).toHaveValue('http://plain.setdown-test.org/docs');
    expect(refusing.seen.secure).toBeGreaterThan(0);
    expect(refusing.pages()).toEqual(['/docs']);
    await expect(failed).toHaveCount(0);

    // The site never answers on its secure port: the user does not wait for the connection to time out.
    const started = Date.now();
    await type('silent.setdown-test.org/guide');
    await expect(f.page.getByRole('tab', { name: 'Silent site' })).toHaveAttribute('aria-selected', 'true', { timeout: 15_000 });
    const waited = Date.now() - started;
    await expect(address).toHaveValue('http://silent.setdown-test.org/guide');
    expect(silent.seen.secure).toBeGreaterThan(0);
    expect(silent.pages()).toEqual(['/guide']);
    // HTTPS had its three seconds first.
    expect(waited).toBeGreaterThan(2500);

    // An address written with https:// is the user's choice of a secure connection: no HTTP is tried.
    await type('https://plain.setdown-test.org/secret');
    await expect(failed).toContainText('This page could not be opened');
    await expect(failed).toContainText('https://plain.setdown-test.org/secret');
    await expect(address).toHaveValue('https://plain.setdown-test.org/secret');
    await f.page.waitForTimeout(4000);
    expect(refusing.pages()).toEqual(['/docs']);
    await expect(failed).toContainText('https://plain.setdown-test.org/secret');

    // A device on the local network has no certificate: its name goes straight to HTTP.
    await type('nas:80/status');
    await expect(f.page.getByRole('tab', { name: 'Device page' })).toHaveAttribute('aria-selected', 'true');
    await expect(address).toHaveValue('http://nas/status');
    expect(device.seen.secure).toBe(0);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); await refusing.close(); await silent.close(); await device.close(); }
});

test('a certificate that cannot be verified is refused; the user may continue for this run, except to a site that demands verification', async () => {
  test.setTimeout(120_000);
  const lab = await mkdtemp(path.join(os.tmpdir(), 'setdown-certificate-'));
  const key = path.join(lab, 'key.pem'), certificate = path.join(lab, 'certificate.pem');
  // Signed by nobody the system trusts. www.paypal.com is on Chromium's built-in list of sites that demand verified connections.
  await promisify(execFile)('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2',
    '-keyout', key, '-out', certificate, '-subj', '/CN=Unverified test site', '-addext', 'subjectAltName=DNS:selfsigned.example,DNS:www.paypal.com']);
  let served = 0;
  const secure = createSecureServer({ key: await readFile(key), cert: await readFile(certificate) }, (_req: IncomingMessage, res: ServerResponse) => {
    served++; res.setHeader('content-type', 'text/html'); res.end('<!doctype html><title>Unverified site</title><h1>Reached</h1>');
  });
  await new Promise<void>(resolve => secure.listen(0, '127.0.0.1', resolve));
  const port = (secure.address() as net.AddressInfo).port;
  const f = await fixture(false, undefined, { realSecure: true,
    switches: () => [`--host-resolver-rules=MAP selfsigned.example 127.0.0.1:${port}, MAP www.paypal.com 127.0.0.1:${port}`] });
  try {
    await captureNativeMenus(f.app);
    const boxes = await captureMessageBoxes(f.app);
    await f.page.evaluate(url => window.marktex.openLink(url), `${f.origin}/first`);
    await expect(f.page.getByRole('tab', { name: /Research page/ })).toHaveAttribute('aria-selected', 'true');
    const address = f.page.getByRole('textbox', { name: 'Address or file path', exact: true });
    const type = async (text: string) => { await address.fill(text); await address.press('Enter'); };
    const failed = f.page.locator('.editor-group.focused .browser-empty');
    const proceed = failed.getByRole('button', { name: 'Continue anyway (unsafe)…', exact: true });
    const unverified = f.page.getByRole('button', { name: 'Certificate not verified', exact: true });

    await type('https://selfsigned.example/account');
    await expect(failed).toContainText('certificate could not be verified');
    await expect(proceed).toBeVisible();
    await expect(proceed).toHaveAttribute('title', /ERR_CERT_AUTHORITY_INVALID/);
    expect(served).toBe(0);
    // The question names the site and the risk; Cancel leaves the page refused.
    await proceed.click();
    await expect.poll(async () => (await boxes.asked()).length).toBe(1);
    expect((await boxes.asked())[0]).toMatchObject({ message: 'Continue to selfsigned.example?', buttons: ['Cancel', 'Continue'] });
    expect((await boxes.asked())[0].detail).toContain('until Setdown quits');
    await expect(proceed).toBeVisible();
    expect(served).toBe(0);
    await boxes.answer(1);
    await proceed.click();
    await expect(f.page.getByRole('tab', { name: 'Unverified site' })).toHaveAttribute('aria-selected', 'true');
    expect(await evaluatePage(f.app, 'https://selfsigned.example/account', 'document.querySelector("h1").textContent')).toBe('Reached');
    // While the page is shown, the address bar says that its certificate was not verified.
    await expect(unverified).toBeVisible();
    // Another page of the same site opens without a second question.
    await type('https://selfsigned.example/orders');
    await expect.poll(() => f.app.evaluate(({ webContents }) => webContents.getAllWebContents().some(wc => wc.getURL() === 'https://selfsigned.example/orders'))).toBe(true);
    await expect(unverified).toBeVisible();
    expect((await boxes.asked())).toHaveLength(2);

    // The user takes the exception back: the site is refused again.
    await unverified.click();
    await chooseNativeMenu(f.app, ['Stop Trusting This Site’s Certificate']);
    await expect(failed).toContainText('certificate could not be verified');
    await expect(unverified).toHaveCount(0);
    await expect(proceed).toBeVisible();

    // A site that demands verified connections: Chromium's own records say so, and no way past the error is offered.
    expect(await f.app.evaluate(({ net, session }) => new Promise<string>(resolve => {
      const request = net.request({ url: 'http://www.paypal.com/', session: session.fromPartition('persist:setdown-browser'), redirect: 'manual', cache: 'only-if-cached' });
      request.on('redirect', (status, _method, url) => { resolve(`${status} ${url}`); request.abort(); });
      request.on('response', response => resolve(`response ${response.statusCode}`)); request.on('error', error => resolve(`error ${error.message}`));
      request.end();
    }))).toBe('307 https://www.paypal.com/');
    const before = served;
    await type('https://www.paypal.com/signin');
    await expect(failed).toContainText('https://www.paypal.com/signin');
    await expect(failed).toContainText('certificate could not be verified');
    await f.page.waitForTimeout(4000);
    await expect(proceed).toHaveCount(0);
    expect(served).toBe(before);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); secure.closeAllConnections(); await new Promise<void>(resolve => secure.close(() => resolve())); await rm(lab, { recursive: true, force: true }); }
});

test('the chosen search engine answers typed words and "Search for", and is kept', async () => {
  test.setTimeout(150_000);
  const respond = (req: IncomingMessage, res: ServerResponse) => {
    const host = req.headers.host ?? '';
    if (!/duckduckgo\.com|search\.naver\.com/.test(host)) return false;
    const url = new URL(req.url!, `https://${host}`), query = url.searchParams.get('q') ?? url.searchParams.get('query') ?? '';
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><title>${host}: ${query}</title><p id="words">compiler design</p>`);
    return true;
  };
  const f = await fixture(false, undefined, { respond, secureHosts: ['duckduckgo.com', 'search.naver.com'] });
  try {
    await captureNativeMenus(f.app);
    await f.page.evaluate(url => window.marktex.openLink(url), `${f.origin}/first`);
    await expect(f.page.getByRole('tab', { name: /Research page/ })).toHaveAttribute('aria-selected', 'true');
    const address = f.page.getByRole('textbox', { name: 'Address or file path', exact: true });
    const type = async (text: string) => { await address.fill(text); await address.press('Enter'); };
    const choose = async (label: string) => {
      await openApplicationMenu(f.page, 'File');
      await chooseNativeMenu(f.app, ['Search Engine', label]);
    };

    await type('rust tutorial');
    await expect(address).toHaveValue('https://www.google.com/search?q=rust%20tutorial');
    await choose('DuckDuckGo');
    await type('rust tutorial');
    await expect(address).toHaveValue('https://duckduckgo.com/?q=rust%20tutorial');
    await expect(f.page.getByRole('tab', { name: 'duckduckgo.com: rust tutorial' })).toHaveAttribute('aria-selected', 'true');
    // Words selected on a page are searched with the same engine, and the menu says which.
    const results = 'https://duckduckgo.com/?q=rust%20tutorial';
    await expect.poll(() => evaluatePage(f.app, results, 'document.readyState')).toBe('complete');
    await evaluatePage(f.app, results, 'getSelection().selectAllChildren(document.getElementById("words")); true');
    await pageContextMenu(f.app, results, '#words');
    await chooseNativeMenu(f.app, ['Search DuckDuckGo for “compiler design”']);
    await expect(f.page.getByRole('tab', { name: 'duckduckgo.com: compiler design' })).toHaveAttribute('aria-selected', 'true');
    // A new web tab opens that engine's front page, not another engine's.
    await f.page.getByRole('button', { name: 'New web tab', exact: true }).click();
    await expect(address).toHaveValue('https://duckduckgo.com/');
    await expect.poll(() => f.app.evaluate(({ webContents }) => webContents.getAllWebContents()
      .filter(wc => wc.getURL() === 'https://duckduckgo.com/').map(wc => wc.getTitle()))).toEqual(['duckduckgo.com:']);

    // The choice is the user's setting: the next run searches the same way.
    await f.restart();
    await f.page.evaluate(url => window.marktex.openLink(url), `${f.origin}/second`);
    await expect(f.page.getByRole('tab', { name: /Second page/ })).toHaveAttribute('aria-selected', 'true');
    await f.page.getByRole('textbox', { name: 'Address or file path', exact: true }).fill('한글 검색');
    await f.page.getByRole('textbox', { name: 'Address or file path', exact: true }).press('Enter');
    await expect(f.page.getByRole('textbox', { name: 'Address or file path', exact: true })).toHaveValue(`https://duckduckgo.com/?q=${encodeURIComponent('한글 검색')}`);
    await openApplicationMenu(f.page, 'File');
    await chooseNativeMenu(f.app, ['Search Engine', 'Naver']);
    await f.page.getByRole('textbox', { name: 'Address or file path', exact: true }).fill('날씨');
    await f.page.getByRole('textbox', { name: 'Address or file path', exact: true }).press('Enter');
    await expect(f.page.getByRole('tab', { name: 'search.naver.com: 날씨' })).toHaveAttribute('aria-selected', 'true');
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});
