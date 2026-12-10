import assert from 'node:assert/strict';
import { test } from 'vitest';
import { WorkspaceZoom, nativeZoomBounds } from './workspace-zoom';
import { WheelZoomAccumulator, isTextZoomTarget, wheelZoomScope } from '../../preload/wheel-zoom';
import { ContentZoomInput } from '../../core/wheel-zoom';
import { appZoomStep, zoomForPrograms, zoomProgram, type ZoomProgram } from '../../core/zoom';
import { installZoomSettings } from './zoom-settings';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

function target(id: number) {
  const listeners = new Map<string, () => void>();
  return { id, factors: [] as number[], closed: false,
    isDestroyed() { return this.closed; },
    setZoomFactor(factor: number) { this.factors.push(factor); },
    on(event: string, fn: () => void) { listeners.set(event, fn); },
    once(event: string, fn: () => void) { listeners.set(event, fn); },
    emit(event: string) { if (event === 'destroyed') this.closed = true; listeners.get(event)?.(); },
  };
}

test('tab zoom isolates native targets, survives reload and composes with app zoom', () => {
  const zoom = new WorkspaceZoom(), a = target(1), b = target(2), shell = target(3);
  zoom.track(a, undefined, () => zoom.tabFactor('a'));
  zoom.track(b, undefined, () => zoom.tabFactor('b')); zoom.track(shell);
  const untouched = b.factors.length + shell.factors.length;
  zoom.changeTab('a', 2);
  assert.equal(a.factors.at(-1), 1.2); assert.equal(b.factors.at(-1), 1);
  assert.equal(b.factors.length + shell.factors.length, untouched);
  a.emit('did-finish-load'); assert.equal(a.factors.at(-1), 1.2);
  zoom.change(1); assert.equal(a.factors.at(-1), 1.32); assert.equal(b.factors.at(-1), 1.1);
  zoom.changeTab('b', -1); assert.equal(a.factors.at(-1), 1.32);
  assert.equal(b.factors.at(-1), 1.1 * .9);
  const restored = new WorkspaceZoom(); restored.restore(zoom.snapshot);
  assert.equal(restored.tabFactor('a'), 1.2); assert.equal(restored.tabFactor('b'), .9);
  assert.equal(restored.tabFactor('new'), 1);
  zoom.context(10, ['a', 'git-diff:review'], 'a');
  assert.equal(zoom.ownsTab(10, 'b'), false);
  assert.equal(zoom.ownsTab(10, 'git-diff:review:a'), true);
  zoom.changeTab('git-diff:review:a', 1);
  assert.equal(zoom.tabFactor('git-diff:review:b'), 1.1);
});

test('document history seeds only new tabs and records zoom, departure and last close in main event order', () => {
  const zoom = new WorkspaceZoom();
  zoom.initializeTab('a', '/one.ts');
  zoom.context(1, ['a'], 'a', { a: '/one.ts' });
  zoom.changeTab('a', { percent: 110 });
  assert.equal(zoom.settings.documents['/one.ts'], 110);
  zoom.changeTab('a', { percent: 70 });
  // A still-open document supplies the latest zoom to a new independent tab.
  zoom.initializeTab('b', '/one.ts');
  zoom.context(2, ['b'], 'b', { b: '/one.ts' });
  assert.equal(zoom.tabFactor('b'), .7);
  zoom.changeTab('b', { percent: 120 });
  assert.equal(zoom.tabFactor('a'), .7);
  zoom.context(1, ['a'], 'a', { a: '/one.ts' }); // Ordinary render/focus is not a save event.
  assert.equal(zoom.settings.documents['/one.ts'], 120);
  zoom.context(1, [], null); // Closing an unchanged older tab is nevertheless the latest event.
  assert.equal(zoom.settings.documents['/one.ts'], 70);
  zoom.initializeTab('c', '/one.ts');
  assert.equal(zoom.tabFactor('c'), .7);
  zoom.context(2, ['b'], 'b', { b: '/two.pdf' }); // Save the outgoing document, retain tab zoom.
  assert.equal(zoom.settings.documents['/one.ts'], 120);
  assert.equal(zoom.settings.documents['/two.pdf'], 120);
  assert.equal(zoom.tabFactor('b'), 1.2);
  zoom.changeTab('b', { percent: 85.25 });
  zoom.context(2, ['b'], 'b', { b: '/one.ts' });
  zoom.initializeTab('d', '/one.ts'); // The incoming document is remembered immediately too.
  assert.equal(zoom.tabFactor('d'), .8525);
  zoom.initializeTab('b', '/one.ts'); // Even a repeated initialization cannot reseed this ID.
  assert.equal(zoom.tabFactor('b'), .8525);
  assert.equal(zoom.settings.documents['/two.pdf'], 85.25);
  zoom.closeOwner(2);
  assert.equal(zoom.settings.documents['/one.ts'], 85.25);
  assert.equal(zoom.ownsTab(2, 'b'), false);
  assert.equal(zoom.tabFactor('c'), .7);
});

test('a tab\'s program is what it shows: a page, a PDF wherever it is read from, a folder, a picture, text', () => {
  assert.equal(zoomProgram({ kind: 'web', surface: 'web', page: {} }), 'web');
  assert.equal(zoomProgram({ kind: 'web', surface: 'web', page: { pdf: { token: 't' } } }), 'pdf');
  assert.equal(zoomProgram({ kind: 'folder', surface: 'folder' }), 'folder');
  assert.equal(zoomProgram({ kind: 'terminal', surface: 'terminal' }), 'terminal');
  assert.equal(zoomProgram({ kind: 'diff', surface: 'diff' }), 'text');
  for (const surface of ['viewer', 'editor']) assert.equal(zoomProgram({ surface }), 'text');
  for (const surface of ['pdf', 'image', 'video', 'office', 'notebook'] as const) assert.equal(zoomProgram({ kind: 'document', surface }), surface);
});

test('a tab keeps one zoom for each program it shows, and returns to it', () => {
  const zoom = new WorkspaceZoom(), view = target(31);
  let changes = 0;
  zoom.onChange = () => { changes++; };
  zoom.track(view, undefined, () => zoom.tabFactor('a'));
  // A picture at 60 %.
  zoom.initializeTab('a', '/shot.png');
  zoom.context(1, ['a'], 'a', { a: '/shot.png' }, { a: 'image' });
  zoom.changeTab('a', { percent: 60 });
  assert.equal(view.factors.at(-1), .6);
  // The tab goes to a page: a program it has not shown, so 100 %. The picture's 60 % is neither the page's nor lost.
  const before = changes;
  zoom.context(1, ['a'], 'a', {}, { a: 'web' });
  assert.equal(zoom.tabFactor('a'), 1);
  assert.equal(view.factors.at(-1), 1);
  assert.equal(changes, before + 1);
  assert.equal(zoom.settings.documents['/shot.png'], 60);
  zoom.changeTab('a', { percent: 130 });
  // A folder, which is another program again, and then a picture never seen: the tab's picture zoom.
  zoom.context(1, ['a'], 'a', {}, { a: 'folder' });
  assert.equal(zoom.tabFactor('a'), 1);
  zoom.changeTab('a', { percent: 90 });
  zoom.context(1, ['a'], 'a', { a: '/other.png' }, { a: 'image' });
  assert.equal(zoom.tabFactor('a'), .6);
  assert.equal(zoom.settings.documents['/other.png'], 60);
  // Back to the page and to the folder: each as the tab left it.
  zoom.context(1, ['a'], 'a', {}, { a: 'web' });
  assert.equal(zoom.tabFactor('a'), 1.3);
  zoom.context(1, ['a'], 'a', {}, { a: 'folder' });
  assert.equal(zoom.tabFactor('a'), .9);
  assert.equal(zoom.programPercent('a', 'image'), 60);
  assert.equal(zoom.programPercent('a', 'web'), 130);
  assert.equal(zoom.programPercent('a', 'folder'), 90);
  assert.equal(zoom.programPercent('a', 'pdf'), undefined);
  // The same program again changes nothing and tells nobody.
  const quiet = changes, applied = view.factors.length;
  zoom.context(1, ['a'], 'a', {}, { a: 'folder' });
  assert.equal(changes, quiet); assert.equal(view.factors.length, applied);
  // Another tab is not touched by any of it, and an unknown program is no program.
  zoom.context(1, ['a', 'b'], 'b', {}, { a: 'folder', b: 'nonsense' });
  assert.equal(zoom.tabFactor('b'), 1);
  assert.equal(zoom.programPercent('b', 'text'), undefined);
});

test('the first time a tab shows a program it starts at 100 %: a file\'s recorded zoom starts new tabs only', () => {
  const zoom = new WorkspaceZoom();
  zoom.initializeTab('seed', '/paper.pdf');
  zoom.context(1, ['seed'], 'seed', { seed: '/paper.pdf' }, { seed: 'pdf' });
  zoom.changeTab('seed', { percent: 150 });
  zoom.initializeTab('a', '/notes.md');
  zoom.context(2, ['a'], 'a', { a: '/notes.md' }, { a: 'text' });
  zoom.changeTab('a', { percent: 80 });
  // The tab navigates to the PDF, a program it has not shown: 100 %. Neither the text's 80 % nor the 150 %
  // the file was once left at in another tab, which is a zoom from another time.
  zoom.context(2, ['a'], 'a', { a: '/paper.pdf' }, { a: 'pdf' });
  assert.equal(zoom.tabFactor('a'), 1);
  assert.equal(zoom.settings.documents['/notes.md'], 80);
  // Seen in this tab at 100 %, the file is recorded so: main's event order, as for every navigation.
  assert.equal(zoom.settings.documents['/paper.pdf'], 100);
  zoom.changeTab('a', { percent: 140 });
  // And back to text, to another file: the tab's text zoom, as navigation within a program always kept it.
  zoom.context(2, ['a'], 'a', { a: '/other.md' }, { a: 'text' });
  assert.equal(zoom.tabFactor('a'), .8);
  assert.equal(zoom.settings.documents['/other.md'], 80);
  // A PDF again in the tab: the tab's PDF zoom, whatever the file was left at elsewhere since.
  zoom.changeTab('seed', { percent: 200 });
  zoom.context(2, ['a'], 'a', { a: '/paper.pdf' }, { a: 'pdf' });
  assert.equal(zoom.tabFactor('a'), 1.4);
  // A new tab on the file starts with the file's record, which is the latest event on it.
  zoom.initializeTab('new', '/paper.pdf');
  assert.equal(zoom.tabFactor('new'), 1.4);
});

test('the shell works out a tab\'s zoom for another program as main does, from main\'s snapshot', () => {
  const zoom = new WorkspaceZoom();
  zoom.context(1, ['a', 'b'], 'a', {}, { a: 'image', b: 'text' });
  zoom.changeTab('a', { percent: 60 });
  zoom.context(1, ['a', 'b'], 'a', {}, { a: 'web', b: 'text' });
  zoom.changeTab('a', { percent: 130 });
  const before = zoom.snapshot;
  const shown = new Map<string, ZoomProgram>([['a', 'image'], ['b', 'text'], ['unknown', 'pdf']]);
  const predicted = zoomForPrograms(before, shown);
  zoom.context(1, ['a', 'b'], 'a', {}, { a: 'image', b: 'text' });
  assert.deepEqual(predicted.tabs, zoom.snapshot.tabs);
  assert.equal(predicted.tabs?.a, 60);
  assert.deepEqual(before.tabs, { a: 130, b: 100 }); // The snapshot itself is not written to.
  // Nothing to work out: the same object, so nothing is told again.
  assert.equal(zoomForPrograms(zoom.snapshot, shown).tabs?.a, 60);
  const settled = zoom.snapshot;
  assert.equal(zoomForPrograms(settled, shown), settled);
  // A program the tab has not shown: 100 %. A snapshot without programs (an older main) is left as it is.
  assert.equal(zoomForPrograms(settled, new Map<string, ZoomProgram>([['a', 'folder']])).tabs?.a, 100);
  const plain = { app: 100, text: 100, terminal: 100, revision: 1, tabs: { a: 70 } };
  assert.equal(zoomForPrograms(plain, shown), plain);
});

test('the zoom of each program survives a restart, and settings written before programs keep the tab\'s one zoom', () => {
  const zoom = new WorkspaceZoom();
  zoom.context(1, ['a'], 'a', {}, { a: 'web' });
  zoom.changeTab('a', { percent: 130 });
  zoom.context(1, ['a'], 'a', { a: '/shot.png' }, { a: 'image' });
  zoom.changeTab('a', { percent: 60 });
  const restored = new WorkspaceZoom(); restored.restore(JSON.parse(JSON.stringify(zoom.settings)));
  assert.equal(restored.tabFactor('a'), .6);
  restored.context(1, ['a'], 'a', { a: '/shot.png' }, { a: 'image' });
  assert.equal(restored.tabFactor('a'), .6);
  restored.context(1, ['a'], 'a', {}, { a: 'web' });
  assert.equal(restored.tabFactor('a'), 1.3);
  // Settings from before 2026-12-02: one number a tab. It stays the tab's, for the program it turns out to show.
  const older = new WorkspaceZoom(); older.restore({ app: 100, text: 100, tabs: { a: 70 }, documents: {} });
  older.context(1, ['a'], 'a', {}, { a: 'web' });
  assert.equal(older.tabFactor('a'), .7);
  older.context(1, ['a'], 'a', {}, { a: 'folder' });
  assert.equal(older.tabFactor('a'), 1);
  older.context(1, ['a'], 'a', {}, { a: 'web' });
  assert.equal(older.tabFactor('a'), .7);
  // Malformed entries are not trusted.
  const bad = new WorkspaceZoom(); bad.restore({ tabs: { a: 80 }, programs: { a: 'nonsense', b: 'web' }, others: { 'a\nweb': 5000, 'a\nnonsense': 120, 'a\nfolder': 'x', 'a\npdf': 140 } });
  bad.context(1, ['a'], 'a', {}, { a: 'text' });
  bad.context(1, ['a'], 'a', {}, { a: 'web' });
  assert.equal(bad.tabFactor('a'), 1);
  bad.context(1, ['a'], 'a', {}, { a: 'pdf' });
  assert.equal(bad.tabFactor('a'), 1.4);
});

test('document zoom survives a disk round trip without coupling open tabs or trusting malformed history', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'setdown-document-zoom-'));
  try {
    const file = path.join(root, 'zoom.json'), zoom = new WorkspaceZoom();
    const flush = installZoomSettings(file, zoom, () => {});
    zoom.initializeTab('a', '/picture.png'); zoom.context(1, ['a'], 'a', { a: '/picture.png' });
    zoom.changeTab('a', { percent: 70 });
    // An old document must not lose its zoom just because many other files were read.
    for (let i = 0; i < 1001; i++) zoom.context(1, ['a'], 'a', { a: `/later-${i}.ts` });
    zoom.closeOwner(1); flush();
    const restored = new WorkspaceZoom(); installZoomSettings(file, restored, () => {});
    restored.initializeTab('new', '/picture.png');
    assert.equal(restored.tabFactor('new'), .7);
    restored.context(2, ['terminal'], 'terminal');
    restored.context(2, ['terminal'], 'terminal', { terminal: '/picture.png' });
    assert.equal(restored.tabFactor('terminal'), 1); // Existing terminal → file retains 100% too.
    const malformed = new WorkspaceZoom();
    malformed.restore({ documents: { '/bad': '70', '/infinite': Infinity, '/small': 0, '/large': 1001, '/valid': 70 } });
    assert.deepEqual(malformed.settings.documents, { '/valid': 70 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the remembered zoom of files is a bounded history, most recent kept', () => {
  const zoom = new WorkspaceZoom(), limit = WorkspaceZoom.DOCUMENT_LIMIT;
  zoom.context(1, ['a'], 'a', { a: '/first.md' });
  zoom.changeTab('a', 1);
  for (let index = 0; index < limit + 5; index++) zoom.context(1, ['a'], 'a', { a: `/file-${index}.md` });
  const files = Object.keys(zoom.settings.documents);
  assert.equal(files.length, limit);
  assert.equal(files.includes('/first.md'), false);
  assert.equal(files.at(-1), `/file-${limit + 4}.md`);
  // A file shown again moves to the recent end and is not the next one dropped.
  zoom.context(1, ['a'], 'a', { a: `/file-10.md` });
  zoom.context(1, ['a'], 'a', { a: '/another.md' });
  assert.equal(Object.keys(zoom.settings.documents).at(-1), '/another.md');
  assert.equal(zoom.settings.documents['/file-10.md'], 110);
  const restored = new WorkspaceZoom();
  restored.restore({ documents: Object.fromEntries(Array.from({ length: limit + 50 }, (_, index) => [`/old-${index}.md`, 90])) });
  assert.equal(Object.keys(restored.settings.documents).length, limit);
  assert.equal(restored.settings.documents[`/old-${limit + 49}.md`], 90);
});

test('shell/front/back/another window use one scale', () => {
  const zoom = new WorkspaceZoom(); const views = [1, 2, 3, 4].map(target);
  views.forEach(view => zoom.track(view)); zoom.change(1);
  assert.ok(views.every(view => view.factors.at(-1) === 1.1));
  zoom.change(-1); assert.ok(views.every(view => view.factors.at(-1) === 1));
});
test('new views and reloads inherit scale without navigation', () => {
  const zoom = new WorkspaceZoom(); zoom.change(3); const view = target(1); zoom.track(view);
  assert.equal(view.factors.at(-1), 1.3); view.emit('did-finish-load');
  assert.equal(view.factors.at(-1), 1.3);
});
test('reset restores every view to 100%', () => {
  const zoom = new WorkspaceZoom(); const view = target(1); zoom.track(view); zoom.change(2); zoom.change(0);
  assert.equal(zoom.factor, 1); assert.equal(view.factors.at(-1), 1);
});
test('zoom clamps at 50%-300%', () => {
  const zoom = new WorkspaceZoom(); for (let i = 0; i < 100; i++) zoom.change(-4);
  assert.equal(zoom.factor, .5); for (let i = 0; i < 100; i++) zoom.change(4); assert.equal(zoom.factor, 3);
});
test('malformed IPC requests cannot change zoom', () => {
  const zoom = new WorkspaceZoom();
  for (const value of [NaN, Infinity, 1.5, 5, '1', null, {}, undefined]) assert.equal(zoom.change(value), false);
  assert.equal(zoom.factor, 1);
});
test('destroyed targets are removed and duplicate track is harmless', () => {
  const zoom = new WorkspaceZoom(); const view = target(1); zoom.track(view); zoom.track(view);
  assert.equal(view.factors.length, 1); view.emit('destroyed'); zoom.change(1);
  assert.equal(view.factors.length, 1);
});
test('a closing target does not stop updates for other targets', () => {
  const zoom = new WorkspaceZoom(); const a = target(1), b = target(2);
  a.setZoomFactor = () => { throw new Error('closed'); }; zoom.track(a); zoom.track(b); zoom.change(1);
  assert.equal(b.factors.at(-1), 1.1);
});
test('title-bar callback follows the applied scale', () => {
  const zoom = new WorkspaceZoom(); const heights: number[] = [];
  zoom.track(target(1), () => heights.push(Math.round(36 * zoom.factor)));
  zoom.change(2); assert.deepEqual(heights, [36, 43]);
});
for (const factor of [.5, 1, 1.25, 2]) test(`CSS-to-DIP conversion at ${factor}`, () => {
  assert.deepEqual(nativeZoomBounds({ x: 100, y: 80, width: 600, height: 400 }, factor),
    { x: 100 * factor, y: 80 * factor, width: 600 * factor, height: 400 * factor });
});
test('native rounding keeps adjacent edges aligned', () => {
  const a = nativeZoomBounds({ x: 0, y: 0, width: 100.5, height: 400 }, 1.25);
  const b = nativeZoomBounds({ x: 100.5, y: 0, width: 100.5, height: 400 }, 1.25);
  assert.equal(a.x + a.width, b.x);
});
test('wheel units, directions and fine trackpad accumulation', () => {
  const wheel = new WheelZoomAccumulator();
  assert.equal(wheel.consume({ deltaY: -80, deltaMode: 0 }, 0), 1);
  assert.equal(wheel.consume({ deltaY: 2, deltaMode: 1 }, 500), -1);
  assert.equal(wheel.consume({ deltaY: -10, deltaMode: 0 }, 1000), 0);
  for (let i = 1; i < 7; i++) assert.equal(wheel.consume({ deltaY: -10, deltaMode: 0 }, 1000 + i * 10), 0);
  assert.equal(wheel.consume({ deltaY: -10, deltaMode: 0 }, 1070), 1);
});
test('wheel direction reversal and idle reset discard residual motion', () => {
  const wheel = new WheelZoomAccumulator();
  wheel.consume({ deltaY: 60, deltaMode: 0 }, 0);
  assert.equal(wheel.consume({ deltaY: -40, deltaMode: 0 }, 10), 0);
  assert.equal(wheel.consume({ deltaY: -40, deltaMode: 0 }, 20), 1);
  wheel.consume({ deltaY: -60, deltaMode: 0 }, 30);
  assert.equal(wheel.consume({ deltaY: -20, deltaMode: 0 }, 400), 0);
});
test('every short pinch responds immediately without relying on wheel tick metadata', () => {
  const input = new ContentZoomInput(), zoom = new WorkspaceZoom();
  for (let i = 0; i < 5; i++) {
    const previous = zoom.tabFactor('a');
    const change = input.consume({ deltaY: -100 * Math.log(1.02), deltaMode: 0 }, i * 500);
    assert.equal(zoom.changeTab('a', change), true);
    assert.ok(Math.abs(zoom.tabFactor('a') - previous * 1.02) < 1e-12);
  }
  assert.equal(zoom.tabFactor('b'), 1); assert.equal(zoom.factor, 1);
  const before = zoom.tabFactor('a');
  zoom.changeTab('a', input.consume({ deltaY: 1, deltaMode: 0 }, 2010));
  assert.ok(zoom.tabFactor('a') < before);
  const restored = new WorkspaceZoom(); restored.restore(zoom.snapshot);
  assert.equal(restored.tabFactor('a'), zoom.tabFactor('a'));
  // A mouse notch immediately following a pinch still uses stepped zoom.
  assert.equal(input.consume({ deltaY: -80, deltaMode: 0 }, 2020), 1);
});
test('continuous tab zoom validates factors and keeps the common tab bounds', () => {
  const zoom = new WorkspaceZoom();
  for (const scale of [NaN, Infinity, 0, -.1, .49, 2.01, '1.1', null, undefined]) {
    assert.equal(zoom.changeTab('a', { scale }), false);
  }
  for (let i = 0; i < 20; i++) zoom.changeTab('a', { scale: 2 });
  assert.equal(zoom.tabFactor('a'), 10);
  for (let i = 0; i < 20; i++) zoom.changeTab('a', { scale: .5 });
  assert.equal(zoom.tabFactor('a'), .1);
  assert.equal(zoom.changeTab('a', 0), true); assert.equal(zoom.tabFactor('a'), 1);
});
test('native float rounding at a wheel notch boundary does not lose a zoom step', () => {
  const wheel = new WheelZoomAccumulator();
  assert.equal(wheel.consume({ deltaY: -(80 - 1e-5), deltaMode: 0 }, 0), 1);
  assert.equal(wheel.consume({ deltaY: 80 - 1e-5, deltaMode: 0 }, 10), -1);
  assert.equal(wheel.consume({ deltaY: -79.99, deltaMode: 0 }, 20), 0);
  assert.equal(wheel.consume({ deltaY: -.01, deltaMode: 0 }, 30), 1);
});
test('huge or invalid deltas never flood the IPC channel', () => {
  const wheel = new WheelZoomAccumulator();
  assert.equal(wheel.consume({ deltaY: Infinity, deltaMode: 0 }, 0), 0);
  assert.equal(wheel.consume({ deltaY: -1e12, deltaMode: 0 }, 0), 4);
});
test('workspace wheel zoom reaches editors and terminals but never media surfaces', () => {
  const element = (selector: string | null) => ({ closest: (query: string) => query.includes(selector ?? '') ? {} : null }) as unknown as EventTarget;
  assert.equal(isTextZoomTarget(element('.monaco-editor')), true);
  assert.equal(isTextZoomTarget(element('.terminal-surface')), true);
  assert.equal(isTextZoomTarget(element('.pdf-host')), false);
  assert.equal(isTextZoomTarget(element('.image-viewport')), false);
  assert.equal(isTextZoomTarget(element(null)), false);
  assert.equal(isTextZoomTarget(null), false);
  // Terminals own a separate factor from editors and Markdown previews.
  assert.equal(wheelZoomScope(element('.monaco-editor')), 'text');
  assert.equal(wheelZoomScope(element('.web-reader')), 'text');
  assert.equal(wheelZoomScope(element('.notebook-surface')), 'text');
  assert.equal(wheelZoomScope(element('.video-surface')), 'text');
  assert.equal(wheelZoomScope(element('.terminal-surface')), 'terminal');
  assert.equal(wheelZoomScope(element('.pdf-host')), null);
  assert.equal(wheelZoomScope(null), null);
});

test('terminal zoom is independent of app/text zoom and never touches native targets', () => {
  const zoom = new WorkspaceZoom(), shell = target(1), front = target(2);
  zoom.track(shell); zoom.track(front, undefined, true);
  const applied = shell.factors.length + front.factors.length;
  zoom.change(2, 'terminal');
  assert.equal(zoom.terminalFactor, 1.2);
  assert.equal(zoom.textFactor, 1);
  assert.equal(zoom.factor, 1);
  assert.equal(shell.factors.length + front.factors.length, applied);
  zoom.change(1, 'text');
  assert.equal(zoom.terminalFactor, 1.2);
  assert.equal(front.factors.at(-1), 1.1);
  zoom.change(0, 'terminal');
  assert.equal(zoom.terminalFactor, 1);
  assert.equal(zoom.textFactor, 1.1);
  assert.deepEqual(zoom.snapshot, { app: 100, text: 110, terminal: 100, revision: 3, tabs: {}, programs: {}, others: {} });
});

test('tab zoom persists fractional values without coupling files, native views or legacy preferences', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'setdown-tab-zoom-'));
  try {
    const file = path.join(root, 'zoom.json'), zoom = new WorkspaceZoom();
    const flush = installZoomSettings(file, zoom, () => {});
    const shell = target(1), page = target(2), reader = target(3), other = target(4);
    zoom.track(shell); zoom.track(page, undefined, () => zoom.tabFactor('one'));
    zoom.track(reader, undefined, () => zoom.tabFactor('one'));
    zoom.track(other, undefined, () => zoom.tabFactor('two'));
    const untouched = shell.factors.length + other.factors.length;
    zoom.changeTab('one', 2);
    assert.equal(page.factors.at(-1), 1.2); assert.equal(reader.factors.at(-1), 1.2);
    assert.equal(zoom.tabFactor('two'), 1);
    assert.equal(shell.factors.length + other.factors.length, untouched);
    zoom.changeTab('one', { scale: 1.025 }); flush();
    const restored = new WorkspaceZoom(); installZoomSettings(file, restored, () => {});
    assert.equal(restored.tabFactor('one'), zoom.tabFactor('one'));
    assert.equal(restored.tabFactor('new'), 1);
    restored.changeTab('one', 0); assert.equal(restored.tabFactor('one'), 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('tab zoom validates all input and uses the same bounds for media and other surfaces', () => {
  const zoom = new WorkspaceZoom();
  for (const input of [NaN, Infinity, 1.5, 5, '1', null, {}, undefined,
    { scale: NaN }, { scale: Infinity }, { scale: .49 }, { scale: 2.01 }, { scale: '1.1' },
    { percent: NaN }, { percent: Infinity }, { percent: '120' }]) {
    assert.equal(zoom.changeTab('tab', input), false);
  }
  zoom.changeTab('tab', { percent: 37.25 }); assert.equal(zoom.tabFactor('tab'), .3725);
  for (let i = 0; i < 20; i++) zoom.changeTab('tab', { scale: 2 });
  assert.equal(zoom.tabFactor('tab'), 10);
  for (let i = 0; i < 100; i++) zoom.changeTab('tab', -4);
  assert.equal(zoom.tabFactor('tab'), .1);
});

test('legacy website factors migrate once to the tab; global code preferences never seed other tabs', () => {
  const zoom = new WorkspaceZoom();
  zoom.restore({ code: 160, tabs: { 'one:website': 120, 'two:website': 140, two: 130, 'git-diff:review:a': 115 } });
  assert.deepEqual(zoom.snapshot.tabs, { one: 120, two: 130, review: 115 });
  assert.equal(zoom.tabFactor('new'), 1);
  assert.equal(zoom.tabFactor('git-diff:review:b'), 1.15);
  assert.equal('code' in zoom.snapshot, false);
});

test('text zoom composes with app zoom only in text previews, including spares and reloads', () => {
  const zoom = new WorkspaceZoom(), shell = target(1), front = target(2);
  zoom.track(shell); zoom.track(front, undefined, true);
  zoom.change(2, 'text'); zoom.change(1);
  assert.equal(shell.factors.at(-1), 1.1);
  assert.equal(front.factors.at(-1), 1.1 * 1.2);
  const spare = target(3); zoom.track(spare, undefined, true); spare.emit('did-finish-load');
  assert.equal(spare.factors.at(-1), 1.1 * 1.2);
  zoom.change(0);
  assert.equal(shell.factors.at(-1), 1);
  assert.equal(front.factors.at(-1), 1.2);
  assert.equal(spare.factors.at(-1), 1.2);
});
test('website zoom composes with app zoom, survives reloads, and stays independent of text zoom', () => {
  const zoom = new WorkspaceZoom(), shell = target(1), text = target(2), page = target(3);
  let pageFactor = 1.2;
  zoom.track(shell); zoom.track(text, undefined, true); zoom.track(page, undefined, () => pageFactor);
  zoom.change(1, 'text');
  assert.equal(page.factors.at(-1), 1.2);
  zoom.change(1);
  assert.equal(page.factors.at(-1), 1.1 * 1.2);
  assert.equal(text.factors.at(-1), 1.1 * 1.1);
  pageFactor = .8;
  page.emit('did-finish-load');
  assert.equal(page.factors.at(-1), 1.1 * .8);
  zoom.change(0);
  assert.equal(page.factors.at(-1), .8);
  assert.equal(shell.factors.at(-1), 1);
  assert.equal(text.factors.at(-1), 1.1);
});

test('both preferences persist and malformed values are rejected independently', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'setdown-zoom-settings-'));
  try {
    const file = path.join(root, 'zoom.json');
    const zoom = new WorkspaceZoom(); let updates = 0;
    const flush = installZoomSettings(file, zoom, () => updates++);
    zoom.change(2); zoom.change(-1, 'text'); zoom.change(3, 'terminal'); flush();
    assert.equal(updates, 3);
    const restored = new WorkspaceZoom(); installZoomSettings(file, restored, () => {});
    assert.equal(restored.factor, 1.2); assert.equal(restored.textFactor, .9);
    assert.equal(restored.terminalFactor, 1.3);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).app, 120);
    writeFileSync(file, JSON.stringify({ app: 500, text: 80 }));
    const invalid = new WorkspaceZoom(); installZoomSettings(file, invalid, () => {});
    assert.equal(invalid.factor, 1); assert.equal(invalid.textFactor, .8);
    // Pre-split settings have no terminal factor: inherit the text factor once.
    assert.equal(invalid.terminalFactor, .8);
    writeFileSync(file, JSON.stringify({ app: 100, text: 120, terminal: 500 }));
    const badTerminal = new WorkspaceZoom(); installZoomSettings(file, badTerminal, () => {});
    assert.equal(badTerminal.textFactor, 1.2); assert.equal(badTerminal.terminalFactor, 1.2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('app shortcuts accept plus/equal/minus and reset, but leave composition and other modifiers alone', () => {
  const input = { type: 'keyDown', control: true, key: '+' };
  assert.equal(appZoomStep(input), 1);
  assert.equal(appZoomStep({ ...input, key: '=' }), 1);
  assert.equal(appZoomStep({ ...input, key: '-', shift: false }), -1);
  assert.equal(appZoomStep({ ...input, key: '0' }), 0);
  for (const extra of [{ isComposing: true }, { alt: true }, { meta: true }, { control: false }, { type: 'keyUp' }])
    assert.equal(appZoomStep({ ...input, ...extra }), undefined);
  assert.equal(appZoomStep({ ...input, key: '0', shift: true }), undefined);
});
