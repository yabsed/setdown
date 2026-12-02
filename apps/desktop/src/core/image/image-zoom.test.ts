import { describe, expect, it } from 'vitest';
import { autoScale, clampScale, isAutoZoom, pointUnder, scaleSlider, scrollFor, sliderScale, stageSize, startingZoom, tabZoomStep, zoomLabel, zoomStep } from './image-zoom';

const view = { width: 1000, height: 600 };

describe('automatic zoom', () => {
  it('fits the whole picture and never enlarges a small one', () => {
    expect(autoScale('fit', view, { width: 4000, height: 3000 })).toBeCloseTo(.2);
    expect(autoScale('fit', view, { width: 2000, height: 600 })).toBeCloseTo(.5);
    expect(autoScale('fit', view, { width: 200, height: 100 })).toBe(1);
    // The margin belongs to the view: the picture keeps clear of the edges.
    expect(autoScale('fit', view, { width: 2000, height: 600 }, 32)).toBeCloseTo(.484);
  });

  it('fills the view along the shorter side, enlarging a small picture to cover it (gThumb Fill Space)', () => {
    expect(autoScale('fill', view, { width: 4000, height: 3000 })).toBeCloseTo(.25);
    expect(autoScale('fill', view, { width: 3000, height: 4000 })).toBeCloseTo(1 / 3);
    expect(autoScale('fill', view, { width: 200, height: 100 })).toBe(6);
  });

  it('shows the whole picture as large as the view in Maximize Size, and spans the height in Maximize Height', () => {
    expect(autoScale('max', view, { width: 200, height: 100 })).toBe(5);
    expect(autoScale('max', view, { width: 4000, height: 3000 })).toBeCloseTo(.2);
    expect(autoScale('fit-height', view, { width: 4000, height: 300 })).toBe(2);
  });

  it('balances picture and view surface in Automatic, and enlarges to 225 % at most', () => {
    // A 3:2 picture in a 16:9 view: filled it would cover 118.5 % of the view; it gives up to 1.05 / 1.185 of its scale.
    expect(autoScale('best', { width: 1600, height: 900 }, { width: 3000, height: 2000 })).toBeCloseTo(.5333 * 1.05 / 1.1852, 3);
    // The same shape as the view covers it exactly and is left alone.
    expect(autoScale('best', view, { width: 2000, height: 1200 })).toBeCloseTo(.5);
    expect(autoScale('best', view, { width: 20, height: 12 })).toBe(2.25);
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
  it('changes the size by a tenth, or by half with Alt, inside the range', () => {
    expect(zoomStep(1, 1)).toBeCloseTo(1.1);
    expect(zoomStep(1, -1)).toBeCloseTo(.9);
    expect(zoomStep(2, 1, true)).toBeCloseTo(3);
    expect(zoomStep(2, -1, true)).toBeCloseTo(1);
    expect(zoomStep(9.8, 1)).toBe(10);
    expect(zoomStep(.105, -1)).toBe(.1);
  });

  it('keeps explicit scales inside the tab zoom range', () => {
    expect(clampScale(.01)).toBe(.1); expect(clampScale(25)).toBe(10); expect(clampScale(2)).toBe(2);
    expect(isAutoZoom('fill')).toBe(true); expect(isAutoZoom('best')).toBe(true); expect(isAutoZoom('fit-height')).toBe(true);
    expect(isAutoZoom(1)).toBe(false); expect(isAutoZoom('auto')).toBe(false);
  });

  it('maps the slider on an exponential curve that ends at the range and comes back to where it was', () => {
    expect(sliderScale(0)).toBeCloseTo(.1); expect(sliderScale(100)).toBeCloseTo(10);
    for (const scale of [.1, .25, 1, 2.5, 10]) expect(sliderScale(scaleSlider(scale))).toBeCloseTo(scale, 5);
    // Half the travel is far below half the range: the low end, where pictures are fitted, has the room.
    expect(sliderScale(50)).toBeLessThan(1);
    expect(scaleSlider(1)).toBeGreaterThan(60);
    expect(scaleSlider(1)).toBeLessThan(70);
    expect(scaleSlider(.01)).toBe(0); expect(scaleSlider(50)).toBe(100);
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

describe('the zoom a picture starts with', () => {
  it('opens a picture fitted the way last chosen, or as it was left', () => {
    expect(startingZoom('fit', false, undefined, 1.2)).toBe('fit');
    expect(startingZoom('fit', false, undefined, 1.2, 'best')).toBe('best');
    expect(startingZoom('fit', false, 'fill', 1.2, 'best')).toBe('fill');
    // An explicit zoom is the tab's: the 70 % once saved does not replace the 120 % of the tab that navigates here.
    expect(startingZoom('fit', false, .7, 1.2)).toBe(1.2);
    expect(startingZoom(3, false, undefined, 3)).toBe('fit');
  });

  it('shows a later picture of a tab as the tab last showed one, whatever the picture\'s own record says', () => {
    // The tab last fitted a picture: the next is fitted the same way, also one once left at an explicit zoom.
    expect(startingZoom('fit', false, undefined, 1, 'fit', 'fill')).toBe('fill');
    expect(startingZoom('fit', false, .7, 1.2, 'best', 'fit-width')).toBe('fit-width');
    // The tab last showed a picture at 60 %: that is its picture percentage, and the next picture has it,
    // one never seen and one once left fitted alike.
    expect(startingZoom('fit', false, undefined, .6, 'fit', .6)).toBe(.6);
    expect(startingZoom('fit', false, 'fill', .6, 'best', .6)).toBe(.6);
    // The percentage is the tab's: another window may have changed it since.
    expect(startingZoom('fit', false, undefined, .8, 'fit', .6)).toBe(.8);
    // A step keeps what is seen, as before.
    expect(startingZoom('fill', true, .5, .6, 'fit', .6)).toBe('fill');
  });

  it('keeps the zoom through a step, a way of fitting and an explicit factor alike (gThumb)', () => {
    expect(startingZoom('fill', true, 2, 2)).toBe('fill');
    expect(startingZoom('fit-width', true, undefined, 1)).toBe('fit-width');
    expect(startingZoom(2, true, 'fill', 2)).toBe(2);
    expect(startingZoom(2, true, 4, 2)).toBe(2);
  });
});

describe('the location bar and the wheel', () => {
  it('step ten points from the scale seen, and back to 100 %', () => {
    expect(tabZoomStep(.374, 37, 1)).toBeCloseTo(.47);
    expect(tabZoomStep(1.2, 120, -1)).toBeCloseTo(1.1);
    expect(tabZoomStep(.374, 37, 0)).toBe(1);
    expect(tabZoomStep(1, 100, { scale: 1.3 })).toBeCloseTo(1.3);
  });

  it('never enlarge a picture seen below the range by stepping out', () => {
    // 4.3 % fits a very large picture; the tab's range ends at 10 %.
    expect(tabZoomStep(.043, 4, -1)).toBeUndefined();
    expect(tabZoomStep(.043, 4.3, { scale: .9 })).toBeUndefined();
    expect(tabZoomStep(.1, 10, -1)).toBeUndefined();
    expect(tabZoomStep(.12, 12, -1)).toBe(.1);
    expect(tabZoomStep(.043, 4, 1)).toBeCloseTo(.14);
  });
});

it('labels the scale as a percentage', () => {
  expect(zoomLabel(1)).toBe('100%'); expect(zoomLabel(.4267)).toBe('43%'); expect(zoomLabel(.0731)).toBe('7.3%'); expect(zoomLabel(.0996)).toBe('10%');
});
