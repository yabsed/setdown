// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { anonymousConversation, CONVERSATION, paragraphText, signedInConversation, signedOutConversation, UNNAMED, unnamedConversation } from '../../../test/support/browser/conversation-fixture';
import { conversationArticleRoot, conversationExchange, conversationMisses, conversationPieces, conversationSpeakers, conversationTurns, isConversationHost, READER_INLINE, READER_LINES, READER_ROW, READER_TURN, READER_UNLISTED, READER_UNSEEN, stampConversation } from './conversation-reader';
import { readerBlocks } from './namu-reader';

const BLOCKS = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,figure,figcaption,img,table,dd,dt';
const page = (html: string) => new DOMParser().parseFromString(html, 'text/html');
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

/** The window's height in these tests. */
const WINDOW = 800;
/** jsdom has no layout. Say where the turns stand: each 900 pixels tall, 100 apart, the window's top at `scroll`. */
function stand(turns: readonly HTMLElement[], scroll: number) {
  turns.forEach((turn, index) => {
    const top = index * 1000 - scroll;
    turn.getBoundingClientRect = () => ({ top, bottom: top + 900, left: 0, width: 600, height: 900 }) as DOMRect;
  });
}

/** What the extraction does with a page whose window shows turn `at` alone: choose the turns, write on the copy
 * what only the page can tell, and build the article from the copy. */
function read(html: string, at: number) {
  const live = page(html), copy = live.cloneNode(true) as Document;
  document.documentElement.replaceWith(live.documentElement); // the page needs a view for its style
  const shown = document, blocks = readerBlocks(shown, true, BLOCKS), copies = readerBlocks(copy, true, BLOCKS);
  copies.forEach((el, index) => el.setAttribute('data-setdown-block', String(index)));
  const turns = conversationTurns(shown);
  stand(turns, at * 1000 + 50);
  const exchange = conversationExchange(turns, WINDOW);
  stampConversation(shown, copy, exchange);
  return { root: conversationArticleRoot(copy), blocks, turns, exchange };
}
const paragraphs = (root: Element | null) => [...root!.querySelectorAll('p')].map(text);

const FRONT_ENDS = [
  ['signed-in', signedInConversation(), CONVERSATION],
  ['signed-out', signedOutConversation(), CONVERSATION],
  ['unnamed', unnamedConversation(), UNNAMED],
] as const;

describe('conversation pages in web Reader', () => {
  it('names the hosts it reads', () => {
    expect(isConversationHost('https://chatgpt.com/c/1')).toBe(true);
    expect(isConversationHost('https://example.com/chatgpt.com')).toBe(false);
    expect(isConversationHost('not a url')).toBe(false);
  });

  for (const [name, markup, labels] of FRONT_ENDS) {
    it(`finds the six turns of the ${name} front end, in page order`, () => {
      const { turns } = read(markup, 0);
      expect(turns).toHaveLength(6);
      CONVERSATION.prompts.forEach((prompt, index) => expect(text(turns[index * 2])).toContain(prompt.split('\n')[0]));
      CONVERSATION.lengths.forEach((length, index) => expect(text(turns[index * 2 + 1])).toContain(paragraphText(index + 1, length - 1)));
    });

    it(`shows the answer of the ${name} front end that the window shows, whole, with its question`, () => {
      for (const answer of [1, 2, 3]) {
        const { root } = read(markup, answer * 2 - 1);
        const sections = [...root!.children];
        expect(sections.map(section => section.tagName)).toEqual(['SECTION', 'SECTION']);
        expect(sections.map(section => text(section.querySelector('h4')))).toEqual([labels.you, labels.assistant]);
        expect(text(sections[0])).toContain(CONVERSATION.prompts[answer - 1].split('\n')[0]);
        // Every paragraph the page shows of that answer, and nothing of the other answers.
        const shown = paragraphs(sections[1]);
        for (let index = 0; index < CONVERSATION.lengths[answer - 1]; index++) expect(shown).toContain(paragraphText(answer, index));
        expect(text(sections[1].querySelector('h2'))).toBe(`Heading of answer ${answer}`);
        for (const other of [1, 2, 3]) if (other !== answer) expect(root!.textContent).not.toContain(`Answer ${other} paragraph`);
      }
    });

    it(`shows a question of the ${name} front end with the answer it got`, () => {
      const { root } = read(markup, 2);
      expect([...root!.children].map(section => text(section.querySelector('h4')))).toEqual([labels.you, labels.assistant]);
      expect(root!.textContent).toContain(CONVERSATION.prompts[1]);
      expect(paragraphs(root)).toContain(paragraphText(2, 29));
      expect(root!.textContent).not.toMatch(/Answer [13] paragraph/);
    });

    it(`drops the controls of the ${name} front end and keeps what an answer shows inside a button`, () => {
      const { root } = read(markup, 1);
      for (const noise of CONVERSATION.noise) expect(root!.textContent).not.toContain(noise);
      expect(root!.textContent).not.toMatch(/decoration|thinking/);
      expect(root!.querySelector('button, svg, textarea, form, [aria-hidden], [hidden]')).toBeNull();
      // The choice card is a button on the page; its heading and text are the answer's.
      expect(text(root!.querySelector('h3'))).toBe('A');
      expect(paragraphs(root)).toContain(CONVERSATION.card);
      expect(root!.querySelector('pre > code')!.textContent).toBe(CONVERSATION.code);
      // The rule between two parts of an answer is hidden from screen readers on the page, and still a rule.
      expect(root!.querySelectorAll('hr')).toHaveLength(1);
    });

    it(`writes what the ${name} page shows by style alone: emphasis, code, a prompt's line breaks`, () => {
      const { root } = read(markup, 1);
      expect(text(root!.querySelector('strong'))).toBe(CONVERSATION.bold);
      expect(text(root!.querySelector('p code'))).toBe('resize()');
      const prompt = [...root!.querySelectorAll('p')].find(p => text(p).startsWith('First question'))!;
      expect(prompt.querySelectorAll('br')).toHaveLength(1);
      expect([...prompt.childNodes].filter(node => node.nodeType === 3).map(node => node.nodeValue)).toEqual(CONVERSATION.prompts[0].split('\n'));
    });

    it(`leaves the ${name} article without the page's styling, and every block with its position stamp`, () => {
      const { root, blocks } = read(markup, 5);
      const names = new Set([...root!.querySelectorAll('*')].flatMap(el => [...el.attributes].map(attr => attr.name)));
      expect([...names].filter(name => name !== 'data-setdown-block' && name !== 'dir')).toEqual([]);
      expect(root!.querySelector(`span, [${READER_INLINE}], [${READER_LINES}], [${READER_TURN}], [${READER_UNSEEN}]`)).toBeNull();
      expect(root!.innerHTML).not.toContain('<!--');
      // The word-by-word paragraph is one run of text again.
      const worded = [...root!.querySelectorAll('p')].find(p => text(p) === paragraphText(3, 2))!;
      expect(worded.childNodes).toHaveLength(1);
      // A stamp names the same block on the page: the place Reader opens at, and the place it returns to.
      const prompt = [...root!.querySelectorAll('p')].find(p => text(p).startsWith('Third question'))!;
      expect(text(blocks[Number(prompt.getAttribute('data-setdown-block'))])).toBe(CONVERSATION.prompts[2]);
      const paragraph = [...root!.querySelectorAll('p')].find(p => text(p) === paragraphText(3, 5))!;
      expect(text(blocks[Number(paragraph.getAttribute('data-setdown-block'))])).toBe(paragraphText(3, 5));
    });
  }

  it('shows every turn the window shows: the end of one answer, the next question and its answer', () => {
    const turns = conversationTurns(page(signedOutConversation()));
    const at = (scroll: number, height = WINDOW) => { stand(turns, scroll); return conversationExchange(turns, height).map(turn => turns.indexOf(turn)); };
    expect(at(3100)).toEqual([2, 3]); // inside one answer
    expect(at(1500)).toEqual([0, 1, 2, 3]); // the end of answer 1 and question 2: both exchanges, whole
    expect(at(2500)).toEqual([2, 3]); // the end of a question and the start of its answer
    expect(at(1920, 60)).toEqual([2, 3]); // between two turns: the one below
    expect(at(99_000)).toEqual([4, 5]);
    // A page that is not laid out shows nothing: the conversation's last exchange.
    turns.forEach(turn => { turn.getBoundingClientRect = () => ({ top: 0, bottom: 0, left: 0, width: 0, height: 0 }) as DOMRect; });
    expect(conversationExchange(turns, WINDOW).map(turn => turns.indexOf(turn))).toEqual([4, 5]);
  });

  it('counts a turn as shown where the page draws it, not where its header or its message box covers it', () => {
    const doc = page(signedOutConversation()), turns = conversationTurns(doc), cover = doc.createElement('div');
    // Window of 800: the page's header over the first 120 pixels, its message box over the last 200.
    const drawn = (scroll: number) => {
      stand(turns, scroll);
      doc.elementFromPoint = (_x: number, y: number) => {
        if (y < 120 || y >= 600) return cover;
        const inner = turns.find(turn => { const box = turn.getBoundingClientRect(); return box.top <= y && box.bottom > y; });
        return inner ? inner.querySelector('p') ?? inner : doc.body;
      };
      return conversationExchange(turns, WINDOW).map(turn => turns.indexOf(turn));
    };
    expect(drawn(1800)).toEqual([2, 3]); // answer 1 ends under the header, 100 pixels of it: not shown
    expect(drawn(1700)).toEqual([0, 1, 2, 3]); // 80 pixels of answer 1 below the header: shown
    expect(drawn(2350)).toEqual([2, 3]); // answer 2 starts under the message box: question 2 is shown, and brings its answer
    expect(drawn(1790)).toEqual([2, 3]); // ten pixels of answer 1, one point: a margin, not a line of text
  });

  it('shows one turn alone where the page does not say who speaks in it', () => {
    const { root, exchange, turns } = read(unnamedConversation().replace(/ data-message-author-role="[a-z]+"/g, ''), 3);
    expect(turns).toHaveLength(6);
    expect(exchange).toEqual([turns[3]]);
    expect([...root!.children].map(section => text(section.querySelector('h4')))).toEqual([UNNAMED.assistant]);
    expect(paragraphs(root)).toContain(paragraphText(2, 29));
  });

  it('tells who speaks from the heading before each turn, and then shows an answer with its question', () => {
    document.documentElement.replaceWith(page(unnamedConversation().replace(/ data-message-author-role="[a-z]+"/g, '')).documentElement);
    expect(conversationTurns(document, 'names')).toEqual([]);
    const turns = conversationTurns(document, 'headings'), roles = conversationSpeakers(turns);
    expect(turns.map(turn => roles.get(turn))).toEqual(['user', 'assistant', 'user', 'assistant', 'user', 'assistant']);
    stand(turns, 3050);
    expect(conversationExchange(turns, WINDOW, roles).map(turn => turns.indexOf(turn))).toEqual([2, 3]);
    // Headings that name nobody: the one who says more is the assistant.
    document.documentElement.replaceWith(page(unnamedConversation().replace(/ data-message-author-role="[a-z]+"/g, '').replaceAll(UNNAMED.you, 'Q').replaceAll(UNNAMED.assistant, 'A')).documentElement);
    const plain = conversationTurns(document), told = conversationSpeakers(plain);
    expect(plain.map(turn => told.get(turn))).toEqual(['user', 'assistant', 'user', 'assistant', 'user', 'assistant']);
    // Markup that says who speaks is not second-guessed, and one kind of heading tells nothing.
    expect(conversationSpeakers(conversationTurns(page(signedInConversation()))).size).toBe(0);
    document.documentElement.replaceWith(page(unnamedConversation().replace(/ data-message-author-role="[a-z]+"/g, '').replaceAll(UNNAMED.you, UNNAMED.assistant)).documentElement);
    expect(conversationSpeakers(conversationTurns(document)).size).toBe(0);
  });

  it('holds the turns it is given to the window: text on the reading line that stands among them and in none is a miss', () => {
    const doc = page(signedOutConversation()), all = conversationTurns(doc), questions = all.filter((_, index) => index % 2 === 0);
    const list = doc.querySelector('ol')!, button = doc.createElement('button');
    button.textContent = 'Scroll to the end'; list.append(button);
    let gap = false, control = false;
    const drawn = (scroll: number) => {
      stand(all, scroll);
      doc.elementFromPoint = (_x: number, y: number) => {
        if (control) return button;
        const inner = all.find(turn => { const box = turn.getBoundingClientRect(); return box.top <= y && box.bottom > y; });
        return inner && !gap ? inner.querySelector('p') ?? inner : list;
      };
    };
    drawn(3050); // the reading line stands in answer 2
    expect(conversationMisses(all, 300)).toBe(false);
    expect(conversationMisses(questions, 300)).toBe(true);
    expect(conversationMisses([all[2]], 300)).toBe(true); // one turn known: its neighbours stand beside it
    drawn(2050); // in question 2
    expect(conversationMisses(questions, 300)).toBe(false);
    // Between two turns, or on a control of the page, nothing is being read.
    drawn(3050); gap = true;
    expect(conversationMisses(questions, 300)).toBe(false);
    gap = false; control = true;
    expect(conversationMisses(questions, 300)).toBe(false);
    // A page that is not drawn tells nothing.
    const bare = page(signedOutConversation());
    expect(conversationMisses(conversationTurns(bare).filter((_, index) => index % 2 === 0), 300)).toBe(false);
  });

  it('takes the pieces of what the window shows where nothing says what a turn is', () => {
    // jsdom has no layout: every element gets a box, and the point asked is a paragraph of the turn that stands there.
    const box = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = () => ({ top: 0, bottom: 900, left: 0, right: 600, width: 600, height: 900 }) as DOMRect;
    try {
      for (const frontEnd of ['signed-in', 'signed-out'] as const) {
        document.documentElement.replaceWith(page(anonymousConversation(frontEnd)).documentElement);
        expect(conversationTurns(document)).toEqual([]);
        const answer = [...document.querySelectorAll('p')].find(p => text(p) === paragraphText(2, 4))!;
        document.elementFromPoint = () => answer;
        const pieces = conversationPieces(document, WINDOW);
        expect(pieces, frontEnd).toHaveLength(6);
        expect(pieces.map(piece => text(piece).includes('Answer') ? 'answer' : 'question'), frontEnd).toEqual(['question', 'answer', 'question', 'answer', 'question', 'answer']);
        expect(text(pieces[3]), frontEnd).toContain(paragraphText(2, 29));
        for (const piece of pieces) expect(text(piece), frontEnd).not.toContain('Message composer note');
        // A page whose conversation stands beside a title of its own is one piece and that title: nothing is cut out of it.
        const whole = pieces[0].parentElement!, title = document.createElement('div');
        title.textContent = 'Shared conversation'; whole.before(title);
        expect(conversationPieces(document, WINDOW), frontEnd).toEqual([title, whole]);
        // The point is on the box the reader types in: no conversation there.
        document.elementFromPoint = () => document.querySelector('textarea');
        expect(conversationPieces(document, WINDOW), frontEnd).toEqual([]);
      }
    } finally { Element.prototype.getBoundingClientRect = box; }
    // A page that is not drawn has no pieces.
    expect(conversationPieces(page(anonymousConversation('signed-out')), WINDOW)).toEqual([]);
  });

  it('writes a piece as what the page shows: every heading that says who speaks stays in its place, and a list of turns is no list', () => {
    const live = page(signedOutConversation()), copy = live.cloneNode(true) as Document;
    document.documentElement.replaceWith(live.documentElement);
    const list = document.querySelector('ol')!, piece = list.parentElement as HTMLElement;
    stampConversation(document, copy, [piece], new Map(), true);
    const turn = copy.querySelector('[data-setdown-turn]')!;
    expect(turn.querySelectorAll('[data-setdown-unseen="speaker"]')).toHaveLength(6);
    // The page draws its turns as list items without a mark; an answer's own list keeps its marks.
    copy.querySelectorAll('ol[aria-label] > li').forEach(item => item.setAttribute(READER_UNLISTED, ''));
    const root = conversationArticleRoot(copy)!;
    expect(root.children).toHaveLength(1);
    expect([...root.querySelectorAll('h4')].map(text)).toEqual([CONVERSATION.you, CONVERSATION.assistant, CONVERSATION.you, CONVERSATION.assistant, CONVERSATION.you, CONVERSATION.assistant]);
    expect([...root.querySelectorAll('li')].filter(item => text(item).includes('paragraph 0:'))).toEqual([]);
    // A heading the page left without words shows nothing: it is not kept as an empty line.
    const empty = page('<main><section data-setdown-turn=""><h4></h4><p>Words of the turn.</p></section></main>');
    expect(conversationArticleRoot(empty)!.querySelector('h4')).toBeNull();
    expect(paragraphs(root)).toEqual(expect.arrayContaining([paragraphText(1, 0), paragraphText(2, 29), paragraphText(3, 11)]));
    expect(text(root)).toContain('Third question, about resizing.');
    for (const noise of CONVERSATION.noise) expect(text(root)).not.toContain(noise);
  });

  it('writes cells the page draws side by side on one line as one line: a bar of a chart, its name and its value', () => {
    const chart = '<div class="chart"><div class="title">Turnout by group</div>'
      + '<div class="bar"><div>Group one</div><div><span>97%</span></div></div><div class="track"><div class="fill"></div></div>'
      + '<div class="bar"><div>Group two</div><div>80%</div></div><div class="track"><div class="fill"></div></div>'
      // As ChatGPT writes a legend: a dot, a paragraph, a spacer, a paragraph. And a bar's segments: a box around each number.
      + '<div class="bar"><div class="dot"></div><p data-d-component="text">Coalition</p><div class="spacer"></div><p data-d-component="text"><span>53 seats</span></p></div>'
      + '<div class="bar"><div class="box"><p>53</p></div><div class="box"><p>48</p></div><div class="box"><p>19</p></div></div>'
      + '<div class="pair"><div><p>A paragraph in a column.</p><p>Its second paragraph.</p></div><div><p>Another column.</p><p>And its second.</p></div></div>'
      + '<div class="tall"><div>Short</div><div>A cell that takes three lines of the page is a paragraph of its own.</div></div></div>';
    const live = page(signedOutConversation().replace('<h2 class="w6 title" data-d-component="title">Heading of answer 3</h2>', `<h2>Heading of answer 3</h2>${chart}`));
    const copy = live.cloneNode(true) as Document;
    document.documentElement.replaceWith(live.documentElement);
    readerBlocks(copy, true, BLOCKS).forEach((el, index) => el.setAttribute('data-setdown-block', String(index)));
    const turns = conversationTurns(document);
    stand(turns, 5050);
    // jsdom has no layout: the cells of a bar stand side by side, 24 pixels tall; two columns of paragraphs and the
    // long cell of the last row are taller than a line.
    for (const row of document.querySelectorAll<HTMLElement>('.bar, .pair, .tall')) {
      row.style.display = 'flex';
      Array.from(row.children).forEach((cell, index) => {
        const height = row.className === 'pair' ? 64 : row.className === 'tall' && index === 1 ? 72 : 24;
        cell.getBoundingClientRect = () => ({ top: 100, bottom: 100 + height, left: index * 300, right: index * 300 + 200, width: 200, height }) as DOMRect;
      });
    }
    stampConversation(document, copy, conversationExchange(turns, WINDOW));
    expect([...copy.querySelectorAll(`[${READER_ROW}]`)].map(row => row.className)).toEqual(['bar', 'bar', 'bar', 'bar']);
    const root = conversationArticleRoot(copy)!, lines = paragraphs(root);
    expect(lines).toEqual(expect.arrayContaining(['Turnout by group', 'Group one · 97%', 'Group two · 80%', 'Coalition · 53 seats', '53 · 48 · 19', 'A paragraph in a column.', 'Another column.', 'Short']));
    expect(lines).not.toContain('Coalition'); expect(lines).not.toContain('48');
    expect(lines).not.toContain('Group one'); expect(lines).not.toContain('97%');
    // The line stands where its first cell stood.
    const first = [...root.querySelectorAll('p')].find(p => text(p) === 'Group one · 97%')!;
    expect(first.getAttribute('data-setdown-block')).toBe(String(readerBlocks(document, true, BLOCKS).findIndex(block => text(block) === 'Group one')));
    expect(root.querySelector(`[${READER_ROW}]`)).toBeNull();
  });

  it('finds no turns in headings outside the conversation, or in headings a reader sees', () => {
    const hidden = '<style>.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden }</style>';
    const sidebar = '<nav><div><h2 class="sr-only">Chats</h2><a>One</a></div><div><h2 class="sr-only">Projects</h2><a>Two</a></div><div><h2 class="sr-only">Apps</h2><a>Three</a></div></nav>';
    document.documentElement.replaceWith(page(`<!doctype html><title>Home</title>${hidden}${sidebar}<main><h1>ChatGPT</h1><div><h2>Seen one</h2><p>Text</p></div><div><h2>Seen two</h2><p>Text</p></div></main>`).documentElement);
    expect(conversationTurns(document)).toEqual([]);
    expect(conversationArticleRoot(document)).toBeNull();
  });

  it('keeps as text a turn that the page writes in buttons, and drops what the page does not show', () => {
    const lines = Array.from({ length: 6 }, (_, index) => `Line ${index} of an answer that this front end writes inside a pressable row, without a paragraph.`);
    const html = `<!doctype html><title>Buttons</title><style>.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden } .gone { display: none }</style><main><div class="list">
      <div><div data-message-author-role="user"><h5 class="sr-only">You said:</h5><div>Question</div></div></div>
      <div><div data-message-author-role="assistant"><h6 class="sr-only">ChatGPT said:</h6>
        ${lines.map(line => `<div><button type="button"><span>${line}</span></button></div>`).join('')}
        <ul><li><button type="button">A suggested question</button></li></ul>
        <div class="gone">Draft the page keeps and does not show.</div><span class="sr-only">Copied to the clipboard</span>
        <div aria-hidden="true"><svg><path d="M0 0"></path></svg></div><button type="button" aria-label="Copy"><svg aria-hidden="true"><path d="M0 0"></path></svg></button>
      </div></div></div></main>`;
    const { root } = read(html, 1);
    expect([...root!.children].map(section => text(section.querySelector('h5,h6')))).toEqual(['You said:', 'ChatGPT said:']);
    expect(paragraphs(root)).toEqual(expect.arrayContaining(lines));
    expect([...root!.querySelectorAll('li')].map(text)).toEqual(['A suggested question']);
    expect(root!.textContent).not.toMatch(/Draft the page keeps|Copied to the clipboard/);
    expect(root!.querySelector('button, svg, [aria-hidden]')).toBeNull();
  });
  it('keeps the name of a source that stands in a line, in that line, and a source between blocks as a line of its own', () => {
    // The page builds a row (a div) inside the label inside the paragraph. Markup that is parsed cannot hold a div in a
    // paragraph, so the label in the line has a span for its row here.
    const chip = (name: string, row: string) => `<span id=":r1:-trigger" role="button" tabindex="0" aria-haspopup="dialog" data-state="closed"><span data-d-component="badge"><${row} data-d-component="row">`
      + `<span role="presentation"><img src="https://www.google.com/s2/favicons?domain=example.org&sz=32" alt=""></span><span data-d-component="text">${name}</span></${row}><span>+2</span></span></span>`;
    const markup = signedOutConversation().replace(`${paragraphText(3, 1)}</p>`, `${paragraphText(3, 1)} ${chip('Example', 'span')}</p><div class="box">${chip('Other source', 'div')}</div>`);
    const { root, blocks } = read(markup, 5);
    const answer = root!.children[1];
    expect(root!.querySelector('p p')).toBeNull();
    expect(root!.querySelector('img')).toBeNull();
    expect([...answer.querySelectorAll('cite')].map(text)).toEqual(['Example +2', 'Other source +2']);
    const line = [...answer.querySelectorAll('p')].find(paragraph => text(paragraph).startsWith(paragraphText(3, 1)))!;
    expect(text(line)).toBe(`${paragraphText(3, 1)} Example +2`);
    expect(text(blocks[Number(line.getAttribute('data-setdown-block'))])).toContain(paragraphText(3, 1));
    expect([...answer.querySelectorAll('p')].map(text)).toContain('Other source +2');
  });
});
