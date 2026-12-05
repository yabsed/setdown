import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { carryFullScreen, fullScreenCarried, takeFullScreen } from './media-fullscreen';

describe('full screen carried from a picture to a video of the same tab', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.runOnlyPendingTimers(); vi.useRealTimers(); });

  it('is handed to the surface that arrives in that tab, once', () => {
    const giveBack = vi.fn();
    carryFullScreen('tab-1', giveBack);
    // The surface that leaves sees that it must not end full screen itself.
    expect(fullScreenCarried('tab-1')).toBe(true);
    expect(fullScreenCarried('tab-2')).toBe(false);
    expect(takeFullScreen('tab-2')).toBe(false);
    expect(takeFullScreen('tab-1')).toBe(true);
    expect(takeFullScreen('tab-1')).toBe(false);
    expect(fullScreenCarried('tab-1')).toBe(false);
    vi.advanceTimersByTime(10_000);
    expect(giveBack).not.toHaveBeenCalled();
  });

  it('gives the window back when no surface took it: the window is never left full screen with nothing to end it', () => {
    const giveBack = vi.fn();
    carryFullScreen('tab-1', giveBack);
    vi.advanceTimersByTime(2_999);
    expect(giveBack).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(giveBack).toHaveBeenCalledTimes(1);
    expect(fullScreenCarried('tab-1')).toBe(false);
    expect(takeFullScreen('tab-1')).toBe(false);
  });

  it('keeps one hand-over for a tab: a second step before the first arrived starts the wait again', () => {
    const first = vi.fn(), second = vi.fn();
    carryFullScreen('tab-1', first);
    vi.advanceTimersByTime(2_000);
    carryFullScreen('tab-1', second);
    vi.advanceTimersByTime(2_000);
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
    expect(takeFullScreen('tab-1')).toBe(true);
    vi.advanceTimersByTime(10_000);
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
  });

  it('keeps tabs apart', () => {
    const one = vi.fn(), two = vi.fn();
    carryFullScreen('tab-1', one);
    carryFullScreen('tab-2', two);
    expect(takeFullScreen('tab-2')).toBe(true);
    vi.advanceTimersByTime(3_000);
    expect(one).toHaveBeenCalledTimes(1);
    expect(two).not.toHaveBeenCalled();
  });
});
