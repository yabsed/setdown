import { expect, test } from '@playwright/test';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { electron, disposeApplication, focusApplication } from '../../support/electron/electron-app';
import { markRepositoryRoot } from '../../support/project/repository-marker';
import { openApplicationMenu } from '../../support/electron/application-menu';
const require = createRequire(import.meta.url);
const catalogSize = new Set([
  ...require('../../../src/main/language/catalog/mason.json').packages,
  ...require('../../../src/main/language/catalog/profiles.json').profiles,
  ...require('../../../src/main/language/catalog/zed-profiles.json').profiles,
].map((entry: { id: string }) => entry.id)).size;

test('the tool list holds what is set up, a search reaches every tool, and an imported connection stays repairable', async ({}, testInfo) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-language-sidebar-'));
  const file = path.join(root, 'notes.txt'), executable = path.join(root, 'manual-server'), definition = path.join(root, 'connection.json');
  await writeFile(file, 'Keep editing while managing language support.\n');
  await writeFile(executable, '#!/bin/sh\nexit 0\n'); await chmod(executable, 0o755);
  await writeFile(definition, JSON.stringify({ id: 'manual-fixture', name: 'Manual Fixture', launch: { kind: 'native', command: executable, args: [] },
    languages: [{ languageId: 'manualfixture', monacoId: 'plaintext', extensions: ['.manualfixture'] }], rootMarkers: [] }));
  const { ELECTRON_RUN_AS_NODE: _ignored, ...env } = process.env;
  const application = await electron.launch({ args: ['.', file], env: { ...env, HOME: root,
    XDG_CONFIG_HOME: path.join(root, 'config'), PATH: '', CONDA_PREFIX: '', VIRTUAL_ENV: '',
    CARGO_HOME: path.join(root, '.cargo'), GOPATH: path.join(root, 'go'), GOBIN: '',
    PIPX_BIN_DIR: '', UV_TOOL_BIN_DIR: '', XDG_BIN_HOME: '', npm_config_prefix: '', NPM_CONFIG_PREFIX: '',
    SETDOWN_LSP_INHERIT_ENV: '1' } });
  try {
    const page = await application.firstWindow(); await focusApplication(application);
    await openApplicationMenu(page, 'Edit');
    await page.getByRole('menuitem', { name: 'Language Support…', exact: true }).click();
    await page.getByRole('region', { name: 'Language Support', exact: true }).getByRole('button', { name: /^Advanced/ }).click();
    const panel = page.getByRole('region', { name: 'Language Support', exact: true });
    const detected = panel.locator('[data-group="detected"]');
    const available = panel.locator('[data-group="available"]');
    await expect(detected.locator('.server')).toHaveCount(3);
    await expect(detected.locator('[data-server-id="typescript-language-server"]')).toContainText('Included');
    await expect(detected.locator('[data-server-id="pyright"]')).toContainText('Pyright');
    await expect(detected.locator('[data-server-id="notebook-python"]')).toContainText('Notebook Python');
    await expect(detected.getByRole('img', { name: 'Python logo' })).toHaveCount(2);
    await detected.locator('[data-server-id="notebook-python"]').click();
    await expect(panel).toContainText('Analysis and execution share that environment.');
    await expect(panel.getByRole('button', { name: 'Restart servers in this window' })).toHaveCount(0);
    await panel.getByRole('button', { name: 'Back to language tools' }).click();
    // Nothing else is set up, and nothing was looked up: the other tools are one search away.
    await expect(available).toHaveCount(0);
    await expect(panel).toContainText('Search to reach every tool Setdown knows.');
    await panel.getByRole('searchbox').fill('svelte');
    // Shared extension servers also support Svelte; select the primary server by its stable identity.
    const svelte = available.locator('[data-server-id="svelte-language-server"]');
    await expect(svelte).toHaveCount(1);
    await expect(svelte).toBeVisible();
    await expect(svelte).toContainText('Installs when needed');
    await expect(svelte.getByRole('img', { name: 'Svelte logo' })).toBeVisible();
    await svelte.click();
    // Svelte is a supported language: its tool needs no question before it is downloaded.
    await expect(panel.locator('.state')).toHaveText('Installs when needed');
    await expect(panel.getByRole('button', { name: 'Choose program…', exact: true })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Install', exact: true })).toHaveCount(0);
    await panel.getByRole('button', { name: 'Back to language tools' }).click();
    // Outside the supported languages the same kind of tool waits to be asked for.
    await panel.getByRole('searchbox').fill('zls');
    await expect(available.locator('[data-server-id="zls"]')).toContainText('Asks before installing');
    await available.locator('[data-server-id="zls"]').click();
    await expect(panel.getByRole('button', { name: 'Install', exact: true })).toBeVisible();
    await panel.getByRole('button', { name: 'Back to language tools' }).click();
    await panel.getByRole('searchbox').fill('apex-language-server');
    await expect(panel.locator('.server')).toHaveCount(0); // No connection profile: it cannot run, so it is not offered.
    await expect(panel).toContainText('No matching tools.');
    await application.evaluate(({ dialog }, definition) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [definition] })) as typeof dialog.showOpenDialog;
    }, definition);
    await panel.getByRole('button', { name: 'Import a connection (JSON)…', exact: true }).click();
    await expect(panel.getByRole('searchbox')).toHaveValue('');
    const own = panel.locator('[data-group="manual"]');
    await expect(own.locator('summary')).toContainText('Your connections');
    // Finding a program is not evidence that initialization succeeded.
    await expect(own.locator('[data-server-id="manual-fixture"]')).toContainText('Your connection');
    const editor = page.locator('.editor-surface').getByRole('textbox', { name: 'Editor content' });
    await editor.press('Control+End'); await editor.pressSequentially('No modal focus trap.');
    await editor.press('Control+s');
    await expect.poll(() => readFile(file, 'utf8')).toContain('No modal focus trap.');
    await rm(executable);
    await panel.getByRole('button', { name: 'Check again for installed tools' }).click();
    const missing = panel.locator('.server-group').filter({ hasText: 'Needs attention' });
    await expect(missing).toContainText('Manual Fixture'); await expect(missing).toContainText('Program not found');
    await page.screenshot({ path: testInfo.outputPath('language-sidebar.png') });
    await application.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('preview-theme-night')?.click());
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'night');
    await page.screenshot({ path: testInfo.outputPath('language-sidebar-dark.png') });
    await missing.getByRole('button').click();
    await panel.screenshot({ path: testInfo.outputPath('language-server-details.png') });
    await expect(panel.getByRole('button', { name: 'Choose program…', exact: true })).toBeVisible();
    await panel.getByRole('button', { name: 'Remove connection' }).click();
    await expect(panel.locator('[data-server-id="manual-fixture"]')).toHaveCount(0);
    await page.getByRole('button', { name: 'Language Support', exact: true }).click();
    await expect(panel).toHaveCount(0);
    await page.getByRole('button', { name: 'Language Support', exact: true }).click();
    await panel.getByRole('button', { name: /^Advanced/ }).click();
    await expect(panel.getByRole('searchbox')).toBeFocused();
    await panel.getByRole('searchbox').fill('query');
    await panel.getByRole('searchbox').press('Escape');
    await expect(panel.getByRole('searchbox')).toHaveValue('');
    // Escape leaves one level at a time: the search, the list, then the panel.
    await panel.getByRole('searchbox').press('Escape');
    await expect(panel.getByRole('heading', { name: 'Language settings' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Language Support', exact: true })).toBeFocused();
  } finally { await disposeApplication(application); await rm(root, { recursive: true, force: true }); }
});

test('installing a server while editing and rescanning connects the current model without replacing healthy sessions', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-auto-language-'));
  const file = path.join(root, 'hello.go'), log = path.join(root, 'server.jsonl');
  const executable = path.join(root, '.local/bin/gopls');
  const settings=path.join(root,'config','Setdown');await mkdir(settings,{recursive:true});
  await writeFile(path.join(settings,'language-servers.json'),JSON.stringify({version:1,servers:{gopls:{automaticInstall:false}},custom:[],preferred:{}}));
  await writeFile(file, 'package main\nfunc main() {}\n');
  const messages = async () => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line));
  const { ELECTRON_RUN_AS_NODE: _ignored, ...env } = process.env;
  const application = await electron.launch({ args: ['.', file], env: { ...env,
    HOME: root, XDG_CONFIG_HOME: path.join(root, 'config'), PATH: path.join(root, '.local/bin') + ':/usr/bin:/bin',
    CONDA_PREFIX: '', VIRTUAL_ENV: '', CARGO_HOME: path.join(root, '.cargo'), GOPATH: path.join(root, 'go'),
    GOBIN: '', PIPX_BIN_DIR: '', UV_TOOL_BIN_DIR: '', XDG_BIN_HOME: '', SETDOWN_LSP_INHERIT_ENV: '1' } });
  try {
    const page = await application.firstWindow(); await focusApplication(application);
    await expect(page.locator('.editor-host')).toHaveAttribute('data-language-server', 'unavailable');
    await expect(page.locator('.editor-host [role="status"]')).toHaveCount(0);
    const editor = page.locator('.editor-surface').getByRole('textbox', { name: 'Editor content' });
    await editor.press('Control+End'); await editor.pressSequentially('// edited before connection');
    await mkdir(path.dirname(executable), { recursive: true });
    await writeFile(executable, `#!${process.execPath}\n
      const fs = require('node:fs');
      const {createMessageConnection, StreamMessageReader, StreamMessageWriter} = require(${JSON.stringify(require.resolve('vscode-jsonrpc/node'))});
      const log = (method, params) => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({method, params, pid:process.pid})+'\\n');
      const c = createMessageConnection(new StreamMessageReader(process.stdin), new StreamMessageWriter(process.stdout));
      c.onRequest('initialize', params => {log('initialize',params); return {capabilities:{textDocumentSync:{openClose:true,change:1},hoverProvider:true}}});
      c.onNotification('textDocument/didOpen', params => log('open',params));
      c.onNotification('textDocument/didChange', params => log('change',params));
      c.onRequest('textDocument/hover', () => ({contents:{kind:'plaintext',value:'automatic Go server'}}));
      c.onRequest('shutdown', () => {log('shutdown',null); return null});
      c.onNotification('exit', () => process.exit(0)); c.listen();
    `); await chmod(executable, 0o755);
    await openApplicationMenu(page, 'Edit');
    await page.getByRole('menuitem', { name: 'Language Support…', exact: true }).click();
    await page.getByRole('region', { name: 'Language Support', exact: true }).getByRole('button', { name: /^Advanced/ }).click();
    const management = page.getByRole('region', { name: 'Language Support', exact: true });
    await management.getByRole('searchbox').fill('gopls');
    // The list does not look for programs. Downloads are off for gopls, and that is all it says.
    await expect(management.locator('[data-server-id="gopls"]')).toContainText('Downloads off');
    await expect(management.getByRole('img', { name: 'Go logo' })).toBeVisible();
    await management.getByRole('button', { name: 'Check again for installed tools' }).click();
    await management.locator('.server-list button').click();
    await expect(management.locator('.state')).toHaveText('Found on this computer');
    await expect(management.locator('.details code').first()).toHaveText(executable);
    await expect.poll(async () => (await messages()).filter(m => m.method === 'open').length).toBe(1);
    expect((await messages()).find(m => m.method === 'open').params.textDocument.text).toContain('// edited before connection');
    const originalPid = (await messages())[0].pid;
    await management.getByRole('button', { name: 'Check again for installed tools' }).click();
    await expect(management.getByRole('button', { name: 'Check again for installed tools' })).toBeEnabled();
    await management.getByRole('button', { name: 'Back to language tools' }).click();
    await management.getByRole('searchbox').fill('pyright'); await management.locator('[data-server-id="pyright"]').click();
    await management.getByRole('button', { name: 'Disable by default', exact: true }).click();
    await expect(management.locator('.state')).toHaveText('Included');
    await management.getByRole('button', { name: 'Close language support' }).click();
    await editor.press('Control+End'); await editor.pressSequentially('// still connected');
    await expect.poll(async () => (await messages()).filter(m => m.method === 'change').length).toBeGreaterThan(0);
    expect(new Set((await messages()).map(m => m.pid))).toEqual(new Set([originalPid]));
    expect((await messages()).filter(m => m.method === 'initialize')).toHaveLength(1);
    expect((await messages()).filter(m => m.method === 'shutdown')).toHaveLength(0);
    await editor.press('Control+z'); await editor.press('Control+s');
    await expect.poll(() => readFile(file, 'utf8')).toContain('// edited before connection');
  } finally { await disposeApplication(application); await rm(root, { recursive: true, force: true }); }
});

test('Zed rejects a broken Rust shim and connects its cached server without the global executable scan', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-zed-rust-'));
  const file = path.join(root, 'main.rs'), log = path.join(root, 'server.jsonl'), probe = path.join(root, 'probe');
  const bin = path.join(root, 'bin'), config = path.join(root, 'config');
  const cache = path.join(config, 'Setdown/language-packages/servers/rust-analyzer');
  await markRepositoryRoot(root); await mkdir(bin); await mkdir(cache, { recursive: true });
  await writeFile(file, 'fn main() {}\n');
  await writeFile(path.join(config, 'Setdown/language-packages/catalog.json'), JSON.stringify({ version: 1, checked: Date.now(), packages: [] }));
  const broken = path.join(bin, 'rust-analyzer'), cached = path.join(cache, 'rust-analyzer-test');
  await writeFile(broken, `#!${process.execPath}\nrequire('node:fs').appendFileSync(${JSON.stringify(probe)}, process.argv.slice(2).join(' ')+'\\n'); process.exit(1);\n`);
  await chmod(broken, 0o755);
  await writeFile(cached, `#!${process.execPath}\n
    const fs = require('node:fs');
    const {createMessageConnection, StreamMessageReader, StreamMessageWriter} = require(${JSON.stringify(require.resolve('vscode-jsonrpc/node'))});
    const c = createMessageConnection(new StreamMessageReader(process.stdin), new StreamMessageWriter(process.stdout));
    const log = (method, params) => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({method,params})+'\\n');
    c.onRequest('initialize', params => {log('initialize',params); return {capabilities:{textDocumentSync:{openClose:true,change:1}}}});
    c.onNotification('textDocument/didOpen', params => log('open',params));
    c.onNotification('textDocument/didChange', params => log('change',params));
    c.onRequest('shutdown', () => null); c.onNotification('exit', () => process.exit(0)); c.listen();
  `);
  await chmod(cached, 0o755);
  const { ELECTRON_RUN_AS_NODE: _ignored, ...env } = process.env;
  const application = await electron.launch({ args: ['.', file], env: { ...env, HOME: root, XDG_CONFIG_HOME: config,
    PATH: bin + ':/usr/bin:/bin', CONDA_PREFIX: '', VIRTUAL_ENV: '', SETDOWN_LSP_INHERIT_ENV: '1', SETDOWN_RUST_ANALYZER_PATH: '' } });
  try {
    const page = await application.firstWindow(); await focusApplication(application);
    // The first start of a tool after the application's own: the wait the other language specs give it (five seconds were not enough in a full contract run).
    await expect(page.locator('.editor-host')).toHaveAttribute('data-language-server', 'ready', { timeout: 25_000 });
    expect(await readFile(probe, 'utf8')).toContain('--help');
    const messages = async () => (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    await expect.poll(async () => (await messages()).filter(m => m.method === 'open').length).toBe(1);
    const editor = page.locator('.editor-surface').getByRole('textbox', { name: 'Editor content' });
    await editor.press('Control+End'); await page.keyboard.insertText('// unsaved');
    await expect.poll(async () => (await messages()).some(m => m.method === 'change' && m.params.contentChanges[0].text.includes('// unsaved'))).toBe(true);
    expect(await readFile(file, 'utf8')).toBe('fn main() {}\n');
    await editor.press('Control+z'); await editor.press('Control+s');
    // Monaco starts another typing undo group at the space in "// unsaved".
    await expect.poll(() => readFile(file, 'utf8')).toBe('fn main() {}\n//');
    await editor.press('Control+z'); await editor.press('Control+s');
    await expect.poll(() => readFile(file, 'utf8')).toBe('fn main() {}\n');
    expect((await messages()).filter(m => m.method === 'initialize')).toHaveLength(1);
  } finally { await disposeApplication(application); await rm(root, { recursive: true, force: true }); }
});

test('Edit menu imports a new server, negotiates Full sync, and reconnects the same unsaved model with Undo intact', async ({}, testInfo) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-custom-language-'));
  const file = path.join(root, 'main.custom'), log = path.join(root, 'messages.jsonl');
  const server = path.join(root, 'server.cjs'), definition = path.join(root, 'connection.json');
  await writeFile(file, 'bad\n'); await writeFile(path.join(root, 'custom.project'), '');
  await writeFile(server, `
    const fs = require('node:fs');
    const {createMessageConnection, StreamMessageReader, StreamMessageWriter} = require(${JSON.stringify(require.resolve('vscode-jsonrpc/node'))});
    const c = createMessageConnection(new StreamMessageReader(process.stdin), new StreamMessageWriter(process.stdout));
    const log = (method, params) => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({method, params})+'\\n');
    let document;
    const diagnose = () => {
      const diagnostic = {range:{start:{line:0,character:0},end:{line:0,character:3}},severity:1,message:'Current error'};
      c.sendNotification('textDocument/publishDiagnostics', {uri:document.uri, diagnostics:[{...diagnostic,message:'Unversioned'}]});
      c.sendNotification('textDocument/publishDiagnostics', {uri:document.uri, version:document.version-1, diagnostics:[{...diagnostic,message:'Stale'}]});
      c.sendNotification('textDocument/publishDiagnostics', {uri:document.uri, version:document.version, diagnostics:document.text.startsWith('bad')?[diagnostic]:[]});
    };
    c.onRequest('initialize', p => { log('initialize', p); return {capabilities:{positionEncoding:'utf-16', textDocumentSync:{openClose:true,change:1,save:{includeText:true}},hoverProvider:true}}; });
    c.onNotification('initialized', async () => log('configuration', await c.sendRequest('workspace/configuration', {items:[{section:'custom.nested'}]})));
    c.onNotification('textDocument/didOpen', p => {log('open',p); document=p.textDocument; diagnose();});
    c.onNotification('textDocument/didChange', p => { log('change',p); document={...document,version:p.textDocument.version,text:p.contentChanges[0].text}; diagnose(); });
    c.onNotification('textDocument/didSave', p => log('save',p));
    c.onRequest('textDocument/hover', () => ({contents:{kind:'plaintext',value:document.text}}));
    c.onRequest('shutdown', () => null); c.onNotification('exit', () => process.exit(0)); c.listen();
  `);
  await writeFile(definition, JSON.stringify({ id: 'fixture-custom', name: 'Fixture Custom',
    launch: { kind: 'native', command: process.execPath, args: [server] },
    languages: [{ languageId: 'custom', monacoId: 'plaintext', extensions: ['.custom'] }],
    rootMarkers: ['custom.project'], settings: { custom: { nested: { enabled: true } } }, initializationOptions: { test: 'initialized' } }));
  const messages = async () => (await readFile(log, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const { ELECTRON_RUN_AS_NODE: _ignored, ...env } = process.env;
  const application = await electron.launch({ args: ['.', file], env: { ...env, XDG_CONFIG_HOME: path.join(root, 'config') } });
  try {
    const page = await application.firstWindow(); await focusApplication(application);
    const editor = page.locator('.editor-surface').getByRole('textbox', { name: 'Editor content' });
    await editor.press('Control+End'); await editor.pressSequentially('// unsaved');
    await openApplicationMenu(page, 'Edit');
    await page.getByRole('menuitem', { name: 'Language Support…', exact: true }).click();
    await page.getByRole('region', { name: 'Language Support', exact: true }).getByRole('button', { name: /^Advanced/ }).click();
    const management = page.getByRole('region', { name: 'Language Support', exact: true });
    await expect(management).toBeVisible();
    await expect(management.locator('[data-server-id="pyright"]')).toContainText('Included');
    expect(await management.locator('.server').count()).toBeLessThan(catalogSize);
    await expect(page.getByRole('dialog', { name: 'Language Support' })).toHaveCount(0);
    await expect(management.getByRole('searchbox')).toBeFocused();
    await expect(page.locator('.activity-bar button').nth(4)).toHaveAttribute('aria-label', 'Language Support');
    await management.screenshot({ path: testInfo.outputPath('language-support.png') });
    expect(await messages()).toHaveLength(0); // Viewing the catalog starts no process.
    await application.evaluate(({ dialog }, definition) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [definition] })) as typeof dialog.showOpenDialog;
    }, definition);
    await management.getByRole('button', { name: 'Import a connection (JSON)…', exact: true }).click();
    await management.getByRole('searchbox').fill('fixture-custom');
    await management.locator('.server-list button').click();
    await expect(management.locator('.state')).toHaveText('Your connection');
    await management.getByRole('button', { name: 'Enable by default', exact: true }).click();
    await expect(page.locator('.editor-host')).toHaveAttribute('data-language-server', 'ready');
    await expect.poll(async () => (await messages()).filter(m => m.method === 'open').length).toBe(1);
    const initial = await messages();
    expect(initial.find(m => m.method === 'open').params.textDocument.text).toBe('bad\n// unsaved');
    expect(initial.find(m => m.method === 'initialize').params.initializationOptions).toEqual({ test: 'initialized' });
    await expect.poll(async () => (await messages()).find(m => m.method === 'configuration')?.params).toEqual([{ enabled: true }]);
    await management.getByRole('button', { name: 'Close language support' }).click();
    await expect(page.locator('.squiggly-error')).toHaveCount(1);
    await editor.press('Control+Home'); await editor.press('Shift+End'); await editor.pressSequentially('fixed');
    await expect(page.locator('.squiggly-error')).toHaveCount(0);
    await editor.press('Control+s');
    await expect.poll(async () => (await messages()).filter(m => m.method === 'save').at(-1)?.params.text).toBe('fixed\n// unsaved');
    for (const message of (await messages()).filter(m => m.method === 'change')) {
      expect(message.params.contentChanges).toHaveLength(1); expect(message.params.contentChanges[0]).not.toHaveProperty('range');
    }
    // Reconfigure through the real management screen, then Undo the preceding edit.
    await openApplicationMenu(page, 'Edit');
    await page.getByRole('menuitem', { name: 'Language Support…', exact: true }).click();
    await page.getByRole('region', { name: 'Language Support', exact: true }).getByRole('button', { name: /^Advanced/ }).click();
    await management.getByRole('searchbox').fill('fixture-custom'); await management.locator('.server-list button').click();
    await management.getByText('Connection settings', { exact: true }).click();
    await management.getByText('Advanced server options (JSON)', { exact: true }).click();
    await management.getByLabel('Arguments, settings and initialization options').fill(JSON.stringify({ args: [server], settings: { custom: { nested: { enabled: false } } }, initializationOptions: { test: 'reconfigured' } }));
    await management.getByRole('button', { name: 'Apply settings', exact: true }).click();
    await expect.poll(async () => (await messages()).filter(m => m.method === 'open').length).toBe(2);
    expect((await messages()).filter(m => m.method === 'open').at(-1).params.textDocument.text).toBe('fixed\n// unsaved');
    await management.getByRole('button', { name: 'Close language support' }).click();
    await editor.press('Control+z'); await editor.press('Control+s');
    await expect.poll(() => readFile(file, 'utf8')).toBe('bad\n// unsaved');
    await expect(page.locator('.squiggly-error')).toHaveCount(1);
  } finally { await disposeApplication(application); await rm(root, { recursive: true, force: true }); }
});

test('an imported npm profile starts automatically and supplies completion without a connection form', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-profile-npm-'));
  const file = path.join(root, 'main.json'), log = path.join(root, 'messages.jsonl');
  const prefix = path.join(root, 'npm-global'), folder = path.join(prefix, 'lib/node_modules/vscode-langservers-extracted');
  await mkdir(folder, { recursive: true }); await mkdir(path.join(root, 'bin')); await mkdir(path.join(prefix, 'bin'));
  await symlink(process.execPath, path.join(root, 'bin/node'));
  await writeFile(file, '{ "answer": 1 }\n');
  await writeFile(path.join(folder, 'package.json'), JSON.stringify({ name: 'vscode-langservers-extracted', bin: { 'vscode-json-language-server': './cli.cjs' } }));
  // What `npm install -g` leaves: the package under lib/node_modules and its command in the prefix's bin,
  // which is on PATH wherever npm is. The project engine that serves JSON looks for the command there.
  await symlink('../lib/node_modules/vscode-langservers-extracted/cli.cjs', path.join(prefix, 'bin/vscode-json-language-server'));
  await writeFile(path.join(folder, 'cli.cjs'), `#!/usr/bin/env node
    const fs = require('node:fs');
    const {createMessageConnection, StreamMessageReader, StreamMessageWriter} = require(${JSON.stringify(require.resolve('vscode-jsonrpc/node'))});
    const c = createMessageConnection(new StreamMessageReader(process.stdin), new StreamMessageWriter(process.stdout));
    const log = (method, params) => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({method,params,pid:process.pid,args:process.argv.slice(2)})+'\\n');
    c.onRequest('initialize', p => {log('initialize',p); return {capabilities:{textDocumentSync:{openClose:true,change:1},completionProvider:{triggerCharacters:['.']}}}});
    c.onNotification('textDocument/didOpen', p => log('open',p));
    c.onNotification('textDocument/didChange', p => log('change',p));
    c.onRequest('textDocument/completion', () => [{label:'profileCompletion',kind:6,insertText:'profileCompletion'}]);
    c.onRequest('shutdown', () => null); c.onNotification('exit', () => process.exit(0)); c.listen();
  `);
  await chmod(path.join(folder, 'cli.cjs'), 0o755);
  const messages = async () => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line));
  const { ELECTRON_RUN_AS_NODE: _ignored, ...env } = process.env;
  const application = await electron.launch({ args: ['.', file], env: { ...env, HOME: root, XDG_CONFIG_HOME: path.join(root, 'config'),
    PATH: [path.join(root, 'bin'), path.join(prefix, 'bin')].join(path.delimiter), npm_config_prefix: prefix, NPM_CONFIG_PREFIX: prefix,
    CONDA_PREFIX: '', VIRTUAL_ENV: '', CARGO_HOME: path.join(root, '.cargo'), GOPATH: path.join(root, 'go'),
    GOBIN: '', PIPX_BIN_DIR: '', UV_TOOL_BIN_DIR: '', XDG_BIN_HOME: '', SETDOWN_LSP_INHERIT_ENV: '1' } });
  try {
    const page = await application.firstWindow(); await focusApplication(application);
    // The first start of a tool after the application's own: the wait the other language specs give it (five seconds were not enough in a full contract run).
    await expect(page.locator('.editor-host')).toHaveAttribute('data-language-server', 'ready', { timeout: 25_000 });
    await expect.poll(async () => (await messages()).filter(m => m.method === 'open').length).toBe(1);
    const original = (await messages())[0];
    expect(original.args).toEqual(['--stdio']); expect(original.params.initializationOptions.provideFormatter).toBe(true);
    expect((await messages()).find(m => m.method === 'open').params.textDocument.languageId).toBe('json');
    const editor = page.locator('.editor-surface').getByRole('textbox', { name: 'Editor content' });
    await editor.press('Control+End'); await editor.press('Control+Space');
    await expect(page.locator('.suggest-widget')).toContainText('profileCompletion');
    await editor.press('Escape'); await editor.pressSequentially('unsaved');
    await openApplicationMenu(page, 'Edit');
    await page.getByRole('menuitem', { name: 'Language Support…', exact: true }).click();
    await page.getByRole('region', { name: 'Language Support', exact: true }).getByRole('button', { name: /^Advanced/ }).click();
    const management = page.getByRole('region', { name: 'Language Support', exact: true });
    await management.getByRole('searchbox').fill('json-lsp'); await management.locator('.server-list button').click();
    await expect(management.locator('.state')).toHaveText('Found on this computer');
    // The command that runs, as the panel names it.
    await expect(management.locator('.details code').first()).toHaveText(path.join(prefix, 'bin/vscode-json-language-server'));
    await management.getByRole('button', { name: 'Check again for installed tools' }).click();
    await expect(management.getByRole('button', { name: 'Check again for installed tools' })).toBeEnabled();
    expect(new Set((await messages()).map(m => m.pid))).toEqual(new Set([original.pid]));
    await management.getByRole('button', { name: 'Close language support' }).click();
    await editor.press('Control+z'); await editor.press('Control+s');
    await expect.poll(() => readFile(file, 'utf8')).toBe('{ "answer": 1 }\n');
  } finally { await disposeApplication(application); await rm(root, { recursive: true, force: true }); }
});
