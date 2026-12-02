import type { GitHistorySelection } from '../../protocol/git-history';
import type {
  ApplicationMenuEntry,
  CloseDecision,
  GitRemoteAction,
  ProjectEntryKind,
  ProjectSearchResult,
  PreviewBounds,
} from '../../protocol/desktop-api';
import type { ProjectView } from '../project/project-state.svelte';

import type { WorkingTreeEdit } from '../../core/document/text-edit';
import type { BrowserActions } from '../browser/browser-actions';
import type { TerminalActions } from '../terminal/terminal-actions';
import type { FolderActions } from '../folder/folder-actions';

/** Final shell action contract. Feature implementations own their action types. */
export type AppActions = BrowserActions & TerminalActions & FolderActions & {
  restoreWorkspace(): void;
  openLanguageLocation(path: string, selection?: import('monaco-editor').IRange | import('monaco-editor').IPosition): Promise<void>;
  browserFindOverlay: import('../../protocol/browser-find').BrowserFindOverlayApi;
  locationSuggestions: import('../../protocol/desktop-api').MarkTexApi['locationSuggestions'];
  menuOverlay: import('../../protocol/desktop-api').MarkTexApi['menuOverlay'];
  changeZoom(steps: number, scope: 'app' | 'text' | 'terminal', tabId?: string): void;
  /** The picture viewer of a tab steps to another picture of its folder. The tab stays the same visit: no history entry is added. */
  imageNavigate(tabId: string, path: string): Promise<boolean>;
  newWebTab(input?: string, background?: boolean): void;
  /** `selection`: what to select when the address turns out to be a folder. */
  navigateLocation(groupId: string, input: string, selection?: string[]): Promise<void>;
  showLocationLinkMenu: import('../../protocol/desktop-api').MarkTexApi['showLocationLinkMenu'];
  focusLocationContent(groupId: string): void;
  navigateHistory(id: string, direction: -1 | 1): void;
  focusGroup(id: string): void;
  resizeGroup(id: string, ratio: number): void;
  loadMenu(id: string): Promise<ApplicationMenuEntry[]>;
  executeMenuItem(id: string): void;
  resolveClosePrompt(decision: CloseDecision): void;
  activateTab(id: string): void | Promise<void>;
  pinTab(id: string): void;
  /** Pin a tab to the start of its strip, or release it. `pinTab` only keeps a preview tab open. */
  stickTab(id: string, sticky: boolean): void;
  /** Tab groups of a strip (`core/workspace/tab-clusters.ts`). */
  tabClusters: {
    create(tabId: string): void; add(tabId: string, clusterId: string): void; leave(tabId: string): void;
    ungroup(clusterId: string): void; close(clusterId: string): void; newTab(clusterId: string): void;
    update(clusterId: string, change: { name?: string; color?: import('../../core/workspace/tab-clusters').TabClusterColor; collapsed?: boolean }): void;
    toggle(clusterId: string): void; edit(clusterId: string): void;
  };
  /** Open a tab's context menu at a point in window CSS pixels. */
  showTabMenu(id: string, point: { x: number; y: number }): void;
  closeTab(id: string): void;
  startTabDrag(id: string, event: DragEvent): void;
  endTabDrag(event: DragEvent): void;
  newDocument(): void;
  openDocument(): void;
  toggleProjectSidebar(): void;
  selectProjectView(view: ProjectView): void;
  chooseProjectFolder(): void;
  openProjectFolder(path: string): Promise<void>;
  closeProjectFolder(): Promise<void>;
  refreshRecentProjectFolders(): Promise<void>;
  refreshProjectExplorer(): void;
  collapseProjectExplorer(): void;
  toggleProjectExplorerRoot(): void;
  toggleProjectDirectory(path: string): void;
  openProjectFile(path: string, options?: import('../../core/workspace/editor-groups').EditorOpenOptions): void;
  createProjectEntry(parentPath: string, name: string, kind: ProjectEntryKind): Promise<void>;
  renameProjectEntry(path: string, name: string): Promise<void>;
  moveProjectEntry(path: string, targetDirectory: string): Promise<void>;
  moveProjectEntries(paths: string[], targetDirectory: string): Promise<string[]>;
  explorer: import('../../protocol/explorer').ExplorerApi;
  transferProjectEntries(request: import('../../protocol/explorer').ExplorerTransfer | { kind: 'paste'; target: string; conflict?: import('../../protocol/explorer').ExplorerTransfer['conflict'] }): Promise<void>;
  revealActiveProjectEntry(): Promise<void>;
  openProjectTerminal(path: string): void;
  openProjectFiles(paths: string[]): Promise<void>;
  trashProjectEntry(path: string): Promise<boolean>;
  openProjectSearchResult(result: ProjectSearchResult): void;
  searchProject(query: string): void;
  toggleProjectSearchGroup(path: string): void;
  refreshProjectGit(): void;
  toggleProjectGitGroup(title: string): void;
  reviewGitHistory(selection: GitHistorySelection): void;
  reviewProjectGitChange(path: string, staged: boolean, options?: import('../../core/workspace/editor-groups').EditorOpenOptions): void;
  activateProjectGitDiff(id: string): void;
  closeProjectGitDiff(id: string): void;
  layoutProjectGitDiff(bounds: PreviewBounds | null): void;
  updateProjectGitDiffLine(line: number): void;
  changeProjectGitWorkingTree(text: string, edits?: WorkingTreeEdit[]): void;
  saveProjectGitWorkingTree(): void;
  configureGit(update: Parameters<import('../../protocol/desktop-api').MarkTexApi['configureGit']>[0]): void;
  selectGitRepository(root: string): void;
  initializeProjectGit(): void;
  stageProjectGit(paths: string[]): void;
  unstageProjectGit(paths: string[]): void;
  discardProjectGit(paths: string[]): void;
  commitProjectGit(message: string): void;
  runProjectGitRemote(action: GitRemoteAction): void;
  /** Any Source Control action. Resolves to whether it did what was asked; the view shows how it ended. */
  runProjectGit(request: import('../../protocol/desktop-api').GitRequest): Promise<boolean>;
  /** A follow-up a Git notice offers: another action, a terminal, a web page or a file. */
  runProjectGitStep(step: import('../../protocol/desktop-api').GitStep): void;
  cancelProjectGit(): void;
  dismissProjectGitNotice(): void;
  toggleSurface(): void;
  /**
   * "Save as PDF", the one command behind the address-bar button, File ▸ Save as PDF… and each surface's menu.
   * A document tab: Markdown through its preview, Office files through a print layout. A web tab (by its
   * id, focused or not): the page as it prints, its article in reader mode, or the PDF file it shows.
   */
  saveAsPdf(tabId?: string): void;
  openTable(): void;
  openLink(): void;
  submitTable(): void;
  closeTable(): void;
  submitLink(): void;
  closeLink(): void;
  pickLinkFile(): void;
  toggleToc(): void;
  find(query: string, direction?: 'forward' | 'backward', next?: boolean): void;
  closeFind(): void;
  scrollToHeading(id: string): void;
  keepExternalChange(): void;
  pathsForDroppedFiles(files: File[]): string[];
  reloadLocalDocument(id: string, confirmed?: boolean): Promise<void>;
  reloadExternalChange(): void;
  showRenderError(): void;
  retryPreview(): void;
};
