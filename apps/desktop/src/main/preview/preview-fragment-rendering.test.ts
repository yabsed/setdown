import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import type { GitDiff } from '../../protocol/desktop-api';
import type { WindowState } from '../windows/window-state';
import type { PreviewManager } from './preview-manager';
import type { ReviewAssembly, ReviewAssemblyResult } from './review-render-client';
import { PreviewRenderer } from './preview-renderer';

vi.mock('electron', () => ({ utilityProcess: { fork() { throw new Error('Unexpected native worker'); } } }));
vi.mock('../../core/document/document-state', () => ({ applyTextRevision() { throw new Error('unused'); } }));
vi.mock('../../core/preview/preview-preferences', () => ({
  normalizePreviewTheme: (theme: string) => theme, previewThemeBackground: () => '#fff',
}));
vi.mock('./review-render-client', () => ({ ReviewRenderClient: class {} }));

function fixture() {
  const calls: Array<{ id: string; htmlOnly: unknown }> = [];
  const messages: Record<string, unknown>[] = [];
  const assemblies: ReviewAssembly[] = [];
  let url = '';
  let visible = false;
  let loads = 0;
  let onRender = () => {};
  let omitColdTemplate = false;
  let navigating = 0, overlapped = false;
  let heldLoad: Promise<void> | null = null;
  const view = {
    getVisible: () => visible, setBackgroundColor() {},
    webContents: { id: 12, once() {}, isDestroyed: () => false, getURL: () => url,
      send(_channel: string, message: Record<string, unknown>) { messages.push(message); } },
  };
  const previews = {
    hold: () => () => {},
    views: new Map([['git-diff:r:a', { ownerWebContentsId: 7, view }]]),
    storeDocument: () => `marktex-preview://document/${++loads}`,
    async loadURL(_view: unknown, next: string) {
      // Electron rejects both of two navigations that overlap on one page.
      if (++navigating > 1) overlapped = true;
      try { await heldLoad; url = next; } finally { navigating -= 1; }
    },
    waitForUpdate: async () => {}, prepareReviewViewport: async () => {},
    markTheme() {}, syncTheme() {}, ensureSpare() {},
  } as unknown as PreviewManager;
  const renderer = new PreviewRenderer({ previews, workerPath: '/app/render-worker.cjs', roots: () => ['/p'], theme: () => 'paper' });
  const seam = renderer as unknown as {
    render: (...args: unknown[]) => Promise<Record<string, unknown>>;
    reviews: { assemble(input: ReviewAssembly): Promise<ReviewAssemblyResult> };
  };
  seam.render = async (id, text, _revision, _path, _theme, _hasPage, _defer, htmlOnly) => {
    calls.push({ id: String(id), htmlOnly }); onRender();
    return { html: `<p>${text}</p>`, totalLineCount: 1, baseHref: 'marktex-resource://p/', themeId: 'paper',
      template: htmlOnly || omitColdTemplate ? undefined : 'template' };
  };
  seam.reviews = { assemble: async (input) => {
    assemblies.push(input);
    return { supported: true, html: '<p>review</p>', template: input.needsTemplate ? 'review template' : undefined };
  } };
  const diff: GitDiff = { path: 'a.md', filePath: '/p/a.md', staged: true, originalText: 'base',
    modifiedText: 'modified', originalLabel: 'HEAD', modifiedLabel: 'INDEX', hunks: [], patch: '' };
  return { calls, messages, assemblies, seam,
    run: (text = diff.modifiedText) => renderer.prepareDiff({} as WindowState, 'git-diff:r:a', { ...diff, modifiedText: text }, 'paper', 7),
    loads: () => loads, url: () => url,
    navigate: () => { url = 'marktex-preview://document/external'; },
    show: () => { visible = true; },
    duringRender: (callback: () => void) => { onRender = callback; },
    omitTemplate: () => { omitColdTemplate = true; },
    holdLoad: () => { let release = () => {}; heldLoad = new Promise<void>(resolve => { release = resolve; }); return release; },
    overlapped: () => overlapped,
  };
}

test('cold review requests only original HTML but retains the modified page template', async () => {
  const f = fixture();
  assert.equal((await f.run()).supported, true);
  assert.deepEqual(f.calls.map((call) => call.htmlOnly), [true, false]);
  assert.equal(f.assemblies[0].needsTemplate, true);
  assert.equal(f.loads(), 1);
});

test('warm review accepts HTML-only modified output and reuses the page', async () => {
  const f = fixture(); await f.run();
  const url = f.url(); f.calls.length = 0;
  assert.equal((await f.run()).supported, true);
  assert.deepEqual(f.calls, [{ id: 'git-diff:r:a:modified', htmlOnly: true }]);
  assert.equal(f.assemblies.at(-1)?.template, undefined);
  assert.equal(f.assemblies.at(-1)?.needsTemplate, false);
  assert.equal(f.messages.at(-1)?.command, 'marktex:update-html');
  assert.equal(f.loads(), 1);
  assert.equal(f.url(), url);
});

test('a page that changed before rendering takes the complete cold fallback', async () => {
  const f = fixture(); await f.run(); f.navigate(); f.calls.length = 0;
  assert.equal((await f.run()).supported, true);
  assert.deepEqual(f.calls, [{ id: 'git-diff:r:a:modified', htmlOnly: false }]);
  assert.equal(f.assemblies.at(-1)?.needsTemplate, true);
  assert.equal(f.loads(), 2);
});

const interrupted = { revision: 0, url: null, themeId: 'paper', supported: false, interrupted: true };

test('navigation during fragment rendering is an interruption rather than a use of a missing template', async () => {
  const f = fixture(); await f.run();
  f.duringRender(f.navigate);
  assert.deepEqual(await f.run(), interrupted);
  assert.equal(f.loads(), 1);
  assert.equal(f.messages.length, 0);
  assert.equal(f.assemblies.length, 1);
});

test('promotion during rendering cannot overwrite the now-visible page', async () => {
  const f = fixture(); await f.run();
  f.duringRender(f.show);
  assert.deepEqual(await f.run(), interrupted);
  assert.equal(f.messages.length, 0);
  assert.equal(f.assemblies.length, 1);
});

test('cold output without a template stays unsupported and does not navigate', async () => {
  const f = fixture(); f.omitTemplate();
  assert.equal((await f.run()).supported, false);
  assert.equal(f.loads(), 0);
});

test('navigation during comparison assembly cannot install fragment output', async () => {
  const f = fixture(); await f.run();
  f.seam.reviews.assemble = async () => { f.navigate(); return { supported: true, html: 'obsolete' }; };
  assert.deepEqual(await f.run(), interrupted);
  assert.equal(f.messages.length, 0);
});

test('a second request for one page waits for the first to stop, and the later one is installed', async () => {
  const f = fixture(), release = f.holdLoad();
  const first = f.run('first');
  for (let i = 0; i < 8; i++) await Promise.resolve();
  assert.equal(f.loads(), 1, 'the first request is navigating');
  const second = f.run('second');
  for (let i = 0; i < 8; i++) await Promise.resolve();
  assert.deepEqual(f.calls.filter(call => call.id.endsWith(':modified')).length, 1, 'the second has not started on the taken page');
  release();
  assert.deepEqual(await first, interrupted);
  const result = await second;
  assert.equal(result.supported, true);
  assert.equal(result.url, f.url());
  assert.equal(f.overlapped(), false, 'two navigations of one page abort each other');
  assert.equal(f.assemblies.at(-1)?.modifiedHtml, '<p>second</p>');
  // The interrupted navigation left no record, so the later request builds its own complete page.
  assert.equal(f.assemblies.at(-1)?.needsTemplate, true);
});

test('of several requests waiting for one page only the latest runs', async () => {
  const f = fixture(), release = f.holdLoad();
  const first = f.run('first');
  for (let i = 0; i < 8; i++) await Promise.resolve();
  const second = f.run('second'), third = f.run('third');
  release();
  assert.deepEqual(await first, interrupted);
  assert.deepEqual(await second, interrupted);
  assert.equal((await third).supported, true);
  assert.equal(f.overlapped(), false);
  assert.deepEqual(f.calls.filter(call => call.id.endsWith(':modified')).length, 2, 'the superseded request never rendered');
  assert.equal(f.assemblies.at(-1)?.modifiedHtml, '<p>third</p>');
});

test('a request alone on its page starts in the same turn', async () => {
  const f = fixture();
  const run = f.run();
  assert.equal(f.calls.length, 2, 'both sides were sent to the worker before the first await');
  assert.equal((await run).supported, true);
});

test('a failure that is not an interruption still rejects', async () => {
  const f = fixture();
  f.seam.reviews.assemble = async () => { throw new Error('The comparison worker stopped.'); };
  await assert.rejects(f.run(), /comparison worker stopped/);
  // The page is free again for the next request.
  f.seam.reviews.assemble = async (input) => ({ supported: true, html: '<p>review</p>', template: input.needsTemplate ? 'review template' : undefined });
  assert.equal((await f.run()).supported, true);
});
