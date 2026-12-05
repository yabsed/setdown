import { describe, expect, it } from 'vitest';
import { formatRemaining, formatTime } from './video-time';

describe('a position', () => {
  it('is minutes and seconds below an hour, the minutes as short as they are', () => {
    expect(formatTime(0)).toBe('0:00');
    expect(formatTime(5)).toBe('0:05');
    expect(formatTime(59)).toBe('0:59');
    expect(formatTime(60)).toBe('1:00');
    expect(formatTime(605)).toBe('10:05');
    expect(formatTime(3599)).toBe('59:59');
  });

  it('gains hours from one hour on, and then writes the minutes two digits wide', () => {
    expect(formatTime(3600)).toBe('1:00:00');
    expect(formatTime(3661)).toBe('1:01:01');
    expect(formatTime(7325)).toBe('2:02:05');
    expect(formatTime(36_000)).toBe('10:00:00');
    // A day-long recording keeps counting hours; nothing here writes days.
    expect(formatTime(90_000)).toBe('25:00:00');
  });

  it('counts the seconds that have passed and never rounds up', () => {
    // Rounding would show 1:00 while the picture is still in 0:59, and the full length before the film ends.
    expect(formatTime(.9)).toBe('0:00');
    expect(formatTime(59.999)).toBe('0:59');
    expect(formatTime(3599.5)).toBe('59:59');
  });

  it('shows 0:00 for a time it has not been told', () => {
    // mpv reports no position and no length before a file is open, and none at all for some streams.
    for (const unknown of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) expect(formatTime(unknown)).toBe('0:00');
  });

  it('writes a time before the start with a minus', () => {
    expect(formatTime(-5)).toBe('-0:05');
    expect(formatTime(-3661)).toBe('-1:01:01');
  });

  it('writes no minus in front of nothing', () => {
    expect(formatTime(-.4)).toBe('0:00');
    expect(formatTime(-0)).toBe('0:00');
    expect(formatTime(-1)).toBe('-0:01');
  });
});

describe('the time left', () => {
  it('is what remains to the end, with a leading minus', () => {
    expect(formatRemaining(30, 120)).toBe('-1:30');
    expect(formatRemaining(0, 3600)).toBe('-1:00:00');
    expect(formatRemaining(10.4, 100)).toBe('-1:29');
  });

  it('stops at nothing left: at the end, past it, and when the length is not known', () => {
    expect(formatRemaining(120, 120)).toBe('-0:00');
    // A position can run a little past the length the file states.
    expect(formatRemaining(130, 120)).toBe('-0:00');
    expect(formatRemaining(10, Number.NaN)).toBe('-0:00');
  });
});
