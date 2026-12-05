import { readVideoPreferences, type VideoPreferences } from '../../core/video/video-preferences';

const KEY = 'setdown:video-player';
/** The widest the volume slider goes with mpv, which itself allows 150 (Cine: vendor/cine/src/window.blp:228-241). */
const VOLUME_MAX = 130;
type Preferences = VideoPreferences & {
  volume: number; mute: boolean; loop: boolean;
  /** Show the time left where the elapsed time is (Cine's `show-remaining`). */
  remaining: boolean;
  subtitleScale: number;
};
function restore(): Preferences {
  let value: Record<string, unknown> = {};
  try { value = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}; } catch { /* Storage is optional. */ }
  const volume = Number(value.volume), scale = Number(value.subtitleScale);
  return {
    // The rows of the Preferences dialog, each checked on the way in.
    ...readVideoPreferences(value),
    // Cine's defaults (data/io.github.diegopvlk.Cine.gschema.xml): full volume, elapsed time, no loop, subtitles at their own size.
    volume: Number.isFinite(volume) && value.volume !== null && value.volume !== undefined ? Math.max(0, Math.min(VOLUME_MAX, volume)) : 100,
    mute: value.mute === true, loop: value.loop === true, remaining: value.remaining === true,
    subtitleScale: Number.isFinite(scale) && scale >= .1 && scale <= 10 ? scale : 1,
  };
}
/** How videos are played. One set for every video tab, remembered between launches like a player's settings. */
export const playerPreferences = $state(restore());
// Another window changed the settings: this one follows at once, and so never writes its older values over them.
if (typeof window !== 'undefined') window.addEventListener('storage', event => { if (event.key === KEY && event.storageArea === localStorage) Object.assign(playerPreferences, restore()); });
/** The settings an engine is given, as a plain value that can cross to the main process. */
export const enginePreferences = (): VideoPreferences => readVideoPreferences(playerPreferences);
export function rememberPlayerPreferences(): void {
  try { localStorage.setItem(KEY, JSON.stringify(playerPreferences)); } catch { /* Storage is optional. */ }
}
