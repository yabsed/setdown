// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { anonymousConversation, answerMarkdown, CONVERSATION, paragraphText, SOURCE, storedConversation } from '../../../test/support/browser/conversation-fixture';
import { claudeConversation, CLAUDE, storedClaudeConversation } from '../../../test/support/browser/claude-fixture';
import { conversationMessages, locateMessages } from './conversation-data';
import { conversationArticleRoot, conversationExchange, stampConversation } from './conversation-reader';
import { readerBlocks } from './namu-reader';

const BLOCKS = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,figure,figcaption,img,table,dd,dt';
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const show = (html: string) => { document.documentElement.replaceWith(new DOMParser().parseFromString(html, 'text/html').documentElement); return document; };

describe('the conversation ChatGPT stores', () => {
  it('gives the messages a reader sees, in order, and nothing of the records around them', () => {
    const messages = conversationMessages(storedConversation());
    expect(messages.map(message => message.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user', 'assistant']);
    expect(messages.filter(message => message.role === 'user').map(message => message.text)).toEqual(CONVERSATION.prompts);
    const all = messages.map(message => message.text).join('\n');
    for (const hidden of ['abandoned', 'Looking this up', 'search(', 'Search results', 'A thought', 'DIL.useState', '<box>']) expect(all).not.toContain(hidden);
    expect(all).not.toMatch(/[-]/);
  });

  it('takes the Markdown stored beside an interactive answer, without its source markers, and lists the sources once', () => {
    const [, first] = conversationMessages(storedConversation());
    expect(first.text.replace(/ +\n/g, '\n')).toBe(answerMarkdown(1));
    expect(first.sources.trim()).toBe(`- [${SOURCE.attribution} — ${SOURCE.title}](<${SOURCE.url}>)`);
  });

  it('joins an answer that was continued, in the middle of its sentence', () => {
    expect(conversationMessages(storedConversation())[3]).toEqual({ role: 'assistant', text: answerMarkdown(2), sources: '' });
  });

  it('has no messages for what is not a conversation', () => {
    for (const data of [null, 'text', {}, { mapping: null }, { mapping: {}, current_node: 'missing' }]) expect(conversationMessages(data)).toEqual([]);
  });
});

describe('the messages on a page whose markup says nothing', () => {
  for (const frontEnd of ['signed-in', 'signed-out'] as const) {
    it(`finds each message's turn on the ${frontEnd} page by its text alone`, () => {
      const messages = conversationMessages(storedConversation());
      const turns = locateMessages(show(anonymousConversation(frontEnd)), messages);
      expect(turns.every(Boolean)).toBe(true);
      expect(new Set(turns).size).toBe(6);
      turns.forEach((turn, index) => turns.forEach((other, at) => { if (at !== index) expect(turn!.contains(other)).toBe(false); }));
      CONVERSATION.prompts.forEach((prompt, index) => expect(text(turns[index * 2])).toContain(prompt.split('\n')[0]));
      CONVERSATION.lengths.forEach((length, index) => {
        const answer = text(turns[index * 2 + 1]);
        expect(answer).toContain(`Heading of answer ${index + 1}`);
        expect(answer).toContain(paragraphText(index + 1, 0));
        expect(answer).toContain(paragraphText(index + 1, length - 1));
      });
      expect(text(turns[1])).toContain(CONVERSATION.card);
      expect(text(turns[1])).toContain(CONVERSATION.code);
      // The page's own parts are no turn: its sidebar, its message box.
      for (const turn of turns) for (const noise of ['Sidebar conversation', 'Message composer note']) expect(text(turn)).not.toContain(noise);
    });

    it(`finds a one-word prompt on the ${frontEnd} page between the answers around it`, () => {
      const prompts = [CONVERSATION.prompts[0], 'Why?', CONVERSATION.prompts[2]];
      const turns = locateMessages(show(anonymousConversation(frontEnd).replace(CONVERSATION.prompts[1], 'Why?')), conversationMessages(storedConversation(prompts)));
      expect(turns.every(Boolean)).toBe(true);
      expect(text(turns[2])).toContain('Why?');
      expect(text(turns[2])).not.toContain('Answer 1 paragraph');
      expect(text(turns[2])).not.toContain('Answer 2 paragraph');
    });
  }

  it('has no turn for a message the page has not loaded', () => {
    const messages = conversationMessages(storedConversation(CONVERSATION.prompts, 2));
    expect(messages).toHaveLength(10);
    const turns = locateMessages(show(anonymousConversation('signed-in', 4)), messages);
    expect(turns.slice(0, 4)).toEqual([null, null, null, null]);
    expect(turns.slice(4).every(Boolean)).toBe(true);
    expect(text(turns[4])).toContain(CONVERSATION.prompts[0].split('\n')[0]);
  });

  it('finds nothing on a page that shows another conversation', () => {
    const other = [{ role: 'user', text: 'A question about something else entirely, never drawn here.', sources: '' },
      { role: 'assistant', text: 'An answer about something else entirely, which this page does not hold.', sources: '' }];
    expect(locateMessages(show(anonymousConversation('signed-out')), other)).toEqual([null, null]);
  });

  it('gives Reader those turns: the answer in the window with its question, each under who speaks', () => {
    for (const [lang, you, assistant] of [['', 'You said:', 'ChatGPT said:'], ['ko', '나의 말:', 'ChatGPT의 말:']]) {
      const live = show(anonymousConversation('signed-in').replace('<html>', `<html lang="${lang}">`)), copy = live.cloneNode(true) as Document;
      readerBlocks(copy, true, BLOCKS).forEach((el, index) => el.setAttribute('data-setdown-block', String(index)));
      const messages = conversationMessages(storedConversation()), turns = locateMessages(live, messages) as HTMLElement[];
      const roles = new Map<Element, string>(turns.map((turn, index) => [turn, messages[index].role]));
      turns.forEach((turn, index) => { const top = index * 1000 - 3050; turn.getBoundingClientRect = () => ({ top, bottom: top + 900, left: 0, width: 600, height: 900 }) as DOMRect; });
      const exchange = conversationExchange(turns, 800, roles);
      expect(exchange).toEqual([turns[2], turns[3]]);
      stampConversation(live, copy, exchange, roles);
      const sections = [...conversationArticleRoot(copy)!.children];
      expect(sections.map(section => text(section.firstElementChild))).toEqual([you, assistant]);
      expect(text(sections[0])).toContain(CONVERSATION.prompts[1]);
      expect(text(sections[1])).toContain(paragraphText(2, 29));
      expect(text(sections[1])).not.toContain('Answer 1 paragraph');
    }
  });
});

describe('the conversation Claude stores', () => {
  it('gives the messages of the branch shown, in order: what each says, without its thoughts and a tool\'s work', () => {
    const messages = conversationMessages(storedClaudeConversation());
    expect(messages.map(message => message.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user', 'assistant']);
    expect(messages.filter(message => message.role === 'user').map(message => message.text)).toEqual(CONVERSATION.prompts);
    // An answer said before and after a tool's work is one answer.
    expect(messages.filter(message => message.role === 'assistant').map(message => message.text)).toEqual([1, 2, 3].map(answerMarkdown));
    const all = messages.map(message => message.text + message.sources).join('\n');
    for (const hidden of ['abandoned', 'A thought', 'search(', 'Search results']) expect(all).not.toContain(hidden);
  });

  it('reads a shared conversation\'s snapshot, which names no last message, in its order', () => {
    const messages = conversationMessages(storedClaudeConversation(CONVERSATION.prompts, true));
    expect(messages.map(message => message.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user', 'assistant']);
    expect(messages[3].text).toBe(answerMarkdown(2));
  });

  it('takes an older record\'s own text, without a document written inside it', () => {
    const root = '00000000-0000-4000-8000-000000000000';
    const messages = conversationMessages({ current_leaf_message_uuid: 'b', chat_messages: [
      { uuid: 'a', parent_message_uuid: root, sender: 'human', index: 0, text: 'Write it down.' },
      { uuid: 'b', parent_message_uuid: 'a', sender: 'assistant', index: 1, text: 'Here it is.\n\n<antArtifact identifier="note" type="text/markdown" title="Note">The whole document.</antArtifact>\n\nAnything else?' },
    ] });
    expect(messages.map(message => message.role)).toEqual(['user', 'assistant']);
    expect(messages[1].text).toContain('Here it is.');
    expect(messages[1].text).toContain('Anything else?');
    expect(messages[1].text).not.toContain('The whole document.');
  });

  it('has no messages for a record without any', () => {
    for (const data of [{ chat_messages: [] }, { chat_messages: [null, { sender: 'system', content: [{ type: 'text', text: 'x' }] }] }, { chat_messages: 'none' }]) expect(conversationMessages(data)).toEqual([]);
  });

  it('finds each message\'s turn on a page whose names say nothing, by its text alone', () => {
    const messages = conversationMessages(storedClaudeConversation());
    const turns = locateMessages(show(claudeConversation('none')), messages);
    expect(turns.every(Boolean)).toBe(true);
    expect(new Set(turns).size).toBe(6);
    turns.forEach((turn, index) => turns.forEach((other, at) => { if (at !== index) expect(turn!.contains(other)).toBe(false); }));
    CONVERSATION.prompts.forEach((prompt, index) => expect(text(turns[index * 2])).toContain(prompt.split('\n')[0]));
    CONVERSATION.lengths.forEach((length, index) => {
      expect(text(turns[index * 2 + 1])).toContain(paragraphText(index + 1, 0));
      expect(text(turns[index * 2 + 1])).toContain(paragraphText(index + 1, length - 1));
    });
    for (const turn of turns) for (const noise of ['Sidebar conversation', 'Message composer note', CLAUDE.notice]) expect(text(turn)).not.toContain(noise);
  });
});
