// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { CONVERSATION, paragraphText, signedInConversation, signedOutConversation } from '../../../test/support/browser/conversation-fixture';
import { conversationArticleRoot, conversationGaps, conversationTurns, isConversationHost, markConversationInline, READER_INLINE, READER_LINES } from './conversation-reader';
import { readerBlocks } from './namu-reader';

const BLOCKS = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,figure,figcaption,img,table,dd,dt';
const page = (html: string) => new DOMParser().parseFromString(html, 'text/html');
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

/** What the extraction does to the copy before the article is built: position stamps, and what only the page's style says. */
function article(html: string, gaps?: number[]) {
  const live = page(html), copy = live.cloneNode(true) as Document;
  document.documentElement.replaceWith(live.documentElement); // the page needs a view for its style
  const shown = document, blocks = readerBlocks(shown, true, BLOCKS), copies = readerBlocks(copy, true, BLOCKS);
  copies.forEach((el, index) => el.setAttribute('data-setdown-block', String(index)));
  markConversationInline(shown, copy);
  blocks.forEach((el, index) => { if (el.textContent!.includes('\n') && /pre/.test(getComputedStyle(el).whiteSpace)) copies[index].setAttribute(READER_LINES, ''); });
  return { root: conversationArticleRoot(copy, gaps), blocks, shown };
}

describe('conversation pages in web Reader', () => {
  it('names the hosts it reads', () => {
    expect(isConversationHost('https://chatgpt.com/c/1')).toBe(true);
    expect(isConversationHost('https://example.com/chatgpt.com')).toBe(false);
    expect(isConversationHost('not a url')).toBe(false);
  });

  for (const [name, markup] of [['signed-in', signedInConversation()], ['signed-out', signedOutConversation()]] as const) {
    it(`keeps every turn of the ${name} front end in order, with the page's speaker headings`, () => {
      const { root } = article(markup);
      const sections = [...root!.children].filter(el => el.tagName === 'SECTION');
      expect(sections).toHaveLength(6);
      expect(sections.map(section => text(section.querySelector('h4')))).toEqual([CONVERSATION.you, CONVERSATION.assistant, CONVERSATION.you, CONVERSATION.assistant, CONVERSATION.you, CONVERSATION.assistant]);
      CONVERSATION.prompts.forEach((prompt, index) => expect(text(sections[index * 2])).toContain(prompt.replace('\n', '')));
      CONVERSATION.lengths.forEach((length, index) => {
        const paragraphs = [...sections[index * 2 + 1].querySelectorAll('p')].map(text);
        expect(paragraphs).toContain(paragraphText(index + 1, 0));
        expect(paragraphs).toContain(paragraphText(index + 1, length - 1));
      });
    });

    it(`drops the controls of the ${name} front end and keeps what an answer shows inside a button`, () => {
      const { root } = article(markup);
      for (const noise of CONVERSATION.noise) expect(root!.textContent).not.toContain(noise);
      expect(root!.textContent).not.toMatch(/decoration|thinking/);
      expect(root!.querySelector('button, svg, textarea, form, [aria-hidden], [hidden]')).toBeNull();
      // The choice card is a button on the page; its heading and text are the answer's.
      expect(text(root!.querySelector('h3'))).toBe('A');
      expect([...root!.querySelectorAll('p')].map(text)).toContain(CONVERSATION.card);
      expect(root!.querySelector('pre > code')!.textContent).toBe(CONVERSATION.code);
      expect(root!.querySelectorAll('hr')).toHaveLength(1);
    });

    it(`writes what the ${name} page shows by style alone: emphasis, code, a prompt's line breaks`, () => {
      const { root } = article(markup);
      expect(text(root!.querySelector('strong'))).toBe(CONVERSATION.bold);
      expect(text(root!.querySelector('p code'))).toBe('resize()');
      const prompt = [...root!.querySelectorAll('p')].find(p => text(p).startsWith('First question'))!;
      expect(prompt.querySelectorAll('br')).toHaveLength(1);
      expect([...prompt.childNodes].filter(node => node.nodeType === 3).map(node => node.nodeValue)).toEqual(CONVERSATION.prompts[0].split('\n'));
      expect(root!.querySelector(`[${READER_INLINE}], [${READER_LINES}]`)).toBeNull();
    });

    it(`leaves the ${name} article without the page's styling, and every block with its position stamp`, () => {
      const { root, blocks } = article(markup);
      const names = new Set([...root!.querySelectorAll('*')].flatMap(el => [...el.attributes].map(attr => attr.name)));
      expect([...names].filter(name => name !== 'data-setdown-block' && name !== 'dir')).toEqual([]);
      expect(root!.querySelector('span')).toBeNull();
      expect(root!.innerHTML).not.toContain('<!--');
      // The word-by-word paragraph is one run of text again.
      const worded = [...root!.querySelectorAll('p')].find(p => text(p) === paragraphText(2, 2))!;
      expect(worded.childNodes).toHaveLength(1);
      // A stamp names the same block on the page: the place Reader opens at, and the place it returns to.
      const prompt = [...root!.querySelectorAll('p')].find(p => text(p).startsWith('Third question'))!;
      expect(text(blocks[Number(prompt.getAttribute('data-setdown-block'))])).toBe(CONVERSATION.prompts[2]);
      const paragraph = [...root!.querySelectorAll('p')].find(p => text(p) === paragraphText(3, 5))!;
      expect(text(blocks[Number(paragraph.getAttribute('data-setdown-block'))])).toBe(paragraphText(3, 5));
    });
  }

  it('says where the page has not loaded its turns', () => {
    const { root, shown } = article(signedInConversation(2));
    const turns = conversationTurns(shown);
    // The page gives an unloaded turn a height and no content; jsdom has no layout to ask.
    for (const slot of shown.querySelectorAll('.placeholder')) slot.getBoundingClientRect = () => ({ height: 300 }) as DOMRect;
    expect(conversationGaps(turns)).toEqual([2, 0, 0, 0, 0, 0, 0]);
    expect(root!.textContent).not.toContain('not loaded');
    const noted = article(signedInConversation(2), [2, 0, 0, 1, 0, 0, 0]).root!;
    expect([...noted.children].map(el => el.tagName === 'SECTION' ? 'turn' : text(el))).toEqual([
      '2 messages here are not loaded on the page.', 'turn', 'turn', 'turn', 'One message here is not loaded on the page.', 'turn', 'turn', 'turn']);
    expect(conversationGaps(conversationTurns(article(signedOutConversation()).shown))).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });

  it('reads no conversation in a page without turns', () => {
    const doc = page('<!doctype html><title>Home</title><main><h1>ChatGPT</h1><p>What can I help with?</p></main>');
    expect(conversationTurns(doc)).toEqual([]);
    expect(conversationArticleRoot(doc)).toBeNull();
  });
});
