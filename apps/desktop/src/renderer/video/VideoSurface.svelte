<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import type { DocumentSnapshot } from '../../core/document/document';
  import { parentFolder } from '../../core/files/folder-presentation';
  import { isVideoDocument } from '../../core/document/document-profile';
  import { neighbour, siblingMedia, siblingOrder } from '../../core/image/image-siblings';
  import type { ReadingPosition, VideoReadingPosition } from '../../core/reading/reading-position';
  import type { CueSpan } from '../../core/video/subtitle/cue-markup';
  import { bindingHelp, videoAction, videoBinding, type VideoAction } from '../../core/video/video-bindings';
  import { errorReason } from '../../core/ui/error-reason';
  import { keyLabel, mpvKeyName, mpvWheelName } from '../../core/video/video-keys';
  import { isSubtitleName } from '../../core/video/video-tracks';
  import type { VideoPort } from '../ports/desktop-port';
  import type { AppActions } from '../ports/ui-actions';
  import { tree } from '../project/explorer/explorer-tree-state.svelte';
  import { project } from '../project/project-state.svelte';
  import NativeOverlay from '../shell/NativeOverlay.svelte';
  import { carryFullScreen, fullScreenCarried, takeFullScreen } from '../workspace/media-fullscreen';
  import { view } from '../workspace/workspace-view.svelte';
  import { zoomState } from '../zoom-state.svelte';
  import { ElementEngine } from './element-engine';
  import { MpvEngine } from './mpv-engine';
  import SubtitleOverlay from './SubtitleOverlay.svelte';
  import VideoControls from './VideoControls.svelte';
  import VideoIcon from './VideoIcon.svelte';
  import VideoPreferences from './VideoPreferences.svelte';
  import { VideoPlayer, type VideoPopup } from './video-player.svelte';
  import { enginePreferences, playerPreferences, rememberPlayerPreferences } from './video-state.svelte';

  /**
   * The video player of a tab. Its look and behaviour are Cine's (vendor/cine): the picture fills the tab, the
   * controls lie over its lower edge and leave when the pointer rests, keys go to mpv by Cine's table. Playing is
   * done by an engine of video-engine.ts; this file is the window around it.
   */
  let { tabId, document: file, initialPosition, desktop, actions, onposition, active, focused, onfocus }: {
    tabId: string; document: DocumentSnapshot; initialPosition?: ReadingPosition; desktop: VideoPort; actions: Pick<AppActions, 'imageNavigate' | 'openFolder'>;
    active: boolean; focused: boolean; onfocus(): void; onposition(position: VideoReadingPosition): void;
  } = $props();

  /** Cine's times (window.py): the controls leave this long after the pointer last moved; a held key or button doubles the speed after this long. */
  const HIDE_MS = 2000, HOLD_MS = 500;
  /** A second press within this time makes a double click, which is full screen and not two pauses. */
  const DOUBLE_MS = 250;
  const player = new VideoPlayer();
  let section: HTMLElement;
  let stage: HTMLDivElement;
  let canvas: HTMLCanvasElement;
  let element: HTMLVideoElement;
  let popup = $state<VideoPopup>(null);
  let fullscreen = $state(false);
  let chrome = $state(true);
  let help = $state(false);
  let preferences = $state(false);
  /** The press that is now a click also gave the player the keyboard (Cine's "Focus/Play/Pause" then only focuses). */
  let tookFocus = false;
  let notice = $state('');
  let message = $state('');
  let cues = $state.raw<CueSpan[][]>([]);
  let indicator = $state<{ icon: 'play' | 'pause'; turn: number } | null>(null);
  let siblings = $state.raw<string[]>([]);
  let stageHeight = $state(0);
  let ground = $state('#000000');
  let opened = $state(false);
  let shownPath = untrack(() => file.path);
  let lastSaved = -1;
  let size: { width: number; height: number } | null = null;
  let dead = false;
  let hideTimer = 0, clickTimer = 0, holdTimer = 0, messageTimer = 0, noticeTimer = 0;
  let heldBy: 'pointer' | 'space' | null = null, holdStarted: 'pointer' | 'space' | null = null, speedBefore = 1;
  let pointerOnControls = false, closedPopup = false, swallowClick = false;

  const kind = $derived(player.engine?.kind ?? null);
  const zoom = $derived(zoomState.tabs?.[tabId] ?? 100);
  const order = $derived(siblingOrder(parentFolder(file.path),
    view.folderTabs.map(tab => ({ path: tab.path, view: tab.view, focused: view.groups.some(group => group.id === view.focusedGroupId && group.activeId === tab.id) })),
    project.folder ? { root: project.folder.path, sort: tree.sort } : null));
  /** A pale surround (a light theme): Cine's white controls then need the darker ground of its high-contrast style to be read. */
  const pale = $derived.by(() => {
    const [red, green, blue] = [1, 3, 5].map(at => Number.parseInt(ground.slice(at, at + 2), 16) / 255);
    return .2126 * red + .7152 * green + .0722 * blue > .4;
  });
  const waiting = $derived(opened ? !player.stopped && !player.failure && (!player.ready || player.buffering) : true);
  const shortcuts = bindingHelp();

  // --- the engine ---------------------------------------------------------------------------------------------
  /** The theme's canvas colour as `#rrggbb`: mpv paints it around the picture. Black in full screen, as in a cinema. */
  function surround(): string {
    if (fullscreen) return '#000000';
    const probe = document.createElement('canvas');
    probe.width = probe.height = 1;
    const context = probe.getContext('2d');
    if (!context) return '#000000';
    context.fillStyle = getComputedStyle(section).getPropertyValue('--app-canvas').trim() || '#000000';
    context.fillRect(0, 0, 1, 1);
    const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
    return `#${[red, green, blue].map(value => value.toString(16).padStart(2, '0')).join('')}`;
  }
  const startOf = (position: ReadingPosition | undefined) => position?.kind === 'video' && position.time > 0 ? position.time : 0;

  async function start() {
    opened = false; player.stopped = false; player.failure = '';
    const path = file.path, begin = startOf(initialPosition);
    shownPath = path;
    // A video opened while somebody is using the window plays. One that is already there when the window comes up
    // (a reload, a tab moved to a new window) waits where it was, unless the system asked for that file.
    const waits = !(navigator.userActivation?.isActive || navigator.userActivation?.hasBeenActive);
    ground = surround();
    let result: Awaited<ReturnType<typeof MpvEngine.open>> = { engine: null, requested: false };
    try {
      result = await MpvEngine.open(desktop.video, tabId, path, { ...(begin ? { start: begin } : {}), paused: waits, volume: playerPreferences.volume, mute: playerPreferences.mute,
        loop: playerPreferences.loop, subtitleScale: playerPreferences.subtitleScale, background: ground, locale: navigator.language, preferences: enginePreferences() }, canvas, player);
    } catch (error) { console.error('The video engine could not be started', error); }
    if (dead) { result.engine?.destroy(); return; }
    if (result.engine) {
      result.engine.clear(ground);
      player.engine = result.engine; player.mode = result.engine.mode;
      if (size) result.engine.resize(size.width, size.height);
      if (!active) result.engine.visible(false);
    } else {
      const engine = new ElementEngine(element, player, {
        url: target => desktop.mediaUrl(target), subtitles: target => desktop.video.sidecarSubtitles(target), locale: navigator.language,
        message: (text, duration) => { message = text; clearTimeout(messageTimer); messageTimer = window.setTimeout(() => message = '', duration); },
        cues: lines => cues = lines,
      }, playerPreferences);
      player.engine = engine; player.mode = null;
      engine.load(path, begin, waits && !result.requested);
    }
    opened = true;
    void list();
    // The tab moved to another file while the engine was starting.
    if (file.path !== path) load(file.path, startOf(initialPosition));
  }
  function load(path: string, begin: number) {
    shownPath = path; lastSaved = -1;
    player.reset();
    if (player.engine instanceof MpvEngine) player.engine.clear(ground);
    player.engine?.load(path, begin, false);
    void list();
  }
  // Previous and Next give the tab another file; the player and its engine stay.
  $effect(() => {
    const path = file.path, position = initialPosition;
    untrack(() => { if (opened && player.engine && path !== shownPath) load(path, startOf(position)); });
  });
  $effect(() => { const on = active; untrack(() => { player.engine?.visible(on); if (!on && fullscreen) void setFullScreen(false); }); });
  // The tab's zoom enlarges the picture inside its frame, as it does for a picture.
  $effect(() => { if (kind === 'mpv') player.set('video-zoom', Number(Math.log2(Math.max(10, zoom) / 100).toFixed(4))); });
  $effect(() => {
    fullscreen;
    untrack(() => { const next = surround(); if (next !== ground) { ground = next; if (kind === 'mpv') player.set('background-color', next); } });
  });
  // Where the reader is, for the next time this file is opened. A video watched to its end starts over.
  $effect(() => {
    const time = player.position, over = player.ended || (player.duration > 0 && time >= player.duration - 1);
    if (!active || !player.ready) return;
    untrack(() => {
      const kept = over ? 0 : time;
      if (Math.abs(kept - lastSaved) < .5) return;
      lastSaved = kept;
      onposition({ kind: 'video', time: kept });
    });
  });
  // The engine process keeps the screen on itself; the page's own element has to ask.
  $effect(() => { if (kind === 'element') desktop.video.keepAwake(tabId, active && player.ready && !player.paused); });

  // --- the folder's other videos ------------------------------------------------------------------------------
  async function list() {
    const path = shownPath;
    let entries: Awaited<ReturnType<typeof desktop.files.list>>['entries'] = [];
    try { entries = (await desktop.files.list(parentFolder(path))).entries; } catch { /* A folder that cannot be read has no other videos. */ }
    // Pictures too: the picture viewer of this tab shows them, and steps back here (core/image/image-siblings.ts).
    if (!dead && path === shownPath) siblings = siblingMedia(entries, order, path);
  }
  async function step(delta: -1 | 1) {
    await list();
    const target = neighbour(siblings, shownPath, delta, false);
    if (!target) return;
    // A picture is shown by another surface of this tab: full screen goes there with the step.
    const carry = fullscreen && !isVideoDocument(target);
    if (carry) carryFullScreen(tabId, () => void desktop.setImageFullScreen(false).catch(() => {}));
    const done = await actions.imageNavigate(tabId, target).catch(error => { say(errorReason(error)); return false; });
    if (carry && !done) takeFullScreen(tabId);
  }
  const hasPrevious = $derived(siblings.indexOf(file.path) > 0), hasNext = $derived(siblings.indexOf(file.path) >= 0 && siblings.indexOf(file.path) < siblings.length - 1);
  // A setting changed in the Preferences dialog reaches every video that is open, this one through its engine.
  $effect(() => { const settings = enginePreferences(); player.engine?.prefer(settings); });
  // The desktop's media controls show Previous and Next as the bar does.
  $effect(() => { player.engine?.steps(hasPrevious, hasNext); });

  // --- what the window does -----------------------------------------------------------------------------------
  function say(text: string) { notice = text; clearTimeout(noticeTimer); noticeTimer = window.setTimeout(() => notice = '', 4000); }
  async function setFullScreen(on: boolean) {
    if (on === fullscreen || dead) return;
    fullscreen = on; reveal();
    try { fullscreen = await desktop.setImageFullScreen(on); } catch { fullscreen = false; }
  }
  /** Shows the controls; they leave again when the pointer has rested. */
  function reveal() {
    chrome = true;
    clearTimeout(hideTimer);
    hideTimer = window.setTimeout(rest, HIDE_MS);
  }
  function rest() {
    // Cine keeps them while a menu is open, the pointer is on them, or nothing plays (window.py:596-615).
    const kept = popup !== null || help || preferences || pointerOnControls || !player.ready || !!section.querySelector('[data-video-controls]')?.contains(document.activeElement);
    if (kept) { hideTimer = window.setTimeout(rest, HIDE_MS); return; }
    chrome = false;
  }
  /** Play or pause by the person's own hand, with Cine's sign in the middle of the picture. */
  function toggle() {
    if (!player.ready) return;
    indicator = { icon: player.paused ? 'play' : 'pause', turn: (indicator?.turn ?? 0) + 1 };
    player.toggle();
  }
  // A media key, the desktop's media controls, the lock screen (main/video/video-mpris.ts).
  player.onRemote = action => {
    if (dead) return;
    switch (action) {
      case 'play-pause': toggle(); break;
      case 'play': if (player.paused) toggle(); break;
      case 'pause': if (!player.paused) toggle(); break;
      case 'next': void step(1); break;
      case 'previous': void step(-1); break;
      // The desktop asked to see the player: its tab comes to the front of its group and takes the keyboard.
      case 'raise': onfocus(); section.focus({ preventScroll: true }); break;
    }
  };
  /** Double speed for as long as a key or button is held (Cine: window.py:1541-1580). */
  function hold(by: 'pointer' | 'space') {
    if (!player.ready || player.paused || heldBy) return;
    heldBy = by; speedBefore = player.speed;
    player.set('speed', 2);
    player.command('show-text', '2x ⏩︎', 3600000);
  }
  function letGo(by: 'pointer' | 'space'): boolean {
    if (holdStarted === by) { clearTimeout(holdTimer); holdStarted = null; }
    if (heldBy !== by) return false;
    heldBy = null;
    player.set('speed', speedBefore);
    player.command('show-text', '', 1);
    return true;
  }
  function act(action: VideoAction) {
    switch (action) {
      case 'fullscreen': void setFullScreen(!fullscreen); break;
      case 'leave-fullscreen': void setFullScreen(false); break;
      case 'controls': reveal(); break;
      case 'menu': void menu(null); break;
      case 'previous-file': void step(-1); break;
      case 'next-file': void step(1); break;
    }
  }
  async function add(kind: 'sub' | 'audio', path?: string) {
    try { if (!await player.engine?.addTrack(kind, path) && path) say('That file could not be added.'); }
    catch (error) { say(`That file could not be added: ${errorReason(error)}`); }
  }
  async function menu(point: { x: number; y: number } | null) {
    const command = await desktop.video.showMenu({ ready: player.ready, paused: player.paused, previous: hasPrevious, next: hasNext, fullscreen,
      screenshots: player.abilities.screenshots, tracks: player.abilities.addTracks }, shownPath, point).catch(() => null);
    switch (command) {
      case 'play-pause': toggle(); break;
      case 'previous': void step(-1); break;
      case 'next': void step(1); break;
      case 'fullscreen': void setFullScreen(!fullscreen); break;
      case 'screenshot': player.command('screenshot'); break;
      case 'add-subtitle': void add('sub'); break;
      case 'reveal': void actions.openFolder(parentFolder(shownPath), { selection: [shownPath] }).catch(error => say(errorReason(error))); break;
      case 'open-external': void desktop.files.open(shownPath).catch(error => say(errorReason(error))); break;
      case 'preferences': preferences = true; break;
      case 'shortcuts': help = true; break;
      default: break;
    }
  }

  // --- pointer ------------------------------------------------------------------------------------------------
  /** A press anywhere in the player gives it the keyboard; a field of the options keeps its own. */
  function engage(event: PointerEvent) {
    tookFocus = !focused || !document.hasFocus() || !section.contains(document.activeElement);
    onfocus();
    const target = event.target as Element;
    closedPopup = false;
    // A press outside an open menu closes it, and does nothing else.
    if (popup && !target.closest('.anchor')) { popup = null; closedPopup = true; }
    if (!target.closest('input, select, textarea, [role="dialog"]')) section.focus({ preventScroll: true });
  }
  /** A pressed button must not take the keyboard from the player: Space then still means play. */
  function keepKeyboard(event: MouseEvent) {
    const target = event.target as Element;
    if (target.closest('[data-video-controls] button') && !target.closest('[role="dialog"]')) event.preventDefault();
  }
  function stageDown(event: PointerEvent) {
    if (event.button === 1) { event.preventDefault(); void setFullScreen(!fullscreen); return; }
    if (event.button !== 0 || closedPopup) return;
    holdStarted = 'pointer';
    clearTimeout(holdTimer);
    holdTimer = window.setTimeout(() => { holdStarted = null; hold('pointer'); }, HOLD_MS);
  }
  function stageUp(event: PointerEvent) { if (event.button === 0 && letGo('pointer')) swallowClick = true; }
  function stageClick(event: MouseEvent) {
    if (swallowClick || closedPopup) { swallowClick = closedPopup = false; return; }
    if (event.detail >= 2) { clearTimeout(clickTimer); clickTimer = 0; void setFullScreen(!fullscreen); return; }
    clearTimeout(clickTimer);
    // Cine's Primary Click: play or pause, the same but not with the click that brought the keyboard here, or nothing.
    const plays = playerPreferences.primaryClick === 'play' || (playerPreferences.primaryClick === 'focus-play' && !tookFocus);
    if (plays) clickTimer = window.setTimeout(() => { clickTimer = 0; toggle(); }, DOUBLE_MS);
  }
  /** Cine's Secondary Click: the menu, play or pause, or nothing. The menu key opens the menu whatever is chosen. */
  function secondary(event: MouseEvent) {
    const target = event.target as Element;
    if (target.closest('input[type="text"], input[type="number"]')) return;
    event.preventDefault();
    // A menu asked for by the keyboard has no button; in a dialog and on the controls the button means their menu.
    const pointed = event.button === 2 && !!target.closest('.video-stage');
    // As with the other button, the press that closed an open menu does nothing else.
    if (pointed && closedPopup && playerPreferences.secondaryClick !== 'menu') { closedPopup = false; return; }
    if (pointed && playerPreferences.secondaryClick === 'play') { toggle(); return; }
    if (pointed && playerPreferences.secondaryClick === 'none') return;
    void menu({ x: event.clientX, y: event.clientY });
  }
  function wheel(event: WheelEvent) {
    if ((event.target as Element).closest('.video-popover, [role="dialog"]')) return;
    const name = mpvWheelName(event);
    if (!name || !videoBinding(name) || !player.engine) return;
    event.preventDefault();
    player.engine.key('keypress', name);
  }
  const subtitleFiles = (event: DragEvent) => [...event.dataTransfer?.files ?? []].filter(dropped => isSubtitleName(dropped.name));
  /** Subtitle files dropped on the picture are added to it; the window's own drop handling leaves them to this (project/folder-drop.ts). */
  function drop(event: DragEvent) {
    const files = subtitleFiles(event);
    if (!files.length || !player.abilities.addTracks || !player.ready) return;
    event.preventDefault();
    for (const dropped of files) { const path = desktop.pathForFile(dropped); if (path) void add('sub', path); }
  }

  // --- keys ---------------------------------------------------------------------------------------------------
  function keydown(event: KeyboardEvent) {
    if (!active || !focused || dead || event.defaultPrevented) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target && target !== document.body && !section.contains(target)) return;
    if (event.key === 'Escape' && (help || preferences || popup)) { event.preventDefault(); help = preferences = false; popup = null; section.focus({ preventScroll: true }); return; }
    if (help || preferences) return;
    if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
    // A focused button answers Space and Enter itself.
    if (target?.closest('button') && (event.code === 'Space' || event.code === 'Enter')) return;
    const name = mpvKeyName(event);
    if (!name) return;
    const action = videoAction(name);
    if (action) {
      // Escape reaches the window twice: the key itself, then the application's command for it.
      if (action === 'leave-fullscreen' && (!fullscreen || !event.isTrusted)) return;
      // Tab and Enter show the controls and then do what they always do: move to them, press one.
      if (action !== 'controls') event.preventDefault();
      act(action);
      return;
    }
    const binding = videoBinding(name);
    if (!binding || !player.engine) return;
    event.preventDefault();
    if (name === 'SPACE') {
      if (event.repeat || holdStarted === 'space' || heldBy === 'space') return;
      holdStarted = 'space';
      clearTimeout(holdTimer);
      holdTimer = window.setTimeout(() => { holdStarted = null; if (player.paused) toggle(); else hold('space'); }, HOLD_MS);
      return;
    }
    if (event.repeat && binding.repeat === false) return;
    if (binding.command === 'cycle pause') toggle(); else player.engine.key('keypress', name);
  }
  function keyup(event: KeyboardEvent) {
    if (event.code !== 'Space') return;
    const started = holdStarted === 'space';
    if (letGo('space') || !started) return;
    // Released before it counted as held: an ordinary press.
    if (active && focused) toggle();
  }

  onMount(() => {
    void start();
    const observer = new ResizeObserver(entries => {
      const entry = entries[0], box = entry.devicePixelContentBoxSize?.[0];
      const width = Math.round(box ? box.inlineSize : entry.contentRect.width * devicePixelRatio), height = Math.round(box ? box.blockSize : entry.contentRect.height * devicePixelRatio);
      stageHeight = entry.contentRect.height;
      if (width < 1 || height < 1) return;
      size = { width, height };
      player.engine?.resize(width, height);
    });
    try { observer.observe(stage, { box: 'device-pixel-content-box' }); } catch { observer.observe(stage); }
    // A theme change moves the canvas colour: the root element's attributes carry the theme.
    const theme = new MutationObserver(() => { const next = surround(); if (next !== ground) { ground = next; if (player.engine?.kind === 'mpv') player.set('background-color', next); } });
    theme.observe(document.documentElement, { attributes: true });
    const offFullScreen = desktop.onImageFullScreenLeft(() => { fullscreen = false; });
    // Arrived from a picture that was full screen: the window still is, and it is this player's now.
    if (takeFullScreen(tabId)) fullscreen = true;
    stage.addEventListener('wheel', wheel, { passive: false });
    reveal();
    return () => {
      dead = true;
      for (const timer of [hideTimer, clickTimer, holdTimer, messageTimer, noticeTimer]) clearTimeout(timer);
      observer.disconnect(); theme.disconnect(); offFullScreen();
      stage.removeEventListener('wheel', wheel);
      if (fullscreen && !fullScreenCarried(tabId)) void desktop.setImageFullScreen(false);
      if (player.engine?.kind === 'element') desktop.video.keepAwake(tabId, false);
      player.destroy();
    };
  });
  // The keyboard comes to a video shown with the focus nowhere (a launch with a file) or on the tab strip (its tab
  // was clicked): Space then plays at once. A text field or the Explorer keeps the keyboard it has.
  $effect(() => {
    if (!active || !focused) return;
    untrack(() => {
      const held = document.activeElement;
      if (!held || held === document.body || held.closest('.tab-strip')) section?.focus({ preventScroll: true });
    });
  });
</script>

<svelte:window onkeydown={keydown} onkeyup={keyup} />

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<section class="video-surface" class:inactive={!active} class:fullscreen class:chrome class:pale inert={!active} aria-hidden={!active} aria-label="Video reader" tabindex="-1" bind:this={section}
  data-video-ready={player.ready} data-video-engine={kind ?? ''} data-video-mode={player.mode ?? ''} data-video-paused={player.paused} data-video-decoder={player.decoder}
  data-video-subtitle={player.subtitle ?? ''} data-video-normalized={player.normalized} data-video-drop={player.abilities.addTracks && player.ready ? '' : undefined} style:--video-ground={fullscreen ? '#000' : undefined}
  onpointerdowncapture={engage} onmousedowncapture={keepKeyboard} onpointermove={reveal} onpointerleave={() => { pointerOnControls = false; }}
  oncontextmenu={secondary}
  ondrop={drop}
  onchange={event => { if ((event.target as Element).matches('input[type="range"]')) section.focus({ preventScroll: true }); }}>
  {#if fullscreen}<NativeOverlay />{/if}
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div class="video-stage" bind:this={stage} onpointerdown={stageDown} onpointerup={stageUp} onpointercancel={() => { letGo('pointer'); }} onclick={stageClick}>
    <canvas bind:this={canvas} hidden={kind !== 'mpv'} data-video-canvas></canvas>
    <!-- Subtitles are drawn by SubtitleOverlay: the element is given no caption track. -->
    <!-- svelte-ignore a11y_media_has_caption -->
    <video bind:this={element} hidden={kind !== 'element'} playsinline preload="auto" style:transform={zoom === 100 ? undefined : `scale(${zoom / 100})`}></video>
    {#if kind === 'element'}
      <SubtitleOverlay lines={cues} scale={player.subtitleScale} position={player.subtitlePosition} height={stageHeight} colour={playerPreferences.subtitleColor}
        font={playerPreferences.subtitleFont} box={playerPreferences.subtitleBackground ? playerPreferences.subtitleBackgroundColor : null} />
      {#if message}<div class="video-message">{message}</div>{/if}
    {/if}
    {#if player.ready && !player.hasPicture}<div class="video-sound" aria-hidden="true"><VideoIcon name="audio" size={72} /></div>{/if}
    {#if indicator}
      {#key indicator.turn}<div class="video-indicator" aria-hidden="true" onanimationend={() => indicator = null}><VideoIcon name={indicator.icon} size={44} /></div>{/key}
    {/if}
    {#if waiting}<div class="video-spinner" role="status" aria-label="Opening video"></div>{/if}
  </div>
  {#if player.failure || player.stopped}
    <div class="video-alert" role="alert">
      <VideoIcon name="warning" size={32} />
      <p>{player.stopped ? 'The video player stopped unexpectedly.' : 'Could not play this video.'}</p>
      {#if player.failure}<p class="reason">{player.failure}</p>{/if}
      <div>
        {#if player.stopped}<button type="button" onclick={() => void start()}>Start Again</button>{/if}
        <button type="button" onclick={() => void desktop.files.open(shownPath).catch(error => say(errorReason(error)))}>Open With Default Application</button>
      </div>
    </div>
  {/if}
  {#if notice}<div class="video-notice" role="status">{notice}</div>{/if}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="video-chrome" onpointerenter={() => pointerOnControls = true} onpointerleave={() => pointerOnControls = false}>
    <VideoControls {player} bind:popup {fullscreen} previous={hasPrevious} next={hasNext} remaining={playerPreferences.remaining}
      onprevious={() => void step(-1)} onnext={() => void step(1)} onfullscreen={() => void setFullScreen(!fullscreen)} onadd={kind => void add(kind)}
      onremaining={() => { playerPreferences.remaining = !playerPreferences.remaining; rememberPlayerPreferences(); }} />
  </div>
  {#if preferences}<VideoPreferences {desktop} {player} onclose={() => { preferences = false; section.focus({ preventScroll: true }); }} />{/if}
  {#if help}
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div class="video-help-shade" onclick={event => { if (event.target === event.currentTarget) help = false; }}>
      <div class="video-help" role="dialog" aria-modal="true" aria-label="Keyboard Shortcuts">
        <header><h2>Keyboard Shortcuts</h2><button type="button" aria-label="Close" onclick={() => help = false}>×</button></header>
        <dl>
          {#each shortcuts as row (row.label)}
            <div><dt>{row.label}</dt><dd>{#each row.keys as key (key)}<kbd>{keyLabel(key)}</kbd>{/each}</dd></div>
          {/each}
        </dl>
      </div>
    </div>
  {/if}
</section>

<style>
  .video-surface { grid-column: 2; grid-row: 3; position: relative; display: flex; min-width: 0; min-height: 0; overflow: hidden; outline: none;
    background: var(--video-ground, var(--app-canvas)); }
  .inactive { visibility: hidden; pointer-events: none; }
  /* Cine's own values for `prefers-contrast: more` (vendor/cine/src/style.css). */
  .pale { --video-shade: .8; --video-shade-middle: .46; }
  .fullscreen { position: fixed; inset: 0; z-index: 300; }
  /* Cine hides the pointer with the controls in full screen. */
  .fullscreen:not(.chrome) .video-stage { cursor: none; }
  .video-stage { position: relative; flex: 1; min-width: 0; min-height: 0; overflow: hidden; }
  canvas, video { position: absolute; inset: 0; width: 100%; height: 100%; outline: none; }
  video { object-fit: contain; }
  [hidden] { display: none; }

  /* The controls come and go in Cine's 300 milliseconds. */
  .video-chrome { transition: opacity .3s; }
  .video-surface:not(.chrome) .video-chrome:not(:focus-within) { opacity: 0; pointer-events: none; }
  @media (prefers-reduced-motion: reduce) { .video-chrome { transition: none; } }

  .video-indicator { position: absolute; top: 50%; left: 50%; display: grid; place-items: center; width: 84px; height: 84px; margin: -42px 0 0 -42px; color: #fff; border-radius: 50%;
    background: rgba(0, 0, 0, .5); filter: drop-shadow(0 1px 9px rgba(0, 0, 0, .66)); pointer-events: none; animation: video-indicator 385ms ease-out forwards; }
  @keyframes video-indicator { from { opacity: 1; transform: scale(.85); } to { opacity: 0; transform: scale(1.25); } }
  .video-sound { position: absolute; inset: 0; display: grid; place-items: center; color: var(--app-muted-text, var(--app-text)); opacity: .5; pointer-events: none; }
  /* Cine's spinner: white on a round dark ground. It waits a moment, so a file that opens at once shows none. */
  .video-spinner { position: absolute; top: 50%; left: 50%; width: 32px; height: 32px; margin: -26px 0 0 -26px; padding: 10px; border-radius: 50%; background: rgba(0, 0, 0, .5);
    opacity: 0; pointer-events: none; animation: video-appear 0s linear .4s forwards; }
  .video-spinner::after { content: ''; display: block; box-sizing: border-box; width: 100%; height: 100%; border: 3px solid rgba(255, 255, 255, .3); border-top-color: #fff; border-radius: 50%;
    animation: video-spin .9s linear infinite; }
  @keyframes video-appear { to { opacity: 1; } }
  @keyframes video-spin { to { transform: rotate(360deg); } }
  /* What mpv draws in its own picture, for the element that has no such text. */
  .video-message { position: absolute; top: 5%; left: 4%; z-index: 1; color: #fff; font: 700 clamp(16px, 3.2vh, 34px) sans-serif; pointer-events: none;
    paint-order: stroke fill; -webkit-text-stroke: 3px rgba(0, 0, 0, .75); }

  .video-alert { position: absolute; inset: 0; z-index: 2; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; padding: 24px 24px 96px;
    color: var(--app-text); text-align: center; background: var(--video-ground, var(--app-canvas)); }
  .video-alert p { margin: 0; font-size: 15px; font-weight: 600; }
  .video-alert .reason { max-width: 520px; color: var(--app-muted-text, inherit); font-size: 13px; font-weight: 400; overflow-wrap: anywhere; }
  .video-alert div { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 8px; }
  .video-alert button { padding: 6px 14px; color: var(--app-text); border: 1px solid var(--app-border); border-radius: 6px; background: var(--app-surface); font: inherit; cursor: pointer; }
  .video-alert button:hover { background: var(--app-hover); }
  .fullscreen .video-alert { color: #e5e5e5; }
  .video-notice { position: absolute; z-index: 4; bottom: 96px; left: 50%; max-width: calc(100% - 48px); padding: 6px 12px; overflow: hidden; color: var(--app-text);
    border: 1px solid var(--app-border); border-radius: 8px; background: var(--app-surface); box-shadow: 0 2px 10px rgba(0, 0, 0, .3); text-overflow: ellipsis; white-space: nowrap; transform: translateX(-50%); }

  .video-help-shade { position: absolute; inset: 0; z-index: 8; display: grid; place-items: center; padding: 24px; background: rgba(0, 0, 0, .4); }
  .video-help { display: flex; flex-direction: column; width: min(520px, 100%); max-height: 100%; color: var(--app-text); border: 1px solid var(--app-strong-border, var(--app-border));
    border-radius: 10px; background: var(--app-surface); box-shadow: 0 10px 40px rgba(0, 0, 0, .4); }
  .video-help header { display: flex; align-items: center; justify-content: space-between; padding: 10px 10px 10px 16px; border-bottom: 1px solid var(--app-border); }
  .video-help h2 { margin: 0; font-size: 14px; }
  .video-help header button { width: 28px; height: 28px; color: inherit; border: 0; border-radius: 6px; background: transparent; font-size: 18px; cursor: pointer; }
  .video-help header button:hover { background: var(--app-hover); }
  .video-help dl { margin: 0; padding: 8px 16px 12px; overflow-y: auto; }
  .video-help dl > div { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 4px 0; }
  .video-help dt { min-width: 0; }
  .video-help dd { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 4px; margin: 0; }
  kbd { padding: 1px 6px; border: 1px solid var(--app-border); border-radius: 4px; background: var(--app-chrome); font: inherit; font-size: 12px; }
</style>
