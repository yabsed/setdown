/**
 * ChatGPT conversation pages as its front ends write them, reduced from real pages (2026-12-01) to
 * what web Reader depends on: where a turn is, how deep its text sits, what is a control and what is
 * content, and which pane scrolls. Shared by core/browser/conversation-reader.test.ts and
 * e2e/browser/reader.spec.ts.
 *
 * Three exchanges. The second answer is the longest, as Readability's single candidate would have it.
 */
export const CONVERSATION = {
  title: 'Hash tables',
  prompts: ['First question about hash tables.\nIts second line, typed after a line break.', 'Second question, about collisions.', 'Third question, about resizing.'],
  /** Paragraphs per answer. */
  lengths: [12, 30, 12],
  you: '나의 말:',
  assistant: 'ChatGPT의 말:',
  bold: 'load factor',
  card: 'Option card: keep chaining and double the table.',
  code: 'table = [[] for _ in range(8)]',
  /** Controls and promotions that are no part of the conversation. */
  noise: ['더 보기', '간단히', 'Enact option D', '로그인하세요', 'Sidebar conversation', 'Message composer note'],
};

export const paragraphText = (answer: number, index: number) => `Answer ${answer} paragraph ${index}: a hash table keeps its entries in buckets chosen by a hash of the key,`
  + ` and a reader who stopped here expects reading mode to open here, in this answer, at this very paragraph.`;

const words = (text: string) => text.split(' ').map(word => `<span data-d-streaming-word="" style="opacity:1">${word}</span>`).join(' ');

/** An answer in the component markup both front ends share: no semantic emphasis, a card and a picture frame
 * that are buttons, a code block with its controls. */
function answerBody(answer: number): string {
  const paragraphs = Array.from({ length: CONVERSATION.lengths[answer - 1] }, (_, index) =>
    `<p class="w6 text" data-d-component="text" data-marker="${answer}-${index}">${index === 2 ? words(paragraphText(answer, index)) : paragraphText(answer, index)}</p>`);
  if (answer === 1) {
    paragraphs.splice(1, 0, `<p class="w6 text" data-d-component="text">The <span data-d-component="text" data-d-inline="" class="strong-run">${CONVERSATION.bold}</span>`
      + ` decides when to grow, and <span data-d-component="text" data-d-inline="" class="code-run">resize()</span> does it.</p>`);
    paragraphs.splice(4, 0, `<div class="divider" data-d-component="divider" aria-hidden="true" style="--divider-size:1px"></div>`
      + `<div class="box" data-d-component="box"><button type="button" data-d-component="pressable"><div class="box" data-d-component="row"><div class="box"><h3 data-d-component="title">A</h3></div>`
      + `<div class="box"><p data-d-component="text">${CONVERSATION.card}</p></div></div></button></div>`
      + `<div class="code"><span data-message-content-controls=""><button type="button" aria-label="복사"><svg aria-hidden="true"><use href="#copy"></use></svg></button></span>`
      + `<div><span>python</span></div><pre><code data-code-language="python"><span class="k">table</span> = [[] <span class="k">for</span> _ <span class="k">in</span> range(8)]</code></pre></div>`);
  }
  return `<h2 class="w6 title" data-d-component="title">Heading of answer ${answer}</h2>${paragraphs.join('')}`;
}

const STYLE = `
  body { margin: 0; font: 16px/24px sans-serif } p { margin: 0 0 16px } h2, h3 { margin: 0 0 12px }
  .sr-only { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap }
  .pre-wrap { white-space: pre-wrap } .strong-run { font-weight: 600 } .code-run { font-family: ui-monospace, monospace }
  .placeholder { height: 300px } .composer { position: sticky; bottom: 0; background: white; height: 76px }
`;

/** What the page heard of a wheel. Returning from Reader may tell the page that its reader scrolled; it must not scroll the page. */
const WHEELS = `<script>window.wheels = []; addEventListener('wheel', event => window.wheels.push({ x: event.deltaX, y: event.deltaY, trusted: event.isTrusted }), { passive: true });</script>`;

/** The signed-in front end: turns are sections in slots, deep inside a pane that scrolls. The page does not scroll.
 * `unloaded` earlier turns are empty slots that hold a height, as the page keeps the turns far from the view. */
export function signedInConversation(unloaded = 2): string {
  const turn = (number: number, role: 'user' | 'assistant', inner: string) => `<div class="" data-turn-id-container="turn-${number}" data-is-intersecting="true">`
    + `<section class="text-token-text-primary w-full" dir="auto" data-turn-id="turn-${number}" data-turn-id-container="turn-${number}" data-testid="conversation-turn-${number}" data-turn="${role}">`
    + `<h4 class="sr-only select-none">${role === 'user' ? CONVERSATION.you : CONVERSATION.assistant}</h4>`
    + `<div class="text-base my-auto mx-auto"><div data-conversation-screenshot-content="" class="mx-auto"><div class="flex max-w-full flex-col gap-4">${inner}</div>`
    + `<div class="z-0 flex"><div aria-label="${role === 'user' ? '내 메시지 작업' : '응답 작업'}" role="group" tabindex="-1">`
    + `<button type="button" aria-label="메시지 복사" data-testid="copy-turn-action-button"><span><div class="icon"><svg width="20" height="20" aria-hidden="true"><path d="M1 1h2v2H1z"></path></svg></div></span></button>`
    + `${role === 'assistant' ? '<button type="button"><span>Enact option D</span></button>' : ''}</div></div></div></div>`
    + `<span class="sr-only"><br></span></section></div>`;
  const prompt = (text: string) => `<div data-message-author-role="user" data-message-id="m" dir="auto" class="text-message"><div class="flex w-full flex-col"><div class="flex w-fit flex-col">`
    + `<div class="contents w-full"><div class="rounded"><div class="root" data-testid="collapsible-user-message-root"><div data-testid="collapsible-user-message-content">`
    + `<div class="max-w-full min-w-0 pre-wrap">${text}</div></div><button type="button" aria-expanded="false" data-testid="collapsible-user-message-toggle"><span>더 보기</span><span>간단히</span></button>`
    + `</div></div></div></div></div></div>`;
  const answer = (number: number) => `<div class="container" data-streaming-response-group=""><div data-message-id="m" data-message-author-role="assistant" data-model-dil-v2-message=""><div>`
    + `<div data-dil-widget-copy-target="" class="puik-root not-prose not-markdown" data-theme="light"><div aria-hidden="true" class="pointer-events-none">decoration</div>`
    + `<div dir="auto" class="renderer" data-dil-response="">${answerBody(number)}</div></div></div></div></div>`;
  const turns = CONVERSATION.prompts.flatMap((text, index) => [turn(unloaded + index * 2 + 1, 'user', prompt(text)), turn(unloaded + index * 2 + 2, 'assistant', answer(index + 1))]);
  const placeholders = Array.from({ length: unloaded }, (_, index) => `<div class="placeholder" data-turn-id-container="early-${index}" data-is-intersecting="false"></div>`);
  return `<!doctype html><html><head><meta charset="utf-8"><title>${CONVERSATION.title}</title><style>${STYLE}
    html, body { height: 100%; overflow: hidden } .shell { display: flex; height: 100% } nav { width: 180px } main { flex: 1; min-width: 0 }
    .pane { height: 100vh; overflow-y: auto } .thread { max-width: 720px; margin: 0 auto }</style></head>
    <body><div class="shell"><nav><a href="/c/other">Sidebar conversation</a></nav><main><div><div class="pane" data-scroll-root=""><div><div class="thread"><div class="list">
    <div class="fixed"></div><span style="display: none;"></span>${placeholders.join('')}${turns.join('')}</div></div>
    <div class="composer"><form><textarea placeholder="ChatGPT에게 메시지를 쓰세요"></textarea></form><p>Message composer note</p></div></div></div></div></main></div>${WHEELS}</body></html>`;
}

/** What the figures of figureConversation say and how the page draws them. */
export const FIGURES = {
  prompt: 'How did the vote shares change?',
  bars: { title: 'Vote share by year', rows: [['2015', '12.6%', 100], ['2017', '1.8%', 14.2857]] as [string, string, number][], colour: 'rgb(139, 120, 171)', source: 'Source: election results' },
  flow: ['The leader leaves or loses', 'Supporters at the edge drift away', 'Core activists gain weight', 'A smaller, more uniform party'], box: 'rgb(244, 244, 244)',
  cards: [{ title: 'What held', text: 'The core vote stayed.', colour: 'rgb(16, 163, 127)' }, { title: 'What broke', text: 'The edge left.', colour: 'rgb(224, 49, 49)' }],
  chart: { title: 'Support for the policy', keys: [['Alpha', 'rgb(202, 128, 118)'], ['Beta', 'rgb(107, 143, 185)']] as [string, string][], groups: [['Group one', 96, 80], ['Group two', 41, 12]] as [string, number, number][] },
  seats: { title: 'Seats of 120', parts: [[53, 'rgb(202, 128, 118)'], [48, 'rgb(107, 143, 185)'], [19, 'rgb(79, 177, 156)']] as [number, string][] },
  forged: 'A paragraph the page marked as a figure itself.',
};

/**
 * A conversation whose answer holds figures, as ChatGPT's answers of 2026-12 draw them: with boxes, by style
 * alone. A bar chart in a card (name, bar and value on one line; the bar is an element without letters), a
 * diagram of boxes and arrows with centred text, two cards side by side with a coloured icon beside each
 * title, a chart outside any frame with a legend of coloured dots, and one bar of segments as wide as their
 * shares. The styles come from classes, as on the site. One paragraph carries Reader's own marks, written
 * by the page: Reader must not take them.
 */
export function figureConversation(): string {
  const text = (index: number) => `<p class="text" data-d-component="text" data-marker="1-${index}">${paragraphText(1, index)}</p>`;
  const bars = `<div class="card" data-figure="bars"><h3 class="card-title" data-d-component="title">${FIGURES.bars.title}</h3>`
    + FIGURES.bars.rows.map(([name, value], index) => `<div class="bar-row"><div class="bar-name"><p class="plain">${name}</p></div>`
      + `<div class="bar-track"><div class="bar-fill fill-${index}"></div></div><div class="bar-value"><p class="plain">${value}</p></div></div>`).join('')
    + `<p class="plain source">${FIGURES.bars.source} <span role="button" tabindex="0" class="chip"><span>Example Library</span></span></p></div>`;
  const flow = `<div class="card" data-figure="flow">` + FIGURES.flow.map((step, index, all) => `<div class="flow-box${index === 0 ? ' strong' : ''}${index === all.length - 1 ? ' strong last' : ''}"><p class="plain">${step}</p></div>`)
    .join(`<div class="flow-arrow" aria-hidden="true"><p class="plain">↓</p></div>`) + `</div>`;
  const cards = `<div class="verdicts" data-figure="cards">` + FIGURES.cards.map(card => `<div class="verdict"><div class="verdict-head">`
    + `<svg class="icon" viewBox="0 0 20 20" fill="none" stroke="${card.colour}" stroke-width="2" aria-hidden="true"><circle cx="10" cy="10" r="8"></circle><path d="M6 10l3 3 5-6"></path></svg>`
    + `<p class="plain">${card.title}</p></div><p class="plain">${card.text}</p></div>`).join('') + `</div>`;
  const chart = `<div class="chart" data-figure="chart"><p class="plain chart-title">${FIGURES.chart.title}</p><div class="legend">`
    + FIGURES.chart.keys.map(([name], index) => `<span class="key"><span class="dot series-${index}"></span>${name}</span>`).join('') + `</div>`
    + FIGURES.chart.groups.map(([name, ...shares], group) => `<div class="group"><p class="plain">${name}</p>`
      + shares.map((share, index) => `<div class="pair"><div class="track"><div class="fill series-${index} share-${group}-${index}"></div></div><span class="share">${share}%</span></div>`).join('') + `</div>`).join('') + `</div>`;
  const seats = `<div class="card" data-figure="seats"><h3 class="card-title" data-d-component="title">${FIGURES.seats.title}</h3><div class="segments">`
    + FIGURES.seats.parts.map(([count], index) => `<div class="segment part-${index}"><p class="plain">${count}</p></div>`).join('') + `</div></div>`;
  const body = `<h2 class="title" data-d-component="title">Heading of the answer</h2>${text(0)}${text(1)}${bars}${text(2)}${text(3)}${flow}${text(4)}${text(5)}${cards}${text(6)}${text(7)}${chart}${text(8)}${text(9)}${seats}`
    + `<p class="text" data-setdown-figure="rgb(255, 0, 0)" data-setdown-style="position:absolute;background-color:rgb(255, 0, 0);font-size:3em">${FIGURES.forged}</p>`
    + Array.from({ length: 14 }, (_, index) => text(10 + index)).join('');
  const turn = (number: number, role: 'user' | 'assistant', inner: string) => `<section data-testid="conversation-turn-${number}" data-turn="${role}">`
    + `<h4 class="sr-only">${role === 'user' ? CONVERSATION.you : CONVERSATION.assistant}</h4><div data-message-author-role="${role}">${inner}</div></section>`;
  const share = (group: number, index: number) => `.share-${group}-${index} { width: ${FIGURES.chart.groups[group][index + 1]}% }`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${CONVERSATION.title}</title><style>${STYLE}
    * { box-sizing: border-box } html, body { height: 100%; overflow: hidden } main { height: 100% } .pane { height: 100vh; overflow-y: auto; background: rgb(255, 255, 255) }
    .thread { max-width: 720px; margin: 0 auto; padding: 0 16px; color: rgb(13, 13, 13) } .bubble { background: rgb(244, 244, 244); border-radius: 18px; padding: 10px 16px; width: fit-content; margin: 16px 0 16px auto }
    .plain { margin: 0 } .card { display: flex; flex-direction: column; gap: 8px; border: 1px solid rgba(13, 13, 13, 0.1); border-radius: 20px; padding: 16px 24px; margin: 0 0 16px }
    .card-title { font-size: 18px; font-weight: 600; margin: 0 } .bar-row { display: flex; align-items: center; gap: 12px } .bar-name { width: 64px; color: rgb(93, 93, 93) }
    .bar-track { flex: 1; height: 40px } .bar-fill { height: 100%; border-radius: 8px; background: ${FIGURES.bars.colour} }
    ${FIGURES.bars.rows.map(([, , width], index) => `.fill-${index} { width: ${width}% }`).join(' ')}
    .bar-value { width: 80px; text-align: right; font-weight: 600 } .source { color: rgb(93, 93, 93); font-size: 14px } .chip { background: rgb(244, 244, 244); border-radius: 999px; padding: 0 8px; font-size: 11px }
    .flow-box { background: ${FIGURES.box}; border-radius: 12px; padding: 16px; text-align: center } .flow-box.strong { font-weight: 700 }
    .flow-box.last { background: rgb(255, 255, 255); border: 1px solid rgba(13, 13, 13, 0.15) } .flow-arrow { text-align: center; color: rgb(93, 93, 93) }
    .verdicts { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin: 0 0 16px } .verdict { border: 1px solid rgba(13, 13, 13, 0.1); border-radius: 16px; padding: 16px }
    .verdict-head { display: flex; align-items: center; gap: 8px; font-weight: 600 } .icon { width: 20px; height: 20px; flex: none }
    .chart { margin: 0 0 16px } .chart-title { font-weight: 600 } .legend { display: flex; gap: 16px; margin: 4px 0 8px } .key { display: inline-flex; align-items: center; gap: 6px; font-size: 14px }
    .dot { width: 10px; height: 10px; border-radius: 50% } ${FIGURES.chart.keys.map(([, colour], index) => `.series-${index} { background: ${colour} }`).join(' ')}
    .group { margin: 0 0 12px } .pair { display: flex; align-items: center; gap: 8px; margin: 4px 0 } .track { flex: 1; height: 14px; border-radius: 7px; background: rgb(236, 236, 236); overflow: hidden }
    .fill { height: 100%; border-radius: 7px } ${[0, 1].flatMap(group => [0, 1].map(index => share(group, index))).join(' ')} .share { width: 48px; text-align: right; font-weight: 600 }
    .segments { display: flex; gap: 4px } .segment { height: 38px; border-radius: 6px; display: flex; flex-direction: column; justify-content: center; align-items: center; color: rgb(255, 255, 255); font-weight: 700 }
    ${FIGURES.seats.parts.map(([count, colour], index) => `.part-${index} { width: ${count / 1.2}%; background: ${colour} }`).join(' ')}
    </style></head><body><main><div class="pane"><div class="thread">${turn(1, 'user', `<div class="bubble"><div class="pre-wrap">${FIGURES.prompt}</div></div>`)}${turn(2, 'assistant', `<div class="markdown">${body}</div>`)}</div></div></main>${WHEELS}</body></html>`;
}

/** What the signed-in front end of 2026-12 shows besides the conversation: a note above each answer, and a heading of the page's own. */
export const EXCHANGES = { thought: 'Thought briefly', stray: 'Composer' };

/**
 * The signed-in front end as a reader's own page had it on 2026-12-02 (its structure, from the reader's log:
 * tags, attribute names and sizes). None of the earlier names. Each question stands with its answer in an
 * element of their own (`data-virtualized-turn`), and the page draws only the exchanges near the window.
 * A message's wrapper has no box of its own (`display: contents`). The speaker headings are hidden from the
 * eye; between a question and its answer stands a note about the model's thinking, and the page hides one
 * more heading of its own near the box to type in.
 */
export function exchangeConversation(): string {
  const heading = (role: 'user' | 'assistant') => `<h4 class="sr-only m-0 select-none print" data-conversation-role="${role}"${role === 'assistant' ? ' tabindex="-1"' : ''}>`
    + `${role === 'user' ? CONVERSATION.you : CONVERSATION.assistant}</h4>`;
  const exchange = (number: number) => `<div data-virtualized-turn=""><div data-turn-key="k${number}"><div data-content-search-turn-key="k${number}"><div class="relative flex-col"><div class="group flex-col" data-talvt-turn-state="">`
    + `<div class="flex-col gap-3" data-spacing="">`
    + `<div class="wrap"><div class="row-end">${heading('user')}<div class="bubble"><div class="pre-wrap">${CONVERSATION.prompts[number - 1]}</div></div></div></div>`
    + `<div class="wrap"><div><button type="button"><span>${EXCHANGES.thought}</span></button></div></div>`
    + `<div class="wrap"><div data-content-search-unit-key="u${number}" data-chatgpt-assistant-response="">${heading('assistant')}<div data-response-body=""><div class="group flex-col" data-chatgpt-selection-message-id="m${number}">`
    + `<div dir="auto" data-markdown-text-style=""><div class="my-4" data-dil-source-message-id="m${number}" data-markdown-copy=""><div class="inset"><div aria-hidden="true" class="pointer-events-none">decoration</div>`
    + `<div class="relative" data-theme="light"><div dir="auto" class="flex-col" data-dil-response="" data-dil-message-id="m${number}">${answerBody(number)}</div></div></div></div></div></div></div></div></div>`
    + `</div><div class="actions"><button type="button" aria-label="메시지 복사"><svg width="20" height="20" aria-hidden="true"><path d="M1 1h2v2H1z"></path></svg></button><button type="button"><span>Enact option D</span></button></div>`
    + `</div></div></div></div></div>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${CONVERSATION.title}</title><style>${STYLE}
    html, body { height: 100%; overflow: hidden } .shell { display: flex; height: 100% } nav { width: 180px } main { flex: 1; min-width: 0; position: relative }
    .pane { height: 100vh; overflow-y: auto } .thread { max-width: 720px; margin: 0 auto } .wrap, .contents { display: contents } .flex-col { display: flex; flex-direction: column } .gap-3 { gap: 12px }
    .row-end { display: flex; justify-content: flex-end } .bubble { background: #eee; border-radius: 18px; padding: 8px 14px; max-width: 70% }</style></head>
    <body><div class="shell"><nav><a href="/c/other">Sidebar conversation</a></nav><main data-app-shell-main-surface=""><div><div class="pane" role="region"><div class="thread"><div class="flex-col" data-rail-chat-transcript="">
    <div>Top note</div><span hidden=""></span><div class="contents"><div class="relative"><div class="flex-col">${[1, 2, 3].map(exchange).join('')}</div></div></div><div aria-hidden="true"></div></div>
    <div class="composer"><div><span>Tools</span><h4 class="sr-only m-0 select-none" tabindex="-1">${EXCHANGES.stray}</h4><form><div contenteditable="true" data-placeholder="ChatGPT에게 메시지를 쓰세요"></div></form></div><p>Message composer note</p></div>
    </div></div></div></main></div>${WHEELS}</body></html>`;
}

/** The speaker labels a signed-in session showed on 2026-12-01, in markup that Reader's selectors did not match. */
export const UNNAMED = { you: '내가 한 말:', assistant: 'ChatGPT 답변:' };

/**
 * A front end whose names this code has not seen: the signed-in structure without the attributes that name a
 * turn, and with other speaker labels. What is left is what every front end has: a heading before each turn
 * that only a screen reader gets, and the message's author inside it.
 */
export function unnamedConversation(): string {
  return signedInConversation(0).replace(/ data-testid="conversation-turn-\d+"/g, '').replace(/ data-turn="[a-z]+"/g, '').replace(/ data-turn-id(?:-container)?="[^"]*"/g, '')
    .replaceAll(CONVERSATION.you, UNNAMED.you).replaceAll(CONVERSATION.assistant, UNNAMED.assistant);
}

/** The signed-out front end: turns are list items, the page itself scrolls, and the speaker heading has only an
 * aria-label. The page keeps itself at its last message until real wheel input arrives, and undoes any place a
 * script sets in the meantime. */
export function signedOutConversation(): string {
  const turn = (id: string, role: 'user' | 'assistant', inner: string) => `<!--[f0--><li class="x1 x2" data-message-role="${role}" id="${id}"${role === 'assistant' ? ' data-assistant-content-started="" data-message-complete=""' : ''}>`
    + `<!--comp--><!--if--><h4 class="x3" data-message-attribution="" aria-label="${role === 'user' ? CONVERSATION.you : CONVERSATION.assistant}"></h4><!--/if-->${inner}<!--/comp--></li>`;
  const prompt = (text: string) => `<div class="x4" data-submit-message-animation-target=""><div class="x5"><div data-octane-hydrate-id=":a:"><!--hydrate--><div class="x6" data-user-message-bubble="">`
    + `<p class="x7 pre-wrap" data-user-message-copy="">${text}</p></div><!--/hydrate--></div></div><div data-octane-hydrate-id=":b:"><div data-user-message-actions="" data-message-actions="" role="group">`
    + `<button data-w-component="button" aria-label="복사"><svg aria-hidden="true"><use href="#copy"></use></svg></button><span aria-live="polite" aria-atomic="true" role="status"></span></div></div></div>`;
  const answer = (number: number) => `<div class="x8"><span aria-hidden="true" data-assistant-placeholder-slot="" hidden=""><span><span>thinking</span></span></span><div><div>`
    + `<div data-assistant-markdown="" data-assistant-markdown-root=""><div aria-busy="false"><div><section aria-label="DIL content" dir="auto">${answerBody(number)}</section></div></div></div></div></div></div>`
    + `<div aria-label="응답 작업" data-assistant-message-actions="" data-message-actions="" role="group"><button type="button" aria-label="응답 복사"><svg aria-hidden="true"><use href="#copy"></use></svg></button>`
    + `<span aria-live="polite" role="status"></span></div>${number === 2 ? `<div data-conversation-inline-beacon-slot=""><section data-beacon-id="no_auth_login_upsell_banner" data-beacon-design="card">`
    + `<p data-beacon-primary-info-text="">도움을 받으려면 로그인하세요.</p><div data-beacon-actions=""><button data-beacon-action=""><span data-button-content=""><span>로그인</span></span></button></div></section></div>` : ''}`;
  const turns = CONVERSATION.prompts.flatMap((text, index) => [turn(`user-${index + 1}`, 'user', prompt(text)), turn(`assistant-${index + 1}`, 'assistant', answer(index + 1))]);
  return `<!doctype html><html><head><meta charset="utf-8"><title>${CONVERSATION.title}</title><style>${STYLE}
    aside { position: fixed; left: 0; top: 0; width: 180px } main { margin-left: 200px; max-width: 720px } ol { list-style: none; margin: 0; padding: 0 }</style></head>
    <body><div id="web-mobile-root"><div data-testid="ds-document-layout" dir="ltr"><aside role="complementary"><a href="/">Sidebar conversation</a></aside>
    <main data-slot="conversation"><div><section aria-label="대화" data-web-mobile-conversation="" data-conversation-id="fixture"><div data-mobile-thread=""><div data-mobile-thread-content=""><div data-octane-server-owned-transcript=""><div><div data-octane-hydrate-id=":t:">
    <ol class="x9" aria-label="대화" data-conversation-transcript=""><!--[-->${turns.join('')}<!--]--></ol></div></div></div>
    <div data-thread-bottom-anchor=""></div></div></div></section><div class="composer"><form><textarea id="mobile-composer-prompt" placeholder="ChatGPT에게 물어보세요"></textarea></form><p>Message composer note</p></div></div></main></div></div>
    ${WHEELS}<script>
      // Stay at the last message until the reader turns the wheel; a place set by script is undone.
      (() => {
        let touched = false, timer = 0;
        const end = () => scrollTo(0, document.documentElement.scrollHeight);
        addEventListener('wheel', event => { if (event.isTrusted) touched = true; }, { passive: true });
        addEventListener('scroll', () => { if (touched) return; clearTimeout(timer); timer = setTimeout(() => { if (!touched) end(); }, 250); });
        end();
      })();
    </script></body></html>`;
}

/**
 * A front end of which nothing is known: no attribute names a turn or its speaker, and no heading says who
 * speaks. Only the text is left, and the conversation ChatGPT stores (`storedConversation`).
 */
export function anonymousConversation(frontEnd: 'signed-in' | 'signed-out', unloaded = 0): string {
  if (frontEnd === 'signed-out') {
    return signedOutConversation().replace(/ data-message-role="[a-z]+"/g, '').replace(' data-conversation-transcript=""', '')
      .replace(/<h4 class="x3" data-message-attribution="" aria-label="[^"]*"><\/h4>/g, '');
  }
  return signedInConversation(unloaded).replace(/ data-testid="conversation-turn-\d+"/g, '').replace(/ data-turn="[a-z]+"/g, '').replace(/ data-turn-id(?:-container)?="[^"]*"/g, '')
    .replace(/ data-message-author-role="[a-z]+"/g, '').replace(/<h4 class="sr-only select-none">[^<]*<\/h4>/g, '');
}

/** The Markdown ChatGPT stores for an answer of the fixture. */
export function answerMarkdown(answer: number): string {
  const paragraphs = Array.from({ length: CONVERSATION.lengths[answer - 1] }, (_, index) => paragraphText(answer, index));
  if (answer === 1) {
    paragraphs.splice(1, 0, `The **${CONVERSATION.bold}** decides when to grow, and \`resize()\` does it.`);
    paragraphs.splice(4, 0, '---', `### A\n\n${CONVERSATION.card}`, `\`\`\`python\n${CONVERSATION.code}\n\`\`\``);
  }
  return `## Heading of answer ${answer}\n\n${paragraphs.join('\n\n')}`;
}

/** What an answer of the stored conversation names as its source. */
export const SOURCE = { title: 'Hash table', url: 'https://example.org/hash-table', attribution: 'Example' };

/**
 * The fixture's conversation as ChatGPT stores it: a tree of records in which the messages a reader sees
 * are the smaller part. Around them: a hidden system record, an answer the reader had regenerated (off the
 * shown branch), what the assistant says to a tool and the tool's reply, thoughts, a preamble shown only
 * while thinking. The first answer is an interactive document with its Markdown beside it and a source
 * marker in the text; the second was continued and is two records. `earlier` exchanges precede the fixture's.
 */
export function storedConversation(prompts: readonly string[] = CONVERSATION.prompts, earlier = 0): unknown {
  type Stored = { id: string; message: unknown; parent: string | null; children: string[] };
  const mapping: Record<string, Stored> = { root: { id: 'root', message: null, parent: null, children: [] } };
  let last = 'root';
  const add = (id: string, role: string, content: object, extra: object = {}) => {
    mapping[id] = { id, parent: last, children: [], message: { id, author: { role }, recipient: 'all', channel: role === 'assistant' ? 'final' : null, content, metadata: {}, ...extra } };
    mapping[last].children.push(id); last = id;
  };
  const text = (value: string) => ({ content_type: 'text', parts: [value] });
  add('system', 'system', text(''), { metadata: { is_visually_hidden_from_conversation: true } });
  for (let index = 0; index < earlier; index++) {
    add(`early-user-${index}`, 'user', text(`Earlier question ${index}, which the page has not loaded.`));
    add(`early-assistant-${index}`, 'assistant', text(`Earlier answer ${index}: the page keeps only the turns near the view, and this one is far above it.`));
  }
  prompts.forEach((prompt, index) => {
    const answer = index + 1, markdown = answerMarkdown(answer);
    add(`user-${answer}`, 'user', text(prompt));
    if (answer === 1) { const fork = last; add('abandoned', 'assistant', text('An abandoned answer that the reader had regenerated.')); last = fork; }
    add(`context-${answer}`, 'assistant', { content_type: 'model_editable_context', model_set_context: '' });
    add(`search-${answer}`, 'assistant', text('search("hash tables")'), { recipient: 'web.run', channel: 'commentary' });
    add(`tool-${answer}`, 'tool', text('Search results the reader never sees.'));
    add(`thoughts-${answer}`, 'assistant', { content_type: 'thoughts', thoughts: [{ summary: 'Thinking', content: 'A thought the reader never sees.' }] });
    add(`preamble-${answer}`, 'assistant', text('Looking this up.'), { metadata: { is_thinking_preamble_message: true } });
    if (answer === 1) {
      const marked = markdown.replace('\n\n---', ' \uE200cite\uE202turn0search1\uE202turn0news2\uE201\n\n---');
      add('assistant-1', 'assistant', text('<box><Title>Heading</Title>{DIL.useState(0)}</box>'), { metadata: { model_dil_v2: { code: 'x', fallbackMarkdown: marked },
        content_references: [{ type: 'hidden', matched_text: '' }, { type: 'sources_footnote', matched_text: ' ', sources: [SOURCE, SOURCE] }] } });
    } else if (answer === 2) {
      const cut = markdown.indexOf('buckets', 400);
      add('assistant-2a', 'assistant', text(markdown.slice(0, cut)));
      add('assistant-2b', 'assistant', text(markdown.slice(cut)));
    } else add(`assistant-${answer}`, 'assistant', text(markdown));
  });
  return { title: CONVERSATION.title, mapping, current_node: last };
}
