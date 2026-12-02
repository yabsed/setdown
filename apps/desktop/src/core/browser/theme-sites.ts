/**
 * The sites that keep their own colours while the app theme is applied to web pages. A site is an
 * origin (scheme, host and port), which is what the page theme is decided by.
 */

/** The site of an address as a person types it: a host alone is taken as HTTPS. Null when it names no website. */
export function themeSite(address: string): string | null {
  const text = address.trim();
  if (!text || /\s/.test(text)) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname ? url.origin : null;
  } catch { return null; }
}

/** A site as the list names it: its host, with the scheme only where that is not HTTPS. */
export const themeSiteLabel = (site: string): string => site.replace(/^https:\/\//i, '');

/** The list as it is shown: each site once, by name. */
export const sortedThemeSites = (sites: readonly string[]): string[] =>
  [...new Set(sites)].sort((a, b) => themeSiteLabel(a).localeCompare(themeSiteLabel(b)));
