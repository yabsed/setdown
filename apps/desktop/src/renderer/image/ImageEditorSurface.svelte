<script lang="ts">
  import { onMount, untrack, flushSync } from 'svelte';
  import { imageSessions, type ImageSession } from './image-edit-sessions';
  import { ImageEditor, BRIGHTNESS_CHOICES, CENSOR_CHOICES, CONTRAST_CHOICES, GRAY_CHOICES, TOOL_GROUPS, TOOL_KEYS, TOOL_TITLES } from './image-editor.svelte';
  import { ASPECT_RATIOS, CROP_GRIDS, CROP_GRID_LABELS, EFFECTS, EFFECT_LABELS, RESIZE_PRESETS, ROTATE_FRAME_LABELS, gridLines, type Bitmap, type Colour } from '../../core/image/image-ops';
  import { recipeKey, type ImageFormat } from '../../core/image/image-recipe';
  import { CRISP_SCALE } from '../../core/image/image-zoom';
  import { readBitmap } from '../../image-runtime/render-image';
  import { errorReason } from '../../core/ui/error-reason';
  import { SELECTION_CURSORS, canSnap } from '../../core/image/image-selection';
  import { ContentZoomInput } from '../../core/wheel-zoom';
  import { TabZoom } from '../editor/tab-zoom';
  import { textZoomFactor } from '../editor/text-zoom';
  import type { ImagePort } from '../ports/desktop-port';

  let { tabId, desktop, session, active, focused, ondone, onfocus }: { tabId: string; desktop: ImagePort; session: ImageSession; active: boolean; focused: boolean; onfocus(): void; ondone(): void } = $props();
  const editor = untrack(() => new ImageEditor(tabId, session));
  let viewport: HTMLDivElement;
  let picture = $state<HTMLDivElement>();
  let viewportWidth = $state(1), viewportHeight = $state(1), zoom = $state<number | 'fit'>('fit');
  let scale = $state(untrack(() => textZoomFactor(tabId)));
  let tabZoom: TabZoom<{ clientX: number; clientY: number } | 'fit'>;
  let pan: { x: number; y: number; left: number; top: number } | undefined;
  let turning: { start: number; angle: number } | undefined, drawing = false, picking = false;
  let detailUrl = $state(''), detailWidth = $state(0), detailPending = $state(false), detailFor = '', dead = false, mounted = $state(false);
  /** The room left around a fitted picture: the viewer's, so the picture stays where it was when editing starts. */
  const MARGIN = 32;
  const size = $derived(editor.shownSize);
  const longest = $derived(Math.max(editor.size.width, editor.size.height));
  /**
   * A large picture is edited on a reduced copy. The picture at its full size is asked for when the screen shows
   * more pixels than the copy has, and whenever the edited picture has become small enough to be worked on whole.
   */
  const whole = $derived(longest <= 2048);
  const detail = $derived(editor.baseScale < 1 && (whole || (!editor.tool && scale > editor.baseScale)));
  /** What Full Image fits into the view: the picture, or while it is being turned the circle its corners move on, so it does not jump. */
  const fitBox = $derived(editor.tool === 'rotate' ? { width: Math.hypot(editor.size.width, editor.size.height), height: Math.hypot(editor.size.width, editor.size.height) } : size);
  const title = $derived(editor.tool ? (editor.page === 'options' ? 'Options' : editor.page === 'align' ? 'Align' : TOOL_TITLES[editor.tool]) : '');

  function fit() {
    zoom = 'fit';
    tabZoom?.change({ percent: Math.min(1, Math.max(1, viewportWidth - MARGIN) / fitBox.width, Math.max(1, viewportHeight - MARGIN) / fitBox.height) * 100 }, 'fit');
  }
  function actual() { zoom = 1; tabZoom.change(0); }
  function step(direction: 1 | -1) { zoom = scale; tabZoom.change(direction); }
  $effect(() => { viewportWidth; viewportHeight; fitBox.width; fitBox.height; if (mounted && active && zoom === 'fit') untrack(fit); });
  // Each tool starts with the whole picture in view, as its view does there (ZoomType.MAXIMIZE_IF_LARGER in the tools' after_activate).
  $effect(() => { if (editor.tool === 'crop' || editor.tool === 'censor' || editor.tool === 'rotate' || editor.tool === 'resize') untrack(fit); });

  // The full picture behind the preview once the zoom asks for more than the preview holds.
  $effect(() => {
    const key = recipeKey(editor.recipe), wanted = detail && active;
    untrack(() => {
      if (detailFor && detailFor !== key) dropDetail();
      if (!wanted || detailFor === key) return;
      detailFor = key; detailPending = true;
      const recipe = editor.recipe, asBase = whole;
      void imageSessions.renderDetail(tabId, { ...recipe, format: asBase || recipe.format !== 'jpeg' ? 'png' : 'jpeg' }).then(async bytes => {
        if (dead || detailFor !== key) return;
        if (asBase) {
          const decoded = await createImageBitmap(new Blob([new Uint8Array(bytes)]));
          try { if (!dead) editor.promote(recipe.ops, readBitmap(decoded)); } finally { decoded.close(); }
          return;
        }
        if (detailUrl) URL.revokeObjectURL(detailUrl);
        detailUrl = URL.createObjectURL(new Blob([new Uint8Array(bytes)]));
      }).catch(cause => { if (!dead && detailFor === key) { editor.error = errorReason(cause); detailFor = ''; } })
        .finally(() => { if (!dead && (detailFor === key || !detailFor)) detailPending = false; });
    });
  });
  function dropDetail() { if (detailUrl) URL.revokeObjectURL(detailUrl); detailUrl = ''; detailWidth = 0; detailFor = ''; detailPending = false; }

  onMount(() => {
    tabZoom = new TabZoom(tabId, desktop, (factor, anchor) => {
      if (anchor && anchor !== 'fit' && picture) {
        const rect = picture.getBoundingClientRect();
        const x = (anchor.clientX - rect.left) / scale, y = (anchor.clientY - rect.top) / scale;
        flushSync(() => { zoom = scale = factor; });
        const next = picture.getBoundingClientRect();
        viewport.scrollLeft += next.left + x * factor - anchor.clientX;
        viewport.scrollTop += next.top + y * factor - anchor.clientY;
      } else {
        scale = factor;
        if (anchor !== 'fit') zoom = factor;
      }
    });
    const observer = new ResizeObserver(() => {
      // clientWidth/clientHeight round fractional CSS pixels and subtract the
      // current scrollbars. Feeding those back into fit sizing can alternate
      // both scrollbars and image size forever at fractional application zoom.
      const bounds = viewport.getBoundingClientRect();
      viewportWidth = bounds.width; viewportHeight = bounds.height;
    });
    observer.observe(viewport);
    mounted = true;
    const input = new ContentZoomInput();
    // The wheel zooms at the pointer, with or without Ctrl, as in the viewer (gThumb's scroll-action, org.gnome.gthumb.viewers.gschema.xml:51).
    const wheel = (event: WheelEvent) => {
      if (!event.isTrusted || event.altKey || event.metaKey || !active) return;
      event.preventDefault(); event.stopPropagation();
      const steps = input.consume(event, performance.now());
      if (steps) tabZoom.change(steps, event);
    };
    viewport.addEventListener('wheel', wheel, { passive: false });
    return () => { dead = true; observer.disconnect(); viewport.removeEventListener('wheel', wheel); tabZoom.dispose(); editor.dispose(); if (detailUrl) URL.revokeObjectURL(detailUrl); };
  });

  /** A point of the screen in the shown picture's pixels. */
  function toPicture(event: { clientX: number; clientY: number }) {
    const box = picture!.getBoundingClientRect();
    return { x: (event.clientX - box.left) / box.width * size.width, y: (event.clientY - box.top) / box.height * size.height, inside: event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom };
  }
  /** The selection rectangle where it is on the screen. */
  function selectionBox() {
    const box = picture!.getBoundingClientRect(), s = editor.selection, k = box.width / size.width;
    return { x: box.left + s.x * k, y: box.top + s.y * k, width: s.width * k, height: s.height * k };
  }
  const centreAngle = (event: PointerEvent) => { const box = picture!.getBoundingClientRect(); return Math.atan2(event.clientY - (box.top + box.height / 2), event.clientX - (box.left + box.width / 2)) * 180 / Math.PI; };
  function down(event: PointerEvent) {
    if (event.button !== 0 || !picture) return;
    const at = { x: event.clientX, y: event.clientY };
    if (editor.selecting) {
      const point = toPicture(event);
      if (!point.inside) return;
      editor.pressSelection(point.x, point.y, at, selectionBox(), size.width / picture.getBoundingClientRect().width);
      if (editor.dragging) viewport.setPointerCapture(event.pointerId);
      return;
    }
    if (editor.tool === 'rotate') {
      viewport.setPointerCapture(event.pointerId);
      if (editor.page === 'align') { drawing = true; editor.rotate.line = { start: [event.clientX, event.clientY], end: [event.clientX, event.clientY] }; }
      else turning = { start: centreAngle(event), angle: editor.rotate.angle };
      return;
    }
    if (editor.tool === 'picker') { const point = toPicture(event); if (point.inside) { picking = true; editor.pick(point.x, point.y); viewport.setPointerCapture(event.pointerId); } return; }
    pan = { x: event.clientX, y: event.clientY, left: viewport.scrollLeft, top: viewport.scrollTop }; viewport.setPointerCapture(event.pointerId);
  }
  function move(event: PointerEvent) {
    if (!picture) return;
    const at = { x: event.clientX, y: event.clientY };
    if (editor.selecting) {
      if (editor.dragging) editor.dragSelection(at, size.width / picture.getBoundingClientRect().width);
      else editor.hoverSelection(at, selectionBox());
    } else if (turning) editor.setAngle(turning.angle + centreAngle(event) - turning.start);
    else if (drawing && editor.rotate.line) editor.rotate.line = { start: editor.rotate.line.start, end: [event.clientX, event.clientY] };
    else if (picking) { const point = toPicture(event); editor.pick(point.x, point.y); }
    else if (pan) { viewport.scrollLeft = pan.left + pan.x - event.clientX; viewport.scrollTop = pan.top + pan.y - event.clientY; }
  }
  function up() { pan = undefined; turning = undefined; drawing = false; picking = false; editor.releaseSelection(); }

  function key(event: KeyboardEvent) {
    if (!active || !focused || event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
    const typing = event.target instanceof Element && !!event.target.closest('input:not([type=range]):not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable="true"]');
    const take = () => { event.preventDefault(); event.stopPropagation(); };
    const control = event.ctrlKey || event.metaKey;
    // gThumb's editor keys (vendor/gthumb/src/Ext/Shortcuts/Shortcuts.vala, IMAGE_EDITOR context): Escape leaves a tool, Ctrl+Return applies it.
    if (event.key === 'Escape' && !control && !event.altKey) { take(); if (editor.tool) editor.back(); else ondone(); return; }
    if (control && event.key === 'Enter' && editor.tool) { take(); editor.apply(); return; }
    if (typing) return;
    if (control && !event.altKey && ['z', 'y'].includes(event.key.toLowerCase())) {
      take();
      if (event.shiftKey || event.key.toLowerCase() === 'y') editor.redo(); else editor.undo();
      return;
    }
    if (control) return;
    if (event.code === 'F4' && !event.altKey && !event.shiftKey) { take(); editor.revert(); return; }
    if (event.altKey) { const tool = TOOL_KEYS[event.code]; if (tool && !event.shiftKey && !editor.tool) { take(); editor.open(tool); } return; }
    if (editor.tool) return;
    if (event.code === 'KeyP') { take(); editor.open('picker'); }
    else if (event.code === 'KeyR' || event.code === 'BracketRight') { take(); editor.transform(event.shiftKey ? 'left' : 'right'); }
    else if (event.code === 'BracketLeft') { take(); editor.transform('left'); }
    else if (event.code === 'KeyM') { take(); editor.transform('horizontal'); }
    else if (event.code === 'KeyL') { take(); editor.transform('vertical'); }
    else if (event.code === 'Equal' || event.code === 'NumpadAdd') { take(); step(1); }
    else if (event.code === 'Minus' || event.code === 'NumpadSubtract') { take(); step(-1); }
    else if (event.code === 'Digit1' || event.code === 'Numpad1') { take(); actual(); }
    else if (event.code === 'KeyX' || event.code === 'Digit0') { take(); fit(); }
  }

  const hex = (colour: Colour) => `#${colour.map(part => part.toString(16).padStart(2, '0')).join('')}`;
  const fromHex = (value: string): Colour => [1, 3, 5].map(at => Number.parseInt(value.slice(at, at + 2), 16) || 0) as Colour;
  /** Draws a small bitmap into its canvas, again when the bitmap is another. */
  function thumb(node: HTMLCanvasElement, bitmap: Bitmap | undefined) {
    const paint = (next: Bitmap | undefined) => {
      if (!next) return;
      node.width = next.width; node.height = next.height;
      node.getContext('2d')!.putImageData(new ImageData(next.data as Uint8ClampedArray<ArrayBuffer>, next.width, next.height), 0, 0);
    };
    paint(bitmap);
    return { update: paint };
  }
  function attachCanvas(node: HTMLCanvasElement) { return { destroy: editor.attach(node) }; }
  async function copy(text: string) { try { await navigator.clipboard.writeText(text); } catch (cause) { editor.error = errorReason(cause); } }
  const number = (event: Event) => Number((event.currentTarget as HTMLInputElement).value);
  /** A value with its sign, and nothing at none: gThumb's "%+d" beside Saturation and Colors (AdjustSaturation.vala:23-26, AdjustColors.vala:138-141). */
  const signed = (value: number) => { const whole = Math.round(value); return whole === 0 ? '' : whole > 0 ? `+${whole}` : String(whole); };
  /** The width of the pixels on show, for whoever checks that 100 % is the picture's own pixels. */
  const shownWidth = $derived(detailUrl && detailWidth ? detailWidth : editor.drawnWidth);
  const grid = $derived(gridLines(editor.crop.grid));
  const choices = $derived(editor.tool === 'contrast' ? CONTRAST_CHOICES : editor.tool === 'brightness' ? BRIGHTNESS_CHOICES : editor.tool === 'grayscale' ? GRAY_CHOICES
    : editor.tool === 'censor' ? CENSOR_CHOICES : editor.tool === 'effects' ? EFFECTS.map(id => ({ id, label: EFFECT_LABELS[id] })) : []);
  const amount = $derived(editor.amount);
  const screenRatio = `${window.screen.width}:${window.screen.height}`;
  const ICONS: Record<string, string> = {
    save: 'M8 2v8M4.5 6.5 8 10l3.5-3.5M3 13.5h10', 'save-as': 'M8 4.5v6M4.5 7 8 10.5 11.5 7M3 13.5h10M5 1.8h.01M8 1.8h.01M11 1.8h.01',
    undo: 'M6 4 3 7l3 3M3 7h6.5a3.5 3.5 0 0 1 0 7H8', redo: 'M10 4l3 3-3 3M13 7H6.5a3.5 3.5 0 0 0 0 7H8',
    contrast: 'M8 2a6 6 0 1 1 0 12 6 6 0 0 1 0-12z', brightness: 'M8 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1',
    saturation: 'M2 5c1.5-1.5 2.5-1.5 4 0s2.5 1.5 4 0 2.5-1.5 4 0M2 8.5c1.5-1.5 2.5-1.5 4 0s2.5 1.5 4 0 2.5-1.5 4 0M2 12c1.5-1.5 2.5-1.5 4 0s2.5 1.5 4 0 2.5-1.5 4 0',
    colors: 'M8 2.2a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2zM4.6 8.4a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2zM11.4 8.4a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2z',
    grayscale: 'M2.5 2.5h11v11h-11z', sharpen: 'M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11z', effects: 'M3 13 10.5 5.5M9 4l3 3M12.5 1.5v2M11.5 2.5h2M4.5 2.5v2M3.5 3.5h2M13 9v2M12 10h2',
    censor: '', picker: 'M10.2 3.2a1.8 1.8 0 0 1 2.6 2.6l-1.6 1.6-2.6-2.6zM9.4 5.6 4 11v2h2l5.4-5.4',
    left: 'M12 3v4a3 3 0 0 1-3 3H4M6.5 7.5 4 10l2.5 2.5', right: 'M4 3v4a3 3 0 0 0 3 3h5M9.5 7.5 12 10l-2.5 2.5',
    horizontal: 'M8 2v12M5.5 5 2.5 8l3 3M10.5 5l3 3-3 3', vertical: 'M2 8h12M5 5.5 8 2.5l3 3M5 10.5l3 3 3-3',
    resize: 'M3 13 13 3M8.5 3H13v4.5M7.5 13H3V8.5', crop: 'M4.5 1.5v10h10M1.5 4.5h10v10', rotate: 'M12.5 8a4.5 4.5 0 1 1-1.6-3.4M11.2 1.8v3h-3',
    back: 'M10 3 5 8l5 5', check: 'M3 8.5 6.5 12 13 4.5', copy: 'M5.5 5.5h7v8h-7zM3.5 10.5v-8h7', next: 'm6 3 5 5-5 5',
  };
  /** The parts of an icon that are filled, not drawn as lines. */
  const FILLS: Record<string, string> = {
    contrast: 'M8 2a6 6 0 0 0 0 12z', grayscale: 'M8 2.5h5.5v11H8z', sharpen: 'M8 6.7a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6z',
    censor: 'M3 3h3.3v3.3H3zM9.7 3H13v3.3H9.7zM6.3 6.3h3.4v3.4H6.3zM3 9.7h3.3V13H3zM9.7 9.7H13V13H9.7z',
  };
</script>

{#snippet icon(name: string)}
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
    {#if ICONS[name]}<path d={ICONS[name]} fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />{/if}
    {#if FILLS[name]}<path d={FILLS[name]} fill="currentColor" />{/if}
  </svg>
{/snippet}
{#snippet slider(label: string, value: number, least: number, most: number, by: number, digits: number, change: (value: number) => void, shown = true, print?: (value: number) => string)}
  <label class="slider"><span class="slider-head">{#if shown}<span>{label}</span>{/if}<span class="reading" aria-hidden="true">{print ? print(value) : value.toFixed(digits)}</span></span>
    <input type="range" aria-label={label} min={least} max={most} step={by} {value} oninput={event => change(number(event))} /></label>
{/snippet}
{#snippet radio(group: string, label: string, checked: boolean, change: () => void, note = '')}
  <label class="row choice"><input type="radio" name={`${tabId}-${group}`} aria-label={label} {checked} onchange={change} /><span>{label}</span>{#if note}<span class="dim">{note}</span>{/if}</label>
{/snippet}
{#snippet toggle(label: string, checked: boolean, change: (on: boolean) => void, disabled = false)}
  <label class="row switch"><span>{label}</span><input type="checkbox" role="switch" {checked} {disabled} onchange={event => change(event.currentTarget.checked)} /></label>
{/snippet}
{#snippet field(label: string, value: number, least: number, most: number, change: (value: number) => void, by = 1, disabled = false)}
  <label class="row"><span>{label}</span><input type="number" aria-label={label} min={least} max={most} step={by} {value} {disabled} onchange={event => change(number(event))} /></label>
{/snippet}
<!-- The shapes a selection or a new size may keep (vendor/gthumb/data/ui/aspect-ratio-group.ui, AspectRatioGroup.vala). -->
{#snippet ratios(group: string, chosen: string, rotated: boolean, custom: string, choose: (id: string) => void, turn: (on: boolean) => void, typed: (text: string) => void)}
  <section class="group"><h4>Aspect Ratio</h4>
    <div class="list">
      {#each ASPECT_RATIOS.slice(0, 4) as item}
        {@render radio(group, item.label, chosen === item.id, () => choose(item.id), item.id === 'screen' ? screenRatio : item.id === 'image' ? `${editor.size.width}:${editor.size.height}` : item.id === 'square' ? '1:1' : '')}
      {/each}
      <label class="row choice"><input type="radio" name={`${tabId}-${group}`} aria-label="Other" checked={!ASPECT_RATIOS.slice(0, 4).some(item => item.id === chosen)} onchange={() => choose(ASPECT_RATIOS[4].id)} /><span>Other</span>
        <select aria-label="Other aspect ratio" value={ASPECT_RATIOS.slice(0, 4).some(item => item.id === chosen) ? ASPECT_RATIOS[4].id : chosen} onchange={event => choose(event.currentTarget.value)}>
          {#each ASPECT_RATIOS.slice(4) as item}<option value={item.id}>{item.label}</option>{/each}<option value="other">Other…</option>
        </select>
        {#if chosen === 'other'}<input type="text" class="ratio" aria-label="Aspect ratio" inputmode="decimal" placeholder="1.500" value={custom} onchange={event => typed(event.currentTarget.value)} />{/if}
      </label>
      {@render toggle('Rotated', rotated, turn, chosen === 'free')}
    </div>
  </section>
{/snippet}

<svelte:window onkeydown={key} />
<div class="image-editor" role="region" aria-label="Image editor" onfocusin={onfocus} onpointerdown={onfocus} data-dirty={editor.dirty} data-rendering={editor.rendering || detailPending} data-tool={editor.tool ?? ''} inert={!active}>
  <div class="body">
    <div class="canvas-area">
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="preview" class:fit={zoom === 'fit'} bind:this={viewport} aria-label="Image edit preview"
        onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={up} onlostpointercapture={up} onpointerleave={() => editor.hoverSelection(null, { x: 0, y: 0, width: 0, height: 0 })}>
        <div class="stage" class:hidden={!editor.ready} style:width={`${size.width * scale + MARGIN}px`} style:height={`${size.height * scale + MARGIN}px`}>
          <div class="picture" bind:this={picture} data-shown-width={shownWidth} class:turning={editor.tool === 'rotate' && editor.page !== 'align'} class:lining={editor.page === 'align'} class:picking={editor.tool === 'picker'}
            style:width={`${size.width * scale}px`} style:height={`${size.height * scale}px`}
            style:background={editor.tool === 'rotate' ? hex(editor.rotate.background) : undefined}
            style:cursor={editor.selecting ? (editor.hovered ? SELECTION_CURSORS[editor.hovered] : 'crosshair') : undefined}>
            <!-- The canvas is the picture: assistive tools are told so, as for an <img>. -->
            <!-- svelte-ignore a11y_no_interactive_element_to_noninteractive_role -->
            <canvas use:attachCanvas role="img" aria-label="Edited preview" class:crisp={editor.baseScale === 1 && scale > CRISP_SCALE}
              style:width={editor.tool === 'rotate' ? `${editor.size.width * scale}px` : '100%'} style:height={editor.tool === 'rotate' ? `${editor.size.height * scale}px` : '100%'}
              style:transform={editor.tool === 'rotate' ? `translate(-50%, -50%) rotate(${editor.turn}deg)` : undefined} class:centred={editor.tool === 'rotate'}></canvas>
            {#if detailUrl && !editor.tool}<img class="detail" src={detailUrl} alt="" draggable="false" onload={event => { detailWidth = (event.currentTarget as HTMLImageElement).naturalWidth; }} />{/if}
            {#if editor.selecting}
              <!-- The rectangle: two white pixels, the rest of the picture darker while cropping, and the guide's lines (ImageSelector.vala:646-838). -->
              <div class="selection" class:shade={editor.tool === 'crop'} style:left={`${editor.selection.x / size.width * 100}%`} style:top={`${editor.selection.y / size.height * 100}%`}
                style:width={`${editor.selection.width / size.width * 100}%`} style:height={`${editor.selection.height / size.height * 100}%`}>
                {#if editor.tool === 'crop'}
                  {#if editor.crop.grid === 'uniform'}<div class="uniform"></div>{/if}
                  {#each grid.faint as share}<i class="line faint" style:left={`${share * 100}%`}></i><i class="line across faint" style:top={`${share * 100}%`}></i>{/each}
                  {#each grid.strong as share}<i class="line" style:left={`${share * 100}%`}></i><i class="line across" style:top={`${share * 100}%`}></i>{/each}
                {/if}
              </div>
            {:else if editor.tool === 'rotate' && editor.page !== 'align'}
              <div class="selection shade" style:left={`${editor.kept.x / size.width * 100}%`} style:top={`${editor.kept.y / size.height * 100}%`}
                style:width={`${editor.kept.width / size.width * 100}%`} style:height={`${editor.kept.height / size.height * 100}%`}></div>
            {:else if editor.tool === 'picker' && editor.picker.colour}
              <div class="picked" style:left={`${(editor.picker.x - .5) / size.width * 100}%`} style:top={`${(editor.picker.y - .5) / size.height * 100}%`}></div>
            {/if}
          </div>
        </div>
        {#if !editor.ready}<p role="status">Preparing preview…</p>{/if}
      </div>
      {#if editor.rotate.line && editor.page === 'align'}
        <svg class="align-line" aria-hidden="true"><line x1={editor.rotate.line.start[0]} y1={editor.rotate.line.start[1]} x2={editor.rotate.line.end[0]} y2={editor.rotate.line.end[1]} /></svg>
      {/if}
      <div class="edit-zoom" role="group" aria-label="Zoom">
        <span class="percent">{Math.round(scale * 100)}%</span>
        <button type="button" aria-label="Zoom out" title="Zoom Out (−)" onclick={() => step(-1)}>−</button>
        <button type="button" aria-label="Zoom in" title="Zoom In (+)" onclick={() => step(1)}>+</button>
        <button type="button" class="text" aria-pressed={zoom === 1} onclick={actual}>100%</button>
        <button type="button" class="text" aria-pressed={zoom === 'fit'} onclick={fit}>Full Image</button>
      </div>
    </div>

    <aside class="palette" aria-label="Image tools">
      {#if !editor.tool}
        <!-- gThumb's edit palette (vendor/gthumb/data/ui/editor-palette.ui): save and history, then the tools by group. -->
        <div class="scroll">
          <div class="quick">
            <button type="button" aria-label={editor.busy ? 'Saving…' : 'Save'} title="Save (Ctrl+S)" disabled={!editor.dirty || editor.busy} onclick={() => editor.save()}>{@render icon('save')}</button>
            <button type="button" aria-label="Save As…" title="Save As… (Ctrl+Shift+S)" disabled={editor.busy} onclick={() => editor.open('save-as')}>{@render icon('save-as')}</button>
            <button type="button" aria-label="Undo" title="Undo (Ctrl+Z)" disabled={!editor.canUndo} onclick={() => editor.undo()}>{@render icon('undo')}</button>
            <button type="button" aria-label="Redo" title="Redo (Ctrl+Shift+Z)" disabled={!editor.canRedo} onclick={() => editor.redo()}>{@render icon('redo')}</button>
          </div>
          {#each TOOL_GROUPS as group, index}
            {#if index === 1}
              <h3>Transform</h3>
              <div class="quick">
                <button type="button" aria-label="Rotate Left" title="Rotate Left ([)" onclick={() => editor.transform('left')}>{@render icon('left')}</button>
                <button type="button" aria-label="Rotate Right" title="Rotate Right (R)" onclick={() => editor.transform('right')}>{@render icon('right')}</button>
                <button type="button" aria-label="Flip Horizontally" title="Flip Horizontally (M)" onclick={() => editor.transform('horizontal')}>{@render icon('horizontal')}</button>
                <button type="button" aria-label="Flip Vertically" title="Flip Vertically (L)" onclick={() => editor.transform('vertical')}>{@render icon('vertical')}</button>
              </div>
            {/if}
            <h3>{group.title}</h3>
            <div class="tools">
              {#each group.tools as tool}
                <button type="button" class="tool" disabled={!editor.ready || editor.rendering} onclick={() => editor.open(tool)}>{@render icon(tool)}<span>{TOOL_TITLES[tool]}</span></button>
              {/each}
            </div>
          {/each}
          <p class="summary">{editor.size.width} × {editor.size.height} pixels{editor.dirty ? ' · Unsaved changes' : ' · Saved'}</p>
        </div>
      {:else}
        <header class="tool-head">
          <button type="button" class="flat" aria-label="Back" title={editor.page === 'main' ? 'Cancel (Esc)' : 'Back (Esc)'} onclick={() => editor.back()}>{@render icon('back')}</button>
          <strong>{title}</strong>
          {#if editor.tool !== 'picker' && editor.tool !== 'save-as' && editor.page === 'main'}
            <button type="button" class="apply" aria-label="Apply" title="Apply (Ctrl+Enter)" disabled={!editor.applicable} onclick={() => editor.apply()}>{@render icon('check')}</button>
          {:else}<span class="apply-space"></span>{/if}
        </header>
        <div class="scroll">
          {#if choices.length && editor.page === 'main'}
            <!-- The methods as small pictures of what each does (FilterGrid.vala): one is chosen, or none. -->
            <div class="methods" role="group" aria-label="Method">
              {#each choices as choice}
                <div class="method"><button type="button" aria-label={choice.label} aria-pressed={editor.chosen === choice.id} onclick={() => editor.choose(choice.id)}><canvas use:thumb={editor.thumbs[choice.id]} width="140" height="140"></canvas></button><span>{choice.label}</span></div>
              {/each}
            </div>
          {/if}
          {#if editor.tool === 'saturation'}
            <section class="group"><div class="list">
              {@render slider('Saturation', editor.saturation.amount, -100, 100, 1, 0, value => { editor.saturation.amount = value; editor.queuePreview(); }, false, value => signed(value) || '0')}
              <button type="button" class="flat reset" onclick={() => editor.resetAmount()}>Reset</button>
            </div></section>
            <section class="group"><h4>Method</h4><div class="list">
              {#each GRAY_CHOICES as choice}{@render radio('saturation', choice.label, editor.saturation.method === choice.id, () => { editor.saturation.method = choice.id; editor.queuePreview(); })}{/each}
            </div></section>
            <section class="group"><div class="list">{@render toggle('Preview', editor.saturation.preview, on => { editor.saturation.preview = on; editor.queuePreview(); })}</div></section>
          {:else if editor.tool === 'colors'}
            <section class="group"><div class="list">
              {#each [['Red', 'red'], ['Green', 'green'], ['Blue', 'blue'], ['Brightness', 'value']] as const as [label, name]}
                {@render slider(label, editor.colors[name], -100, 100, 1, 0, value => { editor.colors[name] = value; editor.queuePreview(); }, true, signed)}
              {/each}
              <button type="button" class="flat reset" onclick={() => editor.resetAmount()}>Reset</button>
            </div></section>
            <section class="group"><div class="list">{@render toggle('Preview', editor.colors.preview, on => { editor.colors.preview = on; editor.queuePreview(); })}</div></section>
          {:else if editor.tool === 'sharpen'}
            <section class="group"><div class="list">
              {@render slider('Amount', editor.sharpen.amount, 0, 3, .1, 1, value => { editor.sharpen.amount = value; editor.queuePreview(); }, false)}
              {@render slider('Radius', editor.sharpen.radius, 0, 10, 1, 0, value => { editor.sharpen.radius = value; editor.queuePreview(); })}
              {@render slider('Threshold', editor.sharpen.threshold, 0, 255, 1, 0, value => { editor.sharpen.threshold = value; editor.queuePreview(); })}
              <button type="button" class="flat reset" onclick={() => editor.resetAmount()}>Reset</button>
            </div></section>
            <section class="group"><div class="list">{@render toggle('Preview', editor.sharpen.preview, on => { editor.sharpen.preview = on; editor.queuePreview(); })}</div></section>
          {:else if editor.tool === 'picker'}
            <section class="group"><div class="list">
              <div class="row"><span>Color</span><span class="swatch" style:background={editor.picker.colour ? `rgba(${editor.picker.colour[0]}, ${editor.picker.colour[1]}, ${editor.picker.colour[2]}, ${editor.picker.colour[3] / 255})` : 'transparent'}></span></div>
              {#if editor.pickedTexts}
                {#each [['Hex', editor.pickedTexts.hex], ['RGB', editor.pickedTexts.rgb], ['RGB %', editor.pickedTexts.percent], ['HSL', editor.pickedTexts.hsl]] as [label, text]}
                  <div class="row"><span class="code" data-format={label}>{text}</span><button type="button" class="flat" aria-label={`Copy ${label}`} title="Copy" onclick={() => copy(text)}>{@render icon('copy')}</button></div>
                {/each}
              {/if}
            </div></section>
            <section class="group"><h4>Position</h4><div class="list">
              {@render field('Left', editor.picker.x, 1, editor.size.width, value => editor.pick(value - 1, editor.picker.y - 1))}
              {@render field('Top', editor.picker.y, 1, editor.size.height, value => editor.pick(editor.picker.x - 1, value - 1))}
            </div></section>
          {:else if editor.tool === 'resize' && editor.page === 'main'}
            <section class="group"><h4>Pixels</h4><div class="list">
              {@render field('Width', editor.resize.width, 1, 10000, value => editor.setResize('width', value))}
              {@render field('Height', editor.resize.height, 1, 10000, value => editor.setResize('height', value))}
              <button type="button" class="flat reset" onclick={() => editor.resetAmount()}>Reset</button>
            </div></section>
            <section class="group"><div class="list">
              <button type="button" class="row press" onclick={() => editor.resizeInto(window.screen.width, window.screen.height)}><span>Screen</span><span class="dim">{window.screen.width} × {window.screen.height}</span></button>
              {#each RESIZE_PRESETS as preset}<button type="button" class="row press" onclick={() => editor.resizeInto(preset.width, preset.height)}><span>{preset.label}</span><span class="dim">{preset.width} × {preset.height}</span></button>{/each}
            </div></section>
            <section class="group"><h4>Method</h4><div class="list">
              <label class="row choice"><input type="radio" name={`${tabId}-resize-method`} aria-label="Scaled" checked={!editor.resize.repeat} onchange={() => editor.setRepeat(false)} /><span>Scaled</span>
                <input type="number" aria-label="Scale percent" min="5" max="500" step="0.1" value={Number(editor.resizePercent.toFixed(1))} disabled={editor.resize.repeat} onchange={event => editor.setResizePercent(number(event))} /></label>
              {@render radio('resize-method', 'Repeated', editor.resize.repeat, () => editor.setRepeat(true))}
            </div></section>
          {:else if editor.tool === 'resize'}
            {@render ratios('resize-ratio', editor.resize.ratio, editor.resize.rotated, editor.resize.custom, id => editor.setResizeRatio(id), on => editor.setResizeRatio(editor.resize.ratio, on), text => { editor.resize.custom = text; editor.setResizeRatio('other'); })}
            <section class="group"><div class="list">{@render toggle('High Quality', editor.resize.fine, on => { editor.resize.fine = on; })}</div></section>
          {:else if editor.tool === 'crop' && editor.page === 'main'}
            {@render ratios('crop-ratio', editor.crop.ratio, editor.crop.rotated, editor.crop.custom, id => editor.setCropRatio(id), on => editor.setCropRatio(editor.crop.ratio, on), text => { editor.crop.custom = text; editor.setCropRatio('other'); })}
            <section class="group"><div class="list">{@render field('Step', editor.crop.step, 1, 1000, value => editor.setCropStep(value), 1, !canSnap(editor.cropRatio))}</div></section>
            <section class="group"><h4>Selection</h4><div class="list">
              {@render field('Left', Math.round(editor.selection.x), 0, editor.size.width - 1, value => editor.typeSelection('x', value))}
              {@render field('Top', Math.round(editor.selection.y), 0, editor.size.height - 1, value => editor.typeSelection('y', value))}
              {@render field('Width', Math.round(editor.selection.width), 1, editor.size.width, value => editor.typeSelection('width', value))}
              {@render field('Height', Math.round(editor.selection.height), 1, editor.size.height, value => editor.typeSelection('height', value))}
            </div></section>
            <section class="group"><div class="list">
              <button type="button" class="row press centre" onclick={() => editor.expandSelection()}>Expand</button>
              <button type="button" class="row press centre" onclick={() => editor.centreSelection()}>Center</button>
            </div></section>
          {:else if editor.tool === 'crop'}
            <section class="group"><h4>Grid</h4><div class="list">
              {#each CROP_GRIDS as id}{@render radio('crop-grid', CROP_GRID_LABELS[id], editor.crop.grid === id, () => { editor.crop.grid = id; })}{/each}
            </div></section>
          {:else if editor.tool === 'rotate' && editor.page === 'main'}
            <section class="group"><h4>Angle</h4><div class="list">
              <label class="slider"><span class="slider-head"><input type="number" aria-label="Angle" min="-180" max="180" step="0.1" value={editor.rotate.angle} onchange={event => editor.setAngle(number(event))} /></span>
                <input type="range" aria-label="Angle slider" min="-180" max="180" step="0.1" value={editor.rotate.angle} oninput={event => editor.setAngle(number(event))} /></label>
              <button type="button" class="flat reset" onclick={() => editor.resetAmount()}>Reset</button>
              <button type="button" class="row press centre" onclick={() => { editor.page = 'align'; }}>Align</button>
            </div></section>
            <section class="group"><h4>Image Size</h4><div class="list">
              {#each ['original', 'bounding', 'crop'] as const as frame}{@render radio('rotate-size', ROTATE_FRAME_LABELS[frame], editor.rotate.frame === frame, () => { editor.rotate.frame = frame; editor.rotate.position = null; })}{/each}
            </div></section>
            <section class="group"><div class="list">
              <label class="row"><span>Position</span><input type="range" aria-label="Position" min={editor.cropRange.least} max={editor.cropRange.most} step="0.001" value={editor.rotate.position ?? editor.cropRange.middle}
                disabled={editor.rotate.frame !== 'crop' || editor.cropRange.most <= editor.cropRange.least} oninput={event => { editor.rotate.position = number(event); }} /></label>
            </div></section>
            <section class="group"><div class="list">
              <label class="row"><span>Background</span><input type="color" aria-label="Background" value={hex(editor.rotate.background)} oninput={event => { editor.rotate.background = fromHex(event.currentTarget.value); }} /></label>
            </div></section>
          {:else if editor.tool === 'rotate'}
            <p class="hint">Draw a line on the picture along something that should be upright or level.</p>
            <section class="group"><div class="list">
              {@render radio('align', 'Vertical', editor.rotate.upright, () => { editor.rotate.upright = true; })}
              {@render radio('align', 'Horizontal', !editor.rotate.upright, () => { editor.rotate.upright = false; })}
            </div></section>
            <button type="button" class="pill" disabled={!editor.rotate.line} onclick={() => editor.align()}>Align</button>
          {:else if editor.tool === 'save-as'}
            <!-- What gThumb asks after the file's name (data/ui/format-dialog.ui with jpeg-preferences.ui, webp-preferences.ui): here before it. -->
            <section class="group"><h4>Format</h4><div class="list" role="radiogroup" aria-label="Image format">
              {#each [['png', 'PNG'], ['jpeg', 'JPEG'], ['webp', 'WebP']] as [format, label]}{@render radio('format', label, editor.saveAs.format === format, () => editor.setFormat(format as ImageFormat))}{/each}
            </div></section>
            {#if editor.saveAs.format !== 'png'}
              <section class="group"><div class="list">{@render slider('Quality', editor.saveAs.quality, 10, 100, 1, 0, value => { editor.saveAs.quality = value; })}</div></section>
            {/if}
            <p class="hint">{editor.size.width} × {editor.size.height} pixels. {editor.saveAs.format === 'jpeg' ? 'JPEG has no transparency: what shows through is saved white. ' : ''}Metadata is not kept.</p>
            <button type="button" class="pill" disabled={editor.busy} onclick={() => editor.saveCopy()}>Save…</button>
          {/if}
        </div>
        <!-- Under the options, the strength of the method chosen (the tools' action_bar). -->
        {#if editor.page === 'main'}
          {#if amount}
            <footer class="tool-foot">
              <label class="slider"><span class="slider-head"><span class="reading" aria-hidden="true">{amount.value.toFixed(amount.digits)}</span></span>
                <input type="range" aria-label="Amount" min={amount.least} max={amount.most} step={amount.step} value={amount.value} list={amount.marks ? `${tabId}-marks` : undefined} oninput={event => editor.setAmount(number(event))} />
                {#if amount.marks}<datalist id={`${tabId}-marks`}>{#each amount.marks as mark}<option value={mark}></option>{/each}</datalist>{/if}</label>
              <button type="button" class="flat reset" onclick={() => editor.resetAmount()}>Reset</button>
            </footer>
          {:else if editor.tool === 'effects' && editor.effects.name === 'dither'}
            <footer class="tool-foot"><div class="list">
              {@render radio('dither', 'Pattern', editor.effects.pattern === 'ordered', () => { editor.effects.pattern = 'ordered'; editor.queuePreview(); })}
              {@render radio('dither', 'Dots', editor.effects.pattern === 'dots', () => { editor.effects.pattern = 'dots'; editor.queuePreview(); })}
            </div></footer>
          {:else if editor.tool === 'censor' && editor.censor.method === 'color'}
            <footer class="tool-foot"><div class="list">
              <label class="row"><span>Color</span><input type="color" aria-label="Color" value={hex(editor.censor.colour)} oninput={event => { editor.censor.colour = fromHex(event.currentTarget.value); editor.queuePreview(); }} /></label>
            </div></footer>
          {:else if editor.tool === 'crop' || editor.tool === 'resize'}
            <footer class="tool-foot"><button type="button" class="flat more" onclick={() => { editor.page = 'options'; }}><span>Options</span>{@render icon('next')}</button></footer>
          {/if}
        {/if}
      {/if}
    </aside>
  </div>
  {#if editor.error}<p role="alert">{editor.error}</p>{/if}
</div>

<style>
  .image-editor { display: flex; flex: 1; flex-direction: column; min-height: 0; color: var(--app-text); font-size: 12px; }
  .body { display: flex; flex: 1; min-height: 0; }
  .canvas-area { position: relative; display: flex; flex: 1; min-width: 0; min-height: 0; }
  .preview { flex: 1; min-width: 0; min-height: 0; overflow: auto; touch-action: none; scrollbar-width: none; }
  .preview.fit { overflow: hidden; }
  .preview > p { position: absolute; inset: 0; display: grid; place-items: center; margin: 0; color: var(--app-muted-text); }
  .stage { display: flex; align-items: center; justify-content: center; min-width: 100%; min-height: 100%; }
  .stage.hidden { visibility: hidden; }
  /* A picture with transparent parts stands on the checkerboard while it is edited, so those parts can be told from white. */
  .picture { position: relative; flex-shrink: 0; overflow: hidden; background: repeating-conic-gradient(#999 0% 25%, #ccc 0% 50%) 0 / 16px 16px; }
  .picture.turning { cursor: grab; }
  .picture.turning:active { cursor: grabbing; }
  .picture.lining { cursor: crosshair; }
  .picture.picking { cursor: cell; }
  canvas, .detail { display: block; width: 100%; height: 100%; max-width: none; user-select: none; }
  canvas.crisp { image-rendering: pixelated; }
  canvas.centred { position: absolute; left: 50%; top: 50%; }
  .detail { position: absolute; inset: 0; }
  .selection { position: absolute; box-sizing: border-box; border: 2px solid #fff; pointer-events: none; }
  .selection.shade { box-shadow: 0 0 0 100vmax rgba(0, 0, 0, .5); }
  .line { position: absolute; top: 0; bottom: 0; width: 1px; background: rgba(255, 255, 255, .8); }
  .line.across { top: auto; bottom: auto; left: 0; right: 0; width: auto; height: 1px; }
  .line.faint { background: rgba(255, 255, 255, .28); }
  /* gThumb's Uniform guide: a line every hundred pixels of the screen (ImageSelector.vala GRID_STEP). */
  .uniform { position: absolute; inset: 0; background: linear-gradient(to right, rgba(255, 255, 255, .5) 1px, transparent 1px) 0 0 / 100px 100%, linear-gradient(to bottom, rgba(255, 255, 255, .5) 1px, transparent 1px) 0 0 / 100% 100px; }
  .picked { position: absolute; width: 11px; height: 11px; margin: -6px 0 0 -6px; border: 1.5px solid #fff; border-radius: 50%; outline: 1px solid #000; pointer-events: none; }
  /* gThumb's line: two pixels of white that show as the opposite of whatever is under them (ImageAlignment.vala:15-28). */
  .align-line { position: fixed; inset: 0; width: 100vw; height: 100vh; pointer-events: none; z-index: 5; mix-blend-mode: difference; }
  .align-line line { stroke: #fff; stroke-width: 2; }

  .edit-zoom { position: absolute; left: 50%; bottom: 24px; z-index: 2; display: flex; align-items: center; gap: 4px; padding: 6px 6px 6px 14px; transform: translateX(-50%);
    border: 1px solid var(--app-strong-border, var(--app-border)); border-radius: 12px; background: var(--app-surface); box-shadow: 0 2px 10px rgba(0, 0, 0, .18); white-space: nowrap; }
  .edit-zoom .percent { min-width: 5ch; font-variant-numeric: tabular-nums; }
  .edit-zoom button { min-width: 28px; height: 28px; padding: 0 6px; color: var(--app-text); border: 1px solid transparent; border-radius: 6px; background: transparent; font: inherit; }
  .edit-zoom button:hover { background: var(--app-hover); }
  .edit-zoom button[aria-pressed="true"] { background: var(--app-hover); border-color: var(--app-border); }

  /* The palette follows the theme; its arrangement is gThumb's (data/ui/editor-palette.ui, tool-button.ui: twelve pixels between buttons, the icon over the name). */
  .palette { display: flex; flex-direction: column; flex: none; width: 320px; min-height: 0; border-left: 1px solid var(--app-border); background: var(--app-chrome); }
  .scroll { flex: 1 1 0; min-height: 0; overflow: auto; padding: 16px; scrollbar-width: thin; }
  h3 { margin: 22px 0 10px; font-size: 13px; font-weight: 700; }
  h4 { margin: 0 0 6px; font-size: 12px; font-weight: 700; }
  .quick { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; }
  .tools { display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px; }
  .quick button, .tool { display: flex; align-items: center; justify-content: center; color: var(--app-text); border: 1px solid var(--app-border); border-radius: 8px; background: var(--app-surface); font: inherit; }
  .quick button { height: 34px; }
  .tool { flex-direction: column; gap: 6px; padding: 10px 6px; font-weight: 700; }
  .quick button:hover:not(:disabled), .tool:hover:not(:disabled), .press:hover:not(:disabled) { background: var(--app-hover); }
  button:disabled { opacity: var(--app-disabled-opacity, .4); }
  .summary { margin: 22px 0 0; color: var(--app-muted-text); }

  .tool-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 40px; padding: 6px 10px; border-bottom: 1px solid var(--app-border); }
  .tool-head strong { font-size: 13px; }
  .flat { display: inline-flex; align-items: center; justify-content: center; gap: 4px; min-width: 28px; min-height: 28px; padding: 0 8px; color: var(--app-text); border: 1px solid transparent; border-radius: 6px; background: transparent; font: inherit; }
  .flat:hover:not(:disabled) { background: var(--app-hover); }
  .apply { display: inline-flex; align-items: center; justify-content: center; width: 40px; height: 28px; color: #fff; border: 0; border-radius: 6px; background: var(--app-accent); }
  .apply-space { width: 40px; }
  .tool-foot { padding: 12px 16px; border-top: 1px solid var(--app-border); }
  .more { margin-left: auto; display: flex; }
  .methods { display: grid; grid-template-columns: repeat(2, 1fr); gap: 20px; justify-items: center; margin-bottom: 20px; }
  .method { display: flex; flex-direction: column; align-items: center; gap: 6px; text-align: center; }
  .method button { padding: 4px; border: 2px solid transparent; border-radius: 8px; background: transparent; line-height: 0; }
  .method button:hover { background: var(--app-hover); }
  .method button[aria-pressed="true"] { border-color: var(--app-accent); background: color-mix(in srgb, var(--app-accent) 16%, transparent); }
  .method canvas { width: 110px; height: 110px; border-radius: 4px; background: var(--app-surface); }
  .group { margin: 0 0 18px; }
  .list { display: flex; flex-direction: column; border: 1px solid var(--app-border); border-radius: 8px; background: var(--app-surface); }
  .list > * + * { border-top: 1px solid var(--app-border); }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 36px; padding: 4px 12px; color: var(--app-text); font: inherit; text-align: left; }
  .row.choice { justify-content: flex-start; }
  .row.choice .dim, .row.choice select { margin-left: auto; }
  button.row { width: 100%; border: 0; background: transparent; }
  button.row + button.row { border-top: 1px solid var(--app-border); }
  .row.centre { justify-content: center; font-weight: 700; }
  .dim { color: var(--app-muted-text); }
  .code { font-variant-numeric: tabular-nums; user-select: text; }
  .swatch { width: 44px; height: 22px; border: 1px solid var(--app-border); border-radius: 4px; }
  .slider { display: flex; flex-direction: column; gap: 4px; padding: 8px 12px; }
  .slider-head { display: flex; justify-content: space-between; gap: 8px; }
  /* A span, not an <output>: an output is a control a label names, and the label here is the slider's. */
  .slider-head .reading { margin-left: auto; min-height: 1.35em; font-variant-numeric: tabular-nums; }
  .tool-foot .slider { padding: 0 0 4px; }
  input[type=range] { width: 100%; margin: 0; accent-color: var(--app-accent); }
  .row input[type=range] { width: 150px; }
  input[type=number], input[type=text], select { width: 84px; padding: 4px 6px; color: var(--app-text); border: 1px solid var(--app-border); border-radius: 4px; background: var(--app-surface); font: inherit; }
  input.ratio { width: 60px; }
  input[type=color] { width: 44px; height: 24px; padding: 0; border: 1px solid var(--app-border); border-radius: 4px; background: none; }
  input[type=radio], input[type=checkbox] { margin: 0; accent-color: var(--app-accent); }
  .reset { align-self: center; margin: 4px auto; }
  .list > .reset { border-top: 0; margin-top: 0; }
  input[role=switch] { appearance: none; position: relative; flex: none; width: 34px; height: 18px; border-radius: 9px; background: var(--app-border); transition: background .12s; }
  input[role=switch]::before { content: ''; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%; background: #fff; box-shadow: 0 0 2px rgba(0, 0, 0, .35); transition: transform .12s; }
  input[role=switch]:checked { background: var(--app-accent); }
  input[role=switch]:checked::before { transform: translateX(16px); }
  input[role=switch]:disabled { opacity: var(--app-disabled-opacity, .4); }
  .tool-foot .reset { display: flex; margin: 0 auto; }
  .pill { display: block; margin: 8px auto; padding: 8px 28px; color: #fff; border: 0; border-radius: 999px; background: var(--app-accent); font: inherit; font-weight: 700; }
  .hint { margin: 0 0 14px; line-height: 1.5; color: var(--app-muted-text); }
  .image-editor > p[role=alert] { margin: 0; padding: 6px 12px; color: var(--app-danger-text); border-top: 1px solid var(--app-border); background: var(--app-chrome); }
</style>
