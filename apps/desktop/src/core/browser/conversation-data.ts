/**
 * A conversation as the site itself holds it (ChatGPT, Claude), asked of the page's own server.
 *
 * Reader takes a conversation's markup from what the page has drawn (conversation-reader.ts): tables,
 * formulas, charts and cards are markup, and the text ChatGPT stores is Markdown with markers. But which
 * element is a turn is a guess from names ChatGPT changes, and a turn the page draws in a way a copy
 * cannot read comes out as a heading alone. The stored conversation is the measure for both: its messages
 * say what the turns are whatever the markup is called, and give the text of a turn that has none.
 *
 * It is asked for only then (a conversation runs to megabytes): when no turn is found by name or by
 * heading, or when a turn Reader shows has no body. And it is asked for ahead of Reader's key, once the
 * page stands still: at the key Reader takes what the page already holds and does not wait for the site.
 *
 * How the conversation is fetched and which of its records are messages a reader sees follow
 * pionxzh/chatgpt-exporter (MIT, © pionxzh; src/api.ts, src/page.ts, src/utils/citations.ts at 8104dec).
 *
 * Claude (claude.ai, since 2026-12-02) is read the same way. Its page draws only the turns near the window
 * of a long conversation too, and its names change as often. How its conversation is fetched and read
 * follows agarwalvishal/claude-chat-exporter (MIT, © Vishal Agarwal; claude-chat-exporter.js at 3cc9afc) and
 * agoramachina/claude-exporter (MIT, © agoramachina; chrome/content.js and chrome/utils.js at d5adf03): the
 * organisation from the `lastActiveOrg` cookie or the list of organisations, the conversation as a tree of
 * `chat_messages`, the branch shown from `current_leaf_message_uuid`, and of a message its `text` blocks.
 *
 * The functions are self-contained, also serialized into the remote main frame, so they name no module
 * binding (see namu-reader.ts). The page's document is never changed.
 */
/** `sources` is the list of sources an answer names, as Markdown; the page shows them as labels inside the text. */
export type ConversationMessage = { role: 'user' | 'assistant'; text: string; sources: string };

/**
 * The conversation this page shows, or null: a shared one from the data the page was served with or the
 * share API, the reader's own from the conversation API with the session's token (ChatGPT) or the session
 * itself (Claude). Every request goes to the page's own origin. One answer is kept per page state, so
 * entering Reader twice asks once, and two callers at the same time share one request.
 *
 * `kept` never asks the site: the answer is the conversation the page already holds, or null. Reader's key
 * asks this way first. Until 2026-12-02 it asked the site at once and waited: the first press on a page
 * whose markup does not say what its turns are took 1.2 seconds on a shared conversation, 1.07 of them this
 * request, and 2.2 to 4 seconds on a reader's own conversation (three presses, from the reader's log); a
 * later press took 0.08. The page is asked ahead of the key instead (prepareConversation in
 * main/browser/browser-reader.ts).
 *
 * Without `kept` the site is asked, but not twice for one state of the page, and not again within
 * RECENT milliseconds of an answer: whoever asks is told what the page holds. A reader's own page changes
 * its text as it scrolls (it draws only the turns near the window), so the page's text alone does not say
 * that the conversation is older than the page.
 *
 * `within` is the part of the page the conversation stands in (conversationScope); a page's first `main`
 * may be another part of it.
 */
export async function loadConversation(within?: Element | null, kept?: boolean): Promise<unknown> {
  const claude = location.hostname === 'claude.ai';
  const match = location.pathname.match(claude ? /^\/(?:(share)|chat)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
    : /^\/(?:(share)(?:\/[a-z]+)?|c|g\/[a-z0-9-]+\/c)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  if (!match || /\/continue$/.test(location.pathname)) return null;
  const shared = !!match[1], id = match[2];
  const whole = (value: unknown): unknown => {
    if (claude) return Array.isArray((value as { chat_messages?: unknown } | null)?.chat_messages) ? value : null;
    const mapping = (value as { mapping?: unknown } | null)?.mapping;
    return mapping && typeof mapping === 'object' ? value : null;
  };
  // A new answer makes the page longer: the kept conversation is then older than the page. What its reader
  // is typing is not the conversation.
  const part = within ?? document.querySelector('main, [role="main"]') ?? document.body;
  let letters = part?.textContent?.length ?? 0;
  part?.querySelectorAll('[contenteditable]:not([contenteditable="false"]), textarea').forEach(box => { letters -= box.textContent?.length ?? 0; });
  const state = `${id}:${letters}`;
  type Kept = { id: string; state: string; data: unknown; at: number; pending?: Promise<unknown> };
  const store = window as unknown as Record<symbol, Kept | undefined>, slot = Symbol.for('setdown.conversation');
  const before = store[slot]?.id === id ? store[slot] : undefined;
  // A conversation that could not be read is not asked for again at every press: a minute later, or once the page has changed.
  if (before?.state === state && (before.data || Date.now() - before.at < 60_000)) return before.data;
  const RECENT = 20_000;
  if (before?.data && !before.pending && (kept || Date.now() - before.at < RECENT)) return before.data;
  if (shared && !claude) {
    const routes = (window as unknown as { __reactRouterContext?: { state?: { loaderData?: Record<string, { serverResponse?: { data?: unknown } } | null> } } }).__reactRouterContext?.state?.loaderData;
    for (const key of Object.keys(routes ?? {})) {
      const served = whole(routes![key]?.serverResponse?.data);
      if (served) { store[slot] = { id, state, data: served, at: Date.now() }; return served; }
    }
  }
  // Claude: the session is the page's own cookie. A shared conversation is a snapshot anyone with the link is
  // served; a reader's own belongs to an organisation, named by a cookie or first in the session's list.
  const askedClaude = async (): Promise<unknown> => {
    const read = async (path: string): Promise<unknown> => {
      try {
        const response = await fetch(path, { credentials: 'include', headers: { Accept: 'application/json' } });
        return response.ok ? await response.json() : null;
      } catch { return null; }
    };
    const options = 'rendering_mode=messages&render_all_tools=true';
    if (shared) return whole(await read(`/api/chat_snapshots/${id}?${options}`));
    let organisation = document.cookie.match(/(?:^|;)\s*lastActiveOrg\s*=\s*([0-9a-f-]{36})/i)?.[1];
    if (!organisation) {
      const listed = await read('/api/organizations') as { uuid?: unknown; capabilities?: unknown }[] | null;
      const list = Array.isArray(listed) ? listed.filter(one => typeof one?.uuid === 'string') : [];
      organisation = (list.find(one => Array.isArray(one.capabilities) && one.capabilities.includes('chat')) ?? list[0])?.uuid as string | undefined;
    }
    return organisation ? whole(await read(`/api/organizations/${organisation}/chat_conversations/${id}?tree=True&${options}`)) : null;
  };
  const asked = async (): Promise<unknown> => {
    if (claude) return askedClaude();
    const headers: Record<string, string> = {};
    try {
      const session = await (await fetch('/api/auth/session')).json() as { accessToken?: unknown } | null;
      if (typeof session?.accessToken === 'string' && session.accessToken) headers.Authorization = headers['X-Authorization'] = `Bearer ${session.accessToken}`;
    } catch { /* signed out */ }
    if (!headers.Authorization && !shared) return null;
    // A workspace's conversations are served to the workspace's account, named by a cookie.
    const workspace = document.cookie.match(/(?:^|;)\s*_account\s*=\s*([^;]+)/)?.[1];
    if (workspace && headers.Authorization) try {
      const check = await (await fetch('/backend-api/accounts/check/v4-2023-04-27', { headers })).json() as { accounts?: Record<string, { account?: { account_id?: unknown } }> };
      const account = check.accounts?.[workspace]?.account?.account_id;
      if (typeof account === 'string') headers['Chatgpt-Account-Id'] = account;
    } catch { /* a personal account */ }
    try {
      const response = await fetch(`/backend-api/${shared ? 'share' : 'conversation'}/${id}`, { headers });
      return response.ok ? whole(await response.json()) : null;
    } catch { return null; }
  };
  if (kept) return before?.data ?? null;
  let pending = before?.pending;
  if (!pending) {
    // What was kept before stays the answer until the new one is here, and where none comes.
    const made: Promise<unknown> = asked().catch(() => null).then(data => {
      if (store[slot]?.pending === made) store[slot] = { id, state, data: data ?? before?.data ?? null, at: Date.now() };
      return data ?? before?.data ?? null;
    });
    pending = made;
    store[slot] = { id, state: before?.state ?? '', data: before?.data ?? null, at: before?.at ?? 0, pending: made };
  }
  return pending;
}

/**
 * The messages a reader sees, in reading order, as Markdown. A conversation is a tree of records; the branch
 * shown ends at `current_node`. Left out: system and tool records, what the assistant says to a tool, its
 * thoughts, what is marked hidden. An answer written as an interactive document carries its Markdown beside
 * the document's code. Everything the assistant says between two prompts is one turn on the page, so it is
 * one message here.
 */
export function conversationMessages(data: unknown): { role: 'user' | 'assistant'; text: string; sources: string }[] {
  type Part = string | { content_type?: string; text?: string };
  type Reference = { type?: string; matched_text?: string; alt?: unknown; sources?: { title?: unknown; url?: unknown; attribution?: unknown }[] };
  type Message = {
    author?: { role?: string }; recipient?: string | null; channel?: string | null;
    content?: { content_type?: string; parts?: Part[]; text?: string };
    metadata?: { is_visually_hidden_from_conversation?: boolean; is_thinking_preamble_message?: boolean;
      model_dil_v2?: { fallbackMarkdown?: unknown }; content_references?: Reference[] };
  };
  type Node = { message?: Message | null; parent?: string | null; children?: string[] };
  // Claude: a list of messages that name their parents; the branch shown ends at `current_leaf_message_uuid`.
  // A message is its `text` blocks in order. Left out: its thoughts, what it says to a tool and gets back,
  // and a message without text (the site keeps hidden ones). The sources an answer names are not read here:
  // neither project this follows reads them, and the page draws them where a copy does read them.
  type Block = { type?: string; text?: unknown };
  type Said = { uuid?: string; parent_message_uuid?: string | null; sender?: string; index?: number; text?: unknown; content?: Block[] };
  const said = (data as { chat_messages?: Said[]; current_leaf_message_uuid?: string } | null)?.chat_messages;
  if (Array.isArray(said)) {
    const byId = new Map<string, Said>();
    for (const one of said) if (one && typeof one.uuid === 'string') byId.set(one.uuid, one);
    let path: Said[] = [];
    const seen = new Set<Said>();
    for (let at = byId.get((data as { current_leaf_message_uuid?: string }).current_leaf_message_uuid ?? ''); at && !seen.has(at); at = at.parent_message_uuid ? byId.get(at.parent_message_uuid) : undefined) {
      seen.add(at); path.unshift(at);
    }
    // A snapshot of a shared conversation is the branch that was shown, in order.
    if (!path.length) path = said.filter(one => !!one).sort((one, other) => (one.index ?? 0) - (other.index ?? 0));
    const read: { role: 'user' | 'assistant'; text: string; sources: string }[] = [];
    for (const one of path) {
      const role = one.sender === 'human' ? 'user' : one.sender === 'assistant' ? 'assistant' : '';
      if (!role) continue;
      const blocks = Array.isArray(one.content) ? one.content.filter(block => block?.type === 'text' && typeof block.text === 'string') : [];
      let text = blocks.length ? blocks.map(block => block.text as string).join('\n\n') : typeof one.text === 'string' ? one.text : '';
      // An older record keeps a document the answer wrote inside its text, between tags; the page shows a card.
      text = text.replace(/<antArtifact\b[^>]*>[\s\S]*?<\/antArtifact>/g, '');
      if (!text.trim()) continue;
      const previous = read[read.length - 1];
      // What the assistant says around a tool's work is one turn on the page.
      if (role === 'assistant' && previous?.role === 'assistant') previous.text += '\n\n' + text;
      else read.push({ role, text, sources: '' });
    }
    return read;
  }
  const whole = data as { mapping?: Record<string, Node>; current_node?: string } | null, mapping = whole?.mapping;
  if (!mapping || typeof mapping !== 'object') return [];
  let at: string | null | undefined = whole?.current_node;
  if (!at || !mapping[at]) at = Object.keys(mapping).find(id => !mapping[id]?.children?.length);
  const branch: Message[] = [];
  for (let steps = 0; at && mapping[at] && steps < 100_000; steps++) {
    const node: Node = mapping[at];
    if (node.message) branch.unshift(node.message);
    at = node.parent;
  }
  const messages: { role: 'user' | 'assistant'; text: string; sources: string }[] = [];
  let channel: string | null | undefined;
  for (const message of branch) {
    const role = message.author?.role, content = message.content, meta = message.metadata ?? {};
    if (!content || (role !== 'user' && role !== 'assistant')) continue;
    if (message.recipient != null && message.recipient !== 'all') continue;
    if (meta.is_visually_hidden_from_conversation || meta.is_thinking_preamble_message) continue;
    let text = '';
    if (content.content_type === 'text') text = (content.parts ?? []).filter(part => typeof part === 'string').join('\n');
    else if (content.content_type === 'multimodal_text') {
      text = (content.parts ?? []).map(part => typeof part === 'string' ? part : part?.content_type === 'audio_transcription' ? part.text ?? '' : '').join('\n');
    } else if (content.content_type === 'code') text = `\`\`\`\n${content.text ?? ''}\n\`\`\``;
    else continue;
    const spare = meta.model_dil_v2?.fallbackMarkdown;
    if (content.content_type === 'text' && typeof spare === 'string' && spare.trim()) text = spare.replace(/<escape>([\s\S]*?)<\/escape>/g, '$1');
    // Where the answer names a source, the text holds a marker; the record says what stands there.
    text = text.replace(/[]/g, '');
    const references = (meta.content_references ?? []).filter(ref => ref && typeof ref.matched_text === 'string' && ref.matched_text.trim()
      && ref.type !== 'sources_footnote' && ref.type !== 'hidden' && ref.type !== 'url');
    references.sort((a, b) => b.matched_text!.length - a.matched_text!.length);
    for (const ref of references) text = text.split(ref.matched_text!.replace(/[]/g, '')).join(typeof ref.alt === 'string' ? ref.alt : '');
    text = text.replace(/url([^-]*)([^-]+)/g, (_, label: string, url: string) => `[${label || url}](<${url}>)`)
      .replace(/entity([^]*)/g, (_marker, named: string) => {
        try { const parsed: unknown = JSON.parse(named); return Array.isArray(parsed) && typeof parsed[1] === 'string' ? parsed[1] : ''; } catch { return ''; }
      })
      .replace(/[^]*/g, '').replace(/[-]/g, '').replace(/<Cite\b[^>]*\/>/g, '');
    if (!text.trim()) continue;
    let sources = '';
    const listed = new Set<string>();
    for (const ref of meta.content_references ?? []) for (const source of ref?.type === 'sources_footnote' && Array.isArray(ref.sources) ? ref.sources : []) {
      if (typeof source?.url !== 'string' || !/^https?:\/\//.test(source.url) || listed.has(source.url)) continue;
      listed.add(source.url);
      const name = [source.attribution, source.title].filter(part => typeof part === 'string' && part.trim()).join(' — ').replace(/[\[\]\n]/g, ' ');
      sources += `\n- [${name || source.url}](<${source.url.replace(/[<>\s]/g, '')}>)`;
    }
    const previous = messages[messages.length - 1];
    // A reply continued after "Continue generating" goes on in the same sentence; a reply after a tool's work is a new paragraph.
    if (role === 'assistant' && previous?.role === 'assistant') { previous.text += (channel === message.channel ? '' : '\n\n') + text; previous.sources += sources; }
    else messages.push({ role, text, sources });
    channel = message.channel;
  }
  return messages;
}

/**
 * The element that draws each message, found by the message's text alone, or null where the page does not
 * draw it. No name of the page's markup is asked; `within` is the part of the page the conversation stands
 * in (conversationScope in conversation-reader.ts).
 *
 * The page's text and a message's Markdown agree in their letters, in order, between marks. A run of a
 * message's letters that no other message has is looked for in the page's letters after the message
 * before it. The element around a message's runs, widened as far as it holds no other message, is its
 * turn; a message too short to have a run of its own (a one-word prompt) is the element between its
 * neighbours' turns.
 */
export function locateMessages(doc: Document, messages: readonly { role: string; text: string }[], within?: HTMLElement | null): (HTMLElement | null)[] {
  const scope = within ?? doc.querySelector<HTMLElement>('main, [role="main"]') ?? doc.body;
  const found: (HTMLElement | null)[] = messages.map(() => null);
  if (!scope || !messages.length) return found;
  const bare = (value: string) => value.replace(/[^\p{L}\p{N}]+/gu, '');
  const nodes: Node[] = [], starts: number[] = [];
  let page = '';
  const walker = doc.createTreeWalker(scope, 4 /* NodeFilter.SHOW_TEXT */);
  while (walker.nextNode()) {
    const node = walker.currentNode, parent = node.parentElement;
    if (!parent || /^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TEXTAREA)$/.test(parent.tagName)) continue;
    const letters = bare(node.nodeValue ?? '');
    if (!letters) continue;
    nodes.push(node); starts.push(page.length); page += letters;
  }
  const nodeAt = (offset: number) => {
    let low = 0, high = starts.length - 1;
    while (low < high) { const middle = (low + high + 1) >> 1; if (starts[middle] <= offset) low = middle; else high = middle - 1; }
    return low;
  };
  // A message's runs: its lines without the marks that open them, cut where the page shows something else
  // than the letters written (a formula, a link's address, a table's cell border, code marks).
  const runs = messages.map(message => {
    const list: string[] = [];
    const plain = message.text.replace(/```[^\n]*/g, '\n').replace(/\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$\$[\s\S]*?\$\$/g, '\n')
      .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '\n$1\n').replace(/<[^>\n]+>/g, '\n');
    for (const line of plain.split('\n')) {
      for (const part of line.replace(/^\s*(?:>\s*)*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)?/, '').split(/[|`$]|https?:\/\/\S+/)) {
        const letters = bare(part);
        if (letters.length >= 8) list.push(letters);
      }
    }
    return list;
  });
  const owner = new Map<string, number>();
  runs.forEach((list, index) => list.forEach(run => owner.set(run, owner.has(run) && owner.get(run) !== index ? -1 : index)));
  // Where each message stands in the page's text nodes: its first and its last one.
  const spans: ([number, number] | null)[] = [];
  let from = 0;
  messages.forEach((message, index) => {
    const own = runs[index].filter(run => owner.get(run) === index), step = Math.max(1, Math.ceil(own.length / 12)), places: number[] = [];
    const look = (run: string | undefined) => { const offset = run ? page.indexOf(run, from) : -1; if (offset >= 0) places.push(offset, offset + run!.length - 1); };
    for (let pick = 0; pick < own.length; pick += step) look(own[pick]);
    if (own.length > 1 && (own.length - 1) % step) look(own[own.length - 1]);
    places.sort((a, b) => a - b);
    // A run that the page also has elsewhere lies far from the others.
    const middle = places[places.length >> 1], reach = bare(message.text).length * 3 + 2000, near = places.filter(offset => Math.abs(offset - middle) <= reach);
    if (!near.length) { spans.push(null); return; }
    from = near[near.length - 1] + 1;
    spans.push([nodeAt(near[0]), nodeAt(near[near.length - 1])]);
  });
  const placed = spans.map((span, index) => span ? index : -1).filter(index => index >= 0);
  placed.forEach((index, order) => {
    const [first, last] = spans[index]!, before = placed[order - 1], after = placed[order + 1];
    let turn: Element | null = nodes[first].parentElement;
    while (turn && !turn.contains(nodes[last])) turn = turn.parentElement;
    if (!turn || !scope.contains(turn) || turn === scope) return;
    const others = [before === undefined ? null : nodes[spans[before]![1]], after === undefined ? null : nodes[spans[after]![0]]];
    const alone = bare(messages[index].text).length * 1.5 + 400;
    for (let parent = turn.parentElement; parent && parent !== scope; parent = turn.parentElement) {
      if (others.some(other => other && parent!.contains(other))) break;
      // The only message found has no neighbour to stop at: its turn does not hold much more than its text.
      if (!others[0] && !others[1] && bare(parent.textContent ?? '').length > alone) break;
      turn = parent;
    }
    if (others.some(other => other && turn!.contains(other))) return;
    found[index] = turn as HTMLElement;
  });
  // The messages between two turns of one list are the elements between them, when there are as many.
  const drawn = (el: Element) => !!bare(el.textContent ?? '') || !!el.querySelector('img,picture,svg,canvas,video');
  const fill = (wanted: number[], elements: Element[]) => {
    const candidates = elements.filter(drawn);
    if (wanted.length && candidates.length === wanted.length) wanted.forEach((index, order) => { found[index] = candidates[order] as HTMLElement; });
  };
  const located = found.map((turn, index) => turn ? index : -1).filter(index => index >= 0);
  for (let order = 0; order + 1 < located.length; order++) {
    const left = found[located[order]]!, right = found[located[order + 1]]!, wanted: number[] = [], between: Element[] = [];
    if (left.parentElement !== right.parentElement || located[order + 1] - located[order] < 2) continue;
    for (let index = located[order] + 1; index < located[order + 1]; index++) wanted.push(index);
    for (let el = left.nextElementSibling; el && el !== right; el = el.nextElementSibling) between.push(el);
    fill(wanted, between);
  }
  if (located.length > 1) {
    const head = found[located[0]]!, tail = found[located[located.length - 1]]!, leading: Element[] = [], trailing: Element[] = [];
    if (head.parentElement === tail.parentElement) {
      for (let el = head.previousElementSibling; el; el = el.previousElementSibling) leading.unshift(el);
      for (let el = tail.nextElementSibling; el; el = el.nextElementSibling) trailing.push(el);
      fill(messages.map((_, index) => index).filter(index => index < located[0]), leading);
      fill(messages.map((_, index) => index).filter(index => index > located[located.length - 1]), trailing);
    }
  }
  return found;
}

/**
 * The exchange being read, found from what the window shows: the message whose text holds the letters
 * nearest to the reading line, the element that draws it, and the question or the answer that belongs to
 * it where the page draws that too. Empty where no message holds what the window shows.
 *
 * locateMessages goes from the messages to the page, each after the one before it. On a reader's own page
 * (2026-12-02, from the reader's log) that placed six messages and not the one on the reading line, at two
 * of three places in the conversation; Reader then showed the conversation whole. This goes the other way:
 * what stands on the reading line is on the page by definition, so only the message it belongs to has to
 * be found, and that needs no order and no other message to be found first.
 *
 * `seen` is what the window shows (windowLetters in conversation-reader.ts). The element around a sample
 * is widened as far as it holds no letters of the messages around its own: that is the message's turn,
 * whatever the page calls it and whatever else it draws in it (a chart, a card, its controls). A message
 * that quotes another holds the quoted letters within its own stretch, and they do not end it. Where no
 * neighbour is drawn, a turn holds not much more than its message.
 */
export function readMessage(doc: Document, messages: readonly { role: string; text: string }[], seen: readonly { el: Element; letters: string; away: number }[],
  within?: HTMLElement | null): { turn: HTMLElement; role: string }[] {
  const scope = within ?? doc.querySelector<HTMLElement>('main, [role="main"]') ?? doc.body;
  if (!scope || !messages.length || !seen.length) return [];
  const bare = (value: string) => value.replace(/[^\p{L}\p{N}]+/gu, '');
  // What the page shows of a message's Markdown, line by line: no code mark, no formula, no address of a link, no tag.
  const lines = messages.map(message => message.text.replace(/```[^\n]*/g, '\n').replace(/\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$\$[\s\S]*?\$\$/g, '\n')
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, ' $1 ').replace(/<[^>\n]+>/g, ' ').split('\n'));
  const joined = lines.map(list => bare(list.join('')));
  // The messages the samples belong to, the nearest to the reading line first. A sample two messages hold says nothing.
  const candidates: { index: number; el: Element }[] = [];
  for (const sample of seen.filter(one => !!one.letters).sort((one, other) => one.away - other.away)) {
    let owner = -1, many = false;
    joined.forEach((text, index) => { if (text.includes(sample.letters)) { many = owner >= 0; owner = index; } });
    if (owner < 0 || many || candidates.some(candidate => candidate.index === owner)) continue;
    candidates.push({ index: owner, el: sample.el });
    if (candidates.length === 3) break;
  }
  if (!candidates.length) return [];
  // The page's letters, and the text node each of them stands in.
  const nodes: Node[] = [], starts: number[] = [], place = new Map<Node, number>();
  let page = '';
  const walker = doc.createTreeWalker(scope, 4 /* NodeFilter.SHOW_TEXT */);
  while (walker.nextNode()) {
    const node = walker.currentNode, parent = node.parentElement;
    if (!parent || /^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TEXTAREA)$/.test(parent.tagName)) continue;
    const letters = bare(node.nodeValue ?? '');
    if (!letters) continue;
    place.set(node, nodes.length); nodes.push(node); starts.push(page.length); page += letters;
  }
  if (!nodes.length) return [];
  starts.push(page.length);
  const nodeAt = (offset: number) => {
    let low = 0, high = nodes.length - 1;
    while (low < high) { const middle = (low + high + 1) >> 1; if (starts[middle] <= offset) low = middle; else high = middle - 1; }
    return low;
  };
  // A message's runs of letters, cut where the page shows something else than what is written.
  const runs = lines.map(list => {
    const found: string[] = [];
    for (const line of list) for (const part of line.replace(/^\s*(?:>\s*)*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)?/, '').split(/[|`$]|https?:\/\/\S+/)) {
      const letters = bare(part);
      if (letters.length >= 8) found.push(letters);
    }
    return found;
  });
  // The text nodes a message is seen in: where its runs stand, and for a message too short to have a run
  // (a one-word prompt) the text nodes that are exactly it. `apart` leaves out what that message says too.
  const spotted = new Map<string, number[]>();
  const spots = (index: number, apart = -1): number[] => {
    const key = `${index}:${apart}`, known = spotted.get(key);
    if (known) return known;
    const found: number[] = [], own = runs[index].filter(run => apart < 0 || !joined[apart].includes(run));
    // A dozen of them spread over the message, its last one among them.
    const step = Math.max(1, Math.ceil(own.length / 12)), picked = own.filter((_, at) => at % step === 0 || at === own.length - 1);
    for (const run of picked) {
      for (let offset = page.indexOf(run), times = 0; offset >= 0 && times < 20; offset = page.indexOf(run, offset + 1), times++) found.push(nodeAt(offset));
    }
    if (!runs[index].length && joined[index] && (apart < 0 || !joined[apart].includes(joined[index]))) {
      for (let at = 0; at < nodes.length; at++) if (starts[at + 1] - starts[at] === joined[index].length && page.startsWith(joined[index], starts[at])) found.push(at);
    }
    spotted.set(key, found);
    return found;
  };
  // The turn of a message around one of its text nodes, and the text nodes it holds.
  const extent = (index: number, anchor: number): { turn: HTMLElement; low: number; high: number } | null => {
    const reach = joined[index].length * 1.5 + 400;
    let ownLow = anchor, ownHigh = anchor;
    for (const spot of spots(index)) if (Math.abs(starts[spot] - starts[anchor]) <= reach) { ownLow = Math.min(ownLow, spot); ownHigh = Math.max(ownHigh, spot); }
    const foreign: number[] = [];
    for (let other = Math.max(0, index - 8); other < Math.min(messages.length, index + 9); other++) {
      if (other !== index) for (const spot of spots(other, index)) if (spot < ownLow || spot > ownHigh) foreign.push(spot);
    }
    let turn = nodes[anchor].parentElement, low = anchor, high = anchor;
    if (!turn || turn === scope || !scope.contains(turn)) return null;
    const range = (el: Element, from: [number, number]): [number, number] => {
      let [first, last] = from;
      while (first > 0 && el.contains(nodes[first - 1])) first--;
      while (last < nodes.length - 1 && el.contains(nodes[last + 1])) last++;
      return [first, last];
    };
    [low, high] = range(turn, [low, high]);
    if (foreign.some(spot => spot >= low && spot <= high)) return null;
    for (let parent = turn.parentElement; parent && parent !== scope; parent = turn.parentElement) {
      const [first, last] = range(parent, [low, high]);
      if (foreign.some(spot => spot >= first && spot <= last)) break;
      // No message around this one is drawn: its turn does not hold much more than its text.
      if (!foreign.length && starts[last + 1] - starts[first] > reach) break;
      turn = parent; low = first; high = last;
    }
    return { turn: turn as HTMLElement, low, high };
  };
  let nearest = Infinity;
  for (const sample of seen) nearest = Math.min(nearest, sample.away);
  const reading = seen.filter(sample => sample.away <= nearest + 30);
  for (const candidate of candidates) {
    const first = doc.createTreeWalker(candidate.el, 4 /* NodeFilter.SHOW_TEXT */);
    let anchor = -1;
    while (anchor < 0 && first.nextNode()) anchor = place.get(first.currentNode) ?? -1;
    const read = anchor < 0 ? null : extent(candidate.index, anchor);
    // The message's turn is the one being read where it holds what stands on the reading line.
    if (!read || reading.filter(sample => read.turn.contains(sample.el)).length * 2 < reading.length) continue;
    const role = messages[candidate.index].role, result = [{ turn: read.turn, role }];
    // The question before an answer, the answer after a question: the nearest place the page draws it on that side.
    const partner = role === 'assistant' ? candidate.index - 1 : candidate.index + 1, other = messages[partner];
    if (other && other.role !== role) {
      let at = -1;
      for (const spot of spots(partner)) {
        if (role === 'assistant' ? spot < read.low && spot > at : spot > read.high && (at < 0 || spot < at)) at = spot;
      }
      const beside = at < 0 ? null : extent(partner, at);
      if (beside && !beside.turn.contains(read.turn) && !read.turn.contains(beside.turn)) {
        if (role === 'assistant') result.unshift({ turn: beside.turn, role: other.role }); else result.push({ turn: beside.turn, role: other.role });
      }
    }
    return result;
  }
  return [];
}
