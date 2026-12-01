import { expect, test } from 'vitest';
import { shortcutHint, shortcutLabel } from './shortcut-label';

test('keys read as a menu row writes them', () => {
  expect(shortcutLabel('CmdOrCtrl+Shift+E')).toBe('Ctrl+Shift+E');
  expect(shortcutLabel('CmdOrCtrl+Shift+E', true)).toBe('⌘+Shift+E');
  expect(shortcutLabel('CmdOrCtrl+Plus')).toBe('Ctrl++');
  // A key that acts alone, as in the picture viewer, is written alone.
  expect(shortcutLabel('Plus')).toBe('+');
  expect(shortcutLabel('Shift+F')).toBe('Shift+F');
  expect(shortcutLabel('F5')).toBe('F5');
});

test('a tooltip names the keys in brackets after its label', () => {
  expect(shortcutHint('Reload file', 'CmdOrCtrl+R')).toBe('Reload file (Ctrl+R)');
  expect(shortcutHint('Back', 'Alt+Left', true)).toBe('Back (Alt+Left)');
});
