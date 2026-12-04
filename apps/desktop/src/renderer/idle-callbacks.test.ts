import { expect, test, vi } from 'vitest';
import { boundIdleCallbacks, IDLE_DEADLINE_MS } from './idle-callbacks';

test('an idle request without a deadline gets one; a request with its own keeps it', () => {
  const native = vi.fn((_callback: IdleRequestCallback, _options?: IdleRequestOptions) => 7);
  const target = { requestIdleCallback: native as Window['requestIdleCallback'] };
  boundIdleCallbacks(target);
  const callback = () => {};
  expect(target.requestIdleCallback(callback)).toBe(7);
  expect(native).toHaveBeenLastCalledWith(callback, { timeout: IDLE_DEADLINE_MS });
  target.requestIdleCallback(callback, {});
  expect(native).toHaveBeenLastCalledWith(callback, { timeout: IDLE_DEADLINE_MS });
  target.requestIdleCallback(callback, { timeout: 5000 });
  expect(native).toHaveBeenLastCalledWith(callback, { timeout: 5000 });
});

test('the native function keeps its receiver', () => {
  const target = { calls: 0, requestIdleCallback(this: { calls: number }) { this.calls++; return 1; } };
  boundIdleCallbacks(target as unknown as Pick<Window, 'requestIdleCallback'>, 100);
  (target as unknown as Window).requestIdleCallback(() => {});
  expect(target.calls).toBe(1);
});
