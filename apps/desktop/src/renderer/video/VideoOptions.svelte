<script lang="ts">
  import { ASPECTS, ELEMENT_OPTIONS, NUMBER_OPTIONS, optionText, stepOption, type NumberOption } from '../../core/video/video-options';
  import VideoIcon from './VideoIcon.svelte';
  import type { VideoPlayer } from './video-player.svelte';

  /** The options popover, row for row Cine's (vendor/cine/src/options.blp): a reset arrow, the name, the control. */
  let { player }: { player: VideoPlayer } = $props();
  const numbers = $derived(NUMBER_OPTIONS.filter(option => player.abilities.picture || ELEMENT_OPTIONS.has(option.property)));
  const shape = (ratio: number | null) => ASPECTS.findIndex(aspect => aspect.ratio === ratio);
  const chosen = (event: Event) => ASPECTS[Number((event.currentTarget as HTMLSelectElement).value)]?.ratio ?? null;

  function typed(option: NumberOption, event: Event) {
    const input = event.currentTarget as HTMLInputElement, value = Number(input.value);
    if (input.value.trim() && Number.isFinite(value)) player.setNumber(option, Math.min(option.max, Math.max(option.min, value)));
    input.value = optionText(option, player.numbers[option.property]);
  }
</script>

{#snippet reset(label: string, changed: boolean, action: () => void)}
  <button type="button" class="reset" aria-label={`Reset ${label}`} title={`Reset ${label}`} disabled={!changed} onclick={action}><VideoIcon name="reset" /></button>
{/snippet}

<div class="video-options" role="dialog" aria-label="Options">
  <button type="button" class="reset-all" disabled={!player.optionsChanged} onclick={() => player.resetOptions()}>Reset All</button>
  {#if player.abilities.picture}
    <div class="row">
      {@render reset('Aspect Ratio', player.aspect !== null, () => player.setAspect(null))}
      <span class="name">Aspect Ratio</span>
      <select aria-label="Aspect Ratio" value={Math.max(0, shape(player.aspect))} onchange={event => player.setAspect(chosen(event))}>
        {#each ASPECTS as aspect, index (aspect.label)}<option value={index}>{aspect.label}</option>{/each}
      </select>
    </div>
    <div class="row">
      {@render reset('Crop', player.crop !== null, () => player.setCrop(null))}
      <span class="name">Crop</span>
      <select aria-label="Crop" value={Math.max(0, shape(player.crop))} onchange={event => player.setCrop(chosen(event))}>
        {#each ASPECTS as aspect, index (aspect.label)}<option value={index}>{index ? aspect.label : 'None'}</option>{/each}
      </select>
    </div>
    <div class="row">
      {@render reset('Rotation', player.rotation !== 0, () => player.set('video-rotate', 0))}
      <span class="name">Rotate</span>
      <span class="pair">
        <button type="button" aria-label="Rotate Left" title="Rotate Left" onclick={() => player.rotate(-1)}><VideoIcon name="rotate-left" /></button>
        <button type="button" aria-label="Rotate Right" title="Rotate Right" onclick={() => player.rotate(1)}><VideoIcon name="rotate-right" /></button>
      </span>
    </div>
    <div class="row">
      {@render reset('Flip', player.flippedAcross || player.flippedDown, () => { if (player.flippedAcross) player.flip('hflip'); if (player.flippedDown) player.flip('vflip'); })}
      <span class="name">Flip</span>
      <span class="pair">
        <button type="button" aria-label="Flip Horizontally" title="Flip Horizontally" aria-pressed={player.flippedAcross} onclick={() => player.flip('hflip')}><VideoIcon name="flip-horizontal" /></button>
        <button type="button" aria-label="Flip Vertically" title="Flip Vertically" aria-pressed={player.flippedDown} onclick={() => player.flip('vflip')}><VideoIcon name="flip-vertical" /></button>
      </span>
    </div>
  {/if}
  {#each numbers as option (option.id)}
    {@const value = player.numbers[option.property]}
    <div class="row">
      {@render reset(option.label, value !== option.initial, () => player.setNumber(option, option.initial))}
      <span class="name">{option.label}</span>
      <span class="spin">
        <input type="text" inputmode="decimal" aria-label={option.label} value={optionText(option, value)} onchange={event => typed(option, event)}
          onkeydown={event => { if (event.key === 'Enter') (event.currentTarget as HTMLInputElement).blur(); }} />
        <button type="button" aria-label={`Decrease ${option.label}`} disabled={value <= option.min} onclick={() => player.setNumber(option, stepOption(option, value, -1))}>−</button>
        <button type="button" aria-label={`Increase ${option.label}`} disabled={value >= option.max} onclick={() => player.setNumber(option, stepOption(option, value, 1))}>+</button>
      </span>
    </div>
  {/each}
</div>

<style>
  .video-options { display: flex; flex-direction: column; gap: 4px; width: 300px; max-height: min(70vh, 100%); overflow-y: auto; }
  .reset-all { align-self: stretch; margin-bottom: 4px; padding: 6px 12px; color: inherit; border: 0; border-radius: 6px; background: color-mix(in srgb, currentColor 10%, transparent); font: inherit; font-weight: 600; cursor: pointer; }
  .reset-all:hover:not(:disabled) { background: color-mix(in srgb, currentColor 16%, transparent); }
  .reset-all:disabled { opacity: .45; cursor: default; }
  .row { display: flex; align-items: center; gap: 6px; min-height: 34px; }
  .name { flex: 1; min-width: 0; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  button.reset, .pair button { display: grid; place-items: center; width: 30px; height: 30px; padding: 0; color: inherit; border: 0; border-radius: 50%; background: transparent; cursor: pointer; }
  button.reset:disabled { opacity: .4; cursor: default; }
  button.reset:hover:not(:disabled), .pair button:hover { background: color-mix(in srgb, currentColor 14%, transparent); }
  .pair { display: flex; gap: 4px; }
  .pair button { border-radius: 6px; background: color-mix(in srgb, currentColor 8%, transparent); }
  .pair button[aria-pressed="true"] { background: color-mix(in srgb, var(--app-accent) 30%, transparent); }
  select { min-width: 104px; padding: 5px 8px; color: inherit; border: 1px solid var(--app-border); border-radius: 6px; background: var(--app-surface); font: inherit; }
  .spin { display: flex; align-items: center; border-radius: 6px; background: color-mix(in srgb, currentColor 8%, transparent); }
  .spin input { width: 56px; padding: 5px 4px 5px 8px; color: inherit; border: 0; background: transparent; font: inherit; font-weight: 600; font-variant-numeric: tabular-nums; text-align: right; outline: none; }
  .spin button { width: 28px; height: 30px; padding: 0; color: inherit; border: 0; background: transparent; font: inherit; font-size: 15px; cursor: pointer; }
  .spin button:last-child { border-radius: 0 6px 6px 0; }
  .spin button:hover:not(:disabled) { background: color-mix(in srgb, currentColor 12%, transparent); }
  .spin button:disabled { opacity: .35; cursor: default; }
  .spin:focus-within { outline: 2px solid var(--app-accent); outline-offset: -1px; }
</style>
