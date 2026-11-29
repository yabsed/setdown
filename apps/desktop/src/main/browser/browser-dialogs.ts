import { randomUUID } from 'node:crypto';
import type { BrowserDialogAnswer, BrowserDialogRequest } from '../../protocol/browser';

type Kind = BrowserDialogRequest['kind'];
type Pending = { owner: number; request: BrowserDialogRequest; finish(value: boolean | string | null): void };
type Counter = { document: number; shown: number; muted: boolean };
const refused = (kind: Kind) => kind === 'confirm' ? false : null;

/**
 * A page's alert(), confirm() and prompt(). The page's script waits for the
 * answer while the shell asks inside that page's tab and names the site, as
 * Chrome does. A page that keeps asking can be silenced for the rest of its
 * document (Chromium's "prevent additional dialogs").
 */
export class BrowserDialogs {
  private readonly pending = new Map<string, Pending>();
  private readonly counters = new Map<string, Counter>();
  constructor(private readonly changed: (owner: number, id: string, request: BrowserDialogRequest | null) => void) {}
  /** Resolves with what the page's call returns: nothing for alert, a boolean for confirm, text or null for prompt. */
  ask(page: { owner: number; id: string; document: number }, kind: Kind, origin: string, embedded: boolean, message: string, value: string): Promise<boolean | string | null> {
    let counter = this.counters.get(page.id);
    if (!counter || counter.document !== page.document) { counter = { document: page.document, shown: 0, muted: false }; this.counters.set(page.id, counter); }
    // One script waits at a time; a second caller (another frame's process) is refused rather than queued without bound.
    if (counter.muted || this.pending.has(page.id)) return Promise.resolve(refused(kind));
    const request: BrowserDialogRequest = { token: randomUUID(), kind, origin, embedded, message, value, suppressible: counter.shown >= 1 };
    counter.shown++;
    return new Promise(resolve => {
      this.pending.set(page.id, { owner: page.owner, request, finish: resolve });
      this.changed(page.owner, page.id, request);
    });
  }
  respond(owner: number, id: string, token: string, answer: BrowserDialogAnswer) {
    const pending = this.pending.get(id);
    if (!pending || pending.owner !== owner || pending.request.token !== token || !answer || typeof answer !== 'object') return;
    const kind = pending.request.kind, counter = this.counters.get(id);
    if (answer.mute === true && pending.request.suppressible && counter) counter.muted = true;
    this.pending.delete(id); this.changed(owner, id, null);
    if (answer.accepted !== true) pending.finish(refused(kind));
    else pending.finish(kind === 'prompt' ? (typeof answer.value === 'string' ? answer.value.slice(0, 10_000) : '') : kind === 'confirm' ? true : null);
  }
  protects(id: string): boolean { return this.pending.has(id); }
  /** The page is leaving or closing: its waiting script continues as if the dialog had been dismissed. */
  clear(id: string, forget = false) {
    const pending = this.pending.get(id);
    if (forget) this.counters.delete(id);
    if (!pending) return;
    this.pending.delete(id); this.changed(pending.owner, id, null);
    pending.finish(refused(pending.request.kind));
  }
  /** The tab moved to another window, which now shows its question. */
  moved(id: string, owner: number) {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.changed(pending.owner, id, null); pending.owner = owner; this.changed(owner, id, pending.request);
  }
}
