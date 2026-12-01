/**
 * How a picture is turned for viewing: mirrored left to right first, then rotated clockwise.
 * Those two cover all eight ways a rectangle can be turned and flipped, so any sequence of
 * rotations and flips reduces to one such pair. Nothing here touches the file.
 */
export type Rotation = 0 | 90 | 180 | 270;
export type Orientation = { rotation: Rotation; mirror: boolean };
export const UPRIGHT: Orientation = { rotation: 0, mirror: false };

const turn = (degrees: number): Rotation => (((degrees % 360) + 360) % 360) as Rotation;
export const isRotation = (value: unknown): value is Rotation => value === 0 || value === 90 || value === 180 || value === 270;
export const isUpright = (orientation: Orientation): boolean => orientation.rotation === 0 && !orientation.mirror;
/** Width and height change places for a quarter turn. */
export const swapsSides = (orientation: Orientation): boolean => orientation.rotation % 180 !== 0;

export const rotated = (orientation: Orientation, direction: -1 | 1): Orientation =>
  ({ rotation: turn(orientation.rotation + direction * 90), mirror: orientation.mirror });
/**
 * A flip acts on the picture as it is seen now. Mirroring a rotated picture left to right is the
 * same as mirroring the original and rotating it the other way; top to bottom adds a half turn.
 */
export const flipped = (orientation: Orientation, axis: 'horizontal' | 'vertical'): Orientation =>
  ({ rotation: turn((axis === 'vertical' ? 180 : 0) - orientation.rotation), mirror: !orientation.mirror });

/** CSS applies the rightmost function first: mirror, then rotate. */
export const orientationTransform = (orientation: Orientation): string =>
  `rotate(${orientation.rotation}deg)${orientation.mirror ? ' scaleX(-1)' : ''}`;

/** The orientation saved with a picture's reading position; anything else reads as upright. */
export const readOrientation = (value: { rotation?: unknown; mirror?: unknown } | undefined): Orientation =>
  ({ rotation: isRotation(value?.rotation) ? value.rotation : 0, mirror: value?.mirror === true });
