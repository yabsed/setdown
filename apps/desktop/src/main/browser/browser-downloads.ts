import { app, shell, type DownloadItem } from 'electron';
import { randomUUID } from 'node:crypto';
import { promises as fs, writeFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import type { BrowserDownload, BrowserEvent, DownloadCommand } from '../../protocol/browser';

type LiveDownload = { item: DownloadItem; timer?: ReturnType<typeof setTimeout> };
/** What Chromium needs to continue a transfer in a later run: the addresses it followed and the server's version of the file. */
type ResumeData = { chain?: string[]; etag?: string; lastModified?: string; mime?: string };
type StoredDownload = BrowserDownload & ResumeData;
export type InterruptedDownload = { path: string; urlChain: string[]; mimeType?: string; offset: number; length: number; lastModified?: string; eTag?: string; startTime?: number };
/** Starts transfers on the browser session; the items come back through `will-download`. */
export type DownloadStarter = { resume(options: InterruptedDownload): void; fetch(url: string): void };
const active = (record: BrowserDownload) => record.state === 'progressing' || record.resumable;
const text = (value: unknown, limit = 2048) => typeof value === 'string' && value.length <= limit ? value : undefined;
const shown = ({ chain: _chain, etag: _etag, lastModified: _modified, mime: _mime, ...record }: StoredDownload): BrowserDownload => record;
/** A partial file can be continued only when the server can be asked whether it still serves the same file. */
const continuable = (record: StoredDownload) => !!record.chain?.length && !!record.path && record.received > 0 && !!(record.etag || record.lastModified);

/** Min's DownloadItem event flow, with stable IDs and a durable library instead
 * of a temporary download bar. Transfer bytes stay entirely in Chromium. */
export class BrowserDownloads {
  private readonly records = new Map<string, StoredDownload>();
  /** Transfers this class asked the session to start: a continued file by its path, a repeated one by its address. */
  private readonly continuing = new Map<string, string>();
  private readonly repeating = new Map<string, number>();
  starter?: DownloadStarter;
  private readonly live = new Map<string, LiveDownload>();
  private ready?: Promise<void>;
  private loaded = false;
  private timer?: ReturnType<typeof setTimeout>;
  private saving = Promise.resolve();
  constructor(private readonly broadcast: (event: BrowserEvent) => void,
    /** A transfer began. `owner` is the window whose page asked for it, when a page did. */
    private readonly started: (id: string, owner?: number) => void = () => {}) {}
  private get file() { return path.join(app.getPath('userData'), 'browser-downloads.json'); }
  private load(): Promise<void> {
    return this.ready ??= fs.readFile(this.file, 'utf8').then(JSON.parse).catch(() => []).then((rows: unknown) => {
      if (Array.isArray(rows)) for (const row of rows.slice(0, 200)) {
        if (!row || typeof row.id !== 'string' || this.records.has(row.id)
          || typeof row.name !== 'string' || typeof row.url !== 'string' || typeof row.path !== 'string'
          || (row.path && !path.isAbsolute(row.path)) || !Number.isFinite(row.startedAt)
          || !Number.isFinite(row.received) || row.received < 0 || !Number.isFinite(row.total) || row.total < 0
          || !['progressing', 'completed', 'cancelled', 'interrupted'].includes(row.state)) continue;
        const chain = Array.isArray(row.chain) && row.chain.length <= 20 && row.chain.every((url: unknown) => text(url, 16384)) ? row.chain as string[] : undefined;
        const record: StoredDownload = { id: row.id, url: row.url, name: row.name, path: row.path,
          received: row.received, total: row.total, startedAt: row.startedAt,
          state: row.state === 'progressing' ? 'interrupted' : row.state, paused: false, resumable: false,
          ...(chain ? { chain } : {}), etag: text(row.etag), lastModified: text(row.lastModified), mime: text(row.mime, 255) };
        // A transfer the last run did not finish can go on from the bytes already on disk.
        record.resumable = record.state === 'interrupted' && continuable(record);
        this.records.set(row.id, record);
      }
      this.loaded = true;
    });
  }
  get activeCount(): number { return this.live.size; }
  async list(): Promise<BrowserDownload[]> { await this.load(); return this.snapshot(); }
  private stored() { return [...this.records.values()].sort((a, b) => b.startedAt - a.startedAt).map(record => ({ ...record })); }
  private snapshot() {
    return [...this.records.values()].sort((a, b) => b.startedAt - a.startedAt).map(shown);
  }
  /** The stored row a session-created item continues, when this class asked for it. */
  continued(item: DownloadItem): string | undefined {
    const id = this.continuing.get(item.getSavePath());
    if (id) this.continuing.delete(item.getSavePath());
    return id && this.records.has(id) ? id : undefined;
  }
  /** Whether this class asked the session to fetch the item's address again. */
  repeated(item: DownloadItem): boolean {
    const url = item.getURLChain()[0] ?? item.getURL(), count = this.repeating.get(url);
    if (!count) return false;
    if (count > 1) this.repeating.set(url, count - 1); else this.repeating.delete(url);
    return true;
  }
  track(item: DownloadItem, owner?: number, continuedId?: string): string {
    void this.load();
    const id = continuedId ?? randomUUID();
    const live: LiveDownload = { item };
    this.live.set(id, live);
    const record: StoredDownload = this.records.get(id) ?? { id, url: item.getURL(), name: item.getFilename(), path: '',
      state: 'progressing', received: 0, total: item.getTotalBytes(), paused: false, resumable: false, startedAt: Date.now() };
    this.records.set(id, record);
    const publish = (state: BrowserDownload['state'] = item.getState()) => {
      clearTimeout(live.timer); live.timer = undefined;
      Object.assign(record, { path: item.getSavePath(), name: path.basename(item.getSavePath()) || item.getFilename(),
        received: item.getReceivedBytes(), total: item.getTotalBytes(), state,
        paused: state === 'progressing' && item.isPaused(), resumable: this.live.has(id) && item.canResume(),
        chain: item.getURLChain().slice(0, 20), etag: item.getETag() || undefined, lastModified: item.getLastModifiedTime() || undefined,
        mime: item.getMimeType() || undefined });
      // A transfer that ended incomplete but left its bytes on disk can still be continued from the list.
      if (!this.live.has(id) && state === 'interrupted') record.resumable = continuable(record);
      this.broadcast({ type: 'download', download: shown(record) });
      this.persist();
    };
    // Coalesce frequent byte updates; terminal states and user commands publish
    // immediately. A late progress timer cannot overwrite a completed transfer.
    item.on('updated', (_event, state) => {
      if (state === 'interrupted' || item.isPaused()) publish(state);
      else live.timer ??= setTimeout(() => publish(), 200);
    });
    item.once('done', (_event, state) => {
      this.live.delete(id); publish(state);
      this.trim();
    });
    publish();
    this.started(id, owner);
    return id;
  }
  private trim() {
    const finished = this.snapshot().filter(record => !active(record));
    for (const record of finished.slice(200)) {
      this.records.delete(record.id);
      this.broadcast({ type: 'download-removed', id: record.id });
    }
  }
  async command(id: string, command: DownloadCommand): Promise<void> {
    await this.load();
    const record = this.records.get(id), live = this.live.get(id);
    if (!record) throw Error('Download not found.');
    if (command === 'pause' && live && record.state === 'progressing') live.item.pause();
    else if (command === 'resume' && live && (record.paused || live.item.canResume())) live.item.resume();
    else if (command === 'cancel' && live) { live.item.cancel(); return; }
    else if (command === 'cancel' && record.resumable) {
      // A stored transfer: give up on it and remove the bytes it left.
      record.resumable = false; record.state = 'cancelled';
      await this.discardPartial(record);
      this.broadcast({ type: 'download', download: shown(record) }); this.persist(); return;
    }
    else if (command === 'resume' && !live && record.state === 'interrupted') { await this.continue(record); return; }
    else if (command === 'retry' && !live && (record.state === 'cancelled' || record.state === 'interrupted')) { await this.repeat(record); return; }
    else if (command === 'remove' && !active(record)) {
      this.records.delete(id); this.broadcast({ type: 'download-removed', id }); this.persist(); return;
    } else if ((command === 'open' || command === 'show') && record.state === 'completed' && record.path) {
      await fs.access(record.path);
      if (command === 'show') shell.showItemInFolder(record.path);
      else { const error = await shell.openPath(record.path); if (error) throw Error(error); }
      return;
    } else throw Error('This download action is unavailable.');
    // pause/resume need not emit an updated event until more bytes arrive.
    record.state = live!.item.getState(); record.paused = live!.item.isPaused(); record.resumable = live!.item.canResume();
    this.broadcast({ type: 'download', download: shown(record) }); this.persist();
  }
  /** Only the file this download reserved and never completed is ever deleted. */
  private async discardPartial(record: StoredDownload) {
    if (!record.path || record.state === 'completed') return;
    const stat = await fs.lstat(record.path).catch(() => null);
    // Shorter than the whole file, or no longer than what had arrived when the size was never known:
    // anything else at this path is not this download's remainder and stays.
    if (stat?.isFile() && (record.total ? stat.size < record.total : stat.size <= record.received)) await fs.unlink(record.path).catch(() => {});
  }
  /** Continue from the bytes on disk when the server can vouch for them; otherwise fetch the file again. */
  private async continue(record: StoredDownload) {
    if (!this.starter) throw Error('This download action is unavailable.');
    const stat = continuable(record) ? await fs.lstat(record.path).catch(() => null) : null;
    if (!stat?.isFile() || !stat.size || (record.total > 0 && stat.size >= record.total)) { await this.repeat(record); return; }
    this.continuing.set(record.path, record.id);
    this.starter.resume({ path: record.path, urlChain: record.chain!, offset: stat.size, length: record.total,
      ...(record.mime ? { mimeType: record.mime } : {}), ...(record.lastModified ? { lastModified: record.lastModified } : {}),
      ...(record.etag ? { eTag: record.etag } : {}), startTime: record.startedAt / 1000 });
  }
  private async repeat(record: StoredDownload) {
    if (!this.starter) throw Error('This download action is unavailable.');
    const url = record.chain?.[0] ?? record.url;
    if (!/^https?:/i.test(url)) throw Error('This download’s address cannot be fetched again.');
    await this.discardPartial(record);
    this.records.delete(record.id); this.broadcast({ type: 'download-removed', id: record.id }); this.persist();
    this.repeating.set(url, (this.repeating.get(url) ?? 0) + 1);
    this.starter.fetch(url);
  }
  /** Forget finished transfers. Running ones stay listed, and no downloaded file is touched. */
  async clearFinished(): Promise<void> {
    await this.load();
    for (const record of this.snapshot().filter(record => !active(record))) {
      this.records.delete(record.id);
      this.broadcast({ type: 'download-removed', id: record.id });
    }
    this.persist();
  }
  private persist() {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.saving = this.saving.catch(() => {}).then(async () => {
        await this.load();
        const data = JSON.stringify(this.stored());
        await fs.writeFile(`${this.file}.tmp`, data); await fs.rename(`${this.file}.tmp`, this.file);
      });
      void this.saving.catch(console.error);
    }, 400);
  }
  flushOnExit() {
    clearTimeout(this.timer);
    if (!this.loaded) return;
    writeFileSync(`${this.file}.shutdown`, JSON.stringify(this.stored()));
    renameSync(`${this.file}.shutdown`, this.file);
  }
}
