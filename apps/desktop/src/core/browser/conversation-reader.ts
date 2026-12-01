/**
 * Conversation pages in web Reader: a chat with an assistant is a sequence of turns, not one article.
 *
 * Readability chooses one candidate and keeps the siblings that score like it. Of a conversation it
 * keeps whichever turns scored highest, and Reader then showed those whatever turn the page was
 * showing: another answer, or the answer in view with its text dropped. On the hosts below Reader
 * shows what the page shows: the turns in the window, with the question an answer belongs to and the
 * answer a question got. Those turns are in the document whatever the page has not loaded around them.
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
 * either, Reader takes the pieces of what the window shows (conversationPieces). Each way is held to the
 * window: turns that leave out the text on the reading line are not the page's turns
 * (conversationMisses), and the next way is asked. What belongs to a turn is decided by what the page
 * shows, not by names.
 *
 * The functions are self-contained DOM code, also serialized into the remote main frame, so they name
 * no module binding (see namu-reader.ts). The page itself is never changed.
 */
export const CONVERSATION_HOSTS: readonly string[] = ['chatgpt.com'];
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
 * `by` asks one way only: the page's names for a turn, or the headings that say who speaks.
 */
export function conversationTurns(doc: Document, by?: 'names' | 'headings'): HTMLElement[] {
  const named = by === 'headings' ? [] : Array.from(doc.querySelectorAll<HTMLElement>('[data-testid^="conversation-turn-"], [data-conversation-transcript] > [data-message-role]'));
  if (named.length || by === 'names') return named;
  // Markup this code does not know: the headings that say who speaks, hidden from the eye.
  const view = doc.defaultView, scope = doc.querySelector('main, [role="main"]') ?? doc.body;
  if (!view || !scope) return [];
  const speakers = Array.from(scope.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')).filter(heading => {
    if (!heading.textContent?.trim()) return !!heading.getAttribute('aria-label')?.trim();
    const style = view.getComputedStyle(heading);
    return style.position === 'absolute' && /hidden|clip/.test(style.overflow) && parseFloat(style.width) <= 1 && parseFloat(style.height) <= 1;
  });
  if (speakers.length < 2) return [];
  const held = new Map<Element, number>();
  for (const heading of speakers) for (let node = heading.parentElement; node; node = node.parentElement) held.set(node, (held.get(node) ?? 0) + 1);
  // A turn is the largest element that holds one such heading; the turns of a conversation are siblings.
  const lists = new Map<Element, HTMLElement[]>();
  for (const heading of speakers) {
    let turn: HTMLElement = heading;
    while (turn.parentElement && held.get(turn.parentElement) === 1) turn = turn.parentElement;
    const list = turn.parentElement;
    if (turn === heading || !list) continue;
    lists.set(list, (lists.get(list) ?? []).concat(turn));
  }
  let turns: HTMLElement[] = [];
  for (const group of lists.values()) if (group.length > turns.length) turns = group;
  return turns.length >= 2 ? turns : [];
}

/**
 * Who speaks in turns whose markup does not say: by the heading before each turn that a screen reader gets.
 * A conversation has two of them, one per speaker, in the reader's language. The assistant's holds its
 * name; where that does not tell them apart, the assistant is the one who says more. Empty where the
 * markup says who speaks, and where the headings are not of two kinds.
 */
export function conversationSpeakers(turns: readonly HTMLElement[]): Map<Element, string> {
  const roles = new Map<Element, string>(), kinds = new Map<string, HTMLElement[]>();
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
 * Whether these turns leave out what is being read: the text on the window's reading line stands among
 * them (inside the element that holds them all) and in none of them. Then they are some of the page's
 * turns and not all, and Reader would show a neighbour of the turn in view: a question for its answer, or
 * the answer before. `line` is the height of the reading line in the window. False where nothing can be
 * told (a page that is not drawn, a line between two turns).
 */
export function conversationMisses(turns: readonly HTMLElement[], line: number): boolean {
  const doc = turns[0]?.ownerDocument, column = turns.map(turn => turn.getBoundingClientRect()).find(box => box.height > 0 && box.width > 0);
  if (!doc || !column || typeof doc.elementFromPoint !== 'function') return false;
  let list: Element | null = turns[0].parentElement;
  while (list && !turns.every(turn => list?.contains(turn))) list = list.parentElement;
  if (!list) return false;
  const known = new Set<Element>(turns);
  let missed = 0;
  // A line of text is about two steps of twelve pixels.
  for (let step = -2; step <= 2; step++) {
    const hit = doc.elementFromPoint(column.left + column.width / 2, line + step * 12);
    if (!hit || hit === list || !list.contains(hit) || hit.closest('button,[role="button"],textarea,input,select')) continue;
    let inside = false;
    for (let node: Element | null = hit; node && node !== list; node = node.parentElement) if (known.has(node)) { inside = true; break; }
    if (inside) continue;
    const words = /^(?:IMG|PICTURE|VIDEO|CANVAS)$/.test(hit.tagName) || Array.from(hit.childNodes).some(node => node.nodeType === 3 && !!node.nodeValue?.trim());
    if (words) missed++;
  }
  return missed >= 2;
}

/**
 * The pieces of a conversation page that names nothing: no turn by the page's names, none by a heading,
 * and no stored conversation to measure the page with. The conversation is what the window shows down the
 * middle of the page, outside the box the reader types in: the largest element there that holds no such
 * box. Its pieces are the first elements below it that stand one after another with something to read.
 * Where the page keeps its turns in one list they are the turns; otherwise the conversation is one piece.
 * Either way Reader holds what the window shows, which one best candidate of an article finder does not:
 * of a conversation that is its longest answer. Empty on a page that is not drawn.
 */
export function conversationPieces(doc: Document, height: number): HTMLElement[] {
  const view = doc.defaultView, scope = doc.querySelector<HTMLElement>('main, [role="main"]') ?? doc.body;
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
  let whole: HTMLElement | null = null, most = 0;
  for (const [node, count] of votes) if (count > most) { whole = node; most = count; }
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
  for (let node: HTMLElement = whole; ;) {
    const parts = (Array.from(node.children) as HTMLElement[]).filter(reads);
    if (parts.length !== 1) return parts.length ? parts : [node];
    node = parts[0];
  }
}

/**
 * The turns Reader shows: the ones the page shows now, an answer with the question before it and a question
 * with its answer. A window often shows the end of one answer above the next question and the start of
 * its answer, and which of them is being read cannot be told from one line of the window; Reader opens at
 * the block on the reading line, so with all of them it shows what the page showed.
 *
 * A turn is shown where a point of the conversation's column belongs to it: that leaves out what stands
 * under the page's header, its message box or a notice. `height` is the window's height in pixels. Without
 * hit testing (a page that is not drawn), the turns whose boxes cross the window; without any, the last turn.
 * `roles` says who speaks in a turn found by its text, which has no attribute to say so.
 */
export function conversationExchange(turns: readonly HTMLElement[], height: number, roles?: ReadonlyMap<Element, string>): HTMLElement[] {
  const role = (turn: Element | undefined): string => {
    if (!turn) return '';
    if (roles?.has(turn)) return roles.get(turn) ?? '';
    for (const name of ['data-turn', 'data-message-role', 'data-message-author-role']) {
      const value = (turn.hasAttribute(name) ? turn : turn.querySelector(`[${name}]`))?.getAttribute(name);
      if (value === 'user' || value === 'assistant') return value;
    }
    return '';
  };
  const boxes = turns.map(turn => turn.getBoundingClientRect()), doc = turns[0]?.ownerDocument;
  let first = -1, last = -1;
  const column = boxes.find(box => box.height > 0 && box.width > 0);
  if (doc && column && typeof doc.elementFromPoint === 'function') {
    // One line of text is about two steps: a turn of which less shows is a margin, not something being read.
    const hits = turns.map(() => 0), places = new Map<Element, number>(turns.map((turn, index) => [turn, index]));
    for (let y = 1; y < height; y += 12) {
      for (let node = doc.elementFromPoint(column.left + column.width / 2, y); node; node = node.parentElement) {
        const index = places.get(node);
        if (index !== undefined) { hits[index]++; break; }
      }
    }
    hits.forEach((count, index) => { if (count >= 2) { if (first < 0) first = index; last = index; } });
  }
  if (first < 0) {
    let under = -1, over = -1;
    boxes.forEach((box, index) => {
      if (!box.height) return;
      if (box.bottom > 0 && box.top < height) { if (first < 0) first = index; last = index; }
      else if (box.top >= height) { if (under < 0) under = index; }
      else over = index;
    });
    if (first < 0) first = last = under >= 0 ? under : over >= 0 ? over : turns.length - 1;
  }
  if (first < 0) return [];
  if (role(turns[first]) === 'assistant') {
    while (role(turns[first - 1]) === 'assistant') first--;
    if (role(turns[first - 1]) === 'user') first--;
  }
  if (role(turns[last])) while (role(turns[last + 1]) === 'assistant') last++;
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
 * The article of the stamped turns, built from the copy: each turn as a section, what the page does not
 * show and its controls removed, layout wrappers unwrapped and text-only wrappers made paragraphs.
 * Position stamps (`data-setdown-block`) stay on the blocks that carry them.
 *
 * Nothing the page shows as text may be lost to a guess about markup. A button is content when it holds
 * blocks (a choice card, a picture that opens) or is all the text of its paragraph or list item (a
 * suggested question). The other buttons and what is marked as decoration are dropped only while they
 * are a small part of the turn; in a turn made of them, they are kept as text.
 */
export function conversationArticleRoot(doc: Document): HTMLElement | null {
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
      heading.textContent = speaks === 'user' ? (korean ? '나의 말:' : 'You said:') : (korean ? 'ChatGPT의 말:' : 'ChatGPT said:');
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
      if (el.tagName !== 'HR' && !el.closest('math') && (!drawing || (drawing === el && !letters(el)))) controls.add(el);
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
  for (const inner of Array.from(root.querySelectorAll('section section')).reverse()) inner.replaceWith(...Array.from(inner.childNodes));
  root.normalize();
  // A heading without words is one the page kept for something it has not drawn.
  root.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach(heading => { if (!letters(heading) && !heading.querySelector('img,picture,svg,math')) heading.remove(); });
  // Deepest first: empty scaffolding goes, a wrapper holding only text becomes a paragraph (the same
  // rule that makes it a position block, see readerBlocks), every other wrapper gives way to its content.
  const MEDIA = 'img,picture,table,hr,pre,math,svg,canvas,video,audio,[data-setdown-math]';
  for (const div of Array.from(root.querySelectorAll('div,p,li')).reverse()) {
    if (div.closest('pre')) continue;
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
