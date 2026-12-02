import type { ThemeId } from '../core/theme/theme-catalog';
export type BrowserThemeSettings = { mode: 'app' | 'original'; originalSites: string[] };
/**
 * `site`: the site of an open tab keeps its own colours, or wears the theme again. `keepSite`: an address as a person
 * types it, whose site keeps its own colours. `restoreSite`: one site of the list wears the theme again; `restoreAll`: every one.
 */
export type BrowserThemeUpdate = { mode?: 'app' | 'original'; site?: { tabId: string; original: boolean }; keepSite?: string; restoreSite?: string; restoreAll?: true };
export type BrowserThemePolicy = { token: number; theme: ThemeId | null; url: string };
