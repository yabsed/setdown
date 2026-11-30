import { afterEach, expect, test, vi } from 'vitest';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { ServerRegistry } from './server-registry';
import { openOrSetAside, unreadableNotice } from './unreadable-settings';

const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const folder = async () => { const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-unreadable-')); roots.push(root); return root; };

test('a settings file with one value that is not understood is kept aside, and language settings start from their defaults', async () => {
  const root = await folder(), file = path.join(root, 'language-servers.json');
  const written = JSON.stringify({ version: 1, servers: { clangd: { enabled: 'yes' } }, custom: [], preferred: {} });
  await writeFile(file, written);
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
  // Read as it is, the file stops every language.
  expect(() => new ServerRegistry(root)).toThrow('Invalid language server options.');
  const opened = openOrSetAside(file, () => new ServerRegistry(root), new Date(2026, 10, 30, 7, 8, 9, 123));
  // The defaults are in use, downloads included.
  expect(opened.value.automaticInstall()).toBe(true);
  expect(opened.value.definitions().some(definition => definition.id === 'clangd')).toBe(true);
  // Nothing the person wrote is lost: the file is beside where it was, under a name that says when.
  const kept = path.join(root, 'language-servers.unreadable-2026-11-30-07-08-09.json');
  expect(opened.unreadable).toEqual({ file, kept, reason: 'Invalid language server options.' });
  expect(await readFile(kept, 'utf8')).toBe(written);
  expect((await readdir(root)).sort()).toEqual(['language-servers.unreadable-2026-11-30-07-08-09.json']);
  expect(unreadableNotice(opened.unreadable!)).toBe(`Your language settings could not be read, so the defaults are in use. The file was kept as language-servers.unreadable-2026-11-30-07-08-09.json in ${root}.`);
  expect(warned).toHaveBeenCalledOnce();
  // The next start reads no broken file and says nothing.
  expect(openOrSetAside(file, () => new ServerRegistry(root)).unreadable).toBeUndefined();
});

test('a file that is not JSON at all is handled the same way, and a readable file is left alone', async () => {
  const root = await folder(), file = path.join(root, 'language-servers.json');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await writeFile(file, '{ "version": 1, "servers": {');
  const opened = openOrSetAside(file, () => new ServerRegistry(root));
  expect(opened.unreadable?.kept).toMatch(/language-servers\.unreadable-[\d-]+\.json$/);
  await writeFile(file, JSON.stringify({ version: 1, servers: {}, custom: [], preferred: {}, automaticInstall: false }));
  const again = openOrSetAside(file, () => new ServerRegistry(root));
  expect(again.unreadable).toBeUndefined();
  expect(again.value.automaticInstall()).toBe(false);
});
