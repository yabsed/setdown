/**
 * Full screen goes along when a step leads from a picture to a video or back. The two are different surfaces of
 * one tab: the one that leaves would give the window back before the other arrives, and the screen would flash
 * the whole window between two files (gThumb's viewer page stays full screen whatever file it shows next).
 * The surface that leaves hands full screen over here; the one that arrives in the same tab takes it.
 */
const carried = new Map<string, ReturnType<typeof setTimeout>>();
/** Nothing took it over: the window is given back, so that it is never left full screen without a surface that can end it. */
const UNCLAIMED_MS = 3000;

export function carryFullScreen(tabId: string, giveBack: () => void): void {
  clearTimeout(carried.get(tabId));
  carried.set(tabId, setTimeout(() => { if (carried.delete(tabId)) giveBack(); }, UNCLAIMED_MS));
}
/** The surface that left is handing full screen over, and must not end it itself. */
export const fullScreenCarried = (tabId: string): boolean => carried.has(tabId);
/** True once for the surface that arrives: the window is full screen and is now its own to leave. */
export function takeFullScreen(tabId: string): boolean {
  const timer = carried.get(tabId);
  if (timer === undefined) return false;
  clearTimeout(timer);
  carried.delete(tabId);
  return true;
}
