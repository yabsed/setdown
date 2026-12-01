/**
 * A conversation as ChatGPT itself holds it, asked of the page's own server.
 *
 * Reader takes a conversation's markup from what the page has drawn (conversation-reader.ts): tables,
 * formulas, charts and cards are markup, and the text ChatGPT stores is Markdown with markers. But which
 * element is a turn is a guess from names ChatGPT changes, and a turn the page draws in a way a copy
 * cannot read comes out as a heading alone. The stored conversation is the measure for both: its messages
 * say what the turns are whatever the markup is called, and give the text of a turn that has none.
 *
 * It is asked for only then (a conversation runs to megabytes): when no turn is found by name or by
 * heading, or when a turn Reader shows has no body.
 *
 * How the conversation is fetched and which of its records are messages a reader sees follow
 * pionxzh/chatgpt-exporter (MIT, © pionxzh; src/api.ts, src/page.ts, src/utils/citations.ts at 8104dec).
 *
 * The functions are self-contained, also serialized into the remote main frame, so they name no module
 * binding (see namu-reader.ts). The page's document is never changed.
 */
/** `sources` is the list of sources an answer names, as Markdown; the page shows them as labels inside the text. */
export type ConversationMessage = { role: 'user' | 'assistant'; text: string; sources: string };

/**
 * The conversation this page shows, or null: a shared one from the data the page was served with or the
 * share API, the reader's own from the conversation API with the session's token. Every request goes to
 * the page's own origin. One answer is kept per page state, so entering Reader twice asks once.
 */
export async function loadConversation(): Promise<unknown> {
  const match = location.pathname.match(/^\/(?:(share)(?:\/[a-z]+)?|c|g\/[a-z0-9-]+\/c)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  if (!match || /\/continue$/.test(location.pathname)) return null;
  const shared = !!match[1], id = match[2];
  const whole = (value: unknown): unknown => {
    const mapping = (value as { mapping?: unknown } | null)?.mapping;
    return mapping && typeof mapping === 'object' ? value : null;
  };
  // A new answer makes the page longer: the kept conversation is then older than the page.
  const state = `${id}:${(document.querySelector('main, [role="main"]') ?? document.body)?.textContent?.length ?? 0}`;
  const store = window as unknown as Record<symbol, { state: string; data: unknown; at: number } | undefined>, slot = Symbol.for('setdown.conversation');
  const kept = store[slot];
  // A conversation that could not be read is not asked for again at every press: a minute later, or once the page has changed.
  if (kept?.state === state && (kept.data || Date.now() - kept.at < 60_000)) return kept.data;
  const keep = (data: unknown) => { store[slot] = { state, data: data ?? null, at: Date.now() }; return data ?? null; };
  if (shared) {
    const routes = (window as unknown as { __reactRouterContext?: { state?: { loaderData?: Record<string, { serverResponse?: { data?: unknown } } | null> } } }).__reactRouterContext?.state?.loaderData;
    for (const key of Object.keys(routes ?? {})) { const served = whole(routes![key]?.serverResponse?.data); if (served) return keep(served); }
  }
  const headers: Record<string, string> = {};
  try {
    const session = await (await fetch('/api/auth/session')).json() as { accessToken?: unknown } | null;
    if (typeof session?.accessToken === 'string' && session.accessToken) headers.Authorization = headers['X-Authorization'] = `Bearer ${session.accessToken}`;
  } catch { /* signed out */ }
  if (!headers.Authorization && !shared) return keep(null);
  // A workspace's conversations are served to the workspace's account, named by a cookie.
  const workspace = document.cookie.match(/(?:^|;)\s*_account\s*=\s*([^;]+)/)?.[1];
  if (workspace && headers.Authorization) try {
    const check = await (await fetch('/backend-api/accounts/check/v4-2023-04-27', { headers })).json() as { accounts?: Record<string, { account?: { account_id?: unknown } }> };
    const account = check.accounts?.[workspace]?.account?.account_id;
    if (typeof account === 'string') headers['Chatgpt-Account-Id'] = account;
  } catch { /* a personal account */ }
  try {
    const response = await fetch(`/backend-api/${shared ? 'share' : 'conversation'}/${id}`, { headers });
    return keep(response.ok ? whole(await response.json()) : null);
  } catch { return keep(null); }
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
 * draw it. No name of the page's markup is asked.
 *
 * The page's text and a message's Markdown agree in their letters, in order, between marks. A run of a
 * message's letters that no other message has is looked for in the page's letters after the message
 * before it. The element around a message's runs, widened as far as it holds no other message, is its
 * turn; a message too short to have a run of its own (a one-word prompt) is the element between its
 * neighbours' turns.
 */
export function locateMessages(doc: Document, messages: readonly { role: string; text: string }[]): (HTMLElement | null)[] {
  const scope = doc.querySelector<HTMLElement>('main, [role="main"]') ?? doc.body;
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
