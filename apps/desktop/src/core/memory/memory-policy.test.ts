import { expect, it } from 'vitest';
import { MemoryPolicy, MiB, memoryBudget } from './memory-policy';

const GiB = 1024 * MiB;

it('reacts to pressure and requires sustained headroom before rebuilding caches', () => {
  const policy = new MemoryPolicy(), healthy = { total: 16 * GiB, available: 8 * GiB, appBytes: 500 * MiB };
  expect(policy.update(healthy, 0)).toBe('normal');
  expect(policy.update({ ...healthy, available: 400 * MiB }, 1)).toBe('critical');
  expect(policy.cause).toBe('available');
  expect(policy.update(healthy, 2)).toBe('critical');
  expect(policy.cause).toBeNull();
  expect(policy.update(healthy, 30_001)).toBe('critical');
  expect(policy.update(healthy, 30_002)).toBe('normal');
  expect(policy.update({ ...healthy, stalled: 3 }, 40_000)).toBe('moderate');
  expect(policy.update({ ...healthy, stalled: 12 }, 40_001)).toBe('critical');
  expect(policy.cause).toBe('stalled');
});

it('does not call an application over its budget pressure while the machine has memory to spare', () => {
  // The recorded case: 13.4 GiB machine, five websites, 2.81 GiB against a 2.41 GiB budget, 4.38 GiB free.
  const policy = new MemoryPolicy(), total = 13.38 * GiB, budget = memoryBudget(total);
  expect(policy.update({ total, available: 4.38 * GiB, appBytes: 2.81 * GiB }, 0)).toBe('normal');
  expect(policy.update({ total, available: 4.38 * GiB, appBytes: budget * 2 }, 1)).toBe('normal');
  // The same application once free memory is under a quarter: reclamation starts early.
  expect(policy.update({ total, available: 3 * GiB, appBytes: 2.81 * GiB }, 2)).toBe('moderate');
  expect(policy.cause).toBe('budget');
  // Low memory and well over budget is one level stronger than low memory alone.
  expect(policy.update({ total, available: 1.5 * GiB, appBytes: budget * 1.2 }, 3)).toBe('moderate');
  expect(policy.cause).toBe('available');
  expect(policy.update({ total, available: 1.5 * GiB, appBytes: budget * 1.4 }, 4)).toBe('critical');
  expect(policy.cause).toBe('budget');
});

it('ends budget pressure when free memory returns, without waiting for the application to shrink', () => {
  const policy = new MemoryPolicy(), total = 16 * GiB, over = memoryBudget(total) * 1.2;
  expect(policy.update({ total, available: 3.5 * GiB, appBytes: over }, 0)).toBe('moderate');
  // Between the two limits nothing changes: neither new pressure nor recovery.
  expect(policy.update({ total, available: 4.4 * GiB, appBytes: over }, 1)).toBe('moderate');
  expect(policy.update({ total, available: 4.4 * GiB, appBytes: over }, 60_000)).toBe('moderate');
  expect(policy.update({ total, available: 5 * GiB, appBytes: over }, 60_001)).toBe('moderate');
  expect(policy.update({ total, available: 5 * GiB, appBytes: over }, 90_001)).toBe('normal');
  // Under budget, the earlier headroom rule still applies.
  expect(policy.update({ total, available: 1 * GiB, appBytes: 500 * MiB }, 100_000)).toBe('moderate');
  expect(policy.update({ total, available: 3 * GiB, appBytes: 500 * MiB }, 100_001)).toBe('moderate');
  expect(policy.update({ total, available: 3 * GiB, appBytes: 500 * MiB }, 130_001)).toBe('normal');
});
