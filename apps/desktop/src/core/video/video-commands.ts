/**
 * What a page may ask of the video engine. The engine is mpv, whose commands can read and write any file and run
 * programs; a page gets the few that play a video it already has open. Opening a file and adding a subtitle or
 * audio file are not here: those take a path, and the main process sends them itself after checking it.
 */
const SETTABLE = new Set(['pause', 'time-pos', 'volume', 'mute', 'speed', 'sid', 'aid', 'vid', 'secondary-sid', 'sub-delay', 'audio-delay', 'sub-scale', 'sub-pos',
  'sub-visibility', 'chapter', 'loop-file', 'ab-loop-a', 'ab-loop-b', 'contrast', 'brightness', 'gamma', 'saturation', 'hue', 'video-rotate',
  'video-aspect-override', 'video-crop', 'video-zoom', 'video-pan-x', 'video-pan-y', 'background-color']);
/** Commands whose first argument names a property: allowed for the properties above. */
const PROPERTY_COMMANDS = new Set(['add', 'cycle', 'cycle-values', 'multiply', 'set']);
/** Commands that touch only the playing file. `screenshot` writes where the main process told mpv to, under a name it chose. */
const PLAIN_COMMANDS = new Set(['seek', 'frame-step', 'frame-back-step', 'ab-loop', 'screenshot', 'show-text']);
const FLIPS = new Set(['hflip', 'vflip']);

const scalar = (value: unknown) => typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';

export const pagePropertyAllowed = (property: unknown): property is string => typeof property === 'string' && SETTABLE.has(property);

export function pageCommandAllowed(name: unknown, args: readonly unknown[]): name is string {
  // Array.from: `every` alone would pass over the holes of a sparse array.
  if (typeof name !== 'string' || !Array.from(args).every(scalar)) return false;
  // Mirroring the picture is a filter; of all filters only these two, and only switched on and off.
  if (name === 'vf') return args.length === 2 && args[0] === 'toggle' && typeof args[1] === 'string' && FLIPS.has(args[1]);
  if (PROPERTY_COMMANDS.has(name)) return pagePropertyAllowed(args[0]);
  // A screenshot's arguments could name what is captured, never where it goes; none are needed, so none are taken.
  if (name === 'screenshot') return args.length === 0;
  return PLAIN_COMMANDS.has(name);
}
