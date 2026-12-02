<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import type { DocumentSnapshot } from '../../core/document/document';
  import { formatSize, parentFolder } from '../../core/files/folder-presentation';
  import { exifRows, megapixels } from '../../core/image/exif';
  import { orientationTransform } from '../../core/image/image-orientation';
  import { siblingOrder, stripScroll, stripWindow } from '../../core/image/image-siblings';
  import { errorReason } from '../../core/ui/error-reason';
  import { TRANSPARENCY_LABELS, IMAGE_TRANSPARENCIES } from '../../core/image/image-menu';
  import { AUTO_ZOOMS, AUTO_ZOOM_LABELS, CRISP_SCALE, isAutoZoom, MENU_ZOOMS, SLIDER_MAX, zoomLabel } from '../../core/image/image-zoom';
  import type { ReadingPosition, ImageReadingPosition } from '../../core/reading/reading-position';
  import FolderThumb from '../folder/FolderThumb.svelte';
  import type { ImagePort } from '../ports/desktop-port';
  import { tree } from '../project/explorer/explorer-tree-state.svelte';
  import { project } from '../project/project-state.svelte';
  import NativeOverlay from '../shell/NativeOverlay.svelte';
  import { confirmationFocus } from '../shell/confirmation-focus';
  import { view } from '../workspace/workspace-view.svelte';
  import { imageSessions } from './image-edit-sessions';
  import { recipeSize } from '../../core/image/image-recipe';
  import { imageViewers, rememberViewerPreferences, STRIP_WIDTHS, viewerPreferences } from './image-viewer-state.svelte';
  import { ImageViewer, imageName, isEditableImage, type ImageActions } from './image-viewer.svelte';

  let { tabId, document: file, initialPosition, desktop, actions, onposition, active, focused, onfocus }: {
    tabId: string; document: DocumentSnapshot; initialPosition?: ReadingPosition; desktop: ImagePort; actions: ImageActions; active: boolean; focused: boolean; onfocus(): void;
    onposition(position: ImageReadingPosition): void;
  } = $props();
  let editing = $state(!!untrack(() => imageSessions.get(tabId)));
  let editSession = $state.raw(untrack(() => imageSessions.get(tabId)));
  let editError = $state(''), openingEditor = $state(false);
  let editedPath = untrack(() => file.path);
  let dead = false;
  async function edit() {
    if (!viewer.shown || openingEditor || editing) return;
    openingEditor = true; editError = '';
    try { editSession = await imageSessions.open(tabId); if (!dead) { viewer.handOver(); editing = true; } }
    catch (cause) { editError = String(cause); } finally { openingEditor = false; }
  }
  const viewer = untrack(() => new ImageViewer({ tabId, desktop, actions, onposition: position => onposition(position), edit: () => void edit() }));
  let section: HTMLElement;
  let host: HTMLDivElement;
  let picture = $state<HTMLImageElement>();
  let strip = $state<HTMLDivElement>();
  let surfaceWidth = $state(0), stripInner = $state(0), stripHeight = $state(0), stripTop = $state(0);
  let scrolled = $state.raw({ left: 0, top: 0 });
  let drag: { x: number; y: number; left: number; top: number } | undefined;
  let sessionTick = $state(0);

  /** gThumb's grid keeps ten pixels clear around its cells (vendor/gthumb/data/css/style.css, .file-grid). */
  const STRIP_PAD = 10;
  /** The least a thumbnail of the list may be; the columns share the list's width. */
  const THUMB = 104;
  /** The widest and tallest the overview's picture may be (gThumb's is 250 wide, data/ui/image-overview.ui). */
  const OVERVIEW = 250;
  const name = $derived(imageName(viewer.shown?.path ?? file.path));
  const editable = $derived(isEditableImage(file.path));
  // The order someone looking at this folder in Setdown sees: a folder tab on it, else the Explorer, else names.
  const order = $derived(siblingOrder(parentFolder(file.path),
    view.folderTabs.map(tab => ({ path: tab.path, view: tab.view, focused: view.groups.some(group => group.id === view.focusedGroupId && group.activeId === tab.id) })),
    project.folder ? { root: project.folder.path, sort: tree.sort } : null));
  const current = $derived(viewer.siblings.indexOf(viewer.path));
  const place = $derived(viewer.position.split(' / '));
  const modified = $derived.by(() => { sessionTick; return !!imageSessions.get(tabId)?.history.dirty; });
  /** While the picture is edited the header names the size the edits leave it, as gThumb's does for a modified image. */
  const editedSize = $derived.by(() => { sessionTick; const session = editing ? imageSessions.get(tabId) : undefined; return session ? recipeSize(session.history.current, session.source.width, session.source.height) : null; });
  const stripShown = $derived(viewerPreferences.thumbnails && !viewer.fullscreen && !editing);
  const stripWidth = $derived(Math.round(Math.max(STRIP_WIDTHS.least, Math.min(viewerPreferences.stripWidth, surfaceWidth ? surfaceWidth * .45 : viewerPreferences.stripWidth))));
  const columns = $derived(Math.max(1, Math.floor((stripInner - 2 * STRIP_PAD) / THUMB)));
  const cell = $derived(Math.max(1, Math.floor((stripInner - 2 * STRIP_PAD) / columns)));
  const rows = $derived(Math.ceil(viewer.siblings.length / columns));
  // Only the thumbnails in view are mounted, so a folder of thousands costs what a screenful costs.
  const thumbs = $derived.by(() => {
    const list = viewer.siblings, { start, end } = stripWindow(rows, cell, stripTop - STRIP_PAD, stripHeight, 2);
    return list.slice(start * columns, end * columns).flatMap((path, offset) => {
      const entry = viewer.entryOf.get(path);
      return entry ? [{ entry, index: start * columns + offset }] : [];
    });
  });
  const date = (time: number) => Number.isFinite(time) && time > 0 ? new Date(time).toLocaleString() : '—';
  /** The properties in gThumb's sections (vendor/gthumb/src/PropertySidebar.vala, data/ui/property-sidebar.ui): the file, then what the camera wrote. */
  const fileRows = $derived.by((): Array<[string, string]> => {
    const shown = viewer.shown, properties = viewer.properties;
    const list: Array<[string, string]> = [['Name', imageName(file.path)]];
    if (properties) list.push(['Type', properties.type]);
    if (shown) list.push(['Bytes', formatSize(shown.size)]);
    if (properties) list.push(['Modified', date(properties.modified)], ['Created', date(properties.created)]);
    list.push(['Folder', parentFolder(file.path)]);
    if (shown) list.push(['Pixels', `${shown.width} × ${shown.height} (${megapixels(shown.width, shown.height)})`]);
    return list;
  });
  const cameraRows = $derived(viewer.shown?.exif ? exifRows(viewer.shown.exif) : []);
  const coordinates = $derived.by(() => {
    const exif = viewer.shown?.exif;
    return exif?.latitude !== undefined && exif.longitude !== undefined ? { latitude: exif.latitude, longitude: exif.longitude } : null;
  });
  /** The overview: the whole picture small, and the part of it the view shows, as shares of the picture. */
  const overview = $derived.by(() => {
    const shown = viewer.shown, size = viewer.oriented;
    if (!shown || !size.width || !size.height) return null;
    const ratio = Math.min(OVERVIEW / size.width, OVERVIEW / size.height), width = size.width * viewer.scale, height = size.height * viewer.scale;
    const left = (viewer.stage.width - width) / 2, top = (viewer.stage.height - height) / 2;
    const share = (value: number) => Math.max(0, Math.min(1, value));
    const x0 = share((scrolled.left - left) / width), x1 = share((scrolled.left + viewer.view.width - left) / width);
    const y0 = share((scrolled.top - top) / height), y1 = share((scrolled.top + viewer.view.height - top) / height);
    return { width: size.width * ratio, height: size.height * ratio, ratio, x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  });

  function chooseZoom(value: string) {
    viewer.setZoom(isAutoZoom(value) ? value : Number(value));
    host.focus({ preventScroll: true });
  }
  /** A press anywhere in the viewer gives it the keyboard; a text field or the editor keeps its own. */
  function engage(event: PointerEvent) {
    onfocus();
    const target = event.target as Element;
    // A press outside an open menu of the controls closes it.
    if (viewer.popup && !target.closest('.image-anchor')) viewer.togglePopup(null);
    if (editing && target.closest('.image-editor')) return;
    // The mouse's Back and Forward buttons step (gThumb, Gwenview), wherever over the viewer the pointer is.
    if ((event.button === 3 || event.button === 4) && !viewer.dialog && !editing) { event.preventDefault(); viewer.step(event.button === 3 ? -1 : 1); return; }
    if (!editing && !target.closest('input, select, textarea, [role="dialog"], [role="alertdialog"]')) host.focus({ preventScroll: true });
  }
  /** A pressed control must not take the keyboard from the picture: Space then still means the next picture. */
  function controls(node: HTMLElement) {
    const down = (event: MouseEvent) => { if ((event.target as Element).closest('button')) event.preventDefault(); };
    node.addEventListener('mousedown', down);
    return { destroy: () => node.removeEventListener('mousedown', down) };
  }
  /** One of the controls that lie over the picture: they stay while the pointer is on them. */
  function floating(node: HTMLElement) {
    const enter = () => viewer.hover(true), leave = () => viewer.hover(false);
    const stop = controls(node);
    node.addEventListener('pointerenter', enter); node.addEventListener('pointerleave', leave);
    return { destroy: () => { stop.destroy(); node.removeEventListener('pointerenter', enter); node.removeEventListener('pointerleave', leave); viewer.hover(false); } };
  }
  function pointerdown(event: PointerEvent) {
    if (event.button !== 0 || !viewer.shown) return;
    drag = { x: event.clientX, y: event.clientY, left: host.scrollLeft, top: host.scrollTop };
    host.setPointerCapture(event.pointerId);
  }
  function pan(event: PointerEvent) {
    if (drag) { host.scrollLeft = drag.left + drag.x - event.clientX; host.scrollTop = drag.top + drag.y - event.clientY; }
  }
  const release = () => { drag = undefined; };
  /** A press or a drag on the overview puts that point of the picture in the middle of the view. */
  function overviewTo(event: PointerEvent) {
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect(), size = viewer.oriented;
    if (!(event.buttons & 1) || !box.width || !box.height) return;
    const x = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)), y = Math.max(0, Math.min(1, (event.clientY - box.top) / box.height));
    const width = size.width * viewer.scale, height = size.height * viewer.scale;
    host.scrollLeft = (viewer.stage.width - width) / 2 + x * width - host.clientWidth / 2;
    host.scrollTop = (viewer.stage.height - height) / 2 + y * height - host.clientHeight / 2;
  }
  /** Drag the edge between the thumbnails and the picture. */
  function resizeStrip(event: PointerEvent) {
    if (event.button !== 0) return;
    const handle = event.currentTarget as HTMLElement, start = event.clientX, width = stripWidth;
    handle.setPointerCapture(event.pointerId);
    const move = (moved: PointerEvent) => { viewerPreferences.stripWidth = Math.max(STRIP_WIDTHS.least, Math.min(STRIP_WIDTHS.most, width + moved.clientX - start)); };
    const done = () => { handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', done); handle.removeEventListener('pointercancel', done); rememberViewerPreferences(); };
    handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', done); handle.addEventListener('pointercancel', done);
  }
  function leaveEditor() { editing = false; viewer.editing = false; void tick().then(() => viewer.layout()); }
  function tool(command: Parameters<typeof viewer.run>[0]) { viewer.togglePopup(null); viewer.run(command); }
  function setTransparency(style: typeof IMAGE_TRANSPARENCIES[number]) { viewer.togglePopup(null); viewer.run(`transparency-${style}`); }
  async function copyText(text: string, said: string) {
    try { await navigator.clipboard.writeText(text); viewer.say(said); } catch (cause) { viewer.say(errorReason(cause)); }
  }
  /** The name without its extension is what a rename usually changes. */
  function stem(node: HTMLInputElement) {
    void tick().then(() => {
      const dot = node.value.lastIndexOf('.');
      node.focus(); node.setSelectionRange(0, dot > 0 ? dot : node.value.length);
    });
    return { destroy: () => host?.focus({ preventScroll: true }) };
  }
  function renameKey(event: KeyboardEvent) {
    // Enter that ends a Hangul composition belongs to the input method.
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter') { event.preventDefault(); void viewer.rename(); }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); viewer.dialog = null; }
  }
  function key(event: KeyboardEvent) {
    // Escape closes an open menu of the controls before it means anything else.
    if (viewer.popup && event.key === 'Escape' && active && focused) { event.preventDefault(); viewer.togglePopup(null); return; }
    viewer.key(event, section);
  }

  onMount(() => {
    const detach = viewer.attach(host), unsubscribe = imageSessions.subscribe(() => { sessionTick++; });
    return () => { dead = true; unsubscribe(); detach(); };
  });
  // The tab's picture: its first, the next after a step, a renamed file, or a new version of the same file.
  $effect(() => {
    const picture = file, saved = initialPosition;
    untrack(() => {
      if (picture.path !== editedPath) {
        editedPath = picture.path;
        editSession = imageSessions.get(tabId); editing = !!editSession; editError = '';
      }
      viewer.open(picture, saved);
    });
  });
  $effect(() => { viewer.focused = focused; });
  $effect(() => { viewer.editing = editing; });
  $effect(() => { const on = active; untrack(() => viewer.setActive(on)); });
  $effect(() => {
    const next = order;
    untrack(() => { if (next.sort !== viewer.order.sort || next.descending !== viewer.order.descending) viewer.order = next; });
  });
  // The keyboard comes to a picture shown with the focus nowhere (a launch with a file, a folder tab that gave
  // way) or on the tab strip (its tab was clicked): Space and the arrows then step at once. A text field or
  // the Explorer keeps the keyboard it has.
  $effect(() => {
    if (!active || !focused || editing) return;
    untrack(() => {
      const held = document.activeElement;
      if (!held || held === document.body || held.closest('.tab-strip')) host?.focus({ preventScroll: true });
    });
  });
  // The location bar shows the scale the picture is seen at, which for a fitted picture is not the tab's zoom.
  $effect(() => {
    const percent = active && viewer.shown && !editing ? viewer.scale * 100 : null;
    untrack(() => { if (percent === null) delete imageViewers.percent[tabId]; else imageViewers.percent[tabId] = percent; });
  });
  $effect(() => { if (viewerPreferences.information && viewer.shown) untrack(() => void viewer.describe()); });
  // The list follows the picture shown: its thumbnail is scrolled to the middle (gThumb selects and reveals the current file).
  $effect(() => {
    const node = strip, index = current, height = stripHeight, size = cell, per = columns, count = rows;
    if (node && index >= 0 && height && size) untrack(() => { node.scrollTop = stripScroll(Math.floor(index / per), count, size, height) + STRIP_PAD; });
  });
  // A presentation fades each picture in (gThumb: 600 ms, vendor/gthumb/src/Ext/Slideshow).
  $effect(() => {
    const node = picture, shown = viewer.shown;
    if (node && shown && untrack(() => viewer.playing) && !matchMedia('(prefers-reduced-motion: reduce)').matches) node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 600, easing: 'ease-out' });
  });
</script>

<svelte:window onkeydown={key} />

{#snippet icon(path: string)}<svg viewBox="0 0 16 16" aria-hidden="true"><path d={path}/></svg>{/snippet}

<section class="image-surface" class:inactive={!active} class:editing class:fullscreen={viewer.fullscreen} class:chrome={viewer.chrome}
  data-background={viewerPreferences.background} data-transparency={viewerPreferences.transparency}
  inert={!active} aria-hidden={!active} aria-label="Image reader" data-image-ready={!!viewer.shown} bind:this={section} bind:clientWidth={surfaceWidth}
  onpointerdowncapture={engage} onpointermove={(event) => viewer.moved(event.clientX, event.clientY)}>
  {#if viewer.fullscreen}<NativeOverlay />{/if}
  <!-- The header bar, in gThumb's order (vendor/gthumb/data/ui/viewer.ui): the view's switches on the left, the name, then properties, editing and tools. -->
  <header class="image-header" use:floating>
    <div class="image-header-side">
      <button type="button" class="icon" aria-label="View thumbnails" title="View Thumbnails (F8)" aria-pressed={viewerPreferences.thumbnails} onclick={() => viewer.run('thumbnails')}>
        {@render icon('M2.5 3.5h11v9h-11zM6 3.5v9')}</button>
      <button type="button" class="icon" aria-label="Full screen" title="Fullscreen (F)" aria-pressed={viewer.fullscreen} onclick={() => viewer.run('fullscreen')}>
        {@render icon(viewer.fullscreen ? 'M6 3v3H3M10 3v3h3M13 10h-3v3M3 10h3v3' : 'M3 6V3h3M10 3h3v3M13 10v3h-3M6 13H3v-3')}</button>
      <span class="image-anchor">
        <button type="button" class="icon" aria-label="Overview" title="Overview" aria-haspopup="dialog" aria-expanded={viewer.popup === 'overview'} disabled={!viewer.shown || editing}
          onclick={() => viewer.togglePopup('overview')}>{@render icon('M7 2.5a4.5 4.5 0 1 1 0 9a4.5 4.5 0 0 1 0-9zM10.3 10.3l3.2 3.2')}</button>
        {#if viewer.popup === 'overview' && overview && viewer.shown}
          <div class="image-popover overview" role="dialog" aria-label="Overview">
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div class="overview-picture" style:width={`${overview.width}px`} style:height={`${overview.height}px`}
              onpointerdown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); overviewTo(event); }} onpointermove={overviewTo}>
              <img src={viewer.shown.url} alt="" draggable="false" style:width={`${viewer.shown.width * overview.ratio}px`} style:height={`${viewer.shown.height * overview.ratio}px`}
                style:transform={`translate(-50%, -50%) ${orientationTransform(viewer.orientation)}`} />
              <div class="overview-area" style:left={`${overview.x * 100}%`} style:top={`${overview.y * 100}%`} style:width={`${overview.w * 100}%`} style:height={`${overview.h * 100}%`}></div>
            </div>
            <div class="overview-zoom">
              <input type="range" aria-label="Overview zoom" min="0" max={SLIDER_MAX} step="0.1" value={viewer.slider} oninput={(event) => viewer.slide(Number(event.currentTarget.value))} />
              <button type="button" class="text" aria-pressed={viewer.zoom === 1} onclick={() => viewer.toggleActual()}>100%</button>
              <button type="button" class="text" aria-pressed={viewer.zoom === 'fit'} onclick={() => viewer.toggleFull()}>Full Image</button>
            </div>
          </div>
        {/if}
      </span>
    </div>
    <div class="image-title" title={file.path}>
      <span class="image-name">{name}</span>
      {#if modified}<span class="image-modified">modified</span>{/if}
      <span class="image-dimensions">{#if editedSize}{editedSize.width} × {editedSize.height}{:else if viewer.shown}{viewer.shown.width} × {viewer.shown.height}{/if}</span>
    </div>
    <div class="image-header-side end">
      <button type="button" class="icon" aria-label="Properties" title="Properties (I)" aria-pressed={viewerPreferences.information} onclick={() => viewer.run('information')}>
        {@render icon('M8 2a6 6 0 1 1 0 12A6 6 0 0 1 8 2zM8 7.3v3.9M8 4.8v.3')}</button>
      {#if editable}
        <button type="button" class="icon" aria-label="Edit image" title="Edit Image (E)" aria-pressed={editing} disabled={!viewer.shown || openingEditor}
          onclick={() => { if (editing) leaveEditor(); else void edit(); }}>{@render icon('M3 13l.7-2.7 7-7 2 2-7 7zM9.6 4.4l2 2')}</button>
      {/if}
      <span class="image-anchor">
        <button type="button" class="icon" aria-label="Tools" title="Tools" aria-haspopup="menu" aria-expanded={viewer.popup === 'tools'} disabled={editing} onclick={() => viewer.togglePopup('tools')}>
          {@render icon('M10.6 2.4a3.1 3.1 0 0 0-2.9 4.2l-5 5 1.7 1.7 5-5a3.1 3.1 0 0 0 4.2-2.9l-1.9 1.3-1.4-1.4z')}</button>
        {#if viewer.popup === 'tools'}
          <div class="image-popover end" role="menu" aria-label="Tools">
            <button type="button" role="menuitem" disabled={!viewer.shown} onclick={() => tool('rotate-right')}>Rotate Right<kbd>R</kbd></button>
            <button type="button" role="menuitem" disabled={!viewer.shown} onclick={() => tool('rotate-left')}>Rotate Left<kbd>Shift+R</kbd></button>
            <button type="button" role="menuitem" disabled={!viewer.shown} onclick={() => tool('flip-horizontal')}>Flip Horizontally<kbd>M</kbd></button>
            <button type="button" role="menuitem" disabled={!viewer.shown} onclick={() => tool('flip-vertical')}>Flip Vertically<kbd>L</kbd></button>
            <hr />
            <button type="button" role="menuitem" disabled={!viewer.shown} onclick={() => tool('copy-image')}>Copy Image<kbd>Ctrl+C</kbd></button>
            <button type="button" role="menuitem" onclick={() => tool('rename')}>Rename…<kbd>F2</kbd></button>
            <button type="button" role="menuitem" onclick={() => tool('trash')}>Move to Trash<kbd>Delete</kbd></button>
            <hr />
            <button type="button" role="menuitem" disabled={viewer.siblings.length < 2} onclick={() => tool('slideshow')}>Presentation<kbd>F5</kbd></button>
          </div>
        {/if}
      </span>
      <button type="button" class="icon" aria-label="More image actions" title="Menu" aria-haspopup="menu"
        onclick={(event) => { const box = event.currentTarget.getBoundingClientRect(); void viewer.menu({ x: box.left, y: box.bottom }); }}>
        {@render icon('M3 4.5h10M3 8h10M3 11.5h10')}</button>
    </div>
  </header>
  {#if editError}<p class="image-alert" role="alert">{editError}</p>{/if}
  <div class="image-body">
    {#if stripShown}
      <!-- The thumbnails of the folder, beside the picture as in gThumb's viewer (data/ui/viewer.ui, thumbnail list). -->
      <aside class="image-strip" aria-label="Thumbnails" style:width={`${stripWidth}px`} use:controls>
        <div class="image-strip-list" bind:this={strip} bind:clientWidth={stripInner} bind:clientHeight={stripHeight} onscroll={(event) => { stripTop = event.currentTarget.scrollTop; }}>
          <div class="image-strip-track" style:height={`${rows * cell + 2 * STRIP_PAD}px`}>
            {#each thumbs as thumb (thumb.entry.path)}
              <button type="button" class="image-thumb" class:current={thumb.index === current} aria-label={thumb.entry.name} title={thumb.entry.name}
                aria-current={thumb.index === current ? 'true' : undefined} style:width={`${cell}px`} style:height={`${cell}px`}
                style:left={`${STRIP_PAD + (thumb.index % columns) * cell}px`} style:top={`${STRIP_PAD + Math.floor(thumb.index / columns) * cell}px`}
                onclick={() => viewer.go(thumb.entry.path, thumb.index > current ? 1 : -1)}>
                <span class="image-thumb-card"><FolderThumb entry={thumb.entry} load={path => desktop.files.thumbnail(path)} /></span>
              </button>
            {/each}
          </div>
        </div>
      </aside>
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="image-strip-resizer" onpointerdown={resizeStrip}></div>
    {/if}
    <div class="image-main">
      {#if editing && editSession}
        {#await import('./ImageEditorSurface.svelte') then module}
          <module.default {tabId} {desktop} session={editSession} {active} {focused} {onfocus} ondone={leaveEditor} />
        {:catch cause}<p class="image-alert" role="alert">Could not open image editor: {String(cause)}</p>{/await}
      {/if}
      <!-- The scrollable image region accepts keyboard scrolling as well as pointer panning. -->
      <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
      <div class="image-viewport" bind:this={host} role="region" aria-label="Image canvas" tabindex="0"
        onscroll={(event) => { scrolled = { left: event.currentTarget.scrollLeft, top: event.currentTarget.scrollTop }; viewer.remember(true); }}
        onpointerdown={pointerdown} onpointermove={pan} onpointerup={release} onpointercancel={release} onlostpointercapture={release}
        ondblclick={(event) => { if (event.button === 0) viewer.run('fullscreen'); }}
        onauxclick={(event) => { if (event.button === 1) { event.preventDefault(); viewer.toggleActual(); } }}
        oncontextmenu={(event) => { event.preventDefault(); void viewer.menu({ x: event.clientX, y: event.clientY }); }}>
        {#if viewer.shown}
          <div class="image-stage" class:pannable={viewer.panX || viewer.panY} style:width={`${viewer.stage.width}px`} style:height={`${viewer.stage.height}px`}>
            <img bind:this={picture} src={viewer.shown.url} alt={name} draggable="false" class:crisp={viewer.scale > CRISP_SCALE}
              style:width={`${viewer.shown.width * viewer.scale}px`} style:height={`${viewer.shown.height * viewer.scale}px`}
              style:transform={`translate(-50%, -50%) ${orientationTransform(viewer.orientation)}`} />
          </div>
        {:else if viewer.error}<p role="alert">Could not open this image. {viewer.error}</p>
        {:else}<p role="status">Opening image…</p>{/if}
      </div>
      {#if !editing}
        <!-- Where the picture stands in its folder, with the steps to its neighbours (gThumb data/ui/viewer-status.ui). -->
        <div class="image-float image-status" use:floating>
          <span class="image-position">{#if place.length === 2}<span>{place[0]}</span><span class="dim">{` / ${place[1]}`}</span>{/if}</span>
          <button type="button" class="icon" aria-label="Previous picture" title="Previous File (Left)" disabled={viewer.siblings.length < 2} onclick={() => viewer.step(-1)}>{@render icon('M10 3 5 8l5 5')}</button>
          <button type="button" class="icon" aria-label="Next picture" title="Next File (Right)" disabled={viewer.siblings.length < 2} onclick={() => viewer.step(1)}>{@render icon('m6 3 5 5-5 5')}</button>
          {#if viewer.playing}
            <button type="button" class="icon" aria-label={viewer.paused ? 'Resume presentation' : 'Pause presentation'} title={viewer.paused ? 'Resume (Space)' : 'Pause (Space)'}
              onclick={() => viewer.pauseShow()}>{@render icon(viewer.paused ? 'M5 3.5v9l7-4.5z' : 'M5.5 3.5v9m5-9v9')}</button>
          {/if}
        </div>
        <!-- The zoom bar (gThumb data/ui/image-viewer.ui): the size seen, out and in, the slider, the two switches, the ways of fitting, and how transparency is shown. -->
        <div class="image-float image-zoombar" use:floating>
          <span class="image-percent">{#if viewer.shown}{zoomLabel(viewer.scale)}{/if}</span>
          <button type="button" class="icon" aria-label="Zoom out" title="Zoom Out (−)" disabled={!viewer.shown} onclick={(event) => viewer.zoomBy(-1, event.altKey)}>{@render icon('M3.5 8h9')}</button>
          <button type="button" class="icon" aria-label="Zoom in" title="Zoom In (+)" disabled={!viewer.shown} onclick={(event) => viewer.zoomBy(1, event.altKey)}>{@render icon('M3.5 8h9M8 3.5v9')}</button>
          <input type="range" aria-label="Zoom" min="0" max={SLIDER_MAX} step="0.1" disabled={!viewer.shown} value={viewer.slider}
            oninput={(event) => viewer.slide(Number(event.currentTarget.value))} onchange={() => host.focus({ preventScroll: true })} />
          <button type="button" class="text" aria-pressed={viewer.zoom === 1} title="Actual size (1)" disabled={!viewer.shown} onclick={() => viewer.toggleActual()}>100%</button>
          <button type="button" class="text" aria-pressed={viewer.zoom === 'fit'} title="Full Image (X)" disabled={!viewer.shown} onclick={() => viewer.toggleFull()}>Full Image</button>
          <select aria-label="Image zoom" title="Zoom" disabled={!viewer.shown} value={String(viewer.zoom)} onchange={(event) => chooseZoom(event.currentTarget.value)}>
            {#each AUTO_ZOOMS as mode}<option value={mode}>{AUTO_ZOOM_LABELS[mode]}</option>{/each}
            <hr />
            {#if typeof viewer.zoom === 'number' && !MENU_ZOOMS.includes(viewer.zoom)}<option value={String(viewer.zoom)}>{zoomLabel(viewer.zoom)}</option>{/if}
            {#each MENU_ZOOMS as value}<option value={String(value)}>{value * 100}%</option>{/each}
          </select>
          <span class="image-anchor">
            <button type="button" class="icon" aria-label="View options" title="Options" aria-haspopup="menu" aria-expanded={viewer.popup === 'options'} onclick={() => viewer.togglePopup('options')}>
              <svg viewBox="0 0 16 16" aria-hidden="true" class="dots"><path d="M8 3.5h.01M8 8h.01M8 12.5h.01"/></svg></button>
            {#if viewer.popup === 'options'}
              <div class="image-popover end up" role="menu" aria-label="View options">
                <span class="image-popover-title">Transparency</span>
                {#each IMAGE_TRANSPARENCIES as style}
                  <button type="button" role="menuitemradio" aria-checked={viewerPreferences.transparency === style} onclick={() => setTransparency(style)}>{TRANSPARENCY_LABELS[style]}</button>
                {/each}
              </div>
            {/if}
          </span>
        </div>
        {#if viewer.notice}<span class="image-notice" role="status">{viewer.notice}</span>{/if}
      {/if}
    </div>
    {#if viewerPreferences.information && !editing && !viewer.fullscreen}
      <aside class="image-info" aria-label="Image information">
        <h2>File</h2>
        <dl>{#each fileRows as [label, value] (label)}<dt>{label}</dt><dd>{value}
          {#if label === 'Folder'}
            <span class="image-info-actions">
              <button type="button" onclick={() => void copyText(file.path, 'Path copied')}>Copy Path</button>
              <button type="button" onclick={() => viewer.run('reveal')}>Open Folder</button>
            </span>
          {/if}</dd>{/each}</dl>
        {#if cameraRows.length}
          <h2>Metadata</h2>
          <dl>{#each cameraRows as [label, value] (label)}<dt>{label}</dt><dd>{value}
            {#if label === 'Location' && coordinates}
              <span class="image-info-actions"><button type="button"
                onclick={() => desktop.openLink(`https://www.openstreetmap.org/?mlat=${coordinates.latitude}&mlon=${coordinates.longitude}#map=15/${coordinates.latitude}/${coordinates.longitude}`)}>View on OpenStreetMap</button></span>
            {/if}</dd>{/each}</dl>
        {/if}
      </aside>
    {/if}
  </div>
  {#if viewer.dialog === 'trash'}
    <div class="project-confirm" role="alertdialog" aria-modal="true" aria-labelledby={`image-trash-${tabId}`} use:confirmationFocus={() => { viewer.dialog = null; }}>
      <strong id={`image-trash-${tabId}`}>Move “{imageName(viewer.path)}” to Trash?</strong>
      <span>You can restore it from Trash.</span>
      <!-- Moving to Trash comes first for the keyboard: Delete, Enter clears a picture. It still stands on the right. -->
      <div class="image-confirm-buttons"><button type="button" class="danger" onclick={() => void viewer.trash()}>Move to Trash</button>
        <button type="button" class="ghost" onclick={() => { viewer.dialog = null; }}>Cancel</button></div>
    </div>
  {:else if viewer.dialog === 'rename'}
    <div class="project-confirm" role="dialog" aria-modal="true" aria-labelledby={`image-rename-${tabId}`}>
      <strong id={`image-rename-${tabId}`}>Rename “{imageName(viewer.path)}”</strong>
      <input class="image-rename" aria-label="New name" spellcheck="false" bind:value={viewer.draft} use:stem onkeydown={renameKey} />
      {#if viewer.dialogError}<span class="image-dialog-error">{viewer.dialogError}</span>{/if}
      <div><button type="button" class="ghost" onclick={() => { viewer.dialog = null; }}>Cancel</button>
        <button type="button" onclick={() => void viewer.rename()}>Rename</button></div>
    </div>
  {/if}
</section>

<style>
  .image-surface { grid-column: 2; grid-row: 3; position: relative; display: flex; flex-direction: column; min-width: 0; min-height: 0;
    --image-ground: var(--app-chrome); color: var(--app-text); background: var(--app-chrome); font-size: 12px; }
  /* The picture stands on the theme's own tone, the same in the viewer and the editor. gThumb's near-black
     (vendor/gthumb/data/css/style.css, .image-view) and two fixed tones are in the View menu. */
  .image-surface[data-background="dark"]:not(.editing) { --image-ground: #111; }
  .image-surface[data-background="light"] { --image-ground: #f4f4f1; }
  .image-surface[data-background="neutral"] { --image-ground: #808080; }
  /* Over the whole window, above the tab strip and the sidebar. */
  .fullscreen { position: fixed; inset: 0; z-index: 300; }
  .inactive { visibility: hidden; pointer-events: none; }

  .image-header { position: relative; z-index: 4; display: flex; align-items: center; gap: 8px; min-height: 34px; padding: 3px 8px; border-bottom: 1px solid var(--app-border); background: var(--app-chrome); }
  .image-header-side { display: flex; flex: 1 1 0; align-items: center; gap: 2px; min-width: 0; }
  .image-header-side.end { justify-content: flex-end; }
  .image-title { display: flex; flex: 0 1 auto; align-items: baseline; gap: 8px; min-width: 0; white-space: nowrap; }
  .image-name { min-width: 0; overflow: hidden; font-weight: 600; text-overflow: ellipsis; }
  .image-modified, .image-dimensions { flex: none; color: var(--app-muted-text); font-variant-numeric: tabular-nums; }
  /* In full screen the header lies over the picture and comes and goes with the other controls. */
  .fullscreen > .image-header { position: absolute; top: 0; right: 0; left: 0; border-bottom: 0; transition: opacity .18s; }
  .fullscreen:not(.chrome) > .image-header:not(:focus-within) { opacity: 0; }

  button.icon, button.text, .image-zoombar select { color: var(--app-text); border: 1px solid transparent; border-radius: 6px; background: transparent; font: inherit; }
  button.icon { display: grid; flex: none; place-items: center; width: 28px; height: 26px; padding: 0; }
  button.text { flex: none; padding: 4px 8px; white-space: nowrap; }
  button.icon:hover:not(:disabled), button.text:hover:not(:disabled), .image-zoombar select:hover:not(:disabled) { background: var(--app-hover); }
  button.icon:disabled, button.text:disabled { opacity: var(--app-disabled-opacity, .4); }
  button.icon[aria-pressed="true"], button.text[aria-pressed="true"], button.icon[aria-expanded="true"] { background: var(--app-hover); border-color: var(--app-border); }
  svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
  svg.dots { stroke-width: 2.4; }

  .image-alert { margin: 0; padding: 6px 10px; color: var(--app-danger-text); border-bottom: 1px solid var(--app-border); background: var(--app-chrome); }
  .image-body { display: flex; flex: 1 1 0; min-width: 0; min-height: 0; }
  .image-main { position: relative; display: flex; flex: 1 1 0; flex-direction: column; min-width: 0; min-height: 0; background: var(--image-ground); }
  .editing .image-main { background: var(--app-chrome); }
  .editing .image-viewport { display: none; }
  /* No scrollbars, as in gThumb: a picture larger than the view is moved by dragging it, with the keys, or in the overview. */
  .image-viewport { flex: 1 1 0; min-width: 0; min-height: 0; overflow: auto; position: relative; touch-action: none; scrollbar-width: none; outline: 0; color: var(--app-text); }
  .image-surface:is([data-background="dark"], [data-background="neutral"]) .image-viewport { color: #d8d8d8; }
  .fullscreen:not(.chrome) .image-viewport, .fullscreen:not(.chrome) .image-stage { cursor: none; }
  .image-viewport > p { margin: 0; padding: 24px; }
  .image-stage { position: relative; }
  .image-stage.pannable { cursor: grab; }
  .image-stage.pannable:active { cursor: grabbing; }
  .image-stage img { position: absolute; left: 50%; top: 50%; max-width: none; user-select: none; }
  /* Above 250 % a picture pixel is a sharp square, not a blur. */
  .image-stage img.crisp { image-rendering: pixelated; }
  /* gThumb's checks: 14 pixel squares of two greys (ImageView.vala, transparency). */
  [data-transparency="checkerboard"] .image-stage img { background: repeating-conic-gradient(#a8a8a8 0% 25%, #545454 0% 50%) 0 0 / 28px 28px; }
  [data-transparency="white"] .image-stage img { background: #fff; }
  [data-transparency="black"] .image-stage img { background: #000; }

  /* The controls over the picture: opaque boxes with round corners, 24 pixels from the edges (gThumb style.css .viewer-status, .mediabar; viewer-status.ui, image-viewer.ui). */
  .image-float { position: absolute; z-index: 2; display: flex; align-items: center; gap: 6px; padding: 6px; border: 1px solid var(--app-strong-border, var(--app-border)); border-radius: 12px;
    color: var(--app-text); background: var(--app-surface); box-shadow: 0 2px 10px rgba(0, 0, 0, .18); white-space: nowrap; transition: opacity .18s; }
  .image-surface:not(.chrome) .image-float:not(:focus-within) { opacity: 0; }
  @media (prefers-reduced-motion: reduce) { .image-float, .fullscreen > .image-header { transition: none; } }
  .image-status { top: 24px; right: 24px; padding-left: 14px; }
  .fullscreen .image-status { top: 58px; }
  .image-position { min-width: 3em; font-variant-numeric: tabular-nums; text-align: center; }
  .image-position .dim { color: var(--app-muted-text); white-space: pre; }
  .image-zoombar { bottom: 24px; left: 50%; max-width: calc(100% - 24px); padding-left: 18px; transform: translateX(-50%); }
  .image-percent { min-width: 6ch; font-variant-numeric: tabular-nums; }
  .image-zoombar input[type="range"] { flex: 0 1 200px; width: 200px; min-width: 60px; accent-color: var(--app-accent); }
  /* The ways of fitting open from an arrow: the list is the control, its current entry is told by the bar. */
  .image-zoombar select { flex: none; width: 28px; height: 26px; padding: 0; color: transparent; appearance: none; cursor: default;
    background: center / 16px 16px no-repeat url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23888' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m4 6 4 4 4-4'/%3E%3C/svg%3E"); }
  .image-zoombar select option { color: var(--app-text); background: var(--app-surface); }
  .image-notice { position: absolute; z-index: 2; bottom: 84px; left: 50%; max-width: calc(100% - 48px); padding: 6px 12px; overflow: hidden; border-radius: 8px;
    color: #f2f2f2; background: rgba(20, 20, 20, .86); text-overflow: ellipsis; white-space: nowrap; transform: translateX(-50%); pointer-events: none; }

  .image-anchor { position: relative; display: inline-flex; }
  .image-popover { position: absolute; z-index: 6; top: calc(100% + 6px); left: 0; display: flex; flex-direction: column; min-width: 190px; padding: 6px; border: 1px solid var(--app-strong-border, var(--app-border));
    border-radius: 10px; color: var(--app-text); background: var(--app-surface); box-shadow: 0 6px 24px rgba(0, 0, 0, .32); }
  .image-popover.end { right: 0; left: auto; }
  .image-popover.up { top: auto; bottom: calc(100% + 10px); }
  .image-popover > button { display: flex; align-items: center; justify-content: space-between; gap: 24px; padding: 6px 10px; color: inherit; border: 0; border-radius: 6px; background: transparent; font: inherit; text-align: left; white-space: nowrap; }
  .image-popover > button:hover:not(:disabled) { background: var(--app-hover); }
  .image-popover > button:disabled { opacity: var(--app-disabled-opacity, .4); }
  .image-popover > button[aria-checked="true"]::after { content: "✓"; }
  .image-popover kbd { color: var(--app-muted-text); font: inherit; }
  .image-popover hr { width: 100%; margin: 4px 0; border: 0; border-top: 1px solid var(--app-border); }
  .image-popover-title { padding: 4px 10px; color: var(--app-muted-text); font-size: 11px; }
  .image-popover.overview { align-items: center; gap: 8px; padding: 10px; }
  .overview-picture { position: relative; overflow: hidden; background: #111; cursor: crosshair; touch-action: none; }
  .overview-picture img { position: absolute; left: 50%; top: 50%; max-width: none; pointer-events: none; }
  .overview-area { position: absolute; box-sizing: border-box; border: 1.5px solid #fff; outline: 1px solid rgba(0, 0, 0, .7); background: rgba(255, 255, 255, .12); pointer-events: none; }
  .overview-zoom { display: flex; align-items: center; gap: 4px; }
  .overview-zoom input { width: 110px; accent-color: var(--app-accent); }

  .image-strip { flex: none; min-width: 0; min-height: 0; background: var(--app-chrome); }
  .image-strip-list { height: 100%; overflow-x: hidden; overflow-y: auto; scrollbar-width: thin; }
  .image-strip-track { position: relative; }
  /* gThumb's cell: a card with a hairline border and round corners, the picture scaled down inside it (style.css, .file-grid). */
  .image-thumb { position: absolute; padding: 4px; border: 0; background: transparent; cursor: pointer; }
  .image-thumb-card { display: block; box-sizing: border-box; width: 100%; height: 100%; padding: 6px; border: 1px solid color-mix(in srgb, currentColor 10%, transparent); border-radius: 10px; }
  .image-thumb:hover .image-thumb-card { background: var(--app-hover); }
  .image-thumb.current .image-thumb-card { border-color: var(--app-accent); background: color-mix(in srgb, var(--app-accent) 22%, transparent); }
  .image-thumb :global(.folder-thumb img) { box-shadow: none; }
  .image-strip-resizer { flex: none; width: 5px; margin-left: -2px; border-left: 1px solid var(--app-border); cursor: col-resize; touch-action: none; z-index: 1; }
  .image-strip-resizer:hover { border-left-color: var(--app-accent); }

  .image-info { flex: none; width: 300px; min-height: 0; overflow: auto; padding: 12px 14px; border-left: 1px solid var(--app-border); background: var(--app-chrome); }
  .image-info h2 { margin: 14px 0 6px; font-size: 12px; font-weight: 700; }
  .image-info h2:first-child { margin-top: 0; }
  dl { margin: 0; }
  dt { margin-top: 8px; color: var(--app-muted-text); font-size: 11px; }
  dt:first-child { margin-top: 0; }
  dd { margin: 0; overflow-wrap: anywhere; user-select: text; }
  .image-info-actions { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
  .image-info-actions button { padding: 2px 8px; color: var(--app-text); border: 1px solid var(--app-border); border-radius: 6px; background: var(--app-surface); font: inherit; font-size: 11px; }
  .image-info-actions button:hover { background: var(--app-hover); }
  .image-confirm-buttons { flex-direction: row-reverse; justify-content: flex-start; }
  .image-rename { padding: 4px 6px; color: var(--app-text); border: 1px solid var(--app-strong-border); border-radius: 3px; background: var(--app-surface); font: inherit; }
  .image-dialog-error { color: var(--app-danger-text); }
</style>
