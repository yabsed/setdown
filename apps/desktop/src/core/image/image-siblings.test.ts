import { describe, expect, it } from 'vitest';
import type { FolderEntry } from '../files/folder-types';
import { afterRemoval, neighbour, positionLabel, sameDirectory, siblingImages, siblingMedia, siblingOrder, stripScroll, stripWindow } from './image-siblings';

const entry = (name: string, extra: Partial<FolderEntry> = {}): FolderEntry =>
  ({ path: `/p/${name}`, name, kind: 'document', size: 0, modified: 0, hidden: name.startsWith('.'), ...extra });
const names = (paths: string[]) => paths.map(path => path.slice(3));

describe('sibling pictures', () => {
  it('lists only the folder\'s pictures, in natural case-insensitive name order', () => {
    const entries = [entry('img10.png'), entry('IMG2.jpg'), entry('notes.md'), entry('img1.webp'), entry('clip.mp4'),
      entry('album.png', { kind: 'directory' }), entry('b.SVG'), entry('a.gif'), entry('raw.tiff', { kind: 'file' })];
    expect(names(siblingImages(entries))).toEqual(['a.gif', 'b.SVG', 'img1.webp', 'IMG2.jpg', 'img10.png']);
  });

  it('lists pictures and videos together for stepping, in one order, and nothing else', () => {
    const entries = [entry('img10.png'), entry('IMG2.jpg'), entry('notes.md'), entry('img1.webp'), entry('clip.mp4'), entry('clip.smi'), entry('main.ts'),
      entry('album.png', { kind: 'directory' }), entry('films.mkv', { kind: 'directory' }), entry('b.SVG'), entry('a.gif'), entry('img3.MKV'), entry('song.mp3')];
    expect(names(siblingMedia(entries))).toEqual(['a.gif', 'b.SVG', 'clip.mp4', 'img1.webp', 'IMG2.jpg', 'img3.MKV', 'img10.png']);
    // The same files as the two lists hold apart, and each list in the order it has within the common one.
    const media = siblingMedia(entries);
    expect(media.filter(path => siblingImages(entries).includes(path))).toEqual(siblingImages(entries));
    expect(names(siblingMedia(entries, { sort: 'name', descending: true }))).toEqual(names(media).reverse());
  });

  it('does not take a folder named like a video, nor a TypeScript file, for a video', () => {
    // `.ts` and `.mts` are MPEG transport streams elsewhere; in this application those names are TypeScript's.
    const entries = [entry('Season 1.mkv', { kind: 'directory' }), entry('main.ts'), entry('worker.mts'), entry('clip.mp4'), entry('raw.m2ts', { kind: 'file' })];
    expect(names(siblingMedia(entries))).toEqual(['clip.mp4', 'raw.m2ts']);
  });

  it('orders videos as it orders pictures, so that "next" means the same whatever the files are', () => {
    const stems = ['b', 'a10', 'A2', 'a1', '가', 'Z', '2화', '10화', 'img_7', 'img_07'];
    const stem = (path: string) => path.slice(3, path.lastIndexOf('.'));
    for (const order of [undefined, { sort: 'name' as const, descending: true }]) {
      expect(siblingMedia(stems.map(name => entry(`${name}.mp4`)), order).map(stem)).toEqual(siblingImages(stems.map(name => entry(`${name}.png`)), order).map(stem));
    }
    // Episode 2 before episode 10, whatever the reader's language does with the letters after them.
    expect(siblingMedia(stems.map(name => entry(`${name}.mkv`))).map(stem).slice(0, 2)).toEqual(['2화', '10화']);
    const dated = [entry('a.mp4', { modified: 3, size: 1 }), entry('b.png', { modified: 1, size: 9 }), entry('c.avi', { modified: 2, size: 5 })];
    expect(names(siblingMedia(dated, { sort: 'modified', descending: false }))).toEqual(['b.png', 'c.avi', 'a.mp4']);
    expect(names(siblingMedia(dated, { sort: 'size', descending: true }))).toEqual(['b.png', 'c.avi', 'a.mp4']);
  });

  it('gives a list a step can cross from a picture to a video and back, and an empty one for a folder with neither', () => {
    const list = siblingMedia([entry('3.png'), entry('1.jpg'), entry('2.mkv'), entry('2.srt'), entry('2.smi')]);
    expect(names(list)).toEqual(['1.jpg', '2.mkv', '3.png']);
    expect(neighbour(list, '/p/1.jpg', 1, false)).toBe('/p/2.mkv');
    expect(neighbour(list, '/p/2.mkv', 1, false)).toBe('/p/3.png');
    expect(neighbour(list, '/p/2.mkv', -1, false)).toBe('/p/1.jpg');
    expect(neighbour(list, '/p/3.png', 1, false)).toBeNull();
    expect(siblingMedia([entry('notes.md'), entry('a.srt')])).toEqual([]);
    expect(siblingMedia([])).toEqual([]);
  });

  it('does not reorder the list it was given', () => {
    const entries = Object.freeze([entry('b.mp4'), entry('a.png')]);
    expect(names(siblingMedia(entries))).toEqual(['a.png', 'b.mp4']);
    expect(entries.map(item => item.name)).toEqual(['b.mp4', 'a.png']);
  });

  it('leaves hidden pictures and videos out of the common list except the one being shown', () => {
    const entries = [entry('.secret.png'), entry('.partial.mp4'), entry('a.png'), entry('b.mp4')];
    expect(names(siblingMedia(entries))).toEqual(['a.png', 'b.mp4']);
    expect(names(siblingMedia(entries, undefined, '/p/.partial.mp4'))).toEqual(['.partial.mp4', 'a.png', 'b.mp4']);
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
