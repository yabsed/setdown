import { installImageEditIpc } from '../documents/image-edit-ipc';
import { installImageViewIpc } from '../documents/image-view-ipc';
import { installOfficeEditIpc } from '../documents/office-edit-ipc';
import { installEditorToolsIpc } from '../editor/editor-tools-ipc';
import { installNotebookIpc } from '../notebook/notebook-ipc';
import type { BrowserManager } from '../browser/browser-manager';
import { GitHistoryService } from '../project/git-history-service';
import type { GitGraphRequest, GitHistorySelection } from '../../protocol/git-history';
import { ipcMain, shell } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizePreviewTheme } from '../../core/preview/preview-preferences';
import { isImageDocument, isMarkdownDocument, isOfficeDocument, isOpenableDocument, isReadOnlyDocument, isVideoDocument } from '../../core/document/document-profile';
import { canSaveWebPdf } from '../../core/browser/browser-state';
import { isLocalPageURL, localPageURL } from '../../core/browser/browser-url';
import { officeEditorOf } from '../../core/document/document-capabilities';
import { retainUnsavedRevision } from '../../core/document/document-save';
import type { ApplicationMenuEntry, CloseDecision, ClosePromptRequest, DocumentSnapshot, GitRemoteAction, GitRequest, GitReviewState,
  ProjectEntryKind, ProjectSearchRequest, SaveResult, TabStateSummary, ThemeSnapshot } from '../../protocol/desktop-api';
import { canonicalPath } from '../documents/file-system';
import type { DocumentManager } from '../documents/document-manager';
import { LargeTextRead, LargeTextSessions, TextPieces } from '../documents/large-text';
import { APPLICATION_MENU_ROOT, applicationMenuEntries, executeApplicationMenu } from '../menu/application-menu';
import { BrowserFindOverlay } from '../browser/find-overlay';
import { LocationOverlay } from '../browser/location-overlay';
import { showReadingMenu } from '../menu/reading-menu';
import { showTabMenu } from '../menu/tab-menu';
import { showFolderMenu } from '../menu/folder-menu';
import { showLocationLinkMenu } from '../menu/location-menu';
import { readFolderMenuContext } from '../../core/files/folder-menu';
import { readTabMenuContext } from '../../core/workspace/tab-menu';
import { MenuOverlay } from '../menu/menu-overlay';
import { withWebThemeSite } from '../menu/web-theme-menu';
import { ClosePromptOverlay } from '../windows/close-prompt-overlay';
import type { WindowState } from '../windows/window-state';
import { windowDirtyFingerprint } from '../windows/window-state';
import { exportPdf } from '../preview/pdf-exporter';
import type { PreviewManager } from '../preview/preview-manager';
import type { PreviewRenderer } from '../preview/preview-renderer';
import type { ProjectService } from '../project/project-service';
import { pathFromResourceUrl } from '../preview/resource-url';
import type { TabTransferManager } from '../tabs/tab-transfer-manager';
import type { AutoSaveStore } from '../settings/auto-save-store';
import type { MarkdownWordWrapStore } from '../settings/markdown-word-wrap-store';
import type { ThemeManager } from '../theme/theme-manager';
import type { WindowIpc } from './window-ipc';
import type { ExplorerOperationResult, ExplorerTransfer } from '../../protocol/explorer';
import { installFilesIpc } from '../files/files-ipc';

type Options = {
  channels: WindowIpc; documents: DocumentManager; previews: PreviewManager;
  renderer: PreviewRenderer; projects: ProjectService; themes: ThemeManager; transfers: TabTransferManager;
  autoSave: AutoSaveStore; markdownWordWrap: MarkdownWordWrapStore; browsers: BrowserManager; folderRequests: import('../files/file-manager-launch').FolderRequests;
};
function assertMarkdown(filePath: string): void {
  if (!isMarkdownDocument(filePath)) throw new Error('This text document has no Markdown preview.');
}
/**
 * What the window shows decides which rows can act. `pdf`: the tab can be saved as a PDF. `web`: a web
 * page is in front (it is what Print… prints). `find`: there is text to find in.
 */
type MenuTarget = { markdown: boolean; pdf: boolean; web: boolean; find: boolean };
function documentMenus(items: ApplicationMenuEntry[], target: MenuTarget): ApplicationMenuEntry[] {
  return items.map((item) => ({ ...item,
    enabled: item.enabled && (item.id === 'menu-export-pdf' ? target.pdf
      : item.id === 'menu-print-web' ? target.web
      : item.id === 'preview-find' ? target.find
      : item.id === 'menu-toggle-surface' ? target.markdown : true),
    ...(item.submenu ? { submenu: documentMenus(item.submenu, target) } : {}),
  }));
}
export function installIpc(options: Options): void {
  installEditorToolsIpc(options.channels);
  installNotebookIpc(options.channels, options.browsers);
  installImageEditIpc(options.channels, options.documents);
  installImageViewIpc(options.channels, options.projects.files, options.projects.clipboard);
  installOfficeEditIpc(options.channels, options.documents);
  const { channels, documents, previews, projects, renderer, themes, transfers, autoSave, markdownWordWrap } = options;
  channels.handle('browser:reader-export', (state, id: string, format: unknown) => {
    if (format !== 'markdown' && format !== 'pdf') throw Error('Unsupported reader export format.');
    return options.browsers.exportReader(state.webContentsId, id, format, themes.id);
  });
  const history = new GitHistoryService();
  channels.handle('project:git-graph', (state, request: GitGraphRequest) => history.request(state, request));
  channels.on('project:git-graph-cancel', (state, id: unknown) => history.cancel(state, id));
  channels.handle('project:git-history-diff', (state, selection: GitHistorySelection) => history.diff(state, selection));
  previews.registerIpc(); transfers.registerIpc();
  previews.setReadingMenu((tabId, contents, params, state, valid) => {
    state.window.webContents.send('preview:message', { tabId, message: { type: 'marktex:focus' } });
    void showReadingMenu(state, { selection: String(params.selectionText ?? ''), link: String(params.linkURL ?? ''), pdf: !tabId.startsWith('git-diff:') }, valid,
      (url, background) => { void options.browsers.openLink(state.webContentsId, url, background); }, command => {
        if (command === 'select-all') contents.selectAll();
        else if (command === 'find') { state.window.webContents.focus(); state.window.webContents.send('preview:open-find', tabId); }
        else if (command === 'export-pdf') state.window.webContents.send('preview:message', { tabId, message: { type: 'marktex:reader-export' } });
      });
  });
  const menuEntries = (state: WindowState, menuId: unknown): ApplicationMenuEntry[] => {
    // Under the menu button each menu keeps the rows it has for this window's document.
    if (menuId === APPLICATION_MENU_ROOT) return applicationMenuEntries(menuId).map(menu => ({ ...menu, submenu: menuEntries(state, menu.id) }));
    const review = state.rendererGitReview?.active === true;
    const filePath = review ? state.rendererGitReview!.path : state.currentDocument?.path ?? '';
    const webId = previews.zoom.activeTab(state.webContentsId);
    const webReader = !!webId && options.browsers.readerReady(state.webContentsId, webId) && !options.browsers.views.get(webId)?.view.getVisible();
    // A web page file has a viewer too: the page itself, and from there its source.
    const pageFile = !review && (localPageURL(filePath) !== null || (!!webId && isLocalPageURL(options.browsers.views.get(webId)?.page.url)));
    // The web tab in front, when it is awake: the page, its article in reader mode, or the PDF it shows.
    const web = !review && webId ? options.browsers.views.get(webId) : undefined;
    const webPage = !!web && web.owner === state.webContentsId;
    return withWebThemeSite(documentMenus(applicationMenuEntries(menuId), {
      markdown: isMarkdownDocument(filePath),
      pdf: webPage ? canSaveWebPdf(web.page) : !review && (isMarkdownDocument(filePath) || isOfficeDocument(filePath)),
      web: webPage && !web.page.startPage,
      // A picture or a video has no text to find in.
      find: review || !(isImageDocument(filePath) || isVideoDocument(filePath)),
    }).map((item) =>
      item.id === 'menu-export-pdf' && webReader ? { ...item, enabled: true }
        // A web page has a reader to switch to, unless it shows a PDF or is not a website.
        : item.id === 'menu-toggle-surface' && (pageFile || (webPage && !web.page.pdf && web.page.url.startsWith('http'))) ? { ...item, enabled: true }
        : (state.explorerEditTarget && ['menu-undo', 'menu-redo'].includes(item.id)) || (isReadOnlyDocument(filePath) && !/\.(png|jpe?g|webp)$/i.test(filePath) && !(!review && officeEditorOf(state.currentDocument)) && ['save', 'menu-save-as'].includes(item.id)) ? { ...item, enabled: false } : item),
      // The site whose colours the Theme menu's row keeps: that of the web page in front, not of a tab behind a review.
      options.browsers.webThemes.snapshot(), review ? null : options.browsers.themeSite(state.webContentsId));
  };
  channels.handle('menu:get', menuEntries);
  const browserFind = new BrowserFindOverlay((owner, id) => {
    const entry = options.browsers.views.get(id);
    if (entry?.owner === owner && !entry.contents.isDestroyed()) return entry.view;
    const preview = previews.views.get(id);
    return preview?.ownerWebContentsId === owner && !preview.view.webContents.isDestroyed() ? preview.view : undefined;
  }, step => previews.zoom.change(step));
  channels.handle('browser-find:show', (state, request) => browserFind.show(state, request, themes.id));
  channels.on('browser-find:hide', (state, token) => { if (typeof token === 'string') browserFind.hide(state.webContentsId, token); });
  const locationOverlay = new LocationOverlay();
  channels.handle('location-overlay:show', (state, request) => locationOverlay.show(state, request, themes.id));
  channels.on('location-overlay:hide', (state, token) => { if (typeof token === 'string') locationOverlay.hide(state.webContentsId, token, false); });
  channels.handle('location-overlay:blur', (state, token) => typeof token === 'string' ? locationOverlay.blur(state.webContentsId, token) : true);
  const menuOverlay = new MenuOverlay(menuEntries, () => themes.id);
  channels.handle('menu-overlay:open', (state, menuId: string, position: { x: number; y: number }) => {
    if (![...options.browsers.views.values()].some(entry => entry.owner === state.webContentsId && entry.view.getVisible())) return false;
    return menuOverlay.open(state, { menuId, x: position?.x, y: position?.y, theme: themes.id });
  });
  // The shell's own dialog cannot cover a native page. Where one is showing, the question is
  // asked in a layer above it and the page goes on playing; elsewhere the shell asks itself.
  const closePromptOverlay = new ClosePromptOverlay();
  channels.handle('close-prompt-overlay:ask', (state, request: ClosePromptRequest) => {
    if (![...options.browsers.views.values()].some(entry => entry.owner === state.webContentsId && entry.view.getVisible())) return null;
    return closePromptOverlay.ask(state, request, themes.id);
  });
  channels.on('menu:execute', (state, itemId: unknown) => executeApplicationMenu(itemId, state.window));
  channels.handle('tabs:context-menu', (state, input: unknown, copy: { path?: unknown; relative?: unknown } | null, at: { x?: unknown; y?: unknown } | null) => {
    const context = readTabMenuContext(input);
    if (!context) return null;
    const text = (value: unknown) => typeof value === 'string' ? value.slice(0, 16_384) : '';
    // Renderer CSS pixels to window pixels. Without a point the menu opens at the pointer.
    const zoom = state.window.webContents.getZoomFactor(), x = Number(at?.x), y = Number(at?.y);
    return showTabMenu(state, context, { path: text(copy?.path), relative: text(copy?.relative) },
      Number.isFinite(x) && Number.isFinite(y) ? { x: x * zoom, y: y * zoom } : undefined);
  });
  channels.handle('folder:context-menu', (state, input: unknown, copy: { paths?: unknown; folder?: unknown } | null, at: { x?: unknown; y?: unknown } | null) => {
    const context = readFolderMenuContext(input);
    if (!context) return null;
    // A selection can be large; its paths are still text the user asked to copy.
    const text = (value: unknown) => typeof value === 'string' ? value.slice(0, 1_048_576) : '';
    const zoom = state.window.webContents.getZoomFactor(), x = Number(at?.x), y = Number(at?.y);
    return showFolderMenu(state, context, { paths: text(copy?.paths), folder: text(copy?.folder) },
      Number.isFinite(x) && Number.isFinite(y) ? { x: x * zoom, y: y * zoom } : undefined);
  });
  channels.handle('location:link-menu', (state, path: unknown, at: { x?: unknown; y?: unknown } | null, own: unknown) => {
    if (typeof path !== 'string' || !path || path.length > 16_384) return null;
    const zoom = state.window.webContents.getZoomFactor(), x = Number(at?.x), y = Number(at?.y);
    return showLocationLinkMenu(state, path, Number.isFinite(x) && Number.isFinite(y) ? { x: x * zoom, y: y * zoom } : undefined, own === true);
  });
  channels.handle('theme:get', (): ThemeSnapshot => themes.snapshot);
  channels.handle('settings:get-auto-save', () => autoSave.enabled);
  channels.handle('settings:get-markdown-word-wrap', () => markdownWordWrap.enabled);
  channels.handle('preview:theme-assets', (_state, themeId: unknown) => themes.assets(themeId));
  channels.handle('notebook:markdown', (state, file: string, source: string) => {
    if (typeof file !== 'string' || !/\.ipynb$/i.test(file) || typeof source !== 'string' || source.length > 1024 * 1024
      || !(state.currentDocument?.path === file || state.rendererTabs.some(tab => tab.path === file)))
      throw Error('Notebook Markdown requires an open notebook and a bounded cell.');
    return renderer.renderNotebookCell(file, source);
  });
  channels.handle('document:get', (state) => state.currentDocument);
  channels.handle('document:new', (state) => documents.newDocument(state));
  channels.handle('document:activate', (state, { document, text, revision }: {
    document: DocumentSnapshot; text: string; revision: number;
  }) => documents.activate(state, document, text, revision));
  channels.on('tabs:update-state', (state, tabs: TabStateSummary[]) => {
    state.rendererTabsReady = true;
    state.rendererTabs = Array.isArray(tabs) ? tabs.map((tab) => ({ name: String(tab.name), path: String(tab.path),
      dirty: Boolean(tab.dirty), isUntitled: Boolean(tab.isUntitled), diskVersion: tab.diskVersion, revision: tab.revision })) : [];
    documents.watch(state);
  });
  channels.handle('git-review:get-state', (state) => state.rendererGitReview);
  channels.on('git-review:update-state', (state, review: GitReviewState | null) => {
    state.rendererGitReview = review ? { name: String(review.name), path: String(review.path),
      history: review.history, dirty: Boolean(review.dirty), isUntitled: false, staged: Boolean(review.staged), active: Boolean(review.active),
      mode: review.mode === 'source' || !isMarkdownDocument(review.path) ? 'source' : 'rendered',
      line: Math.max(1, Number(review.line) || 1) } : null;
  });
  channels.on('app:close-empty-window', (state) => {
    if (state.rendererTabs.length > 0 || state.rendererGitReview) return;
    state.closeAfterConfirmation = true; state.window.close();
  });
  channels.handle('document:open', (state) => documents.chooseAndOpen(state, false));
  channels.handle('document:dropped-path-kind', async (_state, candidate: unknown) => {
    if (typeof candidate !== 'string' || candidate.length > 16384 || candidate.includes('\0') || !path.isAbsolute(candidate))
      throw Error('Invalid dropped file path.');
    const stat = await fs.stat(candidate);
    if (stat.isDirectory()) return 'directory';
    if (stat.isFile()) return 'file';
    throw Error('Only files and folders can be opened.');
  });
  const locationPath = (location: unknown): string => {
    if (typeof location !== 'string' || location.length > 16384) throw new Error('Invalid file location.');
    const value = location.trim();
    const filePath = /^file:/i.test(value) ? fileURLToPath(value) : value;
    if (!path.isAbsolute(filePath)) throw new Error('Enter an absolute file path or file URL.');
    return filePath;
  };
  channels.handle('document:read-location', (_state, location: unknown) => documents.read(locationPath(location)));
  // Large text files: the text goes to and from the window in pieces, never as one message.
  const largeReads = new LargeTextSessions<LargeTextRead>(read => { void read.close().catch(() => {}); }, 120_000);
  const largeSaves = new LargeTextSessions<{ pieces: TextPieces; result: Promise<SaveResult> }>(
    save => save.pieces.fail(new Error('The window stopped sending the document.')));
  const watched = new WeakSet<Electron.WebContents>();
  /** A window that closes or reloads leaves no file open and no half-written copy behind. */
  const transferOwner = (state: WindowState): number => {
    const contents = state.window.webContents;
    if (!watched.has(contents)) {
      watched.add(contents);
      const release = () => { largeReads.releaseOwner(contents.id); largeSaves.releaseOwner(contents.id); };
      contents.once('destroyed', release);
      contents.on('did-start-navigation', details => { if (details.isMainFrame && !details.isSameDocument) release(); });
    }
    return contents.id;
  };
  channels.handle('large-text:open', async (state, location: unknown) => {
    const read = await LargeTextRead.open(canonicalPath(locationPath(location)));
    try { return { id: largeReads.add(transferOwner(state), read), bytes: read.size }; }
    catch (error) { await read.close(); throw error; }
  });
  channels.handle('large-text:read', async (state, id: unknown) => {
    const owner = transferOwner(state), read = largeReads.use(owner, id);
    let piece: Awaited<ReturnType<LargeTextRead['next']>> | undefined;
    try { piece = await read.next(); return piece; }
    finally {
      if (!piece || 'end' in piece) { largeReads.forget(owner, id); await read.close().catch(() => {}); }
    }
  });
  channels.on('large-text:close', (state, id: unknown) => {
    const read = largeReads.forget(transferOwner(state), id);
    if (read) void read.close().catch(() => {});
  });
  channels.handle('large-text:save', (state, request: { document: DocumentSnapshot; revision: number; auto?: boolean; saveAs?: boolean }) => {
    const pieces = new TextPieces();
    const result = documents.saveLarge(state, request.document, Number(request.revision), pieces,
      { auto: request.auto === true, saveAs: request.saveAs === true }).finally(() => pieces.close());
    result.catch(() => {}); // `large-text:save-end` reports it.
    return largeSaves.add(transferOwner(state), { pieces, result });
  });
  channels.handle('large-text:save-piece', (state, id: unknown, text: unknown) => {
    if (typeof text !== 'string') throw new Error('A piece of text was expected.');
    return largeSaves.use(transferOwner(state), id).pieces.push(text);
  });
  channels.handle('large-text:save-end', (state, id: unknown, failure?: unknown) => {
    const save = largeSaves.forget(transferOwner(state), id);
    if (!save) throw new Error('This save is no longer open.');
    if (failure === undefined) save.pieces.end(); else save.pieces.fail(new Error(String(failure)));
    return save.result;
  });
  channels.on('document:update-text', (state, { text, revision }: { text: string; revision: number }) =>
    documents.updateText(state, text, revision));
  channels.handle('preview:prepare', (state, request: {
    tabId: unknown; text: string; revision: number; documentPath: string; themeId: unknown;
  }) => {
    assertMarkdown(request.documentPath);
    return renderer.prepare(state, String(request.tabId), request.text, request.revision,
      request.documentPath, normalizePreviewTheme(request.themeId), state.window.webContents.id);
  });
  channels.handle('document:save', (state, { text, revision, auto }: { text: string; revision: number; auto?: boolean }): Promise<SaveResult> =>
    documents.saveCurrent(state, text, revision, auto === true));
  channels.handle('document:save-as', (state, { text, revision }: { text: string; revision: number }): Promise<SaveResult> =>
    documents.saveAs(state, text, revision));
  channels.handle('document:save-tab', async (state, { document, text, revision, auto }: {
    document: DocumentSnapshot; text: string; revision: number; auto?: boolean;
  }): Promise<SaveResult> => {
    const result = await documents.saveSnapshot(state, document, text, revision, auto === true);
    const current = state.currentDocument;
    // Recheck after IO/dialogs; a background save must never select another tab.
    if (current?.path === document.path && !result.canceled && result.document) {
      state.currentDocument = retainUnsavedRevision(result.document, current.text, current.revision);
      state.activeRoot = path.dirname(result.document.path); state.documentDirectory = state.activeRoot; documents.watch(state);
    }
    return result;
  });
  ipcMain.handle('document:discard', async (_event, document: DocumentSnapshot) => { await documents.discard(document); });
  channels.on('app:resolve-window-close', (state, decision: CloseDecision) => {
    if (!['cancel', 'discard', 'save'].includes(decision)) return;
    state.closePromptOpen = false;
    if (decision === 'cancel') return;
    if (decision === 'save') { state.window.webContents.send('app:save-before-close'); return; }
    if (state.closePromptFingerprint !== undefined && state.closePromptFingerprint !== windowDirtyFingerprint(state)) {
      state.window.close(); return;
    }
    const drafts = state.rendererTabs.filter((tab) => tab.isUntitled).map((tab) => tab.path);
    if (drafts.length === 0 && state.currentDocument?.isUntitled) drafts.push(state.currentDocument.path);
    state.window.once('closed', () => {
      void Promise.all(drafts.map(draft => documents.discardDraft(draft))).catch(error => console.error('Could not clean closed drafts', error));
    });
    state.closeAfterConfirmation = true; state.window.close();
  });
  channels.on('app:finish-window-close', (state, saved: boolean) => {
    state.closePromptOpen = false;
    if (!saved) return;
    if (windowDirtyFingerprint(state) !== '[]') return;
    state.closeAfterConfirmation = true; state.window.close();
  });
  channels.handle('document:export-pdf', (state, { text, revision, documentPath }: {
    text: string; revision: number; documentPath: string;
  }) => {
    assertMarkdown(documentPath);
    return exportPdf(renderer, state, text, revision, documentPath);
  });
  channels.handle('document:paste-clipboard-image', (state) => documents.pasteImage(state));
  channels.handle('document:pick-link-target', (state, documentPath: string) => documents.pickLink(state, documentPath));
  channels.handle('project:choose-folder', (state) => projects.choose(state));
  channels.handle('project:get-folder', (state) => projects.current(state));
  channels.handle('project:recent-folders', () => projects.recentFolders.list());
  channels.handle('project:close-folder', (state) => projects.close(state));
  channels.handle('project:restore-folder', (state, folderPath: string) => projects.restore(state, folderPath));
  channels.handle('project:read-directory', (state, directoryPath: string) => projects.readDirectory(state, directoryPath));
  const transferred = (result: ExplorerOperationResult) => {
    if (result.kind === 'move') for (const item of result.items) {
      if (item.status === 'completed') documents.positions?.move(item.from, item.to);
    }
    return result;
  };
  channels.on('explorer:cancel', state => projects.cancelTransfer(state));
  channels.handle('explorer:ignored-paths', (state, paths: string[]) => projects.ignoredPaths(state, paths));
  channels.handle('explorer:transfer', async (state, request: ExplorerTransfer) => transferred(await projects.transfer(state, request)));
  channels.handle('explorer:clipboard', () => projects.clipboard.read());
  channels.handle('explorer:copy', (state, paths: string[], cut: boolean) => projects.copySelection(state, paths, cut));
  channels.handle('explorer:clear-clipboard', async () => {
    if ((await projects.clipboard.read())?.cut) await projects.clipboard.clear();
  });
  channels.handle('explorer:paste', async (state, target: string, conflict?: ExplorerTransfer['conflict']) => transferred(await projects.paste(state, target, conflict)));
  channels.handle('explorer:reveal', (state, candidate: string) => shell.showItemInFolder(projects.assertProjectFile(state, candidate)));
  channels.on('explorer:edit-target', (state, active: boolean) => { state.explorerEditTarget = active === true; });
  channels.handle('project:create-entry', (state, request: { parentPath: string; name: string; kind: ProjectEntryKind }) =>
    projects.createEntry(state, request.parentPath, request.name, request.kind));
  channels.handle('project:rename-entry', async (state, request: { entryPath: string; name: string }) => {
    const moved = await projects.renameEntry(state, request.entryPath, request.name);
    documents.positions?.move(moved.from, moved.to); return moved;
  });
  channels.handle('project:move-entry', async (state, request: { entryPath: string; targetDirectory: string }) => {
    const moved = await projects.moveEntry(state, request.entryPath, request.targetDirectory);
    documents.positions?.move(moved.from, moved.to); return moved;
  });
  channels.handle('project:move-entries', async (state, request: { entryPaths: string[]; targetDirectory: string }) => {
    const result = await projects.moveEntries(state, request.entryPaths, request.targetDirectory);
    for (const move of result.moves) documents.positions?.move(move.from, move.to);
    return result;
  });
  channels.handle('project:trash-entry', (state, entryPath: string) => projects.trashEntry(state, entryPath));
  channels.handle('project:open-file', (state, filePath: string) => documents.open(state, projects.assertDocument(state, filePath), false));
  channels.handle('project:search', (state, request: ProjectSearchRequest) => projects.search(state, request));
  channels.handle('project:git-configure', (state, update: Parameters<typeof projects.configureGit>[1]) => projects.configureGit(state, update));
  channels.handle('project:git-select', (state, root: string) => projects.selectGit(state, root));
  channels.handle('project:git-status', (state) => projects.gitStatus(state));
  channels.handle('project:git-diff', (state, request: { filePath: string; staged: boolean }) => projects.gitDiff(state, request.filePath, Boolean(request.staged)));
  channels.handle('project:git-diff-preview', (state, request: {
    tabId: string; diff: Awaited<ReturnType<ProjectService['gitDiff']>>; themeId: unknown;
  }) => {
    const themeId = normalizePreviewTheme(request.themeId);
    // Reject before native view creation, worker requests or preview preparation.
    if (!isMarkdownDocument(request.diff.filePath)) return { revision: 0, url: null, themeId, supported: false };
    previews.create(state.window.webContents.id, request.tabId);
    return renderer.prepareDiff(state, request.tabId, request.diff, themeId, state.window.webContents.id);
  });
  channels.handle('project:git-init', (state) => projects.initializeGit(state));
  channels.handle('project:git-stage', (state, paths: string[]) => projects.stageGit(state, paths));
  channels.handle('project:git-unstage', (state, paths: string[]) => projects.unstageGit(state, paths));
  channels.handle('project:git-discard', (state, paths: string[]) => projects.discardGit(state, paths));
  channels.handle('project:git-commit', (state, message: string) => projects.commitGit(state, message));
  channels.handle('project:git-remote', (state, action: GitRemoteAction) => projects.runGitRemote(state, action));
  channels.handle('project:git-run', (state, request: GitRequest) => projects.runGit(state, request));
  channels.on('project:git-cancel', (state) => projects.cancelGit(state));
  channels.handle('document:reload', (state) => documents.reload(state));
  channels.handle('document:open-link', (state, href: string) => openLink(documents, state, href, options.browsers));
  installFilesIpc(channels, projects.files, documents, options.folderRequests);
}
async function openLink(documents: DocumentManager, state: Parameters<DocumentManager['open']>[0], href: string, browsers: BrowserManager): Promise<void> {
  if (typeof href !== 'string') return;
  const localPath = pathFromResourceUrl(href);
  if (localPath) {
    const checked = canonicalPath(localPath);
    try { if (!(await fs.stat(checked)).isFile()) return; } catch { return; }
    if (isOpenableDocument(checked)) {
      if (state.currentDocument && canonicalPath(state.currentDocument.path) === checked
        && state.rendererTabs.some((tab) => canonicalPath(tab.path) === checked)) {
        // Content may be owned only by a review, or visible in another group.
        // The renderer resolves the ordinary input within the requested group.
        state.window.webContents.send('document:opened', state.currentDocument);
        return;
      }
      const document = await documents.open(state, checked, false);
      state.window.webContents.send('document:opened', document);
    } else await shell.openPath(checked);
    return;
  }
  try {
    const url = new URL(href);
    if (['http:', 'https:'].includes(url.protocol)) await browsers.openLink(state.webContentsId, url.href);
    else if (['mailto:', 'tel:'].includes(url.protocol)) await shell.openExternal(url.href);
  } catch { /* Unrecognised protocols are not opened. */ }
}
