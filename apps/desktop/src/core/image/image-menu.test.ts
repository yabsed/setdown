import { expect, it } from 'vitest';
import { imageMenu, menuZoom, readImageMenuContext, type ImageMenuContext, type ImageMenuItem } from './image-menu';

const base: ImageMenuContext = { ready: true, siblings: true, zoom: 'fit', canZoomIn: true, canZoomOut: false, fullscreen: false, slideshow: false,
  loop: false, interval: 5, thumbnails: false, information: false, background: 'dark', transparency: 'surrounding', editable: true };
const rows = (items: ImageMenuItem[], indent = ''): string[] => items.flatMap(item => item.type === 'separator' ? [`${indent}-`]
  : item.type === 'submenu' ? [`${indent}${item.label} >`, ...rows(item.items, `${indent}  `)]
  : [`${indent}${item.role ? (item.checked ? '(x) ' : '( ) ') : ''}${item.label}${item.enabled ? '' : ' (off)'}${item.accelerator ? ` [${item.accelerator}]` : ''}`]);

it('lists the file\'s commands in gThumb\'s order, then the viewer\'s own, each with the key that does the same', () => {
  expect(rows(imageMenu(base))).toEqual([
    'Open with Default Application', 'Edit Image… [E]',
    '-',
    'Copy Path', 'Copy Image [CmdOrCtrl+C]',
    '-',
    'Rename… [F2]', 'Move to Trash [Delete]', 'Reveal in Folder Tab', 'Show in System File Manager',
    '-',
    'Previous Picture [Left]', 'Next Picture [Right]', 'First Picture [Shift+Left]', 'Last Picture [Shift+Right]',
    '-',
    'Zoom >',
    '  ( ) Automatic [0]', '  (x) Full Image [X]', '  ( ) Maximize Size [Shift+X]', '  ( ) Fill Space [9]', '  ( ) Maximize Width [W]', '  ( ) Maximize Height [H]', '  -',
    '  ( ) 50%', '  ( ) 100% [1]', '  ( ) 200% [2]', '  ( ) 300% [3]', '  -', '  Zoom In [Plus]', '  Zoom Out (off) [-]',
    'Rotate >',
    '  Rotate Right [R]', '  Rotate Left [Shift+R]', '  -', '  Flip Horizontally [M]', '  Flip Vertically [L]',
    'View >',
    '  ( ) Thumbnails [F8]', '  ( ) Properties [I]', '  -',
    '  ( ) Follow Theme Background', '  (x) Dark Background', '  ( ) Light Background', '  ( ) Neutral Background', '  -',
    '  (x) Transparency: Background', '  ( ) Transparency: Checkered', '  ( ) Transparency: White', '  ( ) Transparency: Black',
    '-',
    '( ) Full Screen [F]',
    'Presentation >',
    '  Start Presentation [F5]', '  ( ) Loop', '  -',
    '  ( ) 1 Second', '  ( ) 2 Seconds', '  ( ) 3 Seconds', '  (x) 5 Seconds', '  ( ) 10 Seconds', '  ( ) 20 Seconds', '  ( ) 30 Seconds', '  ( ) 60 Seconds',
  ]);
});

it('reflects the state of the view and offers only what can be done', () => {
  const menu = rows(imageMenu({ ...base, zoom: 'actual', fullscreen: true, slideshow: true, loop: true, interval: 10, thumbnails: true,
    information: true, background: 'theme', transparency: 'checkerboard', canZoomOut: true, canZoomIn: false, editable: false }));
  for (const row of ['(x) Full Screen [F]', '  Stop Presentation [F5]', '  (x) Loop', '  (x) 10 Seconds', '  ( ) 5 Seconds', '  (x) 100% [1]', '  ( ) Full Image [X]',
    '  Zoom In (off) [Plus]', '  Zoom Out [-]', '  (x) Thumbnails [F8]', '  (x) Properties [I]', '  (x) Follow Theme Background', '  (x) Transparency: Checkered'])
    expect(menu).toContain(row);
  expect(menu.some(row => row.includes('Edit Image'))).toBe(false);
  // Every way of fitting and every fixed stop marks itself; another factor marks none.
  expect(rows(imageMenu({ ...base, zoom: 'best' }))).toContain('  (x) Automatic [0]');
  expect(rows(imageMenu({ ...base, zoom: '300' }))).toContain('  (x) 300% [3]');
  expect(rows(imageMenu({ ...base, zoom: 'other' })).filter(row => row.startsWith('  (x)') && /%|Image|Size|Space|Width|Height|Automatic/.test(row))).toEqual([]);
  expect(menuZoom(.5)).toBe('50'); expect(menuZoom(2)).toBe('200'); expect(menuZoom(1.5)).toBe('other'); expect(menuZoom('fit-height')).toBe('fit-height');
  // A folder with one picture has nowhere to step and nothing to show in turn.
  const alone = rows(imageMenu({ ...base, siblings: false }));
  for (const row of ['Previous Picture (off) [Left]', 'Next Picture (off) [Right]', 'First Picture (off) [Shift+Left]', 'Last Picture (off) [Shift+Right]', '  Start Presentation (off) [F5]'])
    expect(alone).toContain(row);
  // Before a picture is decoded (or when it cannot be) the file commands still work.
  const pending = rows(imageMenu({ ...base, ready: false }));
  for (const row of ['Copy Image (off) [CmdOrCtrl+C]', '  (x) Full Image (off) [X]', '  Rotate Right (off) [R]', 'Edit Image… (off) [E]']) expect(pending).toContain(row);
  for (const row of ['Rename… [F2]', 'Move to Trash [Delete]', 'Copy Path', 'Reveal in Folder Tab', 'Next Picture [Right]']) expect(pending).toContain(row);
});

it('keeps only known fields and values of a context that arrives over IPC', () => {
  expect(readImageMenuContext(null)).toBeNull();
  expect(readImageMenuContext('menu')).toBeNull();
  expect(readImageMenuContext({ ...base, zoom: 'huge', interval: 7, background: 'pink', transparency: 1, ready: 'yes', extra: true })).toEqual(
    { ...base, zoom: 'other', interval: 5, background: 'theme', transparency: 'surrounding', ready: false });
  expect(readImageMenuContext({ ...base, background: 'neutral', transparency: 'checkerboard', interval: 30 })).toEqual(
    { ...base, background: 'neutral', transparency: 'checkerboard', interval: 30 });
});
