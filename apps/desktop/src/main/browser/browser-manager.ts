import { nativeDialogsRequested, pathDialog } from '../dialogs/path-picker';
import { releaseDownloadReservation, reserveDownloadPath } from './download-path';
import { app, desktopCapturer, dialog, ipcMain, Menu, net, session, shell, webContents, webFrameMain, WebContentsView, type Session, type WebContents, type Rectangle, type BrowserWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import { promises as fs, writeFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { browserNavigation, browserURL, isLocalPageURL, isWebURL, LOCAL_PAGE_PREFIX, localPagePath, viewSourceTarget, type BrowserAddressOptions } from '../../core/browser/browser-url';
import { acceptLanguages, browserUserAgent, spellCheckLanguages } from '../../core/browser/user-agent';
import { SiteCompatibility } from './site-compat';
import { browserFailure, browserFailureMessage } from '../../core/browser/browser-failure';
import { permissionSummaryLines } from './extension-package';
import { appZoomStep } from '../../core/zoom';
import { BROWSER_DATA_CATEGORIES, type BrowserCommand, type BrowserDialogAnswer, type BrowserDataCategory, type BrowserDataClearResult, type BrowserEvent, type BrowserExtensionInfo, type BrowserPage, type BrowserPlaceScope, type DownloadCommand, type ExtensionInstallKind, type ExtensionPage } from '../../protocol/browser';
import type { WebHistory } from '../../core/workspace/tab-navigation';
import { readPreviewBounds, type PreviewBounds } from '../../protocol/preview-preparation';
import type { WindowState } from '../windows/window-state';
import { nativeZoomBounds, type WorkspaceZoom } from '../windows/workspace-zoom';
import type { WindowIpc } from '../ipc/window-ipc';
import { BrowserExtensions } from './browser-extensions';
import { parseBookmarks } from './bookmark-import';
import { serializeBookmarks } from '../../core/browser/bookmarks';
import { BrowserPlaces } from './browser-places';
import { BrowserFavicons } from './browser-favicons';
import { declaredIcons } from '../../core/browser/favicon';
import { BrowserDownloads } from './browser-downloads';
import { BrowserPdf } from './browser-pdf';
import { extractReaderArticle, holdReaderAnchor, prepareConversation, restoreReaderAnchor } from './browser-reader';
import { readReaderAnchor, type ReaderAnchor } from '../../core/browser/reader-article';
import { asksEachTime, BrowserPermissions, pageOnly } from './browser-permissions';
import { BrowserDialogs } from './browser-dialogs';
import { LocalHosts } from './local-hosts';
import { LOCAL_PAGE_SCHEME, LocalPages } from './local-pages';
import { searchSetting } from './search-setting';
import { applicationLabel } from './external-application';
import { SitePermissions } from './site-permissions';
import { BrowserPasswords } from './browser-passwords';
import { PasswordStore } from './password-store';
import { parsePasswordCsv, serializePasswordCsv } from '../../core/browser/password-csv';
import { PASSWORD_LIMITS, typedPasswordOrigin } from '../../core/browser/passwords';
import { browserContextMenu } from './browser-context-menu';
import { showReadingMenu } from '../menu/reading-menu';
import { showContextMenu } from '../menu/menu-overlay';
import { SAVE_AS_PDF } from '../../core/ui/command-names';
import type { ReaderSnapshot } from '../../protocol/browser';
import { BrowserAuth } from './browser-auth';
import { BrowserTabDrag } from './browser-tab-drag';
import { BrowserThemes } from './browser-themes';
import { browserIdleTime, browserMemoryProbe } from './browser-memory';
import type { MemoryPressure } from '../../core/memory/memory-policy';
import type { MemoryContext } from '../../protocol/memory';
import { DEFAULT_PREVIEW_THEME } from '../../core/preview/preview-preferences';

type SleepingPage = { history: WebHistory; scroll: { x: number; y: number }; page: BrowserPage };
type Entry = { lastUsed: number; edited?: boolean; popup?: boolean; sleeping?: SleepingPage; sleepTask?: Promise<boolean>; owner: number; view: WebContentsView; contents: WebContents; page: BrowserPage; navigation: number; bounds?: Rectangle;
  document: number; pdf?: BrowserPdf; reader?: { snapshot: ReaderSnapshot; document: number }; menuGeneration: number; find?: { request: number; query: string };
  popups: number[]; externalRequests: number[]; externalPending?: boolean;
  historyUrls: string[]; historyIndex: number; canGoBack?: boolean; canGoForward?: boolean; closing?: (value: boolean) => void;
  /** The origin whose document supplied `page.favicon`. */
  faviconOrigin?: string;
  /** Counts this tab's icon lookups, so that only the newest labels it; and the `document` whose page was last asked for its icons. */
  faviconLookup: number; faviconAsked?: number;
  /** The same address over HTTP, tried once when the HTTPS attempt of this navigation brings no page. */
  fallback?: { url: string; navigation: number; timer: ReturnType<typeof setTimeout> };
  /** The certificate that could not be verified for the page being loaded; the user may choose to continue with it. */
  certificate?: { host: string; fingerprint: string; error: string };
  /** The page's script has stopped answering; `hung` closes the question that is open about it. */
  unresponsive?: boolean; hung?: AbortController;
  /** The user is being asked whether a submitted form may be sent again. */
  reposting?: boolean;
  /** Frames whose passkey or security-key request is waiting for the user's key. */
  credentials: Map<string, Electron.WebFrameMain> };
/** Addresses that belong to Chromium or to Setdown itself, and the ones Chrome never hands to another application. */
const INTERNAL_SCHEMES = new Set(['file', 'javascript', 'data', 'blob', 'about', 'chrome', 'chrome-extension', 'chrome-untrusted', 'chrome-search', 'devtools',
  'view-source', 'filesystem', 'ws', 'wss', 'ftp', 'marktex-resource', 'marktex-preview', LOCAL_PAGE_SCHEME,
  'afp', 'disk', 'disks', 'hcp', 'ie.http', 'mk', 'ms-help', 'ms-msdt', 'nntp', 'res', 'search', 'search-ms', 'shell', 'vbscript', 'vnd.ms.radio']);
/** A certificate error the user is never offered to continue past, as in Chrome. */
const FATAL_CERTIFICATE_ERRORS = new Set(['net::ERR_CERT_REVOKED', 'net::ERR_SSL_PINNED_KEY_NOT_IN_CERT_CHAIN', 'net::ERR_CERTIFICATE_TRANSPARENCY_REQUIRED']);
type PreviousTab = { url: string; title: string };
const downloadName = (suggested: string, url: string): string => {
  let name = suggested;
  if (!name) { try { name = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? ''); } catch { /* Named below. */ } }
  return name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 150) || 'download';
};
type Options = { stateFor(id: number): WindowState | null; states(): Iterable<WindowState>; zoom: WorkspaceZoom;
  globalTabDragPointer?: boolean;
  memoryProtected?(id: string): boolean;
  theme?(): import('../../core/preview/preview-preferences').PreviewThemeId;
  createWindow?(): BrowserWindow;
  fullscreenChanged?(owner: number, active: boolean): void;
  openFile(state: WindowState, file: string): Promise<unknown> };
type BrowserLayout = Array<{ id: string; bounds: PreviewBounds; canGoBack?: boolean; canGoForward?: boolean }>;
const blankPage = (id: string, url: string): BrowserPage => ({ id, url, title: url === 'about:blank' ? 'New web tab' : url,
  startPage: url === 'about:blank', loading: false, canGoBack: false, canGoForward: false, audible: false, muted: false, zoomPercent: 100, error: null, protection: 'starting' });

/** Adapted from Min's viewManager: persistent page identity, popup adoption,
 * and isolated browser sessions, with Setdown's per-group bounds and ownership. */
export class BrowserManager {
  readonly views = new Map<string, Entry>();
  private readonly places = new BrowserPlaces();
  private readonly favicons = new BrowserFavicons((url, init) => this.session.fetch(url, init), (bytes, type) => this.places.favicon(bytes, type));
  private readonly downloads = new BrowserDownloads(event => { this.extensions?.downloads?.publish(event); this.broadcast(event); }, (id, owner) => {
    // The window that asked shows the download. One no page asked for (an extension's) belongs to the window in use.
    const target = owner ?? Array.from(this.options.states()).find(state => state.window.isFocused())?.webContentsId;
    if (target !== undefined) this.send(target, { type: 'download-started', id });
  });
  private profile?: Session;
  private extensions?: BrowserExtensions;
  private ready?: Promise<void>;
  private owners = new Set<number>();
  private readonly layouts = new Map<number, BrowserLayout>();
  /** Windows whose pages are hidden behind a shell overlay rather than replaced by another tab. */
  private readonly covered = new Set<number>();
  /** Per window, the page that held the keyboard when a dialog of the shell took it (see dialogKeyboard). */
  private readonly dialogKeyboards = new Map<number, Entry>();
  private readonly fullscreens = new Map<number, { entry: Entry; restoreWindow: boolean }>();
  private restored = false;
  private saved = new Map<string, BrowserPage>();
  private readonly sleeping = new Map<string, SleepingPage>();
  private dormant = new Map<string, number>();
  private transferring = new Set<number>();
  private saveTimer?: ReturnType<typeof setTimeout>;
  private saving = Promise.resolve();
  private extensionInstallBusy = false;
  private readonly rendererWaiters = new Map<number, () => void>();
  /** Windows whose shell has restored its tabs and can show a new one. */
  private readonly readyShells = new Set<number>();
  private readonly requested = new Map<number, string[]>();
  private readonly closedTabs = new Map<number, Array<{ url: string; title: string }>>();
  private readonly compatibility = new SiteCompatibility(path.join(app.getPath('userData'), 'browser-site-compat'));
  private readonly auth = new BrowserAuth((owner, id, request) => this.send(owner, { type: 'auth', id, request }));
  private readonly dialogs = new BrowserDialogs((owner, id, request) => this.send(owner, { type: 'dialog', id, request }));
  private readonly localHosts = new LocalHosts();
  private readonly localPages = new LocalPages(path.join(app.getPath('userData'), 'browser-local-pages.key'));
  /** Sites whose unverified certificate the user chose to continue with, until the application quits: host → certificate fingerprint. */
  private readonly certificates = new Map<string, string>();
  /** "Save … As": where the user chose to put the download of an address. */
  private readonly savePaths = new Map<string, string[]>();
  private readonly tabsFile = path.join(app.getPath('userData'), 'browser-tabs.json');
  /** What the previous run left behind: its web tabs, and whether it ended on its own. Read before this run writes the file. */
  private readonly previous: Promise<{ clean: boolean; tabs: PreviousTab[] }> = fs.readFile(this.tabsFile, 'utf8').then(text => {
    const stored = JSON.parse(text) as unknown, rows = Array.isArray(stored) ? stored : (stored as { tabs?: unknown })?.tabs;
    const tabs = (Array.isArray(rows) ? rows : []).filter(row => row && typeof row.title === 'string' && (isWebURL(row.url) || isLocalPageURL(row.url)))
      .slice(0, 200).map(row => ({ url: String(row.url), title: String(row.title).slice(0, 500) }));
    // Files written before this flag existed are a list, and count as a normal end.
    return { clean: Array.isArray(stored) || (stored as { clean?: unknown })?.clean !== false, tabs };
  }).catch(() => ({ clean: true, tabs: [] }));
  /** The previous run's tabs, until "Reopen Closed Web Tab" or crash recovery has brought them back. */
  private previousTabs: PreviousTab[] = [];
  private recovered = false;
  /** The application is quitting: only `flushOnExit` writes the tab list from here on. */
  private exiting = false;
  private readonly sitePermissions = new SitePermissions(path.join(app.getPath('userData'), 'browser-site-permissions.json'));
  private readonly permissions = new BrowserPermissions(contents => {
    const entry = this.forContents(contents);
    return entry ? { id: entry.page.id, owner: entry.owner, contents: entry.contents, visible: entry.view.getVisible() } : undefined;
  }, (owner, id, requests) => {
    this.send(owner, { type: 'permissions', id, requests });
    // A page that asked for a permission's state reads the new answer (page-world.ts).
    const entry = this.views.get(id);
    try { if (entry && this.live(entry)) for (const frame of entry.contents.mainFrame.framesInSubtree) if (!frame.isDestroyed()) frame.send('browser:permission-change'); }
    catch { /* The page is going away. */ }
  }, this.sitePermissions, (contents, url) => { const entry = this.forContents(contents); if (entry) void this.external(entry, url); });
  private readonly passwords = new BrowserPasswords(new PasswordStore(path.join(app.getPath('userData'), 'browser-passwords.bin')),
    (owner, id, state) => this.send(owner, { type: 'passwords', id, state }), () => this.broadcast({ type: 'password-store' }));
  readonly webThemes = new BrowserThemes(() => this.views.values(), () => this.options.theme?.() ?? DEFAULT_PREVIEW_THEME, settings => {
    const item = Menu.getApplicationMenu()?.getMenuItemById('menu-theme-web');
    if (item) item.checked = settings.mode === 'app';
    this.broadcast({ type: 'theme-settings' });
  });
  readonly tabDrag: BrowserTabDrag;
  constructor(private readonly options: Options) {
    this.tabDrag = new BrowserTabDrag(id => options.stateFor(id)?.window, () => options.theme?.() ?? DEFAULT_PREVIEW_THEME,
      options.globalTabDragPointer);
    void this.localHosts.load();
    void this.previous.then(previous => { this.previousTabs = previous.tabs; });
    this.downloads.starter = { resume: options => this.session.createInterruptedDownload(options), fetch: url => this.session.downloadURL(url) };
  }
  /** How a typed address is read: the user's search engine, and the names this computer resolves by itself. */
  private addressOptions(): BrowserAddressOptions { return { engine: searchSetting.engine(), localName: this.localHosts.has }; }
  /** The address the tab shows for the page in its view. */
  private address(entry: Entry): string { return this.localPages.display(entry.contents.getURL()); }
  get memoryStats() { return { webPages: this.views.size, sleepingWebPages: this.sleeping.size }; }
  async reclaim(pressure: MemoryPressure, contexts: Map<number, MemoryContext>): Promise<void> {
    // Downloads are globally protected until their owning page can be attributed.
    if (this.downloads.activeCount) return;
    const idle = browserIdleTime(pressure);
    const eligible = (entry: Entry) => {
      const context = contexts.get(entry.owner), id = entry.page.id;
      return !!context && !context.visible.includes(id) && !context.protected.includes(id)
        && this.live(entry) && !entry.view.getVisible() && !entry.closing && !entry.sleepTask
        && !this.options.memoryProtected?.(id) && !entry.page.keepAwake && !entry.edited && !entry.popup && !entry.popups.length && !entry.pdf && !entry.reader
        && !entry.externalPending && !entry.page.loading && !entry.contents.isLoading() && !entry.contents.isCurrentlyAudible()
        && !this.permissions.protects(id) && !this.auth.protects(id) && !this.dialogs.protects(id) && !entry.credentials.size && !entry.unresponsive
        && isWebURL(entry.page.url)
        // Sleeping destroys the page that an open DevTools window is inspecting.
        && !entry.contents.isDevToolsOpened()
        && Date.now() - entry.lastUsed >= idle;
    };
    for (const entry of [...this.views.values()].sort((a, b) => a.lastUsed - b.lastUsed).filter(eligible).slice(0, 2)) {
      const generation = entry.document, owner = entry.owner;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const scroll = await Promise.race([
        entry.contents.executeJavaScriptInIsolatedWorld(991, [{ code: browserMemoryProbe }]).catch(() => null),
        new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 1000); }),
      ]).finally(() => clearTimeout(timer)) as { x: number; y: number } | null;
      if (!scroll || !Number.isFinite(scroll.x) || !Number.isFinite(scroll.y) || entry.document !== generation || entry.owner !== owner || !eligible(entry)) continue;
      const navigation = entry.contents.navigationHistory;
      const history: WebHistory = { entries: navigation.getAllEntries(), index: navigation.getActiveIndex() };
      // Chromium pageState preserves history/scroll, but is not an unbounded cache.
      if (!history.entries.length || history.entries.length > 1000 || JSON.stringify(history).length > 262144
        || history.entries.some(page => !isWebURL(page.url) && page.url !== 'about:blank')) continue;
      entry.sleeping = { history, scroll, page: { ...entry.page, sleeping: true, loading: false, audible: false } };
      const task = new Promise<boolean>(resolve => {
        entry.closing = resolve;
        // Respect beforeunload. Automatic eviction must never confirm data loss.
        entry.contents.close({ waitForBeforeUnload: true });
      });
      entry.sleepTask = task;
      void task.finally(() => { entry.sleepTask = undefined; });
      // Unresponsive pages stay protected; monitoring must not wait indefinitely.
    }
  }
  private pageZoom(entry: Entry): number { return this.options.zoom.tabFactor(entry.page.id); }
  private zoomPage(entry: Entry, steps: unknown, requireVisible = true): void {
    if (!this.live(entry) || (requireVisible && !entry.view.getVisible())) return;
    this.options.zoom.changeTab(entry.page.id, steps);
  }
  private get session() {
    if (!this.profile) {
      this.profile = session.fromPartition('persist:setdown-browser');
      // Websites see Chromium, as from Chrome: no application or Electron token. They are told every
      // language the user reads, and English last; Electron alone names only the interface language.
      const languages = app.getPreferredSystemLanguages();
      this.profile.setUserAgent(browserUserAgent(app.userAgentFallback), acceptLanguages(languages));
      // macOS checks spelling with the system's own languages.
      if (process.platform !== 'darwin') {
        try {
          const spelling = spellCheckLanguages(languages, this.profile.availableSpellCheckerLanguages);
          if (spelling.length) this.profile.setSpellCheckerLanguages(spelling);
        } catch (error) { console.warn('Spell checking keeps its default language:', error); }
      }
      this.profile.protocol.handle(LOCAL_PAGE_SCHEME, request => this.localPages.handle(request));
      // Without a listener Electron cancels a sign-in for which a security key offers more than one passkey.
      this.profile.on('select-webauthn-account', (_event, details, callback) => { void this.chooseAccount(details, callback); });
      // Session frame preloads follow committed subframe documents, including
      // frames created/navigated after the owning WebContents was initialized.
      this.profile.registerPreloadScript({ id: 'setdown-page-preload', type: 'frame',
        filePath: path.join(__dirname, 'page-preload.cjs') });
      this.permissions.install(this.profile);
      this.profile.setDisplayMediaRequestHandler((request, callback) => { void this.shareScreen(request, callback); });
      this.profile.on('will-download', (_event, item, contents) => {
        if (this.extensions?.downloads?.claim(item, contents)) return;
        // A transfer the Downloads list continues keeps its file and its row; it starts when it is resumed.
        const continued = this.downloads.continued(item);
        if (continued) { this.downloads.track(item, undefined, continued); item.resume(); return; }
        const entry = this.forContents(contents);
        if (!entry && !this.downloads.repeated(item) && !(contents && this.isExtensionURL(contents.getURL()))) { item.cancel(); return; }
        // "Save … As": the user has already chosen the place.
        const chosen = this.chosenSavePath(item);
        if (chosen) { item.setSavePath(chosen); this.downloads.track(item, entry?.owner); return; }
        // GNOME routes Chromium's save prompt to GNOME Files. Like Chrome's default,
        // save into Downloads under a reserved unique name; the native prompt
        // remains for SETDOWN_NATIVE_DIALOGS=1.
        if (nativeDialogsRequested()) item.setSaveDialogOptions({ title: 'Save download', defaultPath: path.join(app.getPath('downloads'), path.basename(item.getFilename())) });
        else {
          try {
            const reserved = reserveDownloadPath(app.getPath('downloads'), item.getFilename());
            item.setSavePath(reserved);
            // A canceled download must not leave its empty reservation behind.
            item.once('done', (_done, result) => { if (result !== 'completed') void releaseDownloadReservation(reserved); });
          }
          catch { item.setSaveDialogOptions({ title: 'Save download', defaultPath: path.join(app.getPath('downloads'), path.basename(item.getFilename())) }); }
        }
        this.downloads.track(item, entry?.owner);
      });
    }
    return this.profile;
  }
  /** Start extensions ahead of the first web tab: uBlock's first-run filter
   * compilation takes seconds on a fresh profile, and first navigation must
   * not stall on it (the extension still starts before any remote load).
   * A failed warmup is not latched; ensureReady retries on demand. */
  warmup(): void { void this.ensureReady().catch(() => undefined); }
  private ensureExtensions(): BrowserExtensions {
    if (!this.extensions) {
      this.extensions = new BrowserExtensions(this.session, id => this.forContentsId(id)?.contents, {
        license: 'GPL-3.0',
        createWindow: async details => {
          if (!this.options.createWindow) throw Error('Creating a browser window is unavailable.');
          if (details.type && details.type !== 'normal') throw Error('Only normal Setdown windows are supported.');
          if (details.incognito || details.tabId !== undefined) throw Error('Private windows and moving an existing tab through windows.create are not supported.');
          const urls = details.url === undefined ? ['about:blank'] : Array.isArray(details.url) ? details.url : [details.url];
          if (!urls.length || urls.length > 20 || urls.some(url => typeof url !== 'string')) throw Error('Invalid window URLs.');
          const window = this.options.createWindow();
          await this.waitForRenderer(window);
          const state = this.options.stateFor(window.webContents.id);
          if (!state) throw Error('The new window is unavailable.');
          for (const [index, url] of urls.entries()) {
            const entry = this.openEntry(state.webContentsId, randomUUID(), this.extensionURL(url));
            this.send(entry.owner, { type: 'open', page: entry.page, background: index > 0 });
            void this.load(entry, entry.page.url);
          }
          if (details.focused === false) window.showInactive(); else window.show();
          return window;
        },
        removeWindow: window => { if (!window.isDestroyed()) window.close(); },
        createTab: async details => {
          const state = details.openerTabId ? this.options.stateFor(this.forContentsId(details.openerTabId)?.owner ?? -1)
            : Array.from(this.options.states()).find(state => state.window.id === details.windowId) ?? Array.from(this.options.states()).find(state => state.window.isFocused());
          if (!state) throw Error('No browser window.');
          const entry = this.openEntry(state.webContentsId, randomUUID(), this.extensionURL(details.url ?? 'about:blank'));
          this.send(entry.owner, { type: 'open', page: entry.page, background: details.active === false });
          void this.load(entry, entry.page.url);
          return [entry.contents, state.window];
        },
        selectTab: contents => { const entry = this.forContents(contents); if (entry) this.send(entry.owner, { type: 'focus', id: entry.page.id }); },
        removeTab: contents => {
          const entry = this.forContents(contents);
          if (entry && !this.transferring.has(contents.id)) void this.close(entry.owner, entry.page.id);
        },
      }, { downloads: this.downloads, changed: () => this.broadcast({ type: 'extensions' }), theme: this.options.theme });
      this.extensions.prepare();
    }
    return this.extensions;
  }
  private waitForRenderer(window: BrowserWindow): Promise<void> {
    const id = window.webContents.id;
    return new Promise((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timer); this.rendererWaiters.delete(id); window.removeListener('closed', closed);
        if (error) reject(error); else resolve();
      };
      const closed = () => finish(Error('Window closed during creation.'));
      const timer = setTimeout(() => finish(Error('The new window did not finish initializing.')), 30_000);
      window.once('closed', closed); this.rendererWaiters.set(id, () => finish());
    });
  }
  private ensureReady(): Promise<void> {
    const extensions = this.ensureExtensions();
    // Sign-in compatibility must be in place before a first navigation, but a
    // failure there only loses that one accommodation; browsing still starts.
    this.ready ??= Promise.all([extensions.start(),
      this.compatibility.start(this.session).catch(error => console.warn('Site compatibility rules are unavailable:', error))])
      .then(() => undefined, error => { this.ready = undefined; throw error; });
    return this.ready;
  }
  private extensionURL(url: string): string {
    return this.extensions?.extensionURL(url) ?? browserURL(url);
  }
  private isExtensionURL(url: string): boolean { return !!this.extensions?.isExtensionURL(url); }
  private forContents(contents: WebContents | null | undefined) { return contents && this.forContentsId(contents.id); }
  private forContentsId(id: number) { return Array.from(this.views.values()).find(entry => entry.contents.id === id); }
  private owned(owner: number, id: unknown): Entry {
    const entry = typeof id === 'string' ? this.views.get(id) : undefined;
    if (!entry || entry.owner !== owner || entry.contents.isDestroyed()) throw Error('This web tab does not belong to this window.');
    return entry;
  }
  readerReady(owner: number, id: string): boolean {
    const entry = this.views.get(id);
    return !!entry && this.live(entry) && entry.owner === owner && !!entry.reader && entry.reader.document === entry.document;
  }
  async exportReader(owner: number, id: string, format: 'markdown' | 'pdf', theme: import('../../core/preview/preview-preferences').PreviewThemeId) {
    const entry = this.owned(owner, id), reader = entry.reader;
    if (!reader || reader.document !== entry.document || entry.page.url !== reader.snapshot.article.url) return { canceled: true };
    const { exportReader } = await import('./reader-exporter');
    const state = this.options.stateFor(owner);
    if (!state || state.window.isDestroyed() || !this.live(entry) || entry.owner !== owner || entry.reader !== reader || reader.document !== entry.document) return { canceled: true };
    return exportReader(state.window, reader.snapshot.article, format, theme,
      () => this.live(entry) && entry.owner === owner && entry.reader === reader && reader.document === entry.document);
  }
  owns(owner: number, id: string) { return this.views.get(id)?.owner === owner || this.dormant.get(id) === owner; }
  reloadFocused(owner: number, ignoreCache = false): boolean {
    const id = this.options.zoom.activeTab(owner), entry = id ? this.views.get(id) : undefined;
    if (!entry || entry.owner !== owner || entry.contents.isDestroyed()) return false;
    void this.reloadPage(entry, ignoreCache);
    return true;
  }
  /**
   * Every reload goes through here. Chromium holds back the reload of a page that a submitted
   * form produced until the user agrees to send the form again, and Electron has no hook for
   * that question: the reload simply does not start. Ask, then reload through the DevTools
   * protocol, which skips Chromium's check.
   */
  private async reloadPage(entry: Entry, ignoreCache = false): Promise<void> {
    const wc = entry.contents, state = this.options.stateFor(entry.owner);
    if (!this.live(entry)) return;
    entry.page.error = null; entry.page.failure = undefined;
    this.dialogs.clear(entry.page.id);
    if (entry.page.protection !== 'ready' || wc.isCrashed() || this.address(entry) !== entry.page.url) { await this.load(entry, entry.page.url); return; }
    if (ignoreCache) wc.reloadIgnoringCache(); else wc.reload();
    if (wc.isLoading() || !state || !isWebURL(wc.getURL()) || entry.reposting) return;
    const owner = entry.owner, generation = entry.document;
    entry.reposting = true;
    try {
      const choice = await dialog.showMessageBox(state.window, { type: 'question', message: 'Send this form again?',
        detail: 'This page shows the result of a form you submitted. Reloading it sends the form once more, which may repeat a purchase or a post.',
        buttons: ['Cancel', 'Send Again'], defaultId: 0, cancelId: 0 });
      if (choice.response !== 1 || !this.live(entry) || entry.owner !== owner || entry.document !== generation) return;
      const attached = wc.debugger.isAttached();
      if (!attached) wc.debugger.attach('1.3');
      try { await wc.debugger.sendCommand('Page.reload', { ignoreCache }); }
      finally { if (!attached) { try { wc.debugger.detach(); } catch { /* Already detached. */ } } }
    } catch (error) { console.warn('Could not send the form again:', error); }
    finally { entry.reposting = false; }
  }
  /** The system's print dialog, as the page's own `window.print()` opens it. "Save as PDF" is one of its printers. */
  private print(entry: Entry) {
    if (!this.live(entry) || entry.contents.isCrashed()) return;
    entry.contents.print({}, (success, reason) => { if (!success && reason && !/cancel/i.test(reason)) console.warn('Printing failed:', reason); });
  }
  private viewSource(entry: Entry) {
    const url = this.live(entry) ? entry.contents.getURL() : '';
    if (isWebURL(url)) void this.openLink(entry.owner, `view-source:${url}`).catch(error => this.error(entry, error));
  }
  /** "Save … As": ask for the place first, then download there. An ordinary download goes to Downloads without asking. */
  private async saveAs(entry: Entry, url: string, suggested: string) {
    const state = this.options.stateFor(entry.owner), owner = entry.owner, generation = entry.document;
    let key: string;
    try { key = new URL(url).href; } catch { return; }
    if (!state) return;
    const result = await pathDialog.showSaveDialog(state.window, { title: 'Save as', defaultPath: path.join(app.getPath('downloads'), downloadName(suggested, url)) });
    if (result.canceled || !result.filePath || !this.live(entry) || entry.owner !== owner || entry.document !== generation) return;
    const file = result.filePath, queue = this.savePaths.get(key) ?? [];
    queue.push(file); this.savePaths.set(key, queue);
    // A download that never starts must not leave its place behind for a later one of the same address.
    setTimeout(() => {
      const waiting = this.savePaths.get(key), index = waiting?.indexOf(file) ?? -1;
      if (index >= 0) { waiting!.splice(index, 1); if (!waiting!.length) this.savePaths.delete(key); }
    }, 60_000).unref();
    entry.contents.downloadURL(url);
  }
  private chosenSavePath(item: Electron.DownloadItem): string | undefined {
    let key: string;
    try { key = new URL(item.getURLChain()[0] ?? item.getURL()).href; } catch { return undefined; }
    const queue = this.savePaths.get(key), file = queue?.shift();
    if (queue && !queue.length) this.savePaths.delete(key);
    return file;
  }
  /** Whether the site demands verified connections (HSTS). Chromium answers from its own records; the site is not contacted. */
  private strictTransport(host: string): Promise<boolean> {
    return new Promise(resolve => {
      let settled = false;
      const request = net.request({ url: `http://${host.replace(/:\d+$/, '')}/`, session: this.session, redirect: 'manual', cache: 'only-if-cached' });
      const done = (strict: boolean) => {
        if (settled) return;
        settled = true; clearTimeout(timer); resolve(strict);
        try { request.abort(); } catch { /* Already finished. */ }
      };
      // Without an answer, assume the stricter case: no way past the error is offered.
      const timer = setTimeout(() => done(true), 3000);
      request.on('redirect', (status, _method, url, headers) => done(status === 307 && /^https:/i.test(url)
        && [headers['non-authoritative-reason']].flat().some(reason => /^hsts$/i.test(String(reason)))));
      request.on('response', () => done(false)); request.on('error', () => done(false));
      request.end();
    });
  }
  private async trustCertificate(entry: Entry) {
    const state = this.options.stateFor(entry.owner), certificate = entry.certificate;
    if (!state || !certificate || !entry.page.failure?.certificate) return;
    const owner = entry.owner, navigation = entry.navigation;
    const choice = await dialog.showMessageBox(state.window, { type: 'warning', message: `Continue to ${certificate.host}?`,
      detail: `Setdown could not verify that this site is really ${certificate.host} (${certificate.error.replace(/^net::/, '')}). Someone on the network may read or change what you send and receive.\n\nIf you continue, this site’s certificate is accepted until Setdown quits.`,
      buttons: ['Cancel', 'Continue'], defaultId: 0, cancelId: 0 });
    if (choice.response !== 1 || !this.live(entry) || entry.owner !== owner || entry.navigation !== navigation || entry.certificate !== certificate) return;
    this.certificates.set(certificate.host, certificate.fingerprint);
    await this.load(entry, entry.page.url);
  }
  /** A site asks the user to identify themselves with a certificate: the user picks one, or sends none. */
  private async chooseClientCertificate(entry: Entry, url: string, list: Electron.Certificate[], respond: (certificate: Electron.Certificate) => void) {
    let settled = false;
    const finish = (certificate?: Electron.Certificate) => {
      if (settled) return;
      settled = true;
      // Electron continues without a certificate when it is given null.
      try { (respond as (certificate: Electron.Certificate | null) => void)(certificate ?? null); }
      catch (error) { console.error('Could not answer the certificate request:', error); }
    };
    try {
      const state = this.options.stateFor(entry.owner), owner = entry.owner;
      if (!state || !this.live(entry) || !entry.view.getVisible() || !list.length) { finish(); return; }
      let host = url; try { host = new URL(url).host; } catch { /* Shown as given. */ }
      let chosen: Electron.Certificate | undefined;
      await showContextMenu(state, [
        { label: `Identify yourself to ${host}`, enabled: false },
        ...list.slice(0, 30).map(certificate => ({
          label: `${certificate.subjectName || 'Certificate'} · issued by ${certificate.issuerName || 'an unknown issuer'}`.replace(/\s+/g, ' ').slice(0, 120),
          click: () => { if (this.live(entry) && entry.owner === owner) chosen = certificate; } })),
        { type: 'separator' }, { label: 'Don’t Send a Certificate' },
      ], { source: entry.contents, closed: () => finish(chosen) });
    } catch (error) { console.error('Could not ask for a client certificate:', error); finish(); }
  }
  /** A page whose script has stopped answering: the user waits for it or stops it. */
  private async askUnresponsive(entry: Entry) {
    const state = this.options.stateFor(entry.owner);
    // A page that waits for the user's answer to its own dialog is not stuck; a hidden page is asked about when it is shown.
    if (!state || entry.hung || !this.live(entry) || !entry.unresponsive || !entry.view.getVisible() || this.dialogs.protects(entry.page.id)) return;
    const controller = entry.hung = new AbortController();
    const choice = await dialog.showMessageBox(state.window, { type: 'warning', message: 'This page isn’t responding',
      detail: `${(entry.page.title || entry.page.url).slice(0, 200)}\n\nYou can wait for it to answer, or stop it.`,
      buttons: ['Wait', 'Stop Page'], defaultId: 0, cancelId: 0, signal: controller.signal }).catch(() => ({ response: 0 }));
    if (entry.hung !== controller) return;
    entry.hung = undefined;
    // "Wait": Chromium reports the page again if it still does not answer the next input.
    if (choice.response === 1 && this.live(entry) && entry.unresponsive) entry.contents.forcefullyCrashRenderer();
  }
  private settleUnresponsive(entry: Entry) { entry.unresponsive = false; entry.hung?.abort(); entry.hung = undefined; }
  private credential(entry: Entry, frame: Electron.WebFrameMain, waiting: boolean) {
    const key = `${frame.processId}:${frame.routingId}`;
    if (waiting) entry.credentials.set(key, frame); else entry.credentials.delete(key);
    this.publishCredentials(entry);
  }
  private publishCredentials(entry: Entry) {
    for (const [key, frame] of entry.credentials) if (frame.isDestroyed()) entry.credentials.delete(key);
    if (!!entry.page.securityKey === entry.credentials.size > 0) return;
    if (entry.credentials.size) entry.page.securityKey = true; else delete entry.page.securityKey;
    this.publish(entry);
  }
  /** Electron shows nothing while a site waits for a passkey or security key. The address bar says so, and this menu cancels it. */
  private securityKeyMenu(entry: Entry) {
    const state = this.options.stateFor(entry.owner);
    this.publishCredentials(entry);
    if (!state || !entry.credentials.size) return;
    void showContextMenu(state, [
      { label: 'This site is waiting for your passkey or security key', enabled: false },
      { label: 'Insert your security key and touch it.', enabled: false },
      ...(process.platform === 'linux' ? [{ label: 'A key that asks for a PIN and a passkey on a phone are not supported.', enabled: false }] : []),
      { type: 'separator' },
      { label: 'Cancel', click: () => { for (const frame of entry.credentials.values()) if (!frame.isDestroyed()) frame.send('browser:credential-cancel'); } },
    ], { source: entry.contents });
  }
  /**
   * A page's alert(), confirm() or prompt(): its script waits until the user answers in the tab.
   * `answer` receives what the page's call returns: nothing for alert, a boolean for confirm, text or null for prompt.
   */
  private pageDialog(entry: Entry, frame: Electron.WebFrameMain | null | undefined, kind: unknown, message: unknown, value: unknown,
    answer: (result: boolean | string | null) => void) {
    const refuse = () => answer(kind === 'confirm' ? false : null);
    try {
      if (!frame || frame.isDestroyed() || !this.live(entry) || (kind !== 'alert' && kind !== 'confirm' && kind !== 'prompt')
        || typeof message !== 'string' || typeof value !== 'string') { refuse(); return; }
      const top = entry.contents.mainFrame, embedded = frame !== top;
      // A frame of another site cannot stop the page to ask.
      if (embedded && frame.origin !== top.origin) { refuse(); return; }
      let origin = '';
      try { const url = new URL(frame.url); if (/^https?:$/.test(url.protocol)) origin = url.host; } catch { /* Named "This page". */ }
      void this.dialogs.ask({ owner: entry.owner, id: entry.page.id, document: entry.document }, kind, origin, embedded, message.slice(0, 10_000), value.slice(0, 10_000))
        .then(answer, refuse);
    } catch (error) { console.error('Could not ask a page’s question:', error); refuse(); }
  }
  /** A security key holds several passkeys for the site: the user says which account signs in. */
  private async chooseAccount(details: Electron.SelectWebauthnAccountDetails, respond: (credentialId?: string | null) => void) {
    let settled = false;
    const finish = (id?: string) => {
      if (settled) return;
      settled = true;
      // Without an account the request is cancelled and the page is told so.
      try { respond(id ?? null); } catch (error) { console.error('Could not answer the passkey request:', error); }
    };
    try {
      const frame = details.frame, contents = frame && !frame.isDestroyed() ? webContents.fromFrame(frame) : undefined;
      const entry = contents ? this.forContents(contents) : undefined, state = entry && this.options.stateFor(entry.owner);
      const accounts = Array.isArray(details.accounts) ? details.accounts.slice(0, 30) : [];
      if (!entry || !state || !this.live(entry) || !entry.view.getVisible() || !accounts.length) { finish(); return; }
      const owner = entry.owner;
      let chosen: string | undefined;
      await showContextMenu(state, [
        { label: `Sign in to ${String(details.relyingPartyId).slice(0, 80)} as`, enabled: false },
        ...accounts.map(account => ({
          label: ([account.displayName, account.name].filter(Boolean).join(' · ') || 'Unnamed account').replace(/\s+/g, ' ').slice(0, 120),
          click: () => { if (this.live(entry) && entry.owner === owner) chosen = account.credentialId; } })),
        { type: 'separator' }, { label: 'Cancel' },
      ], { source: entry.contents, closed: () => finish(chosen) });
    } catch (error) { console.error('Could not ask for a passkey account:', error); finish(); }
  }
  /** Web pages get their own DevTools in a separate window: a WebContentsView
   * has no window frame to dock into, and a detached window stays clear of the
   * shell's native-view layout, drag shields and overlay captures. */
  private toggleInspector(entry: Entry, point?: { x: number; y: number }): void {
    const wc = entry.contents;
    if (wc.isDestroyed()) return;
    if (point) { if (!wc.isDevToolsOpened()) wc.openDevTools({ mode: 'detach' }); wc.inspectElement(point.x, point.y); }
    else if (wc.isDevToolsOpened()) wc.closeDevTools();
    else wc.openDevTools({ mode: 'detach' });
  }
  /** The site of the web page in front of a window, as the list of sites that keep their own colours names it. */
  themeSite(owner: number): string | null {
    const id = this.options.zoom.activeTab(owner), entry = id ? this.views.get(id) : undefined;
    if (!entry || entry.owner !== owner || entry.contents.isDestroyed()) return null;
    const url = entry.contents.getURL();
    return isWebURL(url) ? new URL(url).origin : null;
  }
  /**
   * A dialog of the shell that is typed into opens above a page that holds the keyboard. The page is hidden behind its
   * picture and left alone (applyLayout), so no view would have the keyboard: the shell takes it for as long as the
   * dialog stands, and the page has it back when it shows again.
   */
  dialogKeyboard(owner: number, held: boolean): void {
    const state = this.options.stateFor(owner);
    if (!state || state.window.isDestroyed() || state.window.webContents.isDestroyed()) return;
    if (held) {
      const page = [...this.views.values()].find(entry => entry.owner === owner && !entry.contents.isDestroyed() && entry.contents.isFocused());
      if (page) this.dialogKeyboards.set(owner, page); else this.dialogKeyboards.delete(owner);
      if (state.window.isFocused()) state.window.webContents.focus();
      return;
    }
    const page = this.dialogKeyboards.get(owner);
    this.dialogKeyboards.delete(owner);
    // Only if nothing else took the keyboard meanwhile: the shell still has it and the page is back.
    if (page && page.owner === owner && !page.contents.isDestroyed() && page.view.getVisible() && state.window.isFocused() && state.window.webContents.isFocused()) page.contents.focus();
  }
  /** View › Theme › Keep Original Colors for This Site: the site in front keeps its own colours, or wears the theme again. */
  async toggleThemeSite(owner: number): Promise<void> {
    const site = this.themeSite(owner), id = this.options.zoom.activeTab(owner);
    if (site && id) await this.webThemes.update({ site: { tabId: id, original: !this.webThemes.snapshot().originalSites.includes(site) } }, site);
  }
  /** The window's active tab decides the target: its page when it is a web tab, otherwise the caller opens the app's own tools. */
  toggleDevTools(owner: number): boolean {
    const id = this.options.zoom.activeTab(owner), entry = id ? this.views.get(id) : undefined;
    if (!entry || entry.owner !== owner || entry.contents.isDestroyed()) return false;
    this.toggleInspector(entry);
    return true;
  }
  private send(owner: number, event: BrowserEvent) {
    const state = this.options.stateFor(owner);
    if (state && !state.window.isDestroyed() && !state.window.webContents.isDestroyed()) state.window.webContents.send('browser:event', event);
  }
  private broadcast(event: BrowserEvent) { for (const state of this.options.states()) this.send(state.webContentsId, event); }
  /** Tell the shell that this visible page holds the keyboard. The shell hears of a native view's
   * keyboard only from main: when the window system gives the view focus, and again before every
   * command that reaches the shell while the view has it. In between, the shell may have made
   * another group its active one, and it applies a command to its active tab. */
  private keyboardIn(entry: Entry) {
    if (this.live(entry) && entry.view.getVisible()) this.send(entry.owner, { type: 'focus', id: entry.page.id, keyboard: true });
  }
  /** Say so again if one of this window's visible pages holds the keyboard (see keyboardIn). */
  announceKeyboard(owner: number): boolean {
    for (const entry of this.views.values()) {
      if (entry.owner !== owner || entry.contents.isDestroyed() || !entry.view.getVisible() || !entry.contents.isFocused()) continue;
      this.keyboardIn(entry);
      return true;
    }
    return false;
  }
  private live(entry: Entry): boolean {
    const state = this.options.stateFor(entry.owner);
    return this.views.get(entry.page.id) === entry && !entry.contents.isDestroyed()
      && !!state && !state.window.isDestroyed() && !state.window.webContents.isDestroyed();
  }
  private publish(entry: Entry) {
    if (!this.live(entry)) return;
    const wc = entry.contents;
    entry.page = { ...entry.page, loading: wc.isLoading() || entry.page.protection === 'starting' || !!(entry.page.pdf && !entry.page.pdf.size && !entry.page.pdf.error), canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(), audible: wc.isCurrentlyAudible(), muted: wc.isAudioMuted(),
      zoomPercent: Math.round(this.pageZoom(entry) * 100) };
    this.send(entry.owner, { type: 'page', page: entry.page });
  }
  /**
   * Labels a tab with the first of a page's declared icons that loads. The lookup belongs to the
   * site, not to one document: it may end after the site's next page has begun to load, and that
   * page still wears it. Only the newest lookup counts, and never on another site.
   */
  private labelTab(entry: Entry, urls: readonly string[]) {
    const url = this.live(entry) ? entry.contents.getURL() : '', origin = isWebURL(url) ? new URL(url).origin : undefined;
    if (!origin) return;
    const lookup = ++entry.faviconLookup;
    void this.favicons.resolve(urls).then(icon => {
      if (!this.live(entry) || entry.faviconLookup !== lookup || entry.faviconOrigin !== origin || entry.page.favicon === (icon ?? undefined)) return;
      if (icon) entry.page.favicon = icon; else delete entry.page.favicon;
      this.saved.set(entry.page.id, entry.page); this.publish(entry);
    });
  }
  /**
   * Asks a page that has no icon yet which icons it declares. Chromium reports a page's icons
   * only when they differ from the ones the tab's previous page declared, and only once the page
   * has loaded: without this, a tab whose first lookup failed or was overtaken stays unlabelled
   * on every further page of the site, and so does a page of another site that shares the icon's
   * address. The page's own report still follows and replaces what was found here.
   */
  private askIcons(entry: Entry) {
    const wc = entry.contents, url = this.live(entry) ? wc.getURL() : '';
    if (!isWebURL(url) || entry.page.favicon || entry.pdf) return;
    void wc.executeJavaScriptInIsolatedWorld(991, [{ code: declaredIcons }]).then(urls => {
      if (this.live(entry) && wc.getURL() === url && !entry.page.favicon && Array.isArray(urls)) this.labelTab(entry, urls.filter(item => typeof item === 'string'));
    }).catch(() => {});
  }
  private clearPdf(entry: Entry) {
    const pdf = entry.pdf;
    entry.pdf = undefined; delete entry.page.pdf;
    void pdf?.dispose().catch(console.error);
  }
  private openPdf(entry: Entry) {
    this.clearPdf(entry);
    const pdf = entry.pdf = new BrowserPdf(), token = randomUUID();
    entry.page.pdf = { token };
    this.publish(entry);
    void pdf.open(entry.page.url, (url, init) => this.session.fetch(url, init)).then(size => {
      if (!this.live(entry) || entry.pdf !== pdf) return;
      entry.page.pdf = { token, size }; this.publish(entry);
    }).catch(error => {
      if (!this.live(entry) || entry.pdf !== pdf) return;
      entry.page.pdf = { token, error: error instanceof Error ? error.message : String(error) }; this.publish(entry);
    });
  }
  private error(entry: Entry, error: unknown) {
    entry.page.error = error instanceof Error ? error.message : String(error);
    this.publish(entry);
  }
  private persist() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), 400);
  }
  /** `clean`: written only when the application quits on its own. A file without it was left by a crash or a kill. */
  private serializedTabs(clean = false) {
    return JSON.stringify({ clean, tabs: [...this.saved.values()].filter(p => isWebURL(p.url) || isLocalPageURL(p.url)).map(p => ({ id: p.id, url: p.url, title: p.title })) });
  }
  flush() {
    clearTimeout(this.saveTimer);
    if (this.exiting || (!this.restored && !this.saved.size)) return Promise.resolve();
    const data = this.serializedTabs();
    const file = this.tabsFile;
    // The previous run's tabs are read before this run replaces them.
    this.saving = this.saving.catch(() => {}).then(() => this.previous).then(async () => {
      if (this.exiting) return;
      await fs.writeFile(`${file}.tmp`, data);
      // Checked and renamed in one step: a write still on its way when the application quits must not
      // replace the list written at exit, which alone says that the run ended on its own.
      if (!this.exiting) renameSync(`${file}.tmp`, file);
    });
    void this.saving.catch(console.error);
    return this.saving;
  }
  flushOnExit() {
    this.exiting = true; clearTimeout(this.saveTimer);
    this.downloads.flushOnExit();
    // will-quit cannot await promises. Commit the small tab manifest using a
    // different temporary file from any in-flight debounced write.
    if (!this.restored && !this.saved.size) return;
    const file = this.tabsFile;
    writeFileSync(`${file}.shutdown`, this.serializedTabs(true));
    renameSync(`${file}.shutdown`, file);
  }
  private trackOwner(owner: number) {
    if (this.owners.has(owner)) return;
    this.owners.add(owner);
    const state = this.options.stateFor(owner)!;
    const resize = () => { if (this.fullscreens.has(owner)) this.applyLayout(owner); };
    state.window.on('resize', resize);
    state.window.on('enter-full-screen', resize);
    state.window.on('leave-full-screen', () => {
      const fullscreen = this.fullscreens.get(owner);
      if (fullscreen) this.leaveFullscreen(fullscreen.entry);
    });
    state.window.once('closed', () => this.closeOwner(owner));
  }
  private exitHtmlFullscreen(entry: Entry) {
    if (!entry.contents.isDestroyed()) void entry.contents.executeJavaScriptInIsolatedWorld(991, [{
      code: 'if (document.fullscreenElement) document.exitFullscreen().catch(() => {});',
    }]).catch(() => {});
  }
  private enterFullscreen(entry: Entry) {
    const window = this.options.stateFor(entry.owner)?.window;
    if (!window || !this.live(entry) || !entry.view.getVisible()) { this.exitHtmlFullscreen(entry); return; }
    const previous = this.fullscreens.get(entry.owner);
    if (previous?.entry === entry) return;
    if (previous) this.leaveFullscreen(previous.entry);
    // HTML fullscreen belongs to this window, not to a split group's bounds.
    // Own the OS transition too, so exiting video preserves pre-existing F11.
    this.fullscreens.set(entry.owner, { entry, restoreWindow: !window.isFullScreen() });
    this.options.fullscreenChanged?.(entry.owner, true);
    this.applyLayout(entry.owner);
    window.setFullScreen(true);
    entry.contents.focus();
  }
  private leaveFullscreen(entry: Entry, exitDocument = true) {
    const fullscreen = this.fullscreens.get(entry.owner);
    if (fullscreen?.entry !== entry) return;
    this.fullscreens.delete(entry.owner);
    if (exitDocument) this.exitHtmlFullscreen(entry);
    const window = this.options.stateFor(entry.owner)?.window;
    if (window && !window.isDestroyed() && fullscreen.restoreWindow) window.setFullScreen(false);
    this.options.fullscreenChanged?.(entry.owner, false);
    this.applyLayout(entry.owner);
  }
  private closeOwner(owner: number) {
    this.fullscreens.delete(owner); this.layouts.delete(owner); this.covered.delete(owner); this.dialogKeyboards.delete(owner);
    this.options.fullscreenChanged?.(owner, false);
    const entries = [...this.views.values()].filter(entry => entry.owner === owner);
    // Retire every page before closing any native contents. Closing can emit
    // synchronous loading/audio events, after the View's getter is cleared.
    for (const entry of entries) this.views.delete(entry.page.id);
    for (const entry of entries) {
      this.clearPdf(entry);
      this.permissions.clear(owner, entry.page.id);
      this.auth.clear(entry.page.id);
      this.dialogs.clear(entry.page.id, true);
      this.endFallback(entry); this.settleUnresponsive(entry);
      this.passwords.clear(entry.page.id);
      const resolve = entry.closing; entry.closing = undefined; resolve?.(true);
      if (!entry.contents.isDestroyed()) entry.contents.close();
    }
    for (const [id, tabOwner] of this.dormant) if (tabOwner === owner) { this.dormant.delete(id); this.sleeping.delete(id); this.saved.delete(id); }
    this.owners.delete(owner);
    this.closedTabs.delete(owner);
    if (!this.owners.size) this.places.dispose();
  }
  private openEntry(owner: number, id: string, url: string, existing?: WebContents): Entry {
    const state = this.options.stateFor(owner);
    if (!state || state.window.isDestroyed()) throw Error('The window no longer exists.');
    this.trackOwner(owner);
    const view = new WebContentsView({ webPreferences: { session: this.session,
      sandbox: true, contextIsolation: true,
      nodeIntegration: false, nodeIntegrationInSubFrames: true, safeDialogs: true, backgroundThrottling: true,
      disableHtmlFullscreenWindowResize: true,
      autoplayPolicy: 'document-user-activation-required' },
      ...(existing ? { webContents: existing } : {}) });
    view.setVisible(false);
    // Hidden initial navigation stays detached, preserving document IME focus.
    const wc = view.webContents;
    const entry: Entry = { lastUsed: Date.now(), popup: !!existing, owner, view, contents: wc, page: blankPage(id, url), navigation: 0, document: 0, menuGeneration: 0, popups: [], externalRequests: [],
      historyUrls: [], historyIndex: -1, faviconLookup: 0, credentials: new Map() };
    this.views.set(id, entry);
    this.options.zoom.track(wc, () => this.publish(entry), () => this.pageZoom(entry));
    wc.on('ipc-message', (event, channel, steps) => {
      if (channel === 'browser:memory-edited') entry.edited = true;
      if (channel === 'browser:wheel-zoom') this.zoomPage(entry, steps);
      const frame = event.senderFrame;
      // The frame itself, not its message, says which site a login belongs to.
      if (frame && this.live(entry) && (channel === 'browser:password-form' || channel === 'browser:password-submit')) {
        const page = { owner: entry.owner, id };
        void (channel === 'browser:password-form' ? this.passwords.form(page, frame) : this.passwords.submitted(page, frame, steps)).catch(console.error);
      }
      if (channel === 'browser:escape' && frame && frame === wc.focusedFrame && view.getVisible() && !this.fullscreens.has(entry.owner)) {
        if (wc.isLoading()) wc.stop();
        else if (isWebURL(wc.getURL())) {
          this.options.stateFor(entry.owner)?.window.webContents.focus();
          this.send(entry.owner, { type: 'reader', id });
        }
      }
      if (channel === 'browser:frame-ready' && frame && !frame.isDestroyed()) {
        frame.send('browser:frame-policy');
        this.webThemes.apply(entry, frame);
      }
      if (channel === 'browser:credential' && frame && !frame.isDestroyed() && this.live(entry)) this.credential(entry, frame, steps === true);
      // Print and View Source, which the page did not take for itself.
      if (channel === 'browser:page-key' && frame && this.live(entry) && view.getVisible()) {
        if (steps === 'p') this.print(entry); else if (steps === 'u') this.viewSource(entry);
      }
    });
    // Electron answers a page's alert() and confirm() with a message box that names no site, and refuses
    // prompt(). Its own listener on this internal event is replaced: the question is asked in the tab
    // (BrowserPageDialog.svelte). Should a later Electron no longer emit the event, its behaviour remains.
    const internal = wc as unknown as NodeJS.EventEmitter;
    if (internal.listenerCount('-run-dialog')) {
      internal.removeAllListeners('-run-dialog'); internal.removeAllListeners('-cancel-dialogs');
      internal.on('-run-dialog', (info: { frame?: Electron.WebFrameMain | null; dialogType?: unknown; messageText?: unknown; defaultPromptText?: unknown },
        callback: (success: boolean, input: string) => void) => {
        let settled = false;
        this.pageDialog(entry, info?.frame, info?.dialogType, info?.messageText, info?.defaultPromptText ?? '', result => {
          if (settled) return;
          settled = true;
          try { callback(result !== false && (info.dialogType !== 'prompt' || typeof result === 'string'), typeof result === 'string' ? result : ''); }
          catch { /* Chromium has closed the dialog itself. */ }
        });
      });
      // Chromium closes the page's dialogs, for instance when the page is replaced.
      internal.on('-cancel-dialogs', () => this.dialogs.clear(id));
    }
    // The page's script waits for these answers (page-world.ts).
    wc.on('ipc-message-sync', (event, channel, ...args) => {
      if (channel === 'browser:page-prompt') {
        this.pageDialog(entry, event.senderFrame, 'prompt', args[0], args[1],
          result => { try { event.returnValue = typeof result === 'string' ? result : null; } catch { /* The page is gone. */ } });
      } else if (channel === 'browser:permission-undecided') {
        const frame = event.senderFrame;
        let undecided = false;
        try { undecided = !!frame && !frame.isDestroyed() && this.live(entry) && this.permissions.undecided(wc, frame.origin, frame === wc.mainFrame, args[0]); }
        catch { /* The frame is going away. */ }
        event.returnValue = undecided;
      }
    });
    wc.on('did-frame-finish-load', (_event, _main, processId, routingId) => {
      const frame = webFrameMain.fromId(processId, routingId);
      if (!frame || frame.isDestroyed()) return;
      frame.send('browser:frame-policy', true);
      this.webThemes.apply(entry, frame);
      // Frame-local insertion is also available from a live ancestor in the
      // same renderer process, independent of the child's provisional Window.
      let policyParent: Electron.WebFrameMain | null = null;
      for (let parent = frame.parent; parent; parent = parent.parent) {
        if (!parent.isDestroyed() && parent.processId === frame.processId) {
          policyParent = parent;
        }
      }
      policyParent?.send('browser:child-frame-policy', frame.frameToken);
    });
    wc.on('zoom-changed', (_event, direction) => this.zoomPage(entry, direction === 'in' ? 1 : -1));
    wc.on('did-start-navigation', (_event, _url, inPlace, main, processId, routingId) => {
      if (!inPlace) this.webThemes.invalidateFrame(webFrameMain.fromId(processId, routingId));
      entry.menuGeneration++;
      if (!main && !inPlace && entry.credentials.size) this.publishCredentials(entry);
      if (!main || inPlace) return;
      entry.certificate = undefined;
      this.dialogs.clear(id);
      this.settleUnresponsive(entry);
      entry.credentials.clear(); delete entry.page.securityKey;
      this.leaveFullscreen(entry, false);
      this.webThemes.cancel(entry);
      this.clearPdf(entry);
      entry.document++; entry.reader = undefined; entry.find = undefined; entry.page.error = null; entry.page.failure = undefined;
      this.send(entry.owner, { type: 'document', id });
      this.auth.clear(id);
      this.permissions.clear(entry.owner, id);
      this.passwords.navigated(id);
      this.send(entry.owner, { type: 'find', id, query: '', active: 0, matches: 0 });
    });
    wc.on('enter-html-full-screen', () => this.enterFullscreen(entry));
    wc.on('leave-html-full-screen', () => this.leaveFullscreen(entry, false));
    wc.on('login', (event, details, authInfo, callback) => {
      if (this.extensions?.network?.auth.request(event, wc, details, authInfo, callback)) return;
      event.preventDefault(); this.auth.request(entry.owner, id, details.url, authInfo, callback);
    });
    const register = () => this.extensions?.host?.addTab(wc, this.options.stateFor(entry.owner)!.window);
    void this.ensureReady().then(() => { if (this.live(entry)) { register(); entry.page.protection = 'ready'; this.publish(entry); } })
      .catch(error => { if (this.live(entry)) { entry.page.protection = 'error'; this.error(entry, error); } });
    const navigation = (_event: Electron.Event, next: string) => {
      if (!this.live(entry)) return;
      const history = wc.navigationHistory, index = history.getActiveIndex();
      if (index > entry.historyIndex && entry.historyUrls[index] !== next) this.send(entry.owner, { type: 'navigation', id });
      entry.historyIndex = index;
      entry.historyUrls = Array.from({ length: history.length() }, (_, i) => history.getEntryAtIndex(i).url);
      this.endFallback(entry);
      // A page's source keeps its `view-source:` address, and a page file its `view-page:` address.
      next = viewSourceTarget(wc.getURL()) ? wc.getURL() : this.localPages.display(next);
      entry.page.url = next; entry.page.error = null;
      // The user chose to continue although this site's certificate could not be verified.
      if (/^https:/i.test(next) && this.certificates.has(new URL(next).host)) entry.page.unverified = true; else delete entry.page.unverified;
      // Another site's icon never labels this page; the same site's stays until the page declares its own.
      const origin = isWebURL(next) ? new URL(next).origin : undefined;
      if (entry.faviconOrigin !== origin) { entry.faviconOrigin = origin; delete entry.page.favicon; }
      if (next !== 'about:blank') entry.page.startPage = false;
      this.saved.set(id, entry.page); this.persist(); this.publish(entry);
    };
    wc.on('did-navigate', navigation);
    wc.on('did-navigate-in-page', (event, url, main, processId, routingId) => {
      if (main) navigation(event, url);
      const frame = webFrameMain.fromId(processId, routingId);
      if (frame && !frame.isDestroyed()) this.webThemes.apply(entry, frame);
    });
    wc.on('page-favicon-updated', (_event, urls) => this.labelTab(entry, urls));
    wc.on('page-title-updated', (_event, title) => { if (!this.live(entry)) return; entry.page.title = title; this.publish(entry); this.saved.set(id, entry.page); this.persist(); });
    // A session webRequest listener disables Chromium extension request rules.
    // Read the committed document's MIME type in an isolated world instead;
    // attachments never commit a document, and subframe PDFs stay embedded.
    wc.on('dom-ready', () => {
      const document = entry.document, url = wc.getURL();
      if (!this.live(entry) || !isWebURL(url)) return;
      this.askIcons(entry);
      // A conversation page is made ready for Reader before its key is pressed (browser-reader.ts).
      void prepareConversation(wc).catch(() => {});
      void wc.executeJavaScriptInIsolatedWorld(991, [{ code: 'document.contentType' }]).then(type => {
        if (type === 'application/pdf' && this.live(entry) && entry.document === document && entry.page.url === url && !entry.pdf) this.openPdf(entry);
      }).catch(() => {});
    });
    wc.on('did-start-loading', () => this.publish(entry));
    wc.on('did-stop-loading', () => {
      this.publish(entry);
      // Once more when the page is complete: a script may have declared the icon after the document was read.
      if (this.live(entry) && entry.faviconAsked !== entry.document) { entry.faviconAsked = entry.document; this.askIcons(entry); }
    });
    wc.on('did-finish-load', () => {
      if (!this.live(entry)) return;
      if (isWebURL(wc.getURL())) void this.places.update(wc.getURL(), wc.getTitle(), { visit: true })
        .then(() => this.broadcast({ type: 'places' })).catch(console.error);
    });
    wc.on('did-fail-load', (_event, code, _description, url, main) => {
      if (!main || code === -3) return;
      const failure = browserFailure(url, code), fallback = entry.fallback;
      this.endFallback(entry);
      // The address was typed without a scheme and HTTPS brought no page: the site may answer over HTTP only.
      // A name that does not resolve, or no network at all, fails the same way over HTTP.
      if (fallback && fallback.navigation === entry.navigation && failure.kind !== 'dns' && failure.kind !== 'offline') { void this.load(entry, fallback.url); return; }
      entry.page.failure = failure;
      // What is shown now is the failure, not a page reached through an accepted certificate.
      delete entry.page.unverified;
      if (isWebURL(url)) entry.page.url = url;
      this.error(entry, browserFailureMessage(failure));
      const certificate = entry.certificate;
      let host = ''; try { host = new URL(url).host; } catch { /* No offer. */ }
      if (failure.kind !== 'certificate' || !certificate || certificate.host !== host || FATAL_CERTIFICATE_ERRORS.has(certificate.error)) return;
      // As in Chrome, a site that demands verified connections (HSTS) offers no way past the error.
      void this.strictTransport(host).then(strict => {
        if (strict || !this.live(entry) || entry.page.failure !== failure || entry.certificate !== certificate) return;
        entry.page.failure = { ...failure, certificate: certificate.error }; this.publish(entry);
      });
    });
    wc.on('certificate-error', (event, url, error, certificate, callback, mainFrame) => {
      let host = ''; try { host = new URL(url).host; } catch { /* Refused. */ }
      if (host && this.certificates.get(host) === certificate.fingerprint) { event.preventDefault(); callback(true); return; }
      // Only the page's own address is offered to the user; a resource of another site stays refused, as in Chrome.
      if (mainFrame && host) entry.certificate = { host, fingerprint: certificate.fingerprint, error };
    });
    wc.on('select-client-certificate', (event, url, list, callback) => {
      event.preventDefault(); void this.chooseClientCertificate(entry, url, list, callback);
    });
    wc.on('unresponsive', () => { entry.unresponsive = true; void this.askUnresponsive(entry); });
    wc.on('responsive', () => this.settleUnresponsive(entry));
    wc.on('render-process-gone', () => {
      this.leaveFullscreen(entry, false);
      this.dialogs.clear(id); this.settleUnresponsive(entry); this.endFallback(entry);
      entry.credentials.clear(); delete entry.page.securityKey;
      this.permissions.clear(entry.owner, id); this.auth.clear(id); entry.find = undefined; entry.document++; this.clearPdf(entry);
      entry.page.failure = { kind: 'crash', url: entry.page.url, code: 0 };
      this.error(entry, browserFailureMessage(entry.page.failure));
    });
    wc.on('audio-state-changed', () => this.publish(entry));
    wc.on('focus', () => this.keyboardIn(entry));
    wc.on('found-in-page', (_event, result) => {
      if (entry.find?.request === result.requestId) this.send(entry.owner, { type: 'find', id, query: entry.find.query,
        active: result.activeMatchOrdinal, matches: result.matches });
    });
    wc.on('will-prevent-unload', event => {
      if (entry.sleeping) {
        entry.sleeping = undefined; entry.page.keepAwake = true;
        entry.closing?.(false); entry.closing = undefined;
        this.publish(entry); return;
      }
      const owner = this.options.stateFor(entry.owner);
      const choice = owner && dialog.showMessageBoxSync(owner.window, { type: 'question', message: 'Leave this page?',
        detail: 'The page may have unsaved changes.', buttons: ['Stay', 'Leave'], defaultId: 0, cancelId: 0 });
      if (choice === 1) event.preventDefault(); else { entry.closing?.(false); entry.closing = undefined; }
    });
    wc.on('destroyed', () => {
      this.leaveFullscreen(entry, false);
      this.clearPdf(entry);
      this.webThemes.cancel(entry);
      const resolve = entry.closing; entry.closing = undefined; resolve?.(true);
      this.endFallback(entry); this.settleUnresponsive(entry);
      if (this.views.get(id) !== entry) return;
      this.permissions.clear(entry.owner, id);
      this.auth.clear(id);
      this.dialogs.clear(id, true);
      this.passwords.clear(id);
      this.views.delete(id);
      if (entry.sleeping && this.options.stateFor(entry.owner)) {
        this.sleeping.set(id, entry.sleeping); this.dormant.set(id, entry.owner);
        this.saved.set(id, entry.sleeping.page);
        this.send(entry.owner, { type: 'page', page: entry.sleeping.page });
        entry.sleeping = undefined; this.persist(); return;
      }
      if (this.options.stateFor(entry.owner)) { this.saved.delete(id); this.persist(); }
      this.send(entry.owner, { type: 'close', id });
    });
    // A page file may lead to the files beside it. A website may not open a file at all.
    const fromPageFile = () => this.localPages.owns(wc.getURL());
    // Where a page file leads: a neighbouring file at its own address, or a link written as `file:`.
    const pageFileTarget = (url: string): string | null => {
      if (!fromPageFile()) return null;
      const page = this.localPages.owns(url) ? this.localPages.display(url) : /^file:/i.test(url) ? `${LOCAL_PAGE_PREFIX}${url}` : '';
      return isLocalPageURL(page) ? page : null;
    };
    wc.on('will-navigate', (event, next) => {
      if (isWebURL(next) || next === 'about:blank' || this.isExtensionURL(next) || (fromPageFile() && this.localPages.owns(next))) return;
      event.preventDefault();
      const page = pageFileTarget(next);
      if (page) void this.load(entry, page); else void this.external(entry, next);
    });
    // A website may not put a page file into one of its frames, as it may not show a `file:` address.
    wc.on('will-frame-navigate', details => {
      if (!details.isMainFrame && this.localPages.loads(details.url) && !fromPageFile()) details.preventDefault();
    });
    wc.on('will-redirect', (event, next, _inPlace, main) => {
      // The page-file scheme answers a request for a neighbouring file by redirecting to that file's own address.
      if (isWebURL(next) || (fromPageFile() && this.localPages.owns(next))) return;
      event.preventDefault();
      // A site that answers with an application's address (a meeting link, a store link) hands the user over to it.
      if (main) void this.external(entry, next);
    });
    wc.setWindowOpenHandler(details => {
      const local = pageFileTarget(details.url);
      if (!isWebURL(details.url) && details.url !== 'about:blank' && !this.isExtensionURL(details.url) && !local) {
        void this.external(entry, details.url); return { action: 'deny' };
      }
      // Keep genuine popup contents/opener/POST bodies. Bound unsolicited bursts
      // without treating Electron's disposition as a user-activation signal.
      const now = Date.now(); entry.popups = entry.popups.filter(time => now - time < 10_000);
      if (entry.popups.length >= 5) return { action: 'deny' };
      entry.popups.push(now);
      // Another page file opens as a tab of its own: it loads from its own address, and no page keeps a handle on it.
      if (local) {
        void this.openLink(entry.owner, local, !entry.view.getVisible() || details.disposition === 'background-tab').catch(error => this.error(entry, error));
        return { action: 'deny' };
      }
      // Min's createWindow adoption preserves opener relationships, POST bodies,
      // and about:blank scripts instead of recreating a popup from its URL.
      // Adopted pages are independent tabs. Electron otherwise destroys them
      // with their opener, even after moving them into another workspace window.
      return { action: 'allow', outlivesOpener: true, createWindow: options => {
        const popup = this.openEntry(entry.owner, randomUUID(), details.url, (options as Electron.BrowserWindowConstructorOptions & { webContents?: WebContents }).webContents);
        popup.page.startPage = false;
        this.send(entry.owner, { type: 'open', page: popup.page, background: !entry.view.getVisible() || details.disposition === 'background-tab' });
        return popup.contents;
      } };
    });
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || input.isComposing) return;
      const owner = this.options.stateFor(entry.owner);
      if (!owner) return;
      if (input.key === 'Escape' && this.fullscreens.get(entry.owner)?.entry === entry) {
        // Consume this key before the page preload can turn the same Escape
        // into Reader mode after Chromium has left HTML fullscreen.
        event.preventDefault(); this.leaveFullscreen(entry); return;
      }
      const step = appZoomStep(input);
      if (step !== undefined) { event.preventDefault(); this.options.zoom.change(step); return; }
      const key = input.key.toLowerCase(), modifier = input.control || input.meta;
      const command = modifier && key === 't' ? input.shift ? 'reopen-web-tab' : 'new-web-tab'
        : modifier && key === 'w' ? 'close-tab' : modifier && key === 'f' ? 'open-find'
        : modifier && input.shift && key === 'delete' ? 'clear-browsing-data'
        : input.control && key === 'tab' ? input.shift ? 'previous-tab' : 'next-tab' : null;
      if (command) {
        // The key was pressed in this page, so the shell must apply it to this page's tab (see announceKeyboard).
        event.preventDefault(); this.leaveFullscreen(entry); this.keyboardIn(entry);
        owner.window.webContents.focus(); owner.window.webContents.send('app:command', command);
      }
      else if (key === 'f12' || (modifier && input.shift && !input.alt && key === 'i')) { event.preventDefault(); this.toggleInspector(entry); }
      else if (modifier && !input.shift && !input.alt && key === '\\') { event.preventDefault(); this.fillPassword(entry); }
      else if ((modifier && key === 'r') || key === 'f5') { event.preventDefault(); void this.reloadPage(entry, input.shift || (key === 'f5' && modifier)); }
      else if (input.alt && (key === 'arrowleft' || key === 'arrowright')) {
        event.preventDefault(); this.send(entry.owner, { type: 'history', id, direction: key === 'arrowleft' ? -1 : 1 });
      }
    });
    wc.on('context-menu', (_event, params) => {
      const owner = this.options.stateFor(entry.owner);
      if (!owner) return;
      const generation = entry.menuGeneration, sourceOwner = entry.owner;
      const valid = () => !wc.isDestroyed() && entry.menuGeneration === generation && entry.owner === sourceOwner;
      // Plain copies: the event's native storage is gone once this handler returns.
      const point = { x: params.x, y: params.y }, field = params.isEditable ? params.frame : null;
      // Finish the native menu dispatch before constructing another native view or a dialog.
      // Recheck ownership/document after leaving the menu's event loop.
      const later = (run: () => unknown) => setImmediate(() => { if (valid()) void Promise.resolve().then(run).catch(error => this.error(entry, error)); });
      const items: Array<Electron.MenuItem | Electron.MenuItemConstructorOptions> = browserContextMenu(wc, params, valid, {
        open: (url, background) => later(() => this.openLink(sourceOwner, url, background)),
        navigation: direction => this.send(entry.owner, { type: 'history', id, direction }),
        reload: ignoreCache => later(() => this.reloadPage(entry, ignoreCache)),
        save: (url, name) => later(() => this.saveAs(entry, url, name)),
        page: command => later(() => command === 'print' ? this.print(entry) : command === 'view-source' ? this.viewSource(entry)
          : command === 'save-pdf' ? this.savePdf(entry, owner) : this.savePage(entry, owner)),
        address: url => this.localPages.display(url),
      }, !!entry.canGoBack || wc.navigationHistory.canGoBack(), !!entry.canGoForward || wc.navigationHistory.canGoForward());
      const extensionItems = this.extensions?.host?.getContextMenuItems(wc, params) ?? [];
      if (extensionItems.length) items.push({ type: 'separator' }, ...extensionItems, { type: 'separator' });
      items.push({ label: 'Open in Default Browser', enabled: isWebURL(wc.getURL()), click: () => { if (valid()) void this.external(entry, wc.getURL(), true); } },
        { label: 'Site Controls…', enabled: isWebURL(wc.getURL()), click: () => { setImmediate(() => { if (valid()) this.siteMenu(entry); }); } },
        { type: 'separator' },
        { label: 'Inspect', click: () => { if (valid()) this.toggleInspector(entry, point); } });
      const bounds = entry.view.getBounds();
      const show = () => { if (valid()) void showContextMenu(owner, items, { source: wc, point: { x: bounds.x + point.x, y: bounds.y + point.y } }); };
      if (!field) { show(); return; }
      // Saved logins for the clicked field's own frame lead the menu of an input.
      void this.passwords.contextItems({ owner: sourceOwner, id }, field).catch(() => []).then(fill => {
        if (fill.length) items.unshift(...fill, { type: 'separator' });
        show();
      });
    });
    return entry;
  }
  async create(owner: number, id: string, input: string, history?: WebHistory): Promise<BrowserPage> {
    if (typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id)) throw Error('Invalid web tab ID.');
    const live = this.views.get(id);
    if (live) {
      this.owned(owner, id);
      if (live.sleepTask) { await live.sleepTask; return this.create(owner, id, input, history); }
      live.lastUsed = Date.now(); return live.page;
    }
    if (this.dormant.has(id) && this.dormant.get(id) !== owner) throw Error('This web tab does not belong to this window.');
    const sleeping = this.sleeping.get(id);
    if (sleeping) { input = sleeping.page.url; history = sleeping.history; }
    const target = browserNavigation(input, this.addressOptions()), url = target.url;
    // A history may hold web pages and page files at the addresses they load from; never a `file:` address a page could reach.
    const restorable = (address: unknown) => isWebURL(address) || address === 'about:blank'
      || (typeof address === 'string' && this.localPages.loads(address));
    if (history && (!Array.isArray(history.entries) || !history.entries.length || history.entries.length > 1000
      || !Number.isInteger(history.index) || history.index < 0 || history.index >= history.entries.length
      || history.entries.some(e => !e || !restorable(e.url) || typeof e.title !== 'string'
        || (e.pageState !== undefined && typeof e.pageState !== 'string')))) throw Error('Invalid web history.');
    // Install session frame preloads before creating the RenderFrameHost.
    // Creating about:blank first can capture an incomplete preload registry;
    // its descendants then miss page policy and wheel handlers altogether.
    // Only the synchronous registration must precede the view: the tab can
    // appear immediately while load() still waits for uBlock to be ready
    // before any remote navigation.
    this.ensureExtensions();
    this.dormant.delete(id);
    const entry = this.openEntry(owner, id, url);
    if (sleeping) {
      this.sleeping.delete(id);
      entry.page = { ...sleeping.page, sleeping: false, loading: true };
      if (entry.page.favicon && isWebURL(entry.page.url)) entry.faviconOrigin = new URL(entry.page.url).origin;
      entry.contents.setAudioMuted(sleeping.page.muted);
    }
    if (history) { entry.historyUrls = history.entries.map(e => e.url); entry.historyIndex = history.index; }
    this.saved.set(id, entry.page); this.persist();
    void this.load(entry, entry.page.url, history, history ? undefined : target.fallback).then(() => {
      if (!sleeping || !this.live(entry) || entry.navigation !== 1) return;
      void entry.contents.executeJavaScriptInIsolatedWorld(991, [{ code: `scrollTo(${sleeping.scroll.x}, ${sleeping.scroll.y})` }]).catch(() => {});
    });
    return entry.page;
  }
  /** `fallback`: the same address over HTTP, for an address that was typed without a scheme. */
  private async load(entry: Entry, url: string, history?: WebHistory, fallback?: string) {
    const navigation = ++entry.navigation;
    this.endFallback(entry);
    this.dialogs.clear(entry.page.id);
    this.clearPdf(entry);
    entry.page.url = url; entry.page.error = null; entry.page.startPage = url === 'about:blank';
    this.publish(entry);
    try {
      await this.ensureReady();
      if (navigation !== entry.navigation || !this.live(entry)) return;
      if (isWebURL(url) || viewSourceTarget(url)) this.extensions?.network?.assertReady();
      entry.page.error = null;
      entry.page.protection = 'ready';
      this.extensions?.host?.addTab(entry.contents, this.options.stateFor(entry.owner)!.window);
      if (history) { await entry.contents.navigationHistory.restore(history); return; }
      // A page file loads from its own site (local-pages.ts), never from `file:` itself.
      const local = isLocalPageURL(url);
      if (local && !await fs.stat(localPagePath(url)!).then(stat => stat.isFile(), () => false)) throw Error('This file could not be found.');
      if (navigation !== entry.navigation || !this.live(entry)) return;
      if (fallback) this.armFallback(entry, navigation, fallback);
      await entry.contents.loadURL(local ? this.localPages.internal(url) : url);
    } catch (error) {
      if (navigation === entry.navigation && !entry.contents.isDestroyed()
        && (error as { code?: string }).code !== 'ERR_ABORTED' && !entry.page.failure) this.error(entry, error);
    }
  }
  /** Chrome gives the HTTPS attempt of a typed address three seconds to answer before it tries HTTP. */
  private armFallback(entry: Entry, navigation: number, url: string) {
    const timer: ReturnType<typeof setTimeout> = setTimeout(() => {
      const fallback = entry.fallback;
      if (fallback?.timer !== timer || fallback.navigation !== entry.navigation || !this.live(entry)) return;
      entry.fallback = undefined; void this.load(entry, fallback.url);
    }, 3000);
    entry.fallback = { url, navigation, timer };
  }
  private endFallback(entry: Entry) { clearTimeout(entry.fallback?.timer); entry.fallback = undefined; }
  /**
   * Addresses handed over from outside: `setdown <url>`, or any application's
   * link once Setdown is the default browser. A starting window opens them
   * after its shell has restored its own tabs.
   */
  openRequested(state: WindowState, urls: string[]): void {
    const owner = state.webContentsId;
    if (!urls.length || state.window.isDestroyed()) return;
    if (!this.readyShells.has(owner)) {
      this.warmup();
      const waiting = this.requested.get(owner);
      if (waiting) { waiting.push(...urls); return; }
      this.requested.set(owner, [...urls]);
      state.window.once('closed', () => this.requested.delete(owner));
      return;
    }
    // The last address is shown; earlier ones of the same request wait behind it.
    for (const [index, url] of urls.entries()) {
      void this.openLink(owner, url, index < urls.length - 1).catch(error => console.error('Could not open the requested address:', error));
    }
    if (state.window.isMinimized()) state.window.restore();
    state.window.show(); state.window.focus();
  }
  async openLink(owner: number, url: string, background = false) {
    const page = await this.create(owner, randomUUID(), url);
    this.send(owner, { type: 'open', page, background });
  }
  async close(owner: number, id: string, remember = false): Promise<boolean> {
    const page = this.saved.get(id) ?? this.views.get(id)?.page;
    const metadata = page && { url: page.url, title: page.title };
    const rememberClosed = () => {
      if (!remember || !metadata || !(isWebURL(metadata.url) || isLocalPageURL(metadata.url))) return;
      const stack = this.closedTabs.get(owner) ?? [];
      stack.push(metadata); if (stack.length > 10) stack.shift(); this.closedTabs.set(owner, stack);
    };
    if (this.dormant.get(id) === owner) {
      this.dormant.delete(id); this.sleeping.delete(id); this.saved.delete(id); this.persist(); rememberClosed(); return true;
    }
    const entry = this.owned(owner, id);
    if (entry.closing) return false;
    this.leaveFullscreen(entry);
    // A script that waits for the user's answer continues, so that the page can be asked whether it may close.
    this.dialogs.clear(id);
    const closed = await new Promise<boolean>(resolve => {
      entry.closing = resolve;
      // A page whose script does not answer cannot be asked.
      entry.contents.close({ waitForBeforeUnload: !entry.unresponsive });
    });
    if (closed) { this.saved.delete(id); this.persist(); rememberClosed(); }
    return closed;
  }
  adopt(source: number, destination: number, id: string): boolean {
    if (this.dormant.get(id) === source && this.options.stateFor(destination)) {
      this.dormant.set(id, destination); this.trackOwner(destination); return true;
    }
    const entry = this.owned(source, id), target = this.options.stateFor(destination);
    if (!target) return false;
    this.leaveFullscreen(entry);
    this.permissions.clear(source, id);
    this.auth.clear(id);
    entry.hung?.abort(); entry.hung = undefined;
    this.webThemes.cancel(entry);
    entry.find = undefined; entry.document++;
    entry.view.setVisible(false);
    this.options.stateFor(source)?.window.contentView.removeChildView(entry.view);
    entry.owner = destination; entry.bounds = undefined; this.trackOwner(destination);
    this.dialogs.moved(id, destination);
    // The host's removeTab hook normally closes the real page. Reparenting only
    // updates extension ownership; the live page and its opener must survive.
    this.transferring.add(entry.contents.id);
    try {
      this.extensions?.host?.removeTab(entry.contents);
      this.extensions?.host?.addTab(entry.contents, target.window);
    } finally { this.transferring.delete(entry.contents.id); }
    // Ownership changes invalidate outstanding resource requests, but the live
    // document still needs a current policy for styles loaded after the move.
    for (const frame of entry.contents.mainFrame.framesInSubtree) this.webThemes.apply(entry, frame);
    return true;
  }
  layout(owner: number, entries: BrowserLayout, covered = false) {
    if (!this.options.stateFor(owner) || !Array.isArray(entries)) return;
    this.layouts.set(owner, entries.slice(0, 32));
    if (covered) this.covered.add(owner); else this.covered.delete(owner);
    const fullscreen = this.fullscreens.get(owner);
    if (fullscreen && !entries.some(item => item.id === fullscreen.entry.page.id)) {
      this.leaveFullscreen(fullscreen.entry); return;
    }
    this.applyLayout(owner);
  }
  private applyLayout(owner: number) {
    const state = this.options.stateFor(owner);
    if (!state || state.window.isDestroyed()) return;
    const entries = this.layouts.get(owner) ?? [];
    const fullscreen = this.fullscreens.get(owner);
    const visible = new Set<string>();
    for (const item of entries) {
      const entry = this.views.get(item.id), css = readPreviewBounds(item.bounds);
      if (!entry || entry.owner !== owner || !css || entry.page.pdf || entry.contents.isDestroyed()) continue;
      if (fullscreen && entry !== fullscreen.entry) continue;
      entry.canGoBack = item.canGoBack === true; entry.canGoForward = item.canGoForward === true;
      const [width, height] = state.window.getContentSize();
      const bounds = fullscreen ? { x: 0, y: 0, width, height }
        : nativeZoomBounds(css, state.window.webContents.getZoomFactor());
      bounds.width = Math.max(1, Math.min(bounds.width, width - bounds.x));
      bounds.height = Math.max(1, Math.min(bounds.height, height - bounds.y));
      if (!entry.bounds || Object.keys(bounds).some(k => bounds[k as keyof Rectangle] !== entry.bounds![k as keyof Rectangle])) {
        entry.view.setBounds(bounds); entry.bounds = bounds;
      }
      if (!state.window.contentView.children.includes(entry.view)) state.window.contentView.addChildView(entry.view);
      entry.lastUsed = Date.now(); entry.view.setVisible(true); visible.add(item.id);
    }
    let hidFocused = false;
    for (const [id, entry] of this.views) if (entry.owner === owner && !visible.has(id)) {
      hidFocused ||= entry.view.getVisible() && entry.contents.isFocused();
      entry.view.setVisible(false);
      // Detach hidden pages like Min: remove unused native children while
      // retaining their WebContents/form/history and Chromium's throttling.
      if (state.window.contentView.children.includes(entry.view)) state.window.contentView.removeChildView(entry.view);
    }
    // Detaching the focused page leaves no view with the keyboard. After a tab switch the shell
    // shows in its place (a reader, editor or terminal) and takes over, as PreviewManager does for
    // Markdown. A page behind a shell overlay is left alone: it comes back.
    if (hidFocused && !this.covered.has(owner) && state.window.isFocused() && !state.window.webContents.isDestroyed()) state.window.webContents.focus();
    this.tabDrag.layout(owner, [...this.views.values()].filter(entry => entry.owner === owner && visible.has(entry.page.id) && entry.bounds)
      .map(entry => entry.bounds!));
  }
  private async external(entry: Entry, url: string, explicit = false) {
    const state = this.options.stateFor(entry.owner);
    const scheme = url.length <= 16384 ? /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1].toLowerCase() : undefined;
    if (!state || !scheme || INTERNAL_SCHEMES.has(scheme)) return;
    const owner = entry.owner, generation = entry.document;
    if (!explicit) {
      const now = Date.now(); entry.externalRequests = entry.externalRequests.filter(time => now - time < 20_000);
      if (entry.externalPending || entry.externalRequests.length >= 2 || !entry.view.getVisible()) return;
      // Any address an installed application has registered for (a meeting, a mail, a store, a torrent link):
      // the user is asked each time, and told which application opens it. Without one there is nothing to offer.
      const web = scheme === 'http' || scheme === 'https';
      let application = '';
      try { application = web ? '' : applicationLabel(app.getApplicationNameForProtocol(url)); } catch { /* Unknown. */ }
      if (!web && !application && scheme !== 'mailto' && scheme !== 'tel') return;
      entry.externalRequests.push(now); entry.externalPending = true;
      try {
      const choice = await dialog.showMessageBox(state.window, { message: application ? `Open ${application}?` : 'Open an external application?',
        detail: `${this.address(entry).slice(0, 200)} wants to open:\n${url.slice(0, 500)}`,
        buttons: ['Cancel', 'Open'], defaultId: 0, cancelId: 0 });
      if (choice.response !== 1) return;
      } finally { entry.externalPending = false; }
    }
    if (entry.contents.isDestroyed() || entry.document !== generation || entry.owner !== owner) return;
    await shell.openExternal(url);
  }
  private permissionMenu(entry: Entry) {
    const owner = entry.owner, generation = entry.document, state = this.options.stateFor(owner);
    if (!state) return;
    const allow = (token: string, remember: boolean) => () => {
      if (entry.owner === owner && entry.document === generation && !entry.contents.isDestroyed()) this.permissions.respond(owner, entry.page.id, token, true, remember);
    };
    // An embedded site is named with the page embedding it; its remembered answer holds only there.
    void showContextMenu(state, this.permissions.requests(entry.page.id).map(request => ({
      label: `${request.label} · ${request.origin}${request.embedder ? ` in ${request.embedder}` : ''}`, submenu: [
        // Screen sharing is allowed one request at a time; the list of screens and windows follows.
        ...(asksEachTime(request.permissions) ? [{ label: 'Allow Once', click: allow(request.token, false) }]
          // One chosen file or folder: the answer ends with the page, and there is nothing to keep for the site.
          : pageOnly(request.permissions) ? [{ label: 'Allow for This Page', click: allow(request.token, false) }] : [
          { label: 'Allow for This Page', click: allow(request.token, false) },
          { label: 'Always Allow on This Site', click: allow(request.token, true) }]),
        { type: 'separator' as const },
        { label: 'Deny', click: () => this.permissions.respond(owner, entry.page.id, request.token, false) },
        ...(pageOnly(request.permissions) ? [] : [{ label: 'Always Block on This Site', click: () => this.permissions.respond(owner, entry.page.id, request.token, false, true) }]),
      ] })), { source: entry.contents });
  }
  /**
   * getDisplayMedia: the user picks the one screen or window to share, and
   * closing the list shares nothing. System audio is never included.
   */
  private async shareScreen(request: Electron.DisplayMediaRequestHandlerHandlerRequest, respond: (streams: Electron.Streams | null) => void) {
    let settled = false;
    const finish = (source?: Electron.DesktopCapturerSource) => {
      if (settled) return;
      settled = true;
      try { respond(source ? { video: source } : null); } catch (error) { console.error('Could not answer the screen sharing request:', error); }
    };
    try {
      const entry = request.frame && !request.frame.isDestroyed() ? this.forContents(webContents.fromFrame(request.frame)) : undefined;
      const state = entry && this.options.stateFor(entry.owner);
      if (!entry || !state || !request.videoRequested || !this.live(entry) || !entry.view.getVisible()) { finish(); return; }
      const owner = entry.owner, generation = entry.document;
      const valid = () => this.live(entry) && entry.owner === owner && entry.document === generation && entry.view.getVisible();
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } });
      if (!sources.length || !valid()) { finish(); return; }
      // In a Wayland session WebRTC captures through the desktop portal, under XWayland too (it tests these two
      // variables). The portal shows its own picker inside getSources and returns the user's one choice.
      const portal = process.platform === 'linux' && !!process.env.XDG_SESSION_TYPE?.startsWith('wayland') && !!process.env.WAYLAND_DISPLAY;
      if (sources.length === 1 && portal) { finish(sources[0]); return; }
      let chosen: Electron.DesktopCapturerSource | undefined;
      const item = (source: Electron.DesktopCapturerSource) => ({
        label: source.name.replace(/\s+/g, ' ').trim().slice(0, 80) || 'Untitled window', click: () => { if (valid()) chosen = source; } });
      const screens = sources.filter(source => source.id.startsWith('screen:')).slice(0, 16);
      const windows = sources.filter(source => !source.id.startsWith('screen:')).slice(0, 40);
      const origin = isWebURL(request.frame!.url) ? new URL(request.frame!.url).origin : 'this page';
      await showContextMenu(state, [
        { label: `Share with ${origin}`, enabled: false },
        ...screens.map(item), ...(screens.length && windows.length ? [{ type: 'separator' as const }] : []), ...windows.map(item),
        { type: 'separator' }, { label: 'Don’t Share' },
      ], { source: entry.contents, closed: () => finish(chosen) });
    } catch (error) {
      console.error('Screen sharing is unavailable:', error); finish();
    }
  }
  private siteMenu(entry: Entry) {
    const wc = entry.contents, owner = entry.owner, generation = entry.document, state = this.options.stateFor(owner);
    if (!state || !isWebURL(wc.getURL())) return;
    const origin = new URL(wc.getURL()).origin, host = new URL(wc.getURL()).host;
    const valid = () => !wc.isDestroyed() && entry.owner === owner && entry.document === generation;
    void showContextMenu(state, [
      { label: origin, enabled: false },
      ...(entry.page.unverified ? [
        { label: 'Certificate Not Verified', enabled: false },
        { label: 'Stop Trusting This Site’s Certificate', click: () => { if (!valid()) return;
          this.certificates.delete(host);
          // The open connection was made with the accepted certificate.
          void wc.session.closeAllConnections().then(() => { if (valid()) void this.reloadPage(entry); }); } },
        { type: 'separator' as const }] : []),
      { label: 'Keep This Tab Awake', type: 'checkbox', checked: !!entry.page.keepAwake,
        click: item => { if (valid()) { entry.page.keepAwake = item.checked; this.publish(entry); } } },
      { label: 'Keep Original Colors for This Site', type: 'checkbox', checked: this.webThemes.snapshot().originalSites.includes(origin),
        click: item => { if (valid()) void this.webThemes.update({ site: { tabId: entry.page.id, original: item.checked } }, wc.getURL())
          .catch(error => this.error(entry, error)); } },
      { label: entry.page.muted ? 'Unmute Tab' : 'Mute Tab', click: () => { if (valid()) { wc.setAudioMuted(!wc.isAudioMuted()); this.publish(entry); } } },
      { label: 'Developer Tools', type: 'checkbox', checked: wc.isDevToolsOpened(), accelerator: 'F12', registerAccelerator: false,
        click: () => { if (valid()) this.toggleInspector(entry); } },
      // Forgets this document's answers and what was remembered for the site and the sites it embeds.
      { label: 'Reset Site Permissions', click: () => { if (valid()) { this.sitePermissions.clearSite(origin); this.permissions.clear(owner, entry.page.id); void this.reloadPage(entry); } } },
      { label: 'Clear This Site’s Data…', click: () => { void (async () => {
        if (!valid()) return;
        const choice = await dialog.showMessageBox(state.window, { message: 'Clear this site’s data?',
          detail: `${origin}\nThis signs you out. Cookies shared with related subdomains are also removed. Bookmarks and history are kept.`, buttons: ['Cancel', 'Clear'], defaultId: 0, cancelId: 0 });
        if (choice.response !== 1 || !valid()) return;
        await wc.session.clearData({ origins: [origin], originMatchingMode: 'origin-in-all-contexts',
          dataTypes: ['cookies', 'localStorage', 'indexedDB', 'serviceWorkers', 'fileSystems', 'cache'] });
        if (valid()) { this.permissions.clear(owner, entry.page.id); void this.reloadPage(entry); }
      })().catch(error => this.error(entry, error)); } },
    ], { source: wc });
  }
  private passwordMenu(entry: Entry) {
    const owner = entry.owner, state = this.options.stateFor(owner);
    if (!state) return;
    void this.passwords.menu({ owner, id: entry.page.id }).then(items => {
      if (this.live(entry) && entry.owner === owner) void showContextMenu(state, items, { source: entry.contents });
    }).catch(error => this.error(entry, error));
  }
  private fillPassword(entry: Entry) {
    void this.passwords.fillOnly({ owner: entry.owner, id: entry.page.id }).then(filled => { if (!filled && this.live(entry)) this.passwordMenu(entry); })
      .catch(error => this.error(entry, error));
  }
  /**
   * Clears the chosen kinds of data for every site and all time. Electron offers
   * no time range, and visits are stored without one. Bookmarks are never touched.
   */
  async clearBrowsingData(categories: unknown): Promise<BrowserDataClearResult> {
    if (!Array.isArray(categories) || !categories.length || categories.some(item => !BROWSER_DATA_CATEGORIES.includes(item)))
      throw Error('Choose what to clear.');
    const selected = BROWSER_DATA_CATEGORIES.filter(item => categories.includes(item)), profile = this.session;
    // session.clearData removes by web origin, so extensions keep their own
    // storage (uBlock's filters and settings). clearStorageData does not.
    const tasks: Record<BrowserDataCategory, () => Promise<unknown>> = {
      history: async () => { await this.places.deleteHistory(); this.closedTabs.clear(); this.previousTabs = []; this.broadcast({ type: 'places' }); },
      cookies: async () => {
        await profile.clearData({ dataTypes: ['cookies', 'localStorage', 'indexedDB', 'serviceWorkers', 'fileSystems', 'webSQL', 'backgroundFetch'] });
        await profile.clearAuthCache();
      },
      cache: async () => {
        await profile.clearData({ dataTypes: ['cache'] });
        await Promise.all([profile.clearCodeCaches({}), profile.clearHostResolverCache(), profile.clearSharedDictionaryCache()]);
      },
      downloads: () => this.downloads.clearFinished(),
      'site-settings': async () => {
        await this.webThemes.clearSites();
        this.sitePermissions.clear(); this.certificates.clear();
        for (const entry of this.views.values()) this.permissions.clear(entry.owner, entry.page.id);
      },
      passwords: async () => { await this.passwords.store.clear(); this.passwords.reset(); this.broadcast({ type: 'password-store' }); },
    };
    // One failing kind must not keep the others from being cleared.
    const results = await Promise.allSettled(selected.map(item => tasks[item]()));
    const failed = results.flatMap((result, index) => result.status === 'rejected'
      ? [{ category: selected[index], error: result.reason instanceof Error ? result.reason.message : String(result.reason) }] : []);
    // An open page would keep showing the session that no longer exists.
    if (selected.some(item => item === 'cookies' || item === 'site-settings')) {
      for (const entry of this.views.values()) if (this.live(entry) && isWebURL(entry.contents.getURL()) && !entry.contents.isCrashed()) entry.contents.reload();
    }
    return { cleared: selected.filter(item => !failed.some(failure => failure.category === item)), failed };
  }
  registerIpc(channels: WindowIpc) {
    ipcMain.handle('browser:theme-fetch', (event, request) => {
      const entry = this.forContents(event.sender), frame = event.senderFrame;
      if (!entry || !frame || frame.isDestroyed()) throw Error('Unknown web theme frame.');
      return this.webThemes.fetch(entry, frame, request);
    });
    channels.handle('browser:theme-settings', () => this.webThemes.snapshot());
    channels.handle('browser:theme-update', async (state, update: import('../../protocol/browser-theme').BrowserThemeUpdate) => {
      if (!update || typeof update !== 'object') throw Error('Invalid web theme setting.');
      const url = update.site ? this.owned(state.webContentsId, update.site.tabId).contents.getURL() : undefined;
      return this.webThemes.update(update, url);
    });
    channels.on('browser:tab-drag-state', (state, id: string | null) => this.tabDrag.state(state.webContentsId, id));
    channels.on('browser:tab-drag-guide', (state, guide: import('../../protocol/tab-drag').TabDragGuide) => this.tabDrag.guide(state.webContentsId, guide));

    channels.handle('browser:create', (state, id: string, url: string, history?: WebHistory) => this.create(state.webContentsId, id, url, history));
    channels.handle('browser:history', (state, id: string): WebHistory => {
      if (this.dormant.get(id) === state.webContentsId) return this.sleeping.get(id)!.history;
      const entry = this.owned(state.webContentsId, id), history = entry.contents.navigationHistory;
      const entries = history.getAllEntries();
      return entries.length ? { entries, index: history.getActiveIndex() }
        : { entries: [{ url: entry.page.url, title: entry.page.title }], index: 0 };
    });
    channels.handle('browser:navigate', async (state, id: string, input: string) => {
      if (this.dormant.get(id) === state.webContentsId) await this.create(state.webContentsId, id, this.saved.get(id)!.url);
      const entry = this.owned(state.webContentsId, id), target = browserNavigation(input, this.addressOptions());
      await this.load(entry, target.url, undefined, target.fallback);
    });
    channels.handle('browser:close', (state, id: string, remember?: boolean) => this.close(state.webContentsId, id, remember === true));
    channels.handle('browser:authenticate', (state, id: string, token: string, credentials: { username: string; password: string } | null) => {
      this.owned(state.webContentsId, id); this.auth.respond(state.webContentsId, id, token, credentials);
    });
    channels.handle('browser:dialog-answer', (state, id: string, token: string, answer: BrowserDialogAnswer) => {
      this.owned(state.webContentsId, id); this.dialogs.respond(state.webContentsId, id, String(token), answer);
    });
    channels.handle('browser:reopen', async state => {
      const stack = this.closedTabs.get(state.webContentsId), previous = stack?.pop();
      if (previous) {
        try { await this.openLink(state.webContentsId, previous.url); }
        catch (error) { stack!.push(previous); throw error; }
        return;
      }
      // Nothing was closed in this run: bring back the tabs the last run ended with, as Chrome does.
      // The last of them is shown; the others wait as sleeping tabs until they are selected.
      await this.previous;
      const tabs = this.previousTabs; this.previousTabs = [];
      if (!tabs.length) return;
      this.recover(state, tabs.slice(0, -1));
      await this.openLink(state.webContentsId, tabs[tabs.length - 1].url);
    });
    channels.on('browser:layout', (state, entries: Array<{ id: string; bounds: PreviewBounds }>, covered: unknown) => this.layout(state.webContentsId, entries, covered === true));
    channels.on('browser:dialog-keyboard', (state, held: unknown) => this.dialogKeyboard(state.webContentsId, held === true));
    channels.handle('browser:capture', async (state, id: string) => {
      if (this.dormant.get(id) === state.webContentsId) return null;
      const entry = this.owned(state.webContentsId, id);
      return entry.view.getVisible() ? (await entry.contents.capturePage()).toDataURL() : null;
    });
    channels.handle('browser:pdf-range', async (state, id: string, token: string, begin: number, end: number) => {
      const entry = this.owned(state.webContentsId, id), pdf = entry.pdf;
      if (!pdf || entry.page.pdf?.token !== token) throw Error('This PDF navigation is no longer current.');
      const bytes = await pdf.read(begin, end);
      if (!this.live(entry) || entry.owner !== state.webContentsId || entry.pdf !== pdf) throw Error('This PDF navigation is no longer current.');
      return bytes;
    });
    channels.handle('browser:pdf-menu', async (state, id: string, token: string, selection: string) => {
      const entry = this.owned(state.webContentsId, id);
      if (!entry.pdf || entry.page.pdf?.token !== token || typeof selection !== 'string') return;
      // The surface finds; saving is this tab's own "Save as PDF".
      return showReadingMenu(state, { selection, link: '', pdf: !!entry.page.pdf.size && !entry.page.pdf.error, selectAll: false },
        () => this.live(entry) && entry.owner === state.webContentsId && entry.page.pdf?.token === token,
        (url, background) => { void this.openLink(entry.owner, url, background); },
        command => { if (command === 'export-pdf') void this.savePdf(entry, state).catch(error => this.error(entry, error)); });
    });
    channels.handle('browser:reader-extract', async (state, id: string) => {
      const entry = this.owned(state.webContentsId, id);
      if (entry.page.pdf || !isWebURL(entry.contents.getURL())) return null;
      const document = entry.document;
      const snapshot = await extractReaderArticle(entry.contents);
      if (!this.live(entry) || entry.owner !== state.webContentsId || document !== entry.document || snapshot?.article.url !== entry.page.url) return null;
      entry.reader = { snapshot, document }; return snapshot;
    });
    channels.handle('browser:reader-menu', (state, id: string, context: { selection: string; link: string }) => {
      const entry = this.owned(state.webContentsId, id), document = entry.document;
      if (!this.readerReady(state.webContentsId, id) || !context || typeof context.selection !== 'string' || typeof context.link !== 'string') return null;
      return showReadingMenu(state, { selection: context.selection, link: context.link, markdown: true, pdf: true },
        () => this.live(entry) && entry.owner === state.webContentsId && entry.document === document && !state.window.isDestroyed(),
        (url, background) => { void this.openLink(entry.owner, url, background); });
    });
    channels.handle('browser:reader-restore', async (state, id: string, anchor: ReaderAnchor) => {
      const entry = this.owned(state.webContentsId, id), valid = readReaderAnchor(anchor);
      if (!valid) return false;
      const restored = await restoreReaderAnchor(entry.contents, valid);
      // The renderer shows the page next. A conversation page needs the place confirmed then.
      if (restored) void holdReaderAnchor(entry.contents, valid, () => {
        if (!this.live(entry) || !entry.view.getVisible()) return null;
        const { width, height } = entry.view.getBounds();
        return width > 0 && height > 0 ? { x: Math.round(width / 2), y: Math.round(height / 2) } : null;
      }).catch(() => {});
      return restored;
    });
    channels.handle('browser:command', async (state, id: string, command: BrowserCommand) => {
      if (this.dormant.get(id) === state.webContentsId) {
        const sleeping = this.sleeping.get(id)!;
        if (command === 'mute') {
          sleeping.page.muted = !sleeping.page.muted;
          this.saved.set(id, sleeping.page); this.send(state.webContentsId, { type: 'page', page: sleeping.page }); return;
        }
        await this.create(state.webContentsId, id, sleeping.page.url);
      }
      const entry = this.owned(state.webContentsId, id), wc = entry.contents;
      if (command === 'back' || command === 'forward') {
        const offset = command === 'back' ? -1 : 1;
        if (!wc.navigationHistory.canGoToOffset(offset)) return false;
        wc.navigationHistory.goToOffset(offset); return true;
      }
      else if (command === 'pdf-original') { this.clearPdf(entry); this.publish(entry); }
      else if (command === 'reload') await this.reloadPage(entry);
      else if (command === 'reload-no-cache') await this.reloadPage(entry, true);
      else if (command === 'print') this.print(entry);
      else if (command === 'view-source') this.viewSource(entry);
      else if (command === 'trust-certificate') await this.trustCertificate(entry);
      else if (command === 'security-key') this.securityKeyMenu(entry);
      else if (command === 'permissions') this.permissionMenu(entry);
      else if (command === 'passwords') this.passwordMenu(entry);
      else if (command === 'site-info') this.siteMenu(entry);
      else if (command === 'stop') {
        entry.navigation++; this.endFallback(entry); this.dialogs.clear(id); wc.stop();
        if (entry.pdf && entry.page.pdf && !entry.page.pdf.size) {
          void entry.pdf.dispose().catch(console.error);
          entry.page.pdf.error = 'PDF loading was stopped.'; this.publish(entry);
        }
      }
      else if (command === 'activate' || command === 'focus') {
        const fullscreen = this.fullscreens.get(entry.owner);
        if (fullscreen && fullscreen.entry !== entry) this.leaveFullscreen(fullscreen.entry);
        state.currentDocument = null;
        this.extensions?.host?.selectTab(wc);
        if (command === 'focus' && entry.view.getVisible()) wc.focus();
        // A page in reader mode is drawn by the shell, which owns the keyboard for this tab.
        else if (command === 'focus' && this.readerReady(state.webContentsId, id) && state.window.isFocused()) state.window.webContents.focus();
      } else if (command === 'mute') { wc.setAudioMuted(!wc.isAudioMuted()); this.publish(entry); }
      else if (command === 'zoom-in' || command === 'zoom-out' || command === 'zoom-reset') {
        this.zoomPage(entry, command === 'zoom-reset' ? 0 : command === 'zoom-in' ? 1 : -1, false);
      }
      else if (command === 'external') await this.external(entry, wc.getURL(), true);
      else if (command === 'save') await this.savePage(entry, state);
      else if (command === 'save-pdf') await this.savePdf(entry, state);
      else if (command === 'protection' && this.extensions?.builtinPopupURL()) {
        this.extensions.bridge?.activate(this.extensions.extensionId!, wc, { x: state.window.getContentBounds().width - 40, y: 80, width: 28, height: 28 });
      }
    });
    channels.on('browser:find', (state, id: string, text: string, forward: boolean = true, next: boolean = false) => {
      if (!this.owns(state.webContentsId, id)) return;
      const entry = this.owned(state.webContentsId, id), wc = entry.contents;
      const query = typeof text === 'string' ? text.slice(0, 1000) : '';
      // Electron's findNext is Chromium's new_session flag: true starts a
      // search; false advances an existing session (despite the API name).
      if (query) entry.find = { request: wc.findInPage(query, { forward, findNext: !next || entry.find?.query !== query }), query };
      else { entry.find = undefined; wc.stopFindInPage('clearSelection'); this.send(entry.owner, { type: 'find', id, query: '', active: 0, matches: 0 }); }
    });
    channels.handle('browser:places', (_state, query: string, scope?: BrowserPlaceScope) => this.places.search(query, scope));
    channels.handle('browser:bookmarks', (_state, parentId: string, query: string, offset: number) => this.places.bookmarks(parentId, query, offset));
    let importing = false;
    channels.handle('browser:bookmark-import', async state => {
      if (importing) throw Error('Another bookmark import is in progress.');
      importing = true;
      try {
        const picked = await pathDialog.showOpenDialog(state.window, { title: 'Import bookmarks', properties: ['openFile'], filters: [{ name: 'Bookmark HTML', extensions: ['html', 'htm'] }] });
        if (picked.canceled || !picked.filePaths[0] || state.window.isDestroyed()) return null;
        const handle = await fs.open(picked.filePaths[0], 'r');
        let bytes: Buffer;
        try {
          if ((await handle.stat()).size > 10 * 1024 * 1024) throw Error('Bookmark files must be smaller than 10 MiB.');
          const buffer = Buffer.alloc(10 * 1024 * 1024 + 1);
          let length = 0;
          while (length < buffer.length) { const read = await handle.read(buffer, length, buffer.length - length, null); if (!read.bytesRead) break; length += read.bytesRead; }
          bytes = buffer.subarray(0, length);
        } finally { await handle.close(); }
        const parsed = parseBookmarks(bytes), count = parsed.nodes.filter(node => node.kind === 'bookmark').length;
        if (!count) throw Error('No supported HTTP or HTTPS bookmarks were found.');
        const answer = await dialog.showMessageBox(state.window, { type: 'question', message: `Import ${count} bookmarks?`,
          detail: `Folders and order will be kept in a new imported folder. ${parsed.skipped} unsupported or repeated items were skipped. Existing bookmarks and browsing history will be kept.`,
          buttons: ['Cancel', 'Import'], defaultId: 1, cancelId: 0 });
        if (answer.response !== 1 || state.window.isDestroyed()) return null;
        const batch = randomUUID(); await this.places.importBookmarks(parsed.nodes, batch); this.broadcast({ type: 'places' });
        return { batch, added: count, skipped: parsed.skipped };
      } finally { importing = false; }
    });
    channels.handle('browser:bookmark-export', async state => {
      const nodes = await this.places.exportBookmarks(), count = nodes.filter(node => node.kind === 'bookmark').length;
      if (!count) throw Error('There are no bookmarks to export.');
      const now = new Date(), stamp = `${now.getFullYear()}_${String(now.getMonth() + 1).padStart(2, '0')}_${String(now.getDate()).padStart(2, '0')}`;
      const picked = await pathDialog.showSaveDialog(state.window, { title: 'Export bookmarks', defaultPath: `bookmarks_${stamp}.html`,
        filters: [{ name: 'Bookmark HTML', extensions: ['html'] }] });
      if (picked.canceled || !picked.filePath) return null;
      await fs.writeFile(picked.filePath, serializeBookmarks(nodes), 'utf8');
      return { path: picked.filePath, bookmarks: count };
    });
    channels.handle('browser:bookmark-undo', async (_state, batch: string) => {
      if (typeof batch !== 'string' || !/^[\da-f-]{36}$/i.test(batch)) throw Error('Invalid bookmark import.');
      await this.places.undoBookmarks(batch); this.broadcast({ type: 'places' });
    });
    channels.handle('browser:bookmark', async (_state, url: string, title: string, bookmarked: boolean) => {
      if (!isWebURL(url)) throw Error('Only web pages can be bookmarked.');
      await this.places.update(url, String(title), { bookmarked: bookmarked === true });
      this.broadcast({ type: 'places' });
    });
    channels.handle('browser:delete-history', async (_state, url?: string) => {
      if (url !== undefined && !isWebURL(url)) throw Error('Invalid history URL.');
      await this.places.deleteHistory(url); this.broadcast({ type: 'places' });
    });
    channels.handle('browser:clear-data', (_state, categories: unknown) => this.clearBrowsingData(categories));
    // Saved logins. Lists carry no secrets; one password leaves this process
    // only when the user asks to see or copy that entry.
    const passwordId = (id: unknown) => { if (typeof id !== 'string' || !/^[\da-f-]{36}$/i.test(id)) throw Error('Unknown password.'); return id; };
    const passwordsChanged = () => this.broadcast({ type: 'password-store' });
    channels.handle('browser:passwords', () => this.passwords.store.list());
    channels.handle('browser:password-reveal', async (_state, id: unknown) => {
      const login = await this.passwords.store.credential(passwordId(id));
      if (!login) throw Error('Unknown password.');
      return login.password;
    });
    channels.handle('browser:password-remove', async (_state, id: unknown) => { await this.passwords.store.remove(passwordId(id)); passwordsChanged(); });
    channels.handle('browser:password-add', async (_state, input: { url?: unknown; username?: unknown; password?: unknown }) => {
      const origin = typeof input?.url === 'string' ? typedPasswordOrigin(input.url) : null;
      if (!origin) throw Error('Enter an HTTPS address, such as example.com.');
      if (typeof input.username !== 'string' || typeof input.password !== 'string' || !input.password
        || input.username.length > PASSWORD_LIMITS.username || input.password.length > PASSWORD_LIMITS.password) throw Error('Enter a password.');
      await this.passwords.store.save({ origin, username: input.username.trim(), password: input.password }); passwordsChanged();
    });
    channels.handle('browser:password-update', async (_state, id: unknown, changes: { username?: unknown; password?: unknown }) => {
      const next: { username?: string; password?: string } = {};
      if (changes?.username !== undefined) { if (typeof changes.username !== 'string') throw Error('Invalid user name.'); next.username = changes.username.trim(); }
      if (changes?.password !== undefined) { if (typeof changes.password !== 'string' || !changes.password) throw Error('Enter a password.'); next.password = changes.password; }
      await this.passwords.store.update(passwordId(id), next); passwordsChanged();
    });
    channels.handle('browser:password-allow', async (_state, origin: unknown) => { await this.passwords.store.setNever(String(origin), false); passwordsChanged(); });
    let transferring = false;
    channels.handle('browser:password-import', async state => {
      if (transferring) throw Error('Another password import or export is in progress.');
      transferring = true;
      try {
        const picked = await pathDialog.showOpenDialog(state.window, { title: 'Import passwords', properties: ['openFile'], filters: [{ name: 'Password CSV', extensions: ['csv'] }] });
        if (picked.canceled || !picked.filePaths[0] || state.window.isDestroyed()) return null;
        if ((await fs.stat(picked.filePaths[0])).size > 5 * 1024 * 1024) throw Error('Password files must be smaller than 5 MiB.');
        const parsed = parsePasswordCsv(await fs.readFile(picked.filePaths[0], 'utf8'));
        if (!parsed.rows.length) throw Error('No passwords for HTTPS sites were found in this file.');
        const preview = await this.passwords.store.preview(parsed.rows);
        const answer = await dialog.showMessageBox(state.window, { type: 'question', message: `Import ${parsed.rows.length} passwords?`,
          detail: `${preview.added} new, ${preview.updated} will replace a saved password for the same site and username. ${parsed.skipped} rows without a password or an HTTPS address were skipped.`,
          buttons: ['Cancel', 'Import'], defaultId: 1, cancelId: 0 });
        if (answer.response !== 1) return null;
        const result = await this.passwords.store.merge(parsed.rows); passwordsChanged();
        return { ...result, skipped: result.skipped + parsed.skipped };
      } finally { transferring = false; }
    });
    channels.handle('browser:password-export', async state => {
      if (transferring) throw Error('Another password import or export is in progress.');
      transferring = true;
      try {
        const rows = await this.passwords.store.rows();
        if (!rows.length) throw Error('There are no saved passwords to export.');
        const answer = await dialog.showMessageBox(state.window, { type: 'warning', message: `Export ${rows.length} passwords as plain text?`,
          detail: 'The file is not encrypted. Anyone who can open it can read every password. Delete it once it has been imported elsewhere.',
          buttons: ['Cancel', 'Export'], defaultId: 0, cancelId: 0 });
        if (answer.response !== 1 || state.window.isDestroyed()) return null;
        const picked = await pathDialog.showSaveDialog(state.window, { title: 'Export passwords', defaultPath: 'setdown-passwords.csv', filters: [{ name: 'Password CSV', extensions: ['csv'] }] });
        if (picked.canceled || !picked.filePath) return null;
        // Owner-only from creation; an existing file keeps its content out of other accounts too.
        await fs.rm(picked.filePath, { force: true });
        await fs.writeFile(picked.filePath, serializePasswordCsv(rows), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        return { path: picked.filePath, passwords: rows.length };
      } finally { transferring = false; }
    });
    channels.on('browser:ready', state => {
      const owner = state.webContentsId;
      this.rendererWaiters.get(owner)?.();
      if (!this.readyShells.has(owner)) { this.readyShells.add(owner); state.window.once('closed', () => this.readyShells.delete(owner)); }
      const urls = this.requested.get(owner);
      if (urls) { this.requested.delete(owner); this.openRequested(state, urls); }
      // A run that a crash or a kill ended left its web tabs behind: they come back as sleeping tabs,
      // which load only when they are selected, in the first window that is ready for them.
      void this.previous.then(previous => {
        if (previous.clean || this.recovered || state.window.isDestroyed()) return;
        this.recovered = true; this.previousTabs = [];
        this.recover(state, previous.tabs);
      });
    });
    channels.handle('browser:extensions', async (): Promise<BrowserExtensionInfo[]> => {
      await this.ensureReady();
      return this.extensions!.list();
    });
    channels.handle('browser:extension-install', async (state, kind: ExtensionInstallKind, input?: string): Promise<BrowserExtensionInfo[]> => {
      if (!['folder', 'archive', 'web-store'].includes(kind)) throw Error('Unknown extension installation source.');
      if (this.extensionInstallBusy) throw Error('Another extension installation is in progress.');
      this.extensionInstallBusy = true;
      try {
        await this.ensureReady();
        const extensions = this.extensions!;
        if (state.window.isDestroyed()) return extensions.list();
        const picked = kind === 'web-store' ? null : await pathDialog.showOpenDialog(state.window, kind === 'folder'
          ? { title: 'Install extension from folder', properties: ['openDirectory'] }
          : { title: 'Install extension package', properties: ['openFile'],
              filters: [{ name: 'Extension package (.zip, .crx)', extensions: ['zip', 'crx'] }] });
        if (picked && (picked.canceled || !picked.filePaths[0])) return extensions.list();
        const inspected = kind === 'web-store' ? await extensions.inspectWebStore(input) : await extensions.inspect(picked!.filePaths[0]);
        try {
          if (state.window.isDestroyed()) return extensions.list();
          const requested = permissionSummaryLines(inspected.info);
          const choice = await dialog.showMessageBox(state.window, { type: 'warning',
            message: `Install “${inspected.info.name}” ${inspected.info.version}?`,
            detail: `${kind === 'web-store' ? 'Downloaded from Chrome Web Store.\n\n' : ''}Extensions can read and change pages you visit.${requested.length ? `\n\nRequested permissions:\n${requested.join('\n')}` : ''}\n\nOnly install extensions you trust. CRX signatures are not verified.`,
            buttons: ['Cancel', 'Install'], defaultId: 0, cancelId: 0 });
          if (choice.response !== 1 || state.window.isDestroyed()) return extensions.list();
          await extensions.commit(inspected.token);
        } finally {
          await extensions.discard(inspected.token).catch(() => undefined);
        }
        this.broadcast({ type: 'extensions' });
        return extensions.list();
      } finally { this.extensionInstallBusy = false; }
    });
    channels.handle('browser:extension-set-enabled', async (_state, id: string, enabled: boolean): Promise<BrowserExtensionInfo[]> => {
      if (this.extensionInstallBusy) throw Error('Finish the current extension installation first.');
      await this.ensureReady();
      const rows = await this.extensions!.setEnabled(String(id), enabled === true);
      this.broadcast({ type: 'extensions' });
      return rows;
    });
    channels.handle('browser:extension-remove', async (state, id: string): Promise<BrowserExtensionInfo[]> => {
      if (this.extensionInstallBusy) throw Error('Finish the current extension installation first.');
      await this.ensureReady();
      const extensions = this.extensions!;
      const target = extensions.list().find(item => item.id === String(id));
      if (!target) throw Error('Unknown extension.');
      if (target.builtin) throw Error('Built-in extensions cannot be removed.');
      const choice = await dialog.showMessageBox(state.window, { type: 'warning',
        message: `Remove “${target.name}”?`, detail: 'Its installed files will be deleted.',
        buttons: ['Cancel', 'Remove'], defaultId: 0, cancelId: 0 });
      if (choice.response !== 1) return extensions.list();
      const rows = await extensions.remove(target.id);
      this.broadcast({ type: 'extensions' });
      return rows;
    });
    channels.handle('browser:extension-actions', async (state, tabId: string) => {
      const target = this.owned(state.webContentsId, tabId);
      await this.ensureReady();
      return this.extensions!.bridge!.actions(target.contents.id);
    });
    channels.handle('browser:extension-activate', async (state, id: string, tabId: string, raw: unknown) => {
      const target = this.owned(state.webContentsId, tabId), css = readPreviewBounds(raw);
      if (!css) throw Error('Invalid extension button bounds.');
      await this.ensureReady();
      this.extensions!.host!.selectTab(target.contents);
      this.extensions!.bridge!.activate(String(id), target.contents, nativeZoomBounds(css, state.window.webContents.getZoomFactor()));
    });
    channels.handle('browser:extension-menu', async (state, tabId: string, raw: unknown) => {
      const target = this.owned(state.webContentsId, tabId), css = readPreviewBounds(raw);
      if (!css) throw Error('Invalid extension menu bounds.');
      await this.ensureReady();
      const bounds = nativeZoomBounds(css, state.window.webContents.getZoomFactor());
      this.extensions!.host!.selectTab(target.contents);
      await this.extensions!.bridge!.menu(target.contents, bounds);
    });
    channels.handle('browser:extension-open', async (state, id: string, page: ExtensionPage, tabId?: string) => {
      await this.ensureReady();
      if (page !== 'options') {
        const target = tabId ? this.owned(state.webContentsId, tabId).contents : this.extensions!.bridge?.activeTab();
        if (!target || this.extensions!.bridge?.parent(target) !== state.window) throw Error('Open a web tab before using an extension.');
        this.extensions!.host!.selectTab(target);
        this.extensions!.bridge!.activate(String(id), target, { x: state.window.getContentBounds().width - 40, y: 80, width: 28, height: 28 });
        return;
      }
      const url = this.extensions!.pageURL(String(id), 'options');
      const entry = this.openEntry(state.webContentsId, randomUUID(), url);
      this.send(entry.owner, { type: 'open', page: entry.page, background: false });
      void this.load(entry, entry.page.url);
    });
    channels.handle('browser:downloads', () => this.downloads.list());
    channels.handle('browser:download-command', (_state, id: string, command: DownloadCommand) => this.downloads.command(id, command));
    channels.handle('browser:restore', async state => {
      const own = [...this.views.values()].filter(e => e.owner === state.webContentsId).map(e => e.page);
      own.push(...[...this.dormant].filter(([, owner]) => owner === state.webContentsId).map(([id]) => this.saved.get(id)!));
      // Warm extensions only for shells that actually restore web tabs, so
      // document-only launches never pay uBlock startup (or gain its
      // background page). The shell window already exists at this point.
      // Reload reconnects to this window's live pages. Fresh windows and app
      // launches start empty. The previous run's tabs come back only on request
      // ("Reopen Closed Web Tab"), or as sleeping tabs after a run that crashed.
      this.restored = true;
      if (own.length) this.warmup();
      return own;
    });
  }
  /** Brings back tabs of an earlier run as sleeping tabs: each loads when the user selects it. */
  private recover(state: WindowState, tabs: PreviousTab[]) {
    const owner = state.webContentsId;
    if (!tabs.length || state.window.isDestroyed()) return;
    this.trackOwner(owner);
    for (const tab of tabs.slice(0, 100)) {
      const id = randomUUID();
      const page: BrowserPage = { ...blankPage(id, tab.url), title: tab.title || tab.url, startPage: false, sleeping: true, protection: 'ready' };
      const address = isLocalPageURL(tab.url) ? this.localPages.internal(tab.url) : tab.url;
      this.sleeping.set(id, { history: { entries: [{ url: address, title: page.title }], index: 0 }, scroll: { x: 0, y: 0 }, page });
      this.dormant.set(id, owner); this.saved.set(id, page);
      this.send(owner, { type: 'open', page, background: true });
    }
    this.persist();
  }
  private async savePage(entry: Entry, state: WindowState) {
    const wc = entry.contents, owner = state.webContentsId;
    if (entry.page.pdf) {
      const pdf = entry.pdf;
      if (!pdf || !entry.page.pdf.size) return;
      const title = entry.page.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 150) || 'document';
      const result = await pathDialog.showSaveDialog(state.window, { title: SAVE_AS_PDF, defaultPath: title.endsWith('.pdf') ? title : `${title}.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
      if (!result.canceled && result.filePath && this.live(entry) && entry.owner === owner && entry.pdf === pdf) await pdf.save(result.filePath);
      return;
    }
    // Named after the page, as Chrome names it.
    const name = downloadName(entry.page.title.trim(), '').replace(/\.x?html?$/i, '');
    const result = await pathDialog.showSaveDialog(state.window, { title: 'Save web page', defaultPath: `${name === 'download' ? 'page' : name}.html`, filters: [{ name: 'Web page', extensions: ['html'] }] });
    if (!result.canceled && result.filePath && this.live(entry)) await wc.savePage(result.filePath, 'HTMLComplete');
  }
  /**
   * "Save as PDF" for a web tab: the page as it prints, written to the file the user names. A tab that
   * shows a PDF keeps the file it was served; the reader's article is the renderer's to save.
   */
  private async savePdf(entry: Entry, state: WindowState) {
    if (entry.page.pdf) { await this.savePage(entry, state); return; }
    const wc = entry.contents, owner = state.webContentsId, generation = entry.document;
    if (wc.isCrashed()) return;
    const name = downloadName(entry.page.title.trim(), '').replace(/\.(?:x?html?|pdf)$/i, '');
    const result = await pathDialog.showSaveDialog(state.window, { title: SAVE_AS_PDF, defaultPath: `${name === 'download' ? 'page' : name}.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    // The page may have gone elsewhere while the dialog was open: its PDF would not be what was asked for.
    if (result.canceled || !result.filePath || !this.live(entry) || entry.owner !== owner || entry.document !== generation) return;
    await fs.writeFile(result.filePath, await wc.printToPDF({ printBackground: true, preferCSSPageSize: true }));
  }
  dispose() {
    for (const owner of [...this.owners]) this.closeOwner(owner);
    this.places.dispose();
  }
}
