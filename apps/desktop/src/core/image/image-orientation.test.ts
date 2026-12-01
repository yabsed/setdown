import { expect, it } from 'vitest';
import { flipped, isUpright, orientationTransform, readOrientation, rotated, swapsSides, UPRIGHT, type Orientation } from './image-orientation';

// A picture as rows of labelled pixels, and the three elementary moves someone makes on what they see.
type Grid = string[][];
const picture: Grid = [['a', 'b', 'c'], ['d', 'e', 'f']];
const clockwise = (grid: Grid): Grid => grid[0].map((_, x) => grid.map(row => row[x]).reverse());
const leftRight = (grid: Grid): Grid => grid.map(row => [...row].reverse());
const topBottom = (grid: Grid): Grid => [...grid].reverse();
/** What the orientation claims to show: the original mirrored, then rotated clockwise. */
const shown = (orientation: Orientation): Grid => {
  let grid = orientation.mirror ? leftRight(picture) : picture;
  for (let turns = orientation.rotation / 90; turns > 0; turns--) grid = clockwise(grid);
  return grid;
};

it('reduces any sequence of rotations and flips to one mirror and one rotation', () => {
  const moves = {
    R: [(o: Orientation) => rotated(o, 1), clockwise], L: [(o: Orientation) => rotated(o, -1), (g: Grid) => clockwise(clockwise(clockwise(g)))],
    H: [(o: Orientation) => flipped(o, 'horizontal'), leftRight], V: [(o: Orientation) => flipped(o, 'vertical'), topBottom],
  } as const;
  for (const sequence of ['R', 'L', 'H', 'V', 'RH', 'HR', 'RV', 'VR', 'RRH', 'HVR', 'LHLV', 'RHRVRL', 'VVHH', 'RRRR']) {
    let orientation = UPRIGHT, grid = picture;
    for (const move of sequence) { const [turn, apply] = moves[move as keyof typeof moves]; orientation = turn(orientation); grid = apply(grid); }
    expect(shown(orientation), sequence).toEqual(grid);
  }
});

it('returns upright after four quarter turns or two equal flips', () => {
  let orientation = UPRIGHT;
  for (let turns = 0; turns < 4; turns++) orientation = rotated(orientation, 1);
  expect(isUpright(orientation)).toBe(true);
  expect(isUpright(flipped(flipped(UPRIGHT, 'vertical'), 'vertical'))).toBe(true);
  expect(rotated(UPRIGHT, -1)).toEqual({ rotation: 270, mirror: false });
  expect(flipped(UPRIGHT, 'vertical')).toEqual({ rotation: 180, mirror: true });
});

it('swaps width and height for quarter turns and writes the transform mirror-first', () => {
  expect(swapsSides({ rotation: 90, mirror: true })).toBe(true);
  expect(swapsSides({ rotation: 180, mirror: false })).toBe(false);
  expect(orientationTransform(UPRIGHT)).toBe('rotate(0deg)');
  expect(orientationTransform({ rotation: 270, mirror: true })).toBe('rotate(270deg) scaleX(-1)');
});

it('reads a saved orientation and treats anything else as upright', () => {
  expect(readOrientation({ rotation: 90, mirror: true })).toEqual({ rotation: 90, mirror: true });
  expect(readOrientation({ rotation: 45 })).toEqual(UPRIGHT);
  expect(readOrientation({ rotation: 180, mirror: 'yes' })).toEqual({ rotation: 180, mirror: false });
  expect(readOrientation(undefined)).toEqual(UPRIGHT);
});
