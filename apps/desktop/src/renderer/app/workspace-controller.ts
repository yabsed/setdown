import { visibleTabs } from '../../core/workspace/tab-clusters';
import { fileLocation } from '../../core/document/file-location';
import { parentFolder } from '../../core/files/folder-presentation';
import { imageSessions } from '../image/image-edit-sessions';
import { copyShownImage, panShownImage, stepImageZoom } from '../image/image-viewer-state.svelte';
import { UPRIGHT } from '../../core/image/image-orientation';
import { docxSessions } from '../docx/docx-sessions';
import { pptxSessions } from '../pptx/pptx-sessions';
import { officeEditSessions } from '../office-edit/office-editors';
import { DocumentSessions } from '../workspace/document-sessions';
import { startTyping, startWith } from '../terminal/terminal-start';
import { notebookContent, notebookViews } from '../notebook/document-content';
import { createBrowserActions } from '../browser/browser-actions';
import { createBrowserRuntime } from '../browser/browser-runtime';
import { browser } from '../browser/browser-state.svelte';
import { createGroupRuntime } from '../workspace/groups/group-runtime';
import { ReadingPositionController } from '../reading/reading-position-controller';
import { terminalOwnsInput } from '../terminal/terminal-state.svelte';
import { GOLDEN_TOP_RATIO, type ViewportAnchor } from '../../core/preview/viewport-anchor';
import { normalizePreviewTheme } from '../../core/preview/preview-preferences';
import { hasMarkdownPreview } from '../../core/document/document-capabilities';
import { isFileLocation } from '../../core/document/file-location';
import { localPagePath, localPageURL } from '../../core/browser/browser-url';
import { isMarkdownDocument, isNotebookDocument } from '../../core/document/document-profile';
import { createTabSession, isDocumentTab, WorkspaceState } from '../../core/workspace/workspace-state';
import type { ThemeSnapshot } from '../../protocol/desktop-api';
import { mount, tick } from 'svelte';
import App from '../App.svelte';
import { MonacoEditor } from '../adapters/monaco-editor';
import { SurfaceController } from '../workspace/surface-controller';
import { ClosePromptController } from '../workspace/close-prompt-controller';
import { installWorkspaceEvents } from './workspace-events';
import { createEditorInsertions } from '../editor/editor-insertions';
import { installEditorImagePaste } from '../editor/editor-image-paste';
import { workingTreeMarkdownEditor } from '../editor/markdown-editor-port';
import type { MarkdownEditingTarget } from '../editor/markdown-editing-target';
import type { DesktopPort } from '../ports/desktop-port';
import { ProjectController } from '../project/project-controller';
import { project } from '../project/project-state.svelte';
import { installFolderDrop } from '../project/folder-drop';
import { sameDiskVersion } from '../../core/document/document';
import { PreviewSession } from '../reader/preview-session';
import { PreviewLayoutCoordinator } from '../reader/preview-layout-coordinator';
import { ReaderController } from '../reader/reader-controller';
import { createTabDrag } from '../workspace/tabs/tab-drag';
import { createTabMenu } from '../workspace/tabs/tab-menu';
import { applyShellTheme } from '../theme';
import { restorePanelWidths } from '../shell/panel-resize';
import { rememberOutlineOpen } from '../shell/layout-session';
import { view } from '../workspace/workspace-view.svelte';
import type { AppActions } from '../ports/ui-actions';
import { DocumentActions } from '../workspace/document-actions';
import { AutoSaveController } from '../workspace/auto-save';
import { setMarkdownWordWrap } from '../editor/markdown-word-wrap';
import { TabController } from '../workspace/tab-controller';
import { installWorkspaceTools } from './editor-tools-controller';
import { openEditorCommands, editorToolsNow, runEditorCommand } from '../editor/tools/tools-runtime';
import { createFolderOperations } from '../folder/folder-actions';
import { createPickerController } from '../folder/picker-controller';
import { installFileCommandTarget } from '../files/file-command-target';
import { installTabFileCopy } from '../files/tab-file-copy';

const EMPTY_ANCHOR: ViewportAnchor = {
  sourceLine: 1, yRatio: GOLDEN_TOP_RATIO, reason: 'empty-document', confidence: 'fallback',
};

/** Renderer composition root. Document capabilities gate Markdown-only actions. */
export function startWorkspace(desktop: DesktopPort) {
  const layouts = new PreviewLayoutCoordinator(desktop);
  const initialTheme: ThemeSnapshot = {
    id: normalizePreviewTheme(desktop.initialTheme.id), revision: Math.max(0, desktop.initialTheme.revision),
  };
  applyShellTheme(initialTheme.id);
  let projectOpenRequest = 0;
  let fileMutation: Promise<unknown> = Promise.resolve();
  const saveDocument = (saveAs = false) => {
    const result = fileMutation.then(() => documents.save(saveAs));
    fileMutation = result.catch(() => {}); return result;
  };
  /** One queue for saves and Explorer/folder-tab file changes; auto save pauses during each. */
  const runFileMutation = <T,>(operation: () => Promise<T>): Promise<T> => {
    const result = fileMutation.then(async () => {
      const release = await autoSave.hold();
      try { return await operation(); } finally { release(); }
    });
    fileMutation = result.catch(() => {}); return result;
  };
  const folderFiles = createFolderOperations({ desktop, runMutation: runFileMutation,
    relocatePath: (from, to) => tabs.relocatePath(from, to), prepareRemove: path => tabs.prepareRemove(path), commitRemove: path => tabs.commitRemove(path) });
  const actions: AppActions = {
    restoreWorkspace: () => { void runEditorCommand('setdown.session.restore').catch(error => window.alert(String(error))); },
    openLanguageLocation: async (path, selection) => {
        // Notebook diagnostics own their cell selection. Activate their existing
        // content owner without treating the .ipynb JSON as an editable LSP file.
        if (isNotebookDocument(path)) {
          const notebook = workspace.documents.find(tab => tab.document.path === path && !tab.document.isUntitled);
          if (notebook) await tabs.activate(notebook.id);
          return;
        }
        const origin = workspace.activeId, revision = workspace.activeContent?.revision, group = workspace.groups.focusedId;
        const caret = JSON.stringify(editor.editor?.getSelections());
        editorToolsNow()?.rememberJump();
        const tab = await tabs.prepareLanguageDocument(path, group);
        if (workspace.activeId !== origin || workspace.activeContent?.revision !== revision || JSON.stringify(editor.editor?.getSelections()) !== caret) return;
        await tabs.activate(tab.id);
        await surfaces.enterEditor();
        if (selection && editor.editor) {
          if ('startLineNumber' in selection) { editor.editor.setSelection(selection); editor.editor.revealRangeInCenter(selection); }
          else { editor.editor.setPosition(selection); editor.editor.revealPositionInCenter(selection); }
          editor.editor.focus();
        }
      },
    // A picture viewer zooms from the scale its picture is seen at, which for a fitted picture is not the tab's zoom.
    changeZoom: (steps, scope, tabId) => { if (scope !== 'text' || !stepImageZoom(tabId, steps)) desktop.changeZoom(steps, scope, tabId); },
    imageNavigate: (tabId, path) => tabs.navigateLocation(tabId, fileLocation(path), undefined, undefined, true),
    focusLocationContent: groupId => {
      const id = workspace.groups.groups.find(group => group.id === groupId)?.activeId;
      const tab = id ? workspace.find(id) : null;
      if (!tab || groupId !== workspace.groups.focusedId) return;
      if (tab.kind === 'web' && browser.readers[tab.id]) {
        document.querySelector<HTMLElement>(`[data-reader-tab="${tab.id}"]`)?.focus(); return;
      }
      if (tab.kind === 'web' && !browser.readers[tab.id]) { void desktop.browser.command(tab.id, 'focus'); return; }
      if (isDocumentTab(tab) && tab.surface === 'editor') { editor.editor?.focus(); return; }
      if (isDocumentTab(tab) && tab.document.kind === 'image') { document.querySelector<HTMLElement>(`[data-media-tab="${tab.id}"] .image-viewport`)?.focus({ preventScroll: true }); return; }
      if (tab.kind === 'terminal') { window.dispatchEvent(new CustomEvent('setdown:focus-terminal', { detail: tab.id })); return; }
      if (isDocumentTab(tab) && tab.surface === 'viewer' && hasMarkdownPreview(tab.document)) reader.send(tab.id, { command: 'marktex:focus-preview' });
      else document.querySelector<HTMLElement>(`.editor-group[data-group-id="${groupId}"] .inputarea, .editor-group[data-group-id="${groupId}"] .xterm-helper-textarea`)?.focus();
    },
    newTerminal: groupId => { projectOpenRequest++; projects.deactivateGitDiff(); void tabs.openTerminal('', groupId); },
    newFolderTab: groupId => {
      projectOpenRequest++; projects.deactivateGitDiff();
      void (async () => tabs.openFolder(project.folder?.path ?? await desktop.files.home(), { groupId, reuse: false }))()
        .catch(error => { browser.error = String(error); });
    },
    openFolder: async (path, options = {}) => {
      projectOpenRequest++; projects.deactivateGitDiff();
      const location = await desktop.files.resolve(path);
      if (location.kind !== 'folder') throw Error(`No folder exists at ${path}.`);
      let groupId = options.groupId ?? workspace.groups.focusedId;
      if (options.side) groupId = workspace.groups.side(groupId).id;
      await tabs.openFolder(location.path, { groupId, selection: options.selection, reuse: !options.newTab });
    },
    folderNavigate: async (tabId, path, selection) => {
      if (workspace.activeId !== tabId) await tabs.activate(tabId);
      projects.deactivateGitDiff();
      await tabs.navigateLocation(tabId, fileLocation(path), undefined, selection);
    },
    folderSelected: (tabId, paths) => tabs.folderSelected(tabId, paths),
    folderViewChanged: (tabId, update) => tabs.folderViewChanged(tabId, update),
    folderOpenEntries: async (tabId, entries, options = {}) => {
      const groupId = workspace.groups.owner(tabId)?.id ?? workspace.groups.focusedId;
      for (const entry of entries) {
        if (entry.kind === 'directory') { if (!options.external) await tabs.openFolder(entry.path, { groupId, reuse: false }); continue; }
        if (options.external || entry.kind === 'file') { await desktop.files.open(entry.path); continue; }
        projectOpenRequest++; projects.deactivateGitDiff();
        const snapshot = await desktop.readDocumentLocation(fileLocation(entry.path));
        await tabs.show(snapshot, 'viewer', 'document', undefined, { groupId, pinned: true, side: options.side });
      }
    },
    folderOpenTerminal: path => { projects.deactivateGitDiff(); void tabs.openTerminal(path); },
    folderOpenWorkspace: path => projects.openFolderPath(path),
    folderFiles,
    completePath: prefix => desktop.files.complete(prefix, 8),
    pickerAccept: (tabId, paths) => picker.accept(tabId, paths),
    pickerCancel: tabId => picker.cancel(tabId),
    openTerminalSession: id => { projects.deactivateGitDiff(); void tabs.openTerminalSession(id).catch(error => { browser.error = String(error); }); },
    closeTerminalSession: id => { void tabs.closeTerminalSession(id); },
    terminalChanged: (id, info) => tabs.terminalChanged(id, info),
    newWebTab: (input, background) => { projects.deactivateGitDiff(); void tabs.openWeb(input, background).catch(error => { browser.error = String(error); }); },
    navigateLocation: async (groupId, input, selection) => {
      const target = workspace.groups.groups.find(group => group.id === groupId);
      const id = target?.activeId;
      const previous = id ? workspace.find(id) : null;
      if (id && previous?.kind === 'folder' && previous.picker) {
        // A file chooser stays until it is answered or closed. A path moves it within the
        // filesystem; a web address or search opens beside it, as in any other tab.
        if (!isFileLocation(input)) {
          if (workspace.activeId !== id) await tabs.activate(id);
          await tabs.openWeb(input);
          return;
        }
        const location = await desktop.files.resolve(input);
        if (location.kind === 'missing') throw Error(`No file or folder exists at ${location.path}.`);
        await tabs.navigateLocation(id, fileLocation(location.kind === 'folder' ? location.path : parentFolder(location.path)), undefined,
          location.kind === 'file' ? [location.path] : selection);
        return;
      }
      if (id && workspace.activeId !== id) await tabs.activate(id);
      projects.deactivateGitDiff();
      if (previous?.kind === 'diff') {
        if (isFileLocation(input)) {
          const location = await desktop.files.resolve(input);
          if (location.kind === 'folder') await tabs.openFolder(location.path, { groupId, selection });
          else await tabs.show(await desktop.readDocumentLocation(location.path), 'viewer', 'document', undefined, { groupId, pinned: true });
        } else await tabs.openWeb(input);
        return;
      }
      if (id) {
        if (await tabs.navigateLocation(id, input, undefined, selection) && previous && isDocumentTab(previous)
          && workspace.find(id) !== previous) projects.closeWorkingTreeReviews(previous.document.path);
      } else if (isFileLocation(input)) {
        const location = await desktop.files.resolve(input);
        if (location.kind === 'folder') await tabs.openFolder(location.path, { groupId, selection });
        else await tabs.show(await desktop.readDocumentLocation(location.path));
      } else await tabs.openWeb(input);
    },
    navigateHistory: (id, direction) => {
      void (async () => {
        const previous = workspace.find(id);
        if (!previous) return;
        if (workspace.activeId !== id) await tabs.activate(id);
        projects.deactivateGitDiff();
        if (await tabs.navigateHistory(id, direction) && isDocumentTab(previous) && workspace.find(id) !== previous) {
          projects.closeWorkingTreeReviews(previous.document.path);
        }
      })().catch(error => { browser.error = String(error); });
    },
    ...createBrowserActions({
      api: desktop.browser,
      tab: id => workspace.find(id), activeId: () => workspace.activeId,
      navigateHistory: (id, direction) => actions.navigateHistory(id, direction),
      sync: () => browsers?.sync(true),
    }),
    focusGroup: (id) => {
      projectOpenRequest++;
      const group = workspace.groups.groups.find(group => group.id === id);
      if (group?.activeId) { projects.deactivateGitDiff(); void tabs.activate(group.activeId); }
    },
    resizeGroup: (id, ratio) => { workspace.groups.resize(id, ratio); tabs.render(); },
    menuOverlay: desktop.menuOverlay,
    browserFindOverlay: desktop.browserFindOverlay,
    locationSuggestions: desktop.locationSuggestions,
    showLocationLinkMenu: (path, point, own) => desktop.showLocationLinkMenu(path, point, own),
    loadMenu: (id) => desktop.getApplicationMenu(id),
    executeMenuItem: (id) => desktop.executeApplicationMenuItem(id),
    resolveClosePrompt: (decision) => closePrompt.resolve(decision),
    activateTab: (id) => { projectOpenRequest++; projects.deactivateGitDiff(); return tabs.activate(id); },
    pinTab: (id) => tabs.pin(id),
    stickTab: (id, sticky) => tabs.stick(id, sticky),
    tabClusters: {
      create: id => void tabs.clusters.create(id), add: (id, cluster) => tabs.clusters.add(id, cluster), leave: id => tabs.clusters.leave(id),
      ungroup: id => tabs.clusters.ungroup(id), update: (id, change) => tabs.clusters.update(id, change), toggle: id => tabs.clusters.toggle(id),
      edit: id => tabs.clusters.edit(id), close: id => void tabs.clusters.close(id),
      newTab: id => void tabs.clusters.newTab(id).catch(error => { browser.error = String(error); }),
    },
    showTabMenu: (id, point) => void tabMenu.show(id, point),
    closeTab: (id) => void closeDocumentTab(id),
    startTabDrag: (id, event) => tabDrag.start(id, event),
    endTabDrag: (event) => tabDrag.end(event),
    newDocument: () => { projects.deactivateGitDiff(); void documents.create(); },
    // A canceled dialog or decoding failure must not hide the current reader.
    openDocument: () => void documents.open(),
    toggleProjectSidebar: () => projects.toggle(),
    selectProjectView: (target) => projects.select(target),
    chooseProjectFolder: () => void projects.chooseFolder(),
    openProjectFolder: path => projects.openFolderPath(path),
    closeProjectFolder: () => projects.closeFolder(),
    refreshRecentProjectFolders: () => projects.recentFolders(),
    refreshProjectExplorer: () => void projects.refreshExplorer(),
    collapseProjectExplorer: () => projects.collapseExplorer(),
    toggleProjectExplorerRoot: () => projects.toggleExplorerRoot(),
    toggleProjectDirectory: (path) => void projects.toggleDirectory(path),
    openProjectFile: (path, options) => void projects.openFile(path, options),
    createProjectEntry: (parent, name, kind) => projects.createEntry(parent, name, kind),
    renameProjectEntry: (path, name) => projects.renameEntry(path, name),
    moveProjectEntry: (path, target) => projects.moveEntry(path, target),
    moveProjectEntries: (paths, target) => projects.moveEntries(paths, target),
    explorer: desktop.explorer,
    transferProjectEntries: request => projects.transferEntries(request),
    revealActiveProjectEntry: async () => {
      const active = workspace.active;
      if (active && isDocumentTab(active)) await projects.revealEntry(active.document.path);
    },
    openProjectTerminal: path => { projects.deactivateGitDiff(); void tabs.openTerminal(path); },
    openProjectFiles: async paths => { for (const path of paths) await projects.openFile(path, { pinned: true }); },
    trashProjectEntry: (path) => projects.trashEntry(path),
    openProjectSearchResult: (result) => void projects.openSearchResult(result),
    searchProject: (query) => projects.search(query),
    toggleProjectSearchGroup: (path) => projects.toggleSearchGroup(path),
    refreshProjectGit: () => void projects.refreshGit(),
    toggleProjectGitGroup: (title) => projects.toggleGitGroup(title),
    reviewGitHistory: (selection) => void projects.reviewGitHistory(selection),
    reviewProjectGitChange: (path, staged, options) => void projects.reviewGitChange(path, staged, options),
    activateProjectGitDiff: (id) => projects.activateGitDiff(id),
    closeProjectGitDiff: (id) => projects.closeGitDiff(id),
    layoutProjectGitDiff: (bounds) => projects.layoutGitDiff(bounds),
    updateProjectGitDiffLine: (line) => projects.updateGitDiffLine(line),
    changeProjectGitWorkingTree: (text, edits) => projects.changeGitWorkingTree(text, edits),
    saveProjectGitWorkingTree: () => void saveDocument(),
    configureGit: update => void projects.configureGit(update),
    selectGitRepository: root => void projects.selectGitRepository(root),
    initializeProjectGit: () => void projects.initializeGit(),
    stageProjectGit: (paths) => void stageProjectChanges(paths),
    unstageProjectGit: (paths) => void projects.unstageGit(paths),
    discardProjectGit: (paths) => void projects.discardGit(paths),
    commitProjectGit: (message) => void projects.commitGit(message),
    runProjectGitRemote: (action) => void projects.runGitRemote(action),
    runProjectGit: (request) => request.operation === 'stage' && !request.resolved ? stageProjectChanges(request.paths) : projects.runGit(request),
    runProjectGitStep: (step) => void runGitStep(step),
    cancelProjectGit: () => projects.cancelGit(),
    dismissProjectGitNotice: () => projects.dismissGitNotice(),
    toggleSurface: () => {
      if (project.gitDiffActive && project.gitDiff) projects.toggleGitDiffMode(); else surfaces.toggle();
    },
    saveAsPdf: (tabId) => {
      // Without a tab named (the menu), the command is for what the window shows: nothing while a Git review covers the tab.
      const tab = tabId ? workspace.find(tabId) : project.gitDiffActive ? null : workspace.active;
      if (tab?.kind === 'web') void saveWebPdf(tab.id);
      else if (tab && !project.gitDiffActive && tab.id === workspace.activeId) void documents.exportPdf();
    },
    openTable: () => insertions.openTable(), openLink: () => insertions.openLink(),
    submitTable: () => insertions.submitTable(), closeTable: () => insertions.closeTable(),
    submitLink: () => insertions.submitLink(), closeLink: () => insertions.closeLink(),
    pickLinkFile: () => void insertions.pickLinkFile(), toggleToc,
    find: (query, direction, next) => reader.find(query, direction, next),
    closeFind: () => reader.closeFind(false, true), scrollToHeading,
    keepExternalChange: () => documents.keepExternalChange(),
    reloadExternalChange: () => { if (workspace.activeId) void actions.reloadLocalDocument(workspace.activeId); },
    pathsForDroppedFiles: files => files.map(file => desktop.pathForFile(file)).filter(Boolean),
    reloadLocalDocument: async (id, confirmed = false) => {
      const tab = workspace.find(id);
      if (tab?.kind === 'diff') { await projects.refreshGit(); return; }
      if (tab?.kind === 'folder') { tabs.refreshFolder(id); return; }
      if (!tab || !isDocumentTab(tab) || tab.document.isUntitled) return;
      if (tabs.dirty(tab) && (!confirmed || view.reloadPrompt?.revision !== tab.revision || view.reloadPrompt?.path !== tab.document.path)) {
        view.reloadPrompt = { id, name: tab.document.name, revision: tab.revision, path: tab.document.path }; return;
      }
      view.reloadPrompt = null;
      const release = await autoSave.hold();
      try { await tabs.reloadDocumentPaths([tab.document.path]); } finally { release(); }
    },
    showRenderError: () => void surfaces.enterEditor(),
    retryPreview: () => void preview.retry(),
  };
  mount(App, { target: document.querySelector<HTMLDivElement>('#app')!, props: { actions, terminalApi: desktop.terminal, desktop,
    mediaPosition: (id: string, position: import('../../core/reading/reading-position').ReadingPosition) => { const tab = workspace.find(id); if (tab && isDocumentTab(tab) && workspace.groups.groups.some(group => group.activeId === id) && !(workspace.activeId === id && project.gitDiffActive)) positions.remember(tab, position); } } });
  const shell = document.querySelector<HTMLElement>('.shell')!;
  restorePanelWidths(shell);
  const previewFrames = document.querySelector<HTMLElement>('.preview-frames')!;
  const editorHost = document.querySelector<HTMLElement>('.editor-host')!;
  const workspace = new WorkspaceState();
  const active = () => workspace.activeDocument;
  const session = createTabSession(() => workspace.active, EMPTY_ANCHOR);
  const closePrompt = new ClosePromptController(desktop.closePromptOverlay ? request => desktop.closePromptOverlay.ask({ scope: request.scope, names: [...request.names] }) : undefined);
  let surfaces: SurfaceController;
  let tabs: TabController;
  let autoSave: AutoSaveController;
  let positions: ReadingPositionController;
  let projects: ProjectController;
  let projectContextChanged = () => {};
  let groups: ReturnType<typeof createGroupRuntime> | undefined;
  let browsers: ReturnType<typeof createBrowserRuntime> | undefined;
  const syncGroupLayout = () => { groups?.sync(); projects?.syncReviews(); browsers?.sync(true); };
  const reader = new ReaderController({ desktop: layouts.port('documents'), shell, frames: previewFrames, get tabs() { return workspace.documents; }, active,
    activeId: () => workspace.activeId, initialTheme, focusedGroup: () => workspace.groups.focusedId,
    syncBackgrounds: () => groups?.backgrounds() ?? [],
    layoutGuide: (previews) => groups?.layoutGuide(previews),
    applyProductTheme: (themeId) => { applyShellTheme(themeId); editor.setTheme(themeId); },
    edit: (anchor) => void surfaces.enterEditor(anchor), anchorChanged: () => { surfaces.publishAnchor(); positions?.schedule(); } });
  const preview = new PreviewSession({ desktop, get tabs() { return workspace.documents; }, active,
    activeId: () => workspace.activeId, text: () => tabs.currentText(), lineCount: () => tabs.lineCount(), reader });
  const editor: MonacoEditor = new MonacoEditor({ host: editorHost, tabs: () => workspace.documents, active,
    releaseDocuments: () => documentSessions.releaseAll(),
    unloaded: content => void tabs.reloadDocumentPaths([content.document.path]),
    contents: () => workspace.contents,
    viewIds: content => workspace.tabs.filter(tab => 'documentId' in tab && tab.documentId === (content.documentId ?? content.id)).map(tab => tab.id),
    content: tab => workspace.documentStore.get(tab.documentId ?? tab.id) ?? tab,
    pythonCells: async (path, source) => {
      try { const file = await desktop.notebook.pythonCells(path, source); if (file) await projects.openFile(file, { pinned: true }); }
      catch (error) { window.alert(String(error)); }
    },
    language: { port: desktop.language,
      prepare: async path => { const tab = await tabs.prepareLanguageDocument(path); return { tab, model: editor.modelFor(tab) }; },
      open: actions.openLanguageLocation,
      // A program a tool knows how to start (a test, a binary) runs in a new terminal of this window.
      // The terminal's own surface starts the shell and types the line (`terminal-start.ts`).
      runProgram: async (commandLine, cwd) => {
        const id = crypto.randomUUID();
        startWith(id, commandLine);
        await tabs.openTerminal(cwd ?? '', undefined, id);
      },
      openLink: href => desktop.openLink(href),
      // What a tool wrote for reading opens beside the code, as a document of its own. The
      // keyboard goes with it: the group it opened in is the active one, and keys typed while
      // looking at the answer must not land in the code beside it.
      openAnswer: async file => { await projects.openFile(file, { pinned: true, side: true }); actions.focusLocationContent(workspace.groups.focusedId); } },
    theme: () => reader.themeId, status: (status) => shell.dataset.editorRuntime = status,
    viewChanged: () => positions?.schedule(),
    focusTab: (id) => actions.activateTab(id),
    changed: (tab, text) => tabs.editorChanged(tab, text), scrolled: () => surfaces.editorScrolled(),
    escape: () => void surfaces.enterViewer(), insertLink: () => insertions.openLink(), insertTable: () => insertions.openTable() });
  workspace.documentStore.onRelease(record => editor.disposeDocument(record.id));
  const documentSessions = new DocumentSessions(editor, [notebookContent, imageSessions, docxSessions, pptxSessions], desktop);
  imageSessions.configure(desktop.imageEdit, () => workspace.documents, () => tabs?.updateChrome());
  imageSessions.saveFromToolbar = (id, saveAs) => {
    const tab = workspace.documents.find(t => t.id === id);
    if (!tab) return Promise.resolve();
    const task = fileMutation.then(async () => {
      try {
        const result = await documentSessions.save(tab, saveAs);
        if (result.document && !result.canceled) { await tabs.acceptSaved(tab, result.document); await projects.documentSaved(result.document); }
      } catch (error) { imageSessions.fail(id, error); }
    });
    fileMutation = task.catch(() => {}); return task;
  };
  // The Word and presentation engines and their fonts load with the first .docx or .pptx tab, never at startup.
  docxSessions.configure({ read: desktop.docxEdit.open, save: desktop.docxEdit.save, fonts: desktop.docxEdit.fonts, runtime: () => import('../docx/docx-runtime'),
    tabs: () => workspace.documents, changed: () => tabs?.updateChrome() });
  pptxSessions.configure({ read: desktop.pptxEdit.open, save: desktop.pptxEdit.save, fonts: desktop.pptxEdit.fonts, runtime: () => import('../pptx/pptx-runtime'),
    tabs: () => workspace.documents, changed: () => tabs?.updateChrome() });
  for (const sessions of officeEditSessions) sessions.saveFromToolbar = (id, saveAs) => {
    const tab = workspace.documents.find(t => t.id === id);
    if (!tab) return Promise.resolve();
    const task = fileMutation.then(async () => {
      try {
        const result = await documentSessions.save(tab, saveAs);
        if (result.document && !result.canceled) { await tabs.acceptSaved(tab, result.document); await projects.documentSaved(result.document); }
      } catch (error) { sessions.fail(id, error); }
    });
    fileMutation = task.catch(() => {}); return task;
  };
  surfaces = new SurfaceController({ workspace, session, shell, editor, reader, preview,
    changed: () => { projectContextChanged(); positions?.schedule(); } });
  positions = new ReadingPositionController({ desktop, editor, active, suspended: () => project.gitDiffActive });
  tabs = new TabController({ documents: documentSessions,
    publishDocuments: () => { view.notebookTabs = notebookViews(workspace, (tab, refresh) => {
      if (refresh) tabs.updateChrome();
      autoSave.schedule(workspace.content(tab));
    }); },
    desktop, workspace, session, shell, editor, reader, preview, surfaces,
    shouldFocusWeb: () => !document.activeElement?.matches('.location-bar input')
      && !document.querySelector('.location-bar[data-location-panel]'),
    capturePosition: (tab) => positions.capture(tab),
    reviewZoomId: () => null,
    shouldSchedulePreview: () => !project.gitDiffActive,
    copyReview: (id, group, direction) => projects.copyReview(id, group, direction),
    activateReview: id => projects.activateGitDiff(id), closeReview: (id, confirmed) => projects.closeGitDiff(id, confirmed),
    confirmClose: (names) => closePrompt.request('tab', names), workspaceChanged: () => projectContextChanged(), groupsChanged: syncGroupLayout,
    autoSave: { schedule: (tab) => autoSave.schedule(workspace.documentStore.get(tab.documentId ?? tab.id) ?? tab), cancel: (tabId) => autoSave.cancel(tabId) },
    pickerClosing: (tabId, requestId) => picker.closing(tabId, requestId) });
  const picker = createPickerController({ desktop, workspace, tabs, projectFolder: () => project.folder?.path ?? null });
  const stopFileCommands = installFileCommandTarget(desktop.explorer, () => project.open && project.visible);
  /**
   * The file or folder itself goes on the clipboard, as from a folder tab: wherever it is on the filesystem.
   * A picture open in a tab takes its pixels along, so the same copy also pastes into a document or a chat.
   * Where main cannot decode the format, or cannot read the file, the file alone goes, as it always did.
   */
  const copyFile = async (path: string): Promise<unknown> => {
    const picture = workspace.documents.some(tab => tab.document.kind === 'image' && !tab.document.isUntitled && tab.document.path === path);
    if (picture && await desktop.copyImage(path, UPRIGHT).catch(() => 'needs-pixels' as const) === 'copied') return;
    return desktop.files.setClipboard([path], false);
  };
  /** Copy in a tab with nothing selected. A picture goes as its viewer shows it, turned if it was turned; any other file as itself. */
  const copyShown = (path: string): Promise<unknown> => {
    const tab = workspace.active;
    return (tab && isDocumentTab(tab) && tab.document.kind === 'image' && tab.document.path === path ? copyShownImage(tab.id) : null) ?? copyFile(path);
  };
  const stopTabFileCopy = installTabFileCopy({ tab: () => project.gitDiffActive ? null : workspace.active, copy: copyShown,
    failed: error => { browser.error = String(error); } });
  /** Folders requested by the launch arguments, a second instance or another application's "Show in folder". */
  const showRequestedFolder = (request: import('../../protocol/files').FolderOpenRequest) => {
    void actions.openFolder(request.path, { selection: request.selection }).then(() => {
      if (request.properties && request.selection?.[0]) window.dispatchEvent(new CustomEvent('setdown:folder-properties', { detail: request.selection[0] }));
    }).catch(error => { browser.error = String(error); });
  };
  const stopFolderRequests = desktop.files.onOpenRequest(showRequestedFolder);
  window.addEventListener('beforeunload', () => { picker.dispose(); stopFileCommands(); stopTabFileCopy(); stopFolderRequests(); }, { once: true });
  groups = createGroupRuntime({ workspace, desktop, editor, reader, changed: () => tabs.render(), layoutChanged: syncGroupLayout, activate: id => actions.activateTab(id) });
  browsers = createBrowserRuntime(workspace, desktop, tabs, actions.activateTab, actions.navigateHistory,
    id => actions.browserReaderEnter(id), () => {
      // A download that starts while the side panel is closed opens its Downloads list. An open panel
      // stays on what the user is reading; there the Browser icon counts the download.
      if (project.visible && project.open) return;
      browser.clearingData = false; browser.downloadsRequested = true; projects.select('browser');
    });
  /** Open shell menus/dialogs own Escape first (they close on it); reader
   * entry is the last stop for an unconsumed Esc. */
  const popupOwnsEscape = () => [...document.querySelectorAll('[role="menu"], [role="listbox"], [role="alertdialog"], dialog[open]')]
    .some(element => !element.closest('[data-folder-list]') && element.getClientRects().length > 0);
  const sidebarOwnsEscape = (target = document.activeElement) => target instanceof Element
    && !!target.closest('.explorer-tree, .explorer-root, .explorer-filter, .project-context-menu, .project-confirm, .folder-picker, .language-support, .folder-surface');
  const tabDrag = createTabDrag({ desktop, shell, tabs: workspace.tabs, groups: workspace.groups,
    dragging: (active) => groups?.drag(active),
    openFile: async (path, placement) => {
      const request = ++projectOpenRequest;
      const opened = await desktop.openProjectFile(path);
      if (!opened || request !== projectOpenRequest) return;
      projects.deactivateGitDiff(); await tabs.show(opened, 'viewer', 'document', placement);
    },
    activeId: () => workspace.activeId,
    activate: (id) => { projects.deactivateGitDiff(); void tabs.activate(id); },
    copy: (id, target) => { void tabs.copyToGroup(id, target.groupId, target.direction); },
    move: (id, target) => { void tabs.moveToGroup(id, target); },
    serialize: tabs.transferable, render: tabs.render,
    install: (transfer, placement) => tabs.installTransferred(transfer, placement) });
  const tabMenu = createTabMenu({ desktop, workspace, tabs, root: () => project.folder?.path ?? null, copyFile,
    revealInFolder: (path, groupId) => actions.openFolder(parentFolder(path), { selection: [path], groupId }),
    revealInExplorer: async path => {
      if (!(project.visible && project.open && project.activeView === 'explorer')) projects.select('explorer');
      await projects.revealEntry(path); await tick();
      [...document.querySelectorAll<HTMLElement>('.explorer-row')].find(row => row.dataset.path === path)?.scrollIntoView({ block: 'nearest' });
    },
    moveToWindow: id => tabDrag.moveToWindow(id),
    failed: error => { browser.error = String(error); } });
  autoSave = new AutoSaveController({ desktop, get tabs() { return workspace.contents; }, activeId: () => workspace.activeContent?.id ?? null,
    text: tabs.text, dirty: tabs.dirty, beforeSave: tab => documentSessions.beforeSave(tab, 2), acceptSaved: tabs.acceptSaved,
    saveLarge: tab => documentSessions.save(tab, false, true),
    saved: document => { tabs.updateChrome(); return projects.documentSaved(document); },
    failed: (tab, message) => { view.documentNotices[tab.document.path] = { message }; tabs.updateChrome(); } });
  const documents = new DocumentActions({ desktop, get tabs() { return workspace.contents; }, active: () => workspace.activeContent, text: tabs.text, dirty: tabs.dirty,
    preview, saveTab: documentSessions.save, beforeSave: tab => documentSessions.beforeSave(tab), installModel: tabs.installModel, acceptSaved: tabs.acceptSaved,
    show: (document, surface) => { projectOpenRequest++; projects.deactivateGitDiff(); return tabs.show(document, surface); },
    reload: tabs.reload, saved: (document) => projects.documentSaved(document),
    renderTabs: tabs.render, updateChrome: tabs.updateChrome, autoSave });
  projects = new ProjectController({ desktop,
    reviewWorkspace: { workspace, layouts, empty: () => { editor.clear(); surfaces.set('empty'); tabs.updateChrome(); }, convertToFile: id => tabs.convertReviewToFile(id),
      activate: id => tabs.activate(id), render: () => tabs.render(),
      confirmRelease: async content => {
        if (!documentSessions.dirty(content)) return true;
        const revision = content.revision;
        const decision = await closePrompt.request('tab', [content.document.name]);
        if (decision === 'cancel') return false;
        if (decision === 'discard') return content.revision === revision;
        await documentSessions.beforeSave(content);
        const saved = await documentSessions.save(content);
        if (saved.canceled || !saved.document) return false;
        await tabs.acceptSaved(content, saved.document);
        return !documentSessions.dirty(content);
      },
    },
    searchDocuments: (query) => workspace.documents.filter((tab) => !tab.document.kind && !tab.document.large).map((tab) => ({ path: tab.document.path, text: tabs.text(tab),
      surface: tab.surface === 'viewer' ? 'viewer' : 'editor', matches: tab.surface === 'editor' ? editor.projectMatches(tab, query.trim()) : undefined })),
    showDocument: async (path, options) => {
      options = { ...options, groupId: options?.groupId ?? workspace.groups.focusedId };
      const request = ++projectOpenRequest;
      const documentSnapshot = await desktop.readDocumentLocation(fileLocation(path));
      if (!documentSnapshot || request !== projectOpenRequest) return false;
      projects.deactivateGitDiff();
      await tabs.show(documentSnapshot, 'viewer', 'document', undefined, options);
      return request === projectOpenRequest;
    },
    openWorkingTree: async (path) => {
      const request = ++projectOpenRequest;
      const documentSnapshot = await desktop.readDocumentLocation(fileLocation(path));
      if (!documentSnapshot || request !== projectOpenRequest) return false;
      await tabs.show(documentSnapshot, 'viewer', 'review');
      return request === projectOpenRequest;
    },
    activateWorkingTree: tabs.activateWorkingTreePath, workingTreeBuffer: tabs.documentBuffer,
    workingTreeChanged: tabs.acceptWorkingTreeBuffer, reloadDocuments: tabs.reloadDocumentPaths,
    pathMoved: tabs.relocatePath, prepareRemove: tabs.prepareRemove, commitRemove: tabs.commitRemove,
    runMutation: runFileMutation,
    reviewChanged: (open, activeReview) => {
      shell.dataset.gitDiff = String(open);
      reader.setSuspended(activeReview); browsers?.sync();
      if (activeReview) preview.cancelSchedule();
    },
    highlight: (query, target) => {
      const editing = workspace.active?.surface === 'editor';
      const currentTarget = target?.surface === (editing ? 'editor' : 'viewer') ? target : undefined;
      reader.projectSearch(editing ? '' : query, editing ? undefined : currentTarget);
      editor.projectSearch(editing ? query : '', editing ? currentTarget : undefined);
    },
    resized: reader.syncView, folderChanged: root => editor.setLanguageRoot(root),
  });
  projectContextChanged = projects.contextChanged;
  const openDroppedPaths = async (paths: string[]) => {
    const failures: string[] = [];
    for (const path of [...new Set(paths)]) {
      try {
        if (await desktop.droppedPathKind(path) === 'directory') await projects.openFolderPath(path);
        else { const snapshot = await desktop.readDocumentLocation(fileLocation(path)); await tabs.show(snapshot, undefined, 'document', undefined, { pinned: true }); }
      } catch (error) { failures.push(`${path}: ${String(error)}`); }
    }
    if (failures.length) window.alert(`Could not open dropped files.\n${failures.join('\n')}`);
  };
  installFolderDrop(shell, desktop, paths => void openDroppedPaths(paths));
  void projects.restore();
  const editorContext = { desktop, host: shell,
    target: (): MarkdownEditingTarget | null => {
      const document = workspace.activeContent?.document;
      if (!document || !hasMarkdownPreview(document)) return null;
      if (project.gitDiffActive) {
        const target = workingTreeMarkdownEditor.read();
        return target && target.filePath === document.path ? { ...target, document } : null;
      }
      if (session.surface !== 'editor' || !workspace.activeId || !editor.editor || !editor.api || !editor.model) return null;
      return { identity: `document:${workspace.activeId}`, document, editor: editor.editor, monaco: editor.api, model: editor.model };
    },
  };
  const insertions = createEditorInsertions({ ...editorContext, save: () => saveDocument() });
  const removeImagePaste = installEditorImagePaste(editorContext);
  void desktop.getAutoSave().then((enabled) => autoSave.setEnabled(enabled));
  const unsubscribeAutoSave = desktop.onAutoSaveChanged((enabled) => autoSave.setEnabled(enabled));
  void desktop.getMarkdownWordWrap().then(setMarkdownWordWrap);
  const unsubscribeMarkdownWordWrap = desktop.onMarkdownWordWrapChanged(setMarkdownWordWrap);
  window.addEventListener('beforeunload', () => { positions.flush(); insertions.dispose(); removeImagePaste(); unsubscribeAutoSave(); unsubscribeMarkdownWordWrap(); editor.disposeWorkspace(); }, { once: true });
  /** A web tab written as a PDF. The button of that tab is busy until the file is there, as for a document. */
  async function saveWebPdf(id: string) {
    if (view.pdfExports[id]) return;
    view.pdfExports[id] = true;
    try {
      if (browser.readers[id]) await desktop.browser.readerExport(id, 'pdf'); else await desktop.browser.command(id, 'save-pdf');
    } catch (error) { browser.error = String(error); }
    finally { delete view.pdfExports[id]; }
  }
  function toggleToc() {
    const tab = workspace.activeDocument;
    if (!tab || !hasMarkdownPreview(tab.document)) return;
    tab.tocOpen = !tab.tocOpen;
    rememberOutlineOpen(tab.tocOpen);
    reader.syncUi(); reader.syncView();
    if (tab.tocOpen) reader.send(tab.id, { command: 'marktex:collect-headings' });
  }
  function scrollToHeading(id: string) {
    if (workspace.activeId && hasMarkdownPreview(session.document)) reader.send(workspace.activeId, { command: 'marktex:scroll-to-heading', id });
  }
  let stagingChanges = false;
  async function stageProjectChanges(paths: string[]): Promise<boolean> {
    if (stagingChanges) return false;
    stagingChanges = true;
    try { return await documents.savePaths(paths) && await projects.runGit({ operation: 'stage', paths }); }
    finally { stagingChanges = false; }
  }
  /** What a Git notice offers besides another Git action: a terminal in the repository, a web page, a file. */
  async function runGitStep(step: import('../../protocol/desktop-api').GitStep) {
    const root = project.git?.root ?? project.folder?.path ?? '';
    if ('request' in step) { await actions.runProjectGit(step.request); return; }
    if ('terminal' in step) {
      const id = crypto.randomUUID();
      // A command that still needs an argument, such as the address of a remote, is typed and left unfinished.
      if (step.terminal.endsWith(' ')) startTyping(id, step.terminal); else if (step.terminal) startWith(id, step.terminal);
      projects.deactivateGitDiff();
      await tabs.openTerminal(root, undefined, id);
      return;
    }
    if ('url' in step) { actions.newWebTab(step.url); return; }
    if ('file' in step) {
      // Git names its configuration files relative to the repository, or by their full path.
      const path = /^(?:[A-Za-z]:[\\/]|\/)/.test(step.file) ? step.file : `${root}/${step.file}`;
      if (!await projects.openFile(path, { pinned: true })) project.error = `Could not open ${path}.`;
    }
  }
  async function closeDocumentTab(id: string) {
    await tabs.close(id);
  }
  /** Ctrl/Cmd+W. Like VS Code, it steps over a pinned tab to the next ordinary one instead of closing it. */
  function closeActiveTab() {
    const id = workspace.activeId;
    if (!id) return;
    if (!workspace.groups.isSticky(id)) { void closeDocumentTab(id); return; }
    const loose = [workspace.groups.focused, ...workspace.groups.groups].flatMap(group => group.tabs.slice(group.sticky))[0];
    if (loose) void actions.activateTab(loose);
  }
  function cycleTab(direction: -1 | 1) {
    // A tab hidden in a folded tab group is stepped over, as in Firefox (`advanceSelectedTab` over visible tabs).
    const ids = visibleTabs(workspace.groups.focused);
    if (ids.length < 2) return;
    const current = Math.max(0, ids.indexOf(workspace.activeId ?? ''));
    actions.activateTab(ids[(current + direction + ids.length) % ids.length]);
  }

  const renderedReview = () => !!project.gitDiff && isMarkdownDocument(project.gitDiff.filePath);
  installWorkspaceTools({ desktop, workspace, tabs, surfaces, editor, projects, save: saveDocument });
  const stopMemory = desktop.onMemoryPressure?.(pressure => tabs.reclaimMedia(pressure));
  window.addEventListener('beforeunload', () => stopMemory?.(), { once: true });
  installWorkspaceEvents(desktop, {
    previewMessage: (payload) => {
      if (payload.message.type === 'marktex:discarded') {
        if (!projects.previewMessage(payload)) tabs.previewDiscarded(payload.tabId,
          typeof payload.message.failure === 'string' ? payload.message.failure : undefined, payload.message.retry !== false);
        return;
      }
      // A visible preview took the keyboard, as a web page does in browser-runtime.ts.
      if (payload.message.type === 'marktex:focus') window.dispatchEvent(new Event('setdown:content-focused'));
      if (payload.message.type === 'marktex:focus' && payload.tabId !== workspace.activeId
        && workspace.groups.groups.some(group => group.activeId === payload.tabId)) {
        actions.activateTab(payload.tabId); return;
      }
      if (payload.message.type === 'marktex:reader-export') {
        void (async () => { await tabs.activate(payload.tabId); if (workspace.activeId === payload.tabId && !project.gitDiffActive) await documents.exportPdf(); })(); return;
      }
      if (payload.message.type === 'marktex:folder-drop' && typeof payload.message.path === 'string') {
        const paths = Array.isArray(payload.message.paths) ? payload.message.paths.filter((path): path is string => typeof path === 'string') : [payload.message.path];
        // Files dragged out of this window's Explorer or a folder tab open as documents in the group they were dropped on.
        // Only files from outside take the other path, where a dropped folder becomes the project folder.
        if (!tabDrag.openOwnFiles(paths, payload.tabId)) void openDroppedPaths(paths);
        return;
      }
      if (projects.previewMessage(payload)) return;
      preview.receive(payload); reader.handleMessage(payload);
    },
    // The preview that asks holds the keyboard. Main has given the keyboard to this document for the
    // search field, so the request is never dropped because another group was the active one.
    previewFindRequested: (tabId) => {
      void (async () => {
        if (tabId !== workspace.activeId && workspace.groups.groups.some(group => group.activeId === tabId)) await actions.activateTab(tabId);
        if (tabId === workspace.activeId && session.surface === 'viewer') reader.openFind();
      })();
    },
    documentOpened: (opened) => { projectOpenRequest++; projects.deactivateGitDiff(); void tabs.show(opened); },
    externalChange: change => {
      const target = workspace.contents.find(tab => tab.document.path === change.path);
      if (!target) return;
      if (!change.unavailable && sameDiskVersion(change.diskVersion, target.document.diskVersion)) return;
      if (change.unavailable || tabs.dirty(target)) {
        view.documentNotices[change.path] = { unavailable: change.unavailable, diskVersion: change.diskVersion,
          message: change.unavailable ? 'This file was deleted or is no longer accessible. Your open content is preserved.' : 'This file was changed by another application. Your edits are preserved.' };
        tabs.updateChrome();
      } else void tabs.refreshDocumentPaths([change.path]);
    },
    projectFilesChanged: (event) => projects.filesChanged(event.root, event.paths),
    themeChanged: (snapshot) => { void reader.applyTheme(snapshot); void projects.applyTheme(snapshot.id); },
    windowCloseRequested: (names) => {
      void closePrompt.request('window', names).then((decision) => desktop.resolveWindowClose(decision));
    },
    command: (command) => {
      if (document.querySelector('[role="alertdialog"]')) {
        if (command === 'escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        return;
      }
      if (command === 'escape' && shell.classList.contains('is-folder-drop-target')) {
        shell.classList.remove('is-folder-drop-target'); return;
      }
      if (command === 'reload-document') { if (workspace.activeId) void actions.reloadLocalDocument(workspace.activeId); return; }
      if (command === 'escape' && document.querySelector('dialog.editor-tool-dialog[open]')) {
        document.querySelector('dialog.editor-tool-dialog[open]')?.dispatchEvent(new Event('cancel', { cancelable: true })); return;
      }
      if (command === 'editor-commands') { void openEditorCommands(); return; }
      if (command === 'escape' && sidebarOwnsEscape()) return;
      if (command.startsWith('explorer:')) {
        window.dispatchEvent(new CustomEvent('setdown:explorer-command', { detail: command.slice('explorer:'.length) })); return;
      }
      if (command === 'language-support') { window.dispatchEvent(new Event('setdown:language-support')); return; }
      if (command === 'web-theme-sites') { window.dispatchEvent(new Event('setdown:web-theme-sites')); return; }
      if (command === 'new-web-tab') { actions.newWebTab(); return; }
      if (command === 'new-folder-tab') { actions.newFolderTab(); return; }
      if (command === 'clear-browsing-data') {
        if (!(project.visible && project.open && project.activeView === 'browser')) projects.select('browser');
        browser.clearingData = true; return;
      }
      if (command === 'reopen-web-tab') { void desktop.browser.reopen().catch(error => { browser.error = String(error); }); return; }
      if (command === 'reader-select-all') {
        // Address/search fields retain their own Select All even while a Reader
        // is the active tab. Menu clicks otherwise select that tab's article.
        if (document.activeElement?.matches('input, textarea, [contenteditable="true"]')) document.execCommand('selectAll');
        else if (workspace.active?.kind === 'web' && browser.readers[workspace.active.id] && !project.gitDiffActive)
          window.dispatchEvent(new CustomEvent('setdown:reader-select-all', { detail: workspace.active.id }));
        return;
      }
      if (command === 'focus-location') { window.dispatchEvent(new Event('setdown:focus-location')); return; }
      if (command === 'new-terminal') { actions.newTerminal(); return; }
      if ((command === 'navigate-back' || command === 'navigate-forward') && workspace.activeId && !project.gitDiffActive) {
        actions.navigateHistory(workspace.activeId, command === 'navigate-back' ? -1 : 1); return;
      }
      if (workspace.active?.kind === 'web' && !project.gitDiffActive) {
        if (command === 'escape' && browser.findId === workspace.active.id) {
          actions.browserFind(workspace.active.id, ''); browser.findId = null;
          if (browser.readers[workspace.active.id]) window.dispatchEvent(new CustomEvent('setdown:reader-focus', { detail: workspace.active.id }));
          else actions.browserCommand(workspace.active.id, 'focus');
          return;
        }
        if (command === 'escape' && !popupOwnsEscape()) { actions.browserReaderEnter(workspace.active.id); return; }
        if (command === 'open-find') { window.dispatchEvent(new Event('setdown:browser-find')); return; }
        if (command === 'export-pdf') { actions.saveAsPdf(workspace.active.id); return; }
        if (command === 'save' || command === 'save-as') { actions.browserCommand(workspace.active.id, 'save'); return; }
        if (command === 'print-web-page') { actions.browserCommand(workspace.active.id, 'print'); return; }
        if (command === 'toggle-surface') {
          // A page file shown as a page returns to its source in the editor, in the same tab.
          const id = workspace.active.id, page = workspace.active.page, file = localPagePath(page.url);
          if (file) void tabs.navigateLocation(id, fileLocation(file)).catch(error => { browser.error = String(error); });
          // Any other page switches to its reader and back, as the button before zoom does: the same key as a document's switch.
          else if (browser.readers[id]) actions.browserReaderExit(id, browser.readerPositions[id]);
          else if (!page.pdf && page.url.startsWith('http')) actions.browserReaderEnter(id);
          return;
        }
      }
      if (command === 'image:undo' || command === 'image:redo') {
        if (document.activeElement?.matches('input, textarea, [contenteditable="true"]')) document.execCommand(command.slice(6));
        else if (active()) { if (command === 'image:undo') imageSessions.undo(active()!.id); else imageSessions.redo(active()!.id); }
        return;
      }
      if (command === 'office:undo' || command === 'office:redo') {
        // Inputs keep their own history; the pages are the engine's, whose undo stack is not Chromium's.
        // The presentation engine takes typing through a textarea inside its stage: that one is the engine's too.
        if (document.activeElement?.matches('input, textarea') && !document.activeElement.closest('[data-office-pages]')) document.execCommand(command.slice(7));
        else if (active()) for (const sessions of officeEditSessions) sessions.history(active()!.id, command === 'office:undo' ? 'undo' : 'redo');
        return;
      }
      if (command === 'open-find' && workspace.active?.kind === 'folder' && !project.gitDiffActive) {
        window.dispatchEvent(new Event('setdown:folder-find')); return;
      }
      if (command === 'open-find' && workspace.active?.kind === 'terminal' && !project.gitDiffActive) {
        window.dispatchEvent(new Event('setdown:terminal-find')); return;
      }
      if (command === 'toggle-terminal') { projects.select('terminal'); return; }
      if (command === 'escape' && terminalOwnsInput()) return;
      if (command === 'escape' && insertions.dismissOnEscape('native')) return;
      if (command === 'new-document') { projects.deactivateGitDiff(); void documents.create(); }
      if (command === 'open-folder') void projects.chooseFolder();
      if (command === 'save' && (!project.gitDiffActive || (!project.gitDiff?.staged && !project.gitDiff?.history))) void saveDocument();
      if (command === 'save-as' && (!project.gitDiffActive || (!project.gitDiff?.staged && !project.gitDiff?.history))) void saveDocument(true);
      if (command === 'export-pdf') actions.saveAsPdf();
      if (command === 'close-tab') {
        if (project.gitDiffActive && !workspace.groups.isSticky(workspace.activeId ?? '')) projects.closeGitDiff(); else closeActiveTab();
      }
      if (command === 'next-tab') cycleTab(1);
      if (command === 'previous-tab') cycleTab(-1);
      if (command === 'open-find' && !project.gitDiffActive) {
        if (session.surface === 'notebook') window.dispatchEvent(new Event('setdown:notebook-find'));
        else if (session.surface === 'pdf') window.dispatchEvent(new Event('setdown:pdf-find'));
        else if (session.surface === 'office') window.dispatchEvent(new Event('setdown:office-find'));
        else if (session.surface === 'editor') editor.find(); else reader.openFind();
      }
      if (command === 'escape' && project.gitDiffActive) {
        if (renderedReview() && project.gitDiffMode === 'source') projects.showRenderedGitDiff();
      } else if (command === 'escape' && session.surface === 'editor' && hasMarkdownPreview(session.document)) {
        void surfaces.enterViewer();
      }
      if (command === 'toggle-folder-tools') projects.toggle();
      if (command === 'toggle-surface') {
        // The viewer of an HTML file is the page itself, in a web tab that takes the document's place
        // (`view-page:file:///…`); the same command there returns to the source.
        const tab = workspace.active, page = tab && isDocumentTab(tab) && !project.gitDiffActive ? localPageURL(tab.document.path) : null;
        if (project.gitDiffActive && project.gitDiff) projects.toggleGitDiffMode();
        else if (tab && page) void tabs.navigateLocation(tab.id, page).catch(error => { browser.error = String(error); });
        else surfaces.toggle();
      }
    },
    saveBeforeClose: () => void fileMutation.then(() => documents.saveAll()),
    transferIncoming: (transfer) => { projects.deactivateGitDiff(); void tabs.installTransferred(transfer); },
    transferCompleted: ({ transferId, tabId }) => {
      tabDrag.reset(); void tabs.removeTransferred(tabId).finally(() => desktop.releaseTabTransferSource(transferId));
    },
    keydown: (event) => {
      if (event.target instanceof Element && event.target.closest('dialog.editor-tool-dialog')) return;
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'p') {
        event.preventDefault(); event.stopImmediatePropagation(); void openEditorCommands(); return;
      }
      if (event.key === 'Escape' && sidebarOwnsEscape(event.target instanceof Element ? event.target : null)) return;
      if (!event.isComposing && event.altKey && !event.ctrlKey && !event.metaKey && !terminalOwnsInput(event.target)
        && ['ArrowLeft', 'ArrowRight'].includes(event.key) && !project.gitDiffActive && workspace.activeId) {
        event.preventDefault();
        // A picture wider than its view is scrolled by these keys, as in gThumb; any other tab goes through its history.
        if (!panShownImage(workspace.activeId, event.key === 'ArrowLeft' ? -1 : 1, event.shiftKey)) actions.navigateHistory(workspace.activeId, event.key === 'ArrowLeft' ? -1 : 1);
        return;
      }
      if (!event.isComposing && (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 't') {
        event.preventDefault();
        if (event.shiftKey) void desktop.browser.reopen().catch(error => { browser.error = String(error); }); else actions.newWebTab();
        return;
      }
      // The page hears these keys itself while it has the keyboard; here the shell has it (a reader, a PDF, the address bar).
      if (workspace.active?.kind === 'web' && !project.gitDiffActive && !event.isComposing && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey
        && ['p', 'u'].includes(event.key.toLowerCase())) {
        event.preventDefault(); actions.browserCommand(workspace.active.id, event.key.toLowerCase() === 'p' ? 'print' : 'view-source'); return;
      }
      if (workspace.active?.kind === 'web' && !project.gitDiffActive && (event.ctrlKey || event.metaKey) && ['f', 's'].includes(event.key.toLowerCase())) {
        event.preventDefault();
        if (event.key.toLowerCase() === 'f') window.dispatchEvent(new Event('setdown:browser-find'));
        else actions.browserCommand(workspace.active.id, 'save');
        return;
      }
      if (event.ctrlKey && !event.altKey && !event.shiftKey && event.code === 'Backquote') {
        event.preventDefault(); projects.select('terminal'); return;
      }
      if (terminalOwnsInput(event.target)) return;
      // Shadow-DOM inputs and graph navigation own Escape/Find themselves.
      if (event.composedPath().some((node) => node instanceof HTMLElement && node.localName === 'web-git-graph')) return;
      if ((session.surface === 'pdf' || session.surface === 'office') && !project.gitDiffActive && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault(); window.dispatchEvent(new Event(`setdown:${session.surface}-find`)); return;
      }
      if (event.key === 'Escape' && insertions.dismissOnEscape('dom')) {
        event.preventDefault(); event.stopImmediatePropagation(); return;
      }
      if (event.key.toLowerCase() === 's' && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
        event.preventDefault(); event.stopPropagation();
        if (!project.gitDiffActive || (!project.gitDiff?.staged && !project.gitDiff?.history)) void saveDocument();
        return;
      }
      if (event.key === 'Escape' && !project.gitDiffActive && workspace.active?.kind === 'web'
        && !(event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable="true"]'))
        && !popupOwnsEscape()) {
        event.preventDefault(); event.stopPropagation();
        // One-way like the Markdown viewer: Esc enters the reader; returning
        // to the live page is the reader's double-click.
        if (!browser.readers[workspace.active.id]) actions.browserReaderEnter(workspace.active.id);
        return;
      }
      if (event.key === 'Escape') tabDrag.cancel();
      if (event.key === 'Escape' && project.gitDiffActive && renderedReview()) {
        event.preventDefault(); event.stopPropagation();
        if (project.gitDiffMode === 'source') projects.showRenderedGitDiff();
        return;
      }
      if (event.key === 'Escape' && !project.gitDiffActive && session.surface === 'editor'
        && hasMarkdownPreview(session.document)) {
        event.preventDefault(); event.stopPropagation(); void surfaces.enterViewer(); return;
      }
      if (!project.gitDiffActive && session.surface === 'viewer' && event.key.toLowerCase() === 'f'
        && (event.ctrlKey || event.metaKey) && !event.altKey) { event.preventDefault(); reader.openFind(); }
    },
  });
  // Ask for the window's document before a command can replace it. A window is interactive while the
  // theme loads; New Document handled then would come back here as the launch document and open twice.
  const launchDocument = desktop.getDocument();
  void desktop.getTheme().then(async (snapshot) => {
    await reader.applyTheme(snapshot, true);
    const documentSnapshot = await launchDocument;
    if (documentSnapshot) await tabs.show(documentSnapshot);
    else if (workspace.tabs.length === 0) { surfaces.set('empty'); tabs.render(); }
    const pages = await desktop.browser.restore();
    for (const page of pages) await tabs.addWeb(page, true);
    if (!workspace.activeId && pages.length) await tabs.activate(pages[0].id);
    desktop.browser.ready();
    for (const request of await desktop.files.launchRequests()) showRequestedFolder(request);
  });
}
