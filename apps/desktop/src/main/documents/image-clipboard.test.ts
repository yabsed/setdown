import { expect, it } from 'vitest';
import sharp from 'sharp';
import { clipboardPng, isPng } from './image-clipboard';
import { flipped, rotated, UPRIGHT, type Orientation } from '../../core/image/image-orientation';

// Six pixels that all differ, so every way of turning the picture gives a different grid.
type Grid = number[][][];
const colours = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0], [0, 255, 255], [255, 0, 255]];
const source: Grid = [colours.slice(0, 3), colours.slice(3)];
const clockwise = (grid: Grid): Grid => grid[0].map((_, x) => grid.map(row => row[x]).reverse());
const leftRight = (grid: Grid): Grid => grid.map(row => [...row].reverse());
const png = (grid: Grid) => sharp(Buffer.from(grid.flat(2)), { raw: { width: grid[0].length, height: grid.length, channels: 3 } }).png().toBuffer();
async function pixels(bytes: Uint8Array): Promise<Grid> {
  const { data, info } = await sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return Array.from({ length: info.height }, (_, y) => Array.from({ length: info.width }, (_, x) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)]));
}

it('copies the picture as it is seen: mirrored first, then rotated clockwise', async () => {
  const file = await png(source);
  const views: Orientation[] = [UPRIGHT, rotated(UPRIGHT, 1), rotated(rotated(UPRIGHT, 1), 1), rotated(UPRIGHT, -1),
    flipped(UPRIGHT, 'horizontal'), flipped(UPRIGHT, 'vertical'), flipped(rotated(UPRIGHT, 1), 'horizontal'), rotated(flipped(UPRIGHT, 'horizontal'), 1)];
  expect(new Set(views.map(view => JSON.stringify(view))).size).toBe(8);
  for (const view of views) {
    let expected = view.mirror ? leftRight(source) : source;
    for (let turns = view.rotation / 90; turns > 0; turns--) expected = clockwise(expected);
    const copied = await clipboardPng(file, view);
    expect(isPng(copied!), JSON.stringify(view)).toBe(true);
    expect(await pixels(copied!), JSON.stringify(view)).toEqual(expected);
  }
});

it('honours the orientation a camera wrote into the file before the view\'s own turn', async () => {
  // Stored lying on its side (tag 6: turn clockwise to see it upright): red is on the left of the stored rows.
  const row = [...Array(8).fill([255, 0, 0]), ...Array(8).fill([0, 0, 255])];
  const stored = await sharp(Buffer.from(Array(8).fill(row).flat(2)), { raw: { width: 16, height: 8, channels: 3 } })
    .withMetadata({ orientation: 6 }).jpeg({ quality: 100, chromaSubsampling: '4:4:4' }).toBuffer();
  const upright = await pixels((await clipboardPng(stored, UPRIGHT))!);
  expect([upright[0].length, upright.length]).toEqual([8, 16]);
  const red = (pixel: number[]) => pixel[0] > 200 && pixel[2] < 60, blue = (pixel: number[]) => pixel[2] > 200 && pixel[0] < 60;
  expect(red(upright[1][4]) && blue(upright[14][4])).toBe(true);
  // A further quarter turn by the viewer puts red on the right.
  const turned = await pixels((await clipboardPng(stored, rotated(UPRIGHT, 1)))!);
  expect([turned[0].length, turned.length]).toEqual([16, 8]);
  expect(blue(turned[4][1]) && red(turned[4][14])).toBe(true);
});

it('takes the first frame of an animation, rasterises an SVG, and declines what sharp cannot decode', async () => {
  const frames = Buffer.concat([Buffer.alloc(4 * 4 * 3, 200), Buffer.alloc(4 * 4 * 3, 20)]);
  const animated = await sharp(frames, { raw: { width: 4, height: 8, channels: 3, pageHeight: 4 } }).gif({ delay: [100, 100] }).toBuffer();
  const first = await pixels((await clipboardPng(animated, UPRIGHT))!);
  expect([first[0].length, first.length]).toEqual([4, 4]);
  expect(first[0][0][0]).toBeGreaterThan(150);
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="12" height="6"><rect width="12" height="6" fill="#00f"/></svg>');
  const drawn = await pixels((await clipboardPng(svg, UPRIGHT))!);
  expect([drawn[0].length, drawn.length]).toEqual([12, 6]);
  expect(drawn[3][6]).toEqual([0, 0, 255]);
  // A Windows bitmap header: Chromium shows the file, sharp does not read it.
  expect(await clipboardPng(Buffer.concat([Buffer.from('BM'), Buffer.alloc(64)]), UPRIGHT)).toBeNull();
  expect(isPng(Buffer.from('not a picture'))).toBe(false);
});
