/**
 * A key press as mpv names it. Keys are read by their place on the keyboard (`code`), not by the character they
 * give: with a Korean input method on, the Z key gives ㅋ, and the subtitle key must still be the subtitle key.
 * The picture viewer reads its keys the same way (core/image/image-keys.ts).
 */
type Key = Pick<KeyboardEvent, 'code' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'>;

// Maps, not plain objects: a key named `constructor` must find nothing.
const NAMED = new Map(Object.entries({
  ArrowLeft: 'LEFT', ArrowRight: 'RIGHT', ArrowUp: 'UP', ArrowDown: 'DOWN', Space: 'SPACE', Backspace: 'BS', Enter: 'ENTER', NumpadEnter: 'KP_ENTER',
  Tab: 'TAB', Escape: 'ESC', PageUp: 'PGUP', PageDown: 'PGDWN', Home: 'HOME', End: 'END', Insert: 'INS', Delete: 'DEL', ContextMenu: 'MENU',
}));
// The unshifted and shifted character of each punctuation key on the layout mpv's own tables assume (US).
const PUNCTUATION = new Map<string, [string, string]>(Object.entries({
  Comma: [',', '<'], Period: ['.', '>'], Slash: ['/', '?'], Semicolon: [';', ':'], Quote: ["'", '"'], BracketLeft: ['[', '{'], BracketRight: [']', '}'],
  Backslash: ['\\', '|'], Minus: ['-', '_'], Equal: ['=', '+'], Backquote: ['`', '~'],
}));
const DIGIT_SHIFTED = ')!@#$%^&*(';

export function mpvKeyName(event: Key): string | null {
  // The Meta key's combinations belong to the desktop.
  if (event.metaKey) return null;
  const { code } = event;
  let name: string, shiftUsed = false;
  if (/^Key[A-Z]$/.test(code)) { name = event.shiftKey ? code[3] : code[3].toLowerCase(); shiftUsed = true; }
  else if (/^Digit\d$/.test(code)) { name = event.shiftKey ? DIGIT_SHIFTED[Number(code[5])] : code[5]; shiftUsed = true; }
  else if (/^Numpad\d$/.test(code)) name = `KP${code[6]}`;
  else if (/^F\d{1,2}$/.test(code)) name = code;
  else if (PUNCTUATION.has(code)) { name = PUNCTUATION.get(code)![event.shiftKey ? 1 : 0]; shiftUsed = true; }
  else if (NAMED.has(code)) name = NAMED.get(code)!;
  else return null;
  // mpv spells a few characters out, because they mean something in its configuration syntax.
  if (name === '#') name = 'SHARP';
  return `${event.ctrlKey ? 'ctrl+' : ''}${event.altKey ? 'alt+' : ''}${event.shiftKey && !shiftUsed ? 'shift+' : ''}${name}`;
}

/**
 * A wheel notch as mpv names it; a touchpad's sideways scroll is its own pair of keys. A wheel rolled with Shift
 * held reaches this page as it is (Electron 45 on X11, measured with real wheel events), but Chromium can hand it
 * over as a sideways scroll instead, which the notebook allows for too (renderer/notebook/notebook-layout.ts):
 * a movement across alone with Shift held is the wheel with Shift, in both forms.
 */
export function mpvWheelName(event: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'shiftKey' | 'ctrlKey' | 'altKey'>): string | null {
  if (event.ctrlKey || event.altKey) return null;
  const turned = event.shiftKey && event.deltaY === 0 && event.deltaX !== 0;
  const across = turned ? 0 : event.deltaX, along = turned ? event.deltaX : event.deltaY;
  if (Math.abs(across) > Math.abs(along)) return across > 0 ? 'WHEEL_RIGHT' : 'WHEEL_LEFT';
  if (along === 0) return null;
  return `${event.shiftKey ? 'shift+' : ''}${along > 0 ? 'WHEEL_DOWN' : 'WHEEL_UP'}`;
}

const SHOWN = new Map(Object.entries({ UP: '↑', DOWN: '↓', LEFT: '←', RIGHT: '→', PGUP: 'Page Up', PGDWN: 'Page Down', BS: 'Backspace', SPACE: 'Space', ESC: 'Esc',
  ENTER: 'Enter', TAB: 'Tab', MENU: 'Menu' }));
/** A key of the table as a person reads it: `ctrl+LEFT` is "Ctrl+←", `G` is "Shift+G". */
export function keyLabel(name: string): string {
  // The plus key is named by the sign that also joins the parts: `ctrl++` is Ctrl with plus.
  const plus = name.endsWith('+'), parts = (plus ? name.slice(0, -1) : name).split('+').filter(Boolean), key = plus ? '+' : parts.pop() ?? '';
  const modifiers = parts.map(part => part[0].toUpperCase() + part.slice(1));
  if (/^[A-Z]$/.test(key)) modifiers.push('Shift');
  return [...modifiers, SHOWN.get(key) ?? (key.length === 1 ? key.toUpperCase() : key)].join('+');
}
