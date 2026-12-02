import { AUTO_ZOOMS, AUTO_ZOOM_LABELS, type AutoZoom } from './image-zoom';
import { SLIDESHOW_INTERVALS, slideshowInterval } from './slideshow';

/** What surrounds the picture: gThumb's near-black, the theme's canvas, or a fixed tone to judge a picture against. */
/** What the picture stands on. The theme's own tone comes first and is where a viewer starts; gThumb's near-black is one of the others. */
export const IMAGE_BACKGROUNDS = ['theme', 'dark', 'light', 'neutral'] as const;
export type ImageBackground = typeof IMAGE_BACKGROUNDS[number];
/**
 * What shows through a picture's transparent parts: whatever surrounds it, a checkerboard, white or black
 * (gThumb's TransparencyStyle, vendor/gthumb/src/Types.vala:159-163; its grey is the surrounding here).
 */
export const IMAGE_TRANSPARENCIES = ['surrounding', 'checkerboard', 'white', 'black'] as const;
export type ImageTransparency = typeof IMAGE_TRANSPARENCIES[number];
export const TRANSPARENCY_LABELS: Record<ImageTransparency, string> = { surrounding: 'Background', checkerboard: 'Checkered', white: 'White', black: 'Black' };

const ZOOM_COMMANDS = { best: 'zoom-best', fit: 'zoom-fit', max: 'zoom-max', fill: 'zoom-fill', 'fit-width': 'zoom-width', 'fit-height': 'zoom-height' } as const;
/** The command that chooses a way of fitting. */
export const zoomCommand = (mode: AutoZoom): ImageMenuCommand => ZOOM_COMMANDS[mode];
const ZOOM_KEYS: Record<AutoZoom, string> = { best: '0', fit: 'X', max: 'Shift+X', fill: '9', 'fit-width': 'W', 'fit-height': 'H' };

/** The picture viewer's commands. Every one also has a key or a control; the menu is where they are found. */
export type ImageMenuCommand = 'previous' | 'next' | 'first' | 'last'
  | typeof ZOOM_COMMANDS[AutoZoom] | 'zoom-50' | 'zoom-actual' | 'zoom-200' | 'zoom-300' | 'zoom-in' | 'zoom-out'
  | 'rotate-right' | 'rotate-left' | 'flip-horizontal' | 'flip-vertical'
  | 'fullscreen' | 'slideshow' | 'slideshow-loop' | `interval-${number}`
  | 'thumbnails' | 'information' | `background-${ImageBackground}` | `transparency-${ImageTransparency}`
  | 'copy-image' | 'copy-path' | 'rename' | 'trash' | 'open-external' | 'reveal' | 'reveal-system' | 'edit';

/** The zoom as the menu marks it: a way of fitting, one of its fixed stops, or another factor. */
export type MenuZoom = AutoZoom | '50' | 'actual' | '200' | '300' | 'other';
const MENU_ZOOM_VALUES: readonly MenuZoom[] = [...AUTO_ZOOMS, '50', 'actual', '200', '300', 'other'];
export const menuZoom = (zoom: AutoZoom | number): MenuZoom =>
  typeof zoom !== 'number' ? zoom : zoom === .5 ? '50' : zoom === 1 ? 'actual' : zoom === 2 ? '200' : zoom === 3 ? '300' : 'other';

export type ImageMenuContext = {
  /** A picture is on screen; until then only what needs none is offered. */
  ready: boolean;
  /** The folder holds another picture to step to. */
  siblings: boolean;
  zoom: MenuZoom;
  canZoomIn: boolean;
  canZoomOut: boolean;
  fullscreen: boolean;
  slideshow: boolean;
  loop: boolean;
  interval: number;
  thumbnails: boolean;
  information: boolean;
  background: ImageBackground;
  transparency: ImageTransparency;
  /** The editor opens this format (PNG, JPEG, static WebP). */
  editable: boolean;
};

export type ImageMenuItem = { type: 'separator' }
  | { type: 'submenu'; label: string; items: ImageMenuItem[] }
  | { type: 'command'; command: ImageMenuCommand; label: string; enabled: boolean; accelerator?: string; checked?: boolean; role?: 'radio' | 'checkbox' };

/** The context arrives over IPC: keep only the fields and values this menu understands. */
export function readImageMenuContext(value: unknown): ImageMenuContext | null {
  if (!value || typeof value !== 'object') return null;
  const input = value as Record<string, unknown>;
  const flag = (key: keyof ImageMenuContext) => input[key] === true;
  const one = <T extends string>(values: readonly T[], candidate: unknown, fallback: T): T => values.find(item => item === candidate) ?? fallback;
  return {
    ready: flag('ready'), siblings: flag('siblings'), zoom: one(MENU_ZOOM_VALUES, input.zoom, 'other'),
    canZoomIn: flag('canZoomIn'), canZoomOut: flag('canZoomOut'), fullscreen: flag('fullscreen'), slideshow: flag('slideshow'), loop: flag('loop'),
    interval: slideshowInterval(input.interval), thumbnails: flag('thumbnails'), information: flag('information'),
    background: one(IMAGE_BACKGROUNDS, input.background, 'theme'), transparency: one(IMAGE_TRANSPARENCIES, input.transparency, 'surrounding'),
    editable: flag('editable'),
  };
}

const BACKGROUND_LABELS: Record<ImageBackground, string> = { dark: 'Dark', theme: 'Follow Theme', light: 'Light', neutral: 'Neutral' };

/**
 * The file's commands first, in gThumb's order (vendor/gthumb/data/ui/viewer.ui:231-305: open, copy, then
 * rename and trash), then what the viewer itself does: moving between pictures, the view, full screen and the
 * presentation. The accelerators are hints for the viewer's own keys; nothing is registered for them.
 */
export function imageMenu(context: ImageMenuContext): ImageMenuItem[] {
  const item = (command: ImageMenuCommand, label: string, accelerator?: string, enabled = true): ImageMenuItem =>
    ({ type: 'command', command, label, enabled, ...(accelerator ? { accelerator } : {}) });
  const toggle = (command: ImageMenuCommand, label: string, checked: boolean, role: 'radio' | 'checkbox', accelerator?: string, enabled = true): ImageMenuItem =>
    ({ type: 'command', command, label, enabled, checked, role, ...(accelerator ? { accelerator } : {}) });
  const separator: ImageMenuItem = { type: 'separator' };
  const { ready, siblings } = context;
  return [
    item('open-external', 'Open with Default Application'),
    ...(context.editable ? [item('edit', 'Edit Image…', 'E', ready)] : []),
    separator,
    item('copy-path', 'Copy Path'), item('copy-image', 'Copy Image', 'CmdOrCtrl+C', ready),
    separator,
    item('rename', 'Rename…', 'F2'), item('trash', 'Move to Trash', 'Delete'),
    item('reveal', 'Reveal in Folder Tab'), item('reveal-system', 'Show in System File Manager'),
    separator,
    item('previous', 'Previous Picture', 'Left', siblings), item('next', 'Next Picture', 'Right', siblings),
    item('first', 'First Picture', 'Shift+Left', siblings), item('last', 'Last Picture', 'Shift+Right', siblings),
    separator,
    { type: 'submenu', label: 'Zoom', items: [
      ...AUTO_ZOOMS.map(mode => toggle(zoomCommand(mode), AUTO_ZOOM_LABELS[mode], context.zoom === mode, 'radio', ZOOM_KEYS[mode], ready)), separator,
      toggle('zoom-50', '50%', context.zoom === '50', 'radio', undefined, ready), toggle('zoom-actual', '100%', context.zoom === 'actual', 'radio', '1', ready),
      toggle('zoom-200', '200%', context.zoom === '200', 'radio', '2', ready), toggle('zoom-300', '300%', context.zoom === '300', 'radio', '3', ready), separator,
      item('zoom-in', 'Zoom In', 'Plus', ready && context.canZoomIn), item('zoom-out', 'Zoom Out', '-', ready && context.canZoomOut),
    ] },
    { type: 'submenu', label: 'Rotate', items: [
      item('rotate-right', 'Rotate Right', 'R', ready), item('rotate-left', 'Rotate Left', 'Shift+R', ready), separator,
      item('flip-horizontal', 'Flip Horizontally', 'M', ready), item('flip-vertical', 'Flip Vertically', 'L', ready),
    ] },
    { type: 'submenu', label: 'View', items: [
      toggle('thumbnails', 'Thumbnails', context.thumbnails, 'checkbox', 'F8'), toggle('information', 'Properties', context.information, 'checkbox', 'I'), separator,
      ...IMAGE_BACKGROUNDS.map(background => toggle(`background-${background}`, `${BACKGROUND_LABELS[background]} Background`, context.background === background, 'radio')), separator,
      ...IMAGE_TRANSPARENCIES.map(style => toggle(`transparency-${style}`, `Transparency: ${TRANSPARENCY_LABELS[style]}`, context.transparency === style, 'radio')),
    ] },
    separator,
    toggle('fullscreen', 'Full Screen', context.fullscreen, 'checkbox', 'F'),
    { type: 'submenu', label: 'Presentation', items: [
      item('slideshow', context.slideshow ? 'Stop Presentation' : 'Start Presentation', 'F5', siblings),
      toggle('slideshow-loop', 'Loop', context.loop, 'checkbox'), separator,
      ...SLIDESHOW_INTERVALS.map(seconds => toggle(`interval-${seconds}`, seconds === 1 ? '1 Second' : `${seconds} Seconds`, context.interval === seconds, 'radio')),
    ] },
  ];
}
