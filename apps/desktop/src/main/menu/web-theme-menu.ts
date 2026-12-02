import type { ApplicationMenuEntry } from '../../protocol/desktop-api';
import type { BrowserThemeSettings } from '../../protocol/browser-theme';

/** View › Theme › Keep Original Colors for This Site. The list itself is managed in a dialog of the shell (WebThemeSitesDialog). */
export const WEB_THEME_SITE = 'menu-theme-web-site';

/**
 * The application menu is one menu for every window, and this row is about the web page in front of
 * the window that opens it: it is checked when that page's site keeps its own colours, and it cannot
 * be chosen when another kind of tab is in front. `site`: that page's site, or null.
 */
export function withWebThemeSite(items: ApplicationMenuEntry[], settings: BrowserThemeSettings, site: string | null): ApplicationMenuEntry[] {
  return items.map(item => item.id === WEB_THEME_SITE ? { ...item, enabled: item.enabled && !!site, checked: !!site && settings.originalSites.includes(site) }
    : item.submenu ? { ...item, submenu: withWebThemeSite(item.submenu, settings, site) } : item);
}
