import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';

/**
 * Keeps an extension's `chrome.storage.local` directory the size of what it stores.
 *
 * The area is a LevelDB directory in the browser process, and a value that was replaced stays in
 * its file until LevelDB happens to merge that file. A file holding one huge value is not merged
 * for months. An early build let uBlock store its whole storage inside itself (as "managed"
 * settings), which left a 373 MiB value, long since replaced by `{}`, in every profile of that
 * time. uBlock lists its cache by reading the whole area, about once an hour and whenever its
 * lists change; each time the browser process loaded that file (1.3–1.5 s of work) and kept
 * 390 MiB of it, which counted against the application's memory budget for the rest of the
 * session.
 *
 * `storage.local.clear()` deletes the directory, so writing the values back afterwards leaves
 * only what is in use (472 MiB became 21 MiB, a whole read 237 ms). The values are copied to a
 * file first: the process can end between the two steps, and the next start writes them back.
 */
const MiB = 1024 * 1024;
export const STORE_REWRITE = { minimum: 128 * MiB, ratio: 3, slack: 64 * MiB, batch: 8 * MiB };

/** Evaluates code in a page of the extension, where `chrome.storage` is the extension's own. */
export type StorePage = { run<T>(code: string): Promise<T> };

export const storeNeedsRewrite = (diskBytes: number, liveBytes: number, minimum = STORE_REWRITE.minimum) =>
  diskBytes >= minimum && diskBytes > liveBytes * STORE_REWRITE.ratio + Math.min(STORE_REWRITE.slack, minimum / 2);

export async function directoryBytes(directory: string): Promise<number> {
  const names = await fs.readdir(directory).catch(() => [] as string[]);
  const sizes = await Promise.all(names.map(name => fs.stat(path.join(directory, name)).then(file => file.isFile() ? file.size : 0, () => 0)));
  return sizes.reduce((sum, size) => sum + size, 0);
}

const snapshot = 'chrome.storage.local.get(null).then(all => (globalThis.__setdownStore = Object.entries(all)).length)';
const lines = (from: number, limit: number) => `(() => {
  const entries = globalThis.__setdownStore, lines = []; let size = 0, index = ${from};
  for (; index < entries.length && (!lines.length || size < ${limit}); index++) { const line = JSON.stringify(entries[index]); lines.push(line); size += line.length; }
  return { lines, next: index };
})()`;
const rewrite = (limit: number) => `(async () => {
  const entries = globalThis.__setdownStore; delete globalThis.__setdownStore;
  await chrome.storage.local.clear();
  let kept = 0;
  for (let index = 0; index < entries.length;) {
    const pairs = []; let size = 0;
    for (; index < entries.length && (!size || size < ${limit}); index++) {
      const value = entries[index][1]; pairs.push(entries[index]); size += typeof value === 'string' ? value.length : JSON.stringify(value).length;
    }
    // What the extension wrote after the area was emptied is newer than the copy.
    const present = await chrome.storage.local.get(pairs.map(pair => pair[0]));
    const missing = pairs.filter(pair => !Object.prototype.hasOwnProperty.call(present, pair[0]));
    kept += pairs.length - missing.length;
    if (missing.length) await chrome.storage.local.set(Object.fromEntries(missing));
  }
  return { keys: entries.length, kept };
})()`;
// JSON.parse, not a literal: an object literal gives "__proto__" another meaning.
const write = (entries: string[]) => `chrome.storage.local.set(Object.fromEntries([${entries.map(line => `JSON.parse(${JSON.stringify(line)})`).join(',')}]))`;
const COMPLETE = '"complete"';

/** Writes back a copy that an interrupted rewrite left behind. True when the area was changed:
 * the extension then holds values read from a half-empty area and has to start again. */
export async function restoreExtensionStore(page: StorePage, backup: string, batch = STORE_REWRITE.batch): Promise<boolean> {
  await fs.rm(`${backup}.tmp`, { force: true }).catch(() => undefined);
  if (!await fs.stat(backup).then(() => true, () => false)) return false;
  let pending: string[] = [], size = 0, last = '', count = 0;
  // Only a finished copy was followed by clear(); an unfinished one sits beside an untouched area.
  const reader = createInterface({ input: createReadStream(backup, 'utf8'), crlfDelay: Infinity });
  for await (const line of reader) if (line) last = line;
  if (last !== COMPLETE) { await fs.rm(backup, { force: true }); return false; }
  const flush = async () => { if (pending.length) await page.run(write(pending)); pending = []; size = 0; };
  for await (const line of createInterface({ input: createReadStream(backup, 'utf8'), crlfDelay: Infinity })) {
    if (!line || line === COMPLETE) continue;
    if (size && size + line.length > batch) await flush();
    pending.push(line); size += line.length; count++;
  }
  await flush();
  await fs.rm(backup, { force: true });
  return count > 0;
}

export type StoreRewrite = { diskBefore: number; live: number; diskAfter: number; keys: number; kept: number };

/** Rewrites the area when its directory is several times what it holds. Null when left alone. */
export async function rewriteExtensionStore(page: StorePage, directory: string, backup: string,
  limits: { minimum?: number; batch?: number } = {}): Promise<StoreRewrite | null> {
  const minimum = limits.minimum ?? STORE_REWRITE.minimum, batch = limits.batch ?? STORE_REWRITE.batch;
  const ineffective = `${backup}.ineffective`;
  const diskBefore = await directoryBytes(directory);
  // A rewrite that freed nothing (another storage engine, a locked file) is not tried at every start.
  if (diskBefore < minimum || await fs.stat(ineffective).then(() => true, () => false)) return null;
  const live = await page.run<number>('chrome.storage.local.getBytesInUse(null)');
  if (!Number.isFinite(live) || !storeNeedsRewrite(diskBefore, live, minimum)) return null;
  const count = await page.run<number>(snapshot);
  await fs.mkdir(path.dirname(backup), { recursive: true });
  const file = await fs.open(`${backup}.tmp`, 'w', 0o600);
  try {
    for (let index = 0; index < count;) {
      const part = await page.run<{ lines: string[]; next: number }>(lines(index, batch));
      if (!Array.isArray(part?.lines) || !(part.next > index)) throw Error('The extension page lost the copy of its storage.');
      await file.write(part.lines.map(line => `${line}\n`).join(''));
      index = part.next;
    }
    await file.write(`${COMPLETE}\n`);
    await file.sync();
  } finally { await file.close(); }
  await fs.rename(`${backup}.tmp`, backup);
  const result = await page.run<{ keys: number; kept: number }>(rewrite(batch));
  await fs.rm(backup, { force: true });
  // The browser process still holds the old files' blocks in LevelDB's cache (the 390 MiB one
  // among them) until other blocks take their place. Reading the new, small area does that;
  // asking for its size does not (measured: 650 MiB stayed until the next whole read).
  await page.run('chrome.storage.local.get(null).then(all => Object.keys(all).length)').catch(() => undefined);
  const diskAfter = await directoryBytes(directory);
  if (storeNeedsRewrite(diskAfter, live, minimum)) await fs.writeFile(ineffective, `${new Date().toISOString()} ${diskBefore} -> ${diskAfter}\n`).catch(() => undefined);
  return { diskBefore, live, diskAfter, keys: result.keys, kept: result.kept };
}
