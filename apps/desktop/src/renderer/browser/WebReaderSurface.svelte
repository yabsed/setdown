<script lang="ts">
  import { errorReason } from '../../core/ui/error-reason';
  import { onMount } from 'svelte';
  import DOMPurify from 'dompurify';
  import { drawFigures } from '../../core/browser/reader-figure';
  import type { AppActions } from '../ports/ui-actions';
  import type { ReaderAnchor, ReaderSnapshot } from '../../protocol/browser';
  import { GOLDEN_TOP_RATIO } from '../../core/preview/viewport-anchor';
  import { READER_MATH } from '../../core/browser/reader-math';
  import { browser, type ReaderPosition } from './browser-state.svelte';
  import { createRenderedFind } from './rendered-find';
  import { zoomState } from '../zoom-state.svelte';
  import { DOCUMENT_MEASURE_PX, MARKDOWN_FONT_SIZE, READER_FONT_SIZE, READER_PICTURE_MEASURE_PX } from '../../core/theme/typography';

  let { actions, groupId, tabId, snapshot }: {
    actions: AppActions; groupId: string; tabId: string; snapshot: ReaderSnapshot;
  } = $props();
  const article = $derived(snapshot.article);
  let container: HTMLElement;
  let content: HTMLElement;
  let finder = $state<ReturnType<typeof createRenderedFind>>();
  let exporting = $state(false);
  let readyTheme = $state('');
  /** The article is shown without its theme because the theme did not load. A readable plain
   * article with a visible error replaces a column that would otherwise stay hidden for good. */
  let unthemed = $state(false);
  const THEME_WAIT_MS = 3000;
  $effect(() => {
    const request = browser.readerFind[tabId];
    if (finder && request) finder.search(request.query, request.forward, request.next);
  });
  async function exportArticle(format: 'markdown' | 'pdf') {
    if (exporting) return;
    exporting = true;
    try { await actions.browserReaderExport(tabId, format); } finally { exporting = false; }
  }
  async function contextMenu(event: MouseEvent) {
    event.preventDefault(); actions.focusGroup(groupId);
    const selection = window.getSelection();
    const text = selection?.anchorNode && container.contains(selection.anchorNode) ? selection.toString() : '';
    const anchor = (event.target as Element).closest<HTMLAnchorElement>('a[href]');
    let link = ''; try { if (anchor) link = new URL(anchor.getAttribute('href')!, article.url).href; } catch { /* malformed link */ }
    const id = tabId, source = snapshot;
    const command = await actions.browserReaderMenu(id, { selection: text, link });
    if (!container?.isConnected || tabId !== id || snapshot !== source || !browser.readers[id]) return;
    if (command === 'select-all') selectAll();
    else if (command === 'find') window.dispatchEvent(new Event('setdown:browser-find'));
    else if (command === 'export-markdown') await exportArticle('markdown');
    else if (command === 'export-pdf') actions.saveAsPdf(id);
  }
  function selectAll() {
    container.focus({ preventScroll: true });
    const range = document.createRange(); range.selectNodeContents(content);
    const selection = window.getSelection(); selection?.removeAllRanges(); selection?.addRange(range);
  }
  let appliedTop = -1, appliedHeight = -1, userScrolled = false, linkTimer: ReturnType<typeof setTimeout> | undefined;

  // Article HTML is untrusted page content rendered in the shell: strip
  // anything interactive or styled by the page (the shell CSP is the second
  // layer). data-setdown-block ordinals survive for position mapping.
  const html = $derived(DOMPurify.sanitize(article.content, {
    FORBID_TAGS: ['form', 'button', 'input', 'select', 'textarea', 'iframe', 'object', 'embed',
      'audio', 'video', 'source', 'track', 'map', 'noscript', 'title'],
    FORBID_ATTR: ['style', 'class'],
  }));
  const host = $derived((() => { try { return new URL(article.url).hostname; } catch { return ''; } })());
  const meta = $derived([article.byline, article.siteName && article.siteName !== host ? article.siteName : '', host]
    .filter(Boolean).join(' · '));
  const clamp = (value: number) => Math.max(0, Math.min(1, value));
  const normalize = (value: string | null) => (value ?? '').replace(/\s+/g, ' ').trim();
  const stamped = () => [...container.querySelectorAll<HTMLElement>('[data-setdown-block]')];

  /** A picture this many times as tall as it is wide is a strip to scroll through (an infographic,
   * a comic page), not a photograph to fit in the pane. It keeps the column's width. */
  const STRIP_RATIO = 2.5;
  /** Record a picture's shape (width over height) for the style rules and mark a strip: by the
   * picture itself, or before it arrives by the dimensions the page declared. */
  function classifyPicture(image: HTMLImageElement) {
    if (image.dataset.readerPicture) return;
    const shape = image.naturalHeight ? image.naturalWidth / image.naturalHeight
      : Number(image.getAttribute('width')) / Number(image.getAttribute('height'));
    if (!(shape > 0) || !Number.isFinite(shape)) return;
    image.style.setProperty('--reader-picture-shape', String(shape));
    if (1 / shape > STRIP_RATIO) image.dataset.readerPicture = 'long';
  }
  /** The picture an event is on. A link's picture belongs to the link. */
  function pictureOf(target: EventTarget | null): HTMLImageElement | undefined {
    return target instanceof HTMLImageElement && !target.closest('a[href]') ? target : undefined;
  }
  /** Whether the picture is drawn smaller than the page asked for and the column has room for. */
  function shrunk(image: HTMLImageElement): boolean {
    const declared = Number(image.getAttribute('width')) || image.naturalWidth;
    return image.getBoundingClientRect().width + 1 < Math.min(content.clientWidth, declared, image.naturalWidth || declared);
  }
  /** A click opens a shrunk picture to the column's width (no wider than the picture itself); the next click closes it. */
  function togglePicture(image: HTMLImageElement) {
    if (image.dataset.readerPicture === 'open') delete image.dataset.readerPicture;
    else if (!image.dataset.readerPicture && shrunk(image)) image.dataset.readerPicture = 'open';
  }
  /** The pointer shows which pictures a click would open. */
  function hovered(event: PointerEvent) {
    const image = pictureOf(event.target);
    if (image && !image.dataset.readerPicture) image.toggleAttribute('data-reader-openable', shrunk(image));
  }

  /** The scroll offset that shows an anchor's block at its viewport height. An article
   * without marked blocks has only its start to measure from. */
  function anchorTop(anchor: ReaderAnchor): number {
    const blocks = stamped();
    if (!blocks.length) return 0;
    const ordinal = (el: HTMLElement) => Number(el.dataset.setdownBlock);
    const el = blocks.find(candidate => ordinal(candidate) === anchor.ordinal)
      ?? [...blocks].reverse().find(candidate => ordinal(candidate) < anchor.ordinal) ?? blocks[0];
    const elTop = el.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
    return elTop - anchor.yRatio * container.clientHeight;
  }

  /** Place the extraction anchor at the same viewport height it occupied on
   * the live page (the yRatio half of the Markdown ViewportAnchor), or return
   * to the exact place this reader was last scrolled to. */
  function positionAt(position: ReaderPosition) {
    container.scrollTop = Math.max(0, anchorTop(position) + (position.offset ?? 0));
    // Until images and the theme arrive the article can be shorter than this place. Record what
    // the browser applied, so its scroll event is not taken for the user's and a later settle retries.
    appliedTop = container.scrollTop; appliedHeight = container.scrollHeight;
  }

  onMount(() => {
    const element = container;
    let disposed = false;
    const current = () => !disposed && container === element && element.isConnected;
    const focus = ((event: CustomEvent<string>) => { if (current() && event.detail === tabId) element.focus({ preventScroll: true }); }) as EventListener;
    window.addEventListener('setdown:reader-focus', focus);
    const select = ((event: CustomEvent<string>) => { if (current() && event.detail === tabId) selectAll(); }) as EventListener;
    window.addEventListener('setdown:reader-select-all', select);
    finder = createRenderedFind(container, content, tabId, (active, matches) => {
      if (browser.findId === tabId) { browser.active = active; browser.matches = matches; }
    });
    const style = document.createElement('style');
    document.head.append(style);
    // The theme and KaTeX's rules apply to this article alone; font faces belong to the document.
    let themeCss = '', math = { faces: '', rules: '' };
    const applyStyle = () => {
      style.textContent = `${math.faces}\n@scope ([data-reader-tab="${CSS.escape(tabId)}"] .web-reader-column) { ${themeCss}\n${math.rules} }`;
    };
    // A formula arrives as the TeX the page was written in (core/browser/reader-math.ts) and is drawn
    // here with KaTeX, as rendered Markdown draws it. KaTeX loads only for an article that has one.
    // A formula that could not be drawn stays readable as its TeX.
    const formulas = !content.querySelector(`span[${READER_MATH}]`) ? Promise.resolve() : import('./reader-math').then(reader => {
      if (!current()) return;
      math = reader.readerMathStyle();
      reader.drawReaderMath(content);
      applyStyle();
    }).catch(reason => { console.error('[web-reader] formulas were not drawn', reason); });
    let generation = 0;
    const place = () => positionAt(browser.readerPositions[tabId] ?? snapshot.anchor);
    let reported = '';
    const themeFailed = (reason: unknown) => {
      console.error('[web-reader] theme was not applied', reason);
      browser.error = reported = `Reader theme could not be loaded: ${errorReason(reason)}`;
      // A theme applied earlier still styles the article; only a never-themed one is hidden.
      if (readyTheme || unthemed) return;
      unthemed = true;
      place();
      element.focus({ preventScroll: true });
    };
    const applyTheme = async () => {
      const theme = document.documentElement.dataset.theme ?? 'github-light';
      const request = ++generation;
      let css: string;
      try {
        const { readerThemeCss } = await import('./reader-theme');
        css = await readerThemeCss(theme);
      } catch (reason) {
        if (current() && request === generation) themeFailed(reason);
        return;
      }
      // The article is first shown with its formulas drawn; the wait for the theme covers a slow load of both.
      await formulas;
      if (!current() || request !== generation) return;
      themeCss = css; applyStyle();
      const first = !readyTheme && !unthemed;
      readyTheme = theme; unthemed = false;
      // The theme arrived after all (a slow load, or the next theme): retire this reader's own report.
      if (reported && browser.error === reported) browser.error = '';
      reported = '';
      place();
      if (first) element.focus({ preventScroll: true });
    };
    // A load that never settles gets the same fallback; a late theme still applies.
    const themeTimer = setTimeout(() => {
      if (current() && !readyTheme && !unthemed) themeFailed(new Error(`no response after ${THEME_WAIT_MS / 1000} seconds`));
    }, THEME_WAIT_MS);
    const theme = new MutationObserver(() => { void applyTheme(); });
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    // Native Markdown code blocks use Prism's plain-text presentation even
    // when there is no language to highlight. Page-authored classes stay stripped.
    for (const pre of content.querySelectorAll('pre')) {
      pre.classList.add('language-text');
      pre.querySelector('code')?.classList.add('language-text');
    }
    // What the page drew with boxes (a chart's bars, a card's frame) is drawn as the page drew it.
    drawFigures(content);
    void applyTheme();
    // Formulas drawn after the article was already shown (the theme failed first) change its height.
    void formulas.then(() => { if (current() && (readyTheme || unthemed) && !userScrolled) place(); });
    // Late image loads reflow the article; settle once more unless the user
    // has already taken over the scroll position.
    const settle = () => { if (current() && !userScrolled) positionAt(browser.readerPositions[tabId] ?? snapshot.anchor); };
    for (const image of content.querySelectorAll('img')) classifyPicture(image);
    const loaded = (event: Event) => { if (event.target instanceof HTMLImageElement) classifyPicture(event.target); settle(); };
    element.addEventListener('load', loaded, true);
    const timer = setTimeout(settle, 350);
    return () => {
      // A tab switch can follow the last scroll within the same frame. Measure before the theme goes.
      if (publishFrame) { cancelAnimationFrame(publishFrame); publishPosition(); }
      disposed = true; theme.disconnect(); style.remove(); window.removeEventListener('setdown:reader-focus', focus); window.removeEventListener('setdown:reader-select-all', select); finder?.dispose(); element.removeEventListener('load', loaded, true); clearTimeout(timer); clearTimeout(themeTimer); clearTimeout(linkTimer); };
  });

  function anchorFor(el: HTMLElement | undefined): ReaderAnchor {
    const height = container.clientHeight || 1;
    const scrollRatio = clamp(container.scrollTop / Math.max(1, container.scrollHeight - height));
    if (!el) return { ordinal: 0, yRatio: 0, text: '', scrollRatio };
    return {
      ordinal: Number(el.dataset.setdownBlock),
      yRatio: clamp((el.getBoundingClientRect().top - container.getBoundingClientRect().top) / height),
      text: normalize(el.textContent).slice(0, 80),
      scrollRatio,
    };
  }

  /** The block under the double-click becomes the page anchor, at its current
   * viewport height — the same contract as Markdown edit-at-anchor. */
  function exitAnchor(event: MouseEvent): ReaderAnchor {
    const blocks = stamped();
    const el = (event.target as Element).closest<HTMLElement>('[data-setdown-block]')
      ?? [...blocks].reverse().find(candidate => candidate.getBoundingClientRect().top <= event.clientY) ?? blocks[0];
    return anchorFor(el);
  }

  /** Continuously publish the block on the golden reading line (as the
   * Markdown viewport-state does), so leaving via the address-bar toggle —
   * not just a double-click — returns to the current place, and so does
   * coming back to this tab. */
  let publishFrame = 0;
  function publishPosition() {
    publishFrame = 0;
    if (!container?.isConnected || !container.clientHeight) return;
    const golden = container.getBoundingClientRect().top + container.clientHeight * GOLDEN_TOP_RATIO;
    const blocks = stamped();
    const el = blocks.find(candidate => {
      const rect = candidate.getBoundingClientRect();
      return rect.top <= golden && rect.bottom > golden;
    }) ?? blocks.find(candidate => candidate.getBoundingClientRect().top > golden) ?? blocks.at(-1);
    const anchor = anchorFor(el);
    browser.readerPositions[tabId] = { ...anchor, offset: container.scrollTop - anchorTop(anchor) };
  }

  function onScroll() {
    // Chromium can deliver a queued scroll after Svelte unbinds this surface.
    if (!container?.isConnected) return;
    // Only the user's scrolling is a new place to remember. Until then the echo of positionAt was
    // measured in whatever layout had loaded so far, and must not replace the place it is restoring.
    if (!userScrolled && appliedTop >= 0) {
      if (Math.abs(container.scrollTop - appliedTop) <= 2) return;
      // The article has changed its height since the place was set (a picture learned its size, a font
      // arrived) and the browser moved the scroll with it. That is the layout's scrolling, not the reader's:
      // taken for the reader's, leaving would return the page to whatever block the new layout put on the line.
      if (container.scrollHeight !== appliedHeight) { positionAt(browser.readerPositions[tabId] ?? snapshot.anchor); return; }
    }
    userScrolled = true;
    publishFrame ||= requestAnimationFrame(publishPosition);
  }

  function dblclick(event: MouseEvent) {
    clearTimeout(linkTimer);
    actions.browserReaderExit(tabId, exitAnchor(event));
  }

  /** Keyboard counterpart of the double-click: Enter on the focused reader
   * returns to the page at the first visible block. */
  function keydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'a') {
      event.preventDefault(); event.stopPropagation(); selectAll(); return;
    }
    if (event.key !== 'Enter' || event.target !== container) return;
    event.preventDefault();
    const blocks = stamped();
    const top = container.getBoundingClientRect().top;
    const el = blocks.find(candidate => candidate.getBoundingClientRect().bottom > top) ?? blocks.at(-1);
    actions.browserReaderExit(tabId, el ? anchorFor(el) : undefined);
  }

  /** Links navigate the web tab, but hold the click briefly so a double-click
   * can still mean "back to the page here", as in the Markdown viewer. */
  function clicked(event: MouseEvent) {
    const link = (event.target as Element).closest<HTMLAnchorElement>('a[href]');
    if (!link) {
      // Held like a link's click: a double-click on a picture still returns to the page there.
      const image = pictureOf(event.target);
      if (image) { clearTimeout(linkTimer); linkTimer = setTimeout(() => togglePicture(image), 250); }
      return;
    }
    const href = link.getAttribute('href')!;
    event.preventDefault();
    if (href.startsWith('#')) {
      try { container.querySelector(`#${CSS.escape(decodeURIComponent(href.slice(1)))}`)?.scrollIntoView(); } catch { /* bad fragment */ }
      return;
    }
    let url: URL;
    try { url = new URL(href, article.url); } catch { return; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
    if (event.ctrlKey || event.metaKey || event.button === 1) { actions.newWebTab(url.href, true); return; }
    clearTimeout(linkTimer);
    linkTimer = setTimeout(() => {
      actions.browserReaderExit(tabId);
      void actions.navigateLocation(groupId, url.href);
    }, 250);
  }
  // Reader is the Markdown theme scaled to its larger body, then by the tab zoom.
  const scale = $derived(READER_FONT_SIZE / MARKDOWN_FONT_SIZE * (zoomState.tabs?.[tabId] ?? 100) / 100);
</script>

<!-- The reading region itself owns pointer position, like the Markdown
     viewer's native surface; Enter is its keyboard return path. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<section class="web-reader" aria-label="Reader mode" data-reader-tab={tabId} tabindex="-1"
  data-reader-theme={readyTheme} data-zoom-tab={tabId} style:font-size={`${MARKDOWN_FONT_SIZE * scale}px`} bind:this={container}
  style:--reader-scale={scale}
  style:--reader-measure={DOCUMENT_MEASURE_PX}
  style:--reader-picture-measure={READER_PICTURE_MEASURE_PX}
  style:--reader-font-size={`${MARKDOWN_FONT_SIZE * scale}px`}
  onscroll={onScroll}
  oncontextmenu={contextMenu}
  onclick={clicked} ondblclick={dblclick} onkeydown={keydown} onpointerover={hovered}>
  <div class="web-reader-column" class:pending={!readyTheme && !unthemed}>
    <div class="web-reader-content" bind:this={content}>
      <h1>{article.title}</h1>
      {#if meta}<p class="meta">{meta}</p>{/if}
      {@html html}
    </div>
  </div>
</section>

<style>
  .web-reader {
    position: absolute; inset: 0; overflow: auto; overflow-x: hidden;
    padding: 2em; padding-bottom: 5em; box-sizing: border-box;
    background: var(--preview-background); color: var(--app-text);
    font-family: var(--app-font-family); line-height: 1.6; word-wrap: break-word;
    cursor: text; outline: none; font-synthesis: initial; text-rendering: auto;
    /* The pane is the query container of its pictures: 1cqh is 1% of the height of its content box. */
    container-type: size;
    --reader-picture-width: calc(var(--reader-picture-measure) * 1px);
    /* Half the pane: its content box and half of the 2em + 5em of padding. A very low pane keeps pictures recognizable. */
    --reader-picture-height: max(240px, calc(50cqh + 3.5 * var(--reader-font-size)));
  }
  /* The same centered measure as rendered Markdown (core/theme/typography.ts). It is
     a fixed width: tab zoom scales the text, not the column. */
  .web-reader .web-reader-column { width: 100%; max-width: calc(var(--reader-measure) * 1px); padding: 0; margin: 0 auto; }
  .pending { visibility: hidden; }
  /* Native Markdown uses the selected Crossnote theme, with these document
     font and responsive-content overrides. Keep the same screen/tab scale. */
  .web-reader .web-reader-content { font-size: var(--reader-font-size) !important; }
  .web-reader .web-reader-content,
  .web-reader :global(:is(h1,h2,h3,h4,h5,h6,p,blockquote,ul,ol,li,dl,dt,dd,
    table,th,td,pre,code,kbd,samp,tt,summary)) { font-family: var(--app-font-family) !important; }
  /* The browser's default 40px list indent is a fixed length that no theme rule
     rescales; scale it like every theme length. Zero specificity keeps themes in charge. */
  :global(:where(.web-reader) :where(ul, ol, menu)) { padding-inline-start: calc(40px * var(--reader-scale)); }
  .web-reader .meta { color: var(--app-muted-text); font-size: .85em; margin: 0 0 calc(16px * var(--reader-scale)); }
  .web-reader :global(p), .web-reader :global(li), .web-reader :global(blockquote) { overflow-wrap: break-word; }
  .web-reader :global(pre > code) { font-size: inherit; color: inherit; }
  .web-reader :global(pre) { max-width: 100%; overflow-x: auto; overflow-y: hidden; }
  .web-reader :global(table) { display: block; max-width: 100%; overflow-x: auto; }
  /* A figure of the page (core/browser/reader-figure.ts): a chart's bars, the boxes of a diagram, a card.
     Its layout and colours are the page's, set on its elements by drawFigures; its type is Reader's. Nothing
     in it is drawn outside it. Inside, an element has no margin, frame or size from the theme: only what
     the page gave it. Formulas keep the rules that draw them. */
  .web-reader :global([data-setdown-figure]) {
    position: relative; box-sizing: border-box; max-width: 100%; overflow: hidden; contain: paint;
    margin-block: calc(16px * var(--reader-scale));
  }
  .web-reader :global([data-setdown-figure] :is(div, p, span, section, article, header, footer, h1, h2, h3, h4, h5, h6, ul, ol, li, dl, dt, dd):not(.katex, .katex *)) {
    box-sizing: border-box !important; margin: 0 !important; padding: 0 !important; border: 0 !important; background: none !important;
    font-size: inherit !important; font-weight: inherit !important; line-height: inherit !important; color: inherit !important;
    text-align: inherit !important; min-width: 0; max-width: 100%;
  }
  .web-reader :global([data-setdown-figure] svg) { max-width: none; flex: none; }
  /* KaTeX's own SVGs (roots, stretched brackets) have a calculated height; their wide viewBoxes collapse under height: auto. */
  .web-reader :global(img), .web-reader :global(svg:not(.katex svg)) { max-width: 100%; height: auto; }
  /* Pictures have a measure of their own, narrower than the text's, and take at most half the
     pane's height: a photograph and its caption fit on screen with text around them, whatever the
     window's shape. A column narrower than that measure gives a picture its whole width. A strip
     and a picture the reader opened (data-reader-picture) keep the column's width. */
  .web-reader :global(img:not([data-reader-picture])) { max-width: min(100%, var(--reader-picture-width)); }
  /* The picture's own shape decides which of the two bounds applies. */
  .web-reader :global(img:not([data-reader-picture]):not([width][height])) { width: auto; max-height: var(--reader-picture-height); }
  /* A width the page declared stays an upper bound. */
  .web-reader :global(img[width]:not([data-reader-picture]):not([height])) { max-width: min(100%, var(--reader-picture-width), attr(width px, 100%)); }
  /* With both dimensions declared the box is known before the picture arrives. It keeps the declared
     width, and the height bound is applied as the width of that shape (classifyPicture records it). */
  .web-reader :global(img[width][height]:not([data-reader-picture])) {
    max-width: min(100%, var(--reader-picture-width), calc(var(--reader-picture-height) * var(--reader-picture-shape, 1)));
  }
  .web-reader :global(img[data-reader-picture="open"]) { width: auto; cursor: zoom-out; }
  .web-reader :global(img[data-reader-openable]:not([data-reader-picture])) { cursor: zoom-in; }
  /* A figure is a centered block of the picture measure: its picture is centered in it, and its
     caption wraps under the picture in centered lines of even length, whatever the picture's width. */
  .web-reader :global(figure:has(img)) { max-width: var(--reader-picture-width); margin-inline: auto; }
  .web-reader :global(figure:has(img[data-reader-picture])) { max-width: none; }
  .web-reader :global(figure img:not(figcaption img)) { display: block; margin-inline: auto; }
  .web-reader :global(figcaption) {
    margin-top: .5em; color: var(--app-muted-text); font-size: .85em; line-height: 1.5; text-align: center; text-wrap: balance;
  }
  /* What a page draws over its picture (an enlarge or a share icon) does nothing in a snapshot. */
  .web-reader :global(figure:has(img) svg) { display: none; }
  /* A formula wider than the column scrolls by itself, as in rendered Markdown. */
  .web-reader :global(.katex-display) { overflow-x: auto; overflow-y: hidden; }
</style>
