import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { WebContents } from 'electron';
import { readReaderSnapshot, type ReaderAnchor, type ReaderSnapshot } from '../../core/browser/reader-article';
import { namuArticleRoot, readerBlocks, removeNamuSvg } from '../../core/browser/namu-reader';
import { CONVERSATION_HOSTS, conversationArticleRoot, conversationExchange, conversationMisses, conversationPieces, conversationSpeakers, conversationTurns, isConversationHost, stampConversation } from '../../core/browser/conversation-reader';
import { conversationMessages, loadConversation, locateMessages } from '../../core/browser/conversation-data';
import { carryMath } from '../../core/browser/reader-math';
import { fillConversation } from './conversation-markdown';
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

const extraction = `(async function () {
  try {
    var BLOCKS = ${JSON.stringify(BLOCKS)};
    var doc = document;
    var namu = ${NAMU};
    var leaf = namu || ${CONVERSATION};
    var getBlocks = ${readerBlocks.toString()};
    var vh = window.innerHeight || 1;
    var golden = vh * ${GOLDEN_TOP_RATIO};
    // Of a conversation Reader shows the turns the page shows (core/browser/conversation-reader.ts);
    // the host's other pages have no turns.
    var exchange = [], roles, stored, placed, pieces = false;
    // The conversation as ChatGPT stores it: asked for at most once, and only where the page's own markup
    // does not say enough (core/browser/conversation-data.ts). It may not take longer than a reader waits.
    var conversation = function () {
      stored = stored || Promise.race([(${loadConversation.toString()})(), new Promise(function (done) { setTimeout(done, 4000, null); })])
        .then(function (data) { return (${conversationMessages.toString()})(data); }).catch(function () { return []; });
      return stored;
    };
    var locate = ${locateMessages.toString()};
    if (!namu && ${CONVERSATION}) try {
      var turnsBy = ${conversationTurns.toString()}, speakers = ${conversationSpeakers.toString()};
      var shown = ${conversationExchange.toString()}, misses = ${conversationMisses.toString()};
      var turns = [];
      // One way of finding the turns is taken when it accounts for the text on the reading line.
      var take = function (list, who) {
        if (!list.length || misses(list, golden)) return false;
        var part = shown(list, vh, who);
        if (!part.length) return false;
        turns = list; roles = who; exchange = part;
        return true;
      };
      var named = turnsBy(doc, 'names'), spoken = [], located = [], told = new Map();
      var found = take(named, speakers(named));
      if (!found) { spoken = turnsBy(doc, 'headings'); found = take(spoken, speakers(spoken)); }
      if (!found) {
        var known = await conversation();
        placed = known.length ? locate(doc, known) : [];
        placed.forEach(function (turn, index) { if (turn && !told.has(turn)) { told.set(turn, known[index].role); located.push(turn); } });
        found = take(located, told);
      }
      // A conversation's address, and nothing says what its turns are: the pieces of what the window shows.
      if (!found && /^\\/(?:share|c|g)\\//.test(location.pathname)) {
        var parts = (${conversationPieces.toString()})(doc, vh), part = parts.length ? shown(parts, vh) : [];
        if (part.length) { turns = parts; roles = new Map(); exchange = part; pieces = found = true; }
      }
      // The reading line stands on something no way accounts for: what the page's own turns give.
      if (!found) {
        var first = named.length ? named : spoken.length ? spoken : located;
        turns = first; roles = first === located ? told : speakers(first); exchange = shown(first, vh, roles);
      }
    } catch (_) { exchange = []; }
    var blocks = getBlocks(doc, leaf, BLOCKS);
    var clone = doc.cloneNode(true);
    // The copy has no style to ask. What the page shows of those turns is written on it from the page,
    // while the copy still holds the same elements in the same order.
    if (exchange.length) try { (${stampConversation.toString()})(doc, clone, exchange, roles, pieces); } catch (_) {}
    var base = clone.querySelector('base');
    if (!base) { base = clone.createElement('base'); clone.head && clone.head.prepend(base); }
    if (base) base.setAttribute('href', doc.baseURI);
    var copies = getBlocks(clone, leaf, BLOCKS);
    copies.forEach(function (el, index) {
      el.setAttribute('data-setdown-block', String(index));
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
    var talkRoot = exchange.length ? (${conversationArticleRoot.toString()})(clone) : null;
    // A turn that is on the screen and has no body in the copy (drawn where a copy does not reach) gets the
    // text ChatGPT stores for it: the message after the one its question draws, or before the one its answer draws.
    var fills = [];
    if (talkRoot && talkRoot.children.length === exchange.length) try {
      var bare = function (node) { return ((node && node.textContent) || '').replace(/[\s\u00a0]/g, '').length; };
      var hollow = [];
      Array.prototype.forEach.call(talkRoot.children, function (section, index) {
        var heading = section.firstElementChild && /^H[1-6]$/.test(section.firstElementChild.tagName) ? section.firstElementChild : null;
        if (bare(section) - bare(heading) < 2 && !section.querySelector('img,picture,svg,canvas,video,table,pre,math,[data-setdown-math]')) hollow.push(index);
      });
      if (hollow.length) {
        var texts = await conversation();
        placed = placed || (texts.length ? locate(doc, texts) : []);
        var messageOf = function (turn) { return turn ? placed.findIndex(function (el) { return !!el && (el === turn || turn.contains(el) || el.contains(turn)); }) : -1; };
        hollow.forEach(function (index) {
          var own = messageOf(exchange[index]), before = messageOf(exchange[index - 1]), after = messageOf(exchange[index + 1]);
          var at = own >= 0 ? own : before >= 0 ? before + 1 : after >= 0 ? after - 1 : -1;
          // Nothing around it is found by text either (one-word prompts): a page that holds every message holds them in order.
          if (at < 0 && turns && turns.length === texts.length) at = turns.indexOf(exchange[index]);
          if (!texts[at] || (own < 0 && placed[at] && placed[at] !== exchange[index])) return;
          var slot = clone.createElement('div');
          slot.setAttribute('data-setdown-fill', String(fills.length));
          talkRoot.children[index].append(slot); fills.push(texts[at].text + (texts[at].sources ? '\\n\\n' + texts[at].sources.trim() : ''));
        });
      }
    } catch (_) {}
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
      turns: exchange.length,
      fills: fills,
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
      // A page that keeps its window from scrolling (an application: one of its panes scrolls) can still be
      // scrolled by a script, where something of it reaches below the window. Its reader could not scroll it back.
      var rootFlow = getComputedStyle(document.documentElement).overflowY;
      var held = /hidden|clip/.test(rootFlow === 'visible' && document.body ? getComputedStyle(document.body).overflowY : rootFlow);
      if (el) {
        var place = target.yRatio * vh;
        var top = el.getBoundingClientRect().top + window.scrollY - place;
        if (!held) window.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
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
      if (!held) window.scrollTo(0, target.scrollRatio * max);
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

/**
 * `SETDOWN_READER_DUMP=<directory>`: keep what Reader read and what it made of it, for a page that Reader
 * shows wrongly and that cannot be opened elsewhere (a signed-in session). Three files per extraction: the
 * page's main part as markup, the article, and what the markup alone does not tell (how each heading and
 * each turn is drawn). Nothing is written without the variable.
 */
const describePage = `(function () {
  var main = document.querySelector('main, [role="main"]') || document.body;
  var words = function (el) { return (el.textContent || '').replace(/\\s+/g, ' ').trim(); };
  var drawn = function (el) { var s = getComputedStyle(el), r = el.getBoundingClientRect();
    return { tag: el.tagName.toLowerCase(), text: words(el).slice(0, 40), chars: words(el).length, shown: (el.innerText || '').replace(/\\s/g, '').length, label: el.getAttribute('aria-label'),
      position: s.position, overflow: s.overflow, width: s.width, height: s.height, display: s.display, visibility: s.visibility, top: Math.round(r.top), box: Math.round(r.width) + 'x' + Math.round(r.height),
      names: Array.prototype.map.call(el.attributes, function (a) { return a.name; }).join(' ') }; };
  return { url: location.href, view: innerWidth + 'x' + innerHeight, markup: main.outerHTML,
    headings: Array.prototype.map.call(main.querySelectorAll('h1,h2,h3,h4,h5,h6'), drawn).slice(0, 400),
    named: Array.prototype.map.call(document.querySelectorAll('[data-testid^="conversation-turn-"], [data-message-role], [data-message-author-role], [data-turn]'), drawn).slice(0, 400) };
})()`;
async function dumpReaderPage(directory: string, contents: WebContents, raw: unknown): Promise<void> {
  const seen = await bounded<Record<string, unknown> | null>(contents.mainFrame.executeJavaScript(describePage) as Promise<Record<string, unknown> | null>, null, 5_000);
  const name = path.join(directory, `reader-${new Date().toISOString().replace(/[:.]/g, '-')}`), made = (raw ?? {}) as Record<string, unknown>;
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(`${name}-page.html`, typeof seen?.markup === 'string' ? seen.markup : '');
  await fs.writeFile(`${name}-article.html`, typeof made.content === 'string' ? made.content : '');
  await fs.writeFile(`${name}-facts.json`, JSON.stringify({ ...seen, markup: undefined, article: raw ? { ...made, content: undefined } : null }, null, 1));
}

/** Run Readability over a clone of the live page. The page itself is not
 * mutated, navigated, or reloaded; returning from reader mode is instant. */
export async function extractReaderArticle(contents: WebContents): Promise<ReaderSnapshot | null> {
  const source = await readabilitySource().catch(() => null);
  if (!source || contents.isDestroyed()) return null;
  const url = contents.getURL();
  const raw = await bounded<Record<string, unknown> | null>(contents.mainFrame.executeJavaScript(`${source}\n;${extraction}`) as Promise<Record<string, unknown> | null>, null);
  if (raw && typeof raw.content === 'string') raw.content = fillConversation(raw.content, raw.fills);
  if (process.env.SETDOWN_READER_DUMP && !contents.isDestroyed()) await dumpReaderPage(process.env.SETDOWN_READER_DUMP, contents, raw).catch(() => {});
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
