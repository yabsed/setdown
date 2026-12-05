<script lang="ts">
  import { VIDEO_ICONS, type VideoIconName, type VideoIconPath } from './video-icons';

  let { name, size = 16 }: { name: VideoIconName; size?: number } = $props();
  const paths = $derived<readonly VideoIconPath[]>(VIDEO_ICONS[name]);
</script>

<svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false">
  {#each paths as path, index (index)}
    <path d={path.d} fill={path.fill ? 'currentColor' : 'none'} stroke={path.stroke ? 'currentColor' : 'none'} stroke-width={path.stroke}
      stroke-linecap={path.cap ?? 'round'} stroke-linejoin="round" opacity={path.opacity} />
  {/each}
</svg>

<style>
  svg { display: block; flex: none; overflow: visible; }
</style>
