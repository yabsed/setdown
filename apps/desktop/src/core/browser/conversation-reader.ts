/**
 * Conversation pages in web Reader: a chat with an assistant is a sequence of turns, not one article.
 *
 * Readability chooses one candidate and keeps the siblings that score like it. Of a conversation it
 * keeps whichever turns scored highest, and Reader then showed those whatever turn the page was
 * showing: another answer, or the answer in view with its text dropped. On the hosts below Reader
 * shows what is being read: the turn on the window's reading line, with the question an answer belongs to
 * and the answer a question got. Those turns are in the document whatever the page has not loaded around them.
 *
 * ChatGPT serves several front ends, changes them often, and one address gets one or another:
 * - `section[data-testid="conversation-turn-N"]`, each in a slot of a list inside a pane that scrolls.
 *   Only the turns near the view are in the document; the others are empty slots that hold their height.
 * - `ol[data-conversation-transcript] > li[data-message-role]`, in a page that scrolls. The speaker
 *   heading has no text, only an `aria-label`.
 * So the page's markup names are only the first thing asked. What every front end has is a heading before
 * each turn that says who speaks and that only a screen reader gets: the turns are found by those headings
 * next. Where neither finds a turn, the conversation ChatGPT stores says what the turns are, and its
 * messages are looked for on the page by their text (conversation-data.ts). Where that cannot be read
 * either, Reader takes the pieces of what the window shows (conversationPieces).
 *
 * No way is trusted for what it found. The measure is the window: the turns Reader shows must hold what
 * stands on the reading line, and the article made of them its letters (windowLetters). Turns that do not
 * are not shown, and the next way is asked; the last one is made of what the window shows and of nothing else. Where the conversation stands on the page
 * is asked of the window too (conversationScope), not of a name: on 2026-12-02 every way but the first
 * looked inside the page's first `main`, the reader's own signed-in page kept its conversation elsewhere,
 * and Reader showed an answer that was not on the screen. What belongs to a turn is decided by what the
 * page shows, not by names.
 *
 * Claude (claude.ai) is read by the same ways since 2026-12-02; until then its conversations went to the
 * article finder, and Reader showed one answer whatever answer the window showed. Its page names what a
 * turn says, not the turn: the question's text (`[data-testid="user-message"]`) and the answer's body
 * (`.font-claude-response`; the names kepano/defuddle reads, MIT, src/extractors/claude.ts at 1cac0b0).
 * It has no heading that says who speaks. Where the names find nothing that the window shows, the
 * conversation Claude stores is asked as ChatGPT's is, and after that the pieces of the window.
 *
 * The functions are self-contained DOM code, also serialized into the remote main frame, so they name
 * no module binding (see namu-reader.ts). The page itself is never changed.
 */
export const CONVERSATION_HOSTS: readonly string[] = ['chatgpt.com', 'claude.ai'];
/** Whether a path of a conversation host is a conversation's: a shared one, or the reader's own. */
export const CONVERSATION_PATH = /^\/(?:share|c|g|chat)\//;
export function isConversationHost(url: string): boolean {
  try { return CONVERSATION_HOSTS.includes(new URL(url).hostname); } catch { return false; }
}

/** On the copy: a turn that Reader shows. */
export const READER_TURN = 'data-setdown-turn';
/** On the copy: what the page does not show. `speaker` is the heading that says who speaks, which Reader does show. */
export const READER_UNSEEN = 'data-setdown-unseen';
/** On the copy: an element whose line breaks the page shows (`white-space: pre-wrap`). */
export const READER_LINES = 'data-setdown-lines';
/** On the copy: an element whose cells the page draws side by side on one line (the name of a chart's bar and its value). */
export const READER_ROW = 'data-setdown-row';
/** On the copy: a list item the page draws without a mark, in a piece of a page that names no turn. */
export const READER_UNLISTED = 'data-setdown-unlisted';
/** On the copy: a run of text the page sets apart by style alone (`strong`, `em`, `code`, space separated). */
export const READER_INLINE = 'data-setdown-inline';

/**
 * The turns of a conversation page, in page order; none on any other page of the host. Asked of the live page.
 * `by` asks one way only: the page's names for a turn, or the headings that say who speaks. `within` is the
 * part of the page the conversation stands in (conversationScope).
 */
export function conversationTurns(doc: Document, by?: 'names' | 'headings', within?: HTMLElement | null): HTMLElement[] {
  const named = by === 'headings' ? [] : Array.from(doc.querySelectorAll<HTMLElement>('[data-testid^="conversation-turn-"], [data-conversation-transcript] > [data-message-role]'));
  if (!named.length && by !== 'headings') {
    // Claude names what a turn says, not the turn. The turn is the largest element around one such name that
    // holds no other and no box to type in: what was attached to a question stands beside its text.
    const said = '[data-testid="user-message"], [data-testid="assistant-message"], .font-claude-response, .font-claude-message';
    const marks = Array.from(doc.querySelectorAll<HTMLElement>(said)).filter(mark => !mark.parentElement?.closest(said));
    const held = new Map<Element, number>();
    for (const mark of marks) for (let node = mark.parentElement; node; node = node.parentElement) held.set(node, (held.get(node) ?? 0) + 1);
    const typed = 'textarea, input, select, [contenteditable]:not([contenteditable="false"])';
    for (const mark of marks) {
      let turn = mark;
      // One turn alone has no other to stop at: it is what the page names.
      while (marks.length > 1 && turn.parentElement && turn.parentElement !== doc.body && held.get(turn.parentElement) === 1 && !turn.parentElement.querySelector(typed)) turn = turn.parentElement;
      named.push(turn);
    }
  }
  if (named.length || by === 'names') return named;
  // Markup this code does not know: the headings that say who speaks, hidden from the eye.
  const view = doc.defaultView, scope = within ?? doc.querySelector('main, [role="main"]') ?? doc.body;
  if (!view || !scope) return [];
  const speakers = Array.from(scope.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')).filter(heading => {
    if (!heading.textContent?.trim()) return !!heading.getAttribute('aria-label')?.trim();
    const style = view.getComputedStyle(heading);
    return style.position === 'absolute' && /hidden|clip/.test(style.overflow) && parseFloat(style.width) <= 1 && parseFloat(style.height) <= 1;
  });
  if (speakers.length < 2) return [];
  // A conversation has two speakers. A page may hide another heading of its own among theirs: the
  // speakers' are the two kinds that come most often, and where every kind comes as often (one exchange),
  // the ones of one make.
  let spoken = speakers;
  const kinds = new Map<string, HTMLElement[]>();
  for (const heading of speakers) {
    const label = (heading.textContent?.trim() || heading.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
    kinds.set(label, (kinds.get(label) ?? []).concat(heading));
  }
  if (kinds.size > 2) {
    const ranked = Array.from(kinds.values()).sort((one, other) => other.length - one.length);
    if (ranked[1].length > ranked[2].length) spoken = speakers.filter(heading => ranked[0].includes(heading) || ranked[1].includes(heading));
    else {
      const makes = new Map<string, HTMLElement[]>();
      for (const heading of speakers) makes.set(heading.className, (makes.get(heading.className) ?? []).concat(heading));
      let most: HTMLElement[] = [];
      for (const group of makes.values()) if (group.length > most.length) most = group;
      if (most.length >= 2) spoken = most;
    }
  }
  const held = new Map<Element, number>();
  for (const heading of spoken) for (let node = heading.parentElement; node; node = node.parentElement) held.set(node, (held.get(node) ?? 0) + 1);
  // A turn is the largest element that holds one such heading. The turns need not stand side by side:
  // ChatGPT's signed-in front end of 2026-12 keeps each question with its answer in an element of their
  // own and draws only the exchanges near the window. Until then the turns were taken to be the largest
  // group of siblings, which on that page was one exchange: whichever the page listed first.
  const turns: HTMLElement[] = [];
  for (const heading of spoken) {
    let turn: HTMLElement = heading;
    while (turn.parentElement && held.get(turn.parentElement) === 1) turn = turn.parentElement;
    if (turn !== heading && turn.parentElement && scope.contains(turn) && turn !== scope) turns.push(turn);
  }
  return turns.length >= 2 ? turns : [];
}

/**
 * Who speaks in turns whose markup does not say: by the page's names for what a turn says (Claude), or by the
 * heading before each turn that a screen reader gets.
 * A conversation has two of them, one per speaker, in the reader's language. The assistant's holds its
 * name; where that does not tell them apart, the assistant is the one who says more. Empty where the
 * markup says who speaks, and where the headings are not of two kinds.
 */
export function conversationSpeakers(turns: readonly HTMLElement[]): Map<Element, string> {
  const roles = new Map<Element, string>(), kinds = new Map<string, HTMLElement[]>();
  // Claude's names say whose words a turn holds.
  const asks = '[data-testid="user-message"]', answers = '[data-testid="assistant-message"], .font-claude-response, .font-claude-message';
  const holds = (turn: HTMLElement, names: string) => turn.matches(names) || !!turn.querySelector(names);
  if (turns.some(turn => holds(turn, asks) || holds(turn, answers))) {
    for (const turn of turns) { if (holds(turn, asks)) roles.set(turn, 'user'); else if (holds(turn, answers)) roles.set(turn, 'assistant'); }
    return roles;
  }
  for (const turn of turns) {
    if (turn.matches('[data-turn], [data-message-role]') || turn.querySelector('[data-message-author-role]')) return roles;
    const heading = turn.querySelector('h1,h2,h3,h4,h5,h6');
    const label = (heading?.textContent?.trim() || heading?.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
    if (label) kinds.set(label, (kinds.get(label) ?? []).concat(turn));
  }
  if (kinds.size !== 2) return roles;
  const [one, other] = Array.from(kinds.keys());
  const named = (label: string) => /gpt|assistant/i.test(label);
  const letters = (label: string) => (kinds.get(label) ?? []).reduce((sum, turn) => sum + (turn.textContent?.length ?? 0), 0);
  const assistant = named(one) !== named(other) ? (named(one) ? one : other) : letters(one) >= letters(other) ? one : other;
  for (const [label, list] of kinds) for (const turn of list) roles.set(turn, label === assistant ? 'assistant' : 'user');
  return roles;
}

/**
 * The part of the page the conversation stands in: the `main` that holds what the window shows, the innermost
 * of several, and the page's body where none does. A page may have a `main` that is not around its
 * conversation, or more than one; the first in the document is not asked without looking. Without a drawn
 * page, the first `main`.
 */
export function conversationScope(doc: Document, height: number): HTMLElement {
  const mains = Array.from(doc.querySelectorAll<HTMLElement>('main, [role="main"]')), view = doc.defaultView;
  if (!mains.length) return doc.body;
  if (!view || typeof doc.elementFromPoint !== 'function') return mains[0];
  const width = view.innerWidth || doc.documentElement.clientWidth, votes = mains.map(() => 0);
  let asked = 0;
  for (const down of [0.25, 0.372, 0.5, 0.65]) for (const across of [0.5, 0.62]) {
    const hit = doc.elementFromPoint(width * across, height * down);
    if (!hit) continue;
    asked++;
    mains.forEach((main, index) => { if (main.contains(hit)) votes[index]++; });
  }
  if (!asked) return mains[0];
  let best = -1;
  votes.forEach((count, index) => {
    if (count > 0 && (best < 0 || count > votes[best] || (count === votes[best] && mains[best].contains(mains[index])))) best = index;
  });
  return best >= 0 && votes[best] * 2 >= asked ? mains[best] : doc.body;
}

/**
 * What the window shows down the reading column: the measure for what Reader holds, whatever way found the
 * turns. Sampled a line apart at three places across the column, and on the reading line itself: the element
 * directly under each point that has text of its own, or is a picture. `letters` are a run of its letters (a
 * word in a wrapper of its own counts with the words around it; empty for a picture and for a few letters),
 * `away` its distance from the reading line in pixels, `line` that line's height in the window. Left out is
 * what Reader never shows: controls, the box to type in, the bars the page lays over itself (its header, its
 * message box: fixed or sticky, and less than four tenths of the window tall), drawings and formulas.
 * Empty on a page that is not drawn.
 */
export function windowLetters(doc: Document, height: number, line: number, within?: HTMLElement | null): { el: Element; letters: string; away: number }[] {
  const view = doc.defaultView, scope = within ?? doc.body;
  if (!view || !scope || typeof doc.elementFromPoint !== 'function') return [];
  const box = scope.getBoundingClientRect(), left = Math.max(0, box.left), right = Math.min(view.innerWidth || box.right, box.right);
  if (!(right > left)) return [];
  const apart = 'button,[role="button"],textarea,input,select,nav,[contenteditable]:not([contenteditable="false"]),[aria-hidden="true"],svg,math,.katex,mjx-container,'
    + '[data-conversation-inline-beacon-slot],[data-conversation-ads-supplement]';
  const bare = (value: string | null | undefined) => (value ?? '').replace(/[^\p{L}\p{N}]+/gu, '');
  const over = new Map<Element, boolean>();
  const laidOver = (el: Element): boolean => {
    const chain: Element[] = [];
    let result = false;
    for (let node: Element | null = el; node && node !== doc.documentElement; node = node.parentElement) {
      const known = over.get(node);
      if (known !== undefined) { result = known; break; }
      chain.push(node);
      // A bar that stays where it is while the page scrolls. A page may keep its whole content in such an
      // element too (ChatGPT's `main` is sticky; measured 2026-12-02): that one is as tall as the window.
      if (/fixed|sticky/.test(view.getComputedStyle(node).position) && node.getBoundingClientRect().height < height * 0.4) { result = true; break; }
    }
    for (const node of chain) over.set(node, result);
    return result;
  };
  const rows: number[] = [line - 12, line, line + 12];
  for (let y = Math.round(height * 0.12); y < height * 0.88; y += 20) rows.push(y);
  const found = new Map<Element, { el: Element; letters: string; away: number }>();
  for (const y of rows) {
    if (!(y >= 1 && y < height)) continue;
    for (const across of [0.3, 0.5, 0.7]) {
      const hit = doc.elementFromPoint(left + (right - left) * across, y);
      if (!hit || !scope.contains(hit) || hit.closest(apart) || laidOver(hit)) continue;
      const picture = /^(?:IMG|PICTURE|VIDEO|CANVAS)$/.test(hit.tagName);
      if (!picture && !Array.from(hit.childNodes).some(node => node.nodeType === 3 && !!bare(node.nodeValue))) continue;
      const away = Math.abs(y - line), known = found.get(hit);
      if (known) { known.away = Math.min(known.away, away); continue; }
      let letters = '';
      if (!picture) {
        // A word in a wrapper of its own says too little: the letters around it, in the block it belongs to.
        let around: Element = hit;
        while (bare(around.textContent).length < 16 && around.parentElement && around !== scope
          && !/^(?:P|LI|H[1-6]|TD|TH|DD|DT|PRE|BLOCKQUOTE|FIGCAPTION)$/.test(around.tagName)) around = around.parentElement;
        let before = 0;
        if (around !== hit) {
          const lead = doc.createRange();
          lead.setStart(around, 0); lead.setEndBefore(hit);
          before = bare(lead.toString()).length;
        }
        const from = Math.max(0, before - 8);
        letters = bare(around.textContent).slice(from, from + 24);
      }
      found.set(hit, { el: hit, letters: letters.length >= 6 ? letters : '', away });
    }
  }
  return Array.from(found.values());
}

/**
 * Of what the window shows (windowLetters), the samples that say what is being read: the nearest to the
 * reading line, and what stands within 30 pixels further than that. A reading line on a chart or a picture
 * has no letters on it, and the turn being read is still the one around it. On 2026-12-02 a check that
 * asked only for samples on the line itself passed with none, for turns that held nothing of the window.
 */
export function readingSamples<T extends { away: number }>(seen: readonly T[]): T[] {
  let nearest = Infinity;
  for (const sample of seen) nearest = Math.min(nearest, sample.away);
  return seen.filter(sample => sample.away <= nearest + 30);
}

/**
 * The pieces of a conversation page that names nothing: no turn by the page's names, none by a heading,
 * and no stored conversation to measure the page with. The conversation is what the window shows down the
 * middle of the page (of `within`, see conversationScope), outside the box the reader types in: the largest
 * element there that holds no such box. Its pieces are the first elements below it that stand one after
 * another with something to read. Where the page keeps its turns in one list they are the turns; otherwise
 * the conversation is one piece. Either way Reader holds what the window shows, which one best candidate of
 * an article finder does not: of a conversation that is its longest answer. Empty on a page that is not drawn.
 */
export function conversationPieces(doc: Document, height: number, within?: HTMLElement | null): HTMLElement[] {
  const view = doc.defaultView, scope = within ?? doc.querySelector<HTMLElement>('main, [role="main"]') ?? doc.body;
  if (!view || !scope || typeof doc.elementFromPoint !== 'function') return [];
  const typed = 'textarea, input, select, [contenteditable]:not([contenteditable="false"])';
  const box = scope.getBoundingClientRect(), left = Math.max(0, box.left), right = Math.min(view.innerWidth || box.right, box.right);
  const votes = new Map<HTMLElement, number>(), asked = new Map<Element, HTMLElement | null>();
  // The largest element around a point that holds no box to type in. Many points fall in one paragraph.
  const around = (hit: HTMLElement): HTMLElement | null => {
    if (hit === scope || !scope.contains(hit) || hit.closest(typed) || hit.querySelector(typed)) return null;
    let node = hit;
    while (node.parentElement && node.parentElement !== scope && !node.parentElement.querySelector(typed)) node = node.parentElement;
    return node.textContent?.trim() ? node : null;
  };
  for (let y = 1; y < height; y += 12) {
    const hit = doc.elementFromPoint(left + (right - left) / 2, y) as HTMLElement | null;
    if (!hit) continue;
    if (!asked.has(hit)) asked.set(hit, around(hit));
    const node = asked.get(hit);
    if (node) votes.set(node, (votes.get(node) ?? 0) + 1);
  }
  let whole: HTMLElement | null = null, most = 0, all = 0;
  for (const [node, count] of votes) { all += count; if (count > most) { whole = node; most = count; } }
  if (!whole) return [];
  // What stands in the flow with something to read: not what is hidden, clipped to a pixel, or laid over the page.
  const reads = (el: Element): boolean => {
    const style = view.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || /fixed|sticky|absolute/.test(style.position)) return false;
    if (!el.textContent?.trim() && !el.querySelector('img,picture,video,canvas')) return false;
    if (style.display === 'contents') return true;
    const size = el.getBoundingClientRect();
    return size.width > 1 && size.height > 1;
  };
  // The window shows several such elements: the box to type in stands among the conversation's parts, so none
  // of them is the whole. They are the pieces, with what stands beside them and is not in the window now.
  if (most < all * 0.9) {
    const shown = Array.from(votes.keys()), list = shown[0].parentElement;
    if (list && shown.every(node => node.parentElement === list)) {
      return (Array.from(list.children) as HTMLElement[]).filter(part => reads(part) && !part.matches(typed) && !part.querySelector(typed));
    }
    return shown.sort((one, other) => one.compareDocumentPosition(other) & 4 /* Node.DOCUMENT_POSITION_FOLLOWING */ ? -1 : 1);
  }
  for (let node: HTMLElement = whole; ;) {
    const parts = (Array.from(node.children) as HTMLElement[]).filter(reads);
    if (parts.length !== 1) return parts.length ? parts : [node];
    node = parts[0];
  }
}

/**
 * The turns Reader shows: the one being read, with the question it answers; of a question, the answer it got.
 * The turn being read is the one on the window's reading line (`line`, a height in the window; 0.372 of the
 * window where it is not given, GOLDEN_TOP_RATIO). A window often shows the end of one answer above the next
 * question and the start of its answer. Until 2026-12-02 Reader showed all of them; its reader asked for the
 * one being read alone, so Reader holds what stood on the reading line and nothing of another exchange.
 *
 * A turn stands on the line where the point of the conversation's column at that height belongs to it: that
 * leaves out what stands under the page's header, its message box or a notice. A line between two turns, or
 * under such a cover, belongs to the nearest turn the window shows, the one below first. On a page that is
 * drawn, turns of which the window shows none are not the turns being read: nothing is returned, and the
 * caller asks another way of finding them. Without hit testing (a page that is not drawn) the turns' boxes
 * decide: the one on the line, the nearest one, the last turn where none has a box.
 * `roles` says who speaks in a turn found by its text, which has no attribute to say so. A turn of which
 * nobody says who speaks is shown alone.
 */
export function conversationExchange(turns: readonly HTMLElement[], height: number, roles?: ReadonlyMap<Element, string>, line = height * 0.372): HTMLElement[] {
  const role = (turn: Element | undefined): string => {
    if (!turn) return '';
    if (roles?.has(turn)) return roles.get(turn) ?? '';
    for (const name of ['data-turn', 'data-message-role', 'data-message-author-role']) {
      const value = (turn.hasAttribute(name) ? turn : turn.querySelector(`[${name}]`))?.getAttribute(name);
      if (value === 'user' || value === 'assistant') return value;
    }
    return '';
  };
  if (!turns.length) return [];
  const doc = turns[0].ownerDocument;
  // A turn without a box of its own (`display: contents`, as on the signed-in front end of 2026-12) stands
  // where its content stands. Taken for a page that is not drawn, such turns gave the conversation's last one.
  const boxes = turns.map(turn => {
    const box = turn.getBoundingClientRect();
    if (box.width > 0 || box.height > 0 || !turn.firstChild) return box;
    try {
      const range = doc.createRange();
      range.selectNodeContents(turn);
      return range.getBoundingClientRect() ?? box;
    } catch { return box; }
  });
  let at = -1, drawn = false;
  const column = boxes.find(box => box.height > 0 && box.width > 0);
  if (doc && column && typeof doc.elementFromPoint === 'function') {
    const places = new Map<Element, number>(turns.map((turn, index) => [turn, index]));
    const turnAt = (y: number): number => {
      const hit = doc.elementFromPoint(column.left + column.width / 2, y);
      if (hit) drawn = true;
      for (let node = hit; node; node = node.parentElement) {
        const index = places.get(node);
        if (index !== undefined) return index;
      }
      return -1;
    };
    for (let away = 0; at < 0 && (line + away < height || line - away >= 1); away += 12) {
      if (line + away < height) at = turnAt(line + away);
      if (at < 0 && away && line - away >= 1) at = turnAt(line - away);
    }
    if (at < 0 && drawn) return [];
  }
  if (at < 0) {
    let nearest = Infinity;
    boxes.forEach((box, index) => {
      if (!box.height) return;
      const away = box.top > line ? box.top - line : box.bottom <= line ? line - box.bottom + 0.5 : 0;
      if (away < nearest) { nearest = away; at = index; }
    });
    if (at < 0) at = turns.length - 1;
  }
  let first = at, last = at;
  const speaks = role(turns[at]);
  if (speaks === 'assistant') {
    while (role(turns[first - 1]) === 'assistant') first--;
    if (role(turns[first - 1]) === 'user') first--;
  }
  if (speaks) while (role(turns[last + 1]) === 'assistant') last++;
  return turns.slice(first, last + 1);
}

/**
 * Write on the copy what only the live page can tell about the turns Reader shows: which elements they
 * are, what in them the page does not show (not rendered, or clipped to a pixel for screen readers), which
 * heading says who speaks, where the page shows a typed line break, which runs it sets apart as bold,
 * italic or code by style alone (ChatGPT's answers have no element that says so), and which short cells it
 * draws side by side on one line. `page` and `copy` hold
 * the same elements in the same order: call this before the copy is changed. A turn found by its text
 * (`roles`) is stamped with who speaks in it. `pieces` are not turns (conversationPieces): one of them may
 * hold several, so every such heading in it stays, each before what it speaks of.
 */
export function stampConversation(page: Document, copy: Document, exchange: readonly HTMLElement[], roles?: ReadonlyMap<Element, string>, pieces = false): void {
  const view = page.defaultView, shown = page.getElementsByTagName('*'), copies = copy.getElementsByTagName('*');
  if (!view || !exchange.length || shown.length !== copies.length) return;
  const wanted = new Set<Element>(exchange), mono = /mono|courier|consolas|menlo/i;
  for (let index = 0; index < shown.length; index++) {
    const turn = shown[index];
    if (!wanted.has(turn)) continue;
    const end = index + turn.getElementsByTagName('*').length;
    copies[index].setAttribute('data-setdown-turn', roles?.get(turn) ?? '');
    let speaker = false;
    for (let inner = index + 1; inner <= end; inner++) {
      const el = shown[inner], style = view.getComputedStyle(el), tag = el.tagName;
      const clipped = style.position === 'absolute' && /hidden|clip/.test(style.overflow) && parseFloat(style.width) <= 1 && parseFloat(style.height) <= 1;
      if ((pieces || !speaker) && /^H[1-6]$/.test(tag) && (clipped || (!el.textContent?.trim() && el.getAttribute('aria-label')?.trim()))) {
        speaker = true; copies[inner].setAttribute('data-setdown-unseen', 'speaker');
        inner += el.getElementsByTagName('*').length; continue;
      }
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || style.contentVisibility === 'hidden' || clipped) {
        // A formula's MathML is clipped beside its drawing; carryMath decides which copy of a formula stays.
        if (tag.toLowerCase() !== 'math' && !el.closest('math') && !el.querySelector('math')) {
          copies[inner].setAttribute('data-setdown-unseen', '');
          inner += el.getElementsByTagName('*').length;
        }
        continue;
      }
      // Short cells that stand side by side on one line are one line to a reader: a bar of a chart with its name
      // at one end and its value at the other. In a copy without the layout they would be a line each.
      if (/flex|grid/.test(style.display) && el.children.length >= 2 && !el.closest('table,pre,code,math,svg,button,a,[role="button"]')) {
        const cells = Array.from(el.children).filter(cell => !!cell.textContent?.trim());
        if (cells.length >= 2 && cells.length <= 6 && !cells.some(cell => /^H[1-6]$/.test(cell.tagName) || cell.querySelector('h1,h2,h3,h4,h5,h6,ul,ol,li,table,pre,blockquote,img,picture,button,[role="button"]'))) {
          const boxes = cells.map(cell => cell.getBoundingClientRect());
          // The height of a cell's words, not of its box: a segment of a bar is taller than the number in it.
          const words = (cell: Element, at: number) => {
            const range = page.createRange();
            range.selectNodeContents(cell);
            return typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect().height : boxes[at].height;
          };
          const line = cells.every((cell, at) => {
            const height = words(cell, at);
            return boxes[at].width > 1 && height > 1 && height < 2.2 * (parseFloat(view.getComputedStyle(cell).fontSize) || 16);
          });
          const beside = boxes.every((box, at) => at === 0 || box.left >= boxes[at - 1].right - 1);
          if (line && beside && Math.max(...boxes.map(box => box.top)) < Math.min(...boxes.map(box => box.bottom))) copies[inner].setAttribute('data-setdown-row', '');
        }
      }
      // A piece may hold the list the page keeps its turns in, which the page does not draw as a list.
      if (pieces && tag === 'LI' && style.listStyleType === 'none') copies[inner].setAttribute('data-setdown-unlisted', '');
      if (tag === 'PRE' || tag === 'CODE' || tag === 'TEXTAREA' || el.closest('pre,code,math,svg')) continue;
      if (/pre|break-spaces/.test(style.whiteSpace) && Array.from(el.childNodes).some(node => node.nodeType === 3 && (node.nodeValue ?? '').indexOf('\n') >= 0)) {
        copies[inner].setAttribute('data-setdown-lines', '');
      }
      if (tag !== 'SPAN' || !el.parentElement) continue;
      const around = view.getComputedStyle(el.parentElement), marks: string[] = [];
      if (Number(style.fontWeight) >= 600 && Number(around.fontWeight) < 600) marks.push('strong');
      if (style.fontStyle === 'italic' && around.fontStyle !== 'italic') marks.push('em');
      if (mono.test(style.fontFamily) && !mono.test(around.fontFamily)) marks.push('code');
      if (marks.length) copies[inner].setAttribute('data-setdown-inline', marks.join(' '));
    }
    index = end;
  }
}

/**
 * Write on the copy how the page draws the figures in the answers Reader shows (core/browser/reader-figure.ts):
 * a chart's bars, the boxes and arrows of a diagram, a card's frame, an icon beside its title. `page` and
 * `copy` hold the same elements in the same order: call this before the copy is changed.
 *
 * A figure is found by how it is drawn, not by a name: an element that stands as a block and has a
 * background or a border of its own, as far out as such elements go; and around an element drawn without
 * any letters (a bar outside any frame), what stands with it and is not the answer's running text. Not a
 * figure: a code block, a table, a quotation and what is pressed (Reader has its own form for each), a
 * question (its bubble is not a drawing), and a frame around all an answer says.
 *
 * Every element of a figure gets its drawing as declarations: its layout (flex and grid, gaps, margins,
 * padding), its frame and colours, and its text where that differs from the text around it. Sizes are
 * written relative to the text (`em`) and to the element around (`%`), so the figure is drawn at Reader's
 * type size and width. What is drawn without letters keeps its box: inside another such element (the
 * filled part of a bar) as a part of that one, wherever the page's own rule put it. An element with
 * letters keeps a width only where the page gave it one: the same as its neighbour in the next row
 * (the names of a chart's bars), or narrower than the room it had.
 */
export function stampFigures(page: Document, copy: Document, exchange: readonly HTMLElement[], roles?: ReadonlyMap<Element, string>): void {
  const view = page.defaultView, shown = page.getElementsByTagName('*'), copies = copy.getElementsByTagName('*');
  if (!view || !exchange.length || shown.length !== copies.length) return;
  const wanted = new Set<Element>(exchange);
  const lettersOf = new Map<Element, number>();
  const letters = (el: Element): number => {
    let count = lettersOf.get(el);
    if (count === undefined) { count = (el.textContent ?? '').replace(/[\s ]/g, '').length; lettersOf.set(el, count); }
    return count;
  };
  const number = (value: string) => parseFloat(value) || 0;
  const painted = (colour: string) => !!colour && colour !== 'transparent' && !/^rgba\([^)]*,\s*0(?:\.0+)?\)$/.test(colour) && !/\/\s*0(?:\.0+)?\)$/.test(colour);
  const round = (value: number) => Math.round(value * 1000) / 1000;
  const part = (value: number) => `${Math.round(value * 10000) / 100}%`;
  const SVG = 'http://www.w3.org/2000/svg';
  // Without letters and without a picture: a box that is nothing but its drawing.
  const bare = (el: Element) => letters(el) === 0 && !el.querySelector('img,picture,video,canvas,svg,math') && !/^(?:IMG|PICTURE|VIDEO|CANVAS|BR|HR)$/.test(el.tagName);
  for (let index = 0; index < shown.length; index++) {
    const turn = shown[index];
    if (!wanted.has(turn)) continue;
    const end = index + turn.getElementsByTagName('*').length;
    const asks = roles?.get(turn) === 'user' || turn.matches('[data-turn="user"],[data-message-role="user"]') || (!roles?.has(turn) && !!turn.querySelector('[data-message-author-role="user"]'));
    if (asks) { index = end; continue; }
    const place = new Map<Element, number>(), styles = new Map<Element, CSSStyleDeclaration>();
    const styleOf = (el: Element) => { let style = styles.get(el); if (!style) { style = view.getComputedStyle(el); styles.set(el, style); } return style; };
    // The elements of the turn that the page draws, and those among them with a background or a border of their own.
    const framed: Element[] = [];
    for (let inner = index + 1; inner <= end; inner++) {
      const el = shown[inner], style = styleOf(el), tag = el.tagName;
      const clipped = style.position === 'absolute' && /hidden|clip/.test(style.overflow) && number(style.width) <= 1 && number(style.height) <= 1;
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || clipped
        || /^(?:PRE|TABLE|BLOCKQUOTE|BUTTON|TEXTAREA|INPUT|SELECT|IFRAME|MATH)$/i.test(tag) || el.getAttribute('role') === 'button' || el.namespaceURI === SVG) {
        if (el.namespaceURI === SVG && tag.toLowerCase() === 'svg' && style.display !== 'none') place.set(el, inner);
        inner += el.getElementsByTagName('*').length; continue;
      }
      place.set(el, inner);
      // A figure stands as a block. What is painted inside a line of text (a source's label, a key) is that line's.
      if (!/^(?:block|flex|grid|flow-root)$/.test(style.display)) continue;
      if (/^(?:A|CODE|KBD|MARK|HR|IMG|LI|UL|OL|H[1-6]|TD|TH)$/.test(tag) || el.getAttribute('role') === 'separator') continue;
      const edge = (['Top', 'Right', 'Bottom', 'Left'] as const).some(side => number(style[`border${side}Width`]) > 0 && style[`border${side}Style`] !== 'none' && painted(style[`border${side}Color`]));
      if (!edge && !painted(style.backgroundColor)) continue;
      const box = el.getBoundingClientRect();
      // A hairline is a rule between two parts, not a drawing.
      if (box.width >= 3 && box.height >= 3) framed.push(el);
    }
    const all = letters(turn), within = (el: Element, list: readonly Element[]) => list.some(other => other !== el && other.contains(el));
    // A frame around all that the turn says is its bubble, not a figure; what it holds may be one.
    const bubbles = framed.filter(el => all >= 200 && letters(el) >= all * 0.85);
    const drawn = framed.filter(el => !bubbles.includes(el) && !el.querySelector('pre,table'));
    const figures: Element[] = [];
    for (const el of drawn) {
      if (within(el, figures)) continue;
      let figure = el;
      const running = (parent: Element) => parent === turn || !place.has(parent) || bubbles.includes(parent) || Array.from(parent.children).some(child => !child.contains(figure)
        && (/^(?:H[1-6]|UL|OL|PRE|TABLE|BLOCKQUOTE)$/.test(child.tagName) || (child.tagName === 'P' && letters(child) >= 60)));
      const beside = (parent: Element) => { const style = styleOf(parent); return parent.children.length >= 2 && (/grid/.test(style.display) || (/flex/.test(style.display) && !/column/.test(style.flexDirection))); };
      // A bar outside any frame stands with its name and its value, and with the other bars: as far out as
      // the answer's running text does not begin. Cards the page sets beside each other stay beside each other.
      while (figure.parentElement && !running(figure.parentElement) && (bare(el) || beside(figure.parentElement))) figure = figure.parentElement;
      if (figure !== turn && !figures.includes(figure)) figures.push(figure);
    }
    const lifted = new Map<Element, string[]>();
    for (const figure of figures.filter(one => !within(one, figures))) {
      const from = place.get(figure);
      if (from === undefined) continue;
      // What the figure stands on: a figure without a background of its own is drawn for that colour.
      let ground = '';
      for (let node: Element | null = figure; node && !ground; node = node.parentElement) { const colour = view.getComputedStyle(node).backgroundColor; if (painted(colour)) ground = colour; }
      copies[from].setAttribute('data-setdown-figure', ground || (/dark/.test(view.getComputedStyle(page.documentElement).colorScheme) ? 'rgb(18, 18, 18)' : 'rgb(255, 255, 255)'));
      const last = from + figure.getElementsByTagName('*').length;
      for (let inner = from; inner <= last; inner++) {
        const el = shown[inner];
        if (el.namespaceURI === SVG) {
          // A drawing keeps its colours; its root keeps its size as well.
          const style = styleOf(el), out: string[] = [];
          if (style.fill && style.fill !== 'rgb(0, 0, 0)') out.push(`fill:${style.fill}`);
          if (style.stroke && style.stroke !== 'none') out.push(`stroke:${style.stroke}`, `stroke-width:${style.strokeWidth}`);
          if (el.tagName.toLowerCase() === 'svg') {
            const box = el.getBoundingClientRect(), size = number(el.parentElement ? styleOf(el.parentElement).fontSize : '') || 16;
            out.push(`color:${style.color}`, `width:${round(box.width / size)}em`, `height:${round(box.height / size)}em`, 'flex-shrink:0');
          }
          if (out.length) copies[inner].setAttribute('data-setdown-style', out.join(';'));
          continue;
        }
        if (!place.has(el)) { inner += el.getElementsByTagName('*').length; continue; }
        const style = styleOf(el), parent = el.parentElement, around = parent ? styleOf(parent) : style, top = el === figure;
        const size = number(style.fontSize) || 16, outer = number(around.fontSize) || size, em = (px: number) => `${round(px / size)}em`;
        const out: string[] = lifted.get(el) ?? [], tag = el.tagName, display = style.display, box = el.getBoundingClientRect();
        const usual = /^(?:SPAN|A|B|I|EM|STRONG|CODE|CITE|SUB|SUP|SMALL|MARK|U|S|Q|KBD|ABBR|LABEL)$/.test(tag) ? 'inline' : tag === 'LI' ? 'list-item' : 'block';
        if (display !== usual && /^(?:block|inline|inline-block|flex|inline-flex|grid|inline-grid|contents|flow-root)$/.test(display)) out.push(`display:${display === 'flow-root' ? 'block' : display}`);
        const lengthOf = (value: string) => /^-?[\d.]+px$/.test(value) ? em(number(value)) : /^[\d.]+%$/.test(value) ? value : '';
        if (/flex|grid/.test(display)) {
          if (/flex/.test(display) && style.flexDirection !== 'row') out.push(`flex-direction:${style.flexDirection}`);
          if (/flex/.test(display) && style.flexWrap !== 'nowrap') out.push(`flex-wrap:${style.flexWrap}`);
          if (!/^(?:normal|flex-start|start)$/.test(style.justifyContent)) out.push(`justify-content:${style.justifyContent}`);
          if (!/^(?:normal|stretch)$/.test(style.alignItems)) out.push(`align-items:${style.alignItems}`);
          const rows = lengthOf(style.rowGap), columns = lengthOf(style.columnGap);
          if (rows || columns) out.push(`gap:${rows || '0'} ${columns || '0'}`);
          // The columns of a grid, as the shares of its width that the page gave them.
          const tracks = style.gridTemplateColumns.split(' ');
          if (/grid/.test(display) && tracks.length > 1 && tracks.every(track => /^[\d.]+px$/.test(track))) out.push(`grid-template-columns:${tracks.map(track => `${round(number(track))}fr`).join(' ')}`);
        }
        const beside = !!parent && /flex/.test(around.display) && !/column/.test(around.flexDirection), grows = number(style.flexGrow);
        if (parent && /flex/.test(around.display)) {
          const basis = style.flexBasis === 'auto' || style.flexBasis === 'content' ? style.flexBasis : lengthOf(style.flexBasis) || 'auto';
          if (grows !== 0 || style.flexShrink !== '1' || basis !== 'auto') out.push(`flex:${grows} ${number(style.flexShrink)} ${basis}`);
          if (!/^(?:auto|normal)$/.test(style.alignSelf)) out.push(`align-self:${style.alignSelf}`);
        }
        if (parent && /grid/.test(around.display) && /^(?:span \d+|\d+)$/.test(style.gridColumnStart)) {
          out.push(`grid-column:${style.gridColumnStart}${/^(?:span \d+|\d+)$/.test(style.gridColumnEnd) ? ` / ${style.gridColumnEnd}` : ''}`);
        }
        const empty = bare(el), stacked = empty && !top && !!parent && bare(parent) && place.has(parent);
        if (display !== 'inline' && display !== 'contents') {
          // A margin wider than two letters is the room an element was pushed or centred into, not a distance.
          const side = (value: string) => { const px = number(value); return Math.abs(px) > size * 2 ? 'auto' : em(px); };
          // Around a figure, Reader's own distance; around a part of a bar, none.
          if (!top && !stacked) out.push(`margin:${em(number(style.marginTop))} ${side(style.marginRight)} ${em(number(style.marginBottom))} ${side(style.marginLeft)}`);
          out.push(`padding:${em(number(style.paddingTop))} ${em(number(style.paddingRight))} ${em(number(style.paddingBottom))} ${em(number(style.paddingLeft))}`);
        }
        const edges = (['Top', 'Right', 'Bottom', 'Left'] as const).map(side => number(style[`border${side}Width`]) > 0 && style[`border${side}Style`] !== 'none' && painted(style[`border${side}Color`])
          ? `${round(number(style[`border${side}Width`]))}px ${/^(?:dashed|dotted|double)$/.test(style[`border${side}Style`]) ? style[`border${side}Style`] : 'solid'} ${style[`border${side}Color`]}` : '');
        if (edges[0] && edges.every(edge => edge === edges[0])) out.push(`border:${edges[0]}`);
        else edges.forEach((edge, at) => { if (edge) out.push(`border-${['top', 'right', 'bottom', 'left'][at]}:${edge}`); });
        const corners = [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius].map(corner => {
          const first = corner.split(' ')[0];
          return /^[\d.]+%$/.test(first) ? first : number(first) >= 100 ? '9999px' : number(first) > 0 ? em(number(first)) : '0';
        });
        if (corners.some(corner => corner !== '0')) out.push(`border-radius:${corners.join(' ')}`);
        if (painted(style.backgroundColor)) out.push(`background-color:${style.backgroundColor}`);
        if (top || style.color !== around.color) out.push(`color:${style.color}`);
        if (number(style.opacity) < 1 && style.opacity !== '') out.push(`opacity:${round(number(style.opacity))}`);
        // A heading has a size of its own in Reader; in a figure it has the size the page gave it.
        if (Math.abs(size - outer) > 0.25 || /^H[1-6]$/.test(tag)) out.push(`font-size:${round(size / outer)}em`);
        if (top || style.fontWeight !== around.fontWeight || /^(?:H[1-6]|B|STRONG|TH)$/.test(tag)) out.push(`font-weight:${Math.min(900, Math.max(100, Math.round(number(style.fontWeight) / 100) * 100)) || 400}`);
        if (style.fontStyle !== around.fontStyle && /^(?:italic|normal)$/.test(style.fontStyle)) out.push(`font-style:${style.fontStyle}`);
        if ((top ? !/^(?:start|left)$/.test(style.textAlign) : style.textAlign !== around.textAlign) && /^(?:left|right|center|justify|start|end)$/.test(style.textAlign)) out.push(`text-align:${style.textAlign}`);
        if (style.whiteSpace === 'nowrap' && around.whiteSpace !== 'nowrap') out.push('white-space:nowrap');
        const leading = /px$/.test(style.lineHeight) ? number(style.lineHeight) / size : 0, before = /px$/.test(around.lineHeight) ? number(around.lineHeight) / outer : 0;
        if (leading && (top || Math.abs(leading - before) > 0.04)) out.push(`line-height:${round(leading)}`);
        if (/hidden|clip/.test(style.overflowX + style.overflowY) && (empty || corners.some(corner => corner !== '0'))) out.push('overflow:hidden');
        const room = parent ? parent.clientWidth - number(around.paddingLeft) - number(around.paddingRight) : 0;
        // A width is a share of the room it stands in (a bar, a segment), unless it is as small as a letter (a dot, an icon).
        const wide = (width: number) => room > 0 && width > size * 2 ? part(Math.min(1, width / room)) : em(width);
        if (/^(?:IMG|VIDEO|CANVAS)$/.test(tag)) {
          // A picture in a figure has the box the page gave it: a mark under a bar is a strip as wide as the bar.
          if (!top && box.width > 0 && box.height > 0) {
            const shape = tag === 'IMG' ? (el as HTMLImageElement).naturalWidth / ((el as HTMLImageElement).naturalHeight || 1) : 0;
            const own = shape > 0 && Math.abs(box.width / box.height / shape - 1) < 0.03;
            out.push(`width:${wide(box.width)}`, `height:${own ? 'auto' : em(box.height)}`, 'max-width:100%');
            if (!own && /^(?:contain|cover|none|scale-down)$/.test(style.objectFit)) out.push(`object-fit:${style.objectFit}`);
          }
        } else if (stacked && parent) {
          // The filled part of a bar: a part of the box around it, wherever the page's rule put it.
          const frame = parent.getBoundingClientRect();
          if (frame.width > 0 && frame.height > 0) {
            out.push('position:absolute', `left:${part((box.left - frame.left) / frame.width)}`, `top:${part((box.top - frame.top) / frame.height)}`,
              `width:${part(box.width / frame.width)}`, `height:${part(box.height / frame.height)}`);
            const up = place.get(parent);
            if (up !== undefined && !/position:relative/.test(copies[up].getAttribute('data-setdown-style') ?? '')) {
              copies[up].setAttribute('data-setdown-style', `${copies[up].getAttribute('data-setdown-style') ?? ''};position:relative`);
            }
          }
        } else if (empty && !top) {
          out.push(`height:${em(box.height)}`);
          if (beside) out.push(...(grows > 0 ? ['min-width:0'] : [`width:${wide(box.width)}`, 'flex-shrink:0']));
          else if (parent && !/grid/.test(around.display) && room > 0 && box.width < room - 1) out.push(`width:${wide(box.width)}`);
        } else if (!top && parent && display !== 'inline' && display !== 'contents') {
          const most = style.maxWidth === 'none' ? '' : lengthOf(style.maxWidth);
          if (most) out.push(`max-width:${most}`);
          // How much wider and taller the box is than what stands in it: the page gave it that size.
          const range = page.createRange();
          range.selectNodeContents(el);
          const content = typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : box;
          const spare = box.width - content.width - number(style.paddingLeft) - number(style.paddingRight) - number(style.borderLeftWidth) - number(style.borderRightWidth);
          const tall = box.height - content.height - number(style.paddingTop) - number(style.paddingBottom) - number(style.borderTopWidth) - number(style.borderBottomWidth);
          // A painted box taller than its words (a segment of a bar with its number in it) stays that tall.
          if (tall > 6 && (painted(style.backgroundColor) || edges.some(edge => !!edge))) out.push(`min-height:${em(box.height)}`);
          if (beside && grows === 0 && box.width > 8) {
            // A column: the element at the same place in the next row is as wide, whatever it says.
            const at = Array.prototype.indexOf.call(parent.children, el);
            const rows = [parent.previousElementSibling, parent.nextElementSibling, parent.parentElement?.previousElementSibling?.children[Array.prototype.indexOf.call(parent.parentElement.children, parent)],
              parent.parentElement?.nextElementSibling?.children[Array.prototype.indexOf.call(parent.parentElement.children, parent)]];
            const column = rows.some(row => {
              const cell = row && row.tagName === parent.tagName && row.children.length === parent.children.length ? row.children[at] : null;
              return !!cell && cell.textContent !== el.textContent && Math.abs(cell.getBoundingClientRect().width - box.width) < 0.6;
            });
            // Reader's type may be wider than the page's: drawFigures widens a column to what its cells say.
            if (column) out.push(`flex:0 0 ${em(box.width)}`, 'white-space:nowrap');
            // A cell wider than its words: a segment of a bar, as wide as its share.
            else if (spare > 8 && room > 0) out.push(`width:${wide(box.width)}`, 'flex-shrink:1');
          } else if (!beside && !/grid/.test(around.display) && /^(?:block|flex|grid)$/.test(display) && room - box.width > 8
            && (!/flex/.test(around.display) || /^(?:normal|stretch)$/.test(around.alignItems))) out.push(`width:${wide(box.width)}`);
        }
        if (out.length) copies[inner].setAttribute('data-setdown-style', out.join(';'));
      }
    }
    index = end;
  }
}

/**
 * The article of the stamped turns, built from the copy: each turn as a section, what the page does not
 * show and its controls removed, layout wrappers unwrapped and text-only wrappers made paragraphs.
 * Position stamps (`data-setdown-block`) stay on the blocks that carry them. `assistant` is the host's name
 * for its assistant, written over an answer that has no heading of its own.
 *
 * Nothing the page shows as text may be lost to a guess about markup. A button is content when it holds
 * blocks (a choice card, a picture that opens) or is all the text of its paragraph or list item (a
 * suggested question). The other buttons and what is marked as decoration are dropped only while they
 * are a small part of the turn; in a turn made of them, they are kept as text.
 */
export function conversationArticleRoot(doc: Document, assistant = 'ChatGPT'): HTMLElement | null {
  const turns = Array.from(doc.querySelectorAll<HTMLElement>('[data-setdown-turn]'));
  if (!turns.length) return null;
  const root = doc.createElement('div');
  const letters = (node: Node | null) => (node?.textContent ?? '').replace(/[\s ]/g, '').length;
  const BLOCK = 'p,h1,h2,h3,h4,h5,h6,li,table,pre,blockquote,img,picture';
  const korean = /^ko\b/i.test(doc.documentElement.getAttribute('lang') ?? '');
  for (const turn of turns) {
    const section = doc.createElement('section'), speaks = turn.getAttribute('data-setdown-turn');
    section.append(...Array.from(turn.childNodes));
    root.append(section);
    // Until the page has drawn an answer, it holds the answer as markup in a noscript element and shows nothing
    // of it (ChatGPT's signed-out front end, for seconds after loading; measured 2026-12-01). That markup is the answer.
    section.querySelectorAll('noscript').forEach(spare => {
      const markup = spare.textContent ?? '';
      spare.textContent = '';
      if (markup.indexOf('<') < 0 || letters(section) > 40) return;
      const drawn = doc.createElement('div');
      drawn.innerHTML = markup; spare.replaceWith(drawn);
    });
    // What is never the conversation: code and style, form fields, what the page does not show, sign-in and advertising cards.
    section.querySelectorAll('script,style,noscript,template,iframe,input,textarea,select,[hidden]:not([hidden="until-found"]),[data-setdown-unseen=""],'
      + '[data-conversation-inline-beacon-slot],[data-conversation-ads-supplement]').forEach(el => el.remove());
    // An item the page draws without a mark is a part of its layout: of a list of turns, a turn.
    section.querySelectorAll('li[data-setdown-unlisted]').forEach(item => {
      const part = doc.createElement('div');
      part.append(...Array.from(item.childNodes)); item.replaceWith(part);
    });
    section.querySelectorAll('ol,ul').forEach(list => { if (!Array.from(list.children).some(child => child.tagName === 'LI')) list.replaceWith(...Array.from(list.childNodes)); });
    // A rule between parts of an answer is a decoration to the page; to a reader it separates.
    section.querySelectorAll('[data-d-component="divider"],[role="separator"]').forEach(rule => { if (!letters(rule)) rule.replaceWith(doc.createElement('hr')); });
    // "You said:" / "ChatGPT said:" in the page's language: text for screen readers in one front end, an aria-label in another.
    const said = section.querySelectorAll('[data-setdown-unseen]');
    said.forEach(heading => {
      const label = heading.getAttribute('aria-label');
      if (label && !heading.textContent?.trim()) heading.textContent = label;
      heading.removeAttribute('data-setdown-unseen');
    });
    // A turn found by its text has no such heading of its own.
    if (!said.length && (speaks === 'user' || speaks === 'assistant')) {
      const heading = doc.createElement('h4');
      heading.textContent = speaks === 'user' ? (korean ? '나의 말:' : 'You said:') : (korean ? `${assistant}의 말:` : `${assistant} said:`);
      section.prepend(heading);
    }
    // A source named inside a line is a pressable label that opens a list; Reader keeps the name.
    section.querySelectorAll('span[role="button"]').forEach(chip => {
      const names: string[] = [], texts = doc.createTreeWalker(chip, 4 /* NodeFilter.SHOW_TEXT */);
      while (texts.nextNode()) { const name = (texts.currentNode.nodeValue ?? '').trim(); if (name) names.push(name); }
      if (!names.length || chip.querySelector('p,h1,h2,h3,h4,h5,h6,li,table,pre,blockquote')) return;
      const cite = doc.createElement('cite');
      cite.textContent = names.join(' ');
      chip.replaceWith(' ', cite);
    });
    const controls = new Set<Element>();
    for (const button of Array.from(section.querySelectorAll('button')).reverse()) {
      const block = button.closest('p,li,td,th,dd,dt,blockquote,figcaption');
      if (button.querySelector(BLOCK) || (block && letters(button) > 0 && letters(block) === letters(button))) button.replaceWith(...Array.from(button.childNodes));
      else controls.add(button);
    }
    // An icon is a drawing without text. A drawing with text is a chart, and a part of a drawing stays with it.
    section.querySelectorAll('[aria-hidden="true"]').forEach(el => {
      const drawing = el.closest('svg');
      // In a figure, what is drawn without text is the figure.
      if (el.tagName !== 'HR' && !el.closest('math,[data-setdown-figure]') && (!drawing || (drawing === el && !letters(el)))) controls.add(el);
    });
    const outer = Array.from(controls).filter(control => {
      for (let node = control.parentElement; node && node !== section; node = node.parentElement) if (controls.has(node)) return false;
      return true;
    });
    const keep = outer.reduce((sum, control) => sum + letters(control), 0) > Math.max(200, letters(section) / 4);
    for (const control of keep ? Array.from(controls) : outer) {
      if (keep && letters(control)) control.replaceWith(...Array.from(control.childNodes)); else control.remove();
    }
    // Cells the page draws side by side on one line are one line, which carries the place of its first cell.
    for (const row of Array.from(section.querySelectorAll('[data-setdown-row]')).reverse()) {
      // A figure keeps its layout, and the mark with it: a written-out copy (Markdown) has only the line.
      if (row.closest('[data-setdown-figure]')) continue;
      row.removeAttribute('data-setdown-row');
      // A cell is its words, whatever wraps them: a paragraph, or boxes around one.
      const cells = Array.from(row.children).filter(cell => letters(cell) > 0).map(cell => {
        let words: Element = cell;
        while (words.children.length === 1 && /^(?:DIV|P|SPAN)$/.test(words.children[0].tagName) && !Array.from(words.childNodes).some(node => node.nodeType === 3 && !!node.nodeValue?.trim())) words = words.children[0];
        return words;
      });
      if (cells.length < 2 || cells.some(cell => cell.querySelector(`${BLOCK},div`))) continue;
      const line = doc.createElement('p'), place = (row.hasAttribute('data-setdown-block') ? row : row.querySelector('[data-setdown-block]'))?.getAttribute('data-setdown-block');
      if (place) line.setAttribute('data-setdown-block', place);
      cells.forEach((cell, index) => { if (index) line.append(' · '); line.append(...Array.from(cell.childNodes)); });
      row.replaceWith(line);
    }
  }
  // What the page set apart by style alone becomes the element that says so.
  root.querySelectorAll('[data-setdown-inline]').forEach(run => {
    let inner: Element | null = null, outer: Element | null = null;
    for (const mark of (run.getAttribute('data-setdown-inline') ?? '').split(' ')) {
      if (mark !== 'strong' && mark !== 'em' && mark !== 'code') continue;
      const el = doc.createElement(mark);
      if (inner) inner.append(el); else outer = el;
      inner = el;
    }
    if (!inner || !outer) { run.removeAttribute('data-setdown-inline'); return; }
    // In a figure the run keeps how it is drawn: the width of a value's column.
    const drawn = run.getAttribute('data-setdown-style');
    if (drawn) outer.setAttribute('data-setdown-style', drawn);
    inner.append(...Array.from(run.childNodes)); run.replaceWith(outer);
  });
  // A prompt is typed with line breaks, which the page shows through its style. Reader shows them as breaks.
  root.querySelectorAll('[data-setdown-lines]').forEach(block => {
    block.removeAttribute('data-setdown-lines');
    for (const node of Array.from(block.childNodes)) {
      if (node.nodeType !== 3) continue;
      const lines = (node.nodeValue ?? '').split('\n');
      if (lines.length < 2) continue;
      const pieces: Node[] = [];
      lines.forEach((line, index) => { if (index) pieces.push(doc.createElement('br')); if (line) pieces.push(doc.createTextNode(line)); });
      (node as ChildNode).replaceWith(...pieces);
    }
  });
  // The page's own styling does not reach Reader, and it is most of the markup: a class list and a style on
  // every element, a span around every word, the framework's comment marks.
  const marks = doc.createTreeWalker(root, 128 /* NodeFilter.SHOW_COMMENT */), comments: Node[] = [];
  while (marks.nextNode()) comments.push(marks.currentNode);
  for (const comment of comments) comment.parentNode?.removeChild(comment);
  const kept = /^(?:href|src|alt|title|width|height|colspan|rowspan|scope|start|reversed|type|open|lang|dir|datetime|cite|id|data-setdown-[\w-]+)$/;
  root.querySelectorAll('*').forEach(el => {
    if (el.closest('math,svg')) return;
    for (const attr of Array.from(el.attributes)) if (!kept.test(attr.name)) el.removeAttribute(attr.name);
  });
  for (const span of Array.from(root.querySelectorAll('span')).reverse()) {
    if (!span.attributes.length && !span.closest('math,svg')) span.replaceWith(...Array.from(span.childNodes));
  }
  // A section is a turn; the page's own sections inside a turn are layout.
  for (const inner of Array.from(root.querySelectorAll('section section')).reverse()) if (!inner.closest('[data-setdown-figure]')) inner.replaceWith(...Array.from(inner.childNodes));
  root.normalize();
  // A heading without words is one the page kept for something it has not drawn.
  root.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach(heading => { if (!letters(heading) && !heading.querySelector('img,picture,svg,math')) heading.remove(); });
  // Deepest first: empty scaffolding goes, a wrapper holding only text becomes a paragraph (the same
  // rule that makes it a position block, see readerBlocks), every other wrapper gives way to its content.
  const MEDIA = 'img,picture,table,hr,pre,math,svg,canvas,video,audio,[data-setdown-math]';
  for (const div of Array.from(root.querySelectorAll('div,p,li')).reverse()) {
    // A figure keeps its elements: a box without letters is a bar, a wrapper is a row.
    if (div.closest('pre,[data-setdown-figure]')) continue;
    if (!letters(div) && !div.querySelector(MEDIA)) { div.remove(); continue; }
    if (div.tagName !== 'DIV') continue;
    // A wrapper inside a line of text is part of that line: a paragraph there would cut the line in two.
    if (div.parentElement?.closest('p,span,a,cite,em,strong,code,h1,h2,h3,h4,h5,h6')) { div.replaceWith(...Array.from(div.childNodes)); continue; }
    if (!div.querySelector('div,p,h1,h2,h3,h4,h5,h6,ul,ol,table,pre,blockquote,details')) {
      const paragraph = doc.createElement('p');
      for (const attr of Array.from(div.attributes)) paragraph.setAttribute(attr.name, attr.value);
      paragraph.append(...Array.from(div.childNodes)); div.replaceWith(paragraph);
    } else div.replaceWith(...Array.from(div.childNodes));
  }
  root.querySelectorAll('ul,ol').forEach(list => { if (!list.querySelector('li')) list.remove(); });
  // What is left of a line between two blocks (a source's name, a word) is a paragraph of its own.
  const LINE = /^(?:A|B|I|EM|STRONG|CODE|CITE|SPAN|SUB|SUP|SMALL|MARK|U|S|Q|KBD|ABBR|BR)$/;
  for (const section of Array.from(root.children)) {
    let line: HTMLElement | null = null;
    for (const node of Array.from(section.childNodes)) {
      const inline = node.nodeType === 3 || (node.nodeType === 1 && LINE.test((node as Element).tagName));
      if (!inline) { line = null; continue; }
      if (!line) { if (!letters(node)) { if (node.nodeType === 3) node.parentNode?.removeChild(node); continue; } line = doc.createElement('p'); section.insertBefore(line, node); }
      line.append(node);
    }
  }
  return letters(root) ? root : null;
}
