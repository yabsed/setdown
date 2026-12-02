import { expect, it } from 'vitest';
import { imageKey, type ImageKeyState } from './image-keys';

const plain: ImageKeyState = { slideshow: false, fullscreen: false };
const key = (code: string, modifiers: Partial<Record<'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey', boolean>> = {}) =>
  ({ code, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...modifiers });

it('steps with the arrows whatever the zoom, and goes to either end with Shift (gThumb)', () => {
  expect(imageKey(key('ArrowRight'), plain)).toBe('next');
  expect(imageKey(key('ArrowLeft'), plain)).toBe('previous');
  expect(imageKey(key('ArrowLeft', { shiftKey: true }), plain)).toBe('first');
  expect(imageKey(key('ArrowRight', { shiftKey: true }), plain)).toBe('last');
  expect(imageKey(key('ArrowUp'), plain)).toBeNull();
  expect(imageKey(key('ArrowDown'), plain)).toBeNull();
});

it('steps with Space, Backspace, the page keys, Home and End as well', () => {
  expect(imageKey(key('Space'), plain)).toBe('next');
  expect(imageKey(key('Backspace'), plain)).toBe('previous');
  expect(imageKey(key('PageDown'), plain)).toBe('next');
  expect(imageKey(key('PageUp'), plain)).toBe('previous');
  expect(imageKey(key('Home'), plain)).toBe('first');
  expect(imageKey(key('End'), plain)).toBe('last');
});

it('chooses a way of fitting with gThumb\'s letters and digits, read by their place on the keyboard', () => {
  expect(imageKey(key('KeyX'), plain)).toBe('zoom-fit');
  expect(imageKey(key('KeyX', { shiftKey: true }), plain)).toBe('zoom-max');
  expect(imageKey(key('KeyW'), plain)).toBe('zoom-width');
  expect(imageKey(key('KeyH'), plain)).toBe('zoom-height');
  expect(imageKey(key('Digit0'), plain)).toBe('zoom-best');
  expect(imageKey(key('Digit9'), plain)).toBe('zoom-fill');
  expect(imageKey(key('Digit1'), plain)).toBe('zoom-actual');
  expect(imageKey(key('Digit2'), plain)).toBe('zoom-200');
  expect(imageKey(key('Digit3'), plain)).toBe('zoom-300');
  expect(imageKey(key('Equal'), plain)).toBe('zoom-in');
  expect(imageKey(key('Equal', { shiftKey: true }), plain)).toBe('zoom-in');
  expect(imageKey(key('Minus'), plain)).toBe('zoom-out');
  expect(imageKey(key('Equal', { altKey: true }), plain)).toBe('zoom-in-fast');
  expect(imageKey(key('Equal', { altKey: true, shiftKey: true }), plain)).toBe('zoom-in-fast');
  expect(imageKey(key('Minus', { altKey: true }), plain)).toBe('zoom-out-fast');
});

it('opens the panels, full screen and the presentation with gThumb\'s keys', () => {
  expect(imageKey(key('F7'), plain)).toBe('controls');
  expect(imageKey(key('F8'), plain)).toBe('thumbnails');
  expect(imageKey(key('KeyI'), plain)).toBe('information');
  expect(imageKey(key('KeyE'), plain)).toBe('edit');
  expect(imageKey(key('KeyF'), plain)).toBe('fullscreen');
  expect(imageKey(key('F11'), plain)).toBe('fullscreen');
  expect(imageKey(key('F5'), plain)).toBe('slideshow');
  expect(imageKey(key('F2'), plain)).toBe('rename');
  expect(imageKey(key('Delete'), plain)).toBe('trash');
  expect(imageKey(key('ContextMenu'), plain)).toBe('menu');
  expect(imageKey(key('F10', { shiftKey: true }), plain)).toBe('menu');
  expect(imageKey(key('KeyQ'), plain)).toBeNull();
  expect(imageKey(key('Space', { shiftKey: true }), plain)).toBeNull();
});

it('turns and flips the view', () => {
  expect(imageKey(key('KeyR'), plain)).toBe('rotate-right');
  expect(imageKey(key('KeyR', { shiftKey: true }), plain)).toBe('rotate-left');
  expect(imageKey(key('BracketRight'), plain)).toBe('rotate-right');
  expect(imageKey(key('BracketLeft'), plain)).toBe('rotate-left');
  expect(imageKey(key('KeyL'), plain)).toBe('flip-vertical');
  expect(imageKey(key('KeyM'), plain)).toBe('flip-horizontal');
});

it('scrolls up and down with Alt and leaves Alt with Left and Right to the workspace', () => {
  expect(imageKey(key('ArrowUp', { altKey: true }), plain)).toBe('scroll-up');
  expect(imageKey(key('ArrowDown', { altKey: true }), plain)).toBe('scroll-down');
  expect(imageKey(key('ArrowUp', { altKey: true, shiftKey: true }), plain)).toBe('scroll-page-up');
  expect(imageKey(key('ArrowDown', { altKey: true, shiftKey: true }), plain)).toBe('scroll-page-down');
  expect(imageKey(key('Digit0', { altKey: true }), plain)).toBe('recenter');
  // The tab's history has these two; the workspace asks the viewer first (panShownImage).
  expect(imageKey(key('ArrowLeft', { altKey: true }), plain)).toBeNull();
  expect(imageKey(key('ArrowRight', { altKey: true }), plain)).toBeNull();
});

it('leaves combinations with Ctrl and Meta to the application', () => {
  for (const modifier of ['ctrlKey', 'metaKey'] as const) {
    expect(imageKey(key('KeyR', { [modifier]: true }), plain)).toBeNull();
    expect(imageKey(key('ArrowLeft', { [modifier]: true }), plain)).toBeNull();
    expect(imageKey(key('Equal', { [modifier]: true }), plain)).toBeNull();
  }
});

it('holds a slideshow with Space and leaves it, then full screen, with Escape', () => {
  expect(imageKey(key('Space'), { slideshow: true, fullscreen: true })).toBe('slideshow-pause');
  expect(imageKey(key('Escape'), { slideshow: true, fullscreen: true })).toBe('leave');
  expect(imageKey(key('Escape'), { slideshow: false, fullscreen: true })).toBe('leave');
  // In a window Escape is not the viewer's.
  expect(imageKey(key('Escape'), plain)).toBeNull();
});
