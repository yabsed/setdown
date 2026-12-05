import { describe, expect, it } from 'vitest';
import { pageCommandAllowed, pagePropertyAllowed } from './video-commands';
import { ASPECTS, NUMBER_OPTIONS, aspectOverride, cropFor } from './video-options';

const allowed = (name: unknown, ...args: unknown[]) => pageCommandAllowed(name, args);
const PROPERTY_COMMANDS = ['set', 'add', 'cycle', 'cycle-values', 'multiply'];
/** What a page may change: playback, the tracks chosen, and how the picture and the subtitles are drawn. */
const SETTABLE = ['pause', 'time-pos', 'volume', 'mute', 'speed', 'sid', 'aid', 'vid', 'secondary-sid', 'sub-delay', 'audio-delay', 'sub-scale', 'sub-pos', 'sub-visibility', 'chapter', 'loop-file',
  'ab-loop-a', 'ab-loop-b', 'contrast', 'brightness', 'gamma', 'saturation', 'hue', 'video-rotate', 'video-aspect-override', 'video-crop', 'video-zoom', 'video-pan-x', 'video-pan-y', 'background-color'];
/**
 * Properties and options of mpv that name a file, a folder, a socket, a program, a script or a filter, that decide
 * what mpv loads and writes by itself, or that the host depends on to run. Set from a page, any of them would reach
 * outside the playing video.
 */
const NEVER_SETTABLE = ['screenshot-directory', 'screenshot-dir', 'screenshot-template', 'screenshot-format', 'input-ipc-server', 'input-ipc-client', 'input-conf', 'input-commands', 'include', 'config',
  'config-dir', 'profile', 'scripts', 'script', 'script-opts', 'script-opts/ytdl_hook-ytdl_path', 'load-scripts', 'load-stats-overlay', 'osc', 'ytdl', 'ytdl-raw-options', 'stream-record', 'record-file',
  'stream-dump', 'dump-stats', 'log-file', 'watch-later-directory', 'watch-later-dir', 'save-position-on-quit', 'write-filename-in-watch-later-config', 'sub-file', 'sub-files', 'sub-file-paths',
  'sub-auto', 'audio-file', 'audio-files', 'audio-file-paths', 'audio-file-auto', 'external-file', 'external-files', 'cover-art-files', 'cover-art-auto', 'autoload-files', 'stream-open-filename',
  'stream-lavf-o', 'demuxer-lavf-o', 'vf', 'af', 'lavfi-complex', 'glsl-shaders', 'icc-profile', 'lut', 'vo', 'ao', 'gpu-context', 'wid', 'audio-pipewire-remote', 'http-proxy', 'http-header-fields',
  'cookies', 'cookies-file', 'tls-ca-file', 'tls-cert-file', 'tls-key-file', 'cache-dir', 'demuxer-cache-dir', 'gpu-shader-cache-dir', 'icc-cache-dir', 'idle', 'input-default-bindings',
  'input-builtin-bindings', 'input-vo-keyboard', 'input-terminal', 'terminal', 'clipboard/text', 'dvd-device', 'bluray-device', 'cdda-device', 'ordered-chapters-files', 'chapters-file',
  'screenshot_directory', 'input_ipc_server'];
/**
 * Every command of mpv that is not allowed (the table in vendor/mpv/player/command.c, less the allowed ones), and
 * the commands of its JSON channel (vendor/mpv/input/ipc.c), which is the channel the host is spoken to on.
 */
const NEVER_COMMANDS = ['ignore', 'revert-seek', 'quit', 'quit-watch-later', 'stop', 'playlist-next', 'playlist-prev', 'playlist-next-playlist', 'playlist-prev-playlist', 'playlist-play-index',
  'playlist-shuffle', 'playlist-unshuffle', 'playlist-clear', 'playlist-remove', 'playlist-move', 'sub-step', 'sub-seek', 'print-text', 'expand-text', 'expand-path', 'normalize-path', 'escape-ass',
  'show-progress', 'sub-add', 'audio-add', 'video-add', 'sub-remove', 'audio-remove', 'video-remove', 'sub-reload', 'audio-reload', 'video-reload', 'rescan-external-files', 'screenshot-to-file',
  'screenshot-raw', 'loadfile', 'loadlist', 'run', 'subprocess', 'del', 'change-list', 'enable-section', 'disable-section', 'define-section', 'drop-buffers', 'af', 'af-command', 'vf-command',
  'ao-reload', 'script-binding', 'script-message', 'script-message-to', 'overlay-add', 'overlay-remove', 'osd-overlay', 'write-watch-later-config', 'delete-watch-later-config', 'mouse', 'keybind',
  'keypress', 'keydown', 'keyup', 'apply-profile', 'load-config-file', 'load-input-conf', 'load-script', 'dump-cache', 'ab-loop-dump-cache', 'ab-loop-align-cache', 'begin-vo-dragging',
  'update-clipboard', 'context-menu', 'discnav', 'flush-status-line', 'notify-property',
  'client_name', 'get_time_us', 'get_version', 'get_property', 'get_property_string', 'set_property', 'set_property_string', 'observe_property', 'observe_property_string', 'unobserve_property',
  'request_log_messages', 'enable_event', 'disable_event'];
/** Arguments that would make some allowed command pass. */
const ATTEMPTS: unknown[][] = [[], ['pause'], ['pause', 'yes'], ['toggle', 'hflip'], [0, 'absolute'], ['/etc/passwd'], ['']];

describe('what the player\'s own controls send', () => {
  it('seeks: by the bar, by the keys\' steps, and back to the start to play again', () => {
    expect(allowed('seek', 0, 'absolute')).toBe(true);
    expect(allowed('seek', 83.417, 'absolute')).toBe(true);
    expect(allowed('seek', -5)).toBe(true);
    expect(allowed('seek', 5, 'keyframes')).toBe(true);
    expect(allowed('seek', '50', 'absolute-percent', 'exact')).toBe(true);
  });

  it('steps frames, sets the A-B loop points and writes a line of text in the picture', () => {
    expect(allowed('frame-step')).toBe(true);
    expect(allowed('frame-step', 1, 'seek')).toBe(true);
    expect(allowed('frame-step', -1, 'seek')).toBe(true);
    expect(allowed('frame-back-step')).toBe(true);
    expect(allowed('ab-loop')).toBe(true);
    // "2x" while a key is held, for an hour at most, and the empty line that takes it away.
    expect(allowed('show-text', '2x ⏩︎', 3_600_000)).toBe(true);
    expect(allowed('show-text', '', 1)).toBe(true);
  });

  it('toggles play and mute', () => {
    expect(allowed('cycle', 'pause')).toBe(true);
    expect(allowed('cycle', 'mute')).toBe(true);
  });

  it('mirrors the picture across and down', () => {
    expect(allowed('vf', 'toggle', 'hflip')).toBe(true);
    expect(allowed('vf', 'toggle', 'vflip')).toBe(true);
  });

  it('takes a screenshot', () => {
    expect(allowed('screenshot')).toBe(true);
  });

  it('sets what the controls and the options popover change', () => {
    for (const property of ['pause', 'volume', 'mute', 'speed', 'loop-file', 'sid', 'aid', 'secondary-sid', 'chapter', 'video-rotate', 'video-zoom', 'background-color', 'video-aspect-override', 'video-crop',
      ...NUMBER_OPTIONS.map(option => option.property)]) expect(pagePropertyAllowed(property), property).toBe(true);
    // And through the command, with the values those controls give.
    expect(allowed('set', 'pause', false)).toBe(true);
    expect(allowed('set', 'sid', 'no')).toBe(true);
    expect(allowed('set', 'sid', 2)).toBe(true);
    expect(allowed('set', 'loop-file', 'inf')).toBe(true);
    expect(allowed('set', 'background-color', '#1e1e1e')).toBe(true);
    for (const aspect of ASPECTS) expect(allowed('set', 'video-aspect-override', aspectOverride(aspect.ratio)), aspect.label).toBe(true);
    expect(allowed('set', 'video-crop', cropFor(4 / 3, 1920, 1080))).toBe(true);
    expect(allowed('set', 'video-crop', '')).toBe(true);
  });
});

describe('properties', () => {
  it('of playback, the chosen tracks and the look of picture and subtitles are a page\'s to change', () => {
    for (const property of SETTABLE) expect(pagePropertyAllowed(property), property).toBe(true);
  });

  it('can be changed by every command that takes a property first', () => {
    for (const name of PROPERTY_COMMANDS) for (const property of SETTABLE) {
      expect(allowed(name, property), `${name} ${property}`).toBe(true);
      expect(allowed(name, property, 1), `${name} ${property}`).toBe(true);
      expect(allowed(name, property, 'yes', 'no', true), `${name} ${property}`).toBe(true);
    }
    expect(allowed('cycle-values', 'loop-file', 'inf', 'no')).toBe(true);
    expect(allowed('add', 'sub-delay', -.1)).toBe(true);
    expect(allowed('multiply', 'speed', '1/1.1')).toBe(true);
    expect(allowed('cycle', 'sid', 'down')).toBe(true);
  });

  it('are refused when they name a file, a folder, a socket, a script or anything else mpv would act on by itself', () => {
    for (const property of NEVER_SETTABLE) {
      expect(pagePropertyAllowed(property), property).toBe(false);
      for (const name of PROPERTY_COMMANDS) {
        expect(allowed(name, property), `${name} ${property}`).toBe(false);
        expect(allowed(name, property, '/tmp/x'), `${name} ${property}`).toBe(false);
      }
    }
  });

  it('are refused under the prefixes that reach the same option another way', () => {
    // `options/pause` is `pause` to mpv, and `options/screenshot-directory` is how the directory would be reached past a name check.
    for (const property of [...SETTABLE, ...NEVER_SETTABLE]) for (const prefix of ['options/', 'file-local-options/', 'option-info/', 'property-list/', 'user-data/', '/', './', '../'])
      expect(pagePropertyAllowed(prefix + property), prefix + property).toBe(false);
    expect(allowed('set', 'options/screenshot-directory', '/home')).toBe(false);
    expect(allowed('set', 'options/input-ipc-server', '/tmp/mpv.sock')).toBe(false);
    expect(allowed('set', 'file-local-options/pause', 'yes')).toBe(false);
  });

  it('are matched whole and exactly: no other case, no space, no suffix, no list of several', () => {
    for (const property of ['Pause', 'PAUSE', ' pause', 'pause ', 'pause\n', 'pause\0', 'pause\0screenshot-directory', 'pause/', 'pause/x', 'pause,screenshot-directory', 'pause screenshot-directory',
      'pause;quit', 'volume=100', '--pause', 'no-pause', 'video-crop/w', 'time_pos', '']) expect(pagePropertyAllowed(property), JSON.stringify(property)).toBe(false);
  });

  it('are refused when the name is not text, even if it would read as an allowed one', () => {
    const disguised = { toString: () => 'pause', valueOf: () => 'pause' };
    for (const property of [undefined, null, 0, 1, true, ['pause'], [['pause']], { name: 'pause' }, disguised, new String('pause'), Symbol('pause'), () => 'pause'])
      expect(pagePropertyAllowed(property), typeof property).toBe(false);
    for (const name of PROPERTY_COMMANDS) {
      expect(allowed(name), name).toBe(false);
      expect(allowed(name, 5, 'pause'), name).toBe(false);
      expect(allowed(name, true), name).toBe(false);
    }
  });

  it('are not found among the names every object has', () => {
    // A lookup in a plain object would say yes to these.
    for (const property of ['constructor', '__proto__', 'prototype', 'toString', 'valueOf', 'hasOwnProperty', 'has', 'size', 'length']) {
      expect(pagePropertyAllowed(property), property).toBe(false);
      expect(allowed('set', property, 1), property).toBe(false);
      expect(allowed(property), property).toBe(false);
    }
  });

  it('must be the first argument: a word before the name lets no other property through', () => {
    // mpv's own form is `cycle-values !reverse <property> …`; with it the first argument is no longer the property.
    expect(allowed('cycle-values', '!reverse', 'pause', 'yes', 'no')).toBe(false);
    expect(allowed('cycle-values', '!reverse', 'screenshot-directory', '/tmp')).toBe(false);
    expect(allowed('set', 'screenshot-directory', 'pause')).toBe(false);
    // What follows an allowed property is its value, whatever it says: mpv reads no second name there.
    expect(allowed('set', 'pause', 'screenshot-directory')).toBe(true);
  });
});

describe('commands that are refused', () => {
  it('open or add a file: the main process does that itself, after checking the path', () => {
    expect(allowed('loadfile', '/etc/passwd')).toBe(false);
    expect(allowed('loadfile', '/home/me/film.mkv', 'replace')).toBe(false);
    expect(allowed('loadfile', 'https://example.com/a.mp4', 'append-play')).toBe(false);
    expect(allowed('loadlist', '/tmp/list.m3u')).toBe(false);
    expect(allowed('sub-add', '/etc/passwd', 'auto')).toBe(false);
    expect(allowed('sub-add', '/home/me/film.srt')).toBe(false);
    expect(allowed('audio-add', '/home/me/film.mka', 'select')).toBe(false);
    expect(allowed('video-add', '/home/me/cover.png')).toBe(false);
    expect(allowed('rescan-external-files', 'reselect')).toBe(false);
  });

  it('run a program or talk to a script', () => {
    expect(allowed('run', '/bin/sh', '-c', 'id')).toBe(false);
    expect(allowed('subprocess', 'sh')).toBe(false);
    expect(allowed('script-message', 'anything')).toBe(false);
    expect(allowed('script-message-to', 'console', 'type', 'run sh')).toBe(false);
    expect(allowed('script-binding', 'stats/display-stats')).toBe(false);
    expect(allowed('load-script', '/tmp/evil.lua')).toBe(false);
    expect(allowed('load-config-file', '/tmp/mpv.conf')).toBe(false);
    expect(allowed('load-input-conf', 'memory://q run sh')).toBe(false);
  });

  it('write a file somewhere of the page\'s choosing', () => {
    expect(allowed('screenshot-to-file', '/home/me/.bashrc')).toBe(false);
    expect(allowed('screenshot-raw')).toBe(false);
    expect(allowed('dump-cache', 0, 'no', '/tmp/out.mkv')).toBe(false);
    expect(allowed('write-watch-later-config')).toBe(false);
    expect(allowed('set', 'screenshot-directory', '/home/me')).toBe(false);
    expect(allowed('set', 'screenshot-template', '../../x')).toBe(false);
    expect(allowed('set', 'input-ipc-server', '/tmp/mpv.sock')).toBe(false);
    expect(allowed('set', 'stream-record', '/tmp/out.ts')).toBe(false);
    expect(allowed('set', 'log-file', '/tmp/log')).toBe(false);
  });

  it('take a screenshot with any argument at all', () => {
    // None is needed, so none is taken: not even the harmless ones.
    for (const args of [['video'], ['subtitles'], ['window'], ['each-frame'], ['subtitles+each-frame'], [''], [0], [false], ['video', '/tmp/x.png']]) expect(allowed('screenshot', ...args), String(args)).toBe(false);
  });

  it('apply any filter but the two mirrors, or do anything to those but toggle them', () => {
    for (const args of [[], ['toggle'], ['toggle', 'hflip', 'vflip'], ['toggle', 'hflip,vflip'], ['toggle', 'hflip,lavfi=[movie=/etc/passwd]'], ['toggle', 'lavfi=[movie=/etc/passwd]'], ['toggle', '@x:hflip'],
      ['toggle', 'hflip:x'], ['toggle', 'HFLIP'], ['toggle', ' hflip'], ['toggle', 'hflip '], ['toggle', 'rotate'], ['toggle', 'crop=10:10'], ['toggle', 'format=yuv420p'], ['toggle', ''], ['add', 'hflip'],
      ['set', 'hflip'], ['pre', 'hflip'], ['append', 'vflip'], ['remove', 'hflip'], ['del', 'hflip'], ['clr', ''], ['help'], ['TOGGLE', 'hflip'], ['hflip', 'toggle'], ['hflip'], [true, 'hflip'], ['toggle', true],
      ['toggle', 1]]) expect(allowed('vf', ...args), JSON.stringify(args)).toBe(false);
    expect(allowed('af', 'toggle', 'hflip')).toBe(false);
    expect(allowed('af', 'add', 'lavfi=[amovie=/etc/passwd]')).toBe(false);
    expect(allowed('change-list', 'vf', 'toggle', 'hflip')).toBe(false);
    expect(allowed('change-list', 'glsl-shaders', 'toggle', '/tmp/x.glsl')).toBe(false);
    expect(allowed('set', 'vf', 'lavfi=[movie=/etc/passwd]')).toBe(false);
  });

  it('end the host, or reach mpv\'s keys and configuration', () => {
    for (const name of ['quit', 'quit-watch-later', 'stop']) expect(allowed(name), name).toBe(false);
    expect(allowed('quit', 0)).toBe(false);
    expect(allowed('keypress', 'q')).toBe(false);
    expect(allowed('keydown', 'q')).toBe(false);
    expect(allowed('keybind', 'q', 'run sh')).toBe(false);
    expect(allowed('define-section', 'x', 'a run sh', 'force')).toBe(false);
    expect(allowed('enable-section', 'x')).toBe(false);
    expect(allowed('apply-profile', 'x')).toBe(false);
  });

  it('are the JSON channel\'s own commands, which would set and read any property past the list', () => {
    // The host is spoken to on mpv's JSON channel, where `set_property` is a command like any other.
    expect(allowed('set_property', 'screenshot-directory', '/home/me')).toBe(false);
    expect(allowed('set_property', 'pause', true)).toBe(false);
    expect(allowed('set_property_string', 'input-ipc-server', '/tmp/mpv.sock')).toBe(false);
    expect(allowed('get_property', 'path')).toBe(false);
    expect(allowed('get_property_string', 'clipboard/text')).toBe(false);
    expect(allowed('observe_property', 99, 'clipboard/text')).toBe(false);
    expect(allowed('unobserve_property', 1)).toBe(false);
    expect(allowed('request_log_messages', 'trace')).toBe(false);
  });

  it('are every command of mpv outside the list, with whatever arguments would make another command pass', () => {
    for (const name of NEVER_COMMANDS) for (const args of ATTEMPTS) expect(pageCommandAllowed(name, args), `${name} ${JSON.stringify(args)}`).toBe(false);
  });

  it('are those commands spelled with the underscore mpv reads as a hyphen', () => {
    // mpv finds `sub_add` as `sub-add`. The list knows one spelling only, so neither a refused command nor an allowed one passes in the other.
    for (const name of [...NEVER_COMMANDS, 'show-text', 'frame-step', 'frame-back-step', 'ab-loop', 'cycle-values'].filter(name => name.includes('-')))
      for (const args of ATTEMPTS) expect(pageCommandAllowed(name.replace(/-/g, '_'), args), name).toBe(false);
  });

  it('come after a word mpv reads as a prefix: the command would be the word behind it', () => {
    // In a command sent as a list, mpv takes leading words such as `no-osd` for flags and the next one for the command.
    const prefixes = ['no-osd', 'osd-bar', 'osd-msg', 'osd-msg-bar', 'osd-auto', 'expand-properties', 'raw', 'repeatable', 'nonrepeatable', 'nonscalable', 'async', 'sync'];
    for (const prefix of prefixes) {
      expect(allowed(prefix, 'loadfile', '/etc/passwd'), prefix).toBe(false);
      expect(allowed(prefix, 'run', 'sh'), prefix).toBe(false);
      expect(allowed(prefix, 'set', 'screenshot-directory', '/home/me'), prefix).toBe(false);
      expect(allowed(prefix, 'quit'), prefix).toBe(false);
      // Nor with an allowed command behind it: the page has no use for the prefixes, and `expand-properties` would
      // let `show-text` print any property of mpv into the picture.
      expect(allowed(prefix, 'seek', 5), prefix).toBe(false);
      expect(allowed(prefix, 'set', 'pause', 'yes'), prefix).toBe(false);
      expect(allowed(prefix, 'show-text', '${path}'), prefix).toBe(false);
      expect(allowed(prefix, prefix, 'loadfile', '/etc/passwd'), prefix).toBe(false);
      expect(allowed(prefix), prefix).toBe(false);
    }
  });

  it('are those whose name only looks like an allowed one', () => {
    for (const name of ['', ' ', 'Seek', 'SEEK', ' seek', 'seek ', 'seek\n', 'seek\0', 'seek;quit', 'seek; run sh', 'seek 10', 'no-osd seek', 'raw seek', 'expand-properties show-text', 'async seek',
      'nonrepeatable set', 'set pause', 'set pause yes', 'vf toggle hflip', 'screenshot video', 'cycle pause', 'screenshot-', '-screenshot', 'seek-', 'ab-loop-a', 'sets', 'addx', 'vf-', 'toggle', 'pause'])
      for (const args of [[], ['pause'], ['toggle', 'hflip'], [1]]) expect(pageCommandAllowed(name, args), `${JSON.stringify(name)} ${JSON.stringify(args)}`).toBe(false);
  });

  it('are those whose name is not text', () => {
    const disguised = { toString: () => 'seek', valueOf: () => 'seek' };
    for (const name of [undefined, null, 0, 1, true, false, ['seek'], ['seek', 5], [], {}, { name: 'seek' }, { command: ['seek', 5] }, disguised, new String('seek'), Symbol('seek'), () => 'seek', 10n])
      for (const args of [[], [5], ['pause']]) expect(pageCommandAllowed(name, args), typeof name).toBe(false);
  });

  it('are those with an argument that is not a plain value', () => {
    // mpv takes named options as a map (`loadfile` its file options) and lists as a list; a page sends neither.
    const disguised = { toString: () => '5', valueOf: () => 5 };
    for (const extra of [{}, { start: '10' }, [], ['absolute'], [[5]], null, undefined, disguised, new String('absolute'), new Number(5), () => 5, Symbol('x'), 10n, new Date(0), /x/, new Map(), new Uint8Array(1)]) {
      const at = Object.prototype.toString.call(extra);
      expect(allowed('seek', extra), at).toBe(false);
      expect(allowed('seek', 5, extra), at).toBe(false);
      expect(allowed('seek', 5, 'absolute', extra), at).toBe(false);
      expect(allowed('show-text', extra), at).toBe(false);
      expect(allowed('frame-step', extra), at).toBe(false);
      expect(allowed('ab-loop', extra), at).toBe(false);
      expect(allowed('screenshot', extra), at).toBe(false);
      expect(allowed('vf', 'toggle', extra), at).toBe(false);
      expect(allowed('vf', extra, 'hflip'), at).toBe(false);
      for (const name of PROPERTY_COMMANDS) {
        expect(allowed(name, extra), `${name} ${at}`).toBe(false);
        expect(allowed(name, 'pause', extra), `${name} ${at}`).toBe(false);
        expect(allowed(name, 'pause', 'yes', extra), `${name} ${at}`).toBe(false);
        expect(allowed(name, extra, 'pause'), `${name} ${at}`).toBe(false);
      }
    }
  });

  it('are refused with an allowed command\'s arguments too', () => {
    // Each name is judged by its own rule: arguments that pass for one command lend nothing to another.
    expect(allowed('loadfile', 'pause')).toBe(false);
    expect(allowed('run', 'toggle', 'hflip')).toBe(false);
    expect(allowed('sub-add', 'sid')).toBe(false);
    expect(allowed('vf', 'pause')).toBe(false);
    expect(allowed('vf', 'pause', 'yes')).toBe(false);
    expect(allowed('screenshot', 'pause')).toBe(false);
  });
});
