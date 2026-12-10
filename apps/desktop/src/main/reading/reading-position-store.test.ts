import { describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReadingPositionStore } from './reading-position-store';
import type { ReadingRecord } from '../../core/reading/reading-position';

const record = (file: string, observedAt = 100): ReadingRecord => ({ version: 1, path: file, observedAt,
  diskVersion: { mtimeMs: 3, size: 100 }, position: { kind: 'text', surface: 'editor',
    anchor: { sourceLine: 18, yRatio: .3, reason: 'exact-range', confidence: 'exact' }, editorView: { cursorState: [] } } });
function run(check: (file: string) => void) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'reading-store-'));
  try { check(path.join(root, 'positions.json')); } finally { rmSync(root, { recursive: true, force: true }); }
}
describe('durable reading positions', () => {
  it('persists all position kinds and moves directory histories', () => run((file) => {
    const store = new ReadingPositionStore(file);
    store.save(record('/docs/a.txt'));
    store.save({ ...record('/docs/b.pdf'), position: { kind: 'pdf', page: 37, left: 12, top: 401, zoom: 'page-width', rotation: 90 } });
    store.save({ ...record('/docs/c.png'), position: { kind: 'image', zoom: 2, rotation: 90, centerX: .3, centerY: .7 } });
    store.save({ ...record('/docs/width.svg'), position: { kind: 'image', zoom: 'fit-width', rotation: 0, centerX: .5, centerY: .3 } });
    store.save({ ...record('/docs/flipped.jpg'), position: { kind: 'image', zoom: 'fill', rotation: 270, mirror: true, centerX: .5, centerY: .5 } });
    store.save({ ...record('/docs/clip.mp4'), position: { kind: 'video', time: 42.5 } });
    store.save({ ...record('/docs/budget.xlsx'), position: { kind: 'office', top: .25, left: 0, sheet: 1 } });
    store.move('/docs', '/renamed'); store.flush();
    const reopened = new ReadingPositionStore(file);
    expect(reopened.get('/docs/a.txt', { mtimeMs: 3, size: 100 })).toBeUndefined();
    expect(reopened.get('/renamed/a.txt', { mtimeMs: 3, size: 100 })).toEqual(record('').position);
    expect(reopened.get('/renamed/b.pdf', { mtimeMs: 3, size: 100 })).toMatchObject({ page: 37, top: 401, rotation: 90 });
    expect(reopened.get('/renamed/width.svg', { mtimeMs: 3, size: 100 })).toMatchObject({ zoom: 'fit-width' });
    expect(reopened.get('/renamed/c.png', { mtimeMs: 3, size: 100 })).toMatchObject({ kind: 'image', zoom: 2, rotation: 90, centerX: .3, centerY: .7 });
    expect(reopened.get('/renamed/flipped.jpg', { mtimeMs: 3, size: 100 })).toEqual({ kind: 'image', zoom: 'fill', rotation: 270, mirror: true, centerX: .5, centerY: .5 });
    expect(reopened.get('/renamed/clip.mp4', { mtimeMs: 3, size: 100 })).toEqual({ kind: 'video', time: 42.5 });
    expect(reopened.get('/renamed/budget.xlsx', { mtimeMs: 3, size: 100 })).toEqual({ kind: 'office', top: .25, left: 0, sheet: 1 });
  }));
  it('rejects delayed older observations and invalid data', () => run((file) => {
    const store = new ReadingPositionStore(file);
    expect(store.save(record('/a.txt', 200))).toBe(true);
    expect(store.save(record('/a.txt', 199))).toBe(false);
    expect(store.save({ ...record('/a.pdf'), position: { kind: 'pdf', page: 0 } })).toBe(false);
    expect(store.save({ ...record('/a.png'), position: { kind: 'image', zoom: 2, rotation: 90, centerX: 2, centerY: .5 } })).toBe(false);
    expect(store.save({ ...record('/a.png'), position: { kind: 'image', zoom: 'fit', rotation: 0, mirror: 'yes', centerX: .5, centerY: .5 } })).toBe(false);
    expect(store.save({ ...record('/a.png'), position: { kind: 'image', zoom: 'cover', rotation: 0, centerX: .5, centerY: .5 } })).toBe(false);
    expect(store.save({ ...record('/a.mp4'), position: { kind: 'video', time: -1 } })).toBe(false);
    expect(store.save({ ...record('/a.docx'), position: { kind: 'office', top: 2, left: 0 } })).toBe(false);
    const cyclic: { self?: unknown } = {}; cyclic.self = cyclic;
    expect(store.save({ ...record('/a.txt'), position: { ...record('').position, editorView: cyclic } })).toBe(false);
    store.flush();
  }));
  it('drops exact editor layout after disk changes and bounds history', () => run((file) => {
    const store = new ReadingPositionStore(file, 2);
    for (const name of ['a', 'b', 'c']) store.save(record('/' + name));
    expect(store.get('/a', { mtimeMs: 3, size: 100 })).toBeUndefined();
    expect(store.get('/b', { mtimeMs: 4, size: 100 })).not.toHaveProperty('editorView');
    expect(store.get('/b', { mtimeMs: 4, size: 100 })).toMatchObject({ anchor: { sourceLine: 18 } });
    store.flush();
  }));
  it('writes when reading pauses, and at least every ten seconds of unbroken scrolling', () => run((file) => {
    vi.useFakeTimers();
    try {
      const store = new ReadingPositionStore(file);
      // A page that scrolls reports a position several times a second.
      for (let step = 0; step < 30; step++) { store.save(record('/a.txt', 100 + step)); vi.advanceTimersByTime(300); }
      expect(existsSync(file)).toBe(false);
      for (let step = 30; step < 34; step++) { store.save(record('/a.txt', 100 + step)); vi.advanceTimersByTime(300); }
      const first = statSync(file).mtimeMs;
      expect(new ReadingPositionStore(file).get('/a.txt', { mtimeMs: 3, size: 100 })).toBeDefined();
      // Then one change and a pause: written a second and a half later, and nothing after it.
      store.save(record('/b.txt')); vi.advanceTimersByTime(1400);
      expect(new ReadingPositionStore(file).get('/b.txt', { mtimeMs: 3, size: 100 })).toBeUndefined();
      vi.advanceTimersByTime(200);
      expect(new ReadingPositionStore(file).get('/b.txt', { mtimeMs: 3, size: 100 })).toBeDefined();
      expect(statSync(file).mtimeMs).toBeGreaterThanOrEqual(first);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  }));
  it('treats corrupt or future history as empty', () => run((file) => {
    writeFileSync(file, '{broken');
    expect(new ReadingPositionStore(file).get('/a', { size: 0, mtimeMs: 0 })).toBeUndefined();
    writeFileSync(file, JSON.stringify({ version: 100, records: [record('/a')] }));
    expect(new ReadingPositionStore(file).get('/a', { size: 0, mtimeMs: 0 })).toBeUndefined();
  }));
});
