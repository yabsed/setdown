import { expect, it } from 'vitest';
import { imageMenu, readImageMenuContext, type ImageMenuContext, type ImageMenuItem } from './image-menu';

const base: ImageMenuContext = { ready: true, siblings: true, zoom: 'fit', canZoomIn: true, canZoomOut: false, fullscreen: false, slideshow: false,
  loop: false, interval: 5, thumbnails: false, information: false, background: 'theme', transparency: 'surrounding', editable: true };
const rows = (items: ImageMenuItem[], indent = ''): string[] => items.flatMap(item => item.type === 'separator' ? [`${indent}-`]
  : item.type === 'submenu' ? [`${indent}${item.label} >`, ...rows(item.items, `${indent}  `)]
  : [`${indent}${item.role ? (item.checked ? '(x) ' : '( ) ') : ''}${item.label}${item.enabled ? '' : ' (off)'}${item.accelerator ? ` [${item.accelerator}]` : ''}`]);

it('lists the viewer\'s commands in Gwenview\'s order, each with the key that does the same', () => {
  expect(rows(imageMenu(base))).toEqual([
    '( ) Full Screen [F11]',
    'Slideshow >',
    '  Start Slideshow [S]', '  ( ) Loop', '  -',
    '  ( ) 1 Second', '  ( ) 2 Seconds', '  ( ) 3 Seconds', '  (x) 5 Seconds', '  ( ) 10 Seconds', '  ( ) 20 Seconds', '  ( ) 30 Seconds', '  ( ) 60 Seconds',
    '-',
    'Previous Picture [Backspace]', 'Next Picture [Space]', 'First Picture [Home]', 'Last Picture [End]',
    '-',
    'Zoom >',
    '  (x) Fit [F]', '  ( ) Fill [Shift+F]', '  ( ) 100% [1]', '  -', '  Zoom In [Plus]', '  Zoom Out (off) [-]',
    'Rotate >',
    '  Rotate Right [R]', '  Rotate Left [Shift+R]', '  -', '  Flip Horizontally [H]', '  Flip Vertically [V]',
    'View >',
    '  ( ) Thumbnails [T]', '  ( ) Information [I]', '  -',
    '  (x) Follow Theme Background', '  ( ) Light Background', '  ( ) Neutral Background', '  ( ) Dark Background', '  -',
    '  (x) Transparency Shows Background', '  ( ) Transparency Shows Checkerboard',
    '-',
    'Copy Image [CmdOrCtrl+C]', 'Copy Path',
    '-',
    'Rename… [F2]', 'Move to Trash [Delete]', 'Open with Default Application', 'Reveal in Folder Tab', 'Show in System File Manager', 'Edit Image… [E]',
  ]);
});

it('reflects the state of the view and offers only what can be done', () => {
  const menu = rows(imageMenu({ ...base, zoom: 'actual', fullscreen: true, slideshow: true, loop: true, interval: 10, thumbnails: true,
    information: true, background: 'dark', transparency: 'checkerboard', canZoomOut: true, canZoomIn: false, editable: false }));
  for (const row of ['(x) Full Screen [F11]', '  Stop Slideshow [S]', '  (x) Loop', '  (x) 10 Seconds', '  ( ) 5 Seconds', '  (x) 100% [1]', '  ( ) Fit [F]',
    '  Zoom In (off) [Plus]', '  Zoom Out [-]', '  (x) Thumbnails [T]', '  (x) Information [I]', '  (x) Dark Background', '  (x) Transparency Shows Checkerboard'])
    expect(menu).toContain(row);
  expect(menu.some(row => row.includes('Edit Image'))).toBe(false);
  // A folder with one picture has nowhere to step and nothing to show in turn.
  const alone = rows(imageMenu({ ...base, siblings: false }));
  for (const row of ['Previous Picture (off) [Backspace]', 'Next Picture (off) [Space]', 'First Picture (off) [Home]', 'Last Picture (off) [End]', '  Start Slideshow (off) [S]'])
    expect(alone).toContain(row);
  // Before a picture is decoded (or when it cannot be) the file commands still work.
  const pending = rows(imageMenu({ ...base, ready: false }));
  for (const row of ['Copy Image (off) [CmdOrCtrl+C]', '  (x) Fit (off) [F]', '  Rotate Right (off) [R]', 'Edit Image… (off) [E]']) expect(pending).toContain(row);
  for (const row of ['Rename… [F2]', 'Move to Trash [Delete]', 'Copy Path', 'Reveal in Folder Tab', 'Next Picture [Space]']) expect(pending).toContain(row);
});

it('keeps only known fields and values of a context that arrives over IPC', () => {
  expect(readImageMenuContext(null)).toBeNull();
  expect(readImageMenuContext('menu')).toBeNull();
  expect(readImageMenuContext({ ...base, zoom: 'huge', interval: 7, background: 'pink', transparency: 1, ready: 'yes', extra: true })).toEqual(
    { ...base, zoom: 'other', interval: 5, background: 'theme', transparency: 'surrounding', ready: false });
  expect(readImageMenuContext({ ...base, background: 'neutral', transparency: 'checkerboard', interval: 30 })).toEqual(
    { ...base, background: 'neutral', transparency: 'checkerboard', interval: 30 });
});
