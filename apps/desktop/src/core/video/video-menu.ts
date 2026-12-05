/**
 * The player's right-click menu. Cine's has three parts (vendor/cine/src/window.blp:548-570): playback, opening
 * files, and its dialogs. The first is kept as it is; opening is the application's own business here, so the
 * second holds what can be done with this file; the third is the list of keys.
 */
export type VideoMenuCommand = 'play-pause' | 'previous' | 'next' | 'fullscreen' | 'screenshot' | 'add-subtitle'
  | 'copy-path' | 'reveal' | 'open-external' | 'preferences' | 'shortcuts';
export type VideoMenuContext = { ready: boolean; paused: boolean; previous: boolean; next: boolean; fullscreen: boolean; screenshots: boolean; tracks: boolean };
export type VideoMenuItem = { type: 'item'; command: VideoMenuCommand; label: string; accelerator?: string } | { type: 'separator' };

export function readVideoMenuContext(value: unknown): VideoMenuContext | null {
  if (!value || typeof value !== 'object') return null;
  const input = value as Record<string, unknown>;
  return { ready: input.ready === true, paused: input.paused === true, previous: input.previous === true, next: input.next === true, fullscreen: input.fullscreen === true,
    screenshots: input.screenshots === true, tracks: input.tracks === true };
}

/** Only rows that do something for this video: a row that could never apply is left out, not greyed. */
export function videoMenu(context: VideoMenuContext): VideoMenuItem[] {
  const item = (command: VideoMenuCommand, label: string, accelerator?: string): VideoMenuItem => ({ type: 'item', command, label, accelerator });
  const playback: VideoMenuItem[] = context.ready ? [item('play-pause', context.paused ? 'Play' : 'Pause', 'Space')] : [];
  if (context.previous) playback.push(item('previous', 'Previous', 'Alt+PageUp'));
  if (context.next) playback.push(item('next', 'Next', 'Alt+PageDown'));
  const view: VideoMenuItem[] = [item('fullscreen', context.fullscreen ? 'Leave Full Screen' : 'Full Screen', 'F')];
  if (context.ready && context.screenshots) view.push(item('screenshot', 'Take Screenshot', 'S'));
  if (context.ready && context.tracks) view.push(item('add-subtitle', 'Add Subtitle Track…'));
  const file: VideoMenuItem[] = [item('reveal', 'Show in Folder'), item('copy-path', 'Copy Path'), item('open-external', 'Open With Default Application')];
  return [...playback, ...(playback.length ? [{ type: 'separator' } as const] : []), ...view, { type: 'separator' }, ...file,
    { type: 'separator' }, item('preferences', 'Preferences'), item('shortcuts', 'Keyboard Shortcuts')];
}
