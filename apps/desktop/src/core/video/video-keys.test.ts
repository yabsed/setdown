import { describe, expect, it } from 'vitest';
import { keyLabel, mpvKeyName, mpvWheelName } from './video-keys';

type Press = Parameters<typeof mpvKeyName>[0];
type Notch = Parameters<typeof mpvWheelName>[0];
const press = (code: string, modifiers: Partial<Press> = {}): Press => ({ code, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...modifiers });
const shift = { shiftKey: true }, ctrl = { ctrlKey: true }, alt = { altKey: true };
const wheel = (deltaX: number, deltaY: number, modifiers: Partial<Notch> = {}): Notch => ({ deltaX, deltaY, shiftKey: false, ctrlKey: false, altKey: false, ...modifiers });

describe('a key press as mpv names it', () => {
  it('names a letter in lower case, and in upper case with Shift', () => {
    expect(mpvKeyName(press('KeyZ'))).toBe('z');
    expect(mpvKeyName(press('KeyZ', shift))).toBe('Z');
    expect(mpvKeyName(press('KeyA'))).toBe('a');
    expect(mpvKeyName(press('KeyG', shift))).toBe('G');
  });

  it('reads the key by its place, not by the character an input method gives', () => {
    // With a Korean input method on, the Z key gives ㅋ and Shift+Z gives ㅋ too: the subtitle keys must stay where they are.
    const hangul = { ...press('KeyZ'), key: 'ㅋ' }, shifted = { ...press('KeyZ', shift), key: 'ㅋ' }, composing = { ...press('KeyK'), key: 'Process' };
    expect(mpvKeyName(hangul)).toBe('z');
    expect(mpvKeyName(shifted)).toBe('Z');
    expect(mpvKeyName(composing)).toBe('k');
  });

  it('names digits, and with Shift the character above them', () => {
    expect(mpvKeyName(press('Digit1'))).toBe('1');
    expect(mpvKeyName(press('Digit8'))).toBe('8');
    expect(mpvKeyName(press('Digit0'))).toBe('0');
    expect(mpvKeyName(press('Digit1', shift))).toBe('!');
    expect(mpvKeyName(press('Digit8', shift))).toBe('*');
    expect(mpvKeyName(press('Digit0', shift))).toBe(')');
  });

  it('spells out the character that starts a comment in mpv\'s configuration', () => {
    expect(mpvKeyName(press('Digit3', shift))).toBe('SHARP');
    expect(mpvKeyName(press('Digit3', { ...shift, ...ctrl }))).toBe('ctrl+SHARP');
  });

  it('names punctuation by the character, shifted or not', () => {
    const plain: [string, string, string][] = [['Comma', ',', '<'], ['Period', '.', '>'], ['Slash', '/', '?'], ['Semicolon', ';', ':'], ['Quote', "'", '"'], ['BracketLeft', '[', '{'],
      ['BracketRight', ']', '}'], ['Backslash', '\\', '|'], ['Minus', '-', '_'], ['Equal', '=', '+'], ['Backquote', '`', '~']];
    for (const [code, unshifted, shifted] of plain) {
      expect(mpvKeyName(press(code)), code).toBe(unshifted);
      expect(mpvKeyName(press(code, shift)), code).toBe(shifted);
    }
  });

  it('gives the keys without a character mpv\'s own names', () => {
    const named: [string, string][] = [['ArrowLeft', 'LEFT'], ['ArrowRight', 'RIGHT'], ['ArrowUp', 'UP'], ['ArrowDown', 'DOWN'], ['Space', 'SPACE'], ['Backspace', 'BS'], ['Enter', 'ENTER'],
      ['NumpadEnter', 'KP_ENTER'], ['Tab', 'TAB'], ['Escape', 'ESC'], ['PageUp', 'PGUP'], ['PageDown', 'PGDWN'], ['Home', 'HOME'], ['End', 'END'], ['Insert', 'INS'], ['Delete', 'DEL'],
      ['ContextMenu', 'MENU'], ['F1', 'F1'], ['F11', 'F11'], ['F12', 'F12'], ['Numpad0', 'KP0'], ['Numpad9', 'KP9']];
    for (const [code, name] of named) expect(mpvKeyName(press(code)), code).toBe(name);
  });

  it('puts Ctrl and Alt in front, in that order', () => {
    expect(mpvKeyName(press('ArrowLeft', ctrl))).toBe('ctrl+LEFT');
    expect(mpvKeyName(press('KeyZ', alt))).toBe('alt+z');
    expect(mpvKeyName(press('KeyL', ctrl))).toBe('ctrl+l');
    expect(mpvKeyName(press('BracketLeft', ctrl))).toBe('ctrl+[');
    expect(mpvKeyName(press('PageUp', alt))).toBe('alt+PGUP');
    expect(mpvKeyName(press('ArrowLeft', { ...ctrl, ...alt }))).toBe('ctrl+alt+LEFT');
  });

  it('spends Shift on the character where the key has two, and names it where the key has one', () => {
    // `ctrl+Z`, never `ctrl+shift+Z`: the table and mpv both write the shifted character.
    expect(mpvKeyName(press('KeyZ', { ...ctrl, ...shift }))).toBe('ctrl+Z');
    expect(mpvKeyName(press('Equal', { ...ctrl, ...shift }))).toBe('ctrl++');
    expect(mpvKeyName(press('Tab', shift))).toBe('shift+TAB');
    expect(mpvKeyName(press('F10', shift))).toBe('shift+F10');
    expect(mpvKeyName(press('Space', shift))).toBe('shift+SPACE');
    expect(mpvKeyName(press('Numpad5', shift))).toBe('shift+KP5');
    expect(mpvKeyName(press('ArrowUp', { ...ctrl, ...alt, ...shift }))).toBe('ctrl+alt+shift+UP');
  });

  it('leaves every combination with the Meta key to the desktop', () => {
    for (const code of ['KeyZ', 'Space', 'ArrowLeft', 'F11', 'Digit1', 'Comma']) {
      expect(mpvKeyName(press(code, { metaKey: true })), code).toBeNull();
      expect(mpvKeyName(press(code, { metaKey: true, ...ctrl, ...shift })), code).toBeNull();
    }
  });

  it('has no name for a code that is only a property of every object', () => {
    for (const code of ['toString', 'constructor', '__proto__', 'valueOf', 'hasOwnProperty']) expect(mpvKeyName(press(code)), code).toBeNull();
  });

  it('has no name for a modifier pressed alone or a key it does not know', () => {
    for (const code of ['ShiftLeft', 'ControlRight', 'AltLeft', 'MetaLeft', 'CapsLock', 'NumpadAdd', 'NumpadDecimal', 'IntlBackslash', 'MediaPlayPause', 'AudioVolumeUp', 'Lang1', 'Unidentified', '',
      'Keyz', 'KeyAB', 'Digit10', 'F', 'F123', 'comma', 'arrowleft']) expect(mpvKeyName(press(code)), code).toBeNull();
  });
});

describe('a wheel notch as mpv names it', () => {
  it('names up and down, however large the step', () => {
    expect(mpvWheelName(wheel(0, -120))).toBe('WHEEL_UP');
    expect(mpvWheelName(wheel(0, 120))).toBe('WHEEL_DOWN');
    // A touchpad sends many small steps.
    expect(mpvWheelName(wheel(0, -.5))).toBe('WHEEL_UP');
    expect(mpvWheelName(wheel(0, .5))).toBe('WHEEL_DOWN');
  });

  it('names Shift with up and down', () => {
    expect(mpvWheelName(wheel(0, -120, shift))).toBe('shift+WHEEL_UP');
    expect(mpvWheelName(wheel(0, 120, shift))).toBe('shift+WHEEL_DOWN');
  });

  it('knows the wheel with Shift in the sideways scroll Chromium can make of it', () => {
    // Where Chromium turns the wheel for Shift, the page gets a movement across and none along.
    expect(mpvWheelName(wheel(-120, 0, shift))).toBe('shift+WHEEL_UP');
    expect(mpvWheelName(wheel(120, 0, shift))).toBe('shift+WHEEL_DOWN');
    // Without Shift the same movement is a sideways scroll, and with Shift a slanted one still is.
    expect(mpvWheelName(wheel(120, 0))).toBe('WHEEL_RIGHT');
    expect(mpvWheelName(wheel(120, 3, shift))).toBe('WHEEL_RIGHT');
  });

  it('names a sideways scroll by the larger of the two movements', () => {
    expect(mpvWheelName(wheel(40, 3))).toBe('WHEEL_RIGHT');
    expect(mpvWheelName(wheel(-40, -3))).toBe('WHEEL_LEFT');
    expect(mpvWheelName(wheel(3, 40))).toBe('WHEEL_DOWN');
    // A diagonal counts as up or down: a finger that drifts must not start seeking.
    expect(mpvWheelName(wheel(5, 5))).toBe('WHEEL_DOWN');
    expect(mpvWheelName(wheel(-5, -5))).toBe('WHEEL_UP');
  });

  it('leaves Ctrl and Alt with the wheel alone: Ctrl+wheel is the tab\'s zoom', () => {
    for (const modifiers of [ctrl, alt, { ...ctrl, ...shift }, { ...ctrl, ...alt }]) {
      expect(mpvWheelName(wheel(0, 120, modifiers))).toBeNull();
      expect(mpvWheelName(wheel(0, -120, modifiers))).toBeNull();
      expect(mpvWheelName(wheel(120, 0, modifiers))).toBeNull();
    }
  });

  it('has no name for an event that scrolls nowhere', () => {
    expect(mpvWheelName(wheel(0, 0))).toBeNull();
    expect(mpvWheelName(wheel(0, 0, shift))).toBeNull();
  });
});

describe('a key as a person reads it', () => {
  it('writes arrows as arrows and mpv\'s abbreviations as words', () => {
    expect(keyLabel('LEFT')).toBe('←');
    expect(keyLabel('RIGHT')).toBe('→');
    expect(keyLabel('UP')).toBe('↑');
    expect(keyLabel('DOWN')).toBe('↓');
    expect(keyLabel('SPACE')).toBe('Space');
    expect(keyLabel('BS')).toBe('Backspace');
    expect(keyLabel('PGUP')).toBe('Page Up');
    expect(keyLabel('PGDWN')).toBe('Page Down');
    expect(keyLabel('ESC')).toBe('Esc');
    expect(keyLabel('ENTER')).toBe('Enter');
    expect(keyLabel('TAB')).toBe('Tab');
    expect(keyLabel('MENU')).toBe('Menu');
    expect(keyLabel('F11')).toBe('F11');
  });

  it('writes the plus key, whose name is also the sign that joins the parts', () => {
    expect(keyLabel('+')).toBe('+');
    expect(keyLabel('ctrl++')).toBe('Ctrl++');
    expect(keyLabel('ctrl+alt++')).toBe('Ctrl+Alt++');
    expect(keyLabel(mpvKeyName(press('Equal', shift))!)).toBe('+');
    expect(keyLabel(mpvKeyName(press('Equal', { ...shift, ...ctrl }))!)).toBe('Ctrl++');
  });

  it('writes a name it has no word for as it is', () => {
    expect(keyLabel('constructor')).toBe('constructor');
    expect(keyLabel('toString')).toBe('toString');
  });

  it('writes a letter as the key cap shows it, and says Shift for the upper-case binding', () => {
    // `s` and `S` are two bindings; on the keyboard both are the key marked S.
    expect(keyLabel('s')).toBe('S');
    expect(keyLabel('S')).toBe('Shift+S');
    expect(keyLabel('G')).toBe('Shift+G');
    expect(keyLabel('k')).toBe('K');
    expect(keyLabel('1')).toBe('1');
    expect(keyLabel(',')).toBe(',');
    expect(keyLabel('[')).toBe('[');
  });

  it('writes modifiers with a capital, in the order given, before the key', () => {
    expect(keyLabel('ctrl+LEFT')).toBe('Ctrl+←');
    expect(keyLabel('alt+z')).toBe('Alt+Z');
    expect(keyLabel('ctrl+l')).toBe('Ctrl+L');
    expect(keyLabel('ctrl+[')).toBe('Ctrl+[');
    expect(keyLabel('alt+PGDWN')).toBe('Alt+Page Down');
    expect(keyLabel('shift+TAB')).toBe('Shift+Tab');
    expect(keyLabel('shift+F10')).toBe('Shift+F10');
    expect(keyLabel('ctrl+A')).toBe('Ctrl+Shift+A');
    expect(keyLabel('ctrl+alt+shift+UP')).toBe('Ctrl+Alt+Shift+↑');
  });

  it('reads back every name a key press can have', () => {
    // Whatever mpvKeyName gives for a letter, digit or named key can be shown without a name of mpv's leaking through.
    for (const code of ['KeyQ', 'Digit7', 'ArrowDown', 'Backspace', 'PageDown', 'Space', 'Escape', 'Comma'])
      for (const modifiers of [{}, shift, ctrl, alt, { ...ctrl, ...shift }]) {
        const label = keyLabel(mpvKeyName(press(code, modifiers))!);
        expect(label, code).not.toMatch(/(^|\+)(LEFT|RIGHT|UP|DOWN|BS|PGUP|PGDWN|SPACE|ESC|ctrl|alt|shift)($|\+)/);
        expect(label.split('+').every(part => part.length > 0), label).toBe(true);
      }
  });
});
