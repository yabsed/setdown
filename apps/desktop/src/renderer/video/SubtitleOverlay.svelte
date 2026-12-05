<script lang="ts">
  import type { CueSpan } from '../../core/video/subtitle/cue-markup';

  /**
   * Subtitles for the <video> element, which gets none from Chromium for a file beside the video. The look is the
   * one mpv is given (core/video/video-preferences.ts): bold, the chosen colour and font, Cine's dark edge or a box
   * of the chosen colour, sized to the picture.
   */
  let { lines, scale, position, height, colour, font, box }: { lines: CueSpan[][]; scale: number; position: number; height: number;
    /** The settings of the Preferences dialog: the text's colour, its font family ('' for the default), the colour of a box behind it or null for an edge. */
    colour: string; font: string; box: string | null } = $props();
  // mpv's subtitle size is 38 units of a picture 720 high (its `sub-font-size` default); the edge is `sub-border-size` 2.
  const size = $derived(Math.max(10, height * 38 / 720 * scale));
</script>

{#if lines.length}
  <div class="subtitles" class:boxed={box !== null} aria-live="off" style:color={colour} style:font-family={font ? `"${font.replace(/["\\]/g, '')}", sans-serif` : undefined}
    style:--box={box ? `${box}97` : undefined} style:font-size={`${size}px`} style:bottom={`${Math.max(0, 100 - position) + 3}%`} style:--edge={`${Math.max(1, size / 19)}px`}>
    {#each lines as line, index (index)}
      <div>{#each line as span, at (at)}<span style:font-weight={span.bold ? 800 : undefined} style:font-style={span.italic ? 'italic' : undefined}
        style:text-decoration={span.underline ? 'underline' : undefined} style:color={span.color ?? undefined}>{span.text}</span>{/each}</div>
    {/each}
  </div>
{/if}

<style>
  .subtitles { position: absolute; right: 4%; left: 4%; z-index: 1; color: #ebebeb; font-family: sans-serif; font-weight: 700; line-height: 1.25; text-align: center;
    white-space: pre-wrap; pointer-events: none; paint-order: stroke fill; -webkit-text-stroke: calc(var(--edge) * 2) #000000b6; }
  /* Cine's "Subtitle Background": a box of the chosen colour behind each line instead of an edge around each letter. */
  .subtitles.boxed { -webkit-text-stroke: 0; }
  .subtitles.boxed > div > span { padding: .08em .3em; background: var(--box); box-decoration-break: clone; -webkit-box-decoration-break: clone; }
</style>
