import { describe, expect, it } from 'vitest';
import type { FolderEntry } from '../files/folder-types';
import { afterRemoval, neighbour, positionLabel, sameDirectory, siblingImages, siblingOrder, stripScroll, stripWindow } from './image-siblings';

const entry = (name: string, extra: Partial<FolderEntry> = {}): FolderEntry =>
  ({ path: `/p/${name}`, name, kind: 'document', size: 0, modified: 0, hidden: name.startsWith('.'), ...extra });
const names = (paths: string[]) => paths.map(path => path.slice(3));

describe('sibling pictures', () => {
  it('lists only the folder\'s pictures, in natural case-insensitive name order', () => {
    const entries = [entry('img10.png'), entry('IMG2.jpg'), entry('notes.md'), entry('img1.webp'), entry('clip.mp4'),
      entry('album.png', { kind: 'directory' }), entry('b.SVG'), entry('a.gif'), entry('raw.tiff', { kind: 'file' })];
    expect(names(siblingImages(entries))).toEqual(['a.gif', 'b.SVG', 'img1.webp', 'IMG2.jpg', 'img10.png']);
  });

  it('skips hidden pictures except the one being shown', () => {
    const entries = [entry('.secret.png'), entry('a.png'), entry('b.png', { hidden: true })];
    expect(names(siblingImages(entries))).toEqual(['a.png']);
    expect(names(siblingImages(entries, undefined, '/p/.secret.png'))).toEqual(['.secret.png', 'a.png']);
  });

  it('follows the sort key and direction of the view the folder is shown in', () => {
    const entries = [entry('a.png', { modified: 3, size: 1 }), entry('b.jpg', { modified: 1, size: 9 }), entry('c.gif', { modified: 2, size: 5 })];
    expect(names(siblingImages(entries, { sort: 'modified', descending: false }))).toEqual(['b.jpg', 'c.gif', 'a.png']);
    expect(names(siblingImages(entries, { sort: 'modified', descending: true }))).toEqual(['a.png', 'c.gif', 'b.jpg']);
    expect(names(siblingImages(entries, { sort: 'size', descending: true }))).toEqual(['b.jpg', 'c.gif', 'a.png']);
    expect(names(siblingImages(entries, { sort: 'type', descending: false }))).toEqual(['c.gif', 'b.jpg', 'a.png']);
  });

  it('takes the order from a folder tab on that folder, then from the Explorer inside the project, else by name', () => {
    const byDate = { sort: 'modified' as const, descending: true }, bySize = { sort: 'size' as const, descending: false };
    expect(siblingOrder('/p', [{ path: '/q', view: byDate }])).toEqual({ sort: 'name', descending: false });
    expect(siblingOrder('/p', [{ path: '/p', view: byDate }])).toEqual(byDate);
    expect(siblingOrder('/p', [{ path: '/p', view: byDate }, { path: '/p', view: bySize, focused: true }])).toEqual(bySize);
    expect(siblingOrder('/work/art', [], { root: '/work', sort: 'type' })).toEqual({ sort: 'type', descending: false });
    expect(siblingOrder('/work', [], { root: '/work', sort: 'type' })).toEqual({ sort: 'type', descending: false });
    expect(siblingOrder('/workshop', [], { root: '/work', sort: 'type' })).toEqual({ sort: 'name', descending: false });
    expect(siblingOrder('/work/art', [{ path: '/work/art', view: byDate }], { root: '/work', sort: 'type' })).toEqual(byDate);
  });
});

describe('stepping', () => {
  const list = ['/p/a', '/p/b', '/p/c'];
  it('moves to the adjacent picture and comes round at either end only when wrapping', () => {
    expect(neighbour(list, '/p/a', 1, true)).toBe('/p/b');
    expect(neighbour(list, '/p/b', -1, true)).toBe('/p/a');
    expect(neighbour(list, '/p/c', 1, true)).toBe('/p/a');
    expect(neighbour(list, '/p/a', -1, true)).toBe('/p/c');
    expect(neighbour(list, '/p/c', 1, false)).toBeNull();
    expect(neighbour(list, '/p/a', -1, false)).toBeNull();
  });

  it('has nowhere to go from the only picture, or in an empty folder', () => {
    expect(neighbour(['/p/a'], '/p/a', 1, true)).toBeNull();
    expect(neighbour(['/p/a'], '/p/a', -1, true)).toBeNull();
    expect(neighbour([], '/p/a', 1, true)).toBeNull();
  });

  it('continues from the place a vanished picture had', () => {
    // '/p/b' was at index 1 and is gone: forward is what took its place, backward what stood before it.
    const left = ['/p/a', '/p/c'];
    expect(neighbour(left, '/p/b', 1, true, 1)).toBe('/p/c');
    expect(neighbour(left, '/p/b', -1, true, 1)).toBe('/p/a');
    // The last picture vanished: forward wraps to the first, or stops.
    expect(neighbour(left, '/p/z', 1, true, 2)).toBe('/p/a');
    expect(neighbour(left, '/p/z', 1, false, 2)).toBeNull();
    expect(neighbour(left, '/p/z', -1, false, 2)).toBe('/p/c');
    // A picture that never was in the list starts from the ends.
    expect(neighbour(left, '/p/x', 1, false)).toBe('/p/a');
    expect(neighbour(left, '/p/x', -1, false)).toBe('/p/c');
  });

  it('shows the following picture after a removal, the previous one after the last, and nothing after the only one', () => {
    expect(afterRemoval(list, '/p/b')).toBe('/p/c');
    expect(afterRemoval(list, '/p/c')).toBe('/p/b');
    expect(afterRemoval(['/p/a'], '/p/a')).toBeNull();
    expect(afterRemoval(list, '/p/x')).toBe('/p/a');
  });

  it('numbers the picture within its folder', () => {
    expect(positionLabel(list, '/p/b')).toBe('2 / 3');
    expect(positionLabel(list, '/p/x')).toBe('– / 3');
    expect(positionLabel([], '/p/x')).toBe('');
  });

  it('compares folders, not names', () => {
    expect(sameDirectory('/p/a.png', '/p/b.png')).toBe(true);
    expect(sameDirectory('/p/a.png', '/p/q/a.png')).toBe(false);
    expect(sameDirectory('C:\\p\\a.png', 'C:\\p\\b.png')).toBe(true);
  });
});

describe('thumbnail strip', () => {
  it('mounts only the thumbnails near the visible part', () => {
    expect(stripWindow(1000, 100, 0, 500)).toEqual({ start: 0, end: 9 });
    expect(stripWindow(1000, 100, 5000, 500)).toEqual({ start: 46, end: 59 });
    expect(stripWindow(1000, 100, 99_900, 500)).toEqual({ start: 995, end: 1000 });
    expect(stripWindow(3, 100, 0, 500)).toEqual({ start: 0, end: 3 });
    expect(stripWindow(0, 100, 0, 500)).toEqual({ start: 0, end: 0 });
  });

  it('centres the current picture without scrolling past either end', () => {
    expect(stripScroll(50, 100, 100, 500)).toBe(4800);
    expect(stripScroll(0, 100, 100, 500)).toBe(0);
    expect(stripScroll(99, 100, 100, 500)).toBe(9500);
    expect(stripScroll(1, 3, 100, 500)).toBe(0);
  });
});
