import { tabZoomKey, zoomForPrograms, type ZoomProgram, type ZoomSnapshot } from '../../core/zoom';
import type { DesktopPort } from '../ports/desktop-port';

/** Every content surface uses its owning tab's factor. Listeners receive the
 * changed tab ID so unrelated editors and PTYs keep their existing geometry. */
let factor = 1;
let terminalFactorValue = 1;
let revision = -1;
let tabs: Record<string, number> = {};
const listeners = new Set<(id?: string) => void>();
const terminalListeners = new Set<(id?: string) => void>();
/** What main last sent, the program each tab shows in this window (by tabZoomKey), and who else is told. */
let sent: ZoomSnapshot | undefined;
let shown: ReadonlyMap<string, ZoomProgram> = new Map();
let told: ((value: ZoomSnapshot) => void) | undefined;
export function applyTextZoom(value: ZoomSnapshot) {
  if (!value || value.revision < revision) return;
  revision = value.revision; sent = value;
  take(zoomForPrograms(value, shown));
}
/**
 * The programs this window's tabs show, said before they are drawn and before main hears of them. A tab
 * that shows another program now takes its percentage for that program at once (zoomForPrograms): its
 * surface is never drawn at the percentage of the program before it.
 */
export function showZoomPrograms(programs: ReadonlyMap<string, ZoomProgram>): void {
  let same = programs.size === shown.size;
  if (same) for (const [key, program] of programs) if (shown.get(key) !== program) { same = false; break; }
  if (same) return;
  shown = new Map(programs);
  if (!sent) return;
  const value = zoomForPrograms(sent, shown);
  take(value); told?.(value);
}
function take(value: ZoomSnapshot) {
  const next = value.tabs ?? {};
  const changed = new Set([...Object.keys(tabs), ...Object.keys(next)].filter(id => tabs[id] !== next[id]));
  tabs = next;
  for (const id of changed) {
    for (const listener of listeners) listener(id);
    for (const listener of terminalListeners) listener(id);
  }
  if (factor !== value.text / 100) {
    factor = value.text / 100;
    for (const listener of listeners) listener();
  }
  const terminal = (value.terminal ?? value.text) / 100;
  if (terminalFactorValue !== terminal) {
    terminalFactorValue = terminal;
    for (const listener of terminalListeners) listener();
  }
}
// Subscribe before requesting the snapshot; revision ordering also covers reloads.
export function installTextZoom(desktop: DesktopPort, changed?: (value: ZoomSnapshot) => void) {
  told = changed;
  const apply = (value: ZoomSnapshot) => {
    if (!value || value.revision < revision) return;
    applyTextZoom(value);
    changed?.(zoomForPrograms(value, shown));
  };
  const unsubscribe = desktop.onZoomChanged(apply);
  void desktop.getZoom().then(apply);
  return unsubscribe;
}
export function textZoomFactor(id?: string) { return id ? (tabs[tabZoomKey(id)] ?? 100) / 100 : factor; }
export function terminalZoomFactor(id?: string) { return id ? textZoomFactor(id) : terminalFactorValue; }
export function textZoomOptions(id?: string) {
  const size = textZoomFactor(id);
  return { fontSize: 14 * size, lineHeight: 22 * size };
}
export function onTextZoom(listener: (id?: string) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function onTerminalZoom(listener: (id?: string) => void) {
  terminalListeners.add(listener);
  return () => { terminalListeners.delete(listener); };
}
