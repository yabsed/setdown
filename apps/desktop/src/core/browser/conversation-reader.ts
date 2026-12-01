/**
 * Conversation pages in web Reader: a chat with an assistant is a sequence of turns, not one article.
 *
 * Readability chooses one candidate and keeps the siblings that score like it. Of a conversation it
 * keeps a single turn, an answer or even a prompt, whichever scored highest, and Reader then showed
 * that turn whatever turn the page was showing. On the hosts below the article is every turn the page
 * holds, in the page's order, with the page's own speaker headings.
 *
 * ChatGPT serves two front ends, and both are read here:
 * - signed in (and some shared links): `section[data-testid="conversation-turn-N"]`, each in a slot of a
 *   list inside a pane that scrolls. Only the turns near the view are in the document; the others are
 *   empty slots that hold their height.
 * - signed out (and most shared links): `ol[data-conversation-transcript] > li[data-message-role]`, in a
 *   page that scrolls. The speaker heading has no text, only an `aria-label`.
 *
 * The functions are self-contained DOM code, also serialized into the remote main frame, so they name
 * no module binding (see namu-reader.ts). The page itself is never changed.
 */
export const CONVERSATION_HOSTS: readonly string[] = ['chatgpt.com'];
export function isConversationHost(url: string): boolean {
  try { return CONVERSATION_HOSTS.includes(new URL(url).hostname); } catch { return false; }
}

/** A block whose line breaks the page shows (`white-space: pre-wrap`): marked on the copy by the extraction, which can ask the page's style. */
export const READER_LINES = 'data-setdown-lines';
/** A run of text the page sets apart by style alone (`strong`, `em`, `code`, space separated): marked the same way. */
export const READER_INLINE = 'data-setdown-inline';

/**
 * ChatGPT writes an answer's bold, italic and inline code as styled spans (`span[data-d-inline]`), with
 * no element that says so; Reader drops the page's style and would show plain text. Mark on the copy
 * what each run looks like on the page. `page` and `copy` hold the same elements in the same order.
 */
export function markConversationInline(page: Document, copy: Document): void {
  const shown = page.querySelectorAll<HTMLElement>('span[data-d-inline]'), copies = copy.querySelectorAll('span[data-d-inline]');
  if (shown.length !== copies.length) return;
  const view = page.defaultView, mono = /mono|courier|consolas|menlo/i;
  if (!view) return;
  shown.forEach((run, index) => {
    if (!run.parentElement) return;
    const style = view.getComputedStyle(run), around = view.getComputedStyle(run.parentElement), marks: string[] = [];
    if (Number(style.fontWeight) >= 600 && Number(around.fontWeight) < 600) marks.push('strong');
    if (style.fontStyle === 'italic' && around.fontStyle !== 'italic') marks.push('em');
    if (mono.test(style.fontFamily) && !mono.test(around.fontFamily)) marks.push('code');
    if (marks.length) copies[index].setAttribute('data-setdown-inline', marks.join(' '));
  });
}

/** The turns of a conversation page, in page order; none on any other page of the host. */
export function conversationTurns(doc: Document): HTMLElement[] {
  return Array.from(doc.querySelectorAll<HTMLElement>('[data-testid^="conversation-turn-"], [data-conversation-transcript] > [data-message-role]'));
}

/**
 * How many turns the page has not loaded before each loaded turn, and after the last one: one more
 * entry than `turns`. Counted on the live page, where an unloaded turn is an empty slot with a height.
 */
export function conversationGaps(turns: readonly HTMLElement[]): number[] {
  const none = turns.map(() => 0).concat(0);
  const slot = (turn: Element) => turn.parentElement?.hasAttribute('data-turn-id-container') ? turn.parentElement : turn;
  const list = turns.length ? slot(turns[0]).parentElement : null;
  if (!list) return none;
  const gaps = none.slice();
  let pending = 0, index = 0;
  for (const child of Array.from(list.children)) {
    if (index < turns.length && slot(turns[index]) === child) { gaps[index++] = pending; pending = 0; }
    else if (child.hasAttribute('data-turn-id-container') && !child.textContent?.trim() && child.getBoundingClientRect().height > 0) pending++;
  }
  gaps[turns.length] = pending;
  // Turns outside one list: the slots between them are unknown.
  return index === turns.length ? gaps : none;
}

/**
 * The article of a conversation, built from a copy of the page: each turn as a section, controls and
 * promotions removed, layout wrappers unwrapped and text-only wrappers made paragraphs. Position stamps
 * (`data-setdown-block`) stay on the blocks that carry them.
 */
export function conversationArticleRoot(doc: Document, gaps: readonly number[] = []): HTMLElement | null {
  const turns = Array.from(doc.querySelectorAll<HTMLElement>('[data-testid^="conversation-turn-"], [data-conversation-transcript] > [data-message-role]'));
  if (!turns.length) return null;
  const root = doc.createElement('div');
  // Reader cannot show what the page has not loaded; it says where, so a missing turn is not taken for the whole conversation.
  const unloaded = (count: number) => {
    if (!(count > 0)) return;
    const line = doc.createElement('p'), text = doc.createElement('em');
    text.textContent = count === 1 ? 'One message here is not loaded on the page.' : `${count} messages here are not loaded on the page.`;
    line.append(text); root.append(line);
  };
  turns.forEach((turn, index) => {
    unloaded(gaps[index] ?? 0);
    const section = doc.createElement('section');
    section.append(...Array.from(turn.childNodes));
    root.append(section);
  });
  unloaded(gaps[turns.length] ?? 0);

  // An answer's cards (a choice with its heading and text, a picture that opens) are buttons too: those are content.
  for (const button of Array.from(root.querySelectorAll('button')).reverse()) {
    if (button.querySelector('p,h1,h2,h3,h4,h5,h6,li,table,pre,blockquote,img,picture')) button.replaceWith(...Array.from(button.childNodes));
  }
  // Controls, what the page hides (a formula's drawing beside its MathML, icons, placeholders), sign-in and advertising cards.
  root.querySelectorAll('script,style,noscript,template,button,input,textarea,select,form,iframe,[hidden],[aria-hidden="true"],[role="status"],'
    + '[data-conversation-inline-beacon-slot],[data-conversation-ads-supplement]').forEach(el => el.remove());
  // "You said:" / "ChatGPT said:" in the page's language: text for screen readers in one front end, an aria-label in the other.
  root.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach(heading => {
    const label = heading.getAttribute('aria-label');
    if (label && !heading.textContent?.trim()) heading.textContent = label;
  });
  root.querySelectorAll('[data-d-component="divider"]').forEach(rule => rule.replaceWith(doc.createElement('hr')));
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
    const walker = doc.createTreeWalker(block, 4 /* NodeFilter.SHOW_TEXT */), texts: Text[] = [];
    while (walker.nextNode()) texts.push(walker.currentNode as Text);
    for (const node of texts) {
      const lines = (node.nodeValue ?? '').split('\n');
      if (lines.length < 2) continue;
      const pieces: Node[] = [];
      lines.forEach((line, index) => { if (index) pieces.push(doc.createElement('br')); if (line) pieces.push(doc.createTextNode(line)); });
      node.replaceWith(...pieces);
    }
  });
  // The page's own styling does not reach Reader, and it is most of the markup: a class list and a style on
  // every element, a span around every word, the framework's comment marks. Without it a long conversation fits the snapshot.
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
  root.normalize();
  // Deepest first: empty scaffolding goes, a wrapper holding only text becomes a paragraph (the same
  // rule that makes it a position block, see readerBlocks), every other wrapper gives way to its content.
  for (const div of Array.from(root.querySelectorAll('div')).reverse()) {
    if (div.closest('pre')) continue;
    if (!div.textContent?.replace(/[\s ]/g, '') && !div.querySelector('img,picture,table,hr,pre,math,svg,canvas,video,audio')) { div.remove(); continue; }
    if (!div.querySelector('div,p,h1,h2,h3,h4,h5,h6,ul,ol,table,pre,blockquote,details')) {
      const paragraph = doc.createElement('p');
      for (const attr of Array.from(div.attributes)) paragraph.setAttribute(attr.name, attr.value);
      paragraph.append(...Array.from(div.childNodes)); div.replaceWith(paragraph);
    } else div.replaceWith(...Array.from(div.childNodes));
  }
  return (root.textContent ?? '').trim() ? root : null;
}
