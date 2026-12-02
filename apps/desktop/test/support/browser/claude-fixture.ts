import { answerMarkdown, CONVERSATION, paragraphText } from './conversation-fixture';

/**
 * A Claude conversation page (claude.ai), for web Reader. Shared by core/browser/conversation-reader.test.ts,
 * core/browser/conversation-data.test.ts and e2e/browser/reader.spec.ts.
 *
 * Not reduced from a real page: a reader's own conversation needs their session, which no test opens, and a
 * shared link asked an empty profile to sign in (2026-12-02). It is put together from what public code reads:
 * the names of a question's text and an answer's body (kepano/defuddle, src/extractors/claude.ts at 1cac0b0),
 * and the conversation the site stores (agarwalvishal/claude-chat-exporter at 3cc9afc,
 * agoramachina/claude-exporter at d5adf03, daymade/claude-code-skills read-claude-web-conversation at
 * 286f8a5). Everything else is only what Reader has to cope with on any such page: a pane that scrolls
 * inside a page that does not, a turn's controls and what was attached to a question beside the named
 * element, a note about the model's thinking inside an answer, a box to type in, a notice under the last turn.
 *
 * The conversation is conversation-fixture's: three exchanges, the second answer the longest.
 */
export const CLAUDE = {
  title: `${CONVERSATION.title} - Claude`,
  thought: 'Thought for 4 seconds',
  file: 'notes.pdf',
  notice: 'Claude can make mistakes. Please double-check responses.',
  /** Controls and parts of the page that are no part of the conversation. */
  noise: ['Sidebar conversation', 'Message composer note', 'Share', 'Retry', 'Edit message'],
};

/** An answer as Markdown drawn with its own elements: Claude's answers have headings, emphasis and code as such. */
function answerBody(answer: number): string {
  const paragraphs = Array.from({ length: CONVERSATION.lengths[answer - 1] }, (_, index) =>
    `<p class="whitespace-normal break-words" data-marker="${answer}-${index}">${paragraphText(answer, index)}</p>`);
  if (answer === 1) {
    paragraphs.splice(1, 0, `<p class="whitespace-normal break-words">The <strong>${CONVERSATION.bold}</strong> decides when to grow, and <code class="inline">resize()</code> does it.</p>`);
    paragraphs.splice(4, 0, `<hr class="border-border-300 my-2">`
      + `<h3 class="text-lg font-bold">A</h3><p class="whitespace-normal break-words">${CONVERSATION.card}</p>`
      + `<div class="relative group/copy rounded-lg"><div class="sticky"><button type="button" aria-label="Copy"><svg width="16" height="16" aria-hidden="true"><path d="M1 1h2v2H1z"></path></svg></button></div>`
      + `<div class="text-xs">python</div><pre class="code-block__code"><code class="language-python"><span class="token">table</span> = [[] <span class="token">for</span> _ <span class="token">in</span> range(8)]</code></pre></div>`);
  }
  return `<h2 class="text-xl font-bold">Heading of answer ${answer}</h2>${paragraphs.join('')}`;
}

const STYLE = `
  html, body { height: 100%; overflow: hidden } body { margin: 0; font: 16px/24px sans-serif } p { margin: 0 0 16px } h2, h3 { margin: 0 0 12px }
  .app { display: flex; height: 100% } nav { width: 180px } .main { flex: 1; min-width: 0; display: flex; flex-direction: column }
  header { height: 48px; flex: none } .pane { flex: 1; min-height: 0; overflow-y: auto } .thread { max-width: 720px; margin: 0 auto; display: flex; flex-direction: column; gap: 12px }
  .bubble { display: inline-flex; flex-direction: column; gap: 8px; background: #eee; border-radius: 12px; padding: 10px; max-width: 75ch } .pre-wrap { white-space: pre-wrap }
  .file { border: 1px solid #ccc; border-radius: 8px; padding: 6px 10px; width: 120px } .composer { position: sticky; bottom: 0; background: white; height: 96px }
`;

/** What the page heard of a wheel. Returning from Reader may tell the page that its reader scrolled; it must not scroll the page. */
const WHEELS = `<script>window.wheels = []; addEventListener('wheel', event => window.wheels.push({ x: event.deltaX, y: event.deltaY, trusted: event.isTrusted }), { passive: true });</script>`;

/**
 * The page. `names` are the page's names for what a turn says: 'response' as defuddle reads them today,
 * 'message' the answer's earlier class, 'none' a page whose names this code has not seen, where only the
 * text is left and the conversation the site stores (`storedClaudeConversation`).
 */
export function claudeConversation(names: 'response' | 'message' | 'none' = 'response', lang = 'en'): string {
  const said = names === 'none' ? '' : ' data-testid="user-message"', body = names === 'none' ? 'font-body' : names === 'message' ? 'font-claude-message' : 'font-claude-response';
  const question = (number: number) => `<div data-test-render-count="1"><div class="mb-1 mt-1"><div class="group relative bubble">`
    + `${number === 1 ? `<div class="files"><div class="file"><div class="file-name">${CLAUDE.file}</div></div></div>` : ''}`
    + `<div${said} class="font-user-message grid grid-cols-1 gap-2"><p class="whitespace-pre-wrap break-words pre-wrap">${CONVERSATION.prompts[number - 1]}</p></div>`
    + `<div class="absolute controls"><button type="button" aria-label="Edit message"><svg width="16" height="16" aria-hidden="true"><path d="M1 1h2v2H1z"></path></svg></button></div>`
    + `</div></div></div>`;
  const answer = (number: number) => `<div data-test-render-count="1"><div data-is-streaming="false" class="group relative pb-3">`
    + `<div class="${body} relative leading-relaxed"><div class="thinking"><button type="button" aria-expanded="false"><span>${CLAUDE.thought}</span></button></div>`
    + `<div><div class="grid-cols-1 grid gap-2 standard-markdown">${answerBody(number)}</div></div></div>`
    + `<div class="absolute actions"><button type="button" aria-label="Copy"><svg width="16" height="16" aria-hidden="true"><path d="M1 1h2v2H1z"></path></svg></button>`
    + `<button type="button"><span>Retry</span></button></div></div></div>`;
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>${CLAUDE.title}</title><style>${STYLE}</style></head>
    <body><div class="app"><nav><a href="/chat/other">Sidebar conversation</a></nav><div class="main"><header><button type="button"><span>${CONVERSATION.title}</span></button><button type="button">Share</button></header>
    <div class="pane"><div class="thread">${[1, 2, 3].map(number => question(number) + answer(number)).join('')}<div class="notice"><a href="https://support.example/claude">${CLAUDE.notice}</a></div></div>
    <div class="composer"><fieldset><div contenteditable="true" class="ProseMirror" data-placeholder="Reply to Claude"><p><br></p></div><button type="button" aria-label="Send message"></button></fieldset><p>Message composer note</p></div>
    </div></div></div>${WHEELS}</body></html>`;
}

/**
 * The fixture's conversation as Claude stores a reader's own (`/api/organizations/{org}/chat_conversations/{id}
 * ?tree=True&rendering_mode=messages&render_all_tools=true`, the shape the three exporters read): a list of
 * messages that name their parents, of which the branch shown ends at `current_leaf_message_uuid`. A message's
 * own `text` is empty in this rendering; what it says is its `text` blocks, between thoughts and a tool's work.
 * The first answer had been regenerated: the abandoned one is off the branch. `shared` is a shared
 * conversation's snapshot (`/api/chat_snapshots/{id}`): the branch alone, in order, and no leaf.
 */
export function storedClaudeConversation(prompts: readonly string[] = CONVERSATION.prompts, shared = false): unknown {
  type Said = { uuid: string; parent_message_uuid: string; sender: 'human' | 'assistant'; index: number; text: string; content: object[]; files: object[]; attachments: object[] };
  const messages: Said[] = [];
  let last = '00000000-0000-4000-8000-000000000000';
  const add = (uuid: string, sender: Said['sender'], content: object[], parent = last) => {
    messages.push({ uuid, parent_message_uuid: parent, sender, index: messages.length, text: '', content, files: [], attachments: [] });
    return uuid;
  };
  const text = (value: string) => ({ type: 'text', text: value });
  prompts.forEach((prompt, index) => {
    const answer = index + 1, markdown = answerMarkdown(answer);
    last = add(`human-${answer}`, 'human', [text(prompt)]);
    if (answer === 1 && !shared) add('abandoned', 'assistant', [text('An abandoned answer that the reader had regenerated.')]);
    const thought = { type: 'thinking', thinking: 'A thought the reader never sees.', summaries: [{ summary: 'Thinking' }] };
    if (answer === 2) {
      // What the assistant says before and after a tool's work is two blocks of one message.
      const cut = markdown.indexOf('\n\n', 400);
      last = add('assistant-2', 'assistant', [thought, text(markdown.slice(0, cut)), { type: 'tool_use', name: 'web_search', input: { query: 'search("hash tables")' } },
        { type: 'tool_result', name: 'web_search', content: [{ type: 'knowledge', title: 'Hash table', url: 'https://example.org/hash-table', text: 'Search results the reader never sees.' }] },
        text(markdown.slice(cut + 2))]);
    } else last = add(`assistant-${answer}`, 'assistant', [thought, text(markdown)]);
  });
  return shared ? { uuid: 'snapshot', name: null, snapshot_name: CONVERSATION.title, conversation_uuid: 'conversation', chat_messages: messages }
    : { uuid: 'conversation', name: CONVERSATION.title, current_leaf_message_uuid: last, chat_messages: messages };
}
