import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { WebContents } from 'electron';
import { readReaderSnapshot, type ReaderAnchor, type ReaderSnapshot } from '../../core/browser/reader-article';
import { namuArticleRoot, readerBlocks, removeNamuSvg } from '../../core/browser/namu-reader';
import { CONVERSATION_HOSTS, conversationArticleRoot, conversationGaps, conversationTurns, isConversationHost, markConversationInline, READER_LINES } from '../../core/browser/conversation-reader';
import { carryMath } from '../../core/browser/reader-math';
import { GOLDEN_TOP_RATIO } from '../../core/preview/viewport-anchor';

/** Block-level candidates that can carry a reading position. The ordinal of an
 * element within this selector's document order is the anchor coordinate in
 * both directions (it plays the role of data-source-line for web pages). */
const BLOCKS = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,figure,figcaption,img,table,dd,dt';

/** Page expressions shared by both directions, so a block has the same ordinal entering and leaving Reader.
 * Namu articles and conversation pages write paragraphs as divs: there a text-only div is a block too. */
const NAMU = `(['namu.wiki', 'www.namu.wiki'].includes(location.hostname) && location.pathname.startsWith('/w/'))`;
const CONVERSATION = `${JSON.stringify(CONVERSATION_HOSTS)}.includes(location.hostname)`;

let library: Promise<string> | undefined;
/** Mozilla Readability (vendor/readability, the Firefox Reader View library),
 * copied next to the bundled main process by scripts/build-browser.mjs. */
function readabilitySource(): Promise<string> {
  library ??= fs.readFile(path.join(__dirname, 'readability.js'), 'utf8');
  return library;
}

const extraction = `(function () {
  try {
    var BLOCKS = ${JSON.stringify(BLOCKS)};
    var doc = document;
    var namu = ${NAMU};
    // A conversation is read turn by turn (core/browser/conversation-reader.ts); none on the host's other pages.
    var turns = !namu && ${CONVERSATION} ? (${conversationTurns.toString()})(doc) : [];
    var leaf = namu || ${CONVERSATION};
    var getBlocks = ${readerBlocks.toString()};
    var vh = window.innerHeight || 1;
    var golden = vh * ${GOLDEN_TOP_RATIO};
    var blocks = getBlocks(doc, leaf, BLOCKS);
    var clone = doc.cloneNode(true);
    var base = clone.querySelector('base');
    if (!base) { base = clone.createElement('base'); clone.head && clone.head.prepend(base); }
    if (base) base.setAttribute('href', doc.baseURI);
    var copies = getBlocks(clone, leaf, BLOCKS);
    copies.forEach(function (el, index) {
      el.setAttribute('data-setdown-block', String(index));
    });
    // The copy has no style to ask. What a turn shows by style alone is marked from the page, before the copy
    // changes: text set apart as bold, italic or code, and a block whose line breaks the page shows.
    if (turns.length) try { (${markConversationInline.toString()})(doc, clone); } catch (_) {}
    if (turns.length) blocks.forEach(function (el, index) {
      if (copies[index] && el.tagName !== 'PRE' && el.textContent.indexOf('\\n') >= 0 && !el.closest('pre')
        && turns.some(function (turn) { return turn.contains(el); }) && /pre|break-spaces/.test(getComputedStyle(el).whiteSpace)) copies[index].setAttribute(${JSON.stringify(READER_LINES)}, '');
    });
    // One copy of each formula, as its TeX or its MathML, before either extraction path reads the text.
    // MathJax 3 keeps the TeX only in its own list of what it drew; the stamped blocks are not touched.
    var typeset = [];
    try {
      var drawn = window.MathJax && window.MathJax.startup && window.MathJax.startup.document && window.MathJax.startup.document.math;
      var places = new Map(Array.prototype.map.call(doc.querySelectorAll('mjx-container'), function (el, index) { return [el, index]; }));
      if (drawn && places.size) for (var item of drawn) {
        var at = places.get(item && item.typesetRoot);
        if (at !== undefined && typeof item.math === 'string' && item.inputJax && item.inputJax.name === 'TeX') typeset[at] = { tex: item.math, display: !!item.display };
      }
    } catch (_) { typeset = []; }
    try { (${carryMath.toString()})(clone, typeset); } catch (_) {}
    // Strip SVG before either extraction path, so the displayed and exported
    // snapshots agree, while the live page and its block ordinals stay intact.
    if (namu) (${removeNamuSvg.toString()})(clone);
    var namuRoot = namu ? (${namuArticleRoot.toString()})(clone) : null;
    var talkRoot = turns.length ? (${conversationArticleRoot.toString()})(clone, (${conversationGaps.toString()})(turns)) : null;
    var ownRoot = namuRoot || talkRoot;
    if (ownRoot) ownRoot.querySelectorAll('a[href],img').forEach(function (el) {
      var key = el.tagName === 'IMG' ? 'src' : 'href'; var value = el.getAttribute(key);
      if (value && !value.startsWith('#')) try { el.setAttribute(key, new URL(value, doc.baseURI).href); } catch (_) {}
      if (key === 'src') el.removeAttribute('srcset');
    });
    var article = namuRoot ? { title: doc.querySelector('h1')?.textContent || doc.title.replace(/ - 나무위키$/, ''),
      siteName: '나무위키', content: namuRoot.outerHTML, length: namuRoot.textContent.length }
      : talkRoot ? { title: doc.title, siteName: 'ChatGPT', content: talkRoot.outerHTML, length: talkRoot.textContent.length }
      : new Readability(clone).parse();
    // A conversation is readable from its first message; anything else needs an article's worth of text.
    if (!article || !article.content || (article.length || 0) < (talkRoot ? 1 : namuRoot ? 80 : 200)) return null;
    // The reading position is a block the article keeps. A page's own lists also stand at the golden
    // line (a column beside the article, a fixed table of contents), often shorter than a paragraph, and
    // the Reader has none of them: it would open at the block before the missing one, which is the
    // article's last block or its first. Without a block on the line, the nearest one under it is the
    // place (the article starts lower down), then the nearest one over it (the page is past the article).
    var kept = null;
    String(article.content).replace(/data-setdown-block="(\\d+)"/g, function (_, ordinal) { (kept = kept || {})[ordinal] = true; return _; });
    var place = function (only) {
      var on = null, onRect = null, under = null, underRect = null, over = null, overRect = null;
      for (var i = 0; i < blocks.length; i++) {
        if (only && !only[i]) continue;
        var rect = blocks[i].getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;
        if (rect.top <= golden && rect.bottom > golden) { if (!on || rect.height < onRect.height) { on = blocks[i]; onRect = rect; } }
        else if (rect.top > golden) { if (!under || rect.top < underRect.top) { under = blocks[i]; underRect = rect; } }
        else if (!over || rect.bottom >= overRect.bottom) { over = blocks[i]; overRect = rect; }
      }
      return on || under || over;
    };
    var anchor = (kept && place(kept)) || place(null) || doc.body;
    var anchorRect = anchor.getBoundingClientRect();
    var norm = function (value) { return (value || '').replace(/\\s+/g, ' ').trim(); };
    var scrollMax = Math.max(1, doc.documentElement.scrollHeight - vh);
    var anchorInfo = {
      ordinal: Math.max(0, blocks.indexOf(anchor)),
      yRatio: Math.max(0, Math.min(1, anchorRect.top / vh)),
      text: norm(anchor.textContent).slice(0, 80),
      scrollRatio: Math.max(0, Math.min(1, window.scrollY / scrollMax)),
    };
    return {
      title: article.title || doc.title || '',
      byline: article.byline || null,
      siteName: article.siteName || null,
      content: article.content,
      anchor: anchorInfo,
    };
  } catch (error) { return null; }
})()`;

function restoration(anchor: ReaderAnchor): string {
  return `(function (target) {
    try {
      var BLOCKS = ${JSON.stringify(BLOCKS)};
      var vh = window.innerHeight || 1;
      var norm = function (value) { return (value || '').replace(/\\s+/g, ' ').trim(); };
      var blocks = (${readerBlocks.toString()})(document, ${NAMU} || ${CONVERSATION}, BLOCKS);
      var el = blocks[target.ordinal];
      var wanted = norm(target.text).slice(0, 40);
      if (wanted && !(el && norm(el.textContent).indexOf(wanted) >= 0)) {
        el = blocks.find(function (b) { return norm(b.textContent).indexOf(wanted) === 0; })
          || blocks.find(function (b) { return norm(b.textContent).indexOf(wanted) >= 0; }) || el;
      }
      if (el) {
        var place = target.yRatio * vh;
        var top = el.getBoundingClientRect().top + window.scrollY - place;
        window.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
        // An application's page does not scroll itself: one of its panes does (a conversation, a mail).
        // The panes around the block take the distance the page could not, the outermost first.
        var panes = [];
        for (var node = el.parentElement; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
          if (node.scrollHeight > node.clientHeight + 1 && /auto|scroll|overlay/.test(getComputedStyle(node).overflowY)) panes.unshift(node);
        }
        for (var i = 0; i < panes.length; i++) {
          var rest = el.getBoundingClientRect().top - place;
          if (Math.abs(rest) <= 1) break;
          panes[i].scrollTo({ top: panes[i].scrollTop + rest, behavior: 'instant' });
        }
        return true;
      }
      var max = Math.max(0, document.documentElement.scrollHeight - vh);
      window.scrollTo(0, target.scrollRatio * max);
      return false;
    } catch (error) { return false; }
  })(${JSON.stringify(anchor)})`;
}

function bounded<T>(task: Promise<T>, fallback: T, timeout = 10_000): Promise<T> {
  return Promise.race([
    task.catch(() => fallback),
    new Promise<T>(resolve => setTimeout(() => resolve(fallback), timeout)),
  ]);
}

/** Run Readability over a clone of the live page. The page itself is not
 * mutated, navigated, or reloaded; returning from reader mode is instant. */
export async function extractReaderArticle(contents: WebContents): Promise<ReaderSnapshot | null> {
  const source = await readabilitySource().catch(() => null);
  if (!source || contents.isDestroyed()) return null;
  const url = contents.getURL();
  const raw = await bounded(contents.mainFrame.executeJavaScript(`${source}\n;${extraction}`), null);
  return readReaderSnapshot(raw, url);
}

/** Scroll the (still hidden) live page to the block that was under the
 * reader's double-click point, at the same viewport height. */
export async function restoreReaderAnchor(contents: WebContents, anchor: ReaderAnchor): Promise<boolean> {
  if (contents.isDestroyed()) return false;
  return bounded<boolean>(contents.mainFrame.executeJavaScript(restoration(anchor)).then(value => value === true), false, 5_000);
}

const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/**
 * Keep the restored place on a conversation page. Such a page holds itself at its last message until its
 * reader has turned the wheel, and undoes a place that a script set (ChatGPT's signed-out front end does so
 * about a second later; measured 2026-12-01). Once the page is shown again it is sent a wheel turned
 * sideways by one pixel, and the place is set once more. `shown` gives a point inside the visible page, or
 * null while it is still hidden.
 *
 * The wheel must not scroll the page. One pixel of vertical wheel satisfied the page as well, but on the
 * signed-in front end, whose pane scrolls, the page then sometimes ended one pixel from where it stood
 * before Reader instead of at the restored place. A sideways wheel reaches the page as its reader's and
 * moves nothing in a page without sideways scrolling; `canScroll: false` is no alternative, it scrolls by
 * a page.
 */
export async function holdReaderAnchor(contents: WebContents, anchor: ReaderAnchor, shown: () => { x: number; y: number } | null): Promise<void> {
  if (contents.isDestroyed() || !isConversationHost(contents.getURL())) return;
  let point = shown();
  for (let attempt = 0; attempt < 30 && !point; attempt++) { await pause(50); point = shown(); }
  if (!point || contents.isDestroyed()) return;
  contents.sendInputEvent({ type: 'mouseWheel', x: point.x, y: point.y, deltaX: 1, deltaY: 0, canScroll: true });
  await pause(80);
  await restoreReaderAnchor(contents, anchor);
}
