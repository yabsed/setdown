<script lang="ts">
  import { onMount, tick } from 'svelte';
  import BrowserFind from '../../browser/BrowserFind.svelte';
  import ExtensionActions from '../../browser/ExtensionActions.svelte';
  import DocumentLanguageStatus from '../../language/DocumentLanguageStatus.svelte';
  import NotebookLanguageStatus from '../../notebook/NotebookLanguageStatus.svelte';
  import { isNotebookDocument } from '../../../core/document/document-profile';
  import ZoomControls from '../../ZoomControls.svelte';
  import { zoomState } from '../../zoom-state.svelte';
  import { imageViewers } from '../../image/image-viewer-state.svelte';
  import { view } from '../workspace-view.svelte';
import type { AppActions } from '../../ports/ui-actions';
  import { project } from '../../project/project-state.svelte';
  import { browser } from '../../browser/browser-state.svelte';
  import type { BrowserPlace } from '../../../protocol/browser';
  import { fileLocation, fileLocationParts, isFileLocation, readableFileLocation } from '../../../core/document/file-location';
  import { isMarkdownPath } from '../../editor/markdown-editor-port';
  import { stepSuggestion } from './suggestion-selection';
  import { scrollSideways } from '../tabs/tab-scroll';
  import { hangulContinuation } from './hangul-continuation';
  import { hint, keys } from '../../shell/shortcut-hint';
  import { SAVE_AS_PDF } from '../../../core/ui/command-names';
  import { errorReason } from '../../../core/ui/error-reason';
  import { canSaveWebPdf } from '../../../core/browser/browser-state';
  let { actions, groupId }: { actions: AppActions; groupId: string } = $props();
  const group = $derived(view.groups.find(g => g.id === groupId));
  const tab = $derived(view.tabs.find(t => t.id === group?.activeId));
  const review = $derived(groupId === view.focusedGroupId && project.gitDiffActive ? project.gitDiff : null);
  const web = $derived(!review && tab?.kind === 'web' ? tab.page : undefined);
  // Shown and edited as text: a file's name reads as it does in a file manager, not as percent-escapes.
  const location = $derived(readableFileLocation(review ? fileLocation(review.filePath) : tab?.kind === 'web' || tab?.kind === 'terminal' ? tab.path : tab ? fileLocation(tab.path) : ''));
  let input = $state<HTMLInputElement>(), field = $state<HTMLElement>(), links = $state<HTMLElement>();
  let editing = $state(false), draft = $state(''), suggestions = $state<BrowserPlace[]>([]), selected = $state(-1), bookmarked = $state(false);
  let generation = 0, composing = false, timer: ReturnType<typeof setTimeout>;
  // What the user typed. While the arrow keys are on a row the input shows that row's address instead.
  let typed = '';
  // `shown` is the text the rows on screen answer; `asked` the text whose rows are on their way, if any.
  let shown: string | undefined, asked = $state<string>();
  // Arrow presses made while rows are on their way. They walk those rows, not the ones being replaced.
  let held = 0;
  // The compact panel has its own field. This is the last of its edits taken in here.
  let panelEdit = $state(0);
  let error = $state('');
  let selectOnClick = false, pressedFrom: number | null = null;
  // A file's address stays the text it is, and each folder in it has a menu that goes to that folder: a file
  // tab reaches the folders above it as a folder tab's path bar does. Editing shows the plain field again.
  const filePath = $derived(review ? review.filePath : tab && tab.kind !== 'web' && tab.kind !== 'terminal' && !tab.isUntitled ? tab.path : '');
  const parts = $derived(filePath ? fileLocationParts(filePath) : []);
  const folders = $derived(parts.flatMap(part => part.path === undefined ? [] : [part.path]));
  const linked = $derived(!editing && folders.length > 0);
  /** Arriving from below selects the folder (or the file) the way led through, as going up a level does. */
  const cameFrom = (folder: string) => [folders[folders.indexOf(folder) + 1] ?? filePath];
  // An address longer than the field scrolls under the wheel and fades where it is cut off.
  let cut = $state({ start: false, end: false });
  function scrolled() {
    if (links) cut = { start: links.scrollLeft > 0.5, end: links.scrollWidth - links.clientWidth - links.scrollLeft > 0.5 };
  }
  // The wheel turns over the field beneath as often as over a link, so the field listens for both. While the
  // address is edited the links are gone and the field holds the text itself: the wheel scrolls that. Until
  // 2026-12-02 it scrolled the links alone, and an address stopped scrolling once it had been clicked.
  function wheel(event: WheelEvent) {
    if (links) { if (scrollSideways(links, event)) scrolled(); }
    else if (input && editing) scrollSideways(input, event);
  }
  // It first shows its end: the name of the file and the folders nearest to it.
  $effect(() => { void parts; void placement; if (links) { links.scrollLeft = links.scrollWidth; scrolled(); } });
  /** Empties the field and leaves the caret in it, wherever the keyboard was. */
  function clear() { editing = true; draft = ''; input?.focus(); search(); }
  let activeTabId: string | undefined;
  const requests = $derived(tab ? browser.permissions[tab.id] ?? [] : []);
  const passwords = $derived(tab ? browser.passwords[tab.id] ?? null : null);
  const media = $derived(view.mediaTabs.find(item => item.id === tab?.id));
  const office = $derived(!review && media?.document.kind === 'office');
  // A web tab can be saved as a PDF: the page as it prints, its article in reader mode, or the PDF it shows.
  const webPdf = $derived(!!web && canSaveWebPdf(web));
  const zoomScope = $derived(tab?.kind === 'terminal' && !review ? 'terminal' : 'text');
  const folder = $derived(!review && tab?.kind === 'folder');
  const zoomId = $derived(tab?.id);
  const reading = $derived(!!tab && !!browser.readers[tab.id]);
  // Markdown surface actions live in the address bar. They act on the focused
  // session, so only the focused group's bar shows them (as the tab strip did).
  const focusedGroup = $derived(groupId === view.focusedGroupId);
  const markdown = $derived(!['web', 'terminal', 'folder'].includes(tab?.kind ?? 'document') && isMarkdownPath(tab?.path ?? ''));
  const canRender = $derived(project.gitDiffActive
    ? !!project.gitDiff && isMarkdownPath(project.gitDiff.filePath)
      && project.gitDiff.originalText !== null && project.gitDiff.modifiedText !== null
    : markdown);
  const modeLabel = $derived(project.gitDiffActive && project.gitDiff
    ? project.gitDiffMode === 'rendered' ? 'View Source Diff' : 'View Rendered Diff'
    : view.surface === 'viewer' ? 'Switch to Editor' : 'Switch to Reader');
  const canInsert = $derived(project.gitDiffActive
    ? project.gitDiffMode === 'source' && !!project.gitDiff && !project.gitDiff.staged && !project.gitDiff.history
      && project.gitDiff.originalText !== null && project.gitDiff.modifiedText !== null
      && isMarkdownPath(project.gitDiff.filePath)
    : markdown && view.surface === 'editor');
  $effect(() => {
    const id = tab?.id;
    if (id === activeTabId) return;
    activeTabId = id;
    // The same input serves every tab; release the outgoing tab's edit/selection.
    input?.blur();
    if (input) input.setSelectionRange(input.value.length, input.value.length);
    blur();
  });
  $effect(() => { if (!editing) draft = location === 'about:blank' ? '' : location; });
  $effect(() => {
    const url = web?.url; void browser.revision;
    bookmarked = false;
    if (url?.startsWith('http')) void actions.browserPlaces(url, 'bookmarks').then(rows => { if (web?.url === url) bookmarked = rows.some(p => p.url === url); }).catch(() => {});
  });
  let bar = $state<HTMLElement>(), controls = $state<HTMLElement>();
  let compact = $state(false), tight = $state(false), panelMode = $state<'address' | null>(null);
  let placement = $state(0);
  let popupToken = $state(crypto.randomUUID());
  let popupRequested = false;
  $effect(() => {
    if (!editing || (!suggestions.length && !panelMode) || !bar) {
      if (popupRequested) { popupRequested = false; actions.locationSuggestions.hide(popupToken); }
      return;
    }
    void placement;
    popupRequested = true;
    const rect = bar.getBoundingClientRect();
    const width = panelMode ? Math.min(280, window.innerWidth - 24) : rect.width - 18;
    const height = (panelMode ? 43 + (suggestions.length ? 6 : 0) : 12) + 46 * suggestions.length;
    const x = panelMode ? Math.max(12, Math.min(rect.left + 9, innerWidth - width - 12)) : rect.left + 9;
    const y = panelMode && innerHeight - rect.bottom < Math.min(height, 180) ? Math.max(8, rect.top - height) : rect.bottom - 1;
    void actions.locationSuggestions.show({ token: popupToken, selected,
      rows: suggestions.map(({ url, title, bookmarked }) => ({ url, title, bookmarked })),
      bounds: { x, y, width, height: Math.min(height, innerHeight - y - 8) },
      ...(panelMode ? { panel: { mode: panelMode, location, draft, edit: panelEdit, pending: asked !== undefined, actions: [] } } : {}),
    }).catch(reason => { error = String(reason); });
  });
  function present(rows: BrowserPlace[], text?: string) {
    suggestions = rows; selected = -1; shown = text; asked = undefined;
    if (held) { const steps = held; held = 0; select(steps); }
  }
  function select(steps: number) {
    selected = stepSuggestion(selected, suggestions.length, steps);
    draft = selected >= 0 ? suggestions[selected].url : typed;
  }
  function forget() { clearTimeout(timer); generation++; shown = asked = undefined; held = 0; }
  // Rows follow the text while an input method composes it, as they do for Latin typing.
  function search() {
    const text = typed = draft; selected = -1; held = 0;
    if (text === asked) return;
    clearTimeout(timer); const request = ++generation;
    // Committing a Hangul syllable takes its text out and puts the same text back. The rows on screen
    // already answer it, so the arrow key that committed it walks them at once.
    if (text === shown) { asked = undefined; return; }
    asked = text;
    // Typed paths complete from the filesystem (shell-like), web input from Browser places.
    const typedPath = isFileLocation(text) && !/^file:/i.test(text.trim());
    const continued = typedPath ? undefined : hangulContinuation(text);
    timer = setTimeout(() => void (typedPath
      ? actions.completePath(text.trim()).then(rows => rows.map(row => ({ url: row.directory ? `${row.path}/` : row.path, title: row.name, bookmarked: false, lastVisit: 0, visits: 0 })))
      : Promise.all([actions.browserPlaces(text), continued ? actions.browserPlaces(continued) : []])
        .then(([exact, more]) => [...exact, ...more.filter(row => !exact.some(match => match.url === row.url))])).then(rows => {
      if (request === generation && editing) present(rows.slice(0, 8), text);
    }).catch(() => { if (request === generation) present([]); }), typedPath ? 40 : 100);
  }
  async function go(value = selected >= 0 ? suggestions[selected].url : draft, selection?: string[]) {
    // Submitting ends the address edit and lets navigation focus the content.
    input?.blur();
    blur(); error = '';
    try { await actions.navigateLocation(groupId, value, selection); }
    catch (reason) { error = String(reason); }
  }
  const openFolder = (folder: string, side = false) => {
    error = '';
    void actions.openFolder(folder, { groupId, newTab: true, side, selection: cameFrom(folder) }).catch(reason => { error = String(reason); });
  };
  const newTab = (event: MouseEvent) => event.button === 1 || (event.button === 0 && (event.ctrlKey || event.metaKey));
  /** The part of its address a file's field shows before an edit: the links' own scroll, its end at first. An
   *  edit begins with the field showing the same part. Until 2026-12-02 it began at the address's start, and
   *  on an address longer than the field the name under the pointer was another one after the click. */
  const shownFrom = () => (!editing && links ? links.scrollLeft : null);
  function keepShown(left: number | null) {
    if (left === null || !input) return;
    input.scrollLeft = left;
    // Once more after the links have left the field.
    void tick().then(() => { if (editing && input) input.scrollLeft = left; });
  }
  /** The place in the address under the pointer, counted in the links' text; null where that is not the field's text. */
  function pressedAt(event: MouseEvent): number | null {
    if (!links || !input || links.textContent !== input.value) return null;
    const range = document.caretRangeFromPoint(event.clientX, event.clientY);
    if (!range || !links.contains(range.startContainer)) return null;
    const lead = document.createRange();
    lead.setStart(links, 0); lead.setEnd(range.startContainer, range.startOffset);
    return lead.toString().length;
  }
  /** The location's own name, the last one of the address, is no link: it has no folder to go to. It takes the
   *  pointer as the folder names do, so it is marked under the pointer and a press on it puts the caret there.
   *  Until 2026-12-02 this name alone showed no mark and, a moment later, the field's tooltip. */
  /** The other button on the location's own name copies its path: a menu of that one row (2026-12-02; until then
   *  the field's cut-and-paste menu opened there). The rows of a folder name that open it are not offered: the
   *  tab is already there, and a file cannot always be opened a second time. The main process copies the path. */
  async function ownMenu(event: MouseEvent) {
    event.preventDefault();
    const path = filePath, turn = ++menuTurn;
    menuFolder = path;
    try { await actions.showLocationLinkMenu(path, { x: event.clientX, y: event.clientY }, true); }
    catch (reason) { error = String(reason); }
    finally { if (turn === menuTurn) menuFolder = null; }
  }
  /** A folder name is the address's own text, and the pointer over it is a text cursor: pressing it edits the
   *  address with the caret where it was pressed, and the text stays where it is. Until 2026-12-02 the press
   *  selected the whole address, as the first click elsewhere in the field does: a name that had been aimed at
   *  was lost in the selection. A click meant to open a tab leaves the field as it is. */
  function press(event: MouseEvent, own = false) {
    event.preventDefault();
    if (event.button !== 0 || (!own && newTab(event))) return;
    const left = shownFrom(), at = pressedAt(event);
    editing = true; input?.focus({ preventScroll: true });
    if (at === null) input?.select(); else input?.setSelectionRange(at, at);
    search(); keepShown(left);
  }
  /** A middle or Ctrl/Cmd click opens the folder in a tab, as on a browser link. Going there in this tab is in the menu. */
  function follow(event: MouseEvent, folder: string) {
    event.preventDefault();
    if (newTab(event)) openFolder(folder);
  }
  /** The folder whose menu is open. Its name stays filled until the menu closes, wherever the pointer goes meanwhile. */
  let menuFolder = $state<string | null>(null), menuTurn = 0;
  async function linkMenu(event: MouseEvent, folder: string) {
    event.preventDefault();
    try {
      // A second name's menu replaces the first before the first reports that it closed.
      const turn = ++menuTurn; menuFolder = folder;
      const command = await actions.showLocationLinkMenu(folder, { x: event.clientX, y: event.clientY }).finally(() => { if (turn === menuTurn) menuFolder = null; });
      if (command === 'open') await go(fileLocation(folder), cameFrom(folder));
      else if (command === 'open-tab' || command === 'open-side') openFolder(folder, command === 'open-side');
    } catch (reason) { error = String(reason); }
  }
  function blur() { editing = false; panelMode = null; suggestions = []; forget(); void tick().then(measure); }
  function inputBlur() {
    if (!editing) return;
    if (!popupRequested) { blur(); return; }
    forget(); const request = generation;
    // The popup lives in a separate native view. Ask its owner whether focus
    // moved there before canceling the edit and invalidating its selection.
    void actions.locationSuggestions.blur(popupToken).then(cancel => {
      if (cancel && request === generation) blur();
    }).catch(() => { if (request === generation) blur(); });
  }
  async function focus() { if (groupId !== view.focusedGroupId) return; await tick(); if (compact) openPanel(); else { const left = shownFrom(); input?.focus({ preventScroll: true }); input?.select(); keepShown(left); } }
  function openPanel() {
    if (popupRequested) actions.locationSuggestions.hide(popupToken);
    popupToken = crypto.randomUUID(); panelMode = 'address'; editing = true; selected = -1; panelEdit = 0;
    draft = location === 'about:blank' ? '' : location;
    forget(); search();
  }
  function measure() {
    placement++;
    if (!controls || !input || editing) return;
    // Only what is laid out in the row counts: the focused group's action box leaves it when it has nothing to show.
    const laidOut = (element: Element) => { const style = getComputedStyle(element); return style.display !== 'none' && style.position !== 'absolute'; };
    const controlWidth = Array.from(controls.children).filter(element => element !== field && element instanceof HTMLElement && !element.hidden && !element.classList.contains('location-search') && laidOut(element))
      .reduce((sum, element) => sum + element.getBoundingClientRect().width + 3, 0);
    // The address outranks the Save as PDF button, which File and the tab's own menu also hold. In a narrow bar the
    // button leaves first, so the field folds into the compact panel at the widths it did before the button was here.
    const pdf = controls.querySelector<HTMLElement>('.save-pdf-button'), gap = pdf?.parentElement === controls ? 3 : 0;
    const addressWidth = controls.clientWidth - controlWidth + (pdf && laidOut(pdf) ? pdf.getBoundingClientRect().width + gap : 0);
    if (!pdf) tight = false;
    else if (!tight && addressWidth - 28 - gap < 144) tight = true;
    else if (tight && addressWidth - 28 - gap >= 160) tight = false;
    if (!compact && addressWidth < 120) compact = true;
    else if (compact && addressWidth >= 144) compact = false;
  }
  onMount(() => {
    const resize = new ResizeObserver(measure);
    if (bar) resize.observe(bar);
    if (controls) resize.observe(controls);
    if (input) resize.observe(input);
    // A horizontal sash moves this bar without resizing it. Its group does
    // resize, so an open dropdown follows the bar instead of staying behind.
    const moved = new ResizeObserver(() => { placement++; });
    const section = bar?.closest('.editor-group');
    if (section) moved.observe(section);
    const offChoice = actions.locationSuggestions.onChoice(choice => {
      if (choice.token === popupToken && editing && suggestions.some(row => row.url === choice.url)) void go(choice.url);
    });
    const offHidden = actions.locationSuggestions.onHidden(token => { if (token === popupToken) { popupRequested = false; blur(); } });
    const offPanel = actions.locationSuggestions.onPanelAction(action => {
      if (action.token !== popupToken || !editing || !panelMode) return;
      if (action.type === 'edit') { panelEdit = action.edit; draft = action.value; search(); }
      else if (action.type === 'submit') void go(action.value);
      else if (action.type === 'dismiss') { blur(); actions.focusLocationContent(groupId); }
    });
    const outside = (event: PointerEvent) => { if (panelMode && !bar?.contains(event.target as Node)) { actions.locationSuggestions.hide(popupToken); blur(); } };
    window.addEventListener('pointerdown', outside, true);
    const reposition = measure;
    window.addEventListener('resize', reposition);
    window.addEventListener('setdown:focus-location', focus);
    // A web page or a preview is a native view of its own. When one takes the keyboard this
    // document hears nothing: the field would stay focused and keep painting its selection,
    // and the next click on it would place a caret instead of selecting the address.
    const contentFocused = () => { if (document.activeElement === input) { blur(); input?.blur(); } };
    window.addEventListener('setdown:content-focused', contentFocused);
    return () => { resize.disconnect(); moved.disconnect(); offChoice(); offHidden(); offPanel(); window.removeEventListener('pointerdown', outside, true); actions.locationSuggestions.hide(popupToken); window.removeEventListener('resize', reposition); clearTimeout(timer); window.removeEventListener('setdown:focus-location', focus); window.removeEventListener('setdown:content-focused', contentFocused); };
  });
</script>

{#snippet savePdf(id: string, disabled: boolean)}
  {@const saving = !!view.pdfExports[id]}
  <button class="location-icon save-pdf-button" type="button" disabled={disabled || saving} aria-busy={saving}
    title={saving ? 'Saving PDF…' : SAVE_AS_PDF} aria-label={SAVE_AS_PDF} onclick={() => actions.saveAsPdf(id)}>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h7l4 4v12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM14 3v4h4M11.5 10.5v6M9 14l2.5 2.5L14 14"/></svg>
  </button>
{/snippet}

<div bind:this={bar} class="location-bar" data-group-id={groupId} data-location-panel={panelMode ?? undefined} class:compact class:tight class:loading={web?.loading}>
  <div bind:this={controls} class="location-controls">
  <button class="location-icon location-back" aria-label="Back" title={hint('Back', 'Alt+Left')} disabled={!tab?.canGoBack || !!review} onclick={() => actions.navigateHistory(tab!.id, -1)}>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 19-7-7 7-7M5 12h14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg>
  </button>
  <button class="location-icon" aria-label="Forward" title={hint('Forward', 'Alt+Right')} disabled={!tab?.canGoForward || !!review} onclick={() => actions.navigateHistory(tab!.id, 1)}>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 5 7 7-7 7M5 12h14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg>
  </button>
  {#if web}
    <button class="location-icon location-reload" aria-label={web.loading ? 'Stop loading' : 'Reload page'} title={web.loading ? 'Stop loading' : hint('Reload page', 'CmdOrCtrl+R')}
      onclick={event => actions.browserCommand(tab!.id, web.loading ? 'stop' : event.shiftKey ? 'reload-no-cache' : 'reload')}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d={web.loading ? 'M6 6l12 12M18 6 6 18' : 'M21 3v5h-5M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8'} fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg>
    </button>
  {:else if tab && tab.kind !== 'terminal'}
    <button class="location-icon location-reload" aria-label={folder ? 'Refresh folder' : 'Reload file'} title={folder ? hint('Refresh folder', 'F5') : tab.isUntitled ? 'Save this document before reloading' : hint('Reload file', 'CmdOrCtrl+R')} disabled={tab.isUntitled} onclick={() => void actions.reloadLocalDocument(tab.id)}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 3v5h-5M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg>
    </button>
  {/if}
  <button class="location-icon location-search" hidden={!compact} aria-label="Open address and search" title="Search or enter an address" onclick={openPanel}>
    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" stroke-width="1.75"/><path d="m15.5 15.5 5 5" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/></svg>
  </button>
    <div bind:this={field} class="location-field" class:linked onwheel={wheel} role="presentation">
    <input bind:this={input} aria-label="Address or file path" placeholder="Search or enter an address" spellcheck="false" autocomplete="off"
      bind:value={draft} onfocus={() => { const left = shownFrom(); editing = true; input?.select(); search(); keepShown(left); }} onblur={inputBlur}
      onpointerdown={() => {
        selectOnClick = document.activeElement !== input || !document.hasFocus();
        // The field shows what the links showed before the press takes the keyboard and after the release selects the address.
        pressedFrom = shownFrom(); keepShown(pressedFrom);
        if (!editing) { editing = true; search(); }
      }}
      onmouseup={event => { if (selectOnClick) { event.preventDefault(); input?.select(); selectOnClick = false; keepShown(pressedFrom); } pressedFrom = null; }}
      oninput={search} oncompositionstart={() => { composing = true; }} oncompositionend={() => { composing = false; search(); }}
      onkeydown={event => {
        if (event.isComposing || composing) return;
        if (event.key === 'Enter') { event.preventDefault(); void go(); }
        else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); blur(); input?.blur(); actions.focusLocationContent(groupId); }
        else if (event.key === 'Tab' && !event.shiftKey && suggestions.length && isFileLocation(draft) && !/^file:/i.test(draft.trim())) {
          event.preventDefault(); draft = suggestions[Math.max(0, selected)].url; search();
        }
        else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          const step = event.key === 'ArrowDown' ? 1 : -1;
          if (asked !== undefined) { event.preventDefault(); held += step; }
          else if (suggestions.length) { event.preventDefault(); select(step); }
        }
      }} />
    {#if linked}
      <!-- Only the names take the pointer, for their menu. A press on a name, the location's own included, puts the caret there. -->
      <div bind:this={links} class="location-links" class:cut-start={cut.start} class:cut-end={cut.end}>{#each parts as part}{#if part.own}<span class="own-name" class:menu-open={menuFolder !== null && menuFolder === filePath} role="presentation"
        onmousedown={event => press(event, true)} oncontextmenu={event => void ownMenu(event)}>{part.text}</span>{:else if part.path === undefined}{part.text}{:else}{@const folder = part.path}<a href={fileLocation(folder)} class:menu-open={menuFolder === folder} tabindex="-1" draggable="false"
        onmousedown={press} onclick={event => follow(event, folder)} onauxclick={event => follow(event, folder)}
        oncontextmenu={event => void linkMenu(event, folder)}>{part.text}</a>{/if}{/each}</div>
    {/if}
    <button class="location-clear" type="button" aria-label="Clear address" title="Clear address" hidden={!draft}
      onmousedown={event => event.preventDefault()} onclick={clear}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>
    </button>
    </div>
    {#if web}
      <!-- Extensions act on pages. A PDF read from the web is a document. -->
      {#if !web.pdf}<ExtensionActions {actions} tabId={tab!.id} />{/if}
      <button class="location-icon" aria-label="Site controls" title="Site controls" disabled={!web.url.startsWith('http')}
        onclick={() => actions.browserCommand(tab!.id, 'site-info')}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 10h2v7h-2zm0-4h2v2h-2zm1-4a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 1.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17z"/></svg>
      </button>
      <button class="location-icon bookmark-toggle" class:bookmarked aria-pressed={bookmarked}
        aria-label={bookmarked ? 'Remove bookmark' : 'Bookmark page'} title={bookmarked ? 'Remove bookmark' : 'Bookmark page'}
        disabled={!web.url.startsWith('http')} onclick={() => void actions.browserBookmark(web.url, web.title, !bookmarked)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.78 5.63L21 9.54l-4.5 4.38 1.06 6.19L12 17.19l-5.56 2.92 1.06-6.19L3 9.54l6.22-.91Z"/></svg>
      </button>
    {/if}
  {#if web && requests.length}
    <button class="location-icon permission-request" aria-label={`Review permissions: ${requests.map(r => r.label).join(', ')}`}
      title={requests.map(r => `${r.origin}: ${r.label}`).join('\n')} onclick={() => actions.browserCommand(tab!.id, 'permissions')}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a6 6 0 0 0-6 6v4l-2 4v2h16v-2l-2-4V8a6 6 0 0 0-6-6zm0 2a4 4 0 0 1 4 4v4.5l1.75 3.5H6.25L8 12.5V8a4 4 0 0 1 4-4zm-2 16a2 2 0 0 0 4 0z"/></svg>
    </button>
  {/if}
  {#if web && passwords}
    <button class="location-icon password-key" class:permission-request={!!passwords.save}
      aria-label={passwords.save ? `Save password for ${passwords.save.username || 'this login'}` : 'Fill a saved password'}
      title={passwords.save ? `${passwords.save.update ? 'Update the saved password' : 'Save the password'} for ${passwords.save.origin}` : `${passwords.fill} saved ${passwords.fill === 1 ? 'password fits' : 'passwords fit'} this page (${keys('CmdOrCtrl+\\')})`}
      onclick={() => actions.browserCommand(tab!.id, 'passwords')}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 9.5a4 4 0 1 1 3.87 5H10.5v2H8.25v2H5.5v-2.75l4.06-4.06A4 4 0 0 1 8 9.5Zm6-1.25a1.25 1.25 0 1 0 0-2.5 1.25 1.25 0 0 0 0 2.5Z" transform="translate(1 0)"/></svg>
    </button>
  {/if}
  {#if web?.unverified}
    <button class="location-icon permission-request" aria-label="Certificate not verified"
      title="This site’s certificate could not be verified. You chose to continue." onclick={() => actions.browserCommand(tab!.id, 'site-info')}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 1.5 21h21L12 3Zm0 4 7 12H5l7-12Zm-1 4v4h2v-4h-2Zm0 5.5v2h2v-2h-2Z"/></svg>
    </button>
  {/if}
  {#if web?.securityKey}
    <button class="location-icon permission-request" aria-label="Waiting for your security key"
      title="This site is waiting for your passkey or security key" onclick={() => actions.browserCommand(tab!.id, 'security-key')}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h10a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3Zm0 2a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V8a1 1 0 0 0-1-1H7Zm5 2.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5Z"/></svg>
    </button>
  {/if}
  {#if tab && browser.auth[tab.id]}
    <button class="location-icon permission-request" aria-label="Sign in to website" title={`Sign in to ${browser.auth[tab.id].origin}`}
      onclick={() => { browser.authId = tab.id; }}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0 2c-4.42 0-8 2.24-8 5v1h16v-1c0-2.76-3.58-5-8-5Z"/></svg>
    </button>
  {/if}
  {#if tab && !web && tab.kind !== 'terminal' && !folder && !markdown && !review && !media && !isNotebookDocument(tab.path)}
    <DocumentLanguageStatus tabId={tab.id} />
  {/if}
  {#if tab && !web && !review && isNotebookDocument(tab.path)}
    <NotebookLanguageStatus tabId={tab.id} />
  {/if}
  {#if web}
    {@render savePdf(tab!.id, !webPdf)}
    <button class="location-icon reader-toggle" class:active={reading} aria-pressed={reading}
      aria-label={reading ? 'Exit reader mode' : 'Enter reader mode'}
      title={hint(reading ? 'Exit reader mode' : 'Enter reader mode', 'CmdOrCtrl+E')} disabled={!!web.pdf || !web.url.startsWith('http')}
      onclick={() => reading ? actions.browserReaderExit(tab!.id, browser.readerPositions[tab!.id]) : actions.browserReaderEnter(tab!.id)}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5c4.75 0 8.27 3.13 9.66 6.35a1.62 1.62 0 0 1 0 1.3C20.27 15.87 16.75 19 12 19s-8.27-3.13-9.66-6.35a1.62 1.62 0 0 1 0-1.3C3.73 8.13 7.25 5 12 5Zm0 1.5c-4 0-7 2.63-8.28 5.45a.12.12 0 0 0 0 .1C5 14.87 8 17.5 12 17.5s7-2.63 8.28-5.45a.12.12 0 0 0 0-.1C19 9.13 16 6.5 12 6.5Zm0 2.25A3.25 3.25 0 1 1 12 15.25 3.25 3.25 0 0 1 12 8.75Zm0 1.5A1.75 1.75 0 1 0 12 13.75 1.75 1.75 0 0 0 12 10.25Z"/></svg>
    </button>
  {/if}
  {#if focusedGroup}
    <div class="location-actions">
      <button class="editor-action insert-table-button" class:review-editor-action={project.gitDiffActive} type="button" hidden={!canInsert}
        title="Insert table" aria-label="Insert table" onclick={actions.openTable}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4.75A1.75 1.75 0 0 1 5.75 3h12.5A1.75 1.75 0 0 1 20 4.75v14.5A1.75 1.75 0 0 1 18.25 21H5.75A1.75 1.75 0 0 1 4 19.25V4.75Zm1.5 3.75h4.75v-4H5.75a.25.25 0 0 0-.25.25V8.5Zm6.25 0h6.75V4.75a.25.25 0 0 0-.25-.25h-6.5v4Zm-6.25 1.5v4h4.75v-4H5.5Zm6.25 0v4h6.75v-4h-6.75ZM5.5 15.5v3.75c0 .14.11.25.25.25h4.5v-4H5.5Zm6.25 4h6.5a.25.25 0 0 0 .25-.25V15.5h-6.75v4Z"/></svg>
      </button>
      <button class="editor-action insert-link-button" class:review-editor-action={project.gitDiffActive} type="button" hidden={!canInsert}
        title={hint('Insert link', 'CmdOrCtrl+K')} aria-label="Insert link" onclick={actions.openLink}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 15.5 8 17a3.54 3.54 0 0 1-5-5l3-3a3.54 3.54 0 0 1 5 0 .75.75 0 0 1-1.06 1.06 2.04 2.04 0 0 0-2.88 0l-3 3a2.04 2.04 0 0 0 2.88 2.88l1.5-1.5A.75.75 0 1 1 9.5 15.5Zm5-7L16 7a3.54 3.54 0 0 1 5 5l-3 3a3.54 3.54 0 0 1-5 0 .75.75 0 0 1 1.06-1.06 2.04 2.04 0 0 0 2.88 0l3-3a2.04 2.04 0 0 0-2.88-2.88l-1.5 1.5A.75.75 0 1 1 14.5 8.5Zm1.03.97a.75.75 0 0 1 0 1.06l-5 5a.75.75 0 0 1-1.06-1.06l5-5a.75.75 0 0 1 1.06 0Z"/></svg>
      </button>
      <button class="viewer-action toc-toggle" class:is-active={view.tocOpen} type="button"
        hidden={project.gitDiffActive || !markdown}
        aria-expanded={view.tocOpen} title={view.tocOpen ? 'Close outline' : 'Open outline'}
        aria-label={view.tocOpen ? 'Close outline' : 'Open outline'} onclick={actions.toggleToc}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5h2v2H4v-2Zm4 .25h12v1.5H8v-1.5ZM4 11h2v2H4v-2Zm4 .25h12v1.5H8v-1.5ZM4 16.5h2v2H4v-2Zm4 .25h12v1.5H8v-1.5Z"/></svg>
      </button>
      {#if !project.gitDiffActive && tab && (office || (markdown && view.surface !== 'empty'))}{@render savePdf(tab.id, false)}{/if}
      <button class="mode-toggle" type="button"
        hidden={!canRender || (!project.gitDiffActive && view.surface === 'empty') || project.gitDiffLoading}
        title={hint(modeLabel, 'CmdOrCtrl+E')} aria-label={modeLabel} onclick={actions.toggleSurface}>
        {#if project.gitDiffActive && project.gitDiff ? project.gitDiffMode === 'rendered' : view.surface === 'viewer'}
          <svg class="mode-icon is-visible" viewBox="0 0 24 24" aria-hidden="true"><path d="M16.862 3.487a2.25 2.25 0 0 1 3.182 3.182L8.41 18.303a2 2 0 0 1-.878.507l-3.42 1.026 1.026-3.42a2 2 0 0 1 .507-.878L16.862 3.487Zm1.06 1.06L6.705 15.765a.5.5 0 0 0-.127.22l-.538 1.792 1.792-.538a.5.5 0 0 0 .22-.127L19.104 5.608a.75.75 0 0 0-1.182-1.06Z"/></svg>
        {:else}
          <svg class="mode-icon is-visible" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5c4.75 0 8.27 3.13 9.66 6.35a1.62 1.62 0 0 1 0 1.3C20.27 15.87 16.75 19 12 19s-8.27-3.13-9.66-6.35a1.62 1.62 0 0 1 0-1.3C3.73 8.13 7.25 5 12 5Zm0 1.5c-4 0-7 2.63-8.28 5.45a.12.12 0 0 0 0 .1C5 14.87 8 17.5 12 17.5s7-2.63 8.28-5.45a.12.12 0 0 0 0-.1C19 9.13 16 6.5 12 6.5Zm0 2.25A3.25 3.25 0 1 1 12 15.25 3.25 3.25 0 0 1 12 8.75Zm0 1.5A1.75 1.75 0 1 0 12 13.75 1.75 1.75 0 0 0 12 10.25Z"/></svg>
        {/if}
      </button>
    </div>
  {/if}
  {#if tab || review}
    {#if web && !reading}
      <ZoomControls label="Website" percent={zoomState.tabs?.[tab?.id ?? ''] ?? web.zoomPercent}
        change={step => actions.browserCommand(tab!.id, step === 0 ? 'zoom-reset' : step < 0 ? 'zoom-out' : 'zoom-in')} />
    {:else}
      <ZoomControls label={zoomScope === 'terminal' ? 'Terminal' : folder ? 'Folder' : media?.document.kind === 'video' ? 'Video' : media?.document.kind === 'office' ? 'Document' : media?.document.kind === 'pdf' ? 'PDF' : media?.document.kind === 'image' ? 'Image' : 'Text'}
        percent={(!review && media?.document.kind === 'image' ? imageViewers.percent[zoomId ?? ''] : undefined) ?? zoomState.tabs?.[zoomId ?? ''] ?? 100} change={step => actions.changeZoom(step, zoomScope, zoomId)} />
    {/if}
  {/if}
  </div>
  {#if error || (browser.error && groupId === view.focusedGroupId)}
    <span class="location-error" role="alert">{errorReason(error || browser.error)}<button aria-label="Dismiss browser error" onclick={() => { error = ''; browser.error = ''; }}>×</button></span>
  {/if}
</div>

<BrowserFind {actions} {groupId} tab={web ? tab : undefined} {bar} />

<style>
  /* The bar is its 25px field with 2px above and below, and the line under it (`--location-bar-height`, style.css). */
  .location-bar { position: relative; z-index: 15; display: flex; align-items: center; gap: 3px; height: var(--location-bar-height, 30px); padding: 2px 9px; box-sizing: border-box; background: var(--app-chrome); border-bottom: 1px solid var(--app-border); color: var(--app-text); }
  .location-controls { display:flex; align-items:center; gap:3px; flex:1; min-width:0; overflow-x:auto; scrollbar-width:none; }
  .location-search { margin-left:auto; }
  .location-search[hidden], .compact .location-field, .tight .save-pdf-button { display:none; }
  .location-field { position: relative; display: flex; flex: 1; width: 0; min-width: 0; }
  button { flex-shrink: 0; border: 0; border-radius: 5px; background: transparent; color: inherit; min-width: 25px; height: 25px; cursor: pointer; font-size: 16px; }
  button:hover { background: var(--app-hover); } button:disabled { opacity: var(--app-disabled-opacity, .4); cursor: default; }
  input { width: 0; flex: 1; height: 25px; padding: 0 26px 0 9px; border: 1px solid transparent; border-radius: 5px; background: var(--app-canvas); color: inherit; font: 12px/1.4 var(--app-font-family); outline: none; text-overflow: ellipsis; }
  input:focus { border-color: var(--app-muted-text); }
  /* The links are the field's own text, drawn where the field draws it. */
  .linked input { color: transparent; text-overflow: clip; }
  .location-links { --cut-start: 0px; --cut-end: 0px; position: absolute; inset: 0 27px 0 10px; overflow: hidden; font: 12px/25px var(--app-font-family); white-space: pre; pointer-events: none;
    mask-image: linear-gradient(to right, transparent, #000 var(--cut-start), #000 calc(100% - var(--cut-end)), transparent); }
  .location-links.cut-start { --cut-start: 18px; }
  .location-links.cut-end { --cut-end: 18px; }
  /* The fill behind a name marks the folder its menu, or a middle click, acts on. An inline box's padding above
     and below paints without taking room, so the name stays where the field draws it. The fill is a share of the
     text colour: --app-hover is chosen against the bar, and on the field it is faint or, in Night Owl, the same colour. */
  .location-links a, .location-links .own-name { padding-block: 3px; border-radius: 3px; cursor: text; pointer-events: auto; }
  .location-links a { color: inherit; text-decoration: none; }
  .location-links :is(a, .own-name):is(:hover, .menu-open) { background: color-mix(in srgb, var(--app-text) 16%, transparent); }
  .location-clear { position: absolute; top: 3px; right: 3px; display: grid; place-items: center; min-width: 19px; width: 19px; height: 19px; padding: 0; border-radius: 50%; color: var(--app-muted-text); }
  .location-clear[hidden] { display: none; }
  .location-clear:hover { color: var(--app-text); }
  .location-clear svg { width: 11px; height: 11px; fill: none; stroke: currentColor; stroke-width: 2.4; stroke-linecap: round; }
  .location-error { color: var(--app-danger-text); }
  .bookmarked { color: var(--app-text); }
  .loading { box-shadow: inset 0 -2px var(--app-muted-text); }
  .location-error { position: absolute; top: var(--location-bar-height, 30px); left: 10px; right: 10px; background: var(--app-chrome); padding: 8px; font-size: 12px; }
  .location-icon { display: grid; place-items: center; flex: 0 0 26px; height: 25px; padding: 3.5px 4px; border-radius: 7px; color: var(--app-muted-text); }
  .location-icon svg { width: 18px; height: 18px; fill: currentColor; }
  .location-reload svg { width: 16px; height: 16px; }
  .bookmark-toggle svg { width: 17px; height: 17px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linejoin: round; }
  .bookmark-toggle.bookmarked svg { fill: currentColor; }
  .save-pdf-button svg { fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
  .location-icon:hover, .location-icon.active, .location-icon.bookmarked { color: var(--app-text); }
  .location-icon.active { background: var(--app-hover); }
  .permission-request { color: var(--app-text); box-shadow: inset 0 0 0 1px var(--app-border); }
  button:focus-visible { outline: 1px solid var(--app-muted-text); outline-offset: -1px; }
  .location-actions { display: flex; align-items: center; flex: 0 0 auto; height: 28px; }
  /* Only the focused group's bar has this box, and an empty flex item still takes the row's gap. With nothing to
     show (a web page, a terminal, a folder) it leaves the row: the buttons beside it stay where they are when
     focus moves to another group. */
  .location-actions:not(:has(> :not([hidden]))) { display: none; }
  .location-actions button { min-width: 28px; height: 28px; }
  :global(.shell) .review-editor-action:not([hidden]) { display: grid; }
  :global(.shell) .editor-action[hidden] { display: none; }
</style>
