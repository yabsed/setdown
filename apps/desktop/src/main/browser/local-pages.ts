import { createHmac, randomBytes } from 'node:crypto';
import { createReadStream, promises as fs, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { LOCAL_PAGE_PREFIX, localPageFileURL } from '../../core/browser/browser-url';

/** Registered as a standard, secure scheme before the application is ready (`main.ts`). */
export const LOCAL_PAGE_SCHEME = 'setdown-local';
const TYPES: Record<string, string> = {
  html: 'text/html', htm: 'text/html', xhtml: 'application/xhtml+xml', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
  json: 'application/json', map: 'application/json', xml: 'text/xml', txt: 'text/plain', svg: 'image/svg+xml', png: 'image/png',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', eot: 'application/vnd.ms-fontobject',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg',
  oga: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac', vtt: 'text/vtt', wasm: 'application/wasm', pdf: 'application/pdf',
};
/**
 * Style sheets and fonts are answered under the asking page's own address, not redirected to theirs: a font is
 * only used when it comes from the page's site, and a style sheet names its fonts relative to itself. The page
 * can therefore read these two kinds of file, and no other.
 */
const SHARED = /^(css|woff2?|ttf|otf|eot)$/;
/** Chromium draws a web archive only from a real `file:` address, with scripts off and an origin of its own. */
const ARCHIVE = /\.mht(ml)?$/i;

/**
 * Web pages kept as files on this computer.
 *
 * Electron gives a document loaded from `file:` the right to read every other
 * file (`fetch`, frames, images drawn to a canvas): the shell itself is such a
 * document, so that right cannot be switched off. A page file therefore loads
 * from this scheme instead, where each file is a site of its own: a page can
 * show any file beside it (styles, scripts, images, frames, other pages) and
 * read none, which is what Chrome allows a `file:` page. The address bar shows
 * `view-page:file:///…`; the plain `file:` address stays the file's document.
 *
 * The host of an address is a key derived from the file's path and a secret
 * kept in the profile. A page asks for the files beside it under its own key;
 * the answer is a redirect to the file's own address, which no page can read.
 * A website does not know any key, so it cannot ask for local files at all.
 *
 * Chromium makes no cross-site permission check (CORS) for a custom scheme: a
 * scheme registered as `corsEnabled` hands every answer to the asking script.
 * This scheme is registered without it, so that a script's request to another
 * file's address is refused before it is sent.
 */
export class LocalPages {
  private secret?: Buffer;
  /** Keys of files that were served: the pages whose relative addresses arrive next. */
  private readonly issued = new Set<string>();
  constructor(private readonly secretFile: string) {}
  private key(file: string): string {
    if (!this.secret) {
      try { this.secret = readFileSync(this.secretFile); } catch { /* Created below. */ }
      if (this.secret?.length !== 32) {
        this.secret = randomBytes(32);
        try { mkdirSync(path.dirname(this.secretFile), { recursive: true }); writeFileSync(this.secretFile, this.secret, { mode: 0o600 }); }
        catch (error) { console.warn('Local page addresses will change at the next start:', error); }
      }
    }
    return `k${createHmac('sha256', this.secret).update(file).digest('hex').slice(0, 40)}`;
  }
  /** A page file loaded from this scheme. */
  owns(url: string): boolean { return url.startsWith(`${LOCAL_PAGE_SCHEME}://`); }
  /** Whether a web tab may load `url` for a page file: this scheme, or a web archive at its `file:` address. */
  loads(url: string): boolean {
    if (this.owns(url)) return true;
    try { const parsed = new URL(url); return parsed.protocol === 'file:' && !parsed.host && ARCHIVE.test(decodeURIComponent(parsed.pathname)); } catch { return false; }
  }
  /** The address a page file loads from; `page` is its `view-page:` address. */
  internal(page: string): string {
    const file = localPageFileURL(page);
    if (!file) throw Error('Only a web page file can be shown as a page.');
    const url = new URL(file);
    if (ARCHIVE.test(decodeURIComponent(url.pathname))) return url.href;
    return `${LOCAL_PAGE_SCHEME}://${this.key(fileURLToPath(`file://${url.pathname}`))}${url.pathname}${url.search}${url.hash}`;
  }
  /** The `view-page:` address a tab shows for a page file it has loaded; any other address is returned as it is. */
  display(url: string): string {
    if (!this.loads(url)) return url;
    try { const parsed = new URL(url); return `${LOCAL_PAGE_PREFIX}file://${parsed.pathname}${parsed.search}${parsed.hash}`; } catch { return url; }
  }
  async handle(request: Request): Promise<Response> {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
    let url: URL, file: string;
    try { url = new URL(request.url); file = fileURLToPath(`file://${url.pathname}`); } catch { return new Response(null, { status: 400 }); }
    const key = this.key(file), extension = path.extname(file).slice(1).toLowerCase();
    if (url.hostname !== key) {
      // A page asking for a file beside it. Anyone else has no key to ask with.
      if (!this.issued.has(url.hostname)) return new Response(null, { status: 404 });
      if (!SHARED.test(extension)) return new Response(null, { status: 307, headers: { location: `${LOCAL_PAGE_SCHEME}://${key}${url.pathname}${url.search}`, 'cache-control': 'no-store' } });
    }
    const stat = await fs.stat(file).catch(() => null);
    if (!stat?.isFile()) return new Response(null, { status: 404 });
    if (this.issued.size >= 20_000) this.issued.clear();
    this.issued.add(key);
    const headers: Record<string, string> = { 'content-type': TYPES[extension] ?? 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
    let start = 0, end = stat.size - 1, status = 200;
    const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') ?? '');
    if (range && (range[1] || range[2]) && stat.size > 0) {
      // `a-b`, `a-` and the final `-n` bytes: what a video or audio element asks for when it seeks.
      if (range[1]) { start = Number(range[1]); if (range[2]) end = Math.min(end, Number(range[2])); }
      else start = Math.max(0, stat.size - Number(range[2]));
      if (start > end || start >= stat.size) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${stat.size}` } });
      status = 206; headers['content-range'] = `bytes ${start}-${end}/${stat.size}`;
    }
    headers['content-length'] = String(stat.size ? end - start + 1 : 0);
    if (request.method === 'HEAD' || !stat.size) return new Response(null, { status, headers });
    return new Response(Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream<Uint8Array>, { status, headers });
  }
}
