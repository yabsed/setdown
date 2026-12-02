import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WebContents } from 'electron';
import { readReaderSnapshot, type ReaderAnchor, type ReaderSnapshot } from '../../core/browser/reader-article';
import { namuArticleRoot, readerBlocks, removeNamuSvg } from '../../core/browser/namu-reader';
import { CONVERSATION_HOSTS, CONVERSATION_PATH, conversationArticleRoot, conversationExchange, conversationPieces, conversationScope, conversationSpeakers, conversationTurns, isConversationHost, readingSamples, stampConversation, stampFigures, windowLetters } from '../../core/browser/conversation-reader';
import { conversationMessages, loadConversation, locateMessages, readMessage } from '../../core/browser/conversation-data';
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
/** In the page: what the host calls its assistant, for the heading of a turn that has none of its own, and whether the path is a conversation's. */
const ASSISTANT = `(location.hostname === 'claude.ai' ? 'Claude' : 'ChatGPT')`;
const CONVERSATION_ADDRESS = `${CONVERSATION_PATH.toString()}.test(location.pathname)`;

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
    var exchange = [], fills = [], way = '', tried = [], seen = [], article = null, scope = null, skeleton = null;
    // How long the page worked on this, and how long of that it waited for the site.
    var began = performance.now(), waited = 0;
    // The conversation as the site stores it, used only where the page's own markup does not say enough
    // (core/browser/conversation-data.ts): its messages, and where the page draws each of them.
    // Without the wait it is what the page already holds, at once: the page is asked ahead of the key
    // (prepareConversation). With it the site is asked, for no longer than a reader waits.
    var load = ${loadConversation.toString()}, messagesOf = ${conversationMessages.toString()}, locate = ${locateMessages.toString()};
    var asked = {};
    var conversation = function (wait) {
      var key = wait ? 'site' : 'kept';
      if (!asked[key]) {
        var since = performance.now();
        asked[key] = Promise.race([load(scope, !wait), new Promise(function (done) { setTimeout(done, 4000, null); })])
          .then(function (data) { if (wait) waited += performance.now() - since; return { data: data, texts: messagesOf(data), placed: null }; })
          .catch(function () { return { data: null, texts: [], placed: null }; });
      }
      return asked[key];
    };
    var placedOf = function (known) { return known.placed || (known.placed = known.texts.length ? locate(doc, known.texts, scope) : []); };
    var blocks = getBlocks(doc, leaf, BLOCKS);
    // MathJax 3 keeps the TeX of a formula only in its own list of what it drew on the live page.
    var typeset = [];
    try {
      var drawn = window.MathJax && window.MathJax.startup && window.MathJax.startup.document && window.MathJax.startup.document.math;
      var places = new Map(Array.prototype.map.call(doc.querySelectorAll('mjx-container'), function (el, index) { return [el, index]; }));
      if (drawn && places.size) for (var item of drawn) {
        var at = places.get(item && item.typesetRoot);
        if (at !== undefined && typeof item.math === 'string' && item.inputJax && item.inputJax.name === 'TeX') typeset[at] = { tex: item.math, display: !!item.display };
      }
    } catch (_) { typeset = []; }
    // A copy of the page for one extraction path. The copy has no style to ask: what the page shows of the
    // turns is written on it from the page, while it still holds the same elements in the same order. Its
    // blocks are numbered like the page's, and each formula stays once, as its TeX or its MathML, before any
    // path reads the text; the stamped blocks are not touched.
    var copyPage = function (part, who, loose) {
      var made = doc.cloneNode(true);
      // What says how a figure is drawn is written by this script alone, never taken from the page.
      Array.prototype.forEach.call(made.querySelectorAll('[data-setdown-figure],[data-setdown-style]'), function (el) { el.removeAttribute('data-setdown-figure'); el.removeAttribute('data-setdown-style'); });
      if (part.length) try { (${stampConversation.toString()})(doc, made, part, who, loose); } catch (_) {}
      if (part.length && !loose) try { (${stampFigures.toString()})(doc, made, part, who); } catch (_) {}
      var base = made.querySelector('base');
      if (!base) { base = made.createElement('base'); made.head && made.head.prepend(base); }
      if (base) base.setAttribute('href', doc.baseURI);
      getBlocks(made, leaf, BLOCKS).forEach(function (el, index) { el.setAttribute('data-setdown-block', String(index)); });
      try { (${carryMath.toString()})(made, typeset); } catch (_) {}
      return made;
    };
    var clone = null, talkRoot = null;
    if (!namu && ${CONVERSATION}) {
      var turnsBy = ${conversationTurns.toString()}, speakers = ${conversationSpeakers.toString()};
      var shown = ${conversationExchange.toString()}, piecesOf = ${conversationPieces.toString()}, articleOf = ${conversationArticleRoot.toString()};
      // Where the conversation stands and which letters the window shows are asked of the window, once.
      try { scope = (${conversationScope.toString()})(doc, vh); } catch (_) {}
      try { seen = (${windowLetters.toString()})(doc, vh, golden, scope); } catch (_) { seen = []; }
      var bare = function (value) { return (value || '').replace(/[^\\p{L}\\p{N}]+/gu, ''); };
      // Whether some turns are what is being read: they hold what stands nearest to the reading line
      // (readingSamples), and the article made of them holds its letters. The part of all the sampled letters
      // that the article holds is counted too: of several articles that fail, the one that holds most is shown.
      var reading = (${readingSamples.toString()})(seen);
      var holds = function (text, part) {
        var hay = bare(text), lettered = 0, count = 0, inside = 0, said = 0, kept = 0;
        seen.forEach(function (sample) { if (sample.letters) { lettered++; if (hay.indexOf(sample.letters) >= 0) count++; } });
        reading.forEach(function (sample) {
          if (part && part.some(function (turn) { return turn.contains(sample.el); })) inside++;
          if (sample.letters) { said++; if (hay.indexOf(sample.letters) >= 0) kept++; }
        });
        return { part: lettered ? count / lettered : 1, line: (!part || inside * 2 >= reading.length) && (!said || kept * 2 >= said) };
      };
      // The article of some turns. A turn that is on the screen and has no body in the copy (drawn where a copy
      // does not reach) gets the text ChatGPT stores for it: the message after the one its question draws, or
      // before the one its answer draws.
      var talk = async function (part, list, who, loose) {
        var made = copyPage(part, who, loose), root = articleOf(made, ${ASSISTANT}), filled = [];
        if (root && root.children.length === part.length) try {
          var letters = function (node) { return ((node && node.textContent) || '').replace(/[\\s\\u00a0]/g, '').length; };
          var hollow = [];
          Array.prototype.forEach.call(root.children, function (section, index) {
            var heading = section.firstElementChild && /^H[1-6]$/.test(section.firstElementChild.tagName) ? section.firstElementChild : null;
            if (letters(section) - letters(heading) < 2 && !section.querySelector('img,picture,svg,canvas,video,table,pre,math,[data-setdown-math]')) hollow.push(index);
          });
          // What the page already holds of the stored conversation first. A turn that is still empty after
          // that is worth the wait for the site: Reader would show its heading over nothing.
          for (var round = 0; round < 2 && hollow.length; round++) {
            var known = await conversation(round === 1), texts = known.texts, placed = placedOf(known);
            var messageOf = function (turn) { return turn ? placed.findIndex(function (el) { return !!el && (el === turn || turn.contains(el) || el.contains(turn)); }) : -1; };
            hollow = hollow.filter(function (index) {
              var own = messageOf(part[index]), before = messageOf(part[index - 1]), after = messageOf(part[index + 1]);
              var at = own >= 0 ? own : before >= 0 ? before + 1 : after >= 0 ? after - 1 : -1;
              // Nothing around it is found by text either (one-word prompts): a page that holds every message holds them in order.
              if (at < 0 && list.length === texts.length) at = list.indexOf(part[index]);
              if (!texts[at] || (own < 0 && placed[at] && placed[at] !== part[index])) return true;
              var slot = made.createElement('div');
              slot.setAttribute('data-setdown-fill', String(filled.length));
              root.children[index].append(slot); filled.push(texts[at].text + (texts[at].sources ? '\\n\\n' + texts[at].sources.trim() : ''));
              return false;
            });
          }
        } catch (_) {}
        return { clone: made, root: root, fills: filled, exchange: part };
      };
      // The ways of finding the turns, in the order they are asked. Each stands alone: one that fails, or
      // finds turns that are not the window's, leaves the next one as it was.
      var address = ${CONVERSATION_ADDRESS};
      // The elements the page draws the stored messages in, and who speaks in each.
      var located = function (known) {
        var who = new Map(), list = [];
        placedOf(known).forEach(function (turn, index) { if (turn && !who.has(turn)) { who.set(turn, known.texts[index].role); list.push(turn); } });
        return { list: list, who: who };
      };
      // The exchange being read, by the site's own record of the conversation: the message that holds what
      // the window shows, and the element that draws it. On a page that is not drawn, every message's place.
      var onScreen = ${readMessage.toString()};
      var readOf = function (known) {
        var read = [];
        try { read = seen.length && known.texts.length ? onScreen(doc, known.texts, seen, scope) : []; } catch (_) {}
        if (!read.length) return located(known);
        var who = new Map();
        read.forEach(function (one) { who.set(one.turn, one.role); });
        return { list: read.map(function (one) { return one.turn; }), who: who };
      };
      var ways = [
        ['names', function () { var list = turnsBy(doc, 'names'); return { list: list, who: speakers(list) }; }],
        ['headings', function () { var list = turnsBy(doc, 'headings', scope); return { list: list, who: speakers(list) }; }],
        // The site's own record of the conversation, as the page already holds it: no wait.
        ['stored', async function () { return readOf(await conversation(false)); }],
        // The page holds none, or one that does not say what is being read (a new answer; the key pressed
        // before the page was made ready): the site is asked, and waited for. Reader shows one exchange
        // exactly, which the pieces below cannot promise. The site is not asked twice within a short time
        // (loadConversation): the answer is then what the page holds, and nothing is waited for.
        ['asked', async function () {
          var held = await conversation(false), known = await conversation(true);
          return known.data && known.data !== held.data ? readOf(known) : null;
        }],
        // A conversation's address, and nothing says what its turns are: the pieces of what the window shows,
        // first in the part of the page the conversation was found in, then in the whole page.
        ['pieces', function () { return address ? { list: piecesOf(doc, vh, scope), who: new Map(), loose: true } : null; }],
        ['window', function () { return address && scope !== doc.body ? { list: piecesOf(doc, vh, doc.body), who: new Map(), loose: true } : null; }]
      ];
      // A way is taken when its turns are what is being read. Reader shows the turn on the reading line with
      // its question, not every turn of the window, so how much of the window an article holds does not decide.
      var best = null;
      for (var step = 0; step < ways.length && !way; step++) {
        var note = { way: ways[step][0] }, since = performance.now();
        tried.push(note);
        try {
          var found = await ways[step][1]();
          note.turns = found ? found.list.length : 0;
          if (!note.turns) continue;
          var part = shown(found.list, vh, found.loose ? undefined : found.who, golden);
          note.shown = part.length;
          if (!part.length) continue;
          if (/*SKELETON*/false) note.part = part.slice(0, 4);
          var made = await talk(part, found.list, found.who, !!found.loose);
          if (!made.root) continue;
          var cover = holds(made.root.textContent + ' ' + made.fills.join(' '), part);
          note.held = Math.round(cover.part * 100) / 100; note.line = cover.line;
          made.way = note.way; made.score = cover.part + (cover.line ? 1 : 0);
          if (cover.line) { best = made; way = note.way; }
          else if (!best || made.score > best.score) best = made;
        } catch (error) { note.error = String((error && error.message) || error).slice(0, 160); }
        note.ms = Math.round(performance.now() - since);
      }
      // No way's turns are what is being read. Whichever article holds most of the window is shown, an article finder's included.
      if (best && !way) try {
        var plain = copyPage([], null, false), read = new Readability(plain).parse();
        if (read && read.content && (read.length || 0) >= 200) {
          var box = plain.createElement('div');
          box.innerHTML = read.content;
          var other = holds(box.textContent, null);
          tried.push({ way: 'article', held: Math.round(other.part * 100) / 100, line: other.line });
          if (other.part + (other.line ? 1 : 0) > best.score) { article = read; clone = plain; best = null; way = 'article'; }
        }
      } catch (_) {}
      if (best) { clone = best.clone; talkRoot = best.root; fills = best.fills; exchange = best.exchange; way = way || best.way; }
      // A development run also notes how the page is built around the reading line: tags, the names of
      // attributes and classes, counts and sizes. Nothing the page says is in it.
      if (/*SKELETON*/false) try {
        var shape = function (el) {
          var keep = ['role', 'data-testid', 'data-turn', 'data-message-author-role', 'data-message-role', 'data-is-streaming', 'dir', 'aria-hidden'];
          var classes = (el.getAttribute('class') || '').split(/\\s+/).filter(function (token) { return /^[\\w:\\/\\-\\[\\].%!]{1,32}$/.test(token); }).slice(0, 8).join('.');
          var names = Array.prototype.map.call(el.attributes, function (attribute) {
            return keep.indexOf(attribute.name) >= 0 ? attribute.name + '=' + String(attribute.value).replace(/\\d+/g, 'N').slice(0, 40) : attribute.name;
          }).filter(function (name) { return name !== 'class' && name !== 'style'; }).slice(0, 14).join(' ');
          var box = el.getBoundingClientRect(), style = getComputedStyle(el), siblings = el.parentElement ? el.parentElement.children : [el];
          return el.tagName.toLowerCase() + (classes ? '.' + classes : '') + ' [' + names + '] #' + Array.prototype.indexOf.call(siblings, el) + '/' + siblings.length + ' kids=' + el.children.length
            + ' letters=' + bare(el.textContent).length + ' box=' + Math.round(box.width) + 'x' + Math.round(box.height) + '@' + Math.round(box.top) + ' ' + style.position + '/' + style.display + '/' + style.overflowY;
        };
        var from = reading.length ? reading[0].el : doc.elementFromPoint(window.innerWidth / 2, golden), chain = [], families = [];
        for (var node = from; node && node !== doc.documentElement && chain.length < 40; node = node.parentElement) {
          chain.push(shape(node));
          var parent = node.parentElement;
          if (parent && parent.children.length >= 3 && parent.children.length <= 80 && families.length < 6) {
            families.push({ level: chain.length - 1, children: Array.prototype.slice.call(parent.children, 0, 24).map(function (child) {
              return child.tagName.toLowerCase() + '(' + Array.prototype.filter.call(child.attributes, function (a) { return a.name !== 'class' && a.name !== 'style'; }).map(function (a) { return a.name; }).slice(0, 6).join(' ') + ') ' + bare(child.textContent).length; }) });
          }
        }
        var kept = asked.kept ? await asked.kept : null, nearest = seen.filter(function (sample) { return !!sample.letters; }).sort(function (one, other) { return one.away - other.away; }).slice(0, 8);
        var plain = kept ? kept.texts.map(function (message) { return bare(message.text); }) : [];
        skeleton = { view: window.innerWidth + 'x' + vh, line: Math.round(golden), scope: scope ? shape(scope) : '', chain: chain, families: families,
          headings: Array.prototype.slice.call((scope || doc.body).querySelectorAll('h1,h2,h3,h4,h5,h6'), 0, 30).map(function (heading) { return shape(heading) + ' label=' + (heading.getAttribute('aria-label') || '').length; }),
          ways: tried.map(function (note) { return { way: note.way, shown: (note.part || []).map(shape) }; }),
          stored: { messages: plain.length, roles: kept ? kept.texts.map(function (message) { return message.role[0]; }).join('') : '', sizes: plain.map(function (text) { return text.length; }),
            samples: nearest.map(function (sample) { return { away: Math.round(sample.away), letters: sample.letters.length, tag: sample.el.tagName.toLowerCase(),
              messages: plain.map(function (text, index) { return text.indexOf(sample.letters) >= 0 ? index : -1; }).filter(function (index) { return index >= 0; }) }; }) } };
        // The figures of the article: their elements and how each is drawn, the words as their number.
        if (talkRoot) skeleton.figures = Array.prototype.slice.call(talkRoot.querySelectorAll('[data-setdown-figure]'), 0, 12).map(function (figure) {
          var lines = [], walk = function (el, depth) {
            if (lines.length >= 120) return;
            var own = 0;
            Array.prototype.forEach.call(el.childNodes, function (node) { if (node.nodeType === 3) own += bare(node.nodeValue).length; });
            lines.push(new Array(depth + 1).join(' ') + el.tagName.toLowerCase() + (own ? ' ' + own : '') + ' | ' + (el.getAttribute('data-setdown-style') || ''));
            Array.prototype.forEach.call(el.children, function (child) { walk(child, depth + 1); });
          };
          walk(figure, 0);
          return lines;
        });
      } catch (error) { skeleton = { failed: String((error && error.message) || error).slice(0, 200) }; }
      tried.forEach(function (note) { delete note.part; });
    }
    if (!clone) clone = copyPage([], null, false);
    // Strip SVG before either extraction path, so the displayed and exported
    // snapshots agree, while the live page and its block ordinals stay intact.
    if (namu) (${removeNamuSvg.toString()})(clone);
    var namuRoot = namu ? (${namuArticleRoot.toString()})(clone) : null;
    var ownRoot = namuRoot || talkRoot;
    if (ownRoot) ownRoot.querySelectorAll('a[href],img').forEach(function (el) {
      var key = el.tagName === 'IMG' ? 'src' : 'href'; var value = el.getAttribute(key);
      if (value && !value.startsWith('#')) try { el.setAttribute(key, new URL(value, doc.baseURI).href); } catch (_) {}
      if (key === 'src') el.removeAttribute('srcset');
    });
    article = namuRoot ? { title: doc.querySelector('h1')?.textContent || doc.title.replace(/ - 나무위키$/, ''),
      siteName: '나무위키', content: namuRoot.outerHTML, length: namuRoot.textContent.length }
      : talkRoot ? { title: doc.title.replace(/ [-–|] Claude$/, ''), siteName: ${ASSISTANT}, content: talkRoot.outerHTML, length: talkRoot.textContent.length }
      : article || new Readability(clone).parse();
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
      way: way || (namuRoot ? 'namu' : 'article'),
      tried: tried,
      seen: seen.length,
      ms: Math.round(performance.now() - began),
      waited: Math.round(waited),
      skeleton: skeleton,
    };
  } catch (error) { return { failed: String((error && error.message) || error).slice(0, 160) }; }
})()`;

/**
 * Ahead of Reader's key, on a conversation page: where the page's own markup does not say which turn is
 * being read, or draws that turn where a copy cannot read it, the site is asked for the conversation once
 * the page stands still. Reader's key then takes it from the page and does not wait.
 *
 * The page is watched for changes: another conversation opened inside the page, a new answer. It is
 * looked at once nothing has changed for PREPARE_QUIET_MS, and acted on only when its text was the same at
 * two such looks in a row: an answer that is still being written changes it at every look, and a
 * conversation runs to megabytes, so it is fetched when the answer is complete and not while it arrives.
 * The site is asked only when the conversation the page already holds does not say what the window shows
 * (readMessage), and loadConversation does not ask twice within a short time. A page that names its turns
 * and holds their text is never asked for anything.
 */
const PREPARE_QUIET_MS = 1000;
const preparation = `(async function () {
  try {
    if (!(${CONVERSATION})) return 'no conversation';
    var doc = document, watching = Symbol.for('setdown.conversation.watch');
    if (window[watching]) return 'watching';
    var turnsBy = ${conversationTurns.toString()}, speakers = ${conversationSpeakers.toString()}, shown = ${conversationExchange.toString()};
    var scopeOf = ${conversationScope.toString()}, lettersOf = ${windowLetters.toString()}, readingOf = ${readingSamples.toString()};
    var load = ${loadConversation.toString()}, messagesOf = ${conversationMessages.toString()}, onScreen = ${readMessage.toString()};
    var timer = 0, last = '', parsed = new WeakMap();
    var later = function () { clearTimeout(timer); timer = setTimeout(look, ${PREPARE_QUIET_MS}); };
    // A turn the page holds as text or as a picture. One drawn where a copy does not reach has neither.
    var said = function (turn) {
      var letters = (turn.textContent || '').replace(/[\\s\\u00a0]/g, '').length;
      turn.querySelectorAll('h1,h2,h3,h4,h5,h6,button,[role="button"]').forEach(function (el) { letters -= (el.textContent || '').replace(/[\\s\\u00a0]/g, '').length; });
      return letters >= 2 || !!turn.querySelector('img,picture,canvas,video,table,pre,math');
    };
    var look = async function () {
      try {
        if (!(${CONVERSATION_ADDRESS})) { last = ''; return; }
        var vh = window.innerHeight || 1, golden = vh * ${GOLDEN_TOP_RATIO}, scope = null;
        try { scope = scopeOf(doc, vh); } catch (_) {}
        var part = scope || doc.body, letters = (part.textContent || '').length;
        part.querySelectorAll('[contenteditable]:not([contenteditable="false"]), textarea').forEach(function (box) { letters -= (box.textContent || '').length; });
        var now = location.pathname + ':' + letters;
        if (now !== last) { last = now; later(); return; }
        var seen = [];
        try { seen = lettersOf(doc, vh, golden, scope); } catch (_) {}
        var reading = readingOf(seen);
        // The turn being read, found by the page's names or by its headings, with its text: nothing to ask for.
        var enough = function (list) {
          var read = list.length ? shown(list, vh, speakers(list), golden) : [];
          if (!read.length || !read.every(said)) return false;
          return reading.filter(function (sample) { return read.some(function (turn) { return turn.contains(sample.el); }); }).length * 2 >= reading.length;
        };
        if (enough(turnsBy(doc, 'names')) || enough(turnsBy(doc, 'headings', scope))) return;
        // The conversation the page already holds says what is being read: nothing to ask for either.
        var data = await load(scope, true);
        if (data && typeof data === 'object') {
          var texts = parsed.get(data);
          if (!texts) { texts = messagesOf(data); parsed.set(data, texts); }
          if (!seen.length || onScreen(doc, texts, seen, scope).length) return;
        }
        await load(scope);
      } catch (_) {}
    };
    var watch = new MutationObserver(later);
    watch.observe(doc.documentElement, { childList: true, subtree: true, characterData: true });
    window[watching] = watch;
    later();
    return 'watching';
  } catch (error) { return 'failed: ' + String((error && error.message) || error).slice(0, 160); }
})()`;

/** Start preparing a conversation page for Reader. Once per document; other pages are left alone. */
export async function prepareConversation(contents: WebContents): Promise<void> {
  if (contents.isDestroyed() || !isConversationHost(contents.getURL())) return;
  const state = await bounded<unknown>(contents.mainFrame.executeJavaScript(preparation), 'no answer', 5_000);
  if (typeof state === 'string' && state.startsWith('failed')) console.warn(`[reader] preparation ${state}`);
}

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
    named: Array.prototype.map.call(document.querySelectorAll('[data-testid^="conversation-turn-"], [data-message-role], [data-message-author-role], [data-turn], [data-testid="user-message"], [data-testid="assistant-message"], .font-claude-response, .font-claude-message'), drawn).slice(0, 400) };
})()`;
async function dumpReaderPage(directory: string, contents: WebContents, raw: unknown): Promise<void> {
  const seen = await bounded<Record<string, unknown> | null>(contents.mainFrame.executeJavaScript(describePage) as Promise<Record<string, unknown> | null>, null, 5_000);
  const name = path.join(directory, `reader-${new Date().toISOString().replace(/[:.]/g, '-')}`), made = (raw ?? {}) as Record<string, unknown>;
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(`${name}-page.html`, typeof seen?.markup === 'string' ? seen.markup : '');
  await fs.writeFile(`${name}-article.html`, typeof made.content === 'string' ? made.content : '');
  await fs.writeFile(`${name}-facts.json`, JSON.stringify({ ...seen, markup: undefined, article: raw ? { ...made, content: undefined } : null }, null, 1));
}

/**
 * One line per extraction of a conversation page: which way found the turns, and for each way asked how many
 * turns it found, how many of them Reader would show, and how much of the window's letters its article held
 * (`!` where it left out the reading line) and how long it took. `took` is the whole extraction, `page` the
 * page's part of it, `data` the wait for the stored conversation. Names and numbers only, nothing of the page. A reader's signed-in
 * page cannot be opened anywhere else, and this line is what tells afterwards why Reader showed what it showed.
 * A development run (`npm run dev`) also appends it to `setdown-reader-trace.log` in the system's temporary
 * directory, because that run's terminal is its reader's, and after it how the page is built around the
 * reading line: tags, names of attributes and classes, counts and sizes, and none of the page's text.
 */
export function readerTrace(url: string, raw: Record<string, unknown> | null, took?: number): string {
  let host = '';
  try { host = new URL(url).hostname; } catch { /* no host to name */ }
  if (!raw || typeof raw.content !== 'string') return `[reader] ${host} way=none${typeof took === 'number' ? ` took=${Math.round(took)}ms` : ''}${typeof raw?.failed === 'string' ? ` error(${raw.failed})` : ''}`;
  const notes = (Array.isArray(raw.tried) ? raw.tried : []).filter((note): note is Record<string, unknown> => !!note && typeof note === 'object');
  const told = notes.map(note => `${String(note.way)}:${typeof note.error === 'string' ? `error(${note.error})`
    : `${Number(note.turns) || 0}/${Number(note.shown) || 0}${typeof note.held === 'number' ? `/${note.held}${note.line === false ? '!' : ''}` : ''}`}${typeof note.ms === 'number' ? `@${note.ms}ms` : ''}`);
  const time = `${typeof took === 'number' ? ` took=${Math.round(took)}ms` : ''}${typeof raw.ms === 'number' ? ` page=${raw.ms}ms` : ''}${typeof raw.waited === 'number' && raw.waited > 0 ? ` data=${raw.waited}ms` : ''}`;
  // How many figures of the page the article keeps as drawn (core/browser/reader-figure.ts).
  const figures = raw.content.split('data-setdown-figure=').length - 1;
  return `[reader] ${host} way=${String(raw.way ?? '')} seen=${Number(raw.seen) || 0}${figures ? ` figures=${figures}` : ''}${time}${told.length ? ` ${told.join(' ')}` : ''}`;
}

/** Run Readability over a clone of the live page. The page itself is not
 * mutated, navigated, or reloaded; returning from reader mode is instant. */
export async function extractReaderArticle(contents: WebContents): Promise<ReaderSnapshot | null> {
  const source = await readabilitySource().catch(() => null);
  if (!source || contents.isDestroyed()) return null;
  const url = contents.getURL(), began = performance.now();
  // A development run keeps Reader's line in a file (its terminal is its reader's), with how the page is built.
  const development = !!process.env.VITE_DEV_SERVER_URL;
  const script = development || process.env.SETDOWN_READER_DUMP ? extraction.split('/*SKELETON*/false').join('true') : extraction;
  const raw = await bounded<Record<string, unknown> | null>(contents.mainFrame.executeJavaScript(`${source}\n;${script}`) as Promise<Record<string, unknown> | null>, null);
  if (isConversationHost(url)) {
    const line = readerTrace(url, raw, performance.now() - began);
    console.info(line);
    if (development) void fs.appendFile(path.join(os.tmpdir(), 'setdown-reader-trace.log'),
      `${new Date().toISOString()} ${line}\n${raw?.skeleton ? `${JSON.stringify(raw.skeleton)}\n` : ''}`, { mode: 0o600 }).catch(() => {});
  }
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
