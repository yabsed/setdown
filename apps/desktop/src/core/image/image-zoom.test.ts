import { describe, expect, it } from 'vitest';
import { autoScale, clampScale, isAutoZoom, pointUnder, scrollFor, stageSize, zoomLabel, zoomStep, zoomSteps } from './image-zoom';

const view = { width: 1000, height: 600 };

describe('automatic zoom', () => {
  it('fits the whole picture and never enlarges a small one', () => {
    expect(autoScale('fit', view, { width: 4000, height: 3000 })).toBeCloseTo(.2);
    expect(autoScale('fit', view, { width: 2000, height: 600 })).toBeCloseTo(.5);
    expect(autoScale('fit', view, { width: 200, height: 100 })).toBe(1);
    // The margin belongs to the view: the picture keeps clear of the edges.
    expect(autoScale('fit', view, { width: 2000, height: 600 }, 32)).toBeCloseTo(.484);
  });

  it('fills the view along the shorter side, again without enlarging', () => {
    expect(autoScale('fill', view, { width: 4000, height: 3000 })).toBeCloseTo(.25);
    expect(autoScale('fill', view, { width: 3000, height: 4000 })).toBeCloseTo(1 / 3);
    expect(autoScale('fill', view, { width: 200, height: 100 })).toBe(1);
  });

  it('spans the width in the reading mode, enlarging when needed', () => {
    expect(autoScale('fit-width', view, { width: 500, height: 5000 })).toBe(2);
    expect(autoScale('fit-width', view, { width: 4000, height: 100 })).toBeCloseTo(.25);
  });

  it('survives an empty view or picture', () => {
    expect(Number.isFinite(autoScale('fit', { width: 0, height: 0 }, { width: 0, height: 0 }))).toBe(true);
  });
});

describe('stepped zoom', () => {
  it('stops at powers of √2 between the fitting scale and the maximum', () => {
    expect(zoomSteps(.2).map(step => Number(step.toFixed(3)))).toEqual([.2, .25, .354, .5, .707, 1, 1.414, 2, 2.828, 4, 5.657, 8, 10]);
    // A picture smaller than the view starts at 100 %: it is never shown smaller by stepping.
    expect(zoomSteps(3)[0]).toBe(1);
    expect(zoomSteps(1).map(step => Number(step.toFixed(3)))).toEqual([1, 1.414, 2, 2.828, 4, 5.657, 8, 10]);
  });

  it('moves to the next stop from any scale, and stays at the ends', () => {
    expect(zoomStep(.2, .2, 1)).toBeCloseTo(.25);
    expect(zoomStep(.3, .2, 1)).toBeCloseTo(.354, 3);
    expect(zoomStep(.3, .2, -1)).toBeCloseTo(.25);
    expect(zoomStep(1, .2, 1)).toBeCloseTo(Math.SQRT2);
    expect(zoomStep(1, .2, -1)).toBeCloseTo(Math.SQRT1_2);
    expect(zoomStep(.2, .2, -1)).toBe(.2);
    expect(zoomStep(10, .2, 1)).toBe(10);
    expect(zoomStep(9, .2, 1)).toBe(10);
  });

  it('keeps explicit scales inside the tab zoom range', () => {
    expect(clampScale(.01)).toBe(.1); expect(clampScale(25)).toBe(10); expect(clampScale(2)).toBe(2);
    expect(isAutoZoom('fill')).toBe(true); expect(isAutoZoom(1)).toBe(false); expect(isAutoZoom('auto')).toBe(false);
  });
});

describe('zooming at the pointer', () => {
  const picture = { width: 2000, height: 1000 }, margin = 32;
  it('keeps the picture point under the pointer through a scale change', () => {
    const before = stageSize(view, picture, 1, margin), scroll = { x: 300, y: 120 }, pointer = { x: 640, y: 210 };
    const point = pointUnder(scroll, pointer, before, 1);
    const after = stageSize(view, picture, 2.5, margin);
    const next = scrollFor(point, pointer, after, 2.5);
    expect(pointUnder(next, pointer, after, 2.5).x).toBeCloseTo(point.x);
    expect(pointUnder(next, pointer, after, 2.5).y).toBeCloseTo(point.y);
  });

  it('makes the stage at least the view, so a small picture stays centred', () => {
    expect(stageSize(view, { width: 100, height: 50 }, 1, margin)).toEqual(view);
    expect(stageSize(view, picture, 1, margin)).toEqual({ width: 2032, height: 1032 });
    // The centre of the stage is the centre of the picture.
    expect(pointUnder({ x: 0, y: 0 }, { x: 500, y: 300 }, view, 1)).toEqual({ x: 0, y: 0 });
  });
});

it('labels the scale as a percentage', () => {
  expect(zoomLabel(1)).toBe('100%'); expect(zoomLabel(.4267)).toBe('43%'); expect(zoomLabel(.0731)).toBe('7.3%'); expect(zoomLabel(.0996)).toBe('10%');
});
