/**
 * The picture editor's arithmetic against gThumb's (vendor/gthumb at a241fe3, paths below are under it).
 * Every expected number is worked out from the gThumb source the comment beside it names, not from this
 * port; where working one out by hand is not practical the test states a property gThumb's code guarantees.
 */
import { describe, expect, test } from 'vitest';
import {
  ASPECT_RATIOS, BRIGHTNESS_METHODS, CENSOR_METHODS, CONTRAST_METHODS, CROP_GRIDS, CROP_GRID_LABELS, DITHER_PATTERNS, EFFECTS, EFFECT_DEFAULTS, EFFECT_LABELS, GRAY_METHODS,
  RESIZE_PRESETS, ROTATE_FRAMES, ROTATE_FRAME_LABELS, alignAngle, boxBlur, brightness, censor, censorTile, centredHalf, cloneBitmap, colors, colourTexts, contrast, crop,
  cropBorderRange, cropBorders, curveTable, dragCrop, effect, fitInside, flip, formerColours, grayscale, gridLines, largestCrop, progressiveBlur, repeat, resize, rotate,
  rotatedKeep, rotatedSize, saturation, sharpen, turn, type Bitmap,
} from './image-ops';

type Pixel = number | [number, number, number] | [number, number, number, number];
/** A picture from its pixels, row after row: a number is an opaque grey, three numbers an opaque colour. */
function picture(width: number, height: number, pixels: Pixel[]): Bitmap {
  const data = new Uint8ClampedArray(width * height * 4);
  pixels.forEach((pixel, index) => data.set(typeof pixel === 'number' ? [pixel, pixel, pixel, 255] : pixel.length === 3 ? [...pixel, 255] : pixel, index * 4));
  return { width, height, data };
}
const row = (...pixels: Pixel[]): Bitmap => picture(pixels.length, 1, pixels);
const flat = (width: number, height: number, pixel: Pixel): Bitmap => picture(width, height, Array.from({ length: width * height }, () => pixel));
/** Every grey from 0 to 255, side by side. */
const ramp = (): Bitmap => row(...Array.from({ length: 256 }, (_, value) => value));
const at = (bitmap: Bitmap, x: number, y: number): number[] => Array.from(bitmap.data.subarray((y * bitmap.width + x) * 4, (y * bitmap.width + x) * 4 + 4));
const reds = (bitmap: Bitmap): number[] => Array.from({ length: bitmap.width * bitmap.height }, (_, index) => bitmap.data[index * 4]);
const colours = (bitmap: Bitmap): number[][] => Array.from({ length: bitmap.width * bitmap.height }, (_, index) => Array.from(bitmap.data.subarray(index * 4, index * 4 + 3)));
const alphas = (bitmap: Bitmap): number[] => Array.from({ length: bitmap.width * bitmap.height }, (_, index) => bitmap.data[index * 4 + 3]);
/** `change` applied to a copy. */
const after = (bitmap: Bitmap, change: (bitmap: Bitmap) => void): Bitmap => { const copy = cloneBitmap(bitmap); change(copy); return copy; };
/** A picture with a different colour at every pixel, to follow pixels through a move. */
const numbered = (width: number, height: number): Bitmap => picture(width, height, Array.from({ length: width * height }, (_, index) => [index, 100 + index, 200 - index] as Pixel));

describe('cloneBitmap', () => {
  test('copies the pixels into storage of its own', () => {
    const original = row(1, 2), copy = cloneBitmap(original);
    copy.data[0] = 99;
    expect(reds(original)).toEqual([1, 2]);
    expect([copy.width, copy.height]).toEqual([2, 1]);
  });
});

describe('curveTable (src/lib/gth-curve.c)', () => {
  test('no points is the straight line', () => {
    // gth-curve.c:446-451, 463-467: a curve of one point or none is "linear" and hands the value back.
    expect(Array.from(curveTable([]))).toEqual(Array.from({ length: 256 }, (_, value) => value));
  });
  test('a single point gives its own position for every value', () => {
    // gth-curve.c:42-48: the value is first brought between the first and the last point, here both (100, 50).
    expect(new Set(curveTable([[100, 50]]))).toEqual(new Set([100]));
  });
  test('two points on the diagonal give the straight line', () => {
    // gth-curve.c:435-438: the two inner heights are a third and two thirds of the way, so the Bézier is the line itself.
    expect(Array.from(curveTable([[0, 0], [255, 255]]))).toEqual(Array.from({ length: 256 }, (_, value) => value));
  });
  test('a height on a half is rounded as gThumb\'s order of multiplying leaves it', () => {
    // gth-curve.c:435-438, 475-480 for the line from (0, 0) to (6, 3): the four heights are 0, 1, 2 and 3, and at 1,
    // where t = 1/6, the sum 75/216 + 30/216 + 3/216 is exactly a half. Multiplied as there, 3 × (s × s) × t and
    // 3 × s × (t × t), the doubles sum to 0.5, which round () takes away from zero: 1. (Multiplied 3 × s × s × t
    // and 3 × s × t × t they sum to 0.49999999999999994, which would give 0.) At 3 the height is 1.5, at 5 it is
    // 2.5; past the last point the value is the point's (gth-curve.c:42-48).
    expect(Array.from(curveTable([[0, 0], [6, 3]]).subarray(0, 9))).toEqual([0, 1, 1, 2, 2, 3, 3, 3, 3]);
  });
  test('values outside the points take the nearest point', () => {
    // gth-curve.c:42-48 with the line from (19, 0) to (255, 236), whose slope is one.
    const table = curveTable([[19, 0], [255, 236]]);
    expect([table[0], table[19], table[20], table[100], table[255]]).toEqual([0, 0, 1, 81, 236]);
  });
  test('the curve passes through its points and bends between them', () => {
    const table = curveTable([[0, 0], [75, 45], [184, 213], [255, 255]]);
    expect([table[0], table[75], table[184], table[255]]).toEqual([0, 45, 213, 255]);
    // gth-curve.c:418-424, 463-481 for 129, between (75, 45) and (184, 213): the slopes through the neighbours are
    // 213/184 and 210/180, so the inner heights are 45 + 1.157609 × 109/3 = 87.0598 and 213 − 1.166667 × 109/3 = 170.6111;
    // t = 54/109, and 0.128472 × 45 + 0.378411 × 87.0598 + 0.371530 × 170.6111 + 0.121591 × 213 = 128.01.
    expect(table[129]).toBe(128);
    for (let value = 1; value < 256; value++) expect(table[value]).toBeGreaterThanOrEqual(table[value - 1]);
  });
});

describe('contrast (src/Ext/Editor/AdjustContrast.vala)', () => {
  test('the four methods are gThumb\'s, in its order', () => {
    // AdjustContrast.vala:9-18: Balanced, Curves, Linear, Equalize.
    expect(CONTRAST_METHODS).toEqual(['balanced', 'curves', 'linear', 'equalize']);
  });
  test('balanced stretches between the values that leave the given share of pixels outside', () => {
    // AdjustContrast.vala:186-188: amount / 1000. src/lib/gth-image-histogram.c:7-49 with four pixels and 0.005:
    // the limits are (int) 0.02 = 0 and (int) 3.98 = 3 pixels, so the lowest value kept is 0 and the highest is 39
    // (the last value with at most three pixels at or below it). 255/39 × 10, 20, 30 = 65.4, 130.8, 196.2; 40 is past the top.
    expect(reds(after(picture(2, 2, [10, 20, 30, 40]), bitmap => contrast(bitmap, 'balanced', 5)))).toEqual([65, 131, 196, 255]);
  });
  test('balanced at zero changes nothing', () => {
    // gth-image-histogram.c:7-49: the limits are 0 and all the pixels, so the range kept is 0…255.
    expect(reds(after(ramp(), bitmap => contrast(bitmap, 'balanced', 0)))).toEqual(reds(ramp()));
  });
  test('equalize spreads the values by how often they occur', () => {
    // gth-image-histogram.c:64-94, one pixel each at 0, 100 and 255: the weights sum to 1 + 2 × (1 + 1) = 5,
    // and 100 has 2 of them at its middle: 2 × 255/5 = 102.
    expect(reds(after(row(0, 100, 255), bitmap => contrast(bitmap, 'equalize', 0)))).toEqual([0, 102, 255]);
  });
  test('equalize counts a value many pixels have by its square root', () => {
    // gth-image-histogram.c:64-94 (the linear variant is off: AdjustContrast.vala:221-231). Four pixels at 50 weigh
    // √4 = 2, the one at 200 weighs 1; the sum is 2 × (2 + 1) = 6. 50: 2 × 255/6 = 85. 200: (4 + 1) × 255/6 = 212.5 → 213.
    expect(reds(after(row(50, 50, 50, 50, 200), bitmap => contrast(bitmap, 'equalize', 0)))).toEqual([85, 85, 85, 85, 213]);
  });
  test('linear pulls towards the middle grey below zero', () => {
    // AdjustContrast.vala:249-251: gThumb's amount is −slider/100. src/lib/gth-image-edit.c:373-411 with 0.5:
    // (int) (0.5 × value + 0.5 × 127): 63.5, 113.5, 127, 191.
    expect(reds(after(row(0, 100, 127, 255), bitmap => contrast(bitmap, 'linear', -50)))).toEqual([63, 113, 127, 191]);
  });
  test('linear pushes away from the middle grey above zero', () => {
    // gth-image-edit.c:373-411: a negative amount becomes tan(amount × π/2); for −0.25 that is −0.414214, so
    // (int) (1.414214 × value − 52.6051): −52.6, 88.8, 230.2, 308.0, kept within 0…255.
    expect(reds(after(row(0, 100, 200, 255), bitmap => contrast(bitmap, 'linear', 25)))).toEqual([0, 88, 230, 255]);
  });
  test('linear at zero changes nothing', () => {
    expect(reds(after(ramp(), bitmap => contrast(bitmap, 'linear', 0)))).toEqual(reds(ramp()));
  });
  test('curves bends through gThumb\'s two points', () => {
    // AdjustContrast.vala:281-310: at 100 the curve runs through (75, 45) and (184, 213); 129 as worked out for curveTable.
    expect(reds(after(row(0, 75, 129, 184, 255), bitmap => contrast(bitmap, 'curves', 100)))).toEqual([0, 45, 128, 213, 255]);
    // … and at −100 through (53, 91) and (194, 172).
    expect(reds(after(row(53, 194), bitmap => contrast(bitmap, 'curves', -100)))).toEqual([91, 172]);
  });
  test('curves at zero changes nothing', () => {
    // AdjustContrast.vala:281-310: the points are (62, 62) and (186, 186), on the diagonal.
    expect(reds(after(ramp(), bitmap => contrast(bitmap, 'curves', 0)))).toEqual(reds(ramp()));
  });
  test('alpha is left alone', () => {
    for (const method of CONTRAST_METHODS) expect(alphas(after(row([10, 20, 30, 7], [200, 100, 50, 255]), bitmap => contrast(bitmap, method, 20)))).toEqual([7, 255]);
  });
});

describe('brightness (src/Ext/Editor/AdjustBrightness.vala)', () => {
  test('the three methods are gThumb\'s, in its order', () => {
    // AdjustBrightness.vala:9-15: Gamma, Curves, Linear.
    expect(BRIGHTNESS_METHODS).toEqual(['gamma', 'curves', 'linear']);
  });
  test('gamma raises each value, as a share of 255, to the exponent', () => {
    // src/lib/gth-image-edit.c:287-322: (int) (255 × (value/255)²): 0, 10.2, 64.25, 255.
    expect(reds(after(row(0, 51, 128, 255), bitmap => brightness(bitmap, 'gamma', 2)))).toEqual([0, 10, 64, 255]);
    // pow (x, 0) is 1 for every x, zero included.
    expect(reds(after(row(0, 77), bitmap => brightness(bitmap, 'gamma', 0)))).toEqual([255, 255]);
  });
  test('gamma one changes nothing', () => {
    expect(reds(after(ramp(), bitmap => brightness(bitmap, 'gamma', 1)))).toEqual(reds(ramp()));
  });
  test('linear darkens above zero and lightens below', () => {
    // AdjustBrightness.vala:225-227: amount = slider/100. gth-image-edit.c:324-371: above zero (int) ((1 − a) × value),
    // below zero (int) ((1 + a) × value − a × 255): 0.8 × value and 0.8 × value + 51.
    expect(reds(after(row(0, 100, 255), bitmap => brightness(bitmap, 'linear', 20)))).toEqual([0, 80, 204]);
    expect(reds(after(row(0, 100, 255), bitmap => brightness(bitmap, 'linear', -20)))).toEqual([51, 131, 255]);
    expect(reds(after(ramp(), bitmap => brightness(bitmap, 'linear', 0)))).toEqual(reds(ramp()));
  });
  test('curves moves the ends of a straight line', () => {
    // AdjustBrightness.vala:152-177: at 0.2 the line runs from (19, 0) to (255, 236); at 1 from (95, 0) to (255, 160);
    // at −1 from (0, 65) to (190, 255). Each has slope one.
    expect(reds(after(row(0, 19, 20, 100, 255), bitmap => brightness(bitmap, 'curves', 20)))).toEqual([0, 0, 1, 81, 236]);
    expect(reds(after(row(95, 96, 255), bitmap => brightness(bitmap, 'curves', 100)))).toEqual([0, 1, 160]);
    expect(reds(after(row(0, 100, 190), bitmap => brightness(bitmap, 'curves', -100)))).toEqual([65, 165, 255]);
    expect(reds(after(ramp(), bitmap => brightness(bitmap, 'curves', 0)))).toEqual(reds(ramp()));
  });
});

describe('grayscale and saturation (src/lib/gth-image-edit.c:209-285)', () => {
  test('the three methods are gThumb\'s, in its order', () => {
    // src/Ext/Editor/Grayscale.vala:7-9: Brightness, Lightness, Average.
    expect(GRAY_METHODS).toEqual(['brightness', 'lightness', 'average']);
  });
  test('each method has its own grey', () => {
    const pixel = row([200, 100, 50]);
    // Grayscale.vala:74-86. Brightness: (int) (0.2125 × 200 + 0.7154 × 100 + 0.072 × 50) = (int) 117.64.
    expect(colours(after(pixel, bitmap => grayscale(bitmap, 'brightness')))).toEqual([[117, 117, 117]]);
    // Lightness: (200 + 50) / 2.
    expect(colours(after(pixel, bitmap => grayscale(bitmap, 'lightness')))).toEqual([[125, 125, 125]]);
    // Average: (int) (0.3333 × 350) = (int) 116.655.
    expect(colours(after(pixel, bitmap => grayscale(bitmap, 'average')))).toEqual([[116, 116, 116]]);
  });
  test('saturation below zero goes part of the way to grey', () => {
    // src/Ext/Editor/AdjustSaturation.vala:65-67: gThumb's amount is −slider/100, here 0.5, towards the grey 117:
    // (int) 158.5, (int) 108.5, (int) 83.5.
    expect(colours(after(row([200, 100, 50]), bitmap => saturation(bitmap, 'brightness', -50)))).toEqual([[158, 108, 83]]);
    // At −100 the amount is 1: the grey itself, by the method chosen (AdjustSaturation.vala:99-106).
    expect(colours(after(row([200, 100, 50]), bitmap => saturation(bitmap, 'lightness', -100)))).toEqual([[125, 125, 125]]);
    expect(colours(after(row([200, 100, 50]), bitmap => saturation(bitmap, 'average', -100)))).toEqual([[116, 116, 116]]);
  });
  test('saturation above zero goes away from grey, by a tangent', () => {
    // gth-image-edit.c:210-212: a negative amount becomes tan(amount) × π; tan(−0.5) × π = −1.71626, so each
    // channel is 2.71626 × value − 1.71626 × 117: 342.4, 70.8, −65.0, kept within 0…255.
    expect(colours(after(row([200, 100, 50]), bitmap => saturation(bitmap, 'brightness', 50)))).toEqual([[255, 70, 0]]);
  });
  test('saturation at zero changes nothing, and alpha stays', () => {
    const source = row([200, 100, 50, 40], [1, 2, 3]);
    for (const method of GRAY_METHODS) expect(Array.from(after(source, bitmap => saturation(bitmap, method, 0)).data)).toEqual(Array.from(source.data));
    expect(alphas(after(source, bitmap => grayscale(bitmap, 'average')))).toEqual([40, 255]);
  });
});

describe('colors (src/Ext/Editor/AdjustColors.vala:115-131)', () => {
  test('a slider at 100 lifts 77 to 169 in its channel only', () => {
    // The curve of a channel runs through (0, 0), (127, 127) moved towards (77, 169) by slider/100, and (255, 255).
    expect(colours(after(row(77), bitmap => colors(bitmap, 100, 0, 0, 0)))).toEqual([[169, 77, 77]]);
    expect(colours(after(row(77), bitmap => colors(bitmap, 0, 100, 0, 0)))).toEqual([[77, 169, 77]]);
    expect(colours(after(row(77), bitmap => colors(bitmap, 0, 0, 100, 0)))).toEqual([[77, 77, 169]]);
  });
  test('the fourth slider moves all three channels', () => {
    // src/lib/gth-points.c:83-107: every channel goes through the value curve after its own.
    expect(colours(after(row(77), bitmap => colors(bitmap, 0, 0, 0, 100)))).toEqual([[169, 169, 169]]);
  });
  test('a slider at −100 lowers 177 to 85', () => {
    // (127, 127) moved by −1 times the way to (77, 169) is (177, 85).
    expect(colours(after(row(177), bitmap => colors(bitmap, 0, -100, 0, 0)))).toEqual([[177, 85, 177]]);
  });
  test('all sliders at zero change nothing', () => {
    expect(reds(after(ramp(), bitmap => colors(bitmap, 0, 0, 0, 0)))).toEqual(reds(ramp()));
  });
});

describe('boxBlur (src/lib/gth-image-blur.c:318-497)', () => {
  test('three passes of whole-number means, the edge pixel repeated beyond the edge', () => {
    // One pass over 0, 0, 255 with a box of three: 0/3, 255/3, 510/3 = 0, 85, 170 (a row of one pixel is its own
    // mean in the other direction). The second: 85/3, 255/3, 425/3 = 28, 85, 141. The third: 141/3, 254/3, 367/3.
    expect(reds(after(row(0, 0, 255), bitmap => boxBlur(bitmap, 1)))).toEqual([47, 84, 122]);
    // 100, 100, 160 → 100, 120, 140 → 106, 120, 133 → 332/3, 359/3, 386/3.
    expect(reds(after(row(100, 100, 160), bitmap => boxBlur(bitmap, 1)))).toEqual([110, 119, 128]);
  });
  test('runs along the columns as along the rows', () => {
    expect(reds(after(picture(1, 3, [0, 0, 255]), bitmap => boxBlur(bitmap, 1)))).toEqual([47, 84, 122]);
  });
  test('a radius of zero changes nothing and one colour stays one colour', () => {
    const source = numbered(5, 4);
    expect(Array.from(after(source, bitmap => boxBlur(bitmap, 0)).data)).toEqual(Array.from(source.data));
    for (const radius of [1, 3, 10]) expect(new Set(colours(after(flat(7, 5, [200, 30, 99]), bitmap => boxBlur(bitmap, radius))).map(String))).toEqual(new Set(['200,30,99']));
  });
  test('alpha is blurred like a colour', () => {
    // gth-image-blur.c:343-350: all four channels are summed. 0, 0, 255 as alphas gives the same 47, 84, 122.
    expect(alphas(after(row([9, 9, 9, 0], [9, 9, 9, 0], [9, 9, 9, 255]), bitmap => boxBlur(bitmap, 1)))).toEqual([47, 84, 122]);
  });
  test('a colour beside an alpha below 255 passes through gThumb\'s storage at every pass', () => {
    // Every pass reads with PIXEL_TO_RGBA and writes with RGBA_TO_PIXEL (gth-image-blur.c:343-354, 414-422;
    // pixel.h:56-82; the tables are round(v × a / 255) and round(v × 255 / a), pixel.c:9-27).
    // Greys 100, 100, 160 at alpha 128 are stored as 50, 50, 80 and read as 100, 100, 159.
    // Pass 1: 300/3, 359/3, 418/3 = 100, 119, 139; stored 50, 60, 70; read 100, 120, 139 (the pass along the
    // columns of a single row stores the same again).
    // Pass 2: 320/3, 359/3, 398/3 = 106, 119, 132; stored 53, 60, 66; read 106, 120, 131.
    // Pass 3: 332/3, 357/3, 382/3 = 110, 119, 127; stored 55, 60, 64; read 110, 120, 128.
    const blurred = after(row([100, 100, 100, 128], [100, 100, 100, 128], [160, 160, 160, 128]), bitmap => boxBlur(bitmap, 1));
    expect(reds(blurred)).toEqual([110, 120, 128]);
    expect(alphas(blurred)).toEqual([128, 128, 128]);
  });
  test('a transparent pixel adds black to its neighbours, whatever colour lay under it', () => {
    // The storage keeps no colour at alpha 0 (pixel.c:15-16), so 9, 9, 9 beside alphas 0, 0, 255 is read as 0, 0, 9.
    // Pass 1: colours 0/3, 9/3, 18/3 = 0, 3, 6 at alphas 0, 85, 170; stored 0, 1, 4; read 0, 3, 6.
    // Pass 2: 3/3, 9/3, 15/3 = 1, 3, 5 at alphas 28, 85, 141; stored 0, 1, 3; read 0, 3, 5.
    // Pass 3: 3/3, 8/3, 13/3 = 1, 2, 4 at alphas 47, 84, 122; stored 0, 1, 2; read 0, 3, 4.
    expect(reds(after(row([9, 9, 9, 0], [9, 9, 9, 0], [9, 9, 9, 255]), bitmap => boxBlur(bitmap, 1)))).toEqual([0, 3, 4]);
  });
});

describe('sharpen (src/lib/gth-image-blur.c:499-562)', () => {
  test('adds what the picture has more of than its blur', () => {
    // The blur of 100, 100, 160 is 110, 119, 128 (above). gth-image-blur.c:513-517 with amount 0.5:
    // (int) (1.5 × value − 0.5 × blur) = 95, (int) 90.5, 176.
    expect(reds(after(row(100, 100, 160), bitmap => sharpen(bitmap, .5, 1, 0)))).toEqual([95, 90, 176]);
  });
  test('leaves a value closer to its blur than the threshold', () => {
    // The differences are 10, 19 and 32; only the last reaches 20.
    expect(reds(after(row(100, 100, 160), bitmap => sharpen(bitmap, .5, 1, 20)))).toEqual([100, 100, 176]);
  });
  test('the radius loses its fraction and an amount of zero changes nothing', () => {
    // src/Ext/Editor/SharpenImage.vala:78 hands the radius over as a whole number.
    expect(reds(after(row(100, 100, 160), bitmap => sharpen(bitmap, .5, 1.9, 0)))).toEqual([95, 90, 176]);
    expect(reds(after(row(100, 100, 160), bitmap => sharpen(bitmap, 0, 1, 0)))).toEqual([100, 100, 160]);
  });
  test('alpha is left alone', () => {
    expect(alphas(after(row([100, 100, 100, 255], [100, 100, 100, 255], [160, 160, 160, 255]), bitmap => sharpen(bitmap, 3, 1, 0)))).toEqual([255, 255, 255]);
  });
  test('a picture that is not opaque is sharpened in the bytes gThumb stores', () => {
    // gth-image-blur.c:528-542 reads both pictures' stored bytes, colours multiplied by their alpha.
    // Greys 100, 100, 160 at alpha 128 are stored as 50, 50, 80; their blur is stored as 55, 60, 64 (boxBlur above).
    // (int) (1.5 × 50 − 0.5 × 55) = (int) 47.5 = 47, 75 − 30 = 45, 120 − 32 = 88; read back round(v × 255 / 128) = 94, 90, 175.
    const sharpened = after(row([100, 100, 100, 128], [100, 100, 100, 128], [160, 160, 160, 128]), bitmap => sharpen(bitmap, .5, 1, 0));
    expect(reds(sharpened)).toEqual([94, 90, 175]);
    expect(alphas(sharpened)).toEqual([128, 128, 128]);
  });
});

describe('progressiveBlur (src/lib/gth-image-blur.c:131-316)', () => {
  test('blurs more the further from the middle, with weights that do not sum to one', () => {
    // A row of 41 pixels of grey 200, at most 20: the middle is pixel 20 and the nearest distance blurred is
    // (min(41, 1) / 2) / 4 = 0 (gth-image-blur.c:143-144, 158), so the radius of a pixel is round(20 × distance/100)
    // (gth-image-blur.c:172-180) and its weights follow σ = (2 × radius + 1) / 6 (gth-image-blur.c:204-230).
    const blurred = after(flat(41, 1, 200), bitmap => progressiveBlur(bitmap, 20));
    // Pixel 20 (radius 0) and pixel 15 (radius 1) are copied (gth-image-blur.c:196-202).
    expect(at(blurred, 20, 0)).toEqual([200, 200, 200, 255]);
    expect(at(blurred, 15, 0)).toEqual([200, 200, 200, 255]);
    // Pixel 10, radius 2: σ = 5/6, the five weights sum to 0.99852, and round(0.99852 × 255) is still 255.
    expect(at(blurred, 10, 0)).toEqual([200, 200, 200, 255]);
    // Pixel 0, radius 4: σ = 1.5, the nine weights sum to 0.997755. Along the row alpha becomes round(254.43) = 254,
    // along the column round(254 × 0.997755) = 253; the grey stays round(199.55) = 200 both times.
    expect(at(blurred, 0, 0)).toEqual([200, 200, 200, 253]);
    expect(at(blurred, 40, 0)).toEqual([200, 200, 200, 253]);
  });
  test('the share of the way out is taken before it is multiplied', () => {
    // gth-image-blur.c:180: round(max × (distance / furthest)). In a 140 × 32 picture blurring starts (32/2)/4 = 4
    // pixels from the middle (70, 16) and is furthest 104 on. Pixel (6, 16) is 64 away, 60 past the start, and at
    // most 13 its radius is round(13 × (60/104)): 60/104 is 0.5769230769230769, a hair under 15/26, so the product
    // is 7.499999999999999 and the radius 7, where 13 × 60 / 104 would be 7.5 and round to 8.
    // The picture is black with one white column at x = 14, eight pixels from (6, 16): out of reach of a radius of
    // 7, so the pixel stays black. A radius of 8 would reach it with a weight of 0.0026: 0.67, which rounds to 1.
    const source = picture(140, 32, Array.from({ length: 140 * 32 }, (_, index) => index % 140 === 14 ? 255 : 0));
    const blurred = after(source, bitmap => progressiveBlur(bitmap, 13));
    // Alpha: the fifteen weights of radius 7 (σ = 2.5) sum to 0.997472: round(254.36) along the row, round(253.36) down the column.
    expect(at(blurred, 6, 16)).toEqual([0, 0, 0, 253]);
    // Pixel (7, 16), 59 past the start: round(7.375) = 7 as well, and the white column is 7 away, at the edge of
    // its reach, with a weight of 0.159577 × e^(−49/12.5) = 0.003166: 0.81 rounds to 1 along the row, and the
    // fifteen ones down the column weigh 0.997, which rounds to 1 again.
    expect(at(blurred, 7, 16)).toEqual([1, 1, 1, 253]);
  });
  test('a colour beside an alpha below 255 comes back as gThumb stores it', () => {
    // gThumb keeps colours multiplied by alpha and divides them again when it reads a pixel (src/lib/pixel.h:56-82,
    // src/lib/pixel.c:9-27). A row of 41 pixels of grey 127, at most 20; pixel 0 has radius 4 (weights sum 0.997755).
    // Along the row: grey round(126.71) = 127, alpha round(254.43) = 254; stored as round(127 × 254/255) = 127 and
    // read back as round(127 × 255/254) = round(127.5) = 128. Down the column: grey round(127.71) = 128, alpha
    // round(253.43) = 253; stored as round(128 × 253/255) = 127, which reads as round(127 × 255/253) = 128.
    const blurred = after(flat(41, 1, 127), bitmap => progressiveBlur(bitmap, 20));
    expect(at(blurred, 0, 0)).toEqual([128, 128, 128, 253]);
    // Pixel 10 (radius 2) keeps alpha 255, so nothing is multiplied: round(127 × 0.99852) = 127.
    expect(at(blurred, 10, 0)).toEqual([127, 127, 127, 255]);
  });
  test('a radius of one or less changes nothing', () => {
    // gth-image-blur.c:132-134, 196-202.
    const source = numbered(9, 7);
    for (const most of [0, 1, -3]) expect(Array.from(after(source, bitmap => progressiveBlur(bitmap, most)).data)).toEqual(Array.from(source.data));
  });
  test('the middle of a picture is left as it is', () => {
    // A 60 × 60 picture blurs from a distance of (60/2)/4 = 7 pixels on, and round(6 × (distance − 7) / 107) stays
    // 1 or 0 up to a distance of 33; the corners, 42 away, get a radius of 2.
    const source = picture(60, 60, Array.from({ length: 3600 }, (_, index) => (index * 37) % 256)), blurred = after(source, bitmap => progressiveBlur(bitmap, 6));
    for (const [x, y] of [[30, 30], [40, 30], [30, 50], [20, 20]]) expect(at(blurred, x, y)).toEqual(at(source, x, y));
    expect(Array.from(blurred.data)).not.toEqual(Array.from(source.data));
  });
});

describe('effect (src/Ext/Editor/SpecialEffects.vala and SpecialEffects/)', () => {
  test('the effects, their names and their first strengths are gThumb\'s', () => {
    // SpecialEffects.vala:9-31.
    expect(EFFECTS).toEqual(['warmer', 'cooler', 'vignette', 'blurred-edges', 'vintage', 'lomo', 'dither', 'negative']);
    expect(EFFECTS.map(name => EFFECT_LABELS[name])).toEqual(['Warmer', 'Cooler', 'Darker Edges', 'Blurred Edges', 'Vintage', 'Lomography', '8 Colors', 'Negative']);
    // WarmerColors.vala:3, CoolerColors.vala:3, Vignette.vala:28, BlurredEdges.vala:30, Vintage.vala:39; the other three have no slider.
    expect(EFFECT_DEFAULTS).toEqual({ warmer: .158730159, cooler: .158730159, vignette: .5, 'blurred-edges': .5, vintage: .3, lomo: null, dither: null, negative: null });
    expect(DITHER_PATTERNS).toEqual(['ordered', 'dots']);
  });
  test('warmer lifts the reds and lowers the blues; cooler does the reverse', () => {
    // WarmerColors.vala:6-15 at full strength: red through (77, 169), blue through (183, 74), green untouched.
    expect(colours(after(row([77, 50, 183]), bitmap => effect(bitmap, 'warmer', 1)))).toEqual([[169, 50, 74]]);
    // CoolerColors.vala:6-15: red through (183, 74), blue through (77, 169).
    expect(colours(after(row([183, 50, 77]), bitmap => effect(bitmap, 'cooler', 1)))).toEqual([[74, 50, 169]]);
  });
  test('warmer and cooler at zero change nothing', () => {
    expect(reds(after(ramp(), bitmap => effect(bitmap, 'warmer', 0)))).toEqual(reds(ramp()));
    expect(reds(after(ramp(), bitmap => effect(bitmap, 'cooler', 0)))).toEqual(reds(ramp()));
  });
  test('vignette darkens from an inner circle to the corners', () => {
    // src/lib/gth-image-edit.c:413-549 on 12 × 12 at 0.5: the distance of a pixel is twice its distance to (6, 6);
    // nothing changes below 2 × 12/6 × 0.975 = 3.9 and the full effect starts at √288 × 0.975 = 16.546.
    // The full effect is the line from (95, 0) to (255, 160): 200 → 105.
    const dark = after(flat(12, 12, 200), bitmap => effect(bitmap, 'vignette', .5));
    expect(at(dark, 6, 6)).toEqual([200, 200, 200, 255]);
    expect(at(dark, 6, 5)).toEqual([200, 200, 200, 255]);
    // (0, 0): distance 16.97, past the outer limit.
    expect(at(dark, 0, 0)).toEqual([105, 105, 105, 255]);
    // (11, 11): distance 14.142, mask (int) ((14.142 − 3.9) / 12.646 × 255) = 206; round(200 × 49/255) + round(105 × 206/255) = 38 + 85.
    expect(at(dark, 11, 11)).toEqual([123, 123, 123, 255]);
    // (6, 4): distance 4, mask (int) 2.02 = 2; round(200 × 253/255) + round(105 × 2/255) = 198 + 1.
    expect(at(dark, 6, 4)).toEqual([199, 199, 199, 255]);
  });
  test('vignette keeps the four corners alike', () => {
    // The mask depends on the distance to (width/2, height/2) only: (1, 1) and its three mirrors about that point match.
    const dark = after(flat(13, 9, [180, 90, 30]), bitmap => effect(bitmap, 'vignette', .7));
    expect(at(dark, 1, 1)).toEqual(at(dark, 12, 8));
    expect(at(dark, 1, 8)).toEqual(at(dark, 12, 1));
  });
  test('blurred edges is the growing blur of twenty times the strength', () => {
    // BlurredEdges.vala:21: (int) Math.round (amount × 20).
    const source = picture(48, 40, Array.from({ length: 48 * 40 }, (_, index) => (index * 53) % 256));
    expect(Array.from(after(source, bitmap => effect(bitmap, 'blurred-edges', .5)).data)).toEqual(Array.from(after(source, bitmap => progressiveBlur(bitmap, 10)).data));
    expect(at(after(flat(41, 1, 200), bitmap => effect(bitmap, 'blurred-edges', 1)), 0, 0)).toEqual([200, 200, 200, 253]);
    // The scale for reduced previews is this port's; one is gThumb's own result.
    expect(Array.from(after(source, bitmap => effect(bitmap, 'blurred-edges', .5, 'ordered', 1)).data)).toEqual(Array.from(after(source, bitmap => effect(bitmap, 'blurred-edges', .5)).data));
  });
  test('vintage: grey, sepia tint, less contrast, lighter corners, in that order', () => {
    // Vintage.vala:24-31 at strength 0 on one pixel (90, 60, 30).
    // 1. Average grey: (int) (0.3333 × 180) = 59.
    // 2. Colorize 0.5, 0.2, 0 (src/lib/gth-image-edit.c:664-684): red through (104.5, 157), green through (118, 139),
    //    blue untouched. Red at 59: inner heights 61.0833 and 122.1667, t = 59/104.5, height 98.74 → 99.
    //    Green at 59: inner heights 49.8333 and 99.6667, t = 0.5, height 73.44 → 73.
    // 3. Contrast 0.2 towards 127: (int) (0.8 × value + 25.4) = (int) 104.6, (int) 83.8, (int) 72.6.
    // 4. Vignette −0.2: a single pixel lies past the outer limit (distance √2 against √2 × 0.99) and takes the
    //    line from (−38, 0) to (255, 293): value + 38.
    expect(colours(after(row([90, 60, 30]), bitmap => effect(bitmap, 'vintage', 0)))).toEqual([[142, 121, 110]]);
  });
  test('vintage leaves grey pictures grey-brown and never touches alpha', () => {
    const old = after(picture(2, 2, [[10, 200, 30, 255], [255, 255, 255, 128], [0, 0, 0, 255], [90, 60, 30, 0]]), bitmap => effect(bitmap, 'vintage', .3));
    expect(alphas(old)).toEqual([255, 128, 255, 0]);
    // The tint lifts red most and blue least (Vintage.vala:26).
    for (const [red, green, blue] of colours(old)) { expect(red).toBeGreaterThanOrEqual(green); expect(green).toBeGreaterThanOrEqual(blue); }
  });
  test('lomo: its curves, blurred edges, then a soft light from the middle', () => {
    // Lomo.vala:5-17 on one pixel (56, 65, 68): the curves run through (56, 45), (65, 40) and (68, 79); a picture of
    // one pixel is not blurred (radius 0); the light at distance √0.5 from the middle, beyond the radius 0.5, is 0
    // (src/lib/gth-image-edit.c:695-706), so the soft light (src/lib/pixel.h:84-86) is (int) (value² / 255): 7.94, 6.27, 24.47.
    expect(colours(after(row([56, 65, 68]), bitmap => effect(bitmap, 'lomo', 0)))).toEqual([[7, 6, 24]]);
  });
  test('lomo is brightest in the middle', () => {
    const lit = after(flat(40, 40, 128), bitmap => effect(bitmap, 'lomo', 0));
    expect(at(lit, 20, 20)[1]).toBeGreaterThan(at(lit, 20, 30)[1]);
    expect(at(lit, 20, 30)[1]).toBeGreaterThan(at(lit, 1, 1)[1]);
  });
  test('dither by pattern compares a quarter of each channel with gThumb\'s matrix', () => {
    // src/lib/gth-image-dither.c:18-27, 44-53: the matrix starts 0, 32, so a channel is on from 4 at (0, 0) and from 132 at (1, 0).
    expect(colours(after(row([3, 4, 255], [131, 132, 0]), bitmap => effect(bitmap, 'dither', 0, 'ordered')))).toEqual([[0, 255, 255], [0, 255, 0]]);
    // The matrix repeats every eight pixels each way; its second row starts with 48: on from 196.
    const tiled = after(picture(9, 2, [...Array.from({ length: 9 }, () => 4), ...Array.from({ length: 9 }, () => 195)]), bitmap => effect(bitmap, 'dither', 0));
    expect([at(tiled, 0, 0)[0], at(tiled, 1, 0)[0], at(tiled, 8, 0)[0], at(tiled, 0, 1)[0]]).toEqual([255, 0, 255, 0]);
  });
  test('dither by dots passes each pixel\'s error on', () => {
    // gth-image-dither.c:67-92: a channel is on from 127.
    expect(colours(after(row([126, 127, 200]), bitmap => effect(bitmap, 'dither', 0, 'dots')))).toEqual([[0, 255, 255]]);
    // 120 is off and leaves an error of 120, of which 7/48 = 17.5 goes to the next pixel: 137.5 is on.
    expect(reds(after(row(120, 120), bitmap => effect(bitmap, 'dither', 0, 'dots')))).toEqual([0, 255]);
    // 100 leaves 100 × 7/48 = 14.6: 114.6 is still off.
    expect(reds(after(row(100, 100), bitmap => effect(bitmap, 'dither', 0, 'dots')))).toEqual([0, 0]);
    // The row below gets 7/48 of the error straight down: 120 + 17.5 is on.
    expect(reds(after(picture(1, 2, [120, 120]), bitmap => effect(bitmap, 'dither', 0, 'dots')))).toEqual([0, 255]);
  });
  test('either dither leaves only fully on or fully off channels', () => {
    for (const pattern of DITHER_PATTERNS) {
      const done = after(numbered(11, 9), bitmap => effect(bitmap, 'dither', 0, pattern));
      expect(colours(done).flat().every(value => value === 0 || value === 255)).toBe(true);
      expect(alphas(done).every(alpha => alpha === 255)).toBe(true);
    }
  });
  test('negative turns each channel round', () => {
    // src/lib/gth-image-edit.c:102-123.
    expect(Array.from(after(row([10, 200, 255, 77]), bitmap => effect(bitmap, 'negative', 0)).data)).toEqual([245, 55, 0, 77]);
  });
});

describe('censor (src/Ext/Editor/Censor.vala)', () => {
  test('the three methods are gThumb\'s, in its order', () => {
    // Censor.vala:11-17: Mosaic, Blur, Color.
    expect(CENSOR_METHODS).toEqual(['mosaic', 'blur', 'color']);
  });
  test('the first tile is three quarters of a hundredth of the longer side, fifty at most', () => {
    // Censor.vala:8-9: (int) (max × 0.75 / 100); SpecialEffects/Pixelize.vala:2-4 keeps it within 0…50.
    expect(censorTile(1000, 500)).toBe(7);
    expect(censorTile(500, 1000)).toBe(7);
    expect(censorTile(8000, 6000)).toBe(50);
    expect(censorTile(200, 100)).toBe(1);
    expect(censorTile(100, 100)).toBe(0);
  });
  test('the rectangle starts as the middle half', () => {
    // src/Ext/Editor/ImageSelector.vala:60-73, 590-595: the corner is rounded, the size cut down.
    expect(centredHalf(200, 100)).toEqual({ x: 50, y: 25, width: 100, height: 50 });
    expect(centredHalf(7, 5)).toEqual({ x: 2, y: 1, width: 3, height: 2 });
  });
  /** A 4 × 4 picture whose pixel (x, y) is the grey 10 × (4y + x). */
  const sixteen = () => picture(4, 4, Array.from({ length: 16 }, (_, index) => index * 10));
  test('mosaic gives every tile the colour of its middle pixel', () => {
    // src/lib/gth-image-edit.c:724-764: the sample of a tile is at (int) ((x / tile + 0.5) × tile), for tiles of
    // two at 1 and 3: the pixels (1, 1), (3, 1), (1, 3) and (3, 3), which are 50, 70, 130 and 150.
    expect(reds(after(sixteen(), bitmap => censor(bitmap, { x: 0, y: 0, width: 4, height: 4 }, 'mosaic', 2)))).toEqual([50, 50, 70, 70, 50, 50, 70, 70, 130, 130, 150, 150, 130, 130, 150, 150]);
  });
  test('a tile cut off by the picture\'s edge samples the last pixel', () => {
    // Tiles of three: samples at 1 and at (int) 4.5 = 4, brought back to 3.
    expect(reds(after(sixteen(), bitmap => censor(bitmap, { x: 0, y: 0, width: 4, height: 4 }, 'mosaic', 3)))).toEqual([50, 50, 50, 70, 50, 50, 50, 70, 50, 50, 50, 70, 130, 130, 130, 150]);
  });
  test('the tiles are counted from the picture\'s corner and only the rectangle changes', () => {
    // Censor.vala:191-206: the whole picture is pixelized and the rectangle is copied out of it.
    expect(reds(after(sixteen(), bitmap => censor(bitmap, { x: 1, y: 1, width: 2, height: 2 }, 'mosaic', 2)))).toEqual([0, 10, 20, 30, 40, 50, 70, 70, 80, 130, 150, 110, 120, 130, 140, 150]);
  });
  test('a tile of one or none changes nothing', () => {
    // gth-image-edit.c:725-727.
    for (const tile of [0, 1]) expect(reds(after(sixteen(), bitmap => censor(bitmap, { x: 0, y: 0, width: 4, height: 4 }, 'mosaic', tile)))).toEqual(reds(sixteen()));
  });
  test('blur is the blur of the whole picture, seen through the rectangle', () => {
    // SpecialEffects/Blur.vala:20, Censor.vala:191-206. The blur of 0, 0, 255 is 47, 84, 122 (boxBlur above).
    expect(reds(after(row(0, 0, 255), bitmap => censor(bitmap, { x: 2, y: 0, width: 1, height: 1 }, 'blur', 1)))).toEqual([0, 0, 122]);
    const source = picture(30, 20, Array.from({ length: 600 }, (_, index) => (index * 97) % 256)), whole = after(source, bitmap => boxBlur(bitmap, 2));
    const masked = after(source, bitmap => censor(bitmap, { x: 9, y: 6, width: 12, height: 9 }, 'blur', 2));
    for (let y = 0; y < 20; y++) for (let x = 0; x < 30; x++) expect(at(masked, x, y)).toEqual(x >= 9 && x < 21 && y >= 6 && y < 15 ? at(whole, x, y) : at(source, x, y));
  });
  test('color fills the rectangle with one opaque colour', () => {
    // SpecialEffects/SolidColor.vala:8-9, Censor.vala:191-206.
    const masked = after(flat(3, 2, [1, 2, 3, 100]), bitmap => censor(bitmap, { x: 1, y: 0, width: 2, height: 1 }, 'color', 0, [255, 51, 0]));
    expect(Array.from(masked.data)).toEqual([1, 2, 3, 100, 255, 51, 0, 255, 255, 51, 0, 255, 1, 2, 3, 100, 1, 2, 3, 100, 1, 2, 3, 100]);
  });
});

describe('turn, flip and crop (src/lib/gth-image-transform.c, src/lib/util.c:167-270, src/lib/gth-image-cut.c)', () => {
  // 0 1 2
  // 3 4 5
  const six = () => picture(3, 2, [0, 1, 2, 3, 4, 5]);
  test('a quarter turn to the right puts the left column on top', () => {
    // util.c:167-270 for ROTATE_90: the new picture is 2 × 3 and reads the old one upwards, column by column.
    const turned = turn(six(), 1);
    expect([turned.width, turned.height]).toEqual([2, 3]);
    expect(reds(turned)).toEqual([3, 0, 4, 1, 5, 2]);
  });
  test('a half turn reverses the pixels; three quarters is a quarter to the left', () => {
    expect(reds(turn(six(), 2))).toEqual([5, 4, 3, 2, 1, 0]);
    const turned = turn(six(), 3);
    expect([turned.width, turned.height]).toEqual([2, 3]);
    expect(reds(turned)).toEqual([2, 5, 1, 4, 0, 3]);
  });
  test('four quarter turns restore the picture, and turns add up', () => {
    const source = numbered(5, 3);
    expect(Array.from(turn(turn(turn(turn(source, 1), 1), 1), 1).data)).toEqual(Array.from(source.data));
    expect(Array.from(turn(turn(source, 1), 1).data)).toEqual(Array.from(turn(source, 2).data));
    expect(Array.from(turn(source, -1).data)).toEqual(Array.from(turn(source, 3).data));
    expect(turn(source, 0)).toBe(source);
    expect(turn(source, 4)).toBe(source);
  });
  test('flips mirror the rows or the columns', () => {
    // util.c:167-270: FLIP_H mirrors left and right, FLIP_V top and bottom.
    expect(reds(flip(six(), 'horizontal'))).toEqual([2, 1, 0, 5, 4, 3]);
    expect(reds(flip(six(), 'vertical'))).toEqual([3, 4, 5, 0, 1, 2]);
    const source = numbered(4, 3);
    expect(Array.from(flip(flip(source, 'horizontal'), 'horizontal').data)).toEqual(Array.from(source.data));
    expect(Array.from(flip(flip(source, 'vertical'), 'horizontal').data)).toEqual(Array.from(turn(source, 2).data));
  });
  test('crop keeps the rectangle', () => {
    // gth-image-cut.c:6-30.
    const cut = crop(picture(4, 3, Array.from({ length: 12 }, (_, index) => index)), { x: 1, y: 1, width: 2, height: 2 });
    expect([cut.width, cut.height]).toEqual([2, 2]);
    expect(reds(cut)).toEqual([5, 6, 9, 10]);
  });
  test('crop loses fractions the way gThumb\'s whole-number arguments do', () => {
    // src/Ext/Editor/Crop.vala:169-170: (uint) of each side.
    expect(reds(crop(picture(4, 3, Array.from({ length: 12 }, (_, index) => index)), { x: 1.9, y: 1.2, width: 2.8, height: 1.5 }))).toEqual([5, 6]);
  });
});

describe('resize (src/lib/gth-image-resize.c)', () => {
  test('high quality weighs by a Lanczos window three wide', () => {
    // gth-image-resize.c:186-277, src/Ext/Editor/ResizeImage.vala:302 (BEST is LANCZOS3: src/lib/types.h:57).
    // Four pixels 0, 0, 255, 255 made two: the window is stretched by two, so the first new pixel weighs the old
    // ones at distances 0.25, 0.25, 0.75 and 1.25: 0.89007, 0.89007, 0.27019, −0.13287, which sum to 1.91745.
    // 255 × (0.27019 − 0.13287) / 1.91745 = 18.26, and the second is its mirror, 236.74; (int) (x + 0.5) (259-262).
    expect(reds(resize(row(0, 0, 255, 255), 2, 1))).toEqual([18, 237]);
  });
  test('low quality takes the nearest pixel', () => {
    // gth-image-resize.c:197-202, 217-221 with POINT (support 0, raised to 0.5): the pixel at (int) ((x + 0.5) / factor).
    expect(reds(resize(row(10, 20, 30, 40), 2, 1, false))).toEqual([20, 40]);
    expect(reds(resize(row(10, 20), 4, 1, false))).toEqual([10, 10, 20, 20]);
    expect(reds(resize(picture(1, 4, [10, 20, 30, 40]), 1, 2, false))).toEqual([20, 40]);
  });
  test('one colour stays one colour at any size', () => {
    // gth-image-resize.c:232-237: the weights of a new pixel are brought to a sum of one.
    for (const fine of [true, false]) for (const [width, height] of [[3, 2], [20, 14], [7, 31], [1, 1]]) {
      const sized = resize(flat(9, 6, [200, 30, 99]), width, height, fine);
      expect([sized.width, sized.height]).toEqual([width, height]);
      expect(new Set(colours(sized).map(String))).toEqual(new Set(['200,30,99']));
      expect(alphas(sized).every(alpha => alpha === 255)).toBe(true);
    }
  });
  test('the same size hands the picture back', () => {
    const source = numbered(4, 3);
    expect(resize(source, 4, 3)).toBe(source);
  });
  test('the width is scaled first, and its bytes are rounded before the height', () => {
    // gth-image-resize.c:305-310. Two columns and four rows made one pixel; only the top right pixel is 3.
    // Two pixels into one weigh a half each: the top row becomes (int) (1.5 + 0.5) = 2, the others 0.
    // Four into one weigh the outer ones Lanczos3(0.375) = 0.76421 and the inner ones Lanczos3(0.125) = 0.97171,
    // of a sum 3.47185: 2 × 0.22012 = 0.44, and (int) (0.44 + 0.5) = 0. (The height first gives 3 × 0.22012 = 0.66,
    // then 1, then (int) (0.5 + 0.5) = 1.)
    expect(reds(resize(picture(2, 4, [0, 3, 0, 0, 0, 0, 0, 0]), 1, 1))).toEqual([0]);
  });
  test('transparent pixels do not colour their neighbours', () => {
    // gThumb scales its stored bytes, which are colours multiplied by alpha (gth-image-resize.c:247-262).
    const sized = resize(row([255, 0, 0, 255], [255, 0, 0, 255], [0, 255, 0, 0], [0, 255, 0, 0]), 2, 1);
    for (const [, green, blue] of colours(sized)) expect([green, blue]).toEqual([0, 0]);
    expect(at(sized, 0, 0)[0]).toBe(255);
    // Alpha is scaled like a colour: 255, 255, 0, 0 is the mirror of the row above.
    expect(alphas(sized)).toEqual([237, 18]);
  });
});

describe('repeat (src/Ext/Editor/ResizeImage.vala:288-294, src/lib/gth-image-edit.c:10-73)', () => {
  test('lays the picture side by side from the top left corner', () => {
    // a b
    // c d
    const tiled = repeat(picture(2, 2, [1, 2, 3, 4]), 5, 3);
    expect([tiled.width, tiled.height]).toEqual([5, 3]);
    expect(reds(tiled)).toEqual([1, 2, 1, 2, 1, 3, 4, 3, 4, 3, 1, 2, 1, 2, 1]);
    expect(alphas(tiled).every(alpha => alpha === 255)).toBe(true);
  });
  test('a smaller canvas keeps the top left part', () => {
    expect(reds(repeat(picture(3, 2, [1, 2, 3, 4, 5, 6]), 2, 1))).toEqual([1, 2]);
  });
});

describe('formerColours (the replaced editor\'s sliders, not gThumb\'s)', () => {
  test('follows the arithmetic its comment gives', () => {
    // Brightness adds round(share × 255); the result is kept within 0…255.
    expect(colours(after(row([100, 150, 250]), bitmap => formerColours(bitmap, .2, 0, 0)))).toEqual([[151, 201, 255]]);
    // Contrast: amount = floor(0.5 × 255) = 127, factor = 259 × 382 / (255 × 132) = 2.93933; 128 stays,
    // 100 → 128 − 28 × 2.93933 = 45.7, 200 → 339.6.
    expect(colours(after(row([128, 100, 200]), bitmap => formerColours(bitmap, 0, .5, 0)))).toEqual([[128, 46, 255]]);
    // Saturation 0.5: the channels below the largest move away from it by half their distance.
    expect(colours(after(row([200, 100, 50]), bitmap => formerColours(bitmap, 0, 0, .5)))).toEqual([[200, 50, 0]]);
    expect(colours(after(row([200, 100, 50]), bitmap => formerColours(bitmap, 0, 0, 0)))).toEqual([[200, 100, 50]]);
  });
});

describe('rotate framing (src/Ext/Editor/ImageRotator.vala, src/lib/gth-image-rotate.c)', () => {
  test('the three frames carry gThumb\'s names', () => {
    // data/ui/rotate-image.ui:66-92.
    expect([...ROTATE_FRAMES].sort()).toEqual(['bounding', 'crop', 'original']);
    expect(ROTATE_FRAME_LABELS).toEqual({ original: 'Original Size', bounding: 'Bounding Box', crop: 'Crop Borders' });
  });
  test('the turned picture is as large as its bounding box, rounded', () => {
    // gth-image-rotate.c:273-274: round(cos × width + |sin| × height), round(|sin| × width + cos × height).
    // 100 × 50 at 30°: round(86.60 + 25), round(50 + 43.30).
    expect(rotatedSize(100, 50, 30, 'bounding')).toEqual({ width: 112, height: 93 });
    expect(rotatedSize(100, 50, -30, 'bounding')).toEqual({ width: 112, height: 93 });
    // gth-image-rotate.c:384-391: from 90° on the picture is first turned a quarter (50 × 100), then by the rest, 30°:
    // round(43.30 + 50), round(25 + 86.60).
    expect(rotatedSize(100, 50, 120, 'bounding')).toEqual({ width: 93, height: 112 });
    expect(rotatedSize(100, 50, -120, 'bounding')).toEqual({ width: 93, height: 112 });
    expect(rotatedSize(100, 50, 90, 'bounding')).toEqual({ width: 50, height: 100 });
    expect(rotatedSize(100, 50, 180, 'bounding')).toEqual({ width: 100, height: 50 });
  });
  test('no turn keeps the whole picture in every frame', () => {
    for (const frame of ROTATE_FRAMES) expect(rotatedKeep(201, 101, 0, frame)).toEqual({ turned: { width: 201, height: 101 }, keep: { x: 0, y: 0, width: 201, height: 101 } });
  });
  test('Crop Borders may slide between two ends and starts in the middle', () => {
    // ImageRotator.vala:228-264 for 201 × 101 at 30° (sides less one: 200 and 100; cos 0.866025, sin 0.5):
    // t1 = 173.205 − 50, t2 = 100 + 86.6025; sum = 1 + (123.205 × 100) / (186.6025 × 200) = 1.330127;
    // least = 0.5 × 0.5 × 0.866025 + 0.330127 × 0.75 = 0.464102; most = sum − least; middle = sum / 2.
    const range = cropBorderRange(201, 101, 30);
    expect(range.sum).toBeCloseTo(1.330127, 5);
    expect(range.least).toBeCloseTo(.464102, 5);
    expect(range.most).toBeCloseTo(.866025, 5);
    expect(range.middle).toBeCloseTo(.665064, 5);
    // A square at 45°: t1 = 0, so the sum is 1 and both ends are 0.5: nothing to slide.
    const square = cropBorderRange(101, 101, 45);
    expect([square.sum, square.least, square.most, square.middle].map(value => Math.round(value * 1e6) / 1e6)).toEqual([1, .5, .5, .5]);
    // No turn: sum 2, both ends 1.
    expect(cropBorderRange(201, 101, 0)).toEqual({ least: 1, most: 1, middle: 1, sum: 2 });
  });
  test('Crop Borders keeps the upright rectangle without background', () => {
    // ImageRotator.vala:266-321 for 201 × 101 at 30°, in the middle (p1 = p2 = 0.665064):
    // xx1 = 0.665064 × 173.205 + 50 = 165.19, yy1 = 66.51, xx2 = 0.334936 × 173.205 = 58.01, yy2 = 33.49 + 86.60 = 120.10;
    // x = 58, y = 67, width = 165 − 58 + 1, height = 120 − 67 + 1.
    expect(cropBorders(201, 101, 30)).toEqual({ x: 58, y: 67, width: 108, height: 54 });
    // A turn the other way mirrors the two corners about the turned picture's width, 223.205: the same columns.
    expect(cropBorders(201, 101, -30)).toEqual({ x: 58, y: 67, width: 108, height: 54 });
    // 101 × 101 at 45°: xx1 = yy1 = 0.5 × 100 × 0.707107 = 35.36, xx2 = yy2 = 106.07.
    expect(cropBorders(101, 101, 45)).toEqual({ x: 35, y: 35, width: 72, height: 72 });
    // No turn: the whole picture.
    expect(cropBorders(201, 101, 0)).toEqual({ x: 0, y: 0, width: 201, height: 101 });
  });
  test('the Position slider moves the rectangle kept', () => {
    // ImageRotator.vala:266-321 with p1 at its least, 0.464102, and p2 = 0.866025:
    // xx1 = 80.385 + 50, yy1 = 46.41, xx2 = 0.133975 × 173.205 = 23.21, yy2 = 13.40 + 86.60 = 100.00.
    expect(cropBorders(201, 101, 30, cropBorderRange(201, 101, 30).least)).toEqual({ x: 23, y: 46, width: 108, height: 55 });
  });
  test('an angle past a quarter turn is folded back by a half turn first', () => {
    // ImageRotator.vala:234-239, 270-275.
    expect(cropBorders(201, 101, 150)).toEqual(cropBorders(201, 101, -30));
    expect(cropBorderRange(201, 101, -150)).toEqual(cropBorderRange(201, 101, 30));
  });
  test('each frame keeps its part of the turned picture', () => {
    // gth-image-rotate.c:273-274 for 201 × 101 at 30°: round(174.07 + 50.5) = 225, round(100.5 + 87.47) = 188.
    const bounding = rotatedKeep(201, 101, 30, 'bounding');
    expect([bounding.turned.width, bounding.turned.height]).toEqual([225, 188]);
    expect(bounding.keep).toEqual({ x: 0, y: 0, width: 225, height: 188 });
    expect(rotatedKeep(201, 101, 30, 'crop').keep).toEqual({ x: 58, y: 67, width: 108, height: 54 });
    // ImageRotator.vala:111-122: Original Size starts at ((225 − 201) / 2, (188 − 101) / 2) = (12, (uint) 43.5).
    expect(rotatedKeep(201, 101, 30, 'original').keep).toEqual({ x: 12, y: 43, width: 201, height: 101 });
    expect(rotatedSize(201, 101, 30, 'crop')).toEqual({ width: 108, height: 54 });
    expect(rotatedSize(201, 101, 30, 'original')).toEqual({ width: 201, height: 101 });
  });
});

describe('rotate (src/lib/gth-image-rotate.c:262-434)', () => {
  test('no angle hands the picture back', () => {
    const source = numbered(4, 3);
    expect(rotate(source, 0, 'bounding')).toBe(source);
  });
  test('a quarter turn is exact: positive angles turn to the right', () => {
    // gth-image-rotate.c:384-391 turns by 90° first; the rest, 0°, samples every pixel at its own place, where the
    // sixteen weights are 1 for the pixel and 0 for the others (gth-image-rotate.c:232-245).
    const source = numbered(5, 3);
    expect(Array.from(rotate(source, 90, 'bounding').data)).toEqual(Array.from(turn(source, 1).data));
    expect(Array.from(rotate(source, -90, 'bounding').data)).toEqual(Array.from(turn(source, 3).data));
    expect(Array.from(rotate(rotate(source, 90, 'bounding'), -90, 'bounding').data)).toEqual(Array.from(source.data));
  });
  test('a free angle turns to the right as well and uncovers the background', () => {
    // An 8 × 8 picture, black on the left and white on the right, at 45° on black: 11 × 11 (round(8 × 1.41421)).
    // gth-image-rotate.c:303-304 maps the new pixel (7, 7), 1.5 right of and below the middle, to (6.12, 4) of the
    // old picture; (3, 3) maps to (0.46, 4), where every sample is black.
    const source = picture(8, 8, Array.from({ length: 64 }, (_, index) => index % 8 < 4 ? 0 : 255)), turned = rotate(source, 45, 'bounding', [0, 0, 0]);
    expect([turned.width, turned.height]).toEqual([11, 11]);
    // At (6.12, 4) only row 4 counts (the weights down are 0, 1, 0, 0) and the columns are 5 to 8; column 8 lies
    // outside and is the black background, with the weight −0.0065, so the three white ones weigh 1.0065 together:
    // 256.7, kept at 255 (gth-image-rotate.c:232-245, 306-353).
    expect(at(turned, 7, 7).slice(0, 3)).toEqual([255, 255, 255]);
    expect(at(turned, 3, 3).slice(0, 3)).toEqual([0, 0, 0]);
    // The corner (0, 0) maps to (−3.78, 4): every sample is the background. Neither the picture nor the background
    // has transparency, so the result has none (gth-image-rotate.c:427).
    expect(at(turned, 0, 0)).toEqual([0, 0, 0, 255]);
    // Turned the other way the white half comes to the top right instead: (7, 3) maps to (6.83, 3.29), where the
    // white columns 5 to 7 weigh 1.059 together against the background's −0.059, and (3, 7) to (1.17, 3.29).
    const other = rotate(source, -45, 'bounding', [0, 0, 0]);
    expect(at(other, 7, 3).slice(0, 3)).toEqual([255, 255, 255]);
    expect(at(other, 3, 7).slice(0, 3)).toEqual([0, 0, 0]);
  });
  test('the background shows around the turned picture', () => {
    // A 4 × 4 white picture at 45°: 6 × 6 (round(4 × 1.41421)).
    const turned = rotate(flat(4, 4, 255), 45, 'bounding', [10, 200, 90]);
    expect([turned.width, turned.height]).toEqual([6, 6]);
    // gth-image-rotate.c:303-304 maps the corner (0, 0) to (−2.24, 2): its sixteen samples (columns −4 to −1) are
    // all background. They weigh a hair under or over one in sum, so gThumb's own corner is the colour or one below.
    at(turned, 0, 0).slice(0, 3).forEach((value, channel) => expect(Math.abs(value - [10, 200, 90][channel])).toBeLessThanOrEqual(1));
    // (3, 3) is the middle and maps to the pixel (2, 2) exactly.
    expect(at(turned, 3, 3)).toEqual([255, 255, 255, 255]);
  });
  test('every frame gives the size it promises', () => {
    const source = flat(41, 21, [120, 130, 140]);
    for (const frame of ROTATE_FRAMES) for (const angle of [10, -33, 120]) {
      const turned = rotate(source, angle, frame, [0, 0, 0]), size = rotatedSize(41, 21, angle, frame);
      expect([turned.width, turned.height]).toEqual([size.width, size.height]);
    }
    // In the middle of the picture every sample is the picture's own colour, give or take gThumb's cut-off.
    const middle = rotate(source, 10, 'crop', [0, 0, 0]);
    at(middle, middle.width >> 1, middle.height >> 1).slice(0, 3).forEach((value, channel) => expect(Math.abs(value - [120, 130, 140][channel])).toBeLessThanOrEqual(1));
  });
});

describe('alignAngle (src/Ext/Editor/ImageAlignment.vala:30-55)', () => {
  test('levels a line drawn either way', () => {
    // −atan2 of the line's fall over its run, taken from left to right.
    expect(alignAngle([0, 0], [10, 10], false)).toBeCloseTo(-45, 9);
    expect(alignAngle([10, 10], [0, 0], false)).toBeCloseTo(-45, 9);
    expect(alignAngle([0, 10], [10, 0], false)).toBeCloseTo(45, 9);
    expect(alignAngle([0, 5], [9, 5], false)).toBe(0);
  });
  test('sets a line upright either way', () => {
    // atan2 of the line's run over its fall, taken from top to bottom.
    expect(alignAngle([0, 0], [10, 10], true)).toBeCloseTo(45, 9);
    expect(alignAngle([10, 10], [0, 0], true)).toBeCloseTo(45, 9);
    expect(alignAngle([0, 0], [-10, 10], true)).toBeCloseTo(-45, 9);
    expect(alignAngle([5, 0], [5, 9], true)).toBe(0);
  });
});

describe('colourTexts (src/Ext/Editor/ColorPicker.vala:86-161)', () => {
  test('writes a pixel the four ways gThumb does', () => {
    // Yellow: hue = 43 × (255 − 0) / 255 = 43 on a scale of 255, round(43 / 255 × 360) = 61.
    expect(colourTexts(255, 255, 0)).toEqual({ hex: '#ffff00', rgb: 'rgb(255, 255, 0)', percent: 'rgb(100%, 100%, 0%)', hsl: 'hsl(61, 100%, 50%)' });
    // Blue: hue = 171, round(241.4) = 241.
    expect(colourTexts(0, 0, 255).hsl).toBe('hsl(241, 100%, 50%)');
    // A hue below zero is counted from 255: 43 × (0 − 128) / 255 = −21.58, + 255 = 233.42, round(329.5) = 330.
    expect(colourTexts(255, 0, 128).hsl).toBe('hsl(330, 100%, 50%)');
    // A light colour: lightness 227.5, saturation 255 × 55 / (512 − 455) = 246.05 → 96%, lightness 89%.
    expect(colourTexts(255, 200, 200).hsl).toBe('hsl(0, 96%, 89%)');
    // Grey has neither hue nor saturation; 128 / 255 is 50%.
    expect(colourTexts(128, 128, 128)).toEqual({ hex: '#808080', rgb: 'rgb(128, 128, 128)', percent: 'rgb(50%, 50%, 50%)', hsl: 'hsl(0, 0%, 50%)' });
  });
  test('a pixel that is not opaque shows its alpha as a share with two decimals', () => {
    expect(colourTexts(255, 0, 0, 128)).toEqual({ hex: '#ff000080', rgb: 'rgba(255, 0, 0, 0.50)', percent: 'rgba(100%, 0%, 0%, 0.50)', hsl: 'hsla(0, 100%, 50%, 0.50)' });
  });
});

describe('crop proportions and guides', () => {
  test('the proportions offered are gThumb\'s, in its order', () => {
    // src/Ext/Editor/AspectRatioGroup.vala:36-85, src/Types.vala:48-55.
    expect(ASPECT_RATIOS.map(({ label }) => label)).toEqual(['Disabled', 'Screen', 'Image', 'Square', '16:9', '16:10', '21:9', '5:4', '4:3', '3:2', 'A4']);
    expect(ASPECT_RATIOS.map(({ ratio }) => typeof ratio === 'number' ? Math.round(ratio * 1e6) / 1e6 : ratio)).toEqual([0, 'screen', 'image', 1, 1.777778, 1.6, 2.333333, 1.25, 1.333333, 1.5, .707107]);
    expect(new Set(ASPECT_RATIOS.map(({ id }) => id)).size).toBe(ASPECT_RATIOS.length);
  });
  test('the guides are gThumb\'s', () => {
    // src/Ext/Editor/GridGroup.vala:26-30.
    expect(CROP_GRIDS).toEqual(['none', 'thirds', 'golden', 'center', 'uniform']);
    expect(CROP_GRIDS.map(grid => CROP_GRID_LABELS[grid])).toEqual(['None', 'Rule of Thirds', 'Golden Ratio', 'Center Lines', 'Uniform']);
  });
  test('each guide draws its lines where gThumb does', () => {
    const rounded = (lines: number[]) => lines.map(value => Math.round(value * 1e6) / 1e6);
    // src/Ext/Editor/ImageSelector.vala:758-781: thirds, and faintly the ninths that are not thirds.
    expect(rounded(gridLines('thirds').strong)).toEqual([.333333, .666667]);
    expect(rounded(gridLines('thirds').faint)).toEqual([.111111, .222222, .444444, .555556, .777778, .888889]);
    // ImageSelector.vala:783-799, 966-967: 1.6180339887 / (1 + 2 × 1.6180339887) = 0.381966 from either side.
    expect(rounded(gridLines('golden').strong)).toEqual([.381966, .618034]);
    expect(gridLines('golden').faint).toEqual([]);
    // ImageSelector.vala:801-819: the middle, and faintly the quarters.
    expect(gridLines('center')).toEqual({ strong: [.5], faint: [.25, .75] });
    // No guide; Uniform is drawn every hundred screen pixels (ImageSelector.vala:821-833, 968), not at shares of a side.
    expect(gridLines('none')).toEqual({ strong: [], faint: [] });
    expect(gridLines('uniform')).toEqual({ strong: [], faint: [] });
  });
  test('largestCrop is the selection\'s Expand', () => {
    // ImageSelector.vala:128-145, 386-447. 100 × 100 at 2: the height follows the width, 100 / 2, in the middle.
    expect(largestCrop(100, 100, 2)).toEqual({ x: 0, y: 25, width: 100, height: 50 });
    // 53 × 101 at 16:9: 53 / 1.7778 = 29.81 is rounded, not cut: 30; the middle (101 − 30) / 2 = 35.5 rounds to 36.
    expect(largestCrop(53, 101, 16 / 9)).toEqual({ x: 0, y: 36, width: 53, height: 30 });
    // 100 × 30 at 1.5: the width follows the height, 45; (100 − 45) / 2 = 27.5 rounds to 28.
    expect(largestCrop(100, 30, 1.5)).toEqual({ x: 28, y: 0, width: 45, height: 30 });
    expect(largestCrop(64, 48, 0)).toEqual({ x: 0, y: 0, width: 64, height: 48 });
  });
  test('dragCrop keeps a dragged rectangle in the picture and in shape (this port\'s own helper)', () => {
    expect(dragCrop([10, 10], [60, 40], 100, 100, 0)).toEqual({ x: 10, y: 10, width: 50, height: 30 });
    expect(dragCrop([60, 40], [10, 10], 100, 100, 0)).toEqual({ x: 10, y: 10, width: 50, height: 30 });
    expect(dragCrop([10, 10], [500, 500], 100, 80, 0)).toEqual({ x: 10, y: 10, width: 90, height: 70 });
    // With a shape the shorter of the two wishes wins.
    expect(dragCrop([10, 10], [60, 40], 100, 100, 1)).toEqual({ x: 10, y: 10, width: 30, height: 30 });
    expect(dragCrop([10, 10], [60, 40], 100, 100, 2)).toEqual({ x: 10, y: 10, width: 50, height: 25 });
  });
});

describe('resize presets (src/Ext/Editor/ResizeImage.vala)', () => {
  test('the sizes offered are gThumb\'s', () => {
    // ResizeImage.vala:95-97.
    expect(RESIZE_PRESETS).toEqual([{ label: '4K', width: 3840, height: 2160 }, { label: '1080p', width: 1920, height: 1080 }, { label: '720p', width: 1280, height: 720 }]);
  });
  test('a preset is filled by height first, then cut to its width', () => {
    // ResizeImage.vala:199-211: width = (uint) (ratio × height); when that is too wide, height = (uint) (width / ratio).
    expect(fitInside(.5, 1920, 1080)).toEqual({ width: 540, height: 1080 });
    expect(fitInside(2, 1920, 1080)).toEqual({ width: 1920, height: 960 });
    expect(fitInside(16 / 9, 1280, 720)).toEqual({ width: 1280, height: 720 });
    expect(fitInside(3, 1280, 720)).toEqual({ width: 1280, height: 426 });
  });
  test('the arithmetic is single precision, which can cut a pixel off', () => {
    // ResizeImage.vala:111, 202: the ratio 50/144 is kept as a float, 0.34722221; times 720 the nearest float is
    // 249.99998, and (uint) of that is 249, where exact arithmetic gives 250.
    expect(fitInside(50 / 144, 1280, 720)).toEqual({ width: 249, height: 720 });
  });
});
