import type { PreviewBounds } from './preview-preparation';

import type { BrowserPage } from '../core/browser/browser-state';
import type { ReaderAnchor, ReaderSnapshot } from '../core/browser/reader-article';
import type { WebHistory } from '../core/workspace/tab-navigation';
export type { BrowserPage } from '../core/browser/browser-state';
export type { ReaderAnchor, ReaderArticle, ReaderSnapshot } from '../core/browser/reader-article';
export type BrowserPlace = { url: string; title: string; bookmarked: boolean; lastVisit: number; visits: number };
export type BrowserPlaceScope = 'all' | 'bookmarks' | 'history';
export type BrowserDownload = {
  id: string; url: string; name: string; path: string; received: number; total: number;
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted';
  paused: boolean; resumable: boolean; startedAt: number;
};
/** `resume` continues a transfer from its bytes on disk, also one a previous run left unfinished; `retry` fetches the file again. */
export type DownloadCommand = 'pause' | 'resume' | 'cancel' | 'open' | 'show' | 'remove' | 'retry';
export type BrowserExtensionInfo = {
  id: string; name: string; version: string; description: string; manifestVersion: number;
  enabled: boolean; builtin: boolean; hasPopup: boolean; hasOptions: boolean;
  permissions: string[]; hostPermissions: string[]; error: string | null;
  webStoreId?: string; icon?: string;
};
export type BrowserExtensionAction = { id: string; title: string; badge: string; color: string; icon: string | null; enabled: boolean };
export type ExtensionInstallKind = 'folder' | 'archive' | 'web-store';
export type ExtensionPage = 'popup' | 'options';
/** `embedder` is set when a site embedded in another site's page asks: the page's origin. */
export type BrowserPermissionRequest = { token: string; origin: string; embedder?: string; permissions: string[]; label: string };
export type BrowserAuthRequest = { token: string; origin: string; realm: string };
/**
 * A page's alert(), confirm() or prompt(), waiting for the user. `origin` names the site that asks
 * (`embedded`: a frame inside the page); `suppressible`: the page has asked before in this document,
 * so the user may silence it.
 */
export type BrowserDialogRequest = { token: string; kind: 'alert' | 'confirm' | 'prompt'; origin: string; embedded: boolean;
  message: string; value: string; suppressible: boolean };
export type BrowserDialogAnswer = { accepted: boolean; value?: string; mute?: boolean };
/** What "Clear browsing data" can remove. Bookmarks are never part of it. */
export const BROWSER_DATA_CATEGORIES = ['history', 'cookies', 'cache', 'downloads', 'site-settings', 'passwords'] as const;
export type BrowserDataCategory = typeof BROWSER_DATA_CATEGORIES[number];
export type BrowserDataClearResult = { cleared: BrowserDataCategory[]; failed: Array<{ category: BrowserDataCategory; error: string }> };
export type BrowserCommand = 'back' | 'forward' | 'reload' | 'stop' | 'activate' | 'focus' | 'mute' | 'external' | 'save' | 'save-pdf' | 'protection'
  | 'pdf-original' | 'zoom-in' | 'zoom-out' | 'zoom-reset' | 'reload-no-cache' | 'permissions' | 'passwords' | 'site-info'
  /** Print the page; show its source in a new tab; continue past a certificate error; review a waiting security-key request. */
  | 'print' | 'view-source' | 'trust-certificate' | 'security-key';
export type BrowserEvent =
  | { type: 'page'; page: BrowserPage }
  | { type: 'open'; page: BrowserPage; background: boolean }
  /** The tab was selected. `keyboard`: its own native view took the keyboard, which the shell document is not told otherwise. */
  | { type: 'focus'; id: string; keyboard?: boolean }
  | { type: 'close'; id: string }
  | { type: 'navigation'; id: string }
  | { type: 'document'; id: string }
  | { type: 'reader'; id: string }
  | { type: 'history'; id: string; direction: -1 | 1 }
  | { type: 'places' }
  | { type: 'extensions' }
  | { type: 'theme-settings' }
  | { type: 'download'; download: BrowserDownload }
  /** A transfer began. Unlike `download`, only the window it began in receives this. */
  | { type: 'download-started'; id: string }
  | { type: 'download-removed'; id: string }
  | { type: 'permissions'; id: string; requests: BrowserPermissionRequest[] }
  | { type: 'auth'; id: string; request: BrowserAuthRequest | null }
  | { type: 'dialog'; id: string; request: BrowserDialogRequest | null }
  | { type: 'passwords'; id: string; state: import('../core/browser/passwords').BrowserPasswordState | null }
  | { type: 'password-store' }
  | { type: 'find'; id: string; query: string; active: number; matches: number };
export type BrowserApi = {
  themeSettings(): Promise<import('./browser-theme').BrowserThemeSettings>;
  updateThemeSettings(update: import('./browser-theme').BrowserThemeUpdate): Promise<import('./browser-theme').BrowserThemeSettings>;
  /** A dialog of the shell that is typed into takes the keyboard from the page in front (true), and gives it back when it closes (false). */
  dialogKeyboard(held: boolean): void;
  ready(): void;
  create(id: string, input: string, history?: WebHistory): Promise<BrowserPage>;
  history(id: string): Promise<WebHistory>;
  navigate(id: string, input: string): Promise<void>;
  command(id: string, command: BrowserCommand): Promise<boolean | void>;
  close(id: string, remember?: boolean): Promise<boolean>;
  reopen(): Promise<void>;
  authenticate(id: string, token: string, credentials: { username: string; password: string } | null): Promise<void>;
  /** Answer a page's alert(), confirm() or prompt(). */
  answerDialog(id: string, token: string, answer: BrowserDialogAnswer): Promise<void>;
  /** `covered`: the pages are only hidden behind a shell overlay and come back when it closes. */
  layout(entries: Array<{ id: string; bounds: PreviewBounds; canGoBack?: boolean; canGoForward?: boolean }>, covered?: boolean): void;
  capture(id: string): Promise<string | null>;
  pdfRange(id: string, token: string, begin: number, end: number): Promise<Uint8Array>;
  pdfMenu(id: string, token: string, selection: string): Promise<import('../core/reading/reading-menu').ReadingMenuCommand | null | void>;
  readerExtract(id: string): Promise<ReaderSnapshot | null>;
  readerMenu(id: string, context: { selection: string; link: string }): Promise<import('../core/reading/reading-menu').ReadingMenuCommand | null>;
  readerExport(id: string, format: 'markdown' | 'pdf'): Promise<{ canceled: boolean; path?: string }>;
  readerRestore(id: string, anchor: ReaderAnchor): Promise<boolean>;
  find(id: string, text: string, forward?: boolean, next?: boolean): void;
  places(query: string, scope?: BrowserPlaceScope): Promise<BrowserPlace[]>;
  bookmarks(parentId: string, query: string, offset: number): Promise<import('../core/browser/bookmarks').BookmarkListing>;
  importBookmarks(): Promise<import('../core/browser/bookmarks').BookmarkImportResult | null>;
  undoBookmarkImport(batch: string): Promise<void>;
  /** Writes every bookmark as a Netscape HTML file other browsers import; null when the save was canceled. */
  exportBookmarks(): Promise<import('../core/browser/bookmarks').BookmarkExportResult | null>;
  bookmark(url: string, title: string, bookmarked: boolean): Promise<void>;
  deleteHistory(url?: string): Promise<void>;
  /** Clears the chosen categories for every site, for all time. One failing category does not stop the others. */
  clearData(categories: BrowserDataCategory[]): Promise<BrowserDataClearResult>;
  /** Saved logins without their passwords. */
  passwords(): Promise<import('../core/browser/passwords').BrowserPasswordList>;
  /** The one password the user asked to see or copy. */
  revealPassword(id: string): Promise<string>;
  removePassword(id: string): Promise<void>;
  addPassword(input: { url: string; username: string; password: string }): Promise<void>;
  /** Change a saved login's user name and/or password; an omitted field is kept. */
  updatePassword(id: string, changes: { username?: string; password?: string }): Promise<void>;
  /** Ask again for a site that was set to "never save". */
  allowPasswordSaving(origin: string): Promise<void>;
  importPasswords(): Promise<import('../core/browser/passwords').BrowserPasswordImportResult | null>;
  exportPasswords(): Promise<import('../core/browser/passwords').BrowserPasswordExportResult | null>;
  downloads(): Promise<BrowserDownload[]>;
  downloadCommand(id: string, command: DownloadCommand): Promise<void>;
  restore(): Promise<BrowserPage[]>;
  extensions(): Promise<BrowserExtensionInfo[]>;
  installExtension(kind: ExtensionInstallKind, input?: string): Promise<BrowserExtensionInfo[]>;
  setExtensionEnabled(id: string, enabled: boolean): Promise<BrowserExtensionInfo[]>;
  removeExtension(id: string): Promise<BrowserExtensionInfo[]>;
  extensionActions(tabId: string): Promise<BrowserExtensionAction[]>;
  activateExtension(id: string, tabId: string, bounds: PreviewBounds): Promise<void>;
  extensionMenu(tabId: string, bounds: PreviewBounds): Promise<void>;
  openExtension(id: string, page: ExtensionPage, tabId?: string): Promise<void>;
  onEvent(listener: (event: BrowserEvent) => void): () => void;
};
