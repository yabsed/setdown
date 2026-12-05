/**
 * The player's keys. The table is Cine's (vendor/cine/src/shortcuts.py:27-93), in mpv's own syntax: a key name and
 * the command it runs. The engine loads it as its input configuration, so a key press is forwarded by name and mpv
 * does the rest, including the short text it draws in the picture ("Volume: 85%").
 *
 * Left out, each because the application already uses the key (docs: Cine departures 6-9):
 * `=` `+` `-` and Ctrl+wheel (the tab's zoom), `ctrl+z` (undo), `ctrl+-` `ctrl+=` (zoom), the mouse's back and forward
 * buttons (the tab's history), and the playlist commands (a tab is one file).
 * Full screen and the other things only the window can do are in VIDEO_ACTIONS.
 */
export type VideoBinding = { key: string; command: string; label?: string; repeat?: false };

const text = (label: string, property: string, unit = '') => `show-text "${label}: \${${property}}${unit}"`;
const BACK = 'show-text "◀◀"', FORWARD = 'show-text "▶▶"';

export const VIDEO_BINDINGS: readonly VideoBinding[] = [
  { key: 'UP', command: `no-osd add volume 5; ${text('Volume', 'volume', '%')}`, label: 'Volume up' },
  { key: 'DOWN', command: `no-osd add volume -5; ${text('Volume', 'volume', '%')}`, label: 'Volume down' },
  { key: 'WHEEL_UP', command: `no-osd add volume 5; ${text('Volume', 'volume', '%')}` },
  { key: 'WHEEL_DOWN', command: `no-osd add volume -5; ${text('Volume', 'volume', '%')}` },
  { key: 'k', command: 'cycle pause', label: 'Play / pause', repeat: false },
  { key: 'p', command: 'cycle pause', label: 'Play / pause', repeat: false },
  { key: 'SPACE', command: 'cycle pause', label: 'Play / pause', repeat: false },
  { key: 'c', command: 'no-osd cycle sub-visibility', label: 'Show or hide subtitles', repeat: false },
  { key: 'z', command: `cycle sub; ${text('Subtitles', 'sub')}`, label: 'Next subtitle track', repeat: false },
  { key: 'Z', command: `cycle sub down; ${text('Subtitles', 'sub')}`, label: 'Previous subtitle track', repeat: false },
  { key: 'alt+z', command: `cycle secondary-sid; ${text('Secondary subtitles', 'secondary-sid')}`, label: 'Next secondary subtitle track', repeat: false },
  { key: 'a', command: `cycle audio; ${text('Audio', 'audio')}`, label: 'Next audio track', repeat: false },
  { key: 'A', command: `cycle audio down; ${text('Audio', 'audio')}`, label: 'Previous audio track', repeat: false },
  { key: 'j', command: `seek -10; ${BACK}`, label: 'Back 10 seconds' },
  { key: 'l', command: `seek 10; ${FORWARD}`, label: 'Forward 10 seconds' },
  { key: 'LEFT', command: `seek -5; ${BACK}`, label: 'Back 5 seconds' },
  { key: 'RIGHT', command: `seek 5; ${FORWARD}`, label: 'Forward 5 seconds' },
  { key: 'WHEEL_LEFT', command: `seek -5 keyframes; ${BACK}` },
  { key: 'WHEEL_RIGHT', command: `seek 5 keyframes; ${FORWARD}` },
  { key: 'shift+WHEEL_DOWN', command: `seek -5 keyframes; ${BACK}` },
  { key: 'shift+WHEEL_UP', command: `seek 5 keyframes; ${FORWARD}` },
  { key: ',', command: `add sub-delay -0.1; ${text('Subtitle delay', 'sub-delay')}`, label: 'Subtitles earlier' },
  { key: '.', command: `add sub-delay +0.1; ${text('Subtitle delay', 'sub-delay')}`, label: 'Subtitles later' },
  { key: 'PGUP', command: `add sub-pos -1; ${text('Subtitle position', 'sub-pos')}`, label: 'Move subtitles up' },
  { key: 'PGDWN', command: `add sub-pos +1; ${text('Subtitle position', 'sub-pos')}`, label: 'Move subtitles down' },
  { key: 'G', command: `add sub-scale +0.05; ${text('Subtitle size', 'sub-scale')}`, label: 'Larger subtitles' },
  { key: 'F', command: `add sub-scale -0.05; ${text('Subtitle size', 'sub-scale')}`, label: 'Smaller subtitles' },
  { key: 'm', command: 'no-osd cycle mute', label: 'Mute', repeat: false },
  { key: 'ctrl+[', command: `frame-step -1 seek; ${BACK}`, label: 'Back one frame' },
  { key: 'ctrl+]', command: `frame-step 1 seek; ${FORWARD}`, label: 'Forward one frame' },
  { key: 'ctrl+LEFT', command: 'add chapter -1', label: 'Previous chapter', repeat: false },
  { key: 'ctrl+RIGHT', command: 'add chapter 1', label: 'Next chapter', repeat: false },
  { key: 's', command: 'screenshot', label: 'Screenshot with subtitles', repeat: false },
  { key: 'S', command: 'screenshot video', label: 'Screenshot without subtitles', repeat: false },
  { key: 'i', command: 'script-binding stats/display-stats', label: 'Statistics', repeat: false },
  { key: 'I', command: 'script-binding stats/display-stats-toggle', label: 'Keep statistics shown', repeat: false },
  { key: 'ctrl+l', command: 'ab-loop', label: 'Set or clear A-B loop points', repeat: false },
  { key: 'L', command: `cycle-values loop-file "inf" "no"; ${text('Loop', 'loop-file')}`, label: 'Loop the file', repeat: false },
  { key: '1', command: `add contrast -1; ${text('Contrast', 'contrast')}`, label: 'Less contrast' },
  { key: '2', command: `add contrast 1; ${text('Contrast', 'contrast')}`, label: 'More contrast' },
  { key: '3', command: `add brightness -1; ${text('Brightness', 'brightness')}`, label: 'Darker' },
  { key: '4', command: `add brightness 1; ${text('Brightness', 'brightness')}`, label: 'Brighter' },
  { key: '5', command: `add gamma -1; ${text('Gamma', 'gamma')}`, label: 'Less gamma' },
  { key: '6', command: `add gamma 1; ${text('Gamma', 'gamma')}`, label: 'More gamma' },
  { key: '7', command: `add saturation -1; ${text('Saturation', 'saturation')}`, label: 'Less saturation' },
  { key: '8', command: `add saturation 1; ${text('Saturation', 'saturation')}`, label: 'More saturation' },
  { key: '[', command: `multiply speed 1/1.1; ${text('Speed', 'speed', 'x')}`, label: 'Slower', repeat: false },
  { key: ']', command: `multiply speed 1.1; ${text('Speed', 'speed', 'x')}`, label: 'Faster', repeat: false },
  { key: 'BS', command: `set speed 1.0; ${text('Speed', 'speed', 'x')}`, label: 'Normal speed' },
];

/** What the window does itself: mpv draws into a buffer and has no window to make full screen or menu to open. */
export type VideoAction = 'fullscreen' | 'leave-fullscreen' | 'controls' | 'menu' | 'previous-file' | 'next-file';
export const VIDEO_ACTIONS: readonly { key: string; action: VideoAction; label?: string }[] = [
  { key: 'f', action: 'fullscreen', label: 'Full screen' },
  { key: 'F11', action: 'fullscreen', label: 'Full screen' },
  { key: 'ESC', action: 'leave-fullscreen', label: 'Leave full screen' },
  // Cine shows its controls for the keyboard on Tab and Enter (window.py:1513-1520).
  { key: 'TAB', action: 'controls' }, { key: 'shift+TAB', action: 'controls' }, { key: 'ENTER', action: 'controls' }, { key: 'KP_ENTER', action: 'controls' },
  { key: 'MENU', action: 'menu' }, { key: 'shift+F10', action: 'menu' },
  // Not Cine's: its Previous and Next buttons have no key. These are the keys the picture viewer has no use for here.
  { key: 'alt+PGUP', action: 'previous-file', label: 'Previous video in the folder' },
  { key: 'alt+PGDWN', action: 'next-file', label: 'Next video in the folder' },
];

const COMMANDS = new Map(VIDEO_BINDINGS.map(binding => [binding.key, binding]));
const ACTIONS = new Map(VIDEO_ACTIONS.map(entry => [entry.key, entry.action]));
/** The binding of a key name as video-keys.ts spells it, or undefined. */
export const videoBinding = (key: string): VideoBinding | undefined => COMMANDS.get(key);
export const videoAction = (key: string): VideoAction | undefined => ACTIONS.get(key);

/** The table as an mpv input configuration, one binding a line. */
export function inputConfiguration(bindings: readonly VideoBinding[] = VIDEO_BINDINGS): string {
  return bindings.map(binding => `${binding.key} ${binding.command}`).join('\n') + '\n';
}

/** Keys and what they do, for a list a person reads; one row per action, its keys together. */
export function bindingHelp(): { label: string; keys: string[] }[] {
  const rows = new Map<string, string[]>();
  for (const entry of [...VIDEO_BINDINGS, ...VIDEO_ACTIONS]) if (entry.label) rows.set(entry.label, [...(rows.get(entry.label) ?? []), entry.key]);
  return [...rows].map(([label, keys]) => ({ label, keys }));
}
