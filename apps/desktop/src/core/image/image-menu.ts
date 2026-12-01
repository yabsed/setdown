import { SLIDESHOW_INTERVALS, slideshowInterval } from './slideshow';

/** What surrounds the picture: the theme's canvas, or a fixed tone to judge a picture against. */
export const IMAGE_BACKGROUNDS = ['theme', 'light', 'neutral', 'dark'] as const;
export type ImageBackground = typeof IMAGE_BACKGROUNDS[number];
/** What shows through a picture's transparent parts: whatever surrounds it, or a checkerboard. */
export const IMAGE_TRANSPARENCIES = ['surrounding', 'checkerboard'] as const;
export type ImageTransparency = typeof IMAGE_TRANSPARENCIES[number];

/** The picture viewer's context menu. Every command also has a key; the menu is where they are found. */
export type ImageMenuCommand = 'previous' | 'next' | 'first' | 'last'
  | 'zoom-fit' | 'zoom-fill' | 'zoom-actual' | 'zoom-in' | 'zoom-out'
  | 'rotate-right' | 'rotate-left' | 'flip-horizontal' | 'flip-vertical'
  | 'fullscreen' | 'slideshow' | 'slideshow-loop' | `interval-${number}`
  | 'thumbnails' | 'information' | `background-${ImageBackground}` | `transparency-${ImageTransparency}`
  | 'copy-image' | 'copy-path' | 'rename' | 'trash' | 'open-external' | 'reveal' | 'reveal-system' | 'edit';

export type ImageMenuContext = {
  /** A picture is on screen; until then only what needs none is offered. */
  ready: boolean;
  /** The folder holds another picture to step to. */
  siblings: boolean;
  zoom: 'fit' | 'fill' | 'actual' | 'other';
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
    ready: flag('ready'), siblings: flag('siblings'), zoom: one(['fit', 'fill', 'actual', 'other'] as const, input.zoom, 'other'),
    canZoomIn: flag('canZoomIn'), canZoomOut: flag('canZoomOut'), fullscreen: flag('fullscreen'), slideshow: flag('slideshow'), loop: flag('loop'),
    interval: slideshowInterval(input.interval), thumbnails: flag('thumbnails'), information: flag('information'),
    background: one(IMAGE_BACKGROUNDS, input.background, 'theme'), transparency: one(IMAGE_TRANSPARENCIES, input.transparency, 'surrounding'),
    editable: flag('editable'),
  };
}

const BACKGROUND_LABELS: Record<ImageBackground, string> = { theme: 'Follow Theme', light: 'Light', neutral: 'Neutral', dark: 'Dark' };

/**
 * Gwenview's order: full screen first, then moving between pictures, the view, copying, and the
 * file. The accelerators are hints for the viewer's own keys; nothing is registered for them.
 */
export function imageMenu(context: ImageMenuContext): ImageMenuItem[] {
  const item = (command: ImageMenuCommand, label: string, accelerator?: string, enabled = true): ImageMenuItem =>
    ({ type: 'command', command, label, enabled, ...(accelerator ? { accelerator } : {}) });
  const toggle = (command: ImageMenuCommand, label: string, checked: boolean, role: 'radio' | 'checkbox', accelerator?: string, enabled = true): ImageMenuItem =>
    ({ type: 'command', command, label, enabled, checked, role, ...(accelerator ? { accelerator } : {}) });
  const separator: ImageMenuItem = { type: 'separator' };
  const { ready, siblings } = context;
  return [
    toggle('fullscreen', 'Full Screen', context.fullscreen, 'checkbox', 'F11'),
    { type: 'submenu', label: 'Slideshow', items: [
      item('slideshow', context.slideshow ? 'Stop Slideshow' : 'Start Slideshow', 'S', siblings),
      toggle('slideshow-loop', 'Loop', context.loop, 'checkbox'), separator,
      ...SLIDESHOW_INTERVALS.map(seconds => toggle(`interval-${seconds}`, seconds === 1 ? '1 Second' : `${seconds} Seconds`, context.interval === seconds, 'radio')),
    ] },
    separator,
    item('previous', 'Previous Picture', 'Backspace', siblings), item('next', 'Next Picture', 'Space', siblings),
    item('first', 'First Picture', 'Home', siblings), item('last', 'Last Picture', 'End', siblings),
    separator,
    { type: 'submenu', label: 'Zoom', items: [
      toggle('zoom-fit', 'Fit', context.zoom === 'fit', 'radio', 'F', ready), toggle('zoom-fill', 'Fill', context.zoom === 'fill', 'radio', 'Shift+F', ready),
      toggle('zoom-actual', '100%', context.zoom === 'actual', 'radio', '1', ready), separator,
      item('zoom-in', 'Zoom In', 'Plus', ready && context.canZoomIn), item('zoom-out', 'Zoom Out', '-', ready && context.canZoomOut),
    ] },
    { type: 'submenu', label: 'Rotate', items: [
      item('rotate-right', 'Rotate Right', 'R', ready), item('rotate-left', 'Rotate Left', 'Shift+R', ready), separator,
      item('flip-horizontal', 'Flip Horizontally', 'H', ready), item('flip-vertical', 'Flip Vertically', 'V', ready),
    ] },
    { type: 'submenu', label: 'View', items: [
      toggle('thumbnails', 'Thumbnails', context.thumbnails, 'checkbox', 'T'), toggle('information', 'Information', context.information, 'checkbox', 'I'), separator,
      ...IMAGE_BACKGROUNDS.map(background => toggle(`background-${background}`, `${BACKGROUND_LABELS[background]} Background`, context.background === background, 'radio')), separator,
      toggle('transparency-surrounding', 'Transparency Shows Background', context.transparency === 'surrounding', 'radio'),
      toggle('transparency-checkerboard', 'Transparency Shows Checkerboard', context.transparency === 'checkerboard', 'radio'),
    ] },
    separator,
    item('copy-image', 'Copy Image', 'CmdOrCtrl+C', ready), item('copy-path', 'Copy Path'),
    separator,
    item('rename', 'Rename…', 'F2'), item('trash', 'Move to Trash', 'Delete'),
    item('open-external', 'Open with Default Application'), item('reveal', 'Reveal in Folder Tab'), item('reveal-system', 'Show in System File Manager'),
    ...(context.editable ? [item('edit', 'Edit Image…', 'E', ready)] : []),
  ];
}
