import { describe, expect, it } from 'vitest';
import { pagePropertyAllowed } from './video-commands';
import { ASPECTS, ELEMENT_OPTIONS, NUMBER_OPTIONS, aspectOf, aspectOverride, cropFor, optionText, rotated, stepOption, type NumberOption } from './video-options';

const option = (id: string): NumberOption => NUMBER_OPTIONS.find(row => row.id === id)!;
const steps = (row: NumberOption, from: number, direction: -1 | 1, count: number) => Array.from({ length: count }).reduce<number>(value => stepOption(row, value, direction), from);
const rectangle = (crop: string) => { const [, w, h, x, y] = /^(\d+)x(\d+)\+(\d+)\+(\d+)$/.exec(crop)!.map(Number); return { w, h, x, y }; };

describe('the number rows', () => {
  it('each start untouched, inside their range, on a step that moves them', () => {
    const ids = NUMBER_OPTIONS.map(row => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const row of NUMBER_OPTIONS) {
      expect(row.min, row.id).toBeLessThan(row.max);
      expect(row.initial, row.id).toBeGreaterThanOrEqual(row.min);
      expect(row.initial, row.id).toBeLessThanOrEqual(row.max);
      expect(row.step, row.id).toBeGreaterThan(0);
      // A step smaller than the digits shown would change the value without changing what is read.
      expect(Number(row.step.toFixed(row.digits)), row.id).toBe(row.step);
      expect(row.label, row.id).not.toBe('');
    }
  });

  it('change only properties a page is allowed to set', () => {
    // The main process refuses any other: a row outside its list would be a control that does nothing.
    for (const row of NUMBER_OPTIONS) expect(pagePropertyAllowed(row.property), row.id).toBe(true);
  });

  it('name the rows the <video> element can honour among the rows that exist', () => {
    for (const property of ELEMENT_OPTIONS) expect(NUMBER_OPTIONS.some(row => row.property === property), property).toBe(true);
    expect([...ELEMENT_OPTIONS].sort()).toEqual(['speed', 'sub-delay']);
  });

  it('step by the row\'s own amount, both ways', () => {
    expect(stepOption(option('contrast'), 0, 1)).toBe(1);
    expect(stepOption(option('contrast'), 0, -1)).toBe(-1);
    expect(stepOption(option('speed'), 1, 1)).toBe(1.25);
    expect(stepOption(option('speed'), 1, -1)).toBe(.75);
    expect(stepOption(option('sub-delay'), 0, 1)).toBe(.1);
    expect(stepOption(option('audio-delay'), 0, -1)).toBe(-.1);
  });

  it('stop at the ends of the range', () => {
    expect(stepOption(option('contrast'), 100, 1)).toBe(100);
    expect(stepOption(option('hue'), -100, -1)).toBe(-100);
    expect(stepOption(option('speed'), 10, 1)).toBe(10);
    expect(stepOption(option('speed'), .25, -1)).toBe(.25);
    expect(stepOption(option('sub-delay'), 999.9, 1)).toBe(999.9);
    expect(stepOption(option('sub-delay'), -999.9, -1)).toBe(-999.9);
    // A value that is already outside comes back in.
    expect(stepOption(option('speed'), 50, 1)).toBe(10);
    expect(stepOption(option('gamma'), -500, -1)).toBe(-100);
  });

  it('do not gather the error of adding 0.1 again and again', () => {
    // 0.1 added ten times in binary is 0.9999999999999999; the row must read 1.0 and compare equal to 1.
    expect(steps(option('sub-delay'), 0, 1, 10)).toBe(1);
    expect(steps(option('sub-delay'), 0, 1, 3)).toBe(.3);
    expect(stepOption(option('sub-delay'), .3, -1)).toBe(.2);
    // Back where it started, it is "untouched" again: the reset button compares with the initial value.
    for (const id of ['sub-delay', 'audio-delay', 'speed', 'contrast']) {
      const row = option(id);
      expect(steps(row, steps(row, row.initial, 1, 7), -1, 7), id).toBe(row.initial);
      expect(steps(row, steps(row, row.initial, -1, 3), 1, 3), id).toBe(row.initial);
    }
  });

  it('keep a speed the keys set between two steps, and move on from it by a step', () => {
    // `]` multiplies the speed by 1.1: the popover's step must not snap that back to a multiple of 0.25.
    expect(stepOption(option('speed'), 1.1, 1)).toBe(1.35);
    expect(stepOption(option('speed'), 1.21, -1)).toBe(.96);
  });

  it('are written with the row\'s digits', () => {
    expect(optionText(option('contrast'), 5)).toBe('5');
    expect(optionText(option('contrast'), -100)).toBe('-100');
    expect(optionText(option('sub-delay'), .1)).toBe('0.1');
    expect(optionText(option('sub-delay'), -12.3)).toBe('-12.3');
    expect(optionText(option('sub-delay'), 0)).toBe('0.0');
    // A value that rounds to nothing has no sign.
    expect(optionText(option('sub-delay'), -.04)).toBe('0.0');
    expect(optionText(option('speed'), -.001)).toBe('0.00');
    expect(optionText(option('sub-delay'), -.06)).toBe('-0.1');
    expect(optionText(option('speed'), 1)).toBe('1.00');
    expect(optionText(option('speed'), 1.1)).toBe('1.10');
    expect(optionText(option('audio-delay'), .30000000000000004)).toBe('0.3');
  });
});

describe('aspect ratio', () => {
  it('offers the file\'s own shape first, and shapes whose number is what their name says', () => {
    expect(ASPECTS[0]).toEqual({ label: 'Original', ratio: null });
    const labels = ASPECTS.map(aspect => aspect.label);
    expect(new Set(labels).size).toBe(labels.length);
    for (const { label, ratio } of ASPECTS.slice(1)) {
      const [across, down] = label.split(':').map(Number);
      expect(ratio, label).toBeCloseTo(across / down, 10);
    }
  });

  it('asks mpv for the file\'s own shape with -1, not with the "no" that means square pixels', () => {
    expect(aspectOverride(null)).toBe('-1');
    expect(aspectOverride(16 / 9)).toBe(String(16 / 9));
    expect(aspectOverride(2.35)).toBe('2.35');
    expect(aspectOverride(1)).toBe('1');
  });

  it('recognises each shape in the value mpv reports back', () => {
    for (const { label, ratio } of ASPECTS) {
      expect(aspectOf(aspectOverride(ratio)), label).toBe(ratio);
      // mpv prints a number with six decimals: 16:9 comes back as "1.777778".
      if (ratio !== null) {
        expect(aspectOf(ratio.toFixed(6)), label).toBe(ratio);
        expect(aspectOf(Number(ratio.toFixed(6))), label).toBe(ratio);
      }
    }
  });

  it('reads everything that is not a shape as the file\'s own', () => {
    for (const value of ['-1', -1, '-1.000000', 0, '0', 'no', 'original', '', null, undefined, Number.NaN, {}, []]) expect(aspectOf(value), String(value)).toBeNull();
  });

  it('keeps a shape that is not in the list as the number it is', () => {
    // Set by something else (a key of mpv's, a file's own option): the menu then ticks nothing, but the value is not lost.
    expect(aspectOf(1.85)).toBe(1.85);
    expect(aspectOf('1.5')).toBe(1.5);
  });

  it('cannot take one listed shape for another', () => {
    const ratios = ASPECTS.flatMap(aspect => aspect.ratio === null ? [] : [aspect.ratio]).sort((a, b) => a - b);
    // The matching is tolerant by 0.005 either way: two shapes closer than twice that would tick each other's row.
    ratios.slice(1).forEach((ratio, index) => expect(ratio - ratios[index], String(ratio)).toBeGreaterThan(.01));
  });
});

describe('crop', () => {
  it('cuts the sides off a picture that is too wide, and the top and bottom off one that is too tall', () => {
    expect(cropFor(4 / 3, 1920, 1080)).toBe('1440x1080+240+0');
    expect(cropFor(1, 1920, 1080)).toBe('1080x1080+420+0');
    expect(cropFor(16 / 9, 1920, 800)).toBe('1422x800+249+0');
    expect(cropFor(2.35, 1920, 1080)).toBe('1920x816+0+132');
    expect(cropFor(16 / 9, 1440, 1080)).toBe('1440x810+0+135');
    // A telephone's upright video.
    expect(cropFor(16 / 9, 1080, 1920)).toBe('1080x608+0+656');
  });

  it('asks for no crop when the picture already has the shape', () => {
    for (const [ratio, width, height] of [[16 / 9, 1920, 1080], [16 / 9, 1280, 720], [16 / 9, 3840, 2160], [4 / 3, 1440, 1080], [4 / 3, 640, 480], [1, 1080, 1080], [16 / 10, 1920, 1200],
      [5 / 4, 1280, 1024], [2, 1920, 960], [2.35, 1880, 800]]) expect(cropFor(ratio, width, height), `${width}x${height}`).toBe('');
  });

  it('asks for no crop for the file\'s own shape or before the size is known', () => {
    expect(cropFor(null, 1920, 1080)).toBe('');
    // mpv has no decoded size until the first frame; the player holds 0 until then.
    expect(cropFor(16 / 9, 0, 0)).toBe('');
    expect(cropFor(16 / 9, 1920, 0)).toBe('');
    expect(cropFor(16 / 9, 0, 1080)).toBe('');
    expect(cropFor(16 / 9, Number.NaN, 1080)).toBe('');
    expect(cropFor(16 / 9, -1920, -1080)).toBe('');
  });

  it('always gives a rectangle of the wanted shape, in the middle, inside the picture, cut to an even length', () => {
    const ratios = ASPECTS.flatMap(aspect => aspect.ratio === null ? [] : [aspect.ratio]);
    for (const [width, height] of [[1920, 1080], [1280, 720], [3840, 2160], [720, 576], [720, 480], [853, 480], [1080, 1920], [1998, 1080], [4096, 1716], [640, 360], [176, 144], [321, 241]])
      for (const ratio of ratios) {
        const crop = cropFor(ratio, width, height), at = `${ratio} of ${width}x${height}: ${crop}`;
        if (!crop) continue;
        const { w, h, x, y } = rectangle(crop);
        expect(w > 0 && h > 0 && x + w <= width && y + h <= height, at).toBe(true);
        // Only one direction is cut, by two pixels or more; the other side is the picture's own, odd or not.
        expect(w === width || h === height, at).toBe(true);
        expect(width - w >= 2 || height - h >= 2, at).toBe(true);
        // Chroma is stored at half size: the side that is cut has an even length.
        expect((w === width ? h : w) % 2, at).toBe(0);
        // As much is cut from one side as from the other, give or take the odd pixel.
        expect(Math.abs(width - w - 2 * x), at).toBeLessThanOrEqual(1);
        expect(Math.abs(height - h - 2 * y), at).toBeLessThanOrEqual(1);
        // The shape is the wanted one as nearly as whole, even pixels allow.
        expect(Math.abs(w - h * ratio), at).toBeLessThanOrEqual(2 + 2 * ratio);
      }
  });
});

describe('a crop that would cut nothing', () => {
  it('is none for a picture that has the shape already, whatever the rounding of an odd size', () => {
    expect(cropFor(16 / 9, 853, 480)).toBe('');
    expect(cropFor(16 / 9, 1920, 1080)).toBe('');
    expect(cropFor(4 / 3, 640, 480)).toBe('');
    expect(cropFor(4 / 3, 641, 481)).toBe('');
  });

  it('is none for a picture too small to cut', () => {
    expect(cropFor(2.39, 2, 2)).toBe('');
    expect(cropFor(16 / 9, 1, 3)).toBe('');
  });

  it('keeps the size of the side it does not cut, odd or not', () => {
    expect(cropFor(1, 853, 481)).toBe('480x481+186+0');
    expect(cropFor(16 / 9, 721, 577)).toBe('721x406+0+85');
  });
});

describe('rotation', () => {
  it('turns a quarter at a time, either way, and stays within 0 to 359', () => {
    expect(rotated(0, 1)).toBe(90);
    expect(rotated(90, 1)).toBe(180);
    expect(rotated(270, 1)).toBe(0);
    expect(rotated(0, -1)).toBe(270);
    expect(rotated(90, -1)).toBe(0);
    expect(rotated(180, -1)).toBe(90);
  });

  it('comes back after four turns, from any quarter', () => {
    for (const start of [0, 90, 180, 270]) for (const direction of [-1, 1] as const) {
      let at = start;
      for (let turn = 0; turn < 4; turn++) at = rotated(at, direction);
      expect(at).toBe(start);
    }
  });

  it('starts from the nearest quarter when a file is turned by some other angle', () => {
    expect(rotated(89, 1)).toBe(180);
    expect(rotated(359, 1)).toBe(90);
    expect(rotated(-90, 1)).toBe(0);
    expect(rotated(720, -1)).toBe(270);
  });
});
