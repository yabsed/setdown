/** Hosts that refuse sign-in from embedded Chromium and accept Firefox (Min's UASwitcher). */
export const FIREFOX_SIGN_IN_HOSTS = ['accounts.google.com'] as const;

const PRODUCTS = /\s(?!(?:Mozilla|AppleWebKit|Chrome|Safari)\/)[^\s()/]+\/\S+/g;

/**
 * Chromium's own user agent, as Chrome sends it: no application or Electron
 * product token and no minor version numbers.
 */
export function browserUserAgent(fallback: string): string {
  return fallback.replace(PRODUCTS, '').replace(/Chrome\/(\d+)\.[\d.]+/, 'Chrome/$1.0.0.0');
}

/** Firefox ships a major version about every four weeks; 91 was released on 2021-08-10. */
export function firefoxUserAgent(platform: string, now: number): string {
  const version = 91 + Math.max(0, Math.floor((now - 1628553600000) / (4.1 * 7 * 24 * 60 * 60 * 1000)));
  const system = platform === 'win32' ? 'Windows NT 10.0; Win64; x64'
    : platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10.15' : 'X11; Linux x86_64';
  return `Mozilla/5.0 (${system}; rv:${version}.0) Gecko/20100101 Firefox/${version}.0`;
}

export type RequestHeaderRule = {
  id: number; priority: number;
  action: { type: 'modifyHeaders'; requestHeaders: Array<{ header: string; operation: 'set' | 'remove'; value?: string }> };
  condition: { requestDomains: string[]; resourceTypes: string[] };
};

/**
 * declarativeNetRequest rules for the sign-in hosts. Firefox sends no client
 * hints, so a Firefox user agent goes out without Chromium's.
 */
export function signInHeaderRules(platform: string, now: number, hosts: readonly string[] = FIREFOX_SIGN_IN_HOSTS): RequestHeaderRule[] {
  const hints = ['', '-mobile', '-platform', '-platform-version', '-arch', '-bitness', '-model', '-wow64',
    '-full-version', '-full-version-list', '-form-factors'].map(suffix => `sec-ch-ua${suffix}`);
  return [{ id: 1, priority: 1,
    action: { type: 'modifyHeaders', requestHeaders: [
      { header: 'user-agent', operation: 'set', value: firefoxUserAgent(platform, now) },
      ...hints.map(header => ({ header, operation: 'remove' as const })),
    ] },
    condition: { requestDomains: [...hosts],
      resourceTypes: ['main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest', 'ping', 'media', 'websocket', 'other'] } }];
}

const LANGUAGE_TAG = /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i;
/**
 * The languages a page is told the user reads, as Chrome lists them: each
 * system language, then its base language, and English last. Chromium adds the
 * quality values (`ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7`). Electron on its own
 * sends only the interface language.
 */
export function acceptLanguages(preferred: readonly string[]): string {
  const list: string[] = [];
  const add = (tag: string) => { if (LANGUAGE_TAG.test(tag) && !list.some(item => item.toLowerCase() === tag.toLowerCase())) list.push(tag); };
  for (const tag of [...preferred, 'en-US']) { add(tag); add(tag.split('-')[0]); }
  return list.slice(0, 10).join(',');
}

/**
 * The dictionaries that check spelling: one for each language the user reads
 * for which Chromium has one, and English. Electron on its own checks only the
 * interface language, so English went unchecked on a Korean system.
 */
export function spellCheckLanguages(preferred: readonly string[], available: readonly string[]): string[] {
  const list: string[] = [];
  for (const tag of [...preferred, 'en-US']) {
    const base = tag.split('-')[0].toLowerCase();
    const match = available.find(item => item.toLowerCase() === tag.toLowerCase())
      ?? available.find(item => item.toLowerCase() === base)
      ?? available.find(item => item.toLowerCase().startsWith(`${base}-`));
    if (match && !list.includes(match)) list.push(match);
  }
  return list.slice(0, 5);
}
