import type { NotebookApi } from './notebook';
import type { GitGraphReply, GitGraphRequest, GitHistorySelection } from './git-history';
import type { PreviewThemeAssets, PreviewThemeId } from '../core/preview/preview-preferences';
import type { DiskVersion, DocumentSnapshot } from '../core/document/document';
import type { RenderResult } from '../core/preview/preview-state';
import type { ThemeSnapshot } from '../core/theme/theme-state';
import type { PreviewBounds } from './preview-preparation';

export type { DiskVersion, DocumentSnapshot } from '../core/document/document';
/** One piece of a large text file as it is read; `end` says how it was encoded and which file version it is. */
export type LargeTextPiece = { text: string } | { end: { encoding: import('../core/document/text-codec').TextEncoding;
  eol: import('../core/document/text-codec').TextEol; diskVersion: DiskVersion; lines: number } };
export type { PreviewHeading, RenderResult } from '../core/preview/preview-state';
export type { ThemeSnapshot } from '../core/theme/theme-state';

export type SaveResult = {
  canceled: boolean;
  document?: DocumentSnapshot;
};

export type ExternalChange = {
  unavailable?: boolean;
  path: string;
  diskVersion: DiskVersion;
};

export type ExportPdfResult = {
  canceled: boolean;
  path?: string;
};

export type PasteImageResult = {
  canceled: boolean;
  markdown?: string;
  relativePath?: string;
};

export type PickLinkTargetResult = {
  canceled: boolean;
  destination?: string;
  label?: string;
};

/** What the menu of a folder name in the address bar can do with that folder. */
export type LocationLinkCommand = 'open' | 'open-tab' | 'open-side' | 'copy-path';

export type ProjectFolder = { path: string; name: string };

export type ProjectFilesChanged = { root: string; paths?: string[] };

export type ProjectEntry = {
  path: string;
  name: string;
  kind: 'directory' | 'document' | 'file';
};

export type ProjectEntryKind = 'file' | 'directory';

export type ProjectEntryMove = {
  from: string;
  to: string;
};

export type ProjectSearchResponse = { results: ProjectSearchResult[]; limitHit: boolean; skipped: number };

export type ProjectSearchResult = {
  path: string;
  name: string;
  relativePath: string;
  surface: 'viewer' | 'editor';
  line: number;
  column: number;
  lineOccurrence: number;
  ordinal: number;
  preview: string;
};

export type ProjectSearchDocument = {
  path: string;
  text: string;
  surface: 'viewer' | 'editor';
  matches?: Array<Pick<
    ProjectSearchResult,
    'line' | 'column' | 'lineOccurrence' | 'ordinal' | 'preview'
  >>;
};

export type ProjectSearchRequest = {
  query: string;
  documents: ProjectSearchDocument[];
};

/** Responsive native-view geometry owned by the renderer's editor-group layout. */
export type PreviewLayoutGuide = {
  viewport: { width: number; height: number };
  area: PreviewBounds;
  previews: Array<{ tabId: string; bounds: PreviewBounds; group: PreviewBounds }>;
};

export type GitChange = {
  previousPath?: string;
  path: string;
  filePath: string;
  status: string;
  indexStatus: string;
  workingTreeStatus: string;
  staged: boolean;
  unstaged: boolean;
  conflict: boolean;
};

export type GitSnapshot = {
  /** File decorations for every visible repository, independent of SCM selection. */
  decorations?: Array<import('../core/project/git-file-decorations').GitFileDecoration & { path: string }>;
  settings?: import('../core/project/git-settings').GitSettings;
  visibleRoots?: string[];
  parentRepository?: string;
  /** `problem` says in plain words why a repository could not be read, with what to do about it. */
  errors?: Array<{ root: string; command: string; message: string; problem?: GitProblem }>;
  selectedError?: boolean;
  countIncomplete?: boolean;
  statusLimited?: boolean;
  /** Pending SCM resources across the discovered repositories, including partial staging. */
  pendingChanges?: number;
  roots?: string[];
  discoveryLimited?: boolean;
  root?: string;
  repository: boolean;
  branch: string;
  /** HEAD names a branch that has not received its first commit. */
  unborn?: boolean;
  /** HEAD points at a commit instead of a branch; `head` is that commit's short ID. */
  detached?: boolean;
  head?: string;
  upstream: string;
  /** The upstream is configured but its branch no longer exists on the remote. */
  upstreamGone?: boolean;
  ahead: number;
  behind: number;
  /** Names of the configured remotes of the selected repository. */
  remotes?: string[];
  /** The merge, rebase, cherry-pick, revert, patch series or bisect Git is in the middle of. */
  sequence?: GitSequence;
  /** The message Git prepared for the commit that concludes a merge, squash, cherry-pick or revert. */
  preparedMessage?: string;
  changes: GitChange[];
  /** Present on the answer to an action: how it ended, when that is worth saying. */
  outcome?: GitOutcome;
};

export type GitRemoteAction = 'fetch' | 'pull' | 'push' | 'sync';
export type { GitOutcome, GitRequest, GitSequence, GitStep } from '../core/project/git-outcome';
import type { GitOutcome, GitRequest, GitSequence } from '../core/project/git-outcome';
export type GitProblem = Pick<GitOutcome, 'kind' | 'title' | 'detail' | 'steps'>;
/** The latest line of Git's progress meter while an action talks to a remote. */
export type GitProgress = { root: string; text: string };

export type GitDiffHunk = {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
};

export type GitImageVersion = { bytes: Uint8Array; mimeType: string } | { error: string } | null;

/** One version of a file as bytes for a reader (PDF, Office); absent when the version does not exist. */
export type GitFileVersion = { bytes: Uint8Array } | { error: string } | null;
/** What is known about one side of a comparison besides its text. */
export type GitSideNote = {
  /** This version does not exist: the file was added or deleted. */
  missing?: boolean;
  /** Bytes of this version. */
  size?: number;
  /** Why the text is absent (`binary`, `large`, `unreadable`) or was read past the strict
   * decoder of editable documents (`encoding`, `line-endings`, `control`). */
  reason?: 'binary' | 'large' | 'unreadable' | 'encoding' | 'line-endings' | 'control';
  detail?: string;
  /** A submodule: the text is the commit it is at. */
  submodule?: boolean;
};

export type GitDiff = {
  images?: { original: GitImageVersion; modified: GitImageVersion;
    conflict?: { base: GitImageVersion; ours: GitImageVersion; theirs: GitImageVersion } };
  /** Both versions of a file that Setdown has a reader for, shown side by side. */
  documents?: { kind: 'pdf' | 'office'; original: GitFileVersion; modified: GitFileVersion };
  sides?: { original: GitSideNote; modified: GitSideNote };
  conflict?: { base: string | null; ours: string | null; theirs: string | null };
  /** Deleted files and unsupported mutable formats are comparison snapshots. */
  readOnly?: boolean;
  history?: GitHistorySelection;
  path: string;
  filePath: string;
  staged: boolean;
  patch: string;
  originalText: string | null;
  modifiedText: string | null;
  originalLabel: string;
  /** Right-hand side. WORKTREE may be the live ordinary document buffer. */
  modifiedLabel: string;
  hunks: GitDiffHunk[];
};

/**
 * `interrupted`: the hidden page was taken while it was being prepared, so nothing was installed.
 * The content is not at fault; the same request can be made again.
 */
export type GitDiffPreviewResult = RenderResult & { supported: boolean; interrupted?: true };

export type TabStateSummary = {
  revision?: number;
  diskVersion?: DiskVersion;
  name: string;
  path: string;
  dirty: boolean;
  isUntitled: boolean;
};

/** Renderer-owned Git review state retained by the window across a renderer reload. */
export type GitReviewState = TabStateSummary & {
  history?: GitHistorySelection;
  staged: boolean;
  active: boolean;
  mode: 'rendered' | 'source';
  line: number;
};

export type TransferableDocumentTab = {
  navigation?: import('../core/workspace/tab-navigation').TabNavigation;
  kind?: 'document';
  id: string;
  document: DocumentSnapshot;
  text: string;
  revision: number;
  surface: 'viewer' | 'editor' | 'pdf' | 'image' | 'video' | 'office' | 'notebook';
  readingPosition?: import('../core/reading/reading-position').ReadingPosition;
  anchor: {
    sourceLine: number;
    sourceColumn?: number;
    sourceEndLine?: number;
    yRatio: number;
    reason: string;
    confidence: string;
  };
  editorViewState: unknown;
  viewerScrollRatio: number | null;
  /**
   * 이동을 시작한 순간 source 창의 Viewer에 보이던 줄들과 그 화면 비율.
   * 목적지 창의 폭이 다르면 본문이 재배치되므로 픽셀 scroll은 원리상 틀린다.
   * 이 띠의 무게중심으로 맞추면 보던 구간 전체가 같은 자리에 선다.
   */
  viewerBand?: { sourceLine: number; yRatio: number }[];
  /**
   * 목적지 창의 content 크기가 원래 창과 같은가.
   *
   * 같으면 폭도 배율도 그대로이므로 조판 결과가 한 픽셀도 달라지지 않는다.
   * 그때는 위치를 다시 계산하지 않는다. 재계산은 아무리 정확해도 몇 px의
   * 어긋남을 만들고, 그것이 화면이 흔들리는 것으로 보인다.
   */
  previewGeometryUnchanged?: boolean;
  previewUrl: string | null;
  previewRevision: number | null;
  previewTheme: PreviewThemeId | null;
  tocOpen: boolean;
};

export type TransferableTerminalTab = { kind: 'terminal'; id: string; sessionId?: string; title: string; cwd: string; exited: boolean;
  navigation?: import('../core/workspace/tab-navigation').TabNavigation };
export type TransferableFolderTab = { kind: 'folder'; id: string; path: string; view: import('../core/workspace/workspace-state').FolderView;
  navigation?: import('../core/workspace/tab-navigation').TabNavigation };
export type TransferableTab = TransferableDocumentTab | TransferableTerminalTab | TransferableFolderTab | { kind: 'web'; id: string; page: import('./browser').BrowserPage;
  navigation?: import('../core/workspace/tab-navigation').TabNavigation };

export type ClaimedTabTransfer = {
  transferId: string;
  tab: TransferableTab;
};

export type TabDragState = { transferId: string; active: boolean; commitGuide?: boolean; copy?: boolean;
  commitPoint?: { x: number; y: number } };

export type { PreviewBounds } from './preview-preparation';
export type PreviewMessage = { tabId: string; message: Record<string, unknown> };

export type LocationSuggestionsRequest = {
  token: string; bounds: import('./preview-preparation').PreviewBounds;
  rows: Pick<import('./browser').BrowserPlace, 'url' | 'title' | 'bookmarked'>[]; selected: number;
  /** `edit`: the last edit of the panel's own field that the shell has taken in (0: none yet).
   * `pending`: the rows answer an earlier text; those of `draft` are on their way. */
  panel?: { mode: 'address' | 'actions'; location: string; draft: string; edit: number; pending: boolean; actions: Array<{ id: string; label: string; disabled: boolean }> };
};
/** `edit` counts the edits of one panel, so its rows can be told from those of an edit still on its way. */
export type LocationPanelAction = { token: string } & ({ type: 'edit'; value: string; edit: number } | { type: 'submit'; value: string } | { type: 'action'; id: string } | { type: 'dismiss' | 'copy' });
export type LocationSuggestionsContext = LocationSuggestionsRequest & { theme: PreviewThemeId };

export type MenuOverlayContext = { menuId: string; x: number; y: number; theme: PreviewThemeId };
export type ApplicationMenuEntry = {
  id: string;
  label: string;
  accelerator?: string;
  type: 'normal' | 'separator' | 'checkbox' | 'radio' | 'submenu';
  enabled: boolean;
  checked: boolean;
  submenu?: ApplicationMenuEntry[];
};

export type CloseDecision = 'cancel' | 'discard' | 'save';
/** The question asked before unsaved documents are closed. */
export type ClosePromptRequest = { scope: 'tab' | 'window'; names: string[] };
export type ClosePromptContext = ClosePromptRequest & { theme: PreviewThemeId };

export type AppCommand = 'reload-document' | 'image:undo' | 'image:redo' | 'office:undo' | 'office:redo'
  | `explorer:${import('./explorer').ExplorerEditCommand}`
  | 'reader-select-all'
  | 'new-web-tab'
  | 'new-folder-tab'
  | 'new-terminal'
  | 'reopen-web-tab'
  | 'clear-browsing-data'
  | 'web-theme-sites'
  | 'focus-location'
  | 'navigate-back'
  | 'navigate-forward'
  | 'toggle-terminal'
  | 'new-document'
  | 'open-folder'
  | 'save'
  | 'save-as'
  | 'export-pdf'
  | 'print-web-page'
  | 'close-tab'
  | 'next-tab'
  | 'previous-tab'
  | 'open-find'
  | 'escape'
  | 'language-support'
  | 'editor-commands'
  | 'toggle-folder-tools'
  | 'toggle-surface';

export type MarkTexApi = {
  updateMemoryContext?(context: import('./memory').MemoryContext): void;
  onMemoryPressure?(listener: (pressure: import('../core/memory/memory-policy').MemoryPressure) => void): () => void;
  getMemorySnapshot?(): Promise<import('./memory').MemorySnapshot>;
  reclaimMemory?(): Promise<import('./memory').MemorySnapshot>;
  editorTools: import('./editor-tools').EditorToolsApi;
  notebook: NotebookApi;
  renderNotebookMarkdown(path: string, source: string): Promise<{ html: string; baseHref: string }>;
  explorer: import('./explorer').ExplorerApi;
  browser: import('./browser').BrowserApi;
  saveReadingPosition(record: import('../core/reading/reading-position').ReadingRecord): void;
  flushReadingPositions(): void;
  readPdfRange(path: string, begin: number, end: number, version: DiskVersion): Promise<Uint8Array>;
  /** Shows a PDF's menu for the text selected in it (which may be none); resolves with the row chosen, for the rows the reader itself carries out. */
  showPdfMenu(path: string, selection: string): Promise<import('../core/reading/reading-menu').ReadingMenuCommand | null | void>;
  /** The video player's engine and what its page needs from the window (protocol/video.ts). */
  video: import('./video').VideoApi;
  imageEdit: import('./image-edit').ImageEditApi;
  docxEdit: import('./docx-edit').DocxEditApi;
  pptxEdit: import('./pptx-edit').PptxEditApi;
  readImageBytes(path: string, version: DiskVersion): Promise<Uint8Array>;
  /** A picture in the folder of `open`, a picture this window shows: its bytes as they are now, with their version. */
  readSiblingImage(open: string, sibling: string): Promise<{ bytes: Uint8Array; diskVersion: DiskVersion }>;
  /**
   * Put an open picture on the clipboard as the viewer shows it: its pixels, and the file as well while it is
   * not turned or flipped. 'needs-pixels': main cannot decode the format; call again with the viewer's own PNG.
   */
  copyImage(path: string, view: import('../core/image/image-orientation').Orientation, png?: Uint8Array): Promise<'copied' | 'needs-pixels'>;
  /**
   * Show the picture viewer's context menu at a point in this window (CSS pixels), above live web pages.
   * Resolves with the chosen command; Copy Path has then already written `path`.
   */
  showImageMenu(context: import('../core/image/image-menu').ImageMenuContext, path: string,
    point: { x: number; y: number }): Promise<import('../core/image/image-menu').ImageMenuCommand | null>;
  /** Take the window full screen for the picture viewer, or give it back. Resolves with the mode now in force. */
  setImageFullScreen(on: boolean): Promise<boolean>;
  /** The window left full screen by other means while the viewer had it. */
  onImageFullScreenLeft(listener: () => void): () => void;
  readOfficeBytes(path: string, version: DiskVersion): Promise<Uint8Array>;
  mediaUrl(path: string): string;
  terminal: import('./terminal').TerminalApi;
  language: import('./language').LanguageApi;
  setTabZoom(percent: number, tabId: string): Promise<number | undefined>;
  getZoom(): Promise<import('../core/zoom').ZoomSnapshot>;
  changeZoom(steps: number, scope: 'app' | 'text' | 'terminal', tabId?: string): void;
  initializeTabZoom(id: string, file: string): Promise<import('../core/zoom').ZoomSnapshot | undefined>;
  /** `programs`: what each tab shows now (ZoomProgram); a tab keeps a zoom for each program. */
  setZoomTabs(ids: string[], active: string | null, documents?: Record<string, string>, programs?: Record<string, string>): void;
  onZoomChanged(listener: (zoom: import('../core/zoom').ZoomSnapshot) => void): () => void;
  initialTheme: ThemeSnapshot;
  getDocument(): Promise<DocumentSnapshot | null>;
  newDocument(): Promise<DocumentSnapshot | null>;
  openDocument(): Promise<DocumentSnapshot | null>;
  /** Read an address-bar file location without activating or replacing a document.
   * `content: false` leaves the text of a large file unread: the snapshot only describes it. */
  readDocumentLocation(location: string, content?: boolean): Promise<DocumentSnapshot>;
  droppedPathKind(path: string): Promise<'file' | 'directory'>;
  activateDocument(document: DocumentSnapshot, text: string, revision: number): Promise<DocumentSnapshot>;
  updateTabState(tabs: TabStateSummary[]): void;
  getGitReviewState(): Promise<GitReviewState | null>;
  updateGitReviewState(review: GitReviewState | null): void;
  setNativeTabDrag(transferId: string | null): void;
  setNativeTabDragGuide(guide: import('./tab-drag').TabDragGuide): void;
  onNativeTabDrag(listener: (event: import('./tab-drag').NativeTabDrag) => void): () => void;
  registerTabTransfer(transferId: string, tab: TransferableTab): void;
  claimTabTransfer(transferId: string): Promise<ClaimedTabTransfer | null>;
  completeTabTransfer(transferId: string): void;
  cancelTabTransfer(transferId: string): void;
  updateTabDragTarget(transferId: string, accepted: boolean, inside?: boolean, retainGuide?: boolean): void;
  detachTabToWindow(transferId: string, x: number, y: number, withinSource?: boolean, dropEffect?: string, release?: { x: number; y: number }): void;
  /** Move a tab to a new window without a drag; it then follows the ordinary transfer acknowledgment. */
  moveTabToWindow(transferId: string, tab: TransferableTab): void;
  /**
   * Show a tab's context menu at a point in this window (CSS pixels). Resolves with the chosen
   * command; the copy commands have then already written `copy` to the clipboard.
   */
  showTabMenu(context: import('../core/workspace/tab-menu').TabMenuContext, copy: { path: string; relative: string },
    point: { x: number; y: number }): Promise<import('../core/workspace/tab-menu').TabMenuCommand | null>;
  /**
   * Show a folder tab's context menu at a point in this window (CSS pixels), above live web pages.
   * Resolves with the chosen command; Copy Path and Copy Folder Path have then already written `copy`.
   */
  showFolderMenu(context: import('../core/files/folder-menu').FolderMenuContext, copy: { paths: string; folder: string },
    point: { x: number; y: number }): Promise<import('../core/files/folder-menu').FolderMenuCommand | null>;
  /**
   * Show the menu of a folder name in the address bar at a point in this window (CSS pixels).
   * Resolves with the chosen command; Copy Path has then already written `path`.
   */
  /** `own`: the menu of the location's own name, which is Copy Path alone. */
  showLocationLinkMenu(path: string, point: { x: number; y: number }, own?: boolean): Promise<LocationLinkCommand | null>;
  adoptTabTransfer(transferId: string): Promise<boolean>;
  releaseTabTransferSource(transferId: string): void;
  createPreview(tabId: string): void;
  /**
   * 조판하고 그 결과를 Preview에 설치한다.
   *
   * 예전에는 렌더러가 조판을 요청해 결과를 받고, 그것을 다시 메인으로 돌려
   * 보내 설치했다. 프로세스 경계를 여섯 번 넘었고 렌더러는 중계만 했다.
   */
  preparePreview(
    tabId: string,
    text: string,
    revision: number,
    documentPath: string,
    themeId: PreviewThemeId,
  ): Promise<RenderResult>;
  setBackgroundPreviews(previews: Array<{ tabId: string; bounds: PreviewBounds }>): void;
  showPreview(
    tabId: string | null,
    bounds: PreviewBounds | null,
    backgrounds?: Array<{ tabId: string; bounds: PreviewBounds }>,
    layout?: PreviewLayoutGuide,
  ): void;
  /**
   * 지금 보이는 Preview를 PNG data URL로 얻는다. DOM overlay가 native view
   * 위에 그려질 수 없으므로, overlay가 열린 동안 이 정지 화면으로 갈음한다.
   */
  capturePreview(tabId: string): Promise<string | null>;
  sendPreviewCommand(tabId: string, message: Record<string, unknown>): void;
  destroyPreview(tabId: string): void;
  getTheme(): Promise<ThemeSnapshot>;
  getApplicationMenu(menuId: string): Promise<ApplicationMenuEntry[]>;
  browserFindOverlay: import('./browser-find').BrowserFindOverlayApi;
  locationSuggestions: {
    show(request: LocationSuggestionsRequest): Promise<void>;
    hide(token: string): void;
    /** Cancel a blurred address edit unless its native suggestion view owns focus. */
    blur(token: string): Promise<boolean>;
    context(): Promise<LocationSuggestionsContext>;
    choose(token: string, index: number): void;
    panelAction(action: LocationPanelAction): void;
    onPanelAction(listener: (action: LocationPanelAction) => void): () => void;
    onShow(listener: (context: LocationSuggestionsContext) => void): () => void;
    onChoice(listener: (choice: { token: string; url: string }) => void): () => void;
    onHidden(listener: (token: string) => void): () => void;
  };
  menuOverlay: {
    open(menuId: string, position: { x: number; y: number }): Promise<boolean>;
    context(): Promise<MenuOverlayContext>;
    entries(menuId: string): Promise<ApplicationMenuEntry[]>;
    execute(itemId: string): void;
    close(): void;
    onShow(listener: (context: MenuOverlayContext) => void): () => void;
    onClosed(listener: () => void): () => void;
  };
  closePromptOverlay: {
    /** Asks in a layer above a live web page, which goes on playing. Resolves with the choice,
     * or with null where no web page is showing: the shell then asks in its own dialog. */
    ask(request: ClosePromptRequest): Promise<CloseDecision | null>;
    context(): Promise<ClosePromptContext | undefined>;
    decide(decision: CloseDecision): void;
    onShow(listener: (context: ClosePromptContext) => void): () => void;
  };
  executeApplicationMenuItem(itemId: string): void;
  getPreviewThemeAssets(themeId: PreviewThemeId): Promise<PreviewThemeAssets>;
  closeEmptyWindow(): void;
  updateText(text: string, revision: number): void;
  getAutoSave(): Promise<boolean>;
  onAutoSaveChanged(listener: (enabled: boolean) => void): () => void;
  getMarkdownWordWrap(): Promise<boolean>;
  onMarkdownWordWrapChanged(listener: (enabled: boolean) => void): () => void;
  saveDocument(text: string, revision: number, auto?: boolean): Promise<SaveResult>;
  saveDocumentAs(text: string, revision: number): Promise<SaveResult>;
  saveTabDocument(document: DocumentSnapshot, text: string, revision: number, auto?: boolean): Promise<SaveResult>;
  discardDocument(document: DocumentSnapshot): Promise<void>;
  /** A text file past the size held as one string (`core/document/text-codec.ts`). A snapshot of one
   * has `large` set and no text: the text is read and saved here, piece by piece. */
  largeText: {
    open(path: string): Promise<{ id: string; bytes: number }>;
    read(id: string): Promise<LargeTextPiece>;
    close(id: string): void;
    /** Starts a save and answers with its id. Dialogs and the overwrite check run before the first piece is taken. */
    save(request: { document: DocumentSnapshot; revision: number; auto?: boolean; saveAs?: boolean }): Promise<string>;
    /** `false`: the save has ended without taking this piece; `finish` tells how. */
    write(id: string, text: string): Promise<boolean>;
    /** Ends the text, or with `failure` abandons the save, and answers with its outcome. */
    finish(id: string, failure?: string): Promise<SaveResult>;
  };
  resolveWindowClose(decision: CloseDecision): void;
  finishWindowClose(saved: boolean): void;
  reloadDocument(): Promise<DocumentSnapshot | null>;
  exportPdf(text: string, revision: number, documentPath: string): Promise<ExportPdfResult>;
  /** Saves an open Office document (Word, workbook, slides, Hangul) as a PDF at a path the person chooses. */
  exportOfficePdf(path: string, version: DiskVersion): Promise<ExportPdfResult>;
  pasteClipboardImage(): Promise<PasteImageResult>;
  pickLinkTarget(documentPath: string): Promise<PickLinkTargetResult>;
  pathForFile(file: File): string;
  /** Folder tabs and the in-app path picker (app windows only). */
  files: import('./files').FilesApi;
  chooseProjectFolder(): Promise<ProjectFolder | null>;
  getProjectFolder(): Promise<ProjectFolder | null>;
  getRecentProjectFolders(): Promise<ProjectFolder[]>;
  closeProjectFolder(): Promise<void>;
  restoreProjectFolder(path: string): Promise<ProjectFolder | null>;
  readProjectDirectory(directoryPath: string): Promise<ProjectEntry[]>;
  createProjectEntry(parentPath: string, name: string, kind: ProjectEntryKind): Promise<ProjectEntry>;
  renameProjectEntry(entryPath: string, name: string): Promise<ProjectEntryMove>;
  moveProjectEntry(entryPath: string, targetDirectory: string): Promise<ProjectEntryMove>;
  moveProjectEntries(entryPaths: string[], targetDirectory: string): Promise<{ moves: ProjectEntryMove[]; error?: string }>;
  trashProjectEntry(entryPath: string): Promise<void>;
  openProjectFile(filePath: string): Promise<DocumentSnapshot | null>;
  searchProject(request: ProjectSearchRequest): Promise<ProjectSearchResponse>;
  configureGit(update: { settings?: Partial<import('../core/project/git-settings').GitSettings>; visibleRoots?: string[] }): Promise<GitSnapshot>;
  selectGitRepository(root: string): Promise<GitSnapshot>;
  getGitStatus(): Promise<GitSnapshot>;
  requestGitGraph(request: GitGraphRequest): Promise<GitGraphReply>;
  cancelGitGraph(id: string): void;
  getGitHistoryDiff(selection: GitHistorySelection): Promise<GitDiff>;
  getGitDiff(filePath: string, staged: boolean): Promise<GitDiff>;
  prepareGitDiffPreview(
    tabId: string,
    diff: GitDiff,
    themeId: PreviewThemeId,
  ): Promise<GitDiffPreviewResult>;
  initializeGit(): Promise<GitSnapshot>;
  stageGit(paths: string[]): Promise<GitSnapshot>;
  unstageGit(paths: string[]): Promise<GitSnapshot>;
  discardGit(paths: string[]): Promise<GitSnapshot>;
  commitGit(message: string): Promise<GitSnapshot>;
  runGitRemote(action: GitRemoteAction): Promise<GitSnapshot>;
  /** Every Source Control action. A failure Git reports arrives as `outcome`, with the fresh status beside it. */
  runGit(request: GitRequest): Promise<GitSnapshot>;
  /** Stops the Git action this window is running, if any. */
  cancelGit(): void;
  onGitProgress(listener: (progress: GitProgress) => void): () => void;
  openLink(href: string): Promise<void>;
  onDocumentOpened(listener: (document: DocumentSnapshot) => void): () => void;
  onExternalChange(listener: (change: ExternalChange) => void): () => void;
  onProjectFilesChanged(listener: (event: ProjectFilesChanged) => void): () => void;
  onCommand(listener: (command: AppCommand) => void): () => void;
  onThemeChanged(listener: (theme: ThemeSnapshot) => void): () => void;
  onWindowCloseRequested(listener: (names: string[]) => void): () => void;
  onSaveBeforeClose(listener: () => void): () => void;
  onTabTransferIncoming(listener: (transfer: ClaimedTabTransfer) => void): () => void;
  onTabDragState(listener: (state: TabDragState) => void): () => void;
  onTabTransferCompleted(listener: (transfer: { transferId: string; tabId: string }) => void): () => void;
  onPreviewMessage(listener: (payload: PreviewMessage) => void): () => void;
  onPreviewFindRequested(listener: (tabId: string) => void): () => void;
};
