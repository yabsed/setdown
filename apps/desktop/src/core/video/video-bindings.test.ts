import { describe, expect, it } from 'vitest';
import { bindingHelp, inputConfiguration, VIDEO_ACTIONS, VIDEO_BINDINGS, videoAction, videoBinding } from './video-bindings';
import { keyLabel, mpvKeyName, mpvWheelName } from './video-keys';

const command = (key: string) => videoBinding(key)?.command ?? '';
/** The commands of one binding, without the text they show: `no-osd add volume 5; show-text "…"` is [['add', 'volume', '5'], ['show-text']]. */
const steps = (text: string) => text.replace(/"[^"]*"/g, '').split(';').map(step => step.trim().split(/\s+/).filter(word => word && word !== 'no-osd')).filter(words => words.length);
const first = (key: string) => steps(command(key))[0] ?? [];

describe('the keys a person knows from other players', () => {
  it('plays and pauses on Space, K and P, once however long the key is held', () => {
    for (const key of ['SPACE', 'k', 'p']) expect(videoBinding(key)).toMatchObject({ command: 'cycle pause', repeat: false });
  });

  it('seeks with the arrows and J and L, and shows which way', () => {
    expect(command('LEFT')).toBe('seek -5; show-text "◀◀"');
    expect(command('RIGHT')).toBe('seek 5; show-text "▶▶"');
    expect(command('j')).toBe('seek -10; show-text "◀◀"');
    expect(command('l')).toBe('seek 10; show-text "▶▶"');
    // Held down, these keep going: that is how a person winds through a film.
    for (const key of ['LEFT', 'RIGHT', 'j', 'l']) expect(videoBinding(key)?.repeat, key).toBeUndefined();
  });

  it('changes the volume with up and down, by key and by wheel alike', () => {
    expect(first('UP')).toEqual(['add', 'volume', '5']);
    expect(first('DOWN')).toEqual(['add', 'volume', '-5']);
    expect(command('UP')).toContain('show-text "Volume: ${volume}%"');
    expect(command('WHEEL_UP')).toBe(command('UP'));
    expect(command('WHEEL_DOWN')).toBe(command('DOWN'));
    expect(first('m')).toEqual(['cycle', 'mute']);
  });

  it('has the subtitle keys: show, next and previous track, earlier and later, up and down, larger and smaller', () => {
    expect(first('c')).toEqual(['cycle', 'sub-visibility']);
    expect(first('z')).toEqual(['cycle', 'sub']);
    expect(first('Z')).toEqual(['cycle', 'sub', 'down']);
    expect(first('alt+z')).toEqual(['cycle', 'secondary-sid']);
    expect(first(',')).toEqual(['add', 'sub-delay', '-0.1']);
    expect(first('.')).toEqual(['add', 'sub-delay', '+0.1']);
    // mpv counts the position from the top: less is higher.
    expect(first('PGUP')).toEqual(['add', 'sub-pos', '-1']);
    expect(first('PGDWN')).toEqual(['add', 'sub-pos', '+1']);
    expect(first('G')).toEqual(['add', 'sub-scale', '+0.05']);
    expect(first('F')).toEqual(['add', 'sub-scale', '-0.05']);
  });

  it('steps frames, chapters and speed, and Backspace brings the speed back', () => {
    expect(first('ctrl+[')).toEqual(['frame-step', '-1', 'seek']);
    expect(first('ctrl+]')).toEqual(['frame-step', '1', 'seek']);
    expect(first('ctrl+LEFT')).toEqual(['add', 'chapter', '-1']);
    expect(first('ctrl+RIGHT')).toEqual(['add', 'chapter', '1']);
    expect(first('[')).toEqual(['multiply', 'speed', '1/1.1']);
    expect(first(']')).toEqual(['multiply', 'speed', '1.1']);
    expect(first('BS')).toEqual(['set', 'speed', '1.0']);
  });

  it('takes a screenshot with S, and without the subtitles with Shift+S', () => {
    expect(videoBinding('s')).toMatchObject({ command: 'screenshot', repeat: false });
    expect(videoBinding('S')).toMatchObject({ command: 'screenshot video', repeat: false });
  });
});

describe('what the window does itself', () => {
  it('goes full screen on F and F11 and leaves on Escape, none of which mpv hears of', () => {
    expect(videoAction('f')).toBe('fullscreen');
    expect(videoAction('F11')).toBe('fullscreen');
    expect(videoAction('ESC')).toBe('leave-fullscreen');
    // mpv draws into a buffer: it has no window to make full screen.
    for (const key of ['f', 'F11', 'ESC']) expect(videoBinding(key), key).toBeUndefined();
    expect(inputConfiguration()).not.toContain('fullscreen');
  });

  it('shows the controls on Tab and Enter, the menu on the Menu key, and steps through the folder on Alt+Page Up and Down', () => {
    for (const key of ['TAB', 'shift+TAB', 'ENTER', 'KP_ENTER']) expect(videoAction(key), key).toBe('controls');
    expect(videoAction('MENU')).toBe('menu');
    expect(videoAction('shift+F10')).toBe('menu');
    expect(videoAction('alt+PGUP')).toBe('previous-file');
    expect(videoAction('alt+PGDWN')).toBe('next-file');
  });

  it('tells Shift+F from F: one makes the subtitles smaller, the other fills the screen', () => {
    expect(videoAction('F')).toBeUndefined();
    expect(first('F')).toEqual(['add', 'sub-scale', '-0.05']);
  });
});

describe('the table as a whole', () => {
  const keys = [...VIDEO_BINDINGS, ...VIDEO_ACTIONS].map(entry => entry.key);

  it('gives every key one meaning', () => {
    // A key listed twice would silently keep the later line in the lookup and both lines in mpv's configuration.
    expect(keys.filter((key, index) => keys.indexOf(key) !== index)).toEqual([]);
  });

  it('holds only keys a keyboard or wheel can send', () => {
    // A key spelled in a way mpvKeyName never produces would sit in the list of shortcuts and do nothing.
    const sent = new Set<string>(['WHEEL_UP', 'WHEEL_DOWN', 'WHEEL_LEFT', 'WHEEL_RIGHT', 'shift+WHEEL_UP', 'shift+WHEEL_DOWN']);
    const codes = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(letter => `Key${letter}`).concat([...'0123456789'].flatMap(digit => [`Digit${digit}`, `Numpad${digit}`]),
      Array.from({ length: 12 }, (_, index) => `F${index + 1}`), ['Comma', 'Period', 'Slash', 'Semicolon', 'Quote', 'BracketLeft', 'BracketRight', 'Backslash', 'Minus', 'Equal', 'Backquote'],
      ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space', 'Backspace', 'Enter', 'NumpadEnter', 'Tab', 'Escape', 'PageUp', 'PageDown', 'Home', 'End', 'Insert', 'Delete', 'ContextMenu']);
    for (const code of codes) for (const modifiers of Array.from({ length: 8 }, (_, bits) => ({ shiftKey: !!(bits & 1), ctrlKey: !!(bits & 2), altKey: !!(bits & 4), metaKey: false }))) {
      const name = mpvKeyName({ code, ...modifiers });
      if (name) sent.add(name);
    }
    expect(keys.filter(key => !sent.has(key))).toEqual([]);
  });

  it('binds every name a wheel notch can have', () => {
    for (const [deltaX, deltaY] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) for (const shiftKey of [false, true]) {
      const name = mpvWheelName({ deltaX, deltaY, shiftKey, ctrlKey: false, altKey: false })!;
      expect(videoBinding(name), name).toBeDefined();
    }
  });

  it('leaves alone the keys the application uses: zoom, undo and the history buttons', () => {
    for (const key of ['=', '+', '-', 'ctrl+=', 'ctrl++', 'ctrl+-', 'ctrl+z', 'ctrl+WHEEL_UP', 'ctrl+WHEEL_DOWN', 'MBTN_BACK', 'MBTN_FORWARD']) {
      expect(videoBinding(key), key).toBeUndefined();
      expect(videoAction(key), key).toBeUndefined();
    }
  });

  it('knows no key outside the table, so that none of mpv\'s own defaults can be reached through it', () => {
    // The main process forwards a key only when videoBinding knows it. `q` and Ctrl+C are how mpv quits by default.
    for (const key of ['q', 'Q', 'ctrl+c', 'ctrl+w', 'o', '>', '<', 'POWER', 'CLOSE_WIN', 'STOP', 'MBTN_LEFT', 'space', 'Space', 'left', ' SPACE', 'SPACE ', '', 'constructor', '__proto__', 'toString'])
      expect(videoBinding(key), key).toBeUndefined();
    // Names are exact: the lower-case and upper-case letter are different keys.
    expect(videoBinding('z')).not.toBe(videoBinding('Z'));
    expect(videoBinding('l')).not.toBe(videoBinding('L'));
  });

  it('undoes with one key of a pair what the other does', () => {
    // Each pair as [less, more]: the key that lowers, goes back or comes earlier is the first.
    const pairs = [['DOWN', 'UP'], ['WHEEL_DOWN', 'WHEEL_UP'], ['LEFT', 'RIGHT'], ['j', 'l'], ['WHEEL_LEFT', 'WHEEL_RIGHT'], ['shift+WHEEL_DOWN', 'shift+WHEEL_UP'], [',', '.'], ['PGUP', 'PGDWN'],
      ['F', 'G'], ['ctrl+[', 'ctrl+]'], ['ctrl+LEFT', 'ctrl+RIGHT'], ['1', '2'], ['3', '4'], ['5', '6'], ['7', '8']];
    for (const [less, more] of pairs) {
      const a = first(less), b = first(more), amount = a.findIndex(word => /^[+-]?[\d.]+$/.test(word));
      expect(amount, less).toBeGreaterThan(0);
      // Same command on the same thing, by the same amount the other way.
      expect(a.filter((_, index) => index !== amount), less).toEqual(b.filter((_, index) => index !== amount));
      expect(Number(a[amount]), less).toBeLessThan(0);
      expect(Number(a[amount]) + Number(b[amount]), less).toBe(0);
    }
    const [slower, faster] = [first('[')[2], first(']')[2]];
    expect(slower).toBe(`1/${faster}`);
  });

  it('points the arrows it shows the way the command goes', () => {
    for (const binding of VIDEO_BINDINGS) {
      const [words] = steps(binding.command);
      if (words[0] !== 'seek' && words[0] !== 'frame-step') continue;
      expect(binding.command, binding.key).toContain(Number(words[1]) < 0 ? 'show-text "◀◀"' : 'show-text "▶▶"');
    }
  });

  it('shows the value of the thing the key just changed', () => {
    for (const binding of VIDEO_BINDINGS) {
      const shown = /\$\{([a-z-]+)\}/.exec(binding.command)?.[1];
      if (shown) expect(steps(binding.command)[0], binding.key).toContain(shown);
    }
  });

  it('does not repeat a key that switches something over or writes a file', () => {
    // Held for a second, Space must not flicker between play and pause, nor S write thirty pictures.
    for (const binding of VIDEO_BINDINGS) {
      const [verb] = steps(binding.command)[0];
      if (['cycle', 'cycle-values', 'screenshot', 'ab-loop', 'script-binding', 'multiply'].includes(verb)) expect(binding.repeat, binding.key).toBe(false);
    }
  });
});

describe('the table as mpv\'s input configuration', () => {
  it('has one line per binding, key first, in the table\'s order', () => {
    const configuration = inputConfiguration();
    // The last line ends too: mpv reads the text as a file.
    expect(configuration.endsWith('\n')).toBe(true);
    const lines = configuration.slice(0, -1).split('\n');
    expect(lines).toHaveLength(VIDEO_BINDINGS.length);
    lines.forEach((line, index) => expect(line).toBe(`${VIDEO_BINDINGS[index].key} ${VIDEO_BINDINGS[index].command}`));
    expect(lines).toContain('SPACE cycle pause');
    expect(lines).toContain('RIGHT seek 5; show-text "▶▶"');
    expect(lines).toContain('L cycle-values loop-file "inf" "no"; show-text "Loop: ${loop-file}"');
  });

  it('writes nothing mpv would read as something else', () => {
    for (const binding of VIDEO_BINDINGS) {
      // A key is one word; `#` starts a comment and a line break would start another binding.
      expect(binding.key, binding.key).toMatch(/^[^\s#]+$/);
      expect(binding.command, binding.key).not.toMatch(/[\n\r#]/);
      // An open quote would swallow the commands after it.
      expect((binding.command.match(/"/g) ?? []).length % 2, binding.key).toBe(0);
      expect(binding.command.trim(), binding.key).not.toBe('');
    }
  });

  it('holds only commands that act on the playing file', () => {
    const verbs = new Set(VIDEO_BINDINGS.flatMap(binding => steps(binding.command).map(words => words[0])));
    expect([...verbs].sort()).toEqual(['ab-loop', 'add', 'cycle', 'cycle-values', 'frame-step', 'multiply', 'screenshot', 'script-binding', 'seek', 'set', 'show-text']);
  });

  it('cannot end the host, open another file, run a program or load a script', () => {
    const words = VIDEO_BINDINGS.flatMap(binding => steps(binding.command).flat());
    for (const dangerous of ['quit', 'quit-watch-later', 'stop', 'run', 'subprocess', 'loadfile', 'loadlist', 'load-script', 'load-config-file', 'load-input-conf', 'playlist-next', 'playlist-prev',
      'script-message', 'script-message-to', 'sub-add', 'audio-add', 'video-add', 'screenshot-to-file', 'write-watch-later-config', 'dump-cache', 'change-list', 'vf', 'af', 'apply-profile'])
      expect(words, dangerous).not.toContain(dangerous);
    // The one thing a key sets outright is the speed; the only script it calls is mpv's own statistics page.
    expect(VIDEO_BINDINGS.flatMap(binding => steps(binding.command)).filter(step => step[0] === 'set')).toEqual([['set', 'speed', '1.0']]);
    expect(VIDEO_BINDINGS.flatMap(binding => steps(binding.command)).filter(step => step[0] === 'script-binding').map(step => step[1])).toEqual(['stats/display-stats', 'stats/display-stats-toggle']);
  });

  it('writes any other list the same way', () => {
    expect(inputConfiguration([{ key: 'x', command: 'seek 1' }, { key: 'ctrl+y', command: 'cycle mute' }])).toBe('x seek 1\nctrl+y cycle mute\n');
  });
});

describe('the list of keys a person reads', () => {
  const help = bindingHelp();
  const row = (label: string) => help.find(entry => entry.label === label)?.keys;

  it('has one row per thing a key does, with all its keys together', () => {
    expect(row('Play / pause')).toEqual(['k', 'p', 'SPACE']);
    expect(row('Full screen')).toEqual(['f', 'F11']);
    expect(row('Back 5 seconds')).toEqual(['LEFT']);
    expect(row('Leave full screen')).toEqual(['ESC']);
    expect(row('Next video in the folder')).toEqual(['alt+PGDWN']);
    const labels = help.map(entry => entry.label);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('lists every key that has a description exactly once, and no key without one', () => {
    const described = [...VIDEO_BINDINGS, ...VIDEO_ACTIONS].filter(entry => entry.label).map(entry => entry.key);
    expect(help.flatMap(entry => entry.keys).sort()).toEqual([...described].sort());
    // The wheel, and the keys that only show the controls or the menu, are not shortcuts to learn.
    for (const key of ['WHEEL_UP', 'WHEEL_LEFT', 'shift+WHEEL_DOWN', 'TAB', 'ENTER', 'MENU']) expect(help.some(entry => entry.keys.includes(key)), key).toBe(false);
  });

  it('puts keys in one row only when they do the same thing', () => {
    for (const entry of help) {
      const doing = new Set(entry.keys.map(key => videoBinding(key)?.command ?? videoAction(key)));
      expect(doing.size, entry.label).toBe(1);
      expect(doing.has(undefined), entry.label).toBe(false);
    }
  });

  it('can show every one of its keys in words, each differently', () => {
    const shown = help.flatMap(entry => entry.keys.map(keyLabel));
    expect(new Set(shown).size).toBe(shown.length);
    // None of mpv's own names (`PGDWN`, `BS`) is left standing.
    for (const label of shown) expect(label).not.toMatch(/(^|\+)[A-Z_]{2,}($|\+)/);
    expect(row('Play / pause')!.map(keyLabel)).toEqual(['K', 'P', 'Space']);
    expect(row('Smaller subtitles')!.map(keyLabel)).toEqual(['Shift+F']);
    expect(row('Previous chapter')!.map(keyLabel)).toEqual(['Ctrl+←']);
  });
});
