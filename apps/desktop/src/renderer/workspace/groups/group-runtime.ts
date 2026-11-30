import { errorReason } from '../../../core/ui/error-reason';
import type { WorkspaceState } from '../../../core/workspace/workspace-state';
import type { PreviewBounds, PreviewLayoutGuide } from '../../../protocol/desktop-api';
import type { MonacoEditor } from '../../adapters/monaco-editor';
import type { DesktopPort } from '../../ports/desktop-port';
import type { ReaderController } from '../../reader/reader-controller';
import { project } from '../../project/project-state.svelte';
import { observeWorkspaceGeometry } from './workspace-geometry';

/** Keeps native readers and Monaco instances in their group's live geometry. */
export function createGroupRuntime(options: {
  workspace: WorkspaceState; desktop: DesktopPort; editor: MonacoEditor;
  reader: ReaderController; activate(id: string): void; changed(): void; layoutChanged(): void;
}) {
  type BackgroundEntry = { tabId: string; bounds: { x: number; y: number; width: number; height: number } };
  let dragging = false, overlayDepth = 0, overlayToken = 0;
  let backgroundEntries: BackgroundEntry[] = [];
  let frozenBackgrounds = new Set<string>();
  const preparing = new Set<string>();
  const failedPreparations = new Map<string, string>();
  const { workspace, desktop, editor, reader } = options;
  const area = document.querySelector<HTMLElement>('.editor-area')!;
  function backgrounds() {
    const available = workspace.groups.groups.flatMap(group => {
      if (group.id === workspace.groups.focusedId) return [];
      const tab = group.activeId ? workspace.find(group.activeId) : null;
      const host = area.querySelector<HTMLElement>(`.group-body[data-group-id="${group.id}"]`);
      if (!tab || tab.surface !== 'viewer' || !host) return [];
      const rect = host.getBoundingClientRect();
      const preparationKey = JSON.stringify([tab.document.path, tab.revision, reader.themeId, tab.previewGeneration]);
      if (!tab.previewFailure && (!tab.previewUrl || tab.previewRevision !== tab.revision) && !preparing.has(tab.id)
        && failedPreparations.get(tab.id) !== preparationKey) {
        const revision = tab.revision, theme = reader.themeId, path = tab.document.path;
        const generation = tab.previewGeneration;
        preparing.add(tab.id);
        reader.send(tab.id, { command: 'marktex:prime-document', bounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } });
        void desktop.preparePreview(tab.id, tab.text, revision, path, theme).then(result => {
          if (!workspace.find(tab.id) || tab.previewGeneration !== generation || tab.revision !== revision || tab.document.path !== path
            || result.revision !== revision || result.themeId !== reader.themeId) return;
          if (result.url) tab.previewUrl = result.url;
          tab.previewRevision = revision; tab.previewTheme = result.themeId;
          reader.send(tab.id, { command: 'marktex:position-preview', sourceLine: tab.anchor.sourceLine,
            topRatio: tab.anchor.yRatio, settle: false });
        }).catch(error => {
          if (tab.previewGeneration !== generation) return;
          failedPreparations.set(tab.id, preparationKey);
          tab.previewFailure = error instanceof Error ? errorReason(error) : 'Could not prepare this preview.';
          options.changed();
        }).finally(() => {
          preparing.delete(tab.id); reader.syncView();
        });
      }
      if (!tab.previewUrl || tab.previewTheme !== reader.themeId) return [];
      return [{ tabId: tab.id, bounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } }];
    });
    backgroundEntries = available;
    const entries = available.filter(entry => !frozenBackgrounds.has(entry.tabId));
    return entries;
  }
  function layoutGuide(entries: Array<{ tabId: string; bounds: PreviewBounds }>): PreviewLayoutGuide {
    const areaRect = area.getBoundingClientRect();
    return {
      viewport: { width: innerWidth, height: innerHeight },
      area: { x: areaRect.x, y: areaRect.y, width: areaRect.width, height: areaRect.height },
      previews: entries.flatMap(entry => {
        const group = workspace.groups.owner(entry.tabId);
        const element = group && area.querySelector<HTMLElement>(`.editor-group[data-group-id="${group.id}"]`);
        if (!element) return [];
        const rect = element.getBoundingClientRect();
        return [{ ...entry, group: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } }];
      }),
    };
  }
  function sync() {
    geometry.refresh();
    editor.syncGroups(workspace.groups.groups, workspace.groups.focusedId);
    if (!dragging) reader.syncView();
  }
  function focusSurface(event: Event) {
    const element = event.target as HTMLElement;
    // Let Monaco place the caret and focus its input before moving that editor
    // into the foreground host. Moving it during pointerdown can invalidate
    // Chromium's following mousedown/focus target. Its focus event activates it,
    // and the click does when no focus event came: the editor's input can already
    // be this document's focused element when the click arrives. The click is heard
    // after Monaco's own handlers, so a button of a background editor (Find's Close)
    // gets its click before activation moves the editor's host.
    if (event.type === 'pointerdown' && element.closest('.monaco-editor')) return;
    if (event.type === 'click' && !element.closest('.monaco-editor')) return;
    const media = element.closest<HTMLElement>('[data-media-tab], [data-terminal-tab]');
    const groupId = element.closest<HTMLElement>('[data-group-id]')?.dataset.groupId;
    const group = workspace.groups.groups.find(g => g.id === groupId);
    const tabId = media?.dataset.mediaTab ?? media?.dataset.terminalTab ?? group?.activeId;
    // Tab clicks perform their own activation; do not activate the old selected
    // tab first, which would race an asynchronous document activation.
    // The focused group's address bar also owns Git review mode/zoom actions.
    // Clicking those must retain the review session they are about to change.
    const reviewChrome = groupId === workspace.groups.focusedId && element.closest('.location-bar');
    // Moving focus between the two panes of the active review is not a tab
    // activation. Reactivating clears its command projection until IPC returns,
    // so the next key (including Escape after Alt+Z) can target no review at all.
    const documentBehindReview = project.gitDiffActive && !reviewChrome && tabId && workspace.find(tabId)?.kind !== 'diff';
    if (!element.closest('.tab-strip') && tabId && (tabId !== workspace.activeId || documentBehindReview)) options.activate(tabId);
  }
  area.addEventListener('pointerdown', focusSurface, true);
  area.addEventListener('click', focusSurface);
  area.addEventListener('focusin', focusSurface);
  // A native view (a preview, a web page) took the keyboard. This document hears nothing of that
  // and would keep its own focused element: the next keys the window hands back to the shell would
  // go to it (an editor of another group), and a click on it would raise no focus event to make
  // its group the active one. The address field gives up its focus the same way (LocationBar.svelte).
  window.addEventListener('setdown:content-focused', () => {
    let held = document.activeElement;
    while (held?.shadowRoot?.activeElement) held = held.shadowRoot.activeElement;
    if (held instanceof HTMLElement && held !== document.body) held.blur();
  });
  const geometry = observeWorkspaceGeometry(area, options.layoutChanged);
  window.addEventListener('beforeunload', () => geometry.dispose(), { once: true });
  async function freezeBackgroundPreviews() {
    overlayDepth += 1;
    if (overlayDepth > 1) return;
    const token = ++overlayToken;
    const captures = await Promise.all(backgroundEntries.map(async entry => {
      const body = area.querySelector<HTMLElement>(`.group-body[data-group-id="${workspace.groups.owner(entry.tabId)?.id ?? ''}"]`);
      const image = await desktop.capturePreview(entry.tabId).catch(() => null);
      return image && body ? { tabId: entry.tabId, body, image } : null;
    }));
    if (token !== overlayToken || overlayDepth === 0) return;
    const captured = captures.filter((entry): entry is NonNullable<typeof entry> => entry !== null);
    for (const { body, image } of captured) {
      body.style.backgroundImage = `url("${image}")`;
      body.dataset.nativePreviewFrozen = 'true';
    }
    if (captured.length) await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    if (token !== overlayToken || overlayDepth === 0) return;
    frozenBackgrounds = new Set(captured.map(entry => entry.tabId));
    reader.syncView();
  }
  function unfreezeBackgroundPreviews() {
    if (overlayDepth === 0 || --overlayDepth > 0) return;
    overlayToken += 1;
    frozenBackgrounds = new Set();
    // Restore native views before removing the painted replacement.
    reader.syncView();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (overlayDepth > 0) return;
      for (const body of area.querySelectorAll<HTMLElement>('.group-body[data-native-preview-frozen="true"]')) {
        body.style.backgroundImage = '';
        delete body.dataset.nativePreviewFrozen;
      }
    }));
  }
  window.addEventListener('setdown:native-overlay-visibility', ((event: CustomEvent<boolean>) => {
    if (event.detail) void freezeBackgroundPreviews(); else unfreezeBackgroundPreviews();
  }) as EventListener);
  window.addEventListener('setdown:tab-drag-visibility', ((event: CustomEvent<boolean>) => {
    if (event.detail) void freezeBackgroundPreviews(); else unfreezeBackgroundPreviews();
  }) as EventListener);
  function manipulationChanged(previous: boolean) {
    const hidden = dragging;
    reader.layoutHidden = hidden;
    // Reuse the readers' balanced snapshot/freeze lifecycle, including Git review.
    // A canceled drag must restore whichever surface owned the native foreground.
    if (hidden !== previous) window.dispatchEvent(new CustomEvent('setdown:tab-drag-visibility', { detail: hidden }));
    if (!hidden) sync();
  }
  return { sync, backgrounds, layoutGuide, drag(active: boolean) {
    const previous = dragging;
    dragging = active;
    manipulationChanged(previous);
  } };
}
