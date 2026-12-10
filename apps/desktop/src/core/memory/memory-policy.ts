export type MemoryPressure = 'normal' | 'moderate' | 'critical';
/** What a sample was short of: free memory, time lost to reclaim stalls, or the application's own share. */
export type MemoryCause = 'available' | 'stalled' | 'budget';
export const MiB = 1024 * 1024;
export type MemorySample = { total: number; available: number; appBytes: number; stalled?: number };
export function memoryBudget(total: number): number {
  return Math.min(3 * 1024 * MiB, Math.max(768 * MiB, total * 0.18));
}

/** Fast escalation, slow recovery. A budget covers the entire application.
 *
 * Pressure means the machine is short of memory. The budget alone is not pressure: while a quarter
 * of memory is free, an application over its share has nothing to give back that anything needs,
 * and giving up readers, their render worker and idle pages only makes every return to them slow.
 * A few websites put the application over its budget for as long as they stay open, and pages that
 * hold state are never put to sleep, so that pressure did not end either. Over budget counts once
 * free memory is getting short, where it brings reclamation forward (and makes it one level
 * stronger when memory is low). */
export class MemoryPolicy {
  pressure: MemoryPressure = 'normal';
  /** Why the last sample counted as pressure; null when it did not. */
  cause: MemoryCause | null = null;
  private healthySince: number | null = null;
  update(sample: MemorySample, now: number): MemoryPressure {
    const { total, available, appBytes } = sample, stalled = sample.stalled ?? 0, budget = memoryBudget(total);
    const low = available < Math.max(512 * MiB, total * 0.12);
    const critical: MemoryCause | null = available < Math.max(256 * MiB, total * 0.05) ? 'available'
      : stalled >= 10 ? 'stalled' : low && appBytes > budget * 1.35 ? 'budget' : null;
    const moderate: MemoryCause | null = low ? 'available' : stalled >= 2 ? 'stalled'
      : appBytes > budget && available < Math.max(1024 * MiB, total * 0.25) ? 'budget' : null;
    this.cause = critical ?? moderate;
    if (this.cause) {
      this.healthySince = null;
      if (critical || this.pressure === 'normal') this.pressure = critical ? 'critical' : 'moderate';
    } else if (available > Math.max(768 * MiB, total * 0.18)
      && (appBytes < budget * 0.8 || available > Math.max(1280 * MiB, total * 0.3))) {
      this.healthySince ??= now;
      if (now - this.healthySince >= 30_000) this.pressure = 'normal';
    } else this.healthySince = null;
    return this.pressure;
  }
}
