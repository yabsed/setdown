import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { directoryBytes, restoreExtensionStore, rewriteExtensionStore, storeNeedsRewrite, type StorePage } from './extension-store';

/** A storage area whose directory keeps replaced values until the area is cleared, as LevelDB does.
 * The page half of the module runs in it unchanged. */
class Area {
  values = new Map<string, unknown>();
  calls: string[] = [];
  private files = 0;
  /** Runs after the area was emptied: the extension writing in the middle of a rewrite. */
  afterClear?: () => void;
  constructor(readonly directory: string) {}
  private async append(text: string) { await mkdir(this.directory, { recursive: true }); await writeFile(path.join(this.directory, `${String(++this.files).padStart(6, '0')}.ldb`), text); }
  readonly local = {
    get: async (keys: null | string | string[]) => {
      this.calls.push('get');
      const wanted = keys === null ? [...this.values.keys()] : typeof keys === 'string' ? [keys] : keys;
      return Object.fromEntries(wanted.filter(key => this.values.has(key)).map(key => [key, structuredClone(this.values.get(key))]));
    },
    set: async (items: Record<string, unknown>) => {
      this.calls.push(`set ${Object.keys(items).join(',')}`);
      for (const [key, value] of Object.entries(items)) this.values.set(key, structuredClone(value));
      await this.append(JSON.stringify(items));
    },
    clear: async () => {
      this.calls.push('clear'); this.values.clear();
      await rm(this.directory, { recursive: true, force: true });
      this.afterClear?.();
    },
    getBytesInUse: async () => [...this.values].reduce((sum, [key, value]) => sum + key.length + JSON.stringify(value).length, 0),
  };
  page(): StorePage {
    const context = vm.createContext({ chrome: { storage: { local: this.local } } });
    return { run: async code => await vm.runInContext(code, context) };
  }
}

let root: string, area: Area, backup: string;
const limits = { minimum: 4096, batch: 600 };
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'setdown-extension-store-'));
  area = new Area(path.join(root, 'store')); backup = path.join(root, 'backup', 'extension.jsonl');
});
afterEach(() => rm(root, { recursive: true, force: true }));

const fill = async () => {
  // A value that was replaced long ago, and the data in use.
  await area.local.set({ cachedManagedStorage: 'x'.repeat(20_000) });
  await area.local.set({ cachedManagedStorage: {}, userSettings: { advanced: true, list: [1, 2, 3] }, 'cache/a': 'A'.repeat(500), 'cache/b': 'B'.repeat(500),
    netWhitelist: 'example.com\nexample.org', ['__proto__']: { kept: 1 }, 'line separator': 'text with\nbreaks "quoted"' });
  area.calls.length = 0;
};

it('asks for a rewrite only when the directory is several times what it holds', () => {
  const MiB = 1024 * 1024;
  expect(storeNeedsRewrite(472 * MiB, 53 * MiB)).toBe(true);
  expect(storeNeedsRewrite(127 * MiB, 1 * MiB)).toBe(false);
  expect(storeNeedsRewrite(200 * MiB, 53 * MiB)).toBe(false);
  expect(storeNeedsRewrite(300 * MiB, 53 * MiB)).toBe(true);
});

it('leaves a directory that fits its content alone, without reading the values', async () => {
  await area.local.set({ userSettings: { advanced: true }, 'cache/a': 'A'.repeat(6000) });
  area.calls.length = 0;
  expect(await rewriteExtensionStore(area.page(), area.directory, backup, limits)).toBeNull();
  expect(area.calls).toEqual([]);
  // Below the least size not even the size in use is asked for.
  expect(await rewriteExtensionStore(area.page(), area.directory, backup, { minimum: 1e9 })).toBeNull();
});

it('rewrites an overgrown directory with every value unchanged and no copy left behind', async () => {
  await fill();
  const before = new Map(area.values), disk = await directoryBytes(area.directory);
  const result = await rewriteExtensionStore(area.page(), area.directory, backup, limits);
  expect(result).toMatchObject({ diskBefore: disk, keys: before.size, kept: 0 });
  expect(result!.diskAfter).toBeLessThan(disk / 5);
  expect(new Map(area.values)).toEqual(before);
  expect(Object.prototype.hasOwnProperty.call(Object.fromEntries(area.values), '__proto__')).toBe(true);
  // Several writes, none much over the batch size: one message never carries the whole area.
  expect(area.calls.filter(call => call.startsWith('set')).length).toBeGreaterThan(1);
  expect(await readdir(path.dirname(backup))).toEqual([]);
  // The second look finds nothing to do.
  expect(await rewriteExtensionStore(area.page(), area.directory, backup, limits)).toBeNull();
});

it('keeps what the extension wrote while the rewrite ran', async () => {
  await fill();
  area.afterClear = () => { area.values.set('userSettings', { advanced: false, newer: true }); };
  const result = await rewriteExtensionStore(area.page(), area.directory, backup, limits);
  expect(result!.kept).toBe(1);
  expect(area.values.get('userSettings')).toEqual({ advanced: false, newer: true });
  expect(area.values.get('netWhitelist')).toBe('example.com\nexample.org');
});

it('writes the values back at the next start when the rewrite stopped after emptying the area', async () => {
  await fill();
  const before = new Map(area.values);
  area.afterClear = () => { throw Error('the process ended'); };
  await expect(rewriteExtensionStore(area.page(), area.directory, backup, limits)).rejects.toThrow('the process ended');
  expect(area.values.size).toBe(0);
  expect((await stat(backup)).mode & 0o077).toBe(0);
  // The extension started on the empty area and wrote a default of its own.
  area.afterClear = undefined; area.values.set('userSettings', { advanced: false });
  expect(await restoreExtensionStore(area.page(), backup, limits.batch)).toBe(true);
  expect(new Map(area.values)).toEqual(before);
  expect(await stat(backup).then(() => true, () => false)).toBe(false);
  expect(await restoreExtensionStore(area.page(), backup, limits.batch)).toBe(false);
});

it('ignores a copy that was never finished: the area was not emptied', async () => {
  await fill();
  const before = new Map(area.values);
  await mkdir(path.dirname(backup), { recursive: true });
  await writeFile(backup, `${JSON.stringify(['userSettings', { old: true }])}\n`);
  await writeFile(`${backup}.tmp`, 'partial');
  expect(await restoreExtensionStore(area.page(), backup)).toBe(false);
  expect(new Map(area.values)).toEqual(before);
  expect(await readdir(path.dirname(backup))).toEqual([]);
});

it('does not repeat a rewrite that freed nothing', async () => {
  await fill();
  // A storage engine that keeps its files through clear().
  area.local.clear = async () => { area.values.clear(); };
  const first = await rewriteExtensionStore(area.page(), area.directory, backup, limits);
  expect(first!.diskAfter).toBeGreaterThan(first!.diskBefore);
  expect(await readFile(`${backup}.ineffective`, 'utf8')).toContain('->');
  area.calls.length = 0;
  expect(await rewriteExtensionStore(area.page(), area.directory, backup, limits)).toBeNull();
  expect(area.calls).toEqual([]);
});
