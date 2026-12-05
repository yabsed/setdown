import { describe, expect, it } from 'vitest';
import { videoAction, videoBinding } from './video-bindings';
import { readVideoMenuContext, videoMenu, type VideoMenuContext, type VideoMenuItem } from './video-menu';

const NOTHING: VideoMenuContext = { ready: false, paused: false, previous: false, next: false, fullscreen: false, screenshots: false, tracks: false };
const PLAYING: VideoMenuContext = { ...NOTHING, ready: true, screenshots: true, tracks: true };
const FLAGS = Object.keys(NOTHING) as (keyof VideoMenuContext)[];
/** Every state a video can be in: each flag on or off. */
const EVERY: VideoMenuContext[] = Array.from({ length: 1 << FLAGS.length }, (_, bits) => Object.fromEntries(FLAGS.map((flag, index) => [flag, !!(bits & (1 << index))])) as VideoMenuContext);
const rows = (context: VideoMenuContext) => videoMenu(context).map(item => item.type === 'separator' ? '-' : item.label);
const commands = (context: VideoMenuContext) => videoMenu(context).flatMap(item => item.type === 'item' ? [item.command] : []);
const item = (context: VideoMenuContext, command: string) => videoMenu(context).find((entry): entry is Extract<VideoMenuItem, { type: 'item' }> => entry.type === 'item' && entry.command === command);

describe('what the page tells about the video', () => {
  it('is read flag by flag, and only true counts', () => {
    expect(readVideoMenuContext({ ready: true, paused: true, previous: true, next: true, fullscreen: true, screenshots: true, tracks: true }))
      .toEqual({ ready: true, paused: true, previous: true, next: true, fullscreen: true, screenshots: true, tracks: true });
    expect(readVideoMenuContext({ ready: true, paused: 1, previous: 'true', next: {}, fullscreen: [], screenshots: 'yes', tracks: null })).toEqual({ ...NOTHING, ready: true });
    expect(readVideoMenuContext({})).toEqual(NOTHING);
  });

  it('keeps nothing else that was sent along', () => {
    // The menu's rows come from these seven flags alone: a page cannot add a row, a label or a path of its own.
    const read = readVideoMenuContext({ ready: true, command: 'reveal', label: 'Run', path: '/etc/passwd', items: [{ label: 'Run' }] });
    expect(read).toEqual({ ...NOTHING, ready: true });
    expect(Object.keys(read!).sort()).toEqual([...FLAGS].sort());
  });

  it('is nothing at all when the page sends no object', () => {
    for (const value of [null, undefined, '', 'ready', 0, 1, true, false]) expect(readVideoMenuContext(value)).toBeNull();
  });
});

describe('the right-click menu', () => {
  it('is playback, then the picture, then the file, then the keys, while a video plays', () => {
    expect(rows({ ...PLAYING, previous: true, next: true })).toEqual(['Pause', 'Previous', 'Next', '-', 'Full Screen', 'Take Screenshot', 'Add Subtitle Track…', '-',
      'Show in Folder', 'Copy Path', 'Open With Default Application', '-', 'Preferences', 'Keyboard Shortcuts']);
  });

  it('names the row by what choosing it will do', () => {
    expect(item(PLAYING, 'play-pause')?.label).toBe('Pause');
    expect(item({ ...PLAYING, paused: true }, 'play-pause')?.label).toBe('Play');
    expect(item(PLAYING, 'fullscreen')?.label).toBe('Full Screen');
    expect(item({ ...PLAYING, fullscreen: true }, 'fullscreen')?.label).toBe('Leave Full Screen');
  });

  it('has Previous and Next only where the folder has a video that way', () => {
    expect(commands(PLAYING)).not.toContain('previous');
    expect(commands(PLAYING)).not.toContain('next');
    expect(rows({ ...PLAYING, previous: true }).slice(0, 3)).toEqual(['Pause', 'Previous', '-']);
    expect(rows({ ...PLAYING, next: true }).slice(0, 3)).toEqual(['Pause', 'Next', '-']);
  });

  it('leaves out what a video that did not open cannot do, and starts without a line', () => {
    // No picture: nothing to play, capture or add a subtitle to. The file is still there to be shown or opened elsewhere.
    expect(rows({ ...NOTHING, screenshots: true, tracks: true })).toEqual(['Full Screen', '-', 'Show in Folder', 'Copy Path', 'Open With Default Application', '-', 'Preferences', 'Keyboard Shortcuts']);
    // The folder's other videos can still be reached from one that failed.
    expect(rows({ ...NOTHING, previous: true, next: true }).slice(0, 4)).toEqual(['Previous', 'Next', '-', 'Full Screen']);
  });

  it('leaves out what the engine in use cannot do', () => {
    // The <video> element takes no screenshot and no added track.
    expect(commands({ ...PLAYING, screenshots: false, tracks: false })).toEqual(['play-pause', 'fullscreen', 'reveal', 'copy-path', 'open-external', 'preferences', 'shortcuts']);
    expect(commands({ ...PLAYING, screenshots: false })).toContain('add-subtitle');
    expect(commands({ ...PLAYING, tracks: false })).toContain('screenshot');
  });

  it('has each row exactly when it applies, in every state', () => {
    for (const context of EVERY) {
      const present = new Set(commands(context)), at = JSON.stringify(context);
      expect(present.has('play-pause'), at).toBe(context.ready);
      expect(present.has('previous'), at).toBe(context.previous);
      expect(present.has('next'), at).toBe(context.next);
      expect(present.has('screenshot'), at).toBe(context.ready && context.screenshots);
      expect(present.has('add-subtitle'), at).toBe(context.ready && context.tracks);
      for (const always of ['fullscreen', 'reveal', 'copy-path', 'open-external', 'preferences', 'shortcuts'] as const) expect(present.has(always), at).toBe(true);
    }
  });

  it('is well formed in every state: no row twice, no line at an end or beside another, every row named', () => {
    for (const context of EVERY) {
      const menu = videoMenu(context), at = JSON.stringify(context), chosen = commands(context);
      expect(new Set(chosen).size, at).toBe(chosen.length);
      expect(menu[0].type, at).toBe('item');
      expect(menu[menu.length - 1].type, at).toBe('item');
      menu.forEach((entry, index) => {
        if (entry.type === 'separator') expect(menu[index + 1].type, at).toBe('item');
        else expect(entry.label.trim(), at).not.toBe('');
      });
    }
  });

  it('writes beside a row the key that really does the same', () => {
    // A key shown in the menu and bound to something else in the table would teach the wrong key.
    const everything = { ...PLAYING, previous: true, next: true };
    expect(item(everything, 'play-pause')?.accelerator).toBe('Space');
    expect(videoBinding('SPACE')?.command).toBe('cycle pause');
    expect(item(everything, 'fullscreen')?.accelerator).toBe('F');
    expect(videoAction('f')).toBe('fullscreen');
    expect(item(everything, 'screenshot')?.accelerator).toBe('S');
    expect(videoBinding('s')?.command).toBe('screenshot');
    expect(item(everything, 'previous')?.accelerator).toBe('Alt+PageUp');
    expect(videoAction('alt+PGUP')).toBe('previous-file');
    expect(item(everything, 'next')?.accelerator).toBe('Alt+PageDown');
    expect(videoAction('alt+PGDWN')).toBe('next-file');
    // Rows without a key of their own show none.
    for (const command of ['add-subtitle', 'reveal', 'copy-path', 'open-external', 'preferences', 'shortcuts']) expect(item(everything, command)?.accelerator, command).toBeUndefined();
  });
});
