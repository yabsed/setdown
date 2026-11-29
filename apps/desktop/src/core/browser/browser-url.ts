import { searchHome, searchURL, type SearchEngineId } from './search-engines';

/** Where an address-bar input leads. `fallback`: the same address over HTTP, for when the HTTPS attempt brings no page. */
export type BrowserNavigation = { url: string; fallback?: string };
export type BrowserAddressOptions = {
  engine?: SearchEngineId;
  /** A single-label name this computer can resolve on its own, such as a name in the hosts file. */
  localName?: (host: string) => boolean;
};
const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/i;
/** Names that only exist inside a local network; no certificate authority issues certificates for them. */
const LOCAL_SUFFIX = /\.(local|localhost|lan|home|internal|intranet|corp|test|example|invalid|home\.arpa)$/i;
const ipv4 = (host: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(host) && host.split('.').every(part => Number(part) <= 255);
const PAGE_FILE = /\.(x?html?|mht(ml)?)$/i;

/**
 * A file's own address (`file:///…/page.html`) is its document, which opens in
 * the editor. This prefix in front of it shows a web page file as a page, the
 * way `view-source:` in front of a web address shows that page's source.
 */
export const LOCAL_PAGE_PREFIX = 'view-page:';
/** What a new web tab asks for: the front page of the user's search engine. */
export const NEW_TAB_ADDRESS = 'about:newtab';
const pageFile = (value: unknown): URL | null => {
  if (typeof value !== 'string' || value.length > 16384) return null;
  const text = value.trim();
  if (!text.toLowerCase().startsWith(`${LOCAL_PAGE_PREFIX}file:`)) return null;
  try {
    const url = new URL(text.slice(LOCAL_PAGE_PREFIX.length));
    return url.protocol === 'file:' && !url.host && PAGE_FILE.test(decodeURIComponent(url.pathname)) ? url : null;
  } catch { return null; }
};
/** The address of a web page file shown as a page: `view-page:file:///…/page.html`. */
export const isLocalPageURL = (value: unknown): boolean => pageFile(value) !== null;
/** The `file:` address inside a page-file address, or null. */
export const localPageFileURL = (value: unknown): string | null => pageFile(value)?.href ?? null;
/** The address that shows the file at `filePath` as a page, when it is a web page file. */
export function localPageURL(filePath: string): string | null {
  const normal = filePath.replace(/\\/g, '/');
  if (!PAGE_FILE.test(normal) || !/^(\/(?!\/)|[a-z]:\/)/i.test(normal)) return null;
  const address = `${LOCAL_PAGE_PREFIX}file://${normal.startsWith('/') ? '' : '/'}${normal.split('/').map(encodeURIComponent).join('/').replace(/^\/?([a-z])%3A/i, match => decodeURIComponent(match))}`;
  return isLocalPageURL(address) ? address : null;
}
/** The path of the file that a page-file address shows, or null. */
export function localPagePath(value: unknown): string | null {
  const url = pageFile(value);
  if (!url) return null;
  const pathname = decodeURIComponent(url.pathname);
  return /^\/[a-z]:\//i.test(pathname) ? pathname.slice(1) : pathname;
}
/** The page whose source `view-source:` shows, or null. */
export function viewSourceTarget(value: unknown): string | null {
  if (typeof value !== 'string' || !/^view-source:/i.test(value)) return null;
  const inner = value.slice('view-source:'.length);
  return isWebURL(inner) ? inner : null;
}

/**
 * Address-bar input is interpreted only at the trusted application boundary.
 * As in Chrome, a name typed without a scheme is tried over HTTPS first and
 * over HTTP when that brings no page; addresses that cannot have a public
 * certificate (IP addresses, single-label and local-network names) go straight
 * to HTTP.
 */
export function browserNavigation(input: string, options: BrowserAddressOptions = {}): BrowserNavigation {
  const value = input.trim();
  if (!value || value === 'about:blank') return { url: 'about:blank' };
  if (value.toLowerCase() === NEW_TAB_ADDRESS) return { url: searchHome(options.engine) };
  if (value.length > 16384) throw new Error('The address is too long.');
  if (/^view-source:/i.test(value)) {
    const rest = value.slice('view-source:'.length).trim(), inner = browserNavigation(rest, options).url;
    // Words after the prefix are not an address; a search has no source worth asking for this way.
    if (!isWebURL(inner) || inner === searchURL(rest, options.engine)) throw new Error('Only a web page has a source to view.');
    return { url: `view-source:${inner}` };
  }
  // `name:8080` is a host and its port, not a scheme.
  if (/^[a-z][\w+.-]*:/i.test(value) && !/^[\w\p{L}.-]+:\d{1,5}(?:[/?#]|$)/u.test(value)) {
    if (value.toLowerCase().startsWith(LOCAL_PAGE_PREFIX)) {
      const file = localPageFileURL(value);
      if (!file) throw new Error('Only a web page file (.html) on this computer can be shown as a page.');
      return { url: `${LOCAL_PAGE_PREFIX}${file}` };
    }
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol)) throw new Error('Open an HTTP or HTTPS address.');
    if (url.username || url.password) throw new Error('Use the website sign-in form instead of credentials in the address.');
    return { url: url.href };
  }
  const match = /\s/.test(value) ? null : /^(\[[0-9a-f:.]+\]|[\w\p{L}-]+(?:\.[\w\p{L}-]+)*)(:\d{1,5})?([/?#].*)?$/iu.exec(value);
  if (match) {
    const host = match[1], dotted = host.includes('.') && !host.startsWith('[');
    const numeric = /^[\d.]+$/.test(host);
    const local = LOOPBACK.test(host) || host.startsWith('[') || (numeric && ipv4(host)) || LOCAL_SUFFIX.test(host)
      // A single word is an address only when it is written as one (`nas/`, `nas:8080`) or this computer knows the name.
      || (!dotted && !numeric && (!!match[2] || !!match[3]?.startsWith('/') || !!options.localName?.(host.toLowerCase())));
    if (local) return browserNavigation(`http://${value}`, options);
    // `1.5` and `3.14.1` are numbers to search for, not hosts.
    if (dotted && !numeric) {
      const secure = browserNavigation(`https://${value}`, options).url;
      return { url: secure, fallback: `http://${secure.slice('https://'.length)}` };
    }
  }
  return { url: searchURL(value, options.engine) };
}
export const browserURL = (input: string, options?: BrowserAddressOptions): string => browserNavigation(input, options).url;

export function isWebURL(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 16384) return false;
  try { return ['https:', 'http:'].includes(new URL(value).protocol); } catch { return false; }
}
/** What a web tab may show: a web page, a web page file on this computer, or a page's source. */
export const isBrowsableURL = (value: unknown): boolean => isWebURL(value) || isLocalPageURL(value) || viewSourceTarget(value) !== null;
