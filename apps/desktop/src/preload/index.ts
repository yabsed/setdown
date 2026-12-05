import { contextBridge, ipcRenderer, sharedTexture, webUtils, webFrame } from 'electron';
import { installAppZoom, installWheelZoom } from './wheel-zoom';
import type {
  AppCommand,
  CloseDecision,
  ClaimedTabTransfer,
  DocumentSnapshot,
  ExternalChange,
  GitProgress,
  MarkTexApi,
  PreviewMessage,
  ProjectFilesChanged,
  TabStateSummary,
  TabDragState,
  ThemeSnapshot,
  TransferableTab,
} from '../protocol/desktop-api';
import { normalizePreviewTheme } from '../core/preview/preview-preferences';
import { resourceUrl } from '../core/preview/media-url';
import type { VideoEvent } from '../protocol/video';

installAppZoom((steps) => ipcRenderer.send('workspace:zoom', steps));
installWheelZoom((steps, scope, tabId) => ipcRenderer.send(scope === 'terminal' ? 'workspace:terminal-zoom' : 'workspace:text-zoom', steps, tabId));

function subscribe<T>(channel: string, listener: (value: T) => void) {
  const handler = (_event: Electron.IpcRendererEvent, value: T) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

function initialThemeSnapshot(): ThemeSnapshot {
  const idArgument = process.argv.find((value) => value.startsWith('--setdown-theme='));
  const revisionArgument = process.argv.find((value) => value.startsWith('--setdown-theme-revision='));
  return {
    id: normalizePreviewTheme(idArgument?.slice('--setdown-theme='.length)),
    revision: Math.max(0, Number(revisionArgument?.slice('--setdown-theme-revision='.length)) || 0),
  };
}

/**
 * Pictures from the video engine (main/video/video-engine-manager.ts). They arrive here, outside the page's
 * world, either as a GPU buffer Chromium imported or as bytes; both are handed to the page as a VideoFrame
 * that it draws at once.
 */
const videoFrames = new Map<number, (frame: VideoFrame) => void>();
const videoPreviews = new Map<number, (frame: VideoFrame) => void>();
// The self-test picture of tooling/video-host/video-host.c: these two colours, left half and right half.
const PROBE_LEFT = [32, 128, 224], PROBE_RIGHT = [240, 200, 16];
function probeMatches(frame: VideoFrame): boolean {
  const canvas = new OffscreenCanvas(16, 4), context = canvas.getContext('2d', { alpha: false });
  if (!context) return false;
  context.drawImage(frame, 0, 0, 16, 4);
  const near = (x: number, colour: number[]) => { const pixel = context.getImageData(x, 2, 1, 1).data; return colour.every((value, index) => Math.abs(pixel[index] - value) <= 20); };
  return near(3, PROBE_LEFT) && near(12, PROBE_RIGHT);
}
function deliverFrame(session: number, frame: VideoFrame): void {
  try { videoFrames.get(session)?.(frame); } catch (error) { console.error('The video picture could not be drawn', error); }
}
// Absent where the window has no GPU process to import with; the engine then sends bytes.
sharedTexture?.setSharedTextureReceiver(async ({ importedSharedTexture }, session: number, probe: boolean) => {
  let frame: VideoFrame | null = null;
  try {
    frame = importedSharedTexture.getVideoFrame();
    if (probe) ipcRenderer.send('video:probe', session, probeMatches(frame)); else deliverFrame(session, frame);
  } catch (error) {
    if (probe) ipcRenderer.send('video:probe', session, false);
    else console.error('The video picture could not be read', error);
  } finally { frame?.close(); importedSharedTexture.release(); }
});
ipcRenderer.on('video:pixels', (_event, session: number, info: { width: number; height: number; stride: number }, pixels: Uint8Array) => {
  try {
    const frame = new VideoFrame(pixels, { format: 'RGBX', codedWidth: info.width, codedHeight: info.height, timestamp: 0, layout: [{ offset: 0, stride: info.stride }] });
    try { deliverFrame(session, frame); } finally { frame.close(); }
  } catch (error) { console.error('The video picture could not be read', error); }
  // The next picture is sent only after this one: a slow page drops pictures instead of queueing them.
  finally { ipcRenderer.send('video:pixels-shown', session); }
});

// The seek bar's thumbnail comes from a second, small engine and is always bytes.
ipcRenderer.on('video:preview-pixels', (_event, session: number, info: { width: number; height: number; stride: number }, pixels: Uint8Array) => {
  try {
    const frame = new VideoFrame(pixels, { format: 'RGBX', codedWidth: info.width, codedHeight: info.height, timestamp: 0, layout: [{ offset: 0, stride: info.stride }] });
    try { videoPreviews.get(session)?.(frame); } finally { frame.close(); }
  } catch (error) { console.error('The video thumbnail could not be read', error); }
});

const api: MarkTexApi = {
  editorTools: {
    policy: path => ipcRenderer.invoke('editor:policy', path),
    paths: (path, prefix, modules) => ipcRenderer.invoke('editor:paths', path, prefix, modules),
    spelling: async words => {
      if (!await ipcRenderer.invoke('editor:spell-language')) throw Error('An English spelling dictionary is unavailable.');
      if (!Array.isArray(words) || words.length > 2000 || words.some(word => typeof word !== 'string' || word.length > 80)) throw Error('Spelling accepts at most 2,000 words at a time.');
      // Electron returns false for every word before its dictionary loads.
      // Never report a clean document from that indeterminate state.
      const ready = () => webFrame.isWordMisspelled('zzqwxspellingprobezz');
      for (let attempt = 0; attempt < 30 && !ready(); attempt++) await new Promise(resolve => setTimeout(resolve, 100));
      if (!ready()) throw Error('The English spelling dictionary is not loaded. Check its download/connectivity and try again.');
      return words.filter(word => webFrame.isWordMisspelled(word)).map(word => ({ word, suggestions: webFrame.getWordSuggestions(word).slice(0, 10) }));
    },
    learnWord: word => ipcRenderer.invoke('editor:learn-word', word),
    snapshots: {
      restoreBinary: (name, bytes) => ipcRenderer.invoke('editor:snapshots-binary', name, bytes),
      list: () => ipcRenderer.invoke('editor:snapshots-list'), read: id => ipcRenderer.invoke('editor:snapshots-read', id),
      write: (name, value, recovery) => ipcRenderer.invoke('editor:snapshots-write', name, value, recovery),
      remove: id => ipcRenderer.invoke('editor:snapshots-remove', id),
    },
  },
  notebook: {
    run: request => ipcRenderer.invoke('notebook:run', request),
    interrupt: (id, generation) => ipcRenderer.invoke('notebook:interrupt', id, generation),
    shutdown: (id, generation) => ipcRenderer.invoke('notebook:shutdown', id, generation),
    choosePython: path => ipcRenderer.invoke('notebook:choose-python', path),
    copyOutput: (path, text) => ipcRenderer.invoke('notebook:copy-output', path, text),
    resolveTraceFile: (path, target) => ipcRenderer.invoke('notebook:resolve-trace-file', path, target),
    cancelTools: path => ipcRenderer.invoke('notebook:cancel-tools', path),
    pythonCells: (path, source) => ipcRenderer.invoke('notebook:python-cells', path, source),
    saveImage: (path, mime, data) => ipcRenderer.invoke('notebook:save-image', path, mime, data),
    tool: (path, source, action) => ipcRenderer.invoke('notebook:tool', path, source, action),
    input: (id, generation, request, value) => ipcRenderer.invoke('notebook:input', id, generation, request, value),
    inspect: (id, generation, request, name, offset) => ipcRenderer.invoke('notebook:inspect', id, generation, request, name, offset),
    environments: path => ipcRenderer.invoke('notebook:environments', path),
    selectPython: (path, python) => ipcRenderer.invoke('notebook:select-python', path, python),
    onEvent: listener => subscribe('notebook:kernel-event', listener),
  },
  renderNotebookMarkdown: (path, source) => ipcRenderer.invoke('notebook:markdown', path, source),
  language: {
    open: document => ipcRenderer.invoke('language:open', document),
    highlight: (file, languageId, text) => ipcRenderer.invoke('language:highlight', file, languageId, text),
    definitions: file => ipcRenderer.invoke('language:definitions',file),
    change: (id, version, changes) => ipcRenderer.invoke('language:change', id, version, changes),
    changeNotebook: (id, version, cells) => ipcRenderer.invoke('language:notebook-change', id, version, cells),
    close: id => ipcRenderer.send('language:close', id),
    saved: (id, text) => ipcRenderer.send('language:saved', id, text),
    request: (id, version, requestId, method, params) => ipcRenderer.invoke('language:request', id, version, requestId, method, params),
    releaseItems: (id, handles) => ipcRenderer.send('language:release-items', id, handles),
    editApplied: (id, applied, reason) => ipcRenderer.send('language:edit-applied', id, applied, reason),
    cancel: id => ipcRenderer.send('language:cancel', id),
    restart: (file, server) => ipcRenderer.invoke('language:restart', file, server),
    answer: (file, answer) => ipcRenderer.invoke('language:answer', file, answer),
    answerMessage: (file, server, request, action) => ipcRenderer.invoke('language:answer-message', file, server, request, action),
    environment: (file, language) => ipcRenderer.invoke('language:environment', file, language),
    selectEnvironment: (file, language, selection) => ipcRenderer.invoke('language:select-environment', file, language, selection),
    prepareEnvironment: (file, language) => ipcRenderer.invoke('language:prepare-environment', file, language),
    cancelPreparation: (file, language) => ipcRenderer.invoke('language:cancel-preparation', file, language),
    configuration: () => ipcRenderer.invoke('language:configuration'),
    catalog: (file, inspect) => ipcRenderer.invoke('language:catalog', file, inspect),
    rescan: () => ipcRenderer.invoke('language:rescan'),
    useAutomatic: id => ipcRenderer.invoke('language:automatic', id),
    setEnabled: (id, enabled) => ipcRenderer.invoke('language:set-enabled', id, enabled),
    setAutomaticInstall: enabled => ipcRenderer.invoke('language:set-automatic-install', enabled),
    setLanguageDefault: (language, value) => ipcRenderer.invoke('language:set-default', language, value),
    chooseExecutable: id => ipcRenderer.invoke('language:choose-executable', id),
    configure: (id, options) => ipcRenderer.invoke('language:configure', id, options),
    importDefinition: () => ipcRenderer.invoke('language:import-definition'),
    remove: id => ipcRenderer.invoke('language:remove', id),
    openHomepage: (id, runtime) => ipcRenderer.invoke('language:homepage', id, runtime),
    allowDownload: id => ipcRenderer.invoke('language:allow-download', id),
    onEvent: listener => subscribe('language:event', listener),
  },
  browser: {
    themeSettings: () => ipcRenderer.invoke('browser:theme-settings'),
    updateThemeSettings: update => ipcRenderer.invoke('browser:theme-update', update),
    dialogKeyboard: held => ipcRenderer.send('browser:dialog-keyboard', held),
    create: (id, input, history) => ipcRenderer.invoke('browser:create', id, input, history),
    history: (id) => ipcRenderer.invoke('browser:history', id),
    navigate: (id, input) => ipcRenderer.invoke('browser:navigate', id, input),
    command: (id, command) => ipcRenderer.invoke('browser:command', id, command),
    close: (id, remember) => ipcRenderer.invoke('browser:close', id, remember),
    reopen: () => ipcRenderer.invoke('browser:reopen'),
    authenticate: (id, token, credentials) => ipcRenderer.invoke('browser:authenticate', id, token, credentials),
    answerDialog: (id, token, answer) => ipcRenderer.invoke('browser:dialog-answer', id, token, answer),
    layout: (entries, covered) => ipcRenderer.send('browser:layout', entries, covered),
    capture: (id) => ipcRenderer.invoke('browser:capture', id),
    pdfRange: (id, token, begin, end) => ipcRenderer.invoke('browser:pdf-range', id, token, begin, end),
    pdfMenu: (id, token, selection) => ipcRenderer.invoke('browser:pdf-menu', id, token, selection),
    readerExtract: (id) => ipcRenderer.invoke('browser:reader-extract', id),
    readerMenu: (id, context) => ipcRenderer.invoke('browser:reader-menu', id, context),
    readerExport: (id, format) => ipcRenderer.invoke('browser:reader-export', id, format),
    readerRestore: (id, anchor) => ipcRenderer.invoke('browser:reader-restore', id, anchor),
    find: (id, text, forward, next) => ipcRenderer.send('browser:find', id, text, forward, next),
    places: (query, scope) => ipcRenderer.invoke('browser:places', query, scope),
    bookmarks: (parentId, query, offset) => ipcRenderer.invoke('browser:bookmarks', parentId, query, offset),
    importBookmarks: () => ipcRenderer.invoke('browser:bookmark-import'),
    undoBookmarkImport: batch => ipcRenderer.invoke('browser:bookmark-undo', batch),
    exportBookmarks: () => ipcRenderer.invoke('browser:bookmark-export'),
    bookmark: (url, title, bookmarked) => ipcRenderer.invoke('browser:bookmark', url, title, bookmarked),
    deleteHistory: (url) => ipcRenderer.invoke('browser:delete-history', url),
    clearData: categories => ipcRenderer.invoke('browser:clear-data', categories),
    passwords: () => ipcRenderer.invoke('browser:passwords'),
    revealPassword: id => ipcRenderer.invoke('browser:password-reveal', id),
    removePassword: id => ipcRenderer.invoke('browser:password-remove', id),
    addPassword: input => ipcRenderer.invoke('browser:password-add', input),
    updatePassword: (id, changes) => ipcRenderer.invoke('browser:password-update', id, changes),
    allowPasswordSaving: origin => ipcRenderer.invoke('browser:password-allow', origin),
    importPasswords: () => ipcRenderer.invoke('browser:password-import'),
    exportPasswords: () => ipcRenderer.invoke('browser:password-export'),
    downloads: () => ipcRenderer.invoke('browser:downloads'),
    downloadCommand: (id, command) => ipcRenderer.invoke('browser:download-command', id, command),
    restore: () => ipcRenderer.invoke('browser:restore'),
    ready: () => ipcRenderer.send('browser:ready'),
    extensions: () => ipcRenderer.invoke('browser:extensions'),
    installExtension: (kind, input) => ipcRenderer.invoke('browser:extension-install', kind, input),
    setExtensionEnabled: (id, enabled) => ipcRenderer.invoke('browser:extension-set-enabled', id, enabled),
    removeExtension: (id) => ipcRenderer.invoke('browser:extension-remove', id),
    extensionActions: tabId => ipcRenderer.invoke('browser:extension-actions', tabId),
    activateExtension: (id, tabId, bounds) => ipcRenderer.invoke('browser:extension-activate', id, tabId, bounds),
    extensionMenu: (tabId, bounds) => ipcRenderer.invoke('browser:extension-menu', tabId, bounds),
    openExtension: (id, page, tabId) => ipcRenderer.invoke('browser:extension-open', id, page, tabId),
    onEvent: (listener) => subscribe('browser:event', listener),
  },
  setTabZoom: (percent, tabId) => ipcRenderer.invoke('workspace:set-tab-zoom', percent, tabId),
  getZoom: () => ipcRenderer.invoke('workspace:zoom-state'),
  changeZoom: (steps, scope, tabId) => ipcRenderer.send(scope === 'terminal' ? 'workspace:terminal-zoom' : scope === 'text' ? 'workspace:text-zoom' : 'workspace:zoom', steps, tabId),
  initializeTabZoom: (id, file) => ipcRenderer.invoke('workspace:initialize-tab-zoom', id, file),
  setZoomTabs: (ids, active, documents, programs) => ipcRenderer.send('workspace:zoom-tabs', ids, active, documents, programs),
  onZoomChanged: (listener) => subscribe('workspace:zoom-changed', listener),
  saveReadingPosition: (record) => ipcRenderer.send('reading:save', record),
  flushReadingPositions: () => ipcRenderer.sendSync('reading:flush'),
  readPdfRange: (path, begin, end, version) => ipcRenderer.invoke('pdf:range', path, begin, end, version),
  showPdfMenu: (path, selection) => ipcRenderer.invoke('pdf:selection-menu', path, selection),
  imageEdit: { backup: id => ipcRenderer.invoke('image-edit:backup', id), open: (path, version) => ipcRenderer.invoke('image-edit:open', path, version),
    render: (id, recipe) => ipcRenderer.invoke('image-edit:render', id, recipe),
    release: id => ipcRenderer.send('image-edit:release', id),
    save: request => ipcRenderer.invoke('image-edit:save', request) },
  docxEdit: { open: (path, version) => ipcRenderer.invoke('docx-edit:open', path, version),
    save: request => ipcRenderer.invoke('docx-edit:save', request),
    fonts: (requests, held) => ipcRenderer.invoke('docx-edit:fonts', requests, held) },
  pptxEdit: { open: (path, version) => ipcRenderer.invoke('pptx-edit:open', path, version),
    save: request => ipcRenderer.invoke('pptx-edit:save', request),
    fonts: (requests, held) => ipcRenderer.invoke('pptx-edit:fonts', requests, held) },
  readImageBytes: (path, version) => ipcRenderer.invoke('image:read', path, version),
  readSiblingImage: (open, sibling) => ipcRenderer.invoke('image:read-sibling', open, sibling),
  copyImage: (path, view, png) => ipcRenderer.invoke('image:copy', path, view, png),
  showImageMenu: (context, path, point) => ipcRenderer.invoke('image:context-menu', context, path, point),
  setImageFullScreen: on => ipcRenderer.invoke('image:full-screen', on),
  onImageFullScreenLeft: listener => subscribe<void>('image:full-screen-left', listener),
  readOfficeBytes: (path, version) => ipcRenderer.invoke('office:read', path, version),
  exportOfficePdf: (path, version) => ipcRenderer.invoke('office:export-pdf', path, version),
  mediaUrl: (path) => resourceUrl(path),
  video: {
    open: (tabId, path, options) => ipcRenderer.invoke('video:open', tabId, path, options),
    load: (session, path, start, paused) => ipcRenderer.invoke('video:load', session, path, start, paused),
    key: (session, phase, key) => ipcRenderer.send('video:key', session, phase, key),
    command: (session, name, ...args) => ipcRenderer.invoke('video:command', session, name, args),
    set: (session, property, value) => ipcRenderer.invoke('video:set', session, property, value),
    resize: (session, width, height) => ipcRenderer.send('video:resize', session, width, height),
    visible: (session, visible) => ipcRenderer.send('video:visible', session, visible),
    redraw: session => ipcRenderer.send('video:redraw', session),
    steps: (session, previous, next) => ipcRenderer.send('video:steps', session, previous, next),
    prefer: (session, preferences) => ipcRenderer.send('video:prefer', session, preferences),
    fonts: () => ipcRenderer.invoke('video:fonts'),
    addTrack: (session, kind, path) => ipcRenderer.invoke('video:add-track', session, kind, path),
    close: (session) => { videoFrames.delete(session); videoPreviews.delete(session); ipcRenderer.send('video:close', session); },
    preview: (session, seconds, scale) => ipcRenderer.send('video:preview', session, seconds, scale),
    onPreview: (session, listener) => {
      videoPreviews.set(session, listener);
      return () => { if (videoPreviews.get(session) === listener) videoPreviews.delete(session); };
    },
    onEvent: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, session: number, event: VideoEvent) => listener(session, event);
      ipcRenderer.on('video:event', handler);
      return () => ipcRenderer.removeListener('video:event', handler);
    },
    onFrame: (session, listener) => {
      videoFrames.set(session, listener);
      return () => { if (videoFrames.get(session) === listener) videoFrames.delete(session); };
    },
    sidecarSubtitles: (path) => ipcRenderer.invoke('video:sidecar-subtitles', path),
    showMenu: (context, path, point) => ipcRenderer.invoke('video:context-menu', context, path, point),
    keepAwake: (tabId, on) => ipcRenderer.send('video:keep-awake', tabId, on),
  },
  terminal: {
    create: (id, size, cwd) => ipcRenderer.invoke('terminal:create', id, size, cwd),
    write: (id, data) => ipcRenderer.send('terminal:write', id, data),
    resize: (id, size) => ipcRenderer.send('terminal:resize', id, size),
    acknowledge: (id, length) => ipcRenderer.send('terminal:ack', id, length),
    close: (id) => ipcRenderer.send('terminal:close', id),
    focus: (focused) => ipcRenderer.send('terminal:focus', focused),
    onEvent: (listener) => subscribe('terminal:event', listener),
  },
  initialTheme: initialThemeSnapshot(),
  getDocument: () => ipcRenderer.invoke('document:get'),
  newDocument: () => ipcRenderer.invoke('document:new'),
  openDocument: () => ipcRenderer.invoke('document:open'),
  readDocumentLocation: (location) => ipcRenderer.invoke('document:read-location', location),
  droppedPathKind: (path) => ipcRenderer.invoke('document:dropped-path-kind', path),
  largeText: {
    open: path => ipcRenderer.invoke('large-text:open', path),
    read: id => ipcRenderer.invoke('large-text:read', id),
    close: id => ipcRenderer.send('large-text:close', id),
    save: request => ipcRenderer.invoke('large-text:save', request),
    write: (id, text) => ipcRenderer.invoke('large-text:save-piece', id, text),
    finish: (id, failure) => ipcRenderer.invoke('large-text:save-end', id, failure),
  },
  activateDocument: (document, text, revision) =>
    ipcRenderer.invoke('document:activate', { document, text, revision }),
  updateMemoryContext: context => ipcRenderer.send('memory:context', context),
  onMemoryPressure: listener => subscribe('memory:pressure', listener),
  getMemorySnapshot: () => ipcRenderer.invoke('memory:snapshot'),
  reclaimMemory: () => ipcRenderer.invoke('memory:reclaim'),
  updateTabState: (tabs: TabStateSummary[]) =>
    ipcRenderer.send('tabs:update-state', tabs),
  requestGitGraph: (request) => ipcRenderer.invoke('project:git-graph', request),
  cancelGitGraph: (id) => ipcRenderer.send('project:git-graph-cancel', id),
  getGitHistoryDiff: (selection) => ipcRenderer.invoke('project:git-history-diff', selection),
  getGitReviewState: () => ipcRenderer.invoke('git-review:get-state'),
  updateGitReviewState: (review) => ipcRenderer.send('git-review:update-state', review),
  setNativeTabDrag: id => ipcRenderer.send('browser:tab-drag-state', id),
  setNativeTabDragGuide: guide => ipcRenderer.send('browser:tab-drag-guide', guide),
  onNativeTabDrag: listener => subscribe('tabs:native-drag', listener),
  registerTabTransfer: (transferId: string, tab: TransferableTab) =>
    ipcRenderer.send('tabs:register-transfer', { transferId, tab }),
  claimTabTransfer: (transferId) => ipcRenderer.invoke('tabs:claim-transfer', transferId),
  completeTabTransfer: (transferId: string) => ipcRenderer.send('tabs:complete-transfer', transferId),
  cancelTabTransfer: (transferId: string) => ipcRenderer.send('tabs:cancel-transfer', transferId),
  updateTabDragTarget: (transferId, accepted, inside, retainGuide) => ipcRenderer.send('tabs:drag-target', { transferId, accepted, inside, retainGuide }),
  detachTabToWindow: (transferId, x, y, withinSource, dropEffect, release) => ipcRenderer.send('tabs:detach-to-window', { transferId, x, y, withinSource, dropEffect, release }),
  moveTabToWindow: (transferId, tab) => ipcRenderer.send('tabs:move-to-window', { transferId, tab }),
  showTabMenu: (context, copy, point) => ipcRenderer.invoke('tabs:context-menu', context, copy, point),
  showFolderMenu: (context, copy, point) => ipcRenderer.invoke('folder:context-menu', context, copy, point),
  showLocationLinkMenu: (path, point, own) => ipcRenderer.invoke('location:link-menu', path, point, own),
  adoptTabTransfer: (transferId) => ipcRenderer.invoke('tabs:adopt-transfer', transferId),
  releaseTabTransferSource: (transferId) => ipcRenderer.send('tabs:release-source', transferId),
  createPreview: (tabId) => ipcRenderer.send('preview:create', tabId),
  setBackgroundPreviews: (previews) => ipcRenderer.send('preview:backgrounds', previews),
  showPreview: (tabId, bounds, backgrounds, layout) =>
    ipcRenderer.send('preview:show', { tabId, bounds, backgrounds, layout }),
  capturePreview: (tabId) => ipcRenderer.invoke('preview:capture', tabId),
  sendPreviewCommand: (tabId, message) => ipcRenderer.send('preview:command', { tabId, message }),
  destroyPreview: (tabId) => ipcRenderer.send('preview:destroy', tabId),
  getTheme: () => ipcRenderer.invoke('theme:get'),
  getApplicationMenu: (menuId) => ipcRenderer.invoke('menu:get', menuId),
  browserFindOverlay: {
    show: request => ipcRenderer.invoke('browser-find:show', request),
    hide: token => ipcRenderer.send('browser-find:hide', token),
    context: () => ipcRenderer.invoke('browser-find:context'),
    action: action => ipcRenderer.send('browser-find:action', action),
    onShow: listener => subscribe('browser-find:show', listener),
    onAction: listener => subscribe('browser-find:action', listener),
  },
  locationSuggestions: {
    show: request => ipcRenderer.invoke('location-overlay:show', request),
    hide: token => ipcRenderer.send('location-overlay:hide', token),
    blur: token => ipcRenderer.invoke('location-overlay:blur', token),
    context: () => ipcRenderer.invoke('location-overlay:context'),
    choose: (token, index) => ipcRenderer.send('location-overlay:choose', token, index),
    panelAction: action => ipcRenderer.send('location-overlay:panel-action', action),
    onPanelAction: listener => subscribe('location-overlay:panel-action', listener),
    onShow: listener => subscribe('location-overlay:show', listener),
    onChoice: listener => subscribe('location-overlay:choice', listener),
    onHidden: listener => subscribe('location-overlay:hidden', listener),
  },
  menuOverlay: {
    open: (menuId, position) => ipcRenderer.invoke('menu-overlay:open', menuId, position),
    context: () => ipcRenderer.invoke('menu-overlay:context'),
    entries: menuId => ipcRenderer.invoke('menu-overlay:entries', menuId),
    execute: itemId => ipcRenderer.send('menu-overlay:execute', itemId),
    close: () => ipcRenderer.send('menu-overlay:close'),
    onShow: listener => subscribe('menu-overlay:show', listener),
    onClosed: listener => subscribe('menu-overlay:closed', listener),
  },
  closePromptOverlay: {
    ask: request => ipcRenderer.invoke('close-prompt-overlay:ask', request),
    context: () => ipcRenderer.invoke('close-prompt-overlay:context'),
    decide: decision => ipcRenderer.send('close-prompt-overlay:decide', decision),
    onShow: listener => subscribe('close-prompt-overlay:show', listener),
  },
  executeApplicationMenuItem: (itemId) => ipcRenderer.send('menu:execute', itemId),
  getPreviewThemeAssets: (themeId) => ipcRenderer.invoke('preview:theme-assets', themeId),
  closeEmptyWindow: () => ipcRenderer.send('app:close-empty-window'),
  updateText: (text, revision) => ipcRenderer.send('document:update-text', { text, revision }),
  getAutoSave: () => ipcRenderer.invoke('settings:get-auto-save'),
  onAutoSaveChanged: (listener) => subscribe<boolean>('auto-save:changed', listener),
  getMarkdownWordWrap: () => ipcRenderer.invoke('settings:get-markdown-word-wrap'),
  onMarkdownWordWrapChanged: (listener) => subscribe<boolean>('markdown-word-wrap:changed', listener),
  saveDocument: (text, revision, auto) => ipcRenderer.invoke('document:save', { text, revision, auto }),
  saveDocumentAs: (text, revision) => ipcRenderer.invoke('document:save-as', { text, revision }),
  saveTabDocument: (document, text, revision, auto) => ipcRenderer.invoke('document:save-tab', { document, text, revision, auto }),
  discardDocument: (document) => ipcRenderer.invoke('document:discard', document),
  resolveWindowClose: (decision: CloseDecision) => ipcRenderer.send('app:resolve-window-close', decision),
  finishWindowClose: (saved) => ipcRenderer.send('app:finish-window-close', saved),
  reloadDocument: () => ipcRenderer.invoke('document:reload'),
  preparePreview: (tabId, text, revision, documentPath, themeId) =>
    ipcRenderer.invoke('preview:prepare', { tabId, text, revision, documentPath, themeId }),
  exportPdf: (text, revision, documentPath) => ipcRenderer.invoke('document:export-pdf', { text, revision, documentPath }),
  pasteClipboardImage: () => ipcRenderer.invoke('document:paste-clipboard-image'),
  pickLinkTarget: (documentPath) => ipcRenderer.invoke('document:pick-link-target', documentPath),
  pathForFile: (file) => webUtils.getPathForFile(file),
  files: {
    home: () => ipcRenderer.invoke('files:home'),
    list: directory => ipcRenderer.invoke('files:list', directory),
    resolve: location => ipcRenderer.invoke('files:resolve', location),
    complete: (prefix, limit) => ipcRenderer.invoke('files:complete', prefix, limit),
    places: () => ipcRenderer.invoke('files:places'),
    watch: (token, directory) => ipcRenderer.send('files:watch', token, directory),
    onChanged: listener => subscribe<{ token: string; path: string }>('files:changed', listener),
    create: (parent, name, kind) => ipcRenderer.invoke('files:create', parent, name, kind),
    rename: (entry, name) => ipcRenderer.invoke('files:rename', entry, name),
    trash: entry => ipcRenderer.invoke('files:trash', entry),
    restore: entry => ipcRenderer.invoke('files:restore', entry),
    transfer: request => ipcRenderer.invoke('files:transfer', request),
    startDrag: (paths, label) => ipcRenderer.invoke('files:start-drag', paths, label),
    cancelDrag: abandon => ipcRenderer.send('files:cancel-drag', abandon === true),
    dropKind: (paths, target) => ipcRenderer.invoke('files:drop-kind', paths, target),
    cancel: () => ipcRenderer.send('files:cancel'),
    setClipboard: (paths, cut) => ipcRenderer.invoke('files:copy', paths, cut),
    paste: (target, conflict) => ipcRenderer.invoke('files:paste', target, conflict),
    open: target => ipcRenderer.invoke('files:open', target),
    revealInSystem: target => ipcRenderer.invoke('files:reveal-system', target),
    entries: paths => ipcRenderer.invoke('files:entries', paths),
    search: (root, query, showHidden) => ipcRenderer.invoke('files:search', root, query, showHidden),
    cancelSearch: () => ipcRenderer.send('files:search-cancel'),
    properties: target => ipcRenderer.invoke('files:properties', target),
    applications: target => ipcRenderer.invoke('files:applications', target),
    openWith: (id, paths) => ipcRenderer.invoke('files:open-with', id, paths),
    thumbnail: target => ipcRenderer.invoke('files:thumbnail', target),
    emptyTrash: () => ipcRenderer.invoke('files:empty-trash'),
    deletePermanently: paths => ipcRenderer.invoke('files:delete', paths),
    mount: device => ipcRenderer.invoke('files:mount', device),
    unmount: device => ipcRenderer.invoke('files:unmount', device),
    setBookmark: (folder, present) => ipcRenderer.invoke('files:bookmark', folder, present),
    extract: archive => ipcRenderer.invoke('files:extract', archive),
    compress: paths => ipcRenderer.invoke('files:compress', paths),
    launchRequests: () => ipcRenderer.invoke('files:launch-requests'),
    onOpenRequest: listener => subscribe<import('../protocol/files').FolderOpenRequest>('files:open-request', listener),
    onPickerRequest: listener => subscribe<import('../protocol/files').PathPickerRequest>('picker:request', listener),
    onPickerCancel: listener => subscribe<string>('picker:cancel', listener),
    resolvePicker: (id, paths) => ipcRenderer.send('picker:result', id, paths),
  },
  explorer: {
    ignoredPaths: paths => ipcRenderer.invoke('explorer:ignored-paths', paths),
    cancel: () => ipcRenderer.send('explorer:cancel'),
    onProgress: listener => { const handler = (_event: Electron.IpcRendererEvent, progress: { completed: number; total: number; path: string }) => listener(progress);
      ipcRenderer.on('explorer:progress', handler); return () => { ipcRenderer.removeListener('explorer:progress', handler); }; },
    transfer: request => ipcRenderer.invoke('explorer:transfer', request),
    clipboard: () => ipcRenderer.invoke('explorer:clipboard'),
    setClipboard: (paths, cut) => ipcRenderer.invoke('explorer:copy', paths, cut),
    clearClipboard: () => ipcRenderer.invoke('explorer:clear-clipboard'),
    paste: (target, conflict) => ipcRenderer.invoke('explorer:paste', target, conflict),
    reveal: candidate => ipcRenderer.invoke('explorer:reveal', candidate),
    setEditTarget: active => ipcRenderer.send('explorer:edit-target', active),
  },
  chooseProjectFolder: () => ipcRenderer.invoke('project:choose-folder'),
  getProjectFolder: () => ipcRenderer.invoke('project:get-folder'),
  getRecentProjectFolders: () => ipcRenderer.invoke('project:recent-folders'),
  closeProjectFolder: () => ipcRenderer.invoke('project:close-folder'),
  restoreProjectFolder: (folderPath) => ipcRenderer.invoke('project:restore-folder', folderPath),
  readProjectDirectory: (directoryPath) => ipcRenderer.invoke('project:read-directory', directoryPath),
  createProjectEntry: (parentPath, name, kind) => ipcRenderer.invoke('project:create-entry', { parentPath, name, kind }),
  renameProjectEntry: (entryPath, name) => ipcRenderer.invoke('project:rename-entry', { entryPath, name }),
  moveProjectEntry: (entryPath, targetDirectory) => ipcRenderer.invoke('project:move-entry', { entryPath, targetDirectory }),
  moveProjectEntries: (entryPaths, targetDirectory) => ipcRenderer.invoke('project:move-entries', { entryPaths, targetDirectory }),
  trashProjectEntry: (entryPath) => ipcRenderer.invoke('project:trash-entry', entryPath),
  openProjectFile: (filePath) => ipcRenderer.invoke('project:open-file', filePath),
  searchProject: (request) => ipcRenderer.invoke('project:search', request),
  configureGit: update => ipcRenderer.invoke('project:git-configure', update),
  selectGitRepository: root => ipcRenderer.invoke('project:git-select', root),
  getGitStatus: () => ipcRenderer.invoke('project:git-status'),
  getGitDiff: (filePath, staged) => ipcRenderer.invoke('project:git-diff', { filePath, staged }),
  prepareGitDiffPreview: (tabId, diff, themeId) => ipcRenderer.invoke('project:git-diff-preview', { tabId, diff, themeId }),
  initializeGit: () => ipcRenderer.invoke('project:git-init'),
  stageGit: (paths) => ipcRenderer.invoke('project:git-stage', paths),
  unstageGit: (paths) => ipcRenderer.invoke('project:git-unstage', paths),
  discardGit: (paths) => ipcRenderer.invoke('project:git-discard', paths),
  commitGit: (message) => ipcRenderer.invoke('project:git-commit', message),
  runGitRemote: (action) => ipcRenderer.invoke('project:git-remote', action),
  runGit: (request) => ipcRenderer.invoke('project:git-run', request),
  cancelGit: () => ipcRenderer.send('project:git-cancel'),
  onGitProgress: (listener) => subscribe<GitProgress>('project:git-progress', listener),
  openLink: (href) => ipcRenderer.invoke('document:open-link', href),
  onDocumentOpened: (listener) => subscribe<DocumentSnapshot>('document:opened', listener),
  onExternalChange: (listener) => subscribe<ExternalChange>('document:external-change', listener),
  onProjectFilesChanged: (listener) => subscribe<ProjectFilesChanged>('project:files-changed', listener),
  onCommand: (listener) => subscribe<AppCommand>('app:command', listener),
  onThemeChanged: (listener) => subscribe<ThemeSnapshot>('theme:changed', listener),
  onWindowCloseRequested: (listener) => subscribe<string[]>('app:request-window-close', listener),
  onSaveBeforeClose: (listener) => {
    const handler = () => listener();
    ipcRenderer.on('app:save-before-close', handler);
    return () => ipcRenderer.removeListener('app:save-before-close', handler);
  },
  onTabTransferIncoming: (listener) => subscribe<ClaimedTabTransfer>('tabs:transfer-incoming', listener),
  onTabDragState: (listener) => subscribe<TabDragState>('tabs:drag-state', listener),
  onTabTransferCompleted: (listener) => subscribe<{ transferId: string; tabId: string }>('tabs:transfer-completed', listener),
  onPreviewMessage: (listener) => subscribe<PreviewMessage>('preview:message', listener),
  onPreviewFindRequested: (listener) => subscribe<string>('preview:open-find', listener),
};

contextBridge.exposeInMainWorld('marktex', api);
