import { expect, it, vi } from 'vitest';
vi.mock('electron', () => ({ app: {} }));
import { cgroupHeadroom, meminfo, MemoryMonitor, pressureNote } from './memory-monitor';

it('reads available/PSS memory and treats unlimited or invalid cgroups as unknown', () => {
  expect(meminfo('MemFree: 100 kB\nMemAvailable: 5432 kB\n', 'MemAvailable')).toBe(5432 * 1024);
  expect(meminfo('Pss: 42 kB\n', 'Pss')).toBe(42 * 1024);
  expect(meminfo('Pss_Anon: 12 kB', 'Pss')).toBeUndefined();
  expect(cgroupHeadroom(300, '1024')).toBe(724);
  expect(cgroupHeadroom(2000, '1024')).toBe(0);
  expect(cgroupHeadroom(100, 'max')).toBeUndefined();
});
it('validates shell protection data and serializes overlapping samples', async () => {
  const reclaim = vi.fn(async () => {}), monitor = new MemoryMonitor(reclaim, () => ({ previews: 3 }));
  monitor.context(1, { visible: ['a', 'a'], protected: ['b'] });
  monitor.context(1, { visible: null, protected: [] });
  expect(monitor.contexts.get(1)).toEqual({ visible: ['a'], protected: ['b'] });
  const collect = vi.spyOn(monitor, 'collect').mockResolvedValue(monitor.snapshot);
  const first = monitor.sample(); expect(monitor.sample()).toBe(first);
  await first; expect(collect).toHaveBeenCalledTimes(1); expect(reclaim).toHaveBeenCalledTimes(1);
  monitor.stop(); expect(monitor.contexts.size).toBe(0);
});
it('says in one line what was short and which processes hold the memory', () => {
  const MiB = 1048576, monitor = new MemoryMonitor(async () => {}, () => ({}));
  const snapshot = { ...monitor.snapshot, pressure: 'moderate' as const, cause: 'budget' as const, total: 13_700 * MiB, available: 3000 * MiB,
    appBytes: 2880 * MiB, budget: 2466 * MiB, processes: [{ pid: 1, bytes: 120 * MiB, name: 'GPU' }, { pid: 2, bytes: 950 * MiB, name: 'Tab' },
      { pid: 3, bytes: 600 * MiB, name: 'Browser' }, { pid: 4, bytes: 680 * MiB, name: 'Tab' }, { pid: 5, bytes: 30 * MiB, name: 'Utility' }] };
  expect(pressureNote('normal', snapshot)).toBe('[memory] pressure normal -> moderate (over budget while free memory is short): '
    + 'app 2880 MiB of 2466 MiB, free 3000 MiB of 13700 MiB; largest: Tab 950 MiB, Tab 680 MiB, Browser 600 MiB, GPU 120 MiB');
  expect(pressureNote('moderate', { ...snapshot, pressure: 'normal', cause: null, processes: [] })).toContain('moderate -> normal (headroom is back)');
});
