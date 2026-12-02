import type { ImageMenuCommand } from './image-menu';

/** What a key does in the picture viewer: a command of its menu, or one of the few things only a key does. */
export type ImageKeyCommand = ImageMenuCommand | 'scroll-up' | 'scroll-down' | 'scroll-page-up' | 'scroll-page-down' | 'recenter'
  | 'zoom-in-fast' | 'zoom-out-fast' | 'controls' | 'slideshow-pause' | 'leave' | 'menu';
export type ImageKeyState = { slideshow: boolean; fullscreen: boolean };
type Key = Pick<KeyboardEvent, 'code' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'>;

// Keys are read by their place on the keyboard, so a letter works while a Korean input method is on.
const PLAIN: Record<string, ImageKeyCommand> = {
  ArrowRight: 'next', ArrowLeft: 'previous',
  // Not gThumb's, and in nobody's way: the keys other viewers step with.
  Backspace: 'previous', PageUp: 'previous', PageDown: 'next', Home: 'first', End: 'last',
  Equal: 'zoom-in', NumpadAdd: 'zoom-in', Minus: 'zoom-out', NumpadSubtract: 'zoom-out',
  Digit1: 'zoom-actual', Numpad1: 'zoom-actual', Digit2: 'zoom-200', Numpad2: 'zoom-200', Digit3: 'zoom-300', Numpad3: 'zoom-300',
  KeyX: 'zoom-fit', KeyW: 'zoom-width', KeyH: 'zoom-height', Digit0: 'zoom-best', Numpad0: 'zoom-best', Digit9: 'zoom-fill', Numpad9: 'zoom-fill',
  F7: 'controls', KeyI: 'information', KeyE: 'edit', F8: 'thumbnails', KeyF: 'fullscreen', F11: 'fullscreen', F5: 'slideshow',
  KeyR: 'rotate-right', BracketRight: 'rotate-right', BracketLeft: 'rotate-left', KeyL: 'flip-vertical', KeyM: 'flip-horizontal',
  F2: 'rename', Delete: 'trash', ContextMenu: 'menu',
};
const SHIFTED: Record<string, ImageKeyCommand> = {
  ArrowLeft: 'first', ArrowRight: 'last', KeyX: 'zoom-max', KeyR: 'rotate-left', Equal: 'zoom-in', F10: 'menu',
};
const ALT: Record<string, ImageKeyCommand> = {
  ArrowUp: 'scroll-up', ArrowDown: 'scroll-down', Digit0: 'recenter', Numpad0: 'recenter',
  Equal: 'zoom-in-fast', NumpadAdd: 'zoom-in-fast', Minus: 'zoom-out-fast', NumpadSubtract: 'zoom-out-fast',
};
const ALT_SHIFTED: Record<string, ImageKeyCommand> = { ArrowUp: 'scroll-page-up', ArrowDown: 'scroll-page-down', Equal: 'zoom-in-fast' };

/**
 * gThumb's keys (vendor/gthumb/src/Ext/Shortcuts/Shortcuts.vala:206-240, the turns and flips at 256-259,
 * the presentation at 265): the arrows step whatever the zoom, Shift with them goes to the first and last picture, single
 * letters and digits choose a way of fitting, and Alt scrolls. Alt with Left or Right is the tab's history in
 * this application; the workspace hands those two to the viewer while its picture can be scrolled that way
 * (image-viewer-state.svelte.ts). Combinations with Ctrl or Meta belong to the application.
 */
export function imageKey(event: Key, state: ImageKeyState): ImageKeyCommand | null {
  if (event.ctrlKey || event.metaKey) return null;
  if (event.altKey) return (event.shiftKey ? ALT_SHIFTED : ALT)[event.code] ?? null;
  if (event.shiftKey) return SHIFTED[event.code] ?? null;
  // A running slideshow steps by itself; Space holds it on the current picture.
  if (event.code === 'Space') return state.slideshow ? 'slideshow-pause' : 'next';
  if (event.code === 'Escape') return state.slideshow || state.fullscreen ? 'leave' : null;
  return PLAIN[event.code] ?? null;
}
