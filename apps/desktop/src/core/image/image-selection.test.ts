/**
 * The crop and censor rectangle against gThumb's (vendor/gthumb/src/Ext/Editor/ImageSelector.vala at a241fe3;
 * a bare line number below is in that file). Every expected rectangle is worked out by hand from that source.
 */
import { describe, expect, test } from 'vitest';
import {
  SELECTION_CURSORS, canSnap, centredSelection, initialSelection, largestSelection, moveSelection, resizeSelection, selectionAreaAt, shapedSelection, startedSelection,
  typedSelection, wholeSelection, type SelectionRules,
} from './image-selection';

const rect = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const rules = (width: number, height: number, ratio = 0, step = 1): SelectionRules => ({ width, height, ratio, step });

describe('canSnap (464-471)', () => {
  test('a step holds for no shape, a square, and whole or one-over-whole shapes', () => {
    for (const ratio of [0, 1, 2, 3, .5, .25]) expect(canSnap(ratio)).toBe(true);
    for (const ratio of [1.5, 16 / 9, 4 / 3, .75, Math.SQRT1_2]) expect(canSnap(ratio)).toBe(false);
  });
});

describe('initialSelection (60-73, 590-595)', () => {
  test('is the middle half of the picture', () => {
    expect(initialSelection(200, 100)).toEqual(rect(50, 25, 100, 50));
  });
  test('rounds the corner to a whole pixel and cuts the size down to one', () => {
    // set_selection: roundf of 1.75 and 1.25, floorf of 3.5 and 2.5.
    expect(initialSelection(7, 5)).toEqual(rect(2, 1, 3, 2));
    // roundf rounds a half away from zero: 1.5 → 2.
    expect(initialSelection(6, 6)).toEqual(rect(2, 2, 3, 3));
    expect(initialSelection(5, 5)).toEqual(rect(1, 1, 2, 2));
  });
});

describe('resizeSelection (202-311, 386-447)', () => {
  const free = rules(100, 100);
  test('an edge grows or shrinks the rectangle on its side', () => {
    // 366-382, 418-429: top and left move the corner as well.
    expect(resizeSelection(rect(10, 10, 20, 20), 10, 0, 'right', free)).toEqual(rect(10, 10, 30, 20));
    expect(resizeSelection(rect(10, 10, 20, 20), 5, 0, 'left', free)).toEqual(rect(5, 10, 25, 20));
    expect(resizeSelection(rect(10, 10, 20, 20), 0, 5, 'top', free)).toEqual(rect(10, 5, 20, 25));
    expect(resizeSelection(rect(10, 10, 20, 20), 0, -5, 'bottom', free)).toEqual(rect(10, 10, 20, 15));
  });
  test('a corner moves both of its sides', () => {
    expect(resizeSelection(rect(10, 10, 20, 20), 3, 4, 'bottom-right', free)).toEqual(rect(10, 10, 23, 24));
    expect(resizeSelection(rect(10, 10, 20, 20), 3, 4, 'top-left', free)).toEqual(rect(7, 6, 23, 24));
    expect(resizeSelection(rect(10, 10, 20, 20), 3, 4, 'top-right', free)).toEqual(rect(10, 6, 23, 24));
    expect(resizeSelection(rect(10, 10, 20, 20), 3, 4, 'bottom-left', free)).toEqual(rect(7, 10, 23, 24));
  });
  test('the drag is rounded to whole pixels, a half away from zero', () => {
    // 387-388: Math.roundf.
    expect(resizeSelection(rect(10, 10, 20, 20), 2.5, 0, 'right', free)).toEqual(rect(10, 10, 23, 20));
    expect(resizeSelection(rect(10, 10, 20, 20), -2.5, 0, 'right', free)).toEqual(rect(10, 10, 17, 20));
    expect(resizeSelection(rect(10, 10, 20, 20), 2.4, 0, 'right', free)).toEqual(rect(10, 10, 22, 20));
  });
  test('stops at the picture\'s edges', () => {
    // 226-251: dx at most width − (x + width), or x on the left; the same for dy.
    expect(resizeSelection(rect(10, 10, 20, 20), 1000, 0, 'right', free)).toEqual(rect(10, 10, 90, 20));
    expect(resizeSelection(rect(10, 10, 20, 20), 1000, 0, 'left', free)).toEqual(rect(0, 10, 30, 20));
    expect(resizeSelection(rect(10, 10, 20, 20), 0, 1000, 'top', free)).toEqual(rect(10, 0, 20, 30));
    expect(resizeSelection(rect(10, 10, 20, 20), 0, 1000, 'bottom', free)).toEqual(rect(10, 10, 20, 90));
  });
  test('never gets smaller than the step', () => {
    // 205-224: dx at least −(width − step).
    expect(resizeSelection(rect(10, 10, 20, 20), -100, 0, 'right', free)).toEqual(rect(10, 10, 1, 20));
    expect(resizeSelection(rect(10, 10, 20, 20), 0, -100, 'top', free)).toEqual(rect(10, 29, 20, 1));
  });
  test('with a shape, an edge takes its neighbouring side along', () => {
    const wide = rules(200, 100, 2);
    // 274-277: right gives dy = dx / ratio and goes on as the lower right corner.
    expect(resizeSelection(rect(0, 0, 40, 20), 20, 0, 'right', wide)).toEqual(rect(0, 0, 60, 30));
    // 264-267: bottom gives dx = dy × ratio.
    expect(resizeSelection(rect(50, 50, 40, 20), 0, 10, 'bottom', wide)).toEqual(rect(50, 50, 60, 30));
    // 259-262: top gives dx = dy × ratio and goes on as the upper right corner.
    expect(resizeSelection(rect(50, 50, 40, 20), 0, 10, 'top', wide)).toEqual(rect(50, 40, 60, 30));
    // 269-272: left gives dy = dx / ratio and goes on as the lower left corner.
    expect(resizeSelection(rect(50, 50, 40, 20), 10, 0, 'left', wide)).toEqual(rect(40, 50, 50, 25));
  });
  test('with a shape, a corner keeps the smaller of the two rectangles its drag asks for', () => {
    // 279-290 from 40 × 20 at 2:1, dragged by (40, 5): the width asks for 80 × 40, the height for 50 × 25;
    // 80 × 40 is larger, so the width gives way.
    expect(resizeSelection(rect(0, 0, 40, 20), 40, 5, 'bottom-right', rules(200, 100, 2))).toEqual(rect(0, 0, 50, 25));
    // Dragged by (5, 40): the width asks for 45 × 22.5, the height for 120 × 60; the height gives way, and 2.5 rounds to 3.
    expect(resizeSelection(rect(0, 0, 40, 20), 5, 40, 'bottom-right', rules(200, 100, 2))).toEqual(rect(0, 0, 45, 23));
  });
  test('with a shape, the picture\'s edge limits both sides', () => {
    // 100 × 100 at 2:1 from nothing, asked for 200 × 100: the width stops at 100 and the height follows, 50.
    expect(resizeSelection(rect(0, 0, 0, 0), 200, 100, 'bottom-right', rules(100, 100, 2))).toEqual(rect(0, 0, 100, 50));
  });
  test('a step other than one snaps the size down to its multiples', () => {
    // 297-311, 477-479: 20 + 17 = 37 becomes (37 / 10) × 10 = 30.
    expect(resizeSelection(rect(0, 0, 20, 20), 17, 0, 'right', rules(100, 100, 0, 10))).toEqual(rect(0, 0, 30, 20));
    // 20 − 17 = 3 snaps to 0, and the smallest size, the step, brings it back to 10.
    expect(resizeSelection(rect(0, 0, 20, 20), -17, 0, 'right', rules(100, 100, 0, 10))).toEqual(rect(0, 0, 10, 20));
    expect(resizeSelection(rect(0, 0, 20, 20), 17, 26, 'bottom-right', rules(100, 100, 0, 10))).toEqual(rect(0, 0, 30, 40));
  });
  test('a step is ignored for a shape that cannot keep it', () => {
    // 464-475: 3:2 is neither whole nor one over a whole number.
    expect(resizeSelection(rect(0, 0, 30, 20), 3, 0, 'right', rules(100, 100, 1.5, 10))).toEqual(rect(0, 0, 33, 22));
  });
  test('a rectangle that would lie outside the picture is refused', () => {
    // 430-444: image_box.contains_rect.
    expect(resizeSelection(rect(-5, 0, 0, 0), 10, 10, 'bottom-right', free)).toBeNull();
    expect(resizeSelection(rect(0, -100, 0, 0), 200, 200, 'bottom-right', rules(400, 100, 1))).toBeNull();
  });
});

describe('moveSelection (318-342)', () => {
  test('moves by the drag, rounded', () => {
    expect(moveSelection(rect(10, 10, 20, 20), 5, -3, rules(100, 100))).toEqual(rect(15, 7, 20, 20));
    expect(moveSelection(rect(10, 10, 20, 20), 2.5, -2.5, rules(100, 100))).toEqual(rect(13, 7, 20, 20));
  });
  test('stops at the picture\'s edges and keeps its size', () => {
    expect(moveSelection(rect(10, 10, 20, 20), -100, 500, rules(100, 100))).toEqual(rect(0, 80, 20, 20));
    expect(moveSelection(rect(10, 10, 20, 20), 500, -100, rules(100, 100))).toEqual(rect(80, 0, 20, 20));
  });
});

describe('largestSelection, Expand (128-145)', () => {
  test('without a shape it is the whole picture', () => {
    expect(largestSelection(rules(64, 48))).toEqual(rect(0, 0, 64, 48));
  });
  test('a wide shape fills the width and sits in the middle', () => {
    // Asked for 200 × 100, the loop of 386-409 settles on 100 × 50; (100 − 50) / 2 = 25.
    expect(largestSelection(rules(100, 100, 2))).toEqual(rect(0, 25, 100, 50));
  });
  test('a tall shape fills the height', () => {
    // 134-136: the height asked for is 100 / 0.5; the loop settles on 50 × 100.
    expect(largestSelection(rules(100, 100, .5))).toEqual(rect(25, 0, 50, 100));
  });
  test('the middle is rounded to a whole pixel, a half upwards', () => {
    // 100 × 30 at 3:2: 45 × 30, and (100 − 45) / 2 = 27.5 → 28 (590-595).
    expect(largestSelection(rules(100, 30, 1.5))).toEqual(rect(28, 0, 45, 30));
  });
  test('the side that follows is rounded, not cut down', () => {
    // 53 × 101 at 16:9: the height is roundf(53 / 1.7778 = 29.81) = 30 (399-403); (101 − 30) / 2 = 35.5 → 36.
    expect(largestSelection(rules(53, 101, 16 / 9))).toEqual(rect(0, 36, 53, 30));
  });
  test('a step snaps the size before it is centred', () => {
    // 105 × 57 in steps of 10: 100 × 50; the middle is (2.5, 3.5) → (3, 4).
    expect(largestSelection(rules(105, 57, 0, 10))).toEqual(rect(3, 4, 100, 50));
  });
});

describe('centredSelection, Center (147-152)', () => {
  test('moves the rectangle to the middle and keeps its size', () => {
    expect(centredSelection(rect(5, 5, 20, 10), rules(100, 100))).toEqual(rect(40, 45, 20, 10));
    // (100 − 45) / 2 = 27.5 → 28 (590-595).
    expect(centredSelection(rect(0, 0, 45, 30), rules(100, 30))).toEqual(rect(28, 0, 45, 30));
  });
});

describe('shapedSelection, a new shape (87-126)', () => {
  test('no shape leaves the rectangle alone', () => {
    const before = rect(3, 4, 50, 60);
    expect(shapedSelection(before, rules(100, 100, 0))).toBe(before);
  });
  test('the width stays and the middle stays where it can', () => {
    // 200 × 100, the first rectangle (50, 25) 100 × 50 made square: 100 × 100 around the same middle, whose corner
    // is at 25 + (50 − 100) / 2 = 0 (88-103).
    expect(shapedSelection(rect(50, 25, 100, 50), rules(200, 100, 1))).toEqual(rect(50, 0, 100, 100));
    // With room around it the middle does not move: (20, 20) 40 × 20 at 4:1 is 40 × 10, five rows lower.
    expect(shapedSelection(rect(20, 20, 40, 20), rules(200, 100, 4))).toEqual(rect(20, 25, 40, 10));
  });
  test('a corner on a half pixel is rounded after the size is found', () => {
    // (0, 0) 5 × 5 at 2:1: 5 × 2.5 at y = 1.25. The loop of 386-409 rounds the height to 3; 591-595 rounds y to 1.
    expect(shapedSelection(rect(0, 0, 5, 5), rules(100, 100, 2))).toEqual(rect(0, 1, 5, 3));
  });
  test('a shape that does not fit that way becomes the largest one in the middle', () => {
    // 400 × 100, (100, 25) 200 × 50 made square: 200 × 200 is taller than the picture; 96-102 first bring y from −50
    // to 0, then to 100 − 200 = −100, which lies outside (430-444), so maximize () gives 100 × 100 at ((400 − 100) / 2, 0).
    expect(shapedSelection(rect(100, 25, 200, 50), rules(400, 100, 1))).toEqual(rect(150, 0, 100, 100));
    // 100 × 100, (25, 25) 50 × 50 at 1:4: 50 × 200 does not fit; the largest is 25 × 100 at 37.5 → 38.
    expect(shapedSelection(rect(25, 25, 50, 50), rules(100, 100, .25))).toEqual(rect(38, 0, 25, 100));
  });
  test('a shape turned on its side takes the height as its width', () => {
    // 111-114: (50, 25) 100 × 50 in 200 × 100 at 1:2 with the sides swapped: 50 × 100 around the same middle.
    expect(shapedSelection(rect(50, 25, 100, 50), rules(200, 100, .5), true)).toEqual(rect(75, 0, 50, 100));
  });
  test('gThumb\'s single precision decides a corner that lands on a half', () => {
    // 70 × 16 at 21:9 from the first rectangle (18, 4) 35 × 8. As a float the ratio is 2.33333325, a little under
    // 7/3, so the height 35 / ratio is 15.000001 and the corner 4 + (8 − 15.000001) / 2 = 0.4999995, which rounds to 0.
    expect(shapedSelection(initialSelection(70, 16), rules(70, 16, 21 / 9))).toEqual(rect(18, 0, 35, 15));
  });
});

describe('startedSelection, a press outside the rectangle (182-200, 495-497)', () => {
  test('starts at the pixel pressed, ten screen pixels each way', () => {
    // 188-189 round the point; at half size ten screen pixels are roundf(10 / 0.5) = 20 of the picture's.
    expect(startedSelection(10.4, 20.6, 2, rules(100, 100))).toEqual(rect(10, 21, 20, 20));
    expect(startedSelection(10, 20, 1, rules(100, 100))).toEqual(rect(10, 20, 10, 10));
  });
  test('is cut off by the picture and follows the shape', () => {
    expect(startedSelection(95, 95, 2, rules(100, 100))).toEqual(rect(95, 95, 5, 5));
    // At 2:1 the 20 × 20 asked for becomes 20 × 10 (279-290).
    expect(startedSelection(10, 21, 2, rules(100, 100, 2))).toEqual(rect(10, 21, 20, 10));
  });
});

describe('typedSelection, the four fields (154-180)', () => {
  const before = rect(10, 10, 20, 20);
  test('a position moves the rectangle', () => {
    expect(typedSelection(before, 'x', 50, rules(100, 100))).toEqual(rect(50, 10, 20, 20));
    expect(typedSelection(before, 'y', 0, rules(100, 100))).toEqual(rect(10, 0, 20, 20));
    // 591-595: roundf.
    expect(typedSelection(before, 'x', 12.5, rules(100, 100))).toEqual(rect(13, 10, 20, 20));
  });
  test('a position stays within what the field allows', () => {
    // src/Ext/Editor/Crop.vala:24, 37: the field's upper limit is the picture's side less the rectangle's.
    expect(typedSelection(before, 'x', 95, rules(100, 100))).toEqual(rect(80, 10, 20, 20));
    expect(typedSelection(before, 'y', -5, rules(100, 100))).toEqual(rect(10, 0, 20, 20));
  });
  test('a size grows the rectangle from its right or lower edge', () => {
    // 168-180: resize by the difference at RIGHT or BOTTOM.
    expect(typedSelection(before, 'width', 30, rules(100, 100))).toEqual(rect(10, 10, 30, 20));
    expect(typedSelection(before, 'height', 5, rules(100, 100))).toEqual(rect(10, 10, 20, 5));
    expect(typedSelection(before, 'width', 500, rules(100, 100))).toEqual(rect(10, 10, 90, 20));
    // With a shape the other side follows: 40 × 20 at 2:1 made 30 high is 60 wide.
    expect(typedSelection(rect(0, 0, 40, 20), 'height', 30, rules(200, 100, 2))).toEqual(rect(0, 0, 60, 30));
  });
  test('the same value, or none, changes nothing', () => {
    // 155-157, 162-164, 169-171, 176-178.
    expect(typedSelection(before, 'x', 10, rules(100, 100))).toBe(before);
    expect(typedSelection(before, 'width', 20, rules(100, 100))).toBe(before);
    // A field without a number never reaches gThumb's selector; leaving the rectangle alone is this port's own guard.
    expect(typedSelection(before, 'height', Number.NaN, rules(100, 100))).toBe(before);
  });
});

describe('selectionAreaAt (513-520, 531-582, 613-624)', () => {
  const box = rect(100, 100, 200, 200);
  test('edges take a band of 40 pixels and corners the squares where two bands meet', () => {
    expect(selectionAreaAt(200, 120, box)).toBe('top');
    expect(selectionAreaAt(200, 280, box)).toBe('bottom');
    expect(selectionAreaAt(120, 200, box)).toBe('left');
    expect(selectionAreaAt(280, 200, box)).toBe('right');
    expect(selectionAreaAt(110, 110, box)).toBe('top-left');
    expect(selectionAreaAt(290, 110, box)).toBe('top-right');
    expect(selectionAreaAt(110, 290, box)).toBe('bottom-left');
    expect(selectionAreaAt(290, 290, box)).toBe('bottom-right');
    expect(selectionAreaAt(200, 200, box)).toBe('inner');
  });
  test('outside the rectangle is none of them', () => {
    expect(selectionAreaAt(50, 50, box)).toBeNull();
    expect(selectionAreaAt(301, 200, box)).toBeNull();
    expect(selectionAreaAt(200, 99, box)).toBeNull();
  });
  test('a point on a line between two parts belongs to the part asked first', () => {
    // graphene_rect_contains_point counts the outline, and 615-623 list top, bottom, left, right, the four corners, inner.
    expect(selectionAreaAt(200, 140, box)).toBe('top');
    expect(selectionAreaAt(200, 260, box)).toBe('bottom');
    expect(selectionAreaAt(140, 200, box)).toBe('left');
    expect(selectionAreaAt(260, 200, box)).toBe('right');
    expect(selectionAreaAt(140, 120, box)).toBe('top');
    expect(selectionAreaAt(140, 140, box)).toBe('top');
    expect(selectionAreaAt(120, 140, box)).toBe('left');
    expect(selectionAreaAt(100, 100, box)).toBe('top-left');
    expect(selectionAreaAt(300, 300, box)).toBe('bottom-right');
    expect(selectionAreaAt(300, 200, box)).toBe('right');
  });
  test('a small rectangle has bands a third of its side, the height deciding', () => {
    // 534-541: 90 wide gives 30, then 60 high gives 20.
    const small = rect(0, 0, 90, 60);
    expect(selectionAreaAt(45, 10, small)).toBe('top');
    expect(selectionAreaAt(45, 30, small)).toBe('inner');
    expect(selectionAreaAt(10, 30, small)).toBe('left');
    expect(selectionAreaAt(25, 30, small)).toBe('inner');
    expect(selectionAreaAt(10, 10, small)).toBe('top-left');
    expect(selectionAreaAt(75, 55, small)).toBe('bottom-right');
  });
  test('a band is never under three pixels', () => {
    // 542-544: a 6 × 6 rectangle has bands of 3, which leave the edges no length: the top edge is the line x = 3
    // from y = 0 to 3, the left edge the line y = 3 from x = 0 to 3, and the edges are asked before the corners.
    const tiny = rect(0, 0, 6, 6);
    expect(selectionAreaAt(1, 1, tiny)).toBe('top-left');
    expect(selectionAreaAt(3, 1, tiny)).toBe('top');
    expect(selectionAreaAt(5, 5, tiny)).toBe('bottom-right');
    expect(selectionAreaAt(1, 3, tiny)).toBe('left');
    expect(selectionAreaAt(3, 3, tiny)).toBe('top');
  });
});

describe('SELECTION_CURSORS (615-623)', () => {
  test('each part shows gThumb\'s pointer', () => {
    expect(SELECTION_CURSORS).toEqual({
      top: 'n-resize', bottom: 's-resize', left: 'w-resize', right: 'e-resize', 'top-left': 'nw-resize', 'top-right': 'ne-resize', 'bottom-left': 'sw-resize', 'bottom-right': 'se-resize',
      inner: 'grab',
    });
  });
});

describe('wholeSelection (src/Ext/Editor/Crop.vala:169-170)', () => {
  test('cuts each side down to a whole pixel', () => {
    expect(wholeSelection(rect(10.7, 5.2, 20.9, 8.1), rules(100, 100))).toEqual(rect(10, 5, 20, 8));
    expect(wholeSelection(rect(50, 25, 100, 50), rules(200, 100))).toEqual(rect(50, 25, 100, 50));
  });
  test('stays inside the picture with at least one pixel', () => {
    // gThumb's rectangle never leaves the picture (430-444) and its cut refuses one that does
    // (src/lib/gth-image-cut.c:9-10); bringing a stray rectangle back in is this port's own guard.
    expect(wholeSelection(rect(90, 90, 50, 50), rules(100, 100))).toEqual(rect(90, 90, 10, 10));
    expect(wholeSelection(rect(0, 0, 0, 0), rules(1, 1))).toEqual(rect(0, 0, 1, 1));
  });
});
