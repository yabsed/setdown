import { expect, it } from 'vitest';
import { Slideshow, slideshowInterval } from './slideshow';

/** A clock the test moves by hand. */
function clock() {
  let now = 0, next = 1;
  const pending = new Map<number, { at: number; run(): void }>();
  return {
    timer: { set: (run: () => void, milliseconds: number) => { pending.set(next, { at: now + milliseconds, run }); return next++; },
      clear: (handle: unknown) => { pending.delete(handle as number); } },
    pass(milliseconds: number) {
      now += milliseconds;
      for (const [handle, entry] of [...pending]) if (entry.at <= now && pending.delete(handle)) entry.run();
    },
    get armed() { return pending.size; },
  };
}
/** A show over `count` pictures that reports each one shown as soon as it is asked for. */
function show(count: number, loop = false) {
  const time = clock(), state = { index: 0, changes: 0 };
  const slideshow: Slideshow = new Slideshow(time.timer, () => {
    if (state.index + 1 >= count && !loop) return false;
    state.index = (state.index + 1) % count; slideshow.loading(); slideshow.shown();
    return true;
  }, () => { state.changes++; });
  return { time, state, slideshow };
}

it('shows each picture for the interval and ends on the last one', () => {
  const { time, state, slideshow } = show(3);
  slideshow.start(2);
  time.pass(1999); expect(state.index).toBe(0);
  time.pass(1); expect(state.index).toBe(1);
  time.pass(2000); expect(state.index).toBe(2);
  expect(slideshow.active).toBe(true);
  time.pass(2000);
  expect(state.index).toBe(2); expect(slideshow.active).toBe(false); expect(time.armed).toBe(0);
});

it('comes round to the first picture when looping', () => {
  const { time, state, slideshow } = show(2, true);
  slideshow.start(1);
  time.pass(1000); time.pass(1000); time.pass(1000);
  expect(state.index).toBe(1); expect(slideshow.active).toBe(true);
});

it('counts a slide\'s time from when it is on screen, and again after a change by hand', () => {
  const time = clock(); let advanced = 0;
  const slideshow = new Slideshow(time.timer, () => { advanced++; slideshow.loading(); return true; });
  slideshow.start(5);
  time.pass(5000); expect(advanced).toBe(1);
  // The next picture is still decoding: no time passes for it.
  time.pass(60_000); expect(advanced).toBe(1);
  slideshow.shown();
  time.pass(4000);
  // Someone steps by hand: the new picture gets the whole interval.
  slideshow.loading(); slideshow.shown();
  time.pass(4999); expect(advanced).toBe(1);
  time.pass(1); expect(advanced).toBe(2);
});

it('holds the slide while paused and gives it a full interval on resume', () => {
  const { time, state, slideshow } = show(5);
  slideshow.start(3);
  time.pass(2000); slideshow.toggle();
  expect(slideshow.paused).toBe(true);
  time.pass(60_000); expect(state.index).toBe(0);
  // A picture shown while paused does not start the clock.
  slideshow.shown(); time.pass(60_000); expect(state.index).toBe(0);
  slideshow.toggle(); time.pass(2999); expect(state.index).toBe(0);
  time.pass(1); expect(state.index).toBe(1);
});

it('stops for good, reports its changes, and ignores a toggle when it is not running', () => {
  const { time, state, slideshow } = show(5);
  slideshow.toggle(); expect(state.changes).toBe(0);
  slideshow.start(1); slideshow.stop(); slideshow.stop();
  expect(state.changes).toBe(2);
  time.pass(10_000); expect(state.index).toBe(0);
  slideshow.shown(); expect(time.armed).toBe(0);
});

it('applies a new interval to the running slide and falls back to five seconds for anything odd', () => {
  const { time, state, slideshow } = show(5);
  slideshow.start(10); time.pass(4000);
  slideshow.setInterval(2); expect(slideshow.interval).toBe(2);
  time.pass(1999); expect(state.index).toBe(0);
  time.pass(1); expect(state.index).toBe(1);
  expect(slideshowInterval(7)).toBe(5); expect(slideshowInterval('3')).toBe(5); expect(slideshowInterval(30)).toBe(30);
});
