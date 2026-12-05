<script lang="ts">
  import { formatRemaining, formatTime } from '../../core/video/video-time';
  import { trackLabel, type VideoTrack } from '../../core/video/video-tracks';
  import VideoIcon from './VideoIcon.svelte';
  import VideoOptions from './VideoOptions.svelte';
  import type { VideoIconName } from './video-icons';
  import type { VideoPlayer, VideoPopup } from './video-player.svelte';
  import { playerPreferences } from './video-state.svelte';

  /**
   * The controls over the bottom of the picture, in Cine's order (vendor/cine/src/window.blp:152-440): Previous,
   * Play, Next, Volume, Subtitles, Audio, Chapters on the left; A-B loop, Loop, Options and Full Screen on the
   * right; under them the position slider with the time. Cine's Shuffle and Playlist buttons are not here: a tab
   * holds one file.
   */
  let { player, popup = $bindable(null), fullscreen, previous, next, remaining, onprevious, onnext, onfullscreen, onadd, onremaining }: {
    player: VideoPlayer; popup: VideoPopup; fullscreen: boolean; previous: boolean; next: boolean; remaining: boolean;
    onprevious(): void; onnext(): void; onfullscreen(): void; onadd(kind: 'sub' | 'audio'): void; onremaining(): void;
  } = $props();
  const locale = navigator.language;
  /** The slider's thumb is this wide: its centre travels that much less than the track is long. */
  const THUMB = 16;

  // Cine's steps (window.py:1086-1099).
  const volumeIcon = $derived<VideoIconName>(player.mute || player.volume === 0 ? 'volume-mute' : player.volume < 33 ? 'volume-low'
    : player.volume < 66 ? 'volume-mid' : player.volume <= 100.5 ? 'volume-max' : 'volume-overamp');
  let dragging = $state(false), dragged = $state(0), resume = false;
  let hover = $state<{ x: number; time: number } | null>(null);
  const shown = $derived(dragging ? dragged : Math.min(player.position, player.duration || player.position));
  const share = (time: number) => player.duration > 0 ? Math.min(1, Math.max(0, time / player.duration)) : 0;
  const along = (time: number) => `calc(${THUMB / 2}px + (100% - ${THUMB}px) * ${share(time)})`;
  const hoverChapter = $derived(hover ? player.chapters.filter(chapter => chapter.time <= hover!.time + .001).at(-1)?.title ?? '' : '');

  const toggle = (name: Exclude<VideoPopup, null>) => { popup = popup === name ? null : name; };
  // Cine's slider (window.py:1289-1310): playback waits while the thumb is held, and every position it passes is shown.
  function press() {
    if (!player.ready) return;
    dragging = true; dragged = player.position; resume = !player.paused;
    if (resume) player.set('pause', true);
  }
  function release() {
    if (!dragging) return;
    dragging = false;
    if (resume) player.set('pause', false);
    resume = false;
  }
  function slide(event: Event) {
    const value = Number((event.currentTarget as HTMLInputElement).value);
    dragged = value;
    player.seek(value);
  }
  function point(event: PointerEvent) {
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    if (!(player.duration > 0) || box.width <= THUMB) { hover = null; return; }
    const portion = Math.min(1, Math.max(0, (event.clientX - box.left - THUMB / 2) / (box.width - THUMB)));
    hover = { x: event.clientX - box.left, time: portion * player.duration };
    seekWidth = box.width;
    if (thumbnails) picture(hover.time);
  }

  // Cine's "Seek Bar Thumbnail" (window.py:1011-1058): the picture at the place under the pointer, over the time.
  const thumbnails = $derived(playerPreferences.thumbnails && player.abilities.thumbnails && player.hasPicture);
  let thumbnail = $state<HTMLCanvasElement | null>(null), seekWidth = $state(0);
  let asked: number | null = null, asking = 0;
  /** A pointer reports more places than there are pictures drawn: the last place of each drawn picture is asked for. */
  function picture(time: number) {
    asked = time;
    asking ||= requestAnimationFrame(() => { asking = 0; if (asked !== null) player.engine?.preview(asked); asked = null; });
  }
  $effect(() => { const engine = player.engine, canvas = thumbnail; engine?.previewOn(canvas); return () => engine?.previewOn(null); });
  // Another file in this tab: the picture of the last one is not shown for it.
  $effect(() => { if (!player.ready && thumbnail) thumbnail.hidden = true; });
  /** The tip stays inside the bar: half of it would leave the player near either end (Cine: `_move_time_tooltip`). */
  function within(node: HTMLElement, x: number) {
    const place = (at: number) => {
      const half = node.offsetWidth / 2;
      node.style.left = `${seekWidth > half * 2 ? Math.min(seekWidth - half, Math.max(half, at)) : seekWidth / 2}px`;
    };
    place(x);
    // The picture changes the tip's width when it first arrives.
    const observer = new ResizeObserver(() => place(x));
    observer.observe(node);
    return { update(next: number) { x = next; place(next); }, destroy() { observer.disconnect(); } };
  }
  function choose(kind: 'sid' | 'aid', id: number | null) { player.choose(kind, id); popup = null; }
</script>

{#snippet tracks(kind: 'sid' | 'aid', list: VideoTrack[], selected: number | null, add: string)}
  <div class="video-popover video-menu" role="menu">
    {#if player.abilities.addTracks}
      <button type="button" role="menuitem" class="first" onclick={() => { popup = null; onadd(kind === 'sid' ? 'sub' : 'audio'); }}>{add}</button>
    {/if}
    <button type="button" role="menuitemradio" aria-checked={selected === null} onclick={() => choose(kind, null)}><span class="mark"></span>None</button>
    {#each list as track (track.id)}
      <button type="button" role="menuitemradio" aria-checked={selected === track.id} onclick={() => choose(kind, track.id)}><span class="mark"></span>{trackLabel(track, locale)}</button>
    {/each}
  </div>
{/snippet}

<div class="video-controls" role="toolbar" aria-label="Video controls" data-video-controls>
  <div class="buttons">
    <button type="button" aria-label="Previous" title="Previous" disabled={!previous} onclick={onprevious}><VideoIcon name="previous" /></button>
    <button type="button" aria-label={player.paused ? 'Play' : 'Pause'} title="Play/Pause" disabled={!player.ready} data-video-play onclick={() => player.toggle()}>
      <VideoIcon name={player.paused ? 'play' : 'pause'} /></button>
    <button type="button" aria-label="Next" title="Next" disabled={!next} onclick={onnext}><VideoIcon name="next" /></button>
    <span class="anchor">
      <button type="button" aria-label="Volume" title="Volume" aria-haspopup="dialog" aria-expanded={popup === 'volume'} onclick={() => toggle('volume')}><VideoIcon name={volumeIcon} /></button>
      {#if popup === 'volume'}
        <div class="video-popover volume" role="dialog" aria-label="Volume">
          <button type="button" class="round" aria-label="Mute/Unmute" title="Mute/Unmute" aria-pressed={player.mute} onclick={() => player.toggleMute()}><VideoIcon name="volume-mute" /></button>
          <input type="range" aria-label="Volume" min="0" max={player.abilities.volumeMax} step="1" value={Math.min(player.volume, player.abilities.volumeMax)}
            style:--fill={`${Math.min(100, player.volume / player.abilities.volumeMax * 100)}%`} oninput={event => player.setVolume(Number(event.currentTarget.value))} />
        </div>
      {/if}
    </span>
    <span class="anchor">
      <button type="button" aria-label="Subtitles" title="Subtitles" aria-haspopup="menu" aria-expanded={popup === 'subtitles'} disabled={!player.ready} onclick={() => toggle('subtitles')}>
        <VideoIcon name={player.subtitle === null || !player.subtitlesShown ? 'subtitles-off' : 'subtitles'} /></button>
      {#if popup === 'subtitles'}{@render tracks('sid', player.subtitles, player.subtitle, 'Add Subtitle Track')}{/if}
    </span>
    {#if player.abilities.audioTracks}
      <span class="anchor">
        <button type="button" aria-label="Audio" title="Audio" aria-haspopup="menu" aria-expanded={popup === 'audio'} disabled={!player.ready} onclick={() => toggle('audio')}>
          <VideoIcon name={player.audio === null ? 'audio-off' : 'audio'} /></button>
        {#if popup === 'audio'}{@render tracks('aid', player.audios, player.audio, 'Add Audio Track')}{/if}
      </span>
    {/if}
    {#if player.chapters.length}
      <span class="anchor">
        <button type="button" aria-label="Chapters" title="Chapters" aria-haspopup="menu" aria-expanded={popup === 'chapters'} onclick={() => toggle('chapters')}><VideoIcon name="chapters" /></button>
        {#if popup === 'chapters'}
          <div class="video-popover video-menu" role="menu">
            {#each player.chapters as chapter, index (index)}
              <button type="button" role="menuitemradio" aria-checked={player.chapter === index} onclick={() => { player.goToChapter(index); popup = null; }}>
                <span class="mark"></span><span class="grow">{chapter.title}</span><span class="when">{formatTime(chapter.time)}</span></button>
            {/each}
          </div>
        {/if}
      </span>
    {/if}
    <span class="spread"></span>
    <button type="button" class:a-loop={player.loopOpen} aria-label="Set/Clear A-B Loop Points" title="Set/Clear A-B Loop Points" aria-pressed={player.loopA !== null && player.loopB !== null}
      disabled={!player.ready} onclick={() => player.cycleLoopPoints()}><VideoIcon name="ab-loop" /></button>
    <button type="button" aria-label="Loop" title={player.loop ? 'Loop File' : 'Loop'} aria-pressed={player.loop} onclick={() => player.toggleLoop()}><VideoIcon name={player.loop ? 'loop-file' : 'loop'} /></button>
    <span class="anchor end">
      <button type="button" aria-label="Options" title="Options" aria-haspopup="dialog" aria-expanded={popup === 'options'} disabled={!player.ready} onclick={() => toggle('options')}><VideoIcon name="options" /></button>
      {#if popup === 'options'}<div class="video-popover"><VideoOptions {player} /></div>{/if}
    </span>
    <button type="button" aria-label={fullscreen ? 'Exit Fullscreen' : 'Fullscreen'} title={fullscreen ? 'Exit Fullscreen' : 'Fullscreen'} data-video-fullscreen onclick={onfullscreen}>
      <VideoIcon name={fullscreen ? 'restore' : 'fullscreen'} /></button>
  </div>
  <div class="progress">
    <div class="seek" role="presentation" onpointermove={point} onpointerleave={() => hover = null}>
      <input type="range" aria-label="Position" aria-valuetext={formatTime(shown)} min="0" max={player.duration || 1} step="any" value={shown} disabled={!player.ready || !(player.duration > 0)}
        style:--fill={along(shown)} onpointerdown={press} onpointerup={release} onpointercancel={release} onchange={release} oninput={slide} />
      {#each player.chapters as chapter, index (index)}
        {#if chapter.time > 0 && chapter.time < player.duration}<span class="chapter-mark" style:left={along(chapter.time)}></span>{/if}
      {/each}
      {#if thumbnails}
        <!-- The picture outlives one visit of the pointer: the next visit shows the last one until the new one arrives, as Cine does. -->
        <span class="time-tooltip pictured" hidden={!hover} use:within={hover?.x ?? 0}>
          <canvas hidden bind:this={thumbnail} data-video-thumbnail="0"></canvas>
          {#if hoverChapter}<span>{hoverChapter}</span>{/if}{hover ? formatTime(hover.time) : ''}</span>
      {:else if hover}
        <span class="time-tooltip" style:left={`${hover.x}px`}>{#if hoverChapter}<span>{hoverChapter}</span>{/if}{formatTime(hover.time)}</span>
      {/if}
    </div>
    <button type="button" class="elapsed" title="Toggle Elapsed/Remaining" aria-label="Toggle Elapsed/Remaining" data-video-time onclick={onremaining}>
      {remaining && player.duration > 0 ? formatRemaining(shown, player.duration) : formatTime(shown)}</button>
    <span class="separator"></span>
    <span class="total" data-video-duration>{formatTime(player.duration)}</span>
  </div>
</div>

<style>
  /* Cine's `.osd.controls` (vendor/cine/src/style.css): white on the picture, a shadow under every glyph, a dark fade behind. */
  .video-controls { position: absolute; right: 0; bottom: 0; left: 0; z-index: 3; display: flex; flex-direction: column; padding-top: 28px; color: #fff;
    text-shadow: 0 1px 6px rgba(0, 0, 0, .6); background: linear-gradient(0deg, rgba(0, 0, 0, var(--video-shade, .43)) 0%, rgba(0, 0, 0, var(--video-shade-middle, .24)) 45%, rgba(0, 0, 0, 0) 100%); }
  .buttons { display: flex; flex-wrap: wrap-reverse; align-items: center; gap: 5px 4px; margin: 0 13px; }
  .spread { flex: 1; }
  .anchor { position: relative; display: flex; }
  .buttons > button, .anchor > button, .round { display: grid; place-items: center; width: 34px; height: 34px; padding: 0; color: inherit; border: 0; border-radius: 50%;
    background: transparent; cursor: pointer; }
  .buttons > button :global(svg), .anchor > button :global(svg) { filter: drop-shadow(0 1px 3px rgba(0, 0, 0, .6)); }
  .buttons > button:hover:not(:disabled), .anchor > button:hover:not(:disabled), .anchor > button[aria-expanded="true"] { background: rgb(255 255 255 / .2); }
  .buttons > button:active:not(:disabled), .anchor > button:active:not(:disabled) { background: rgb(255 255 255 / .3); }
  .video-controls button:focus-visible, .video-controls input:focus-visible { outline: 2px solid #fff; outline-offset: 1px; }
  .buttons > button:disabled, .anchor > button:disabled { opacity: .5; cursor: default; }
  .buttons > button[aria-pressed="true"] { background: radial-gradient(closest-side, transparent, rgb(255 255 255 / .2), rgb(255 255 255 / .5));
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .25), 0 1px 2px rgba(0, 0, 0, .4); transition: background .25s ease-out; }
  .buttons > button.a-loop { color: color-mix(in srgb, var(--app-accent) 55%, #fff); background: color-mix(in srgb, var(--app-accent) 25%, transparent);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, currentColor 50%, transparent), 0 1px 2px rgba(0, 0, 0, .4); }

  .progress { display: flex; align-items: center; height: 37px; margin: 0 20px 5px 3px; }
  .seek { position: relative; flex: 1; display: flex; align-items: center; min-width: 0; margin: 0 3px 0 8px; }
  input[type="range"] { flex: 1; min-width: 0; height: 22px; margin: 0; background: transparent; cursor: pointer; appearance: none; -webkit-appearance: none; }
  input[type="range"]::-webkit-slider-runnable-track { height: 4px; border-radius: 99px;
    background: linear-gradient(to right, var(--range-fill, #fff) var(--fill, 0%), var(--range-trough, rgba(255, 255, 255, .3)) var(--fill, 0%)); }
  input[type="range"]::-webkit-slider-thumb { width: 16px; height: 16px; margin-top: -6px; border-radius: 50%; background: var(--range-fill, #fff);
    box-shadow: 0 1px 3px rgba(0, 0, 0, .45); transform: scale(.9); appearance: none; -webkit-appearance: none; }
  input[type="range"]:disabled { cursor: default; opacity: .6; }
  .chapter-mark { position: absolute; top: calc(50% + 6px); width: 0; height: 2px; border: 1px solid #fff; border-radius: 99px; box-shadow: 1px 1px 1px rgba(0, 0, 0, .33);
    transform: translateX(-1px); pointer-events: none; }
  .time-tooltip { position: absolute; bottom: 26px; display: flex; flex-direction: column; align-items: center; padding: 7px 10px; color: var(--app-text); border: 1px solid var(--app-border);
    border-radius: 8px; background: var(--app-surface); box-shadow: 0 1px 4px rgba(0, 0, 0, .33); font-variant-numeric: tabular-nums; line-height: 18px; text-shadow: none; white-space: nowrap;
    transform: translateX(-50%); pointer-events: none; }
  .time-tooltip > span { max-width: 260px; overflow: hidden; font-weight: 600; text-overflow: ellipsis; }
  .time-tooltip[hidden] { display: none; }
  .time-tooltip.pictured { padding: 6px 6px 4px; }
  .time-tooltip > canvas { display: block; margin-bottom: 4px; border-radius: 4px; background: #000; }
  .time-tooltip > canvas[hidden] { display: none; }
  .elapsed, .total { font: inherit; font-weight: 700; font-variant-numeric: tabular-nums; }
  .elapsed { min-width: 5ch; min-height: 26px; padding: 0 8px; color: inherit; border: 0; border-radius: 99px; background: transparent; text-shadow: inherit; cursor: pointer; }
  .elapsed:hover { background: rgb(255 255 255 / .2); }
  .separator { flex: none; width: 2px; height: 16px; margin: 0 10px 0 3px; border-radius: 2px; background: #ddd; opacity: .4; }

  /* Menus and popovers stand on the application's own surface colours, like its other popovers. */
  .video-popover { position: absolute; bottom: calc(100% + 8px); left: 0; z-index: 6; padding: 6px; color: var(--app-text); border: 1px solid var(--app-strong-border, var(--app-border));
    border-radius: 10px; background: var(--app-surface); box-shadow: 0 6px 24px rgba(0, 0, 0, .32); text-shadow: none; --range-fill: var(--app-text);
    --range-trough: color-mix(in srgb, var(--app-text) 30%, transparent); }
  .anchor.end > .video-popover { right: 0; left: auto; }
  .video-popover :global(svg) { filter: none; }
  .volume { display: flex; align-items: center; gap: 4px; }
  .volume input { width: 180px; flex: none; }
  .round:hover { background: color-mix(in srgb, currentColor 14%, transparent); }
  .round[aria-pressed="true"] { background: color-mix(in srgb, currentColor 22%, transparent); }
  .video-menu { display: flex; flex-direction: column; min-width: 200px; max-width: 360px; max-height: min(60vh, 420px); overflow-y: auto; }
  .video-menu > button { display: flex; align-items: center; gap: 8px; padding: 6px 10px; color: inherit; border: 0; border-radius: 6px; background: transparent; font: inherit; text-align: left; cursor: pointer; }
  .video-menu > button:hover, .video-menu > button:focus-visible { background: var(--app-hover); outline: none; }
  .video-menu > button.first { font-weight: 700; }
  .video-menu .mark { flex: none; width: 8px; height: 8px; border-radius: 50%; }
  .video-menu > button[aria-checked="true"] .mark { background: currentColor; }
  .video-menu .grow { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .video-menu .when { color: var(--app-muted-text, inherit); font-variant-numeric: tabular-nums; opacity: .75; }
</style>
