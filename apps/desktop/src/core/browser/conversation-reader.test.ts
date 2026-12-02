// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { anonymousConversation, CONVERSATION, paragraphText, signedInConversation, signedOutConversation, UNNAMED, unnamedConversation, EXCHANGES, exchangeConversation } from '../../../test/support/browser/conversation-fixture';
import { CONVERSATION_PATH, conversationArticleRoot, conversationExchange, conversationPieces, conversationScope, conversationSpeakers, conversationTurns, isConversationHost, READER_INLINE, READER_LINES, READER_ROW, READER_TURN, READER_UNLISTED, READER_UNSEEN, stampConversation, windowLetters } from './conversation-reader';
import { readerBlocks } from './namu-reader';
import { CLAUDE, claudeConversation } from '../../../test/support/browser/claude-fixture';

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
  // jsdom has no hit testing; a test that says what stands at a point says so for itself alone.
  afterEach(() => { delete (document as { elementFromPoint?: unknown }).elementFromPoint; });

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

  it('shows the turn on the reading line with its question, and nothing of the other turns the window shows', () => {
    const turns = conversationTurns(page(signedOutConversation()));
    const at = (scroll: number, height = WINDOW) => { stand(turns, scroll); return conversationExchange(turns, height).map(turn => turns.indexOf(turn)); };
    // The reading line stands 0.372 of the window down: 298 pixels in a window of 800.
    expect(at(3100)).toEqual([2, 3]); // inside one answer
    expect(at(1500)).toEqual([0, 1]); // the end of answer 1 on the line, question 2 below it: answer 1 with its question, not both exchanges
    expect(at(1750)).toEqual([2, 3]); // the end of answer 1 above the line, question 2 on it: the question and the answer it got
    expect(at(2500)).toEqual([2, 3]); // the end of a question and the start of its answer
    expect(at(2500, 800)).toEqual(conversationExchange(turns, 800, undefined, 800 * 0.372).map(turn => turns.indexOf(turn)));
    stand(turns, 1500);
    expect(conversationExchange(turns, WINDOW, undefined, 600).map(turn => turns.indexOf(turn))).toEqual([2, 3]); // a line further down
    // Between two turns: the nearer one, and the one below where they are as near.
    expect(at(1930, 60)).toEqual([2, 3]);
    expect(at(1900, 60)).toEqual([0, 1]);
    expect(at(99_000)).toEqual([4, 5]);
    // A page that is not laid out shows nothing: the conversation's last exchange.
    turns.forEach(turn => { turn.getBoundingClientRect = () => ({ top: 0, bottom: 0, left: 0, width: 0, height: 0 }) as DOMRect; });
    expect(conversationExchange(turns, WINDOW).map(turn => turns.indexOf(turn))).toEqual([4, 5]);
    expect(conversationExchange([], WINDOW)).toEqual([]);
  });

  it('takes the turn the page draws on the reading line, not one its header or its message box covers there', () => {
    const doc = page(signedOutConversation()), turns = conversationTurns(doc), cover = doc.createElement('div');
    // Window of 800: the page's header over its first pixels, its message box over the last 200.
    const drawn = (scroll: number, header = 120) => {
      stand(turns, scroll);
      doc.elementFromPoint = (_x: number, y: number) => {
        if (y < header || y >= 600) return cover;
        const inner = turns.find(turn => { const box = turn.getBoundingClientRect(); return box.top <= y && box.bottom > y; });
        return inner ? inner.querySelector('p') ?? inner : doc.body;
      };
      return conversationExchange(turns, WINDOW).map(turn => turns.indexOf(turn));
    };
    expect(drawn(1800)).toEqual([2, 3]); // answer 1 ends under the header; the line is on question 2
    expect(drawn(1700)).toEqual([2, 3]); // the line is in the gap after answer 1: question 2, twelve pixels below, is the nearest
    expect(drawn(1500)).toEqual([0, 1]); // the end of answer 1 on the line
    // A header that reaches below the reading line: the first turn drawn under it.
    expect(drawn(1500, 350)).toEqual([0, 1]);
    expect(drawn(1550, 350)).toEqual([2, 3]); // answer 1 ends at 350, all of it under the header: question 2
    // The page is drawn and shows none of these turns: they are not what is being read.
    expect(drawn(99_000)).toEqual([]);
    stand(turns, 3100);
    doc.elementFromPoint = () => doc.body;
    expect(conversationExchange([turns[0], turns[1]], WINDOW)).toEqual([]);
  });

  it('finds the turns by their speaker headings where each exchange stands in an element of its own, among another hidden heading of the page', () => {
    // The signed-in front end of 2026-12: no name this code knows, three exchanges each in its own element,
    // and one more hidden heading near the box to type in.
    document.documentElement.replaceWith(page(exchangeConversation()).documentElement);
    expect(conversationTurns(document, 'names')).toEqual([]);
    const turns = conversationTurns(document, 'headings'), roles = conversationSpeakers(turns);
    expect(turns.map(turn => roles.get(turn))).toEqual(['user', 'assistant', 'user', 'assistant', 'user', 'assistant']);
    expect(turns.map(turn => turn.className)).toEqual(Array(6).fill('wrap'));
    expect(turns.some(turn => text(turn).includes(EXCHANGES.thought) || text(turn).includes(EXCHANGES.stray))).toBe(false);
    expect(text(turns[3])).toContain(paragraphText(2, 29));
    // One exchange, as the page draws only what is near the window: the page's own heading comes as often as each speaker's.
    const single = page(exchangeConversation());
    single.querySelectorAll('[data-virtualized-turn]').forEach((exchange, index) => { if (index !== 1) exchange.remove(); });
    document.documentElement.replaceWith(single.documentElement);
    const alone = conversationTurns(document, 'headings');
    expect(alone.map(turn => conversationSpeakers(alone).get(turn))).toEqual(['user', 'assistant']);
    expect(text(alone[1])).toContain(paragraphText(2, 0));
  });

  it('places a turn that has no box of its own by what stands in it', () => {
    document.documentElement.replaceWith(page(exchangeConversation()).documentElement);
    const turns = conversationTurns(document, 'headings'), roles = conversationSpeakers(turns);
    // `display: contents`: the wrapper has no box, its content has. jsdom lays nothing out, so both are given here.
    const tops = [0, 100, 1500, 1600, 4700, 4800], ends = [100, 1500, 1600, 4700, 4800, 6200];
    const stand = (scroll: number) => {
      turns.forEach(turn => { turn.getBoundingClientRect = () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }) as DOMRect; });
      document.createRange = () => ({
        selectNodeContents(this: { turn?: number }, node: Node) { this.turn = turns.indexOf(node as HTMLElement); },
        getBoundingClientRect(this: { turn?: number }) {
          const at = this.turn ?? -1, top = at < 0 ? 0 : tops[at] - scroll, bottom = at < 0 ? 0 : ends[at] - scroll;
          return { top, bottom, left: 100, right: 868, width: at < 0 ? 0 : 768, height: bottom - top } as DOMRect;
        },
      }) as unknown as Range;
      return conversationExchange(turns, WINDOW, roles).map(turn => turns.indexOf(turn));
    };
    const real = document.createRange;
    try {
      expect(stand(3000)).toEqual([2, 3]); // inside the second answer: not the conversation's last exchange
      expect(stand(0)).toEqual([0, 1]);
      expect(stand(5000)).toEqual([4, 5]);
    } finally { document.createRange = real; }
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

  it('asks the window where the conversation stands: the main around what the window shows, not the first one of the page', () => {
    // A page that is not drawn: the first main.
    const still = page(signedInConversation(0));
    expect(conversationScope(still, WINDOW)).toBe(still.querySelector('main'));
    document.documentElement.replaceWith(page(signedInConversation(0)).documentElement);
    const doc = document, real = doc.querySelector('main')!, paragraph = doc.querySelector('[data-marker="2-4"]')!;
    doc.elementFromPoint = () => paragraph;
    expect(conversationScope(doc, WINDOW)).toBe(real);
    // Another main before it, which holds nothing the window shows (2026-12-02: three ways of four looked only there).
    const other = doc.createElement('main');
    other.textContent = 'Another part of the page.'; doc.body.prepend(other);
    expect(doc.querySelector('main')).toBe(other);
    expect(conversationScope(doc, WINDOW)).toBe(real);
    expect(conversationTurns(doc, 'headings', conversationScope(doc, WINDOW))).toHaveLength(6);
    // A main inside the main: the innermost that holds what the window shows.
    const inner = doc.createElement('div');
    inner.setAttribute('role', 'main'); paragraph.closest('.thread')!.before(inner); inner.append(paragraph.closest('.thread')!);
    expect(conversationScope(doc, WINDOW)).toBe(inner);
    // No main holds it: the page's body.
    doc.elementFromPoint = () => doc.querySelector('nav a');
    expect(conversationScope(doc, WINDOW)).toBe(doc.body);
    expect(conversationScope(page('<p>No main at all.</p>'), WINDOW)).toBeInstanceOf(HTMLBodyElement);
  });

  it('samples the letters the window shows down the reading column: text under a point, not controls or what the page lays over itself', () => {
    document.documentElement.replaceWith(page(signedOutConversation()).documentElement);
    const bare = (value: string) => value.replace(/[^\p{L}\p{N}]+/gu, ''), main = document.querySelector('main')!;
    main.getBoundingClientRect = () => ({ top: 0, bottom: 5000, left: 200, right: 920, width: 720, height: 5000 }) as DOMRect;
    const control = document.querySelector('button')!, note = [...document.querySelectorAll('p')].find(p => text(p) === 'Message composer note')!;
    // The message box is a bar that stays in place. So is the page's main here, which holds everything and is no bar.
    (note.closest('.composer') as HTMLElement).style.position = 'sticky';
    main.style.position = 'sticky';
    // A paragraph whose every word stands in a wrapper of its own, and a plain one.
    const wrapped = document.querySelector('[data-marker="2-2"]')!, word = wrapped.querySelectorAll('span')[3], plain = document.querySelector('[data-marker="2-4"]')!;
    const list = document.querySelector('ol')!;
    const asked: number[] = [];
    document.elementFromPoint = (x: number, y: number) => { asked.push(x); return y < 160 ? control : y < 220 ? note : y < 260 ? list : y < 340 ? word : y < 600 ? plain : picture; };
    const picture = document.createElement('img');
    plain.after(picture);
    const seen = windowLetters(document, WINDOW, 300, main);
    expect([...new Set(asked)].map(Math.round)).toEqual([416, 560, 704]); // three places across the column
    // The word alone says too little: the letters around it in its paragraph, and it stands on the reading line.
    expect(text(word)).toBe('2:');
    expect(seen).toEqual([
      { el: word, letters: bare(paragraphText(2, 2)).slice(8, 32), away: 0 },
      { el: plain, letters: bare(paragraphText(2, 4)).slice(0, 24), away: 56 },
      { el: picture, letters: '', away: 316 },
    ]);
    // Reader holds them when it holds those paragraphs, and not when it holds another answer.
    const held = (article: string) => seen.filter(sample => sample.letters && bare(article).includes(sample.letters)).length;
    expect(held(paragraphText(2, 2) + paragraphText(2, 4))).toBe(2);
    expect(held(paragraphText(2, 2) + paragraphText(1, 4))).toBe(1);
    expect(held(paragraphText(3, 1) + paragraphText(1, 4))).toBe(0);
    // A page that is not drawn shows nothing.
    expect(windowLetters(page(signedOutConversation()), WINDOW, 300)).toEqual([]);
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
        // The box stands among the turns: no element holds the conversation without it. The window shows two of
        // them, and they are pieces with the ones beside them; the box is none.
        title.remove();
        const composer = document.querySelector('.composer')!, second = [...document.querySelectorAll('p')].find(p => text(p) === paragraphText(3, 1))!;
        pieces[0].parentElement!.append(composer);
        document.elementFromPoint = (_x: number, y: number) => y < 400 ? answer : second;
        const among = conversationPieces(document, WINDOW);
        expect(among.map(piece => text(piece).includes('Answer') ? 'answer' : 'question'), frontEnd).toEqual(['question', 'answer', 'question', 'answer', 'question', 'answer']);
        expect(among.some(piece => piece.contains(composer)), frontEnd).toBe(false);
        // Asked of another part of the page, which the window does not show: nothing.
        expect(conversationPieces(document, WINDOW, (document.querySelector('nav') ?? document.querySelector('aside')) as HTMLElement), frontEnd).toEqual([]);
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

  it('keeps a figure whole in the article: a bar without letters, a row as a row, an arrow, an icon, and how each is drawn', () => {
    // What stampFigures writes on the copy (the page's layout is measured in a browser: test/e2e/browser/reader.spec.ts).
    const figure = `<div class="card x1" style="--x: 1" data-setdown-figure="rgb(255, 255, 255)" data-setdown-style="display:flex;border:1px solid rgba(13, 13, 13, 0.1)">`
      + `<h3 class="t" data-setdown-style="font-size:1.125em;font-weight:600">Vote share</h3>`
      + `<div class="row" data-setdown-row="" data-setdown-style="display:flex"><div data-setdown-style="flex:0 0 4em"><p class="plain">2015</p></div>`
      + `<div class="track" data-setdown-style="flex:1 1 0%;height:2.5em"><div class="fill" data-setdown-style="position:absolute;width:100%;background-color:rgb(139, 120, 171)"></div></div>`
      + `<span class="value" data-setdown-inline="strong" data-setdown-style="flex:0 0 5em;text-align:right">12.6%</span></div>`
      + `<div class="arrow" aria-hidden="true" data-setdown-style="text-align:center"><p>↓</p></div>`
      + `<div class="head" data-setdown-style="display:flex"><svg class="icon" aria-hidden="true" viewBox="0 0 20 20" data-setdown-style="width:1.25em;height:1.25em"><circle cx="10" cy="10" r="8" data-setdown-style="stroke:rgb(16, 163, 127)"></circle></svg><p>What held</p></div>`
      + `<section data-setdown-style="padding:1em 1em 1em 1em"><p>In a section of the page.</p></section>`
      + `<button type="button" aria-label="Copy"><svg aria-hidden="true"><path d="M0 0"></path></svg></button></div>`;
    const outside = `<div class="row" data-setdown-row=""><div><p>Outside</p></div><div><p>97%</p></div></div><div class="empty"><div class="decoration"></div></div><svg class="lone" aria-hidden="true"><path d="M0 0"></path></svg>`;
    const copy = page(`<!doctype html><main><section data-setdown-turn="assistant"><h4 data-setdown-unseen="speaker">ChatGPT said:</h4><div class="markdown"><p>Before the figure, a paragraph of the answer.</p>${figure}${outside}<p>After it.</p></div></section></main>`);
    const root = conversationArticleRoot(copy)!, kept = root.querySelector('[data-setdown-figure]')!;
    // The figure stands among the answer's paragraphs, with its elements and what says how to draw them; the page's own styling is gone.
    expect(kept.parentElement?.tagName).toBe('SECTION'); expect(kept.tagName).toBe('DIV');
    expect(kept.getAttribute('data-setdown-style')).toBe('display:flex;border:1px solid rgba(13, 13, 13, 0.1)');
    expect(kept.hasAttribute('class')).toBe(false); expect(kept.hasAttribute('style')).toBe(false);
    const fill = kept.querySelector('[data-setdown-style^="position:absolute"]')!;
    expect(fill.textContent).toBe(''); expect(fill.parentElement?.getAttribute('data-setdown-style')).toBe('flex:1 1 0%;height:2.5em');
    // The row is not written as one line here: its mark stays for a copy that has no layout (Markdown).
    const row = kept.querySelector('[data-setdown-row]')!;
    expect(row.children).toHaveLength(3); expect(text(row.children[0])).toBe('2015');
    // A run the page set apart keeps its drawing on the element that says what it is.
    expect(row.children[2].tagName).toBe('STRONG'); expect(row.children[2].getAttribute('data-setdown-style')).toBe('flex:0 0 5em;text-align:right');
    expect(text(kept.querySelector('[data-setdown-style="text-align:center"]'))).toBe('↓');
    expect(kept.querySelector('svg circle')?.getAttribute('data-setdown-style')).toBe('stroke:rgb(16, 163, 127)');
    expect(kept.querySelector('section')?.getAttribute('data-setdown-style')).toBe('padding:1em 1em 1em 1em');
    // A control is not part of a figure.
    expect(kept.querySelector('button')).toBeNull(); expect(kept.querySelectorAll('svg')).toHaveLength(1);
    // Outside a figure nothing changed: a row is one line, empty boxes and lone icons go.
    expect(paragraphs(root)).toEqual(expect.arrayContaining(['Before the figure, a paragraph of the answer.', 'Outside · 97%', 'After it.']));
    expect(root.querySelector('.lone, svg:not([viewBox])')).toBeNull();
    expect([...root.querySelectorAll('div')].every(div => !!div.closest('[data-setdown-figure]'))).toBe(true);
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

describe('Claude conversation pages in web Reader', () => {
  /** As `read`, for a page whose names say what a turn says and not which element the turn is. */
  function readClaude(html: string, at: number) {
    const live = page(html), copy = live.cloneNode(true) as Document;
    document.documentElement.replaceWith(live.documentElement);
    readerBlocks(copy, true, BLOCKS).forEach((el, index) => el.setAttribute('data-setdown-block', String(index)));
    const turns = conversationTurns(document, 'names'), roles = conversationSpeakers(turns);
    stand(turns, at * 1000 + 50);
    const exchange = conversationExchange(turns, WINDOW, roles);
    stampConversation(document, copy, exchange, roles);
    return { root: conversationArticleRoot(copy, 'Claude'), turns, roles, exchange };
  }

  it('reads claude.ai, and takes a reader\'s own conversation and a shared one for a conversation by its path', () => {
    expect(isConversationHost('https://claude.ai/chat/1')).toBe(true);
    expect(isConversationHost('https://claude.ai.example.com/chat/1')).toBe(false);
    for (const path of ['/chat/1', '/share/1', '/c/1', '/g/g-1/c/1']) expect(CONVERSATION_PATH.test(path)).toBe(true);
    for (const path of ['/', '/new', '/recents', '/chats', '/settings/chat']) expect(CONVERSATION_PATH.test(path)).toBe(false);
  });

  for (const names of ['response', 'message'] as const) {
    it(`finds the six turns by the ${names} names: each the element around one named text, with what stands beside it`, () => {
      const { turns, roles } = readClaude(claudeConversation(names), 0);
      expect(turns).toHaveLength(6);
      expect(turns.map(turn => roles.get(turn))).toEqual(['user', 'assistant', 'user', 'assistant', 'user', 'assistant']);
      CONVERSATION.prompts.forEach((prompt, index) => expect(text(turns[index * 2])).toContain(prompt.split('\n')[0]));
      CONVERSATION.lengths.forEach((length, index) => expect(text(turns[index * 2 + 1])).toContain(paragraphText(index + 1, length - 1)));
      turns.forEach((turn, index) => turns.forEach((other, at) => { if (at !== index) expect(turn.contains(other)).toBe(false); }));
      // What was attached to a question is no part of its named text. It is a part of the turn.
      expect(text(document.querySelector('[data-testid="user-message"]'))).not.toContain(CLAUDE.file);
      expect(text(turns[0])).toContain(CLAUDE.file);
      // No turn reaches the page around the conversation: its list of conversations, its notice, its box to type in.
      for (const turn of turns) {
        for (const noise of ['Sidebar conversation', 'Message composer note', CLAUDE.notice]) expect(text(turn)).not.toContain(noise);
        expect(turn.querySelector('[contenteditable]')).toBeNull();
      }
    });

    it(`shows the answer the window shows, whole, with its question, by the ${names} names`, () => {
      for (const answer of [1, 2, 3]) {
        const { root } = readClaude(claudeConversation(names), answer * 2 - 1);
        const sections = [...root!.children];
        // The page has no heading that says who speaks: Reader writes one, with the host's name for its assistant.
        expect(sections.map(section => text(section.querySelector('h4')))).toEqual(['You said:', 'Claude said:']);
        expect(text(sections[0])).toContain(CONVERSATION.prompts[answer - 1].split('\n')[0]);
        const shown = paragraphs(sections[1]);
        for (let index = 0; index < CONVERSATION.lengths[answer - 1]; index++) expect(shown).toContain(paragraphText(answer, index));
        expect(text(sections[1].querySelector('h2'))).toBe(`Heading of answer ${answer}`);
        for (const other of [1, 2, 3]) if (other !== answer) expect(root!.textContent).not.toContain(`Answer ${other} paragraph`);
      }
    });
  }

  it('shows a question with the answer it got', () => {
    const { root } = readClaude(claudeConversation(), 2);
    expect([...root!.children].map(section => text(section.querySelector('h4')))).toEqual(['You said:', 'Claude said:']);
    expect(root!.textContent).toContain(CONVERSATION.prompts[1]);
    expect(paragraphs(root)).toContain(paragraphText(2, 29));
    expect(root!.textContent).not.toMatch(/Answer [13] paragraph/);
  });

  it('drops a turn\'s controls and the note about thinking, and keeps the answer as the page wrote it', () => {
    const { root } = readClaude(claudeConversation(), 1);
    for (const noise of [...CLAUDE.noise, CLAUDE.notice, CLAUDE.thought]) expect(root!.textContent).not.toContain(noise);
    expect(root!.querySelector('button, svg, [contenteditable], fieldset')).toBeNull();
    expect(root!.textContent).toContain(CLAUDE.file);
    expect(text(root!.querySelector('strong'))).toBe(CONVERSATION.bold);
    expect(text(root!.querySelector('p code'))).toBe('resize()');
    expect(root!.querySelector('pre > code')!.textContent).toBe(CONVERSATION.code);
    expect(text(root!.querySelector('h3'))).toBe('A');
    expect(root!.querySelectorAll('hr')).toHaveLength(1);
    const prompt = [...root!.querySelectorAll('p')].find(p => text(p).startsWith('First question'))!;
    expect(prompt.querySelectorAll('br')).toHaveLength(1);
  });

  it('writes the heading in the page\'s language', () => {
    const { root } = readClaude(claudeConversation('response', 'ko'), 3);
    expect([...root!.children].map(section => text(section.querySelector('h4')))).toEqual(['나의 말:', 'Claude의 말:']);
  });

  it('takes one named text alone for its turn, where no other says where a turn ends', () => {
    const only = page(claudeConversation());
    [...only.querySelectorAll('[data-test-render-count]')].slice(1).forEach(turn => turn.remove());
    const turns = conversationTurns(only, 'names');
    expect(turns).toHaveLength(1);
    expect(turns[0].getAttribute('data-testid')).toBe('user-message');
  });

  it('finds no turn by names or headings on a page that has neither', () => {
    const bare = page(claudeConversation('none'));
    expect(conversationTurns(bare, 'names')).toEqual([]);
    expect(conversationTurns(bare, 'headings')).toEqual([]);
  });
});
