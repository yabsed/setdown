import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SearchEngineStore } from './search-engine-store';

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'setdown-search-engine-')); });
afterEach(() => rm(root, { recursive: true, force: true }));
test('keeps the chosen engine and falls back to the default for anything it does not know', async () => {
  const file = path.join(root, 'settings', 'search-engine.json'), store = new SearchEngineStore(file);
  expect(store.load()).toBe('google');
  store.set('duckduckgo');
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ engine: 'duckduckgo' });
  expect(new SearchEngineStore(file).load()).toBe('duckduckgo');
  store.set('https://evil.test/?q=%s' as never); expect(store.engine).toBe('duckduckgo');
  await writeFile(file, '{"engine":"altavista"}'); expect(new SearchEngineStore(file).load()).toBe('google');
  await writeFile(file, 'not json'); expect(new SearchEngineStore(file).load()).toBe('google');
});
