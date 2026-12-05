<script lang="ts">
  import { DEFAULT_VIDEO_PREFERENCES, languageCodes, PRIMARY_CLICKS, SECONDARY_CLICKS } from '../../core/video/video-preferences';
  import type { VideoPort } from '../ports/desktop-port';
  import type { VideoPlayer } from './video-player.svelte';
  import { playerPreferences, rememberPlayerPreferences } from './video-state.svelte';

  /**
   * Cine's Preferences (vendor/cine/src/preferences.blp), the rows that mean something for a player that is a tab.
   * A change takes effect at once in every video that is open, as in Cine. Rows the page's own video element
   * cannot honour are left out while it plays.
   */
  let { desktop, player, onclose }: { desktop: VideoPort; player: VideoPlayer; onclose(): void } = $props();
  const engine = $derived(player.engine?.kind ?? null);
  let fonts = $state<string[]>([]);
  let dialog: HTMLDivElement;
  $effect(() => {
    void desktop.video.fonts().then(list => { fonts = list; }).catch(() => { /* The list stays at the default. */ });
    // The keyboard is in the dialog from the start: Tab goes to its first row, not to the controls behind it.
    dialog.focus({ preventScroll: true });
  });
  // The chosen font stays in the list on a computer that no longer has it.
  const families = $derived(playerPreferences.subtitleFont && !fonts.includes(playerPreferences.subtitleFont) ? [playerPreferences.subtitleFont, ...fonts] : fonts);
  const remember = () => rememberPlayerPreferences();
  /** A typed list is kept as its language codes; what is no code is dropped when the field is left. */
  function languages(key: 'subtitleLanguages' | 'audioLanguages', field: HTMLInputElement) {
    playerPreferences[key] = languageCodes(field.value).join(',');
    field.value = playerPreferences[key];
    remember();
  }
  function scale(field: HTMLInputElement) {
    const value = Number(field.value);
    if (Number.isFinite(value)) player.set('sub-scale', Math.min(10, Math.max(.1, value)));
    else field.value = String(player.subtitleScale);
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="shade" onclick={event => { if (event.target === event.currentTarget) onclose(); }}>
  <div class="preferences" role="dialog" aria-modal="true" aria-label="Preferences" tabindex="-1" bind:this={dialog}>
    <header><h2>Preferences</h2><button type="button" aria-label="Close" onclick={onclose}>×</button></header>
    <div class="groups">
      {#if engine === 'mpv'}
        <section>
          <label><span>Seek Bar Thumbnail</span><input type="checkbox" role="switch" bind:checked={playerPreferences.thumbnails} onchange={remember} /></label>
          <label><span>Normalize Volume</span><input type="checkbox" role="switch" bind:checked={playerPreferences.normalize} onchange={remember} /></label>
          <label><span>Hardware Acceleration<small>Use GPU for video decoding when available</small></span>
            <input type="checkbox" role="switch" bind:checked={playerPreferences.hardware} onchange={remember} /></label>
        </section>
      {/if}
      <section>
        <div class="row"><span>Subtitle Color</span>
          <span class="pair">
            {#if playerPreferences.subtitleColor !== DEFAULT_VIDEO_PREFERENCES.subtitleColor}
              <button type="button" onclick={() => { playerPreferences.subtitleColor = DEFAULT_VIDEO_PREFERENCES.subtitleColor; remember(); }}>Reset</button>
            {/if}
            <input type="color" aria-label="Subtitle Color" bind:value={playerPreferences.subtitleColor} onchange={remember} />
          </span></div>
        <div class="row"><span>Subtitle Background</span>
          <span class="pair">
            {#if playerPreferences.subtitleBackground}<input type="color" aria-label="Subtitle Background Color" bind:value={playerPreferences.subtitleBackgroundColor} onchange={remember} />{/if}
            <input type="checkbox" role="switch" aria-label="Subtitle Background" bind:checked={playerPreferences.subtitleBackground} onchange={remember} />
          </span></div>
        <label><span>Subtitle Font</span>
          <select aria-label="Subtitle Font" bind:value={playerPreferences.subtitleFont} onchange={remember}>
            <option value="">Default</option>
            {#each families as family (family)}<option value={family}>{family}</option>{/each}
          </select></label>
        <label><span>Subtitle Scale</span>
          <input type="number" aria-label="Subtitle Scale" min="0.1" max="10" step="0.1" value={Number(player.subtitleScale.toFixed(2))} onchange={event => scale(event.currentTarget)} /></label>
      </section>
      <section>
        <label><span>Primary Click</span>
          <select aria-label="Primary Click" bind:value={playerPreferences.primaryClick} onchange={remember}>
            {#each PRIMARY_CLICKS as click (click.value)}<option value={click.value}>{click.label}</option>{/each}
          </select></label>
        <label><span>Secondary Click</span>
          <select aria-label="Secondary Click" bind:value={playerPreferences.secondaryClick} onchange={remember}>
            {#each SECONDARY_CLICKS as click (click.value)}<option value={click.value}>{click.label}</option>{/each}
          </select></label>
      </section>
      <section>
        <label><span>Preferred Subtitle Languages<small>Example: ko,en. Empty: the application's language</small></span>
          <input type="text" aria-label="Preferred Subtitle Languages" spellcheck="false" autocomplete="off" value={playerPreferences.subtitleLanguages}
            onchange={event => languages('subtitleLanguages', event.currentTarget)} /></label>
        {#if engine === 'mpv'}
          <label><span>Preferred Audio Languages<small>Example: ko,en. Empty: the file's own choice</small></span>
            <input type="text" aria-label="Preferred Audio Languages" spellcheck="false" autocomplete="off" value={playerPreferences.audioLanguages}
              onchange={event => languages('audioLanguages', event.currentTarget)} /></label>
        {/if}
      </section>
    </div>
  </div>
</div>

<style>
  .shade { position: absolute; inset: 0; z-index: 8; display: grid; place-items: center; padding: 24px; background: rgba(0, 0, 0, .4); }
  .preferences:focus { outline: none; }
  .preferences { display: flex; flex-direction: column; width: min(520px, 100%); max-height: 100%; color: var(--app-text); border: 1px solid var(--app-strong-border, var(--app-border));
    border-radius: 10px; background: var(--app-surface, var(--app-canvas)); box-shadow: 0 12px 40px rgba(0, 0, 0, .35); }
  header { display: flex; align-items: center; justify-content: space-between; padding: 10px 10px 10px 16px; border-bottom: 1px solid var(--app-border); }
  h2 { margin: 0; font-size: 14px; }
  header button { width: 28px; height: 28px; color: inherit; border: 0; border-radius: 6px; background: transparent; font-size: 18px; cursor: pointer; }
  header button:hover { background: var(--app-hover); }
  .groups { display: flex; flex-direction: column; gap: 12px; padding: 12px 16px 16px; overflow-y: auto; }
  section { display: flex; flex-direction: column; border: 1px solid var(--app-border); border-radius: 8px; }
  label, .row { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 40px; padding: 4px 12px; }
  section > :not(:first-child) { border-top: 1px solid var(--app-border); }
  label > span:first-child, .row > span:first-child { display: flex; flex-direction: column; min-width: 0; }
  small { font-size: 11px; opacity: .7; }
  .pair { display: flex; align-items: center; gap: 8px; }
  select, input[type="text"], input[type="number"] { min-width: 0; height: 28px; padding: 0 8px; color: inherit; border: 1px solid var(--app-border); border-radius: 6px; background: var(--app-canvas); font: inherit; }
  select { max-width: 240px; }
  input[type="text"] { width: 160px; }
  input[type="number"] { width: 72px; }
  input[type="color"] { width: 36px; height: 26px; padding: 0; border: 1px solid var(--app-border); border-radius: 6px; background: transparent; cursor: pointer; }
  .pair button { height: 26px; padding: 0 8px; color: inherit; border: 1px solid var(--app-border); border-radius: 6px; background: transparent; font: inherit; cursor: pointer; }
  .pair button:hover { background: var(--app-hover); }
  /* A switch as the desktop draws one: a track with a knob that sits on the side that is on. */
  input[role="switch"] { appearance: none; flex: none; position: relative; width: 40px; height: 22px; margin: 0; border-radius: 11px; background: color-mix(in srgb, var(--app-text) 22%, transparent); cursor: pointer; transition: background .12s; }
  input[role="switch"]::after { content: ''; position: absolute; top: 2px; left: 2px; width: 18px; height: 18px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(0, 0, 0, .3); transition: transform .12s; }
  input[role="switch"]:checked { background: var(--app-accent, #3584e4); }
  input[role="switch"]:checked::after { transform: translateX(18px); }
  :is(select, input, button):focus-visible { outline: 2px solid var(--app-accent, #3584e4); outline-offset: 1px; }
</style>
