<script lang="ts">
  import { SAVE_AS_MARKDOWN, SAVE_AS_PDF } from '../../core/ui/command-names';
  import { onMount, tick, untrack } from 'svelte';
  import type * as M from 'monaco-editor';
  import type { NotebookEntry } from './notebook-store';
  import type { DesktopPort } from '../ports/desktop-port';
  import type { PreviewThemeId } from '../../core/preview/preview-preferences';
  import { registerMonacoThemes, applyMonacoTheme } from '../theme';
  import { textZoomFactor, onTextZoom } from '../editor/text-zoom';
  import { loadMonaco } from '../editor/monaco-runtime';
  import { NotebookLanguage } from './notebook-language';
  import { notebookAnalysisStatus, notebookAnalysisStopped, type NotebookAnalysisStatus } from './notebook-analysis-status.svelte';
  import type { AnalysisContext, PythonChecking } from '../../core/document/analysis-context';
  import { checkingLevels } from '../language/python-checking';
  import type { NotebookEnvironments } from '../../protocol/notebook';
  import { NotebookExecution } from './notebook-execution';
  import { notebookHeadings, markdownText, offsetRange, type TraceTarget } from '../../core/notebook/notebook-tools';
  import { NotebookDocument } from '../../core/notebook/notebook-document';
  import { outputText } from './notebook-content';
  import type { NotebookTool } from '../../protocol/notebook';
  import SearchWorker from './notebook-search.worker?worker';
  import NotebookVariables from './NotebookVariables.svelte';
  import NotebookIcon from './NotebookIcon.svelte';
  import NotebookCell from './NotebookCell.svelte';
  import PythonCheckingLevel from '../language/PythonCheckingLevel.svelte';
  import { anchorNotebookScroll } from './notebook-scroll-anchor';
  import './notebook-typography.css';
  let { entry, path, tabId, active, desktop, onfocus, openFile }: { entry: NotebookEntry; path: string; tabId: string; active: boolean; desktop: DesktopPort; openFile(path: string, selection?: M.IRange | M.IPosition): Promise<void>; onfocus(): void } = $props();
  let presented = $state(false);
  let pendingCells = $state(new Set(untrack(() => entry.document.cells.map(cell => cell.id))));
  function cellReady(id: string, ready: boolean) {
    if (presented || pendingCells.has(id) === !ready) return;
    const next = new Set(pendingCells); if (ready) next.delete(id); else next.add(id); pendingCells = next;
  }
  $effect(() => {
    if (presented || !active || !api || pendingCells.size) return;
    const frame = requestAnimationFrame(() => presented = true); return () => cancelAnimationFrame(frame);
  });
  let api = $state.raw<typeof M | null>(null), revision = $state(0), loadError = $state('');
  let theme = $state<PreviewThemeId>('github-light'), language = $state(''), factor = $state(1);
  let reveal = $state<{ id: string; range: M.IRange; sequence: number; edit?: boolean }>();
  let search = $state(''), searchOpen = $state(false), searchInput = $state<HTMLInputElement>(), matchIndex = $state(-1);
  let surface = $state<HTMLDivElement>();
  let analysisOpen = $state(false), analysisBusy = $state(false), analysisMessage = $state('');
  let analysisStopped = $state<{ title: string; description?: string }>();
  let analysisContext = $state<AnalysisContext>();
  let analysisObservation = $state('Waiting for current diagnostics.');
  let analysisDetails = $state<string[]>([]);
  // Analysis reconnects by itself for a new level. Until its context returns, the panel
  // keeps the last one with the new choice selected, and says what is happening.
  let checking = $state<NonNullable<AnalysisContext['checking']>>(), applying = $state('');
  $effect(() => { if (analysisContext?.checking) checking = analysisContext.checking; });
  let restarted = false;
  $effect(() => {
    if (!applying) { restarted = false; return; }
    if (language === 'failed') applying = '';
    else if (language !== 'ready' || !analysisContext) restarted = true;
    else if (restarted && /^Current diagnostics/.test(analysisObservation)) applying = '';
  });
  async function setChecking(value: string) {
    const level = value === 'automatic' ? undefined : value as PythonChecking, before = checking;
    analysisBusy = true; applying = value === 'automatic' ? 'the project’s setting' : checkingLevels.find(item => item.value === value)?.name ?? value;
    if (checking) checking = { ...checking, override: level };
    try { await desktop.language.selectEnvironment(path, 'python', { kind: 'python-checking', value, root: analysisContext?.root }); }
    catch (error) { actionError = String(error); applying = ''; checking = analysisContext?.checking ?? before; } finally { analysisBusy = false; }
  }
  let controllerRevision = $state(0), scroll = $state<HTMLDivElement>();
  let environments = $state<NotebookEnvironments>({ candidates: [] }), environmentReady = $state(false), actionError = $state('');
  let dragTimer: ReturnType<typeof setInterval> | undefined, dragY = 0;
  const controller = $derived(entry.controller);
  const selected = $derived.by(() => { void controllerRevision; return new Set(controller.selected); });
  const selectedPython = $derived.by(() => { void executionRevision; return execution?.selectedPython; });
  const environmentLabel = $derived(environments.candidates.find(item => item.path === selectedPython)?.name ?? 'Python');
  async function refreshEnvironments(refresh = false) {
    try { environments = await desktop.notebook.environments(path); await execution?.loadEnvironment(refresh); }
    catch (error) { actionError = String(error); }
    finally { environmentReady = true; }
  }
  async function chooseEnvironment(value: string) {
    try {
      actionError = '';
      if (value === '__choose__') await execution?.choosePython(); else if (value) await execution?.selectPython(value);
      await refreshEnvironments();
    } catch (error) { actionError = String(error); }
  }
  const documentPath = $derived(path);
  let client: NotebookLanguage | undefined;
  let execution = $state.raw<NotebookExecution>();
  let executionRevision = $state(0), dragging = $state<string>(), dropTarget = $state<string>(), dropAfter = $state(false);
  const kernelState = $derived.by(() => { void executionRevision; return execution?.state ?? 'stopped'; });
  const kernelMessage = $derived.by(() => { void executionRevision; return execution?.message ?? ''; });
  const python = $derived.by(() => { void executionRevision; return execution?.python ?? ''; });
  const busy = $derived(kernelState === 'busy' || kernelState === 'starting');
  function dragStart(event: DragEvent, id: string) {
    if (!event.dataTransfer) return; dragging = id;
    if (!controller.selected.has(id)) controller.select(id);
    dragY = event.clientY;
    dragTimer = setInterval(() => {
      if (!scroll) return; const rect = scroll.getBoundingClientRect();
      if (dragY < rect.top + 60) scroll.scrollTop -= Math.min(24, (rect.top + 60 - dragY) / 3);
      else if (dragY > rect.bottom - 60) scroll.scrollTop += Math.min(24, (dragY - rect.bottom + 60) / 3);
    }, 16);
    event.dataTransfer.setData('application/x-setdown-notebook-cell', id); event.dataTransfer.effectAllowed = 'move';
  }
  function dragOver(event: DragEvent, id: string) {
    if (!dragging) return; event.preventDefault(); dragY = event.clientY;
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    dropTarget = id; const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    dropAfter = event.clientY > rect.top + rect.height / 2;
  }
  function dragEnd() { clearInterval(dragTimer); dragTimer = undefined; dragging = undefined; dropTarget = undefined; }
  function drop(event: DragEvent, id: string) {
    if (!dragging || dropTarget !== id) return; event.preventDefault();
    const index = cells.findIndex(cell => cell.id === id);
    controller.move(dropAfter ? cells[index + 1]?.id : id); dragEnd();
  }
  const cells = $derived.by(() => { void revision; return [...entry.document.cells]; });
  $effect(() => {
    if (!active) { presented = false; pendingCells = new Set(cells.map(cell => cell.id)); }
    else if (!presented) {
      const ids = new Set(cells.map(cell => cell.id)), next = new Set([...pendingCells].filter(id => ids.has(id)));
      if (next.size !== pendingCells.size) pendingCells = next;
    }
  });
  const canUndo = $derived.by(() => { void revision; return entry.document.canUndo; });
  const canRedo = $derived.by(() => { void revision; return entry.document.canRedo; });
  let matchCase = $state(false), regex = $state(false), searchScope = $state('source'), replacement = $state('');
  let outline = $state(false), variables = $state(false), commandOpen = $state(false), commandFilter = $state(''), toolBusy = $state(false), notice = $state(''), remote = $state(false), remoteUrl = $state('');
  let stickyEnabled = $state(false);
  let inputValue = $state(''), sticky = $state(''), scrollFrame = 0, lastDelete = 0;
  const inputRequest = $derived.by(() => { void executionRevision; return execution?.inputRequest; });
  $effect(() => { void inputRequest?.request; inputValue = ''; });
  const headings = $derived(notebookHeadings(cells));
  const hiddenSections = $derived.by(() => {
    void controllerRevision; const hidden = new Set<string>(); let foldedLevel = 0;
    for (const cell of cells) {
      const heading = headings.find(item => item.id === cell.id);
      if (heading && foldedLevel && heading.level <= foldedLevel) foldedLevel = 0;
      if (foldedLevel) hidden.add(cell.id);
      if (heading && controller.foldedSections.has(cell.id) && !foldedLevel) foldedLevel = heading.level;
    }
    return hidden;
  });
  let searchBusy = $state(false), pendingFind: number | null = null;
  type Match = { id: string; range: M.IRange; snippet: string };
  let searchResult = $state<{ matches: Match[]; error: string }>({ matches: [], error: '' });
  $effect(() => {
    if (!search || !searchOpen) { searchBusy = false; searchResult = { matches: [], error: '' }; return; }
    searchBusy = true; searchResult = { matches: [], error: '' };
    const options = { query: search, regex, matchCase }, scope = searchScope;
    const sources = cells.map(cell => ({ id: cell.id, version: cell.version, text: scope === 'outputs' ? (cell.clearOutputs ? '' : outputText(cell.outputs))
      : scope === 'rendered' ? (cell.kind === 'markdown' ? markdownText(cell.source) : '') : cell.source }));
    let worker: Worker | undefined, timeout: ReturnType<typeof setTimeout> | undefined;
    const debounce = setTimeout(() => {
      worker = new SearchWorker();
      timeout = setTimeout(() => { worker?.terminate(); searchBusy = false; searchResult = { matches: [], error: 'Search took too long. Simplify the expression.' }; }, 2000);
      worker.onmessage = event => { clearTimeout(timeout); searchBusy = false; searchResult = event.data; worker?.terminate(); matchIndex = -1; if (pendingFind !== null) { const delta = pendingFind; pendingFind = null; void tick().then(() => find(delta)); } };
      worker.onerror = () => { clearTimeout(timeout); searchBusy = false; searchResult = { matches: [], error: 'Could not search this notebook.' }; worker?.terminate(); };
      worker.postMessage({ cells: sources, options, source: scope === 'source' });
    }, 100);
    return () => { clearTimeout(debounce); clearTimeout(timeout); worker?.terminate(); };
  });
  const matches = $derived(searchResult.matches);
  function replaceAll() {
    if (!search || searchScope !== 'source') return;
    const worker = new SearchWorker();
    const timeout = setTimeout(() => { worker.terminate(); actionError = 'Replacement took too long. Simplify the expression.'; }, 2000);
    worker.onmessage = event => {
      clearTimeout(timeout); worker.terminate();
      try { if (event.data.error) throw Error(event.data.error); entry.document.editSources(event.data.edits); notice = 'Replaced source matches. Undo cell operation restores all affected cells.'; }
      catch (error) { actionError = String(error); }
    };
    worker.onerror = () => { clearTimeout(timeout); worker.terminate(); actionError = 'Could not replace notebook source.'; };
    worker.postMessage({ cells: cells.map(cell => ({ id: cell.id, version: cell.version, text: cell.source })), options: { query: search, regex, matchCase }, source: true, replacement });
  }
  function toggleSection(id: string) { if (controller.foldedSections.has(id)) controller.foldedSections.delete(id); else controller.foldedSections.add(id); controller.changed(); }
  function scrolled() {
    if (!scroll) return; controller.scrollTop = scroll.scrollTop;
    if (!stickyEnabled) { sticky = ''; return; }
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0; if (!scroll) return; const top = scroll.getBoundingClientRect().top;
      let title = '';
      for (const heading of headings) {
        const cell = scroll.querySelector(`[data-cell-id="${heading.id}"]`);
        if (cell && !hiddenSections.has(heading.id) && cell.getBoundingClientRect().top < top + 20) title = heading.text;
      }
      sticky = title;
    });
  }
  async function trace(target: TraceTarget, origin: string) {
    const range = offsetRange('', 0); range.startLineNumber = range.endLineNumber = target.line;
    if (target.file) {
      const file = await desktop.notebook.resolveTraceFile(path, target.file);
      await openFile(file, range);
    } else {
      const candidates = cells.filter(cell => cell.executionCount === target.count && !cell.clearOutputs);
      const current = candidates.filter(cell => execution?.cells.has(cell.id));
      const cell = candidates.find(cell => cell.id === origin) ?? (current.length === 1 ? current[0] : candidates.length === 1 ? candidates[0] : undefined);
      if (!cell) { actionError = 'This traceback refers to a cell execution that is no longer in this notebook.'; return; }
      if (cell.source !== (cell.executedSource ?? cell.originalSource)) notice = 'This cell changed after the error. The traceback line belongs to its earlier execution.';
      await showCell(cell.id, range);
    }
  }
  async function tool(action: NotebookTool) {
    if (toolBusy) return; toolBusy = true; actionError = ''; notice = '';
    const versions = cells.map(cell => ({ id: cell.id, version: cell.version }));
    try {
      const result = await desktop.notebook.tool(path, entry.document.serialize(), action);
      if (result.source) {
        const formatted = new NotebookDocument(result.source);
        if (formatted.error || formatted.cells.length !== versions.length) throw Error('Formatter returned an incompatible notebook.');
        entry.document.editSources(versions.map((cell, i) => ({ ...cell, source: formatted.cells[i].source })));
      }
      notice = result.message ?? (result.path ? `Saved ${result.path}` : action === 'jupyterlab' ? 'JupyterLab uses its own kernel. Save there before returning to Setdown.' : '');
    } catch (error) { actionError = String(error); } finally { toolBusy = false; }
  }
  const commands = [
    ['analysis', 'Python analysis settings'], ['problems', 'Show problems in open files'],
    ['undo', 'Undo cell operation'], ['redo', 'Redo cell operation'], ['outline', 'Toggle outline'], ['variables', 'Toggle variables'], ['reset', 'Reset kernel'],
    ['run-above', 'Run cells above'], ['run-below', 'Run from current cell to end'], ['restart-all', 'Restart kernel and run all'],
    ['clear-all', 'Clear all outputs'], ['collapse-inputs', 'Collapse all inputs'], ['expand-inputs', 'Expand all inputs'],
    ['collapse-outputs', 'Collapse all outputs'], ['expand-outputs', 'Expand all outputs'], ['split', 'Split cell at cursor'], ['join', 'Join selected adjacent cells'],
    ['insert-above', 'Insert code cell above'], ['insert-below', 'Insert code cell below'], ['code', 'Convert selected cell to code'], ['markdown', 'Convert selected cell to Markdown'],
    ['move-up', 'Move selected cells up'], ['move-down', 'Move selected cells down'], ['line', 'Toggle cell line numbers'], ['lines', 'Toggle all line numbers'],
    ['wrap-code', 'Toggle code word wrap'], ['wrap-output', 'Toggle output word wrap'], ['sticky', 'Toggle sticky headings'],
    ['rename', 'Rename symbol across cells'], ['fix', 'Apply code action at cursor'], ['format', 'Format notebook with Ruff'], ['fix-code', 'Apply Ruff safe fixes across cells'],
    ['export-html', 'Save as HTML…'], ['export-markdown', `${SAVE_AS_MARKDOWN}…`], ['export-script', 'Save as script…'], ['export-webpdf', `${SAVE_AS_PDF}…`],
    ['diff', 'Compare notebook with Git HEAD'], ['jupyterlab', 'Open JupyterLab: widgets, plots and debugger'], ['stop-tools', 'Stop external notebook sessions'], ['remote', 'Connect to remote JupyterLab'], ['install-tools', 'Install notebook tools'],
  ];
  async function command(id: string) {
    commandOpen = false; actionError = ''; const index = cells.findIndex(cell => cell.id === controller.active);
    try {
      if (id === 'undo') entry.document.undo();
      else if (id === 'analysis') analysisOpen = true;
      else if (id === 'problems' && surface) await client?.showProblems(surface, () => { if (active) surface?.focus(); });
      else if (id === 'redo') entry.document.redo();
      else if (id === 'outline') outline = !outline;
      else if (id === 'wrap-code') { controller.wrapCode = !controller.wrapCode; controller.changed(); }
      else if (id === 'wrap-output') { controller.wrapOutput = !controller.wrapOutput; controller.changed(); }
      else if (id === 'sticky') { stickyEnabled = !stickyEnabled; scrolled(); }
      else if (id === 'variables') variables = !variables;
      else if (id === 'reset') await execution?.shutdown();
      else if (id === 'run-above') await execution?.run(cells.slice(0, Math.max(0, index)).map(cell => cell.id));
      else if (id === 'run-below') await execution?.run(cells.slice(Math.max(0, index)).map(cell => cell.id));
      else if (id === 'restart-all') { await execution?.shutdown(); await execution?.run(); }
      else if (id === 'clear-all') entry.document.clearMany();
      else if (/^(collapse|expand)-(inputs|outputs)$/.test(id)) controller.collapseAll(id.endsWith('inputs') ? 'input' : 'output', id.startsWith('collapse'));
      else if (id === 'split' || id === 'join') { const next = id === 'split' ? controller.split() : controller.join(); if (next) await showCell(next, offsetRange('', 0)); }
      else if (id === 'insert-above') { const next = controller.insert('code'); entry.document.moveManyBefore([next], cells[index]?.id); await showCell(next, offsetRange('', 0)); }
      else if (id === 'insert-below') await showCell(controller.insert('code'), offsetRange('', 0));
      else if ((id === 'code' || id === 'markdown') && controller.active) entry.document.convert(controller.active, id);
      else if (id === 'line' || id === 'lines') controller.lineNumbers(id === 'line' ? controller.active : undefined);
      else if (id === 'move-up' || id === 'move-down') {
        const indices = cells.map((cell, i) => selected.has(cell.id) ? i : -1).filter(i => i >= 0);
        const before = id === 'move-up' ? cells[Math.max(0, Math.min(...indices) - 1)]?.id : cells[Math.max(...indices) + 2]?.id; controller.move(before);
      } else if (id === 'stop-tools') { await desktop.notebook.cancelTools(path); notice = 'External notebook servers stopped.'; }
      else if (id === 'remote') remote = true;
      else if (id === 'rename') renameOpen = true;
      else if (id === 'fix') { codeActions = await client?.actions(controller.active, controller.cursors.get(controller.active ?? '') ?? 0) ?? []; actionsOpen = true; }
      else await tool(id as NotebookTool);
    } catch (error) { actionError = String(error); }
  }
  let renameOpen = $state(false), newName = $state(''), actionsOpen = $state(false), codeActions = $state<{ title: string; apply(): void }[]>([]);
  async function rename() {
    try { await client?.rename(controller.active, controller.cursors.get(controller.active ?? '') ?? 0, newName); renameOpen = false; }
    catch (error) { actionError = String(error); }
  }
  async function showCell(id: string, range: M.IRange, edit = true) { if (hiddenSections.has(id)) { controller.foldedSections.clear(); controller.changed(); } onfocus(); if (edit) controller.select(id); reveal = { id, range, edit, sequence: (reveal?.sequence ?? 0) + 1 }; await tick(); }
  function find(delta = 0) {
    if (searchBusy) { pendingFind = delta; return; }
    if (!matches.length) return;
    matchIndex = matchIndex < 0 ? (delta < 0 ? matches.length - 1 : 0) : (matchIndex + delta + matches.length) % matches.length;
    const match = matches[matchIndex]; if (searchScope === 'outputs') { controller.collapsedOutputs.delete(match.id); controller.changed(); notice = match.snippet; }
    void showCell(match.id, match.range, false);
  }
  function isEditing(target: EventTarget | null): boolean {
    return target instanceof Element && !!target.closest('.monaco-editor, input, textarea, select, [contenteditable="true"]');
  }
  function selectCell(id: string, event?: MouseEvent) { controller.select(id, event?.shiftKey, event?.ctrlKey || event?.metaKey); }
  async function runNext(id: string, insert: boolean) {
    const index = cells.findIndex(cell => cell.id === id);
    if (cells[index]?.kind === 'code') void execution?.run([id]);
    const created = insert || !cells[index + 1];
    const next = created ? controller.insert(!insert && cells[index]?.kind === 'markdown' ? 'markdown' : 'code', id) : cells[index + 1].id;
    controller.select(next);
    await showCell(next, { startLineNumber: 1, endLineNumber: 1, startColumn: 1, endColumn: 1 }, created);
    if (!created) scroll?.querySelector<HTMLElement>(`[data-cell-id="${next}"]`)?.focus({ preventScroll: true });
  }
  function clipboard(event: ClipboardEvent) {
    if (!active || isEditing(event.target) || !event.clipboardData || window.getSelection()?.toString()) return;
    try {
      if (event.type === 'paste') {
        const text = event.clipboardData.getData('application/x-setdown-notebook-cells') || event.clipboardData.getData('text/plain');
        if (!text.trimStart().startsWith('{') || !text.includes('"nbformat"')) return;
        controller.paste(text);
      } else {
        if (!controller.selected.size) return;
        const text = controller.copy();
        event.clipboardData.setData('application/x-setdown-notebook-cells', text); event.clipboardData.setData('text/plain', text);
        if (event.type === 'cut') controller.remove();
      }
      event.preventDefault(); event.stopPropagation();
    } catch (error) { actionError = String(error); }
  }
  function keydown(event: KeyboardEvent) {
    if (!active || event.isComposing || (event.target instanceof Element && event.target.closest('[data-notebook-menu]'))) return;
    const mod = event.ctrlKey || event.metaKey, key = event.key.toLowerCase();
    if (mod && key === 'f') {
      event.preventDefault(); event.stopPropagation(); searchOpen = true; void tick().then(() => { searchInput?.focus(); searchInput?.select(); }); return;
    }
    if (mod && event.shiftKey && key === 'p') { event.preventDefault(); event.stopPropagation(); commandOpen = !commandOpen; return; }
    if (mod && event.shiftKey && key === '-') { event.preventDefault(); void command('split'); return; }
    if (key === 'f2') { event.preventDefault(); void command('rename'); return; }
    if (isEditing(event.target)) return;
    // Native action activation belongs to the focused control, not whichever
    // cell was previously selected. The gutter selector still owns command mode.
    if (key === 'enter' && !mod && !event.shiftKey && !event.altKey && event.target instanceof Element
      && event.target.closest('button:not(.execution), a[href], summary')) return;
    const index = cells.findIndex(cell => cell.id === controller.active);
    if ((key === 'arrowdown' || key === 'arrowup') && !mod && !event.altKey) {
      const next = cells[Math.max(0, Math.min(cells.length - 1, index + (key === 'arrowup' ? -1 : 1)))];
      if (next) { controller.select(next.id, event.shiftKey); void showCell(next.id, { startLineNumber: 1, endLineNumber: 1, startColumn: 1, endColumn: 1 }, false); }
    } else if (mod && key === 'a') {
      if (cells.length) { controller.select(cells[0].id); controller.select(cells.at(-1)!.id, true); }
    } else if (key === 'delete' || key === 'backspace') controller.remove();
    else if (mod && key === 'z') { if (event.shiftKey) entry.document.redo(); else entry.document.undo(); }
    else if (key === 'enter' && controller.active) {
      if (event.shiftKey || event.altKey) void runNext(controller.active, event.altKey);
      else if (mod) void execution?.run([...controller.selected]);
      else void showCell(controller.active, { startLineNumber: 1, endLineNumber: 1, startColumn: 1, endColumn: 1 });
    } else if (!mod && !event.altKey && ['a', 'b', 'm', 'y', 'l', 'd'].includes(key)) {
      if (key === 'd') { if (lastDelete > 0 && performance.now() - lastDelete < 600) { controller.remove(); lastDelete = 0; } else lastDelete = performance.now(); }
      else void command(({ a: 'insert-above', b: 'insert-below', m: 'markdown', y: 'code', l: event.shiftKey ? 'lines' : 'line' } as Record<string, string>)[key]);
    } else if (event.altKey && (key === 'arrowup' || key === 'arrowdown')) void command(key === 'arrowup' ? 'move-up' : 'move-down');
    else return;
    event.preventDefault(); event.stopPropagation();
  }
  // The location bar shows this where other documents show their language status.
  // Like a document's Code support, the panel leaves on a click elsewhere or on Escape.
  $effect(() => {
    if (!analysisOpen) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Element && !event.target.closest('.analysis-popover, .support-button')) analysisOpen = false;
    };
    // Escape keeps its meaning for whatever has focus; the panel only goes with it.
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') analysisOpen = false; };
    window.addEventListener('pointerdown', outside, true); window.addEventListener('keydown', escape, true);
    return () => { window.removeEventListener('pointerdown', outside, true); window.removeEventListener('keydown', escape, true); };
  });
  // Published and withdrawn by one run of one effect: the run that withdraws a status
  // is the one that put it there, however often the tab list is republished, and a
  // surface that replaces this one for the same tab keeps what it published itself.
  $effect(() => {
    if (entry.document.language !== 'python') return;
    const tab = tabId, status: NotebookAnalysisStatus = { state: language, open: analysisOpen, toggle: () => { analysisOpen = !analysisOpen; } };
    notebookAnalysisStatus.set(tab, status);
    return () => { if (notebookAnalysisStatus.get(tab) === status) notebookAnalysisStatus.delete(tab); };
  });
  onMount(() => {
    let disposed = false;
    const stopAnchor = scroll ? anchorNotebookScroll(scroll) : () => {};
    const navigateCell = (event: Event) => {
      const target = (event as CustomEvent<{ id: string; cellId: string; range: M.IRange }>).detail;
      if (target?.id === entry.id && entry.document.cells.some(cell => cell.id === target.cellId)) void showCell(target.cellId, target.range);
    };
    window.addEventListener('setdown:notebook-location', navigateCell);
    const findNotebook = () => { if (active) { searchOpen = true; void tick().then(() => searchInput?.focus()); } };
    window.addEventListener('setdown:notebook-find', findNotebook);
    revision = entry.document.revision;
    execution = entry.execution ??= new NotebookExecution(desktop.notebook, entry.document, entry.id, path);
    void refreshEnvironments();
    const selectionChanges = controller.subscribe(() => controllerRevision++);
    if (scroll) scroll.scrollTop = controller.scrollTop;
    const environmentChanges = desktop.language.onEvent(event => {
      if (event.type !== 'environment' || event.language !== 'python') return;
      const file = path.replaceAll('\\', '/'), root = event.root.replaceAll('\\', '/').replace(/\/$/, '');
      if (file.startsWith(root + '/')) void refreshEnvironments(true);
    });
    const executionChanges = execution.subscribe(() => { executionRevision++; });
    const unsubscribe = entry.document.subscribe(() => { revision = entry.document.revision; });
    const updateZoom = (id?: string) => { if (!id || id === entry.id) factor = textZoomFactor(entry.id); };
    updateZoom(); const zoom = onTextZoom(updateZoom);
    const updateTheme = (next: PreviewThemeId) => { theme = next; if (api) applyMonacoTheme(api, next); };
    const themes = desktop.onThemeChanged(snapshot => updateTheme(snapshot.id));
    void Promise.all([loadMonaco(), desktop.getTheme()])
      .then(([monaco, snapshot]) => {
        if (disposed) return;
        registerMonacoThemes(monaco);
        theme = snapshot.id; api = monaco; applyMonacoTheme(monaco, theme);
      }).catch(error => { if (!disposed) loadError = String(error); });
    return () => { stopAnchor(); window.removeEventListener('setdown:notebook-location', navigateCell); window.removeEventListener('setdown:notebook-find', findNotebook); disposed = true; cancelAnimationFrame(scrollFrame); dragEnd(); selectionChanges(); unsubscribe(); executionChanges(); environmentChanges(); themes(); zoom(); };
  });
  $effect(() => {
    if (!api || !environmentReady || entry.document.error || entry.document.language !== 'python') return;
    const file = documentPath, owner = entry, monaco = api, environment = selectedPython;
    const current = untrack(() => new NotebookLanguage(monaco, desktop.language, owner, file, value => { language = value; analysisContext = client?.analysisContext; analysisDetails = client?.context ?? []; analysisMessage = client?.message ?? ''; analysisStopped = value === 'failed' && client?.stopped ? notebookAnalysisStopped(client.issue) : undefined; analysisObservation = client?.observation ?? 'Waiting for current diagnostics.'; }, (uri, selection) => openFile(api!.Uri.parse(uri).fsPath, selection), showCell, environment));
    client = current;
    return () => { current.dispose(); if (client === current) client = undefined; };
  });
  $effect(() => { execution?.setPath(documentPath); });
</script>

<!-- Key capture is scoped to this notebook, including its embedded editors. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="notebook-surface" bind:this={surface} data-notebook-language={language} onfocusin={() => onfocus()} onkeydowncapture={keydown} oncopy={clipboard} oncut={clipboard} onpaste={clipboard} style:font-size={`${14 * factor}px`} style:--notebook-code-font={api?.editor.EditorOptions.fontFamily.defaultValue}>
  <div class="notebook-toolbar" role="toolbar" aria-label="Notebook">
    <button onclick={() => controller.insert('code')} disabled={!!entry.document.error} aria-label="+ Code"><NotebookIcon name="add" /> Code</button>
    <button onclick={() => controller.insert('markdown')} disabled={!!entry.document.error} aria-label="+ Markdown"><NotebookIcon name="add" /> Markdown</button>
    <button class="secondary-tool" title="Undo the last cell operation (text uses editor Undo)" aria-label="Undo cell operation" disabled={!canUndo} onclick={() => entry.document.undo()}>↶</button>
    <button class="secondary-tool" title="Redo cell operation" aria-label="Redo cell operation" disabled={!canRedo} onclick={() => entry.document.redo()}>↷</button>
    <button class="secondary-tool" onclick={() => outline = !outline} aria-pressed={outline}>Outline</button>
    <button class="secondary-tool" onclick={() => { if (surface) void client?.showProblems(surface, () => { if (active) surface?.focus(); }); }}>Problems</button>
    <button class="secondary-tool" onclick={() => variables = !variables} aria-pressed={variables}>Variables</button>
    <button class="commands-button" onclick={() => commandOpen = !commandOpen} aria-expanded={commandOpen} aria-label="Commands…" title="Notebook commands"><NotebookIcon name="more" /></button>
    {#if toolBusy}<span role="status">Notebook tool running…</span><button onclick={() => desktop.notebook.cancelTools(path)}>Cancel tool</button>{/if}
    <span class="summary">{cells.length} cells · {entry.document.language}</span>
    {#if entry.document.language === 'python' && !entry.document.error}
      <button aria-label="Run all cells" onclick={() => execution?.run()} title="Run all cells"><NotebookIcon name="runAll" /><span class="tool-label">Run All</span></button>
      {#if busy}<button aria-label="Interrupt kernel" onclick={() => execution?.interrupt()} title="Interrupt kernel"><NotebookIcon name="stop" /><span class="tool-label">Interrupt</span></button>{/if}
      <button class="secondary-tool" title="Discard Python variables and stop the kernel. Run starts a fresh kernel." onclick={() => execution?.shutdown()} disabled={kernelState === 'stopped'}>Reset kernel</button>
      <div class="execution-note" title={selectedPython || python || 'Choose Python with ipykernel installed'}>
      <span aria-hidden="true"><NotebookIcon name="kernel" />{selectedPython ? environmentLabel : 'Select Python…'}</span>
      <select aria-label="Python environment" value={selectedPython ?? ''} onchange={event => void chooseEnvironment(event.currentTarget.value)}>
        <option value="" disabled>Select Python…</option>
        {#if selectedPython && !environments.candidates.some(item => item.path === selectedPython)}<option value={selectedPython}>{selectedPython} (unavailable)</option>{/if}
        {#each environments.candidates as candidate}<option value={candidate.path}>{candidate.name} · {candidate.source} · {candidate.path}</option>{/each}
        <option value="__choose__">Choose executable…</option>
      </select>
      </div>
      <span class="kernel-state" role="status" aria-label={`Kernel ${kernelState}`} title={`Kernel ${kernelState}`}>{#if busy}<NotebookIcon name="sync" spinning />{:else if kernelState === 'idle'}<NotebookIcon name="check" />{/if}<span class="kernel-state-text">{kernelState}</span></span>
    {/if}
  </div>
  <!-- Monaco styles its popups under .monaco-editor; see NotebookCell's overflowWidgetsDomNode. -->
  <div class="notebook-overflow-widgets monaco-editor"></div>
  {#if analysisOpen}<div class="analysis-popover" role="region" aria-label="Notebook Python analysis">
    <header><h3>Python analysis</h3><button aria-label="Close" onclick={() => analysisOpen = false}>×</button></header>
    <p class="analysis-status" role="status">{applying ? `Applying ${applying}: analysis is restarting…` : analysisStopped ? analysisStopped.title : `${language || 'starting'} · ${analysisObservation}`}</p>
    {#if analysisStopped}{#if analysisStopped.description}<p role="status">{analysisStopped.description}</p>{/if}<details><summary>Show log</summary><p>{analysisMessage}</p></details>
    {:else if analysisMessage}<p role="status">{analysisMessage}</p>{/if}
    {#if checking}
      <PythonCheckingLevel {checking} busy={analysisBusy} select={value => void setChecking(value)} />
    {/if}
    <details><summary>Analysis environment and settings</summary>{#each analysisDetails as item}<p>{item}</p>{/each}</details>
    <footer>
      <button onclick={() => { if (surface) void client?.showProblems(surface, () => { if (active) surface?.focus(); }); }}>Problems</button>
      <button onclick={() => void client?.restart().catch(error => actionError = String(error))}>Restart analysis</button>
    </footer>
  </div>{/if}
  {#if commandOpen}<div class="command-panel" role="region" aria-label="Notebook commands">
    <input aria-label="Filter notebook commands" placeholder="Filter commands…" bind:value={commandFilter} onkeydown={event => { if (event.key === 'Escape') commandOpen = false; }} />
    {#each commands.filter(([, label]) => label.toLowerCase().includes(commandFilter.toLowerCase())) as [id, label]}<button disabled={toolBusy} onclick={() => command(id)}>{label}</button>{/each}
  </div>{/if}
  {#if renameOpen}<form class="notebook-search" onsubmit={event => { event.preventDefault(); void rename(); }}><input aria-label="New symbol name" bind:value={newName} /><button>Rename across cells</button><button type="button" onclick={() => renameOpen = false}>Cancel</button></form>{/if}
  {#if actionsOpen}<div class="notebook-search">{#each codeActions as action}<button onclick={() => { try { action.apply(); actionsOpen = false; } catch (error) { actionError = String(error); } }}>{action.title}</button>{:else}<span>No safe notebook code action is available here.</span>{/each}<button onclick={() => actionsOpen = false}>Close</button></div>{/if}
  {#if remote}<form class="notebook-search" onsubmit={event => { event.preventDefault(); try { const url = new URL(remoteUrl); if (!['https:', 'http:'].includes(url.protocol)) throw Error('Use a JupyterLab HTTP(S) URL.'); void desktop.openLink(url.href); remoteUrl = ''; remote = false; } catch (error) { actionError = String(error); } }}>
    <input aria-label="Remote JupyterLab URL" placeholder="https://server/lab?token=…" bind:value={remoteUrl} /><button>Connect</button><button type="button" onclick={() => remote = false}>Cancel</button><span>Uses the remote server’s files and kernels.</span>
  </form>{/if}
  {#if notice}<div class="notebook-notice" role="status">{notice}<button onclick={() => notice = ''}>×</button></div>{/if}
  {#if inputRequest && execution}<form class="notebook-search" onsubmit={event => { event.preventDefault(); const value = inputValue; inputValue = ''; void execution!.answerInput(value).catch(error => actionError = String(error)); }}>
    <label>{inputRequest.prompt}<input aria-label="Kernel input" type={inputRequest.password ? 'password' : 'text'} autocomplete="off" bind:value={inputValue} /></label><button>Send input</button><button type="button" onclick={() => { inputValue = ''; void execution?.interrupt(); }}>Interrupt</button>
  </form>{/if}
  {#if actionError}<div class="kernel-error" role="alert">{actionError}<button aria-label="Dismiss notebook error" onclick={() => actionError = ''}>×</button></div>{/if}
  {#if kernelMessage}<div class="kernel-error" role="alert">{kernelMessage}</div>{/if}
  {#if searchOpen}
    <div class="notebook-search">
      <input aria-label="Find in notebook" placeholder="Find in notebook" bind:this={searchInput} bind:value={search}
        oninput={() => { matchIndex = -1; }} onkeydown={event => { if (event.key === 'Enter') find(event.shiftKey ? -1 : 1); if (event.key === 'Escape') { event.stopPropagation(); searchOpen = false; } }} />
      <select aria-label="Notebook search scope" bind:value={searchScope}><option value="source">Source</option><option value="outputs">Outputs</option><option value="rendered">Rendered Markdown</option></select>
      <button aria-pressed={matchCase} aria-label="Match case" title="Match case" onclick={() => matchCase = !matchCase}>Aa</button><button aria-pressed={regex} aria-label="Regular expression" title="Regular expression" onclick={() => regex = !regex}>.*</button>
      <span>{matches.length ? Math.min(matchIndex + 1, matches.length) : 0} / {matches.length}</span>
      <button aria-label="Previous notebook match" title="Previous match (Shift+Enter)" onclick={() => find(-1)}>↑</button><button aria-label="Next notebook match" title="Next match (Enter)" onclick={() => find(1)}>↓</button>
      <button aria-label="Close find" title="Close find (Esc)" onclick={() => searchOpen = false}>×</button>
    </div>
    {#if searchResult.error}<p role="alert">{searchResult.error}</p>{/if}
    {#if searchScope === 'source'}<div class="notebook-replace"><input aria-label="Replace in notebook" placeholder="Replace source matches" bind:value={replacement} /><button disabled={!matches.length} onclick={replaceAll}>Replace all</button></div>{/if}
    {#if matchIndex >= 0 && matches[matchIndex] && searchScope !== 'source'}<div class="search-snippet">{matches[matchIndex].snippet}</div>{/if}
  {/if}
  {#if outline}<nav class="notebook-outline" aria-label="Notebook outline">{#each headings as heading}<span style:padding-left={`${(heading.level - 1) * 12}px`}><button aria-label="Toggle notebook section" aria-expanded={!controller.foldedSections.has(heading.id)} onclick={() => toggleSection(heading.id)}>{controller.foldedSections.has(heading.id) ? '▸' : '▾'}</button><button onclick={() => showCell(heading.id, { startLineNumber: heading.line, endLineNumber: heading.line, startColumn: 1, endColumn: 1 }, false)}>{heading.text}</button></span>{/each}</nav>{/if}
  {#if sticky}<div class="notebook-sticky">{sticky}</div>{/if}
  <div class="notebook-scroll" class:preparing={!presented && !loadError && !entry.document.error} aria-busy={!presented && !loadError && !entry.document.error} bind:this={scroll} onscroll={scrolled}>
    {#if entry.document.error}
      <div class="notebook-error" role="alert"><h3>Notebook could not be edited</h3><p>{entry.document.error}</p><p>The original file has not been changed.</p>
        <pre>{entry.document.original.slice(0, 200_000)}</pre></div>
    {:else if loadError}<p role="alert">Could not load the cell editor: {loadError}</p>
    {:else}
      {#if cells.length}<div class="insert-toolbar" role="group" aria-label="Insert cell at start"><button onclick={() => { const id = controller.insert('code'); entry.document.moveManyBefore([id], cells[0]?.id); void showCell(id, offsetRange('', 0)); }}><NotebookIcon name="add" /> Code</button><button onclick={() => { const id = controller.insert('markdown'); entry.document.moveManyBefore([id], cells[0]?.id); void showCell(id, offsetRange('', 0)); }}><NotebookIcon name="add" /> Markdown</button></div>{/if}
      {#each cells as cell (cell.id)}
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div class="cell-drop" hidden={hiddenSections.has(cell.id)} oncontextmenu={event => { if (event.target instanceof Element && event.target.closest('.cell-toolbar, .cell-gutter')) { event.preventDefault(); controller.select(cell.id); commandOpen = true; } }} class:drop-before={dropTarget === cell.id && !dropAfter} class:drop-after={dropTarget === cell.id && dropAfter}
          ondragover={event => dragOver(event, cell.id)} ondrop={event => drop(event, cell.id)}>
        <NotebookCell onready={cellReady} {entry} {cell} {revision} {api} {active} {path} {desktop} {theme} {factor} {onfocus} {reveal} ontrace={target => trace(target, cell.id)} lineNumbers={controllerRevision >= 0 && controller.visibleLineNumbers.has(cell.id)} wordWrap={controllerRevision >= 0 && controller.wrapCode} outputWordWrap={controllerRevision >= 0 && controller.wrapOutput} onmodel={() => client?.updateMarkers()}
          selected={selected.has(cell.id)} collapsedInput={controllerRevision >= 0 && controller.collapsedInputs.has(cell.id)} collapsedOutput={controllerRevision >= 0 && controller.collapsedOutputs.has(cell.id)}
          onselect={event => selectCell(cell.id, event)} onrunNext={insert => void runNext(cell.id, insert)} duration={executionRevision >= 0 ? execution?.durations.get(cell.id) : undefined}
          run={() => execution?.run([cell.id])} executionState={executionRevision >= 0 ? execution?.cells.get(cell.id) : undefined}
          ondragstart={event => dragStart(event, cell.id)} ondragend={dragEnd} />
          <div class="insert-toolbar" role="group" aria-label="Insert cell below"><button onclick={() => showCell(controller.insert('code', cell.id), offsetRange('', 0))}><NotebookIcon name="add" /> Code</button><button onclick={() => showCell(controller.insert('markdown', cell.id), offsetRange('', 0))}><NotebookIcon name="add" /> Markdown</button></div>
        </div>
      {/each}
      {#if !cells.length}<div class="notebook-empty"><p>This notebook has no cells yet.</p><button onclick={() => controller.insert('code')}>Add a code cell</button></div>{/if}
    {/if}
  </div>
  {#if variables && execution}<NotebookVariables {execution} revision={executionRevision} close={() => variables = false} />{/if}
</div>

<style>
  .command-panel { position: absolute; right: 14px; top: 44px; z-index: 30; width: min(440px, 90%); max-height: 65%; overflow: auto; display: flex; flex-direction: column; background: var(--app-surface); border: 1px solid var(--app-border); padding: 8px; box-shadow: 0 8px 30px #0003; }
  .command-panel button { text-align: left; }
  .notebook-overflow-widgets { position: absolute; top: 0; left: 0; width: 0; height: 0; z-index: 20; }
  /* Same card as a document's Code support, under the language status of the location bar. */
  .analysis-popover { position: absolute; right: 8px; top: 6px; z-index: 30; width: min(420px, calc(100% - 28px)); max-height: 75%; overflow: auto; padding: 14px; background: var(--app-surface); border: 1px solid var(--app-border); border-radius: 8px; box-shadow: 0 8px 28px rgb(0 0 0 / .28); font-size: 12px; line-height: 1.5; }
  .analysis-popover header { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
  .analysis-popover h3 { flex: 1; margin: 0; font-size: 13px; }
  .analysis-popover header button { border: 0; font-size: 18px; padding: 0 5px; }
  .analysis-popover p { margin: 6px 0; overflow-wrap: anywhere; }
  .analysis-popover .analysis-status, .analysis-popover details p { color: var(--app-muted-text); font-size: 11px; }
  .analysis-popover details { margin: 10px 0; } .analysis-popover summary { cursor: pointer; }
  .analysis-popover footer { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 6px; margin-top: 10px; }
  .analysis-popover footer button { border: 1px solid var(--app-border); border-radius: 4px; padding: 5px 8px; }
  .notebook-outline { display: flex; flex-direction: column; max-height: 180px; overflow: auto; padding: 6px 16px; border-bottom: 1px solid var(--app-border); font-size: 12px; }
  .notebook-sticky, .notebook-notice, .search-snippet { padding: 5px 16px; background: var(--app-surface); font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere; }
  .notebook-sticky { border-bottom: 1px solid var(--app-border); }
  .cell-drop[hidden] { display: none; }

  .cell-drop { position: relative; }
  .drop-before::before, .drop-after::after { content: ''; position: absolute; height: 3px; background: var(--app-accent); left: 0; right: 0; z-index: 1; pointer-events: none; }
  .drop-before::before { top: -9px; } .drop-after::after { bottom: -9px; }
  .kernel-error { padding: 8px 16px; color: var(--app-danger-text); font-size: 12px; overflow-wrap: anywhere; }
  .kernel-state { color: var(--notebook-secondary-text); white-space: nowrap; }
  .notebook-surface { display: flex; flex-direction: column; position: absolute; inset: 0; background: var(--app-editor-background); color: var(--app-text); min-width: 0; container-type: inline-size; }
  .notebook-toolbar { display: flex; align-items: center; gap: 4px; flex-wrap: nowrap; flex-shrink: 0; height: 34px; padding: 2px 8px; border-bottom: 1px solid var(--app-border); font-size: 13px; background: var(--app-surface); }
  button { font: inherit; color: var(--app-text); background: transparent; border: 1px solid transparent; border-radius: 3px; padding: 4px 8px; cursor: pointer; }
  button:hover:not(:disabled) { background: var(--app-hover); } button:disabled { opacity: var(--app-disabled-opacity, .4); cursor: default; }
  button:focus-visible { outline: 1px solid var(--app-focus-ring); }
  /* A switch that is on (Outline, Variables, match case) and a button whose list is open look pressed. */
  button[aria-pressed="true"], button[aria-expanded="true"] { background: var(--app-hover); border-color: var(--app-border); }
  select { font: inherit; background: var(--app-surface); color: var(--app-text); border: 1px solid var(--app-border); border-radius: 3px; padding: 4px; max-width: 300px; }
  .notebook-toolbar > button { display: inline-flex; align-items: center; gap: 4px; height: 26px; white-space: nowrap; }
  .summary { color: var(--notebook-secondary-text); margin-left: 8px; white-space: nowrap; }
  .execution-note { flex: 0 1 200px; position: relative; margin-left: auto; max-width: 200px; min-width: 50px; height: 26px; }
  .execution-note > span { display: flex; align-items: center; gap: 6px; padding: 4px 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .execution-note select { position: absolute; inset: 0; width: 100%; opacity: 0; cursor: pointer; }
  .execution-note:focus-within { outline: 2px solid var(--app-focus-ring); border-radius: 3px; }
  .execution-note:hover { background: var(--app-hover); }
  .notebook-scroll.preparing { visibility: hidden; }
  .notebook-scroll { overflow: auto; overflow-anchor: none; flex: 1; padding: 0 16px 0 8px; min-height: 0; scrollbar-gutter: stable; }
  /* Vertical scroll padding offsets sticky editors too. Keep document spacing
     in the scrolling flow so a long cell can meet the viewport's top edge. */
  .notebook-scroll::before, .notebook-scroll::after { content: ''; display: block; }
  .notebook-scroll::before { height: 6px; }
  .notebook-scroll::after { height: 100px; }
  @container (max-width: 1100px) { .summary { display: none; } }
  @container (max-width: 900px) { .notebook-toolbar > .secondary-tool { display: none; } }
  @container (max-width: 540px) { .notebook-toolbar { gap: 2px; padding-inline: 6px; font-size: 12px; } .notebook-toolbar button { padding-inline: 5px; } .execution-note { max-width: 120px; } .tool-label { display: none; } }
  .kernel-state-text { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .insert-toolbar { height: 24px; margin-left: 36px; display: flex; justify-content: center; align-items: center; gap: 8px; }
  .insert-toolbar button { display: inline-flex; align-items: center; gap: 3px; padding: 1px 6px; height: 22px; font-size: 12px; opacity: 0; }
  .insert-toolbar:hover button, .insert-toolbar:focus-within button { opacity: 1; }
  .notebook-empty { text-align: center; padding: 60px 12px; color: var(--app-muted-text); }
  .notebook-error pre { white-space: pre-wrap; overflow-wrap: anywhere; }
  .notebook-search, .notebook-replace { display: flex; align-items: center; gap: 5px; padding: 6px 14px; font-size: 12px; border-bottom: 1px solid var(--app-border); }
  input { min-width: 80px; flex: 1; background: var(--app-surface); color: var(--app-text); border: 1px solid var(--app-border); padding: 5px; }
</style>
