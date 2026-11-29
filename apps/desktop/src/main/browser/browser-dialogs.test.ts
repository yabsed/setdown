import { expect, test, vi } from 'vitest';
import { BrowserDialogs } from './browser-dialogs';
import type { BrowserDialogRequest } from '../../protocol/browser';

function fixture() {
  const changed = vi.fn<(owner: number, id: string, request: BrowserDialogRequest | null) => void>();
  const dialogs = new BrowserDialogs(changed), page = { owner: 1, id: 'tab', document: 1 };
  const shown = () => changed.mock.calls.at(-1)![2]!;
  return { dialogs, changed, page, shown };
}
test('returns to the page what each kind of dialog returns', async () => {
  const f = fixture();
  const alert = f.dialogs.ask(f.page, 'alert', 'https://site.test', false, 'Saved', '');
  expect(f.shown()).toMatchObject({ kind: 'alert', origin: 'https://site.test', embedded: false, message: 'Saved', suppressible: false });
  expect(f.dialogs.protects('tab')).toBe(true);
  f.dialogs.respond(1, 'tab', f.shown().token, { accepted: true });
  expect(await alert).toBeNull(); expect(f.changed).toHaveBeenLastCalledWith(1, 'tab', null); expect(f.dialogs.protects('tab')).toBe(false);
  const yes = f.dialogs.ask(f.page, 'confirm', 'https://site.test', false, 'Delete?', '');
  f.dialogs.respond(1, 'tab', f.shown().token, { accepted: true }); expect(await yes).toBe(true);
  const no = f.dialogs.ask(f.page, 'confirm', 'https://site.test', false, 'Delete?', '');
  f.dialogs.respond(1, 'tab', f.shown().token, { accepted: false }); expect(await no).toBe(false);
  const name = f.dialogs.ask(f.page, 'prompt', 'https://site.test', false, 'Name', 'Ada');
  expect(f.shown()).toMatchObject({ kind: 'prompt', value: 'Ada' });
  f.dialogs.respond(1, 'tab', f.shown().token, { accepted: true, value: '한글' }); expect(await name).toBe('한글');
  const cancelled = f.dialogs.ask(f.page, 'prompt', 'https://site.test', false, 'Name', 'Ada');
  f.dialogs.respond(1, 'tab', f.shown().token, { accepted: false, value: 'ignored' }); expect(await cancelled).toBeNull();
  const empty = f.dialogs.ask(f.page, 'prompt', 'https://site.test', false, 'Name', '');
  f.dialogs.respond(1, 'tab', f.shown().token, { accepted: true }); expect(await empty).toBe('');
});
test('only the window that shows the tab, with the token of the question, can answer', async () => {
  const f = fixture(), settled = vi.fn();
  void f.dialogs.ask(f.page, 'confirm', 'https://site.test', false, 'Pay?', '').then(settled);
  const token = f.shown().token;
  f.dialogs.respond(2, 'tab', token, { accepted: true }); f.dialogs.respond(1, 'tab', 'other', { accepted: true });
  f.dialogs.respond(1, 'other-tab', token, { accepted: true }); f.dialogs.respond(1, 'tab', token, null as never);
  await Promise.resolve(); expect(settled).not.toHaveBeenCalled();
  // The tab moves to another window, which now asks and answers.
  f.dialogs.moved('tab', 2);
  expect(f.changed.mock.calls.slice(-2)).toEqual([[1, 'tab', null], [2, 'tab', expect.objectContaining({ token })]]);
  f.dialogs.respond(1, 'tab', token, { accepted: true }); await Promise.resolve(); expect(settled).not.toHaveBeenCalled();
  f.dialogs.respond(2, 'tab', token, { accepted: true }); await Promise.resolve(); expect(settled).toHaveBeenCalledExactlyOnceWith(true);
});
test('a second dialog while one waits is refused, and a leaving page is answered as dismissed', async () => {
  const f = fixture();
  const first = f.dialogs.ask(f.page, 'confirm', 'https://site.test', false, 'One', '');
  expect(await f.dialogs.ask(f.page, 'prompt', 'https://frame.test', true, 'Two', '')).toBeNull();
  expect(await f.dialogs.ask(f.page, 'confirm', 'https://frame.test', true, 'Three', '')).toBe(false);
  expect(f.changed).toHaveBeenCalledTimes(1);
  f.dialogs.clear('tab');
  expect(await first).toBe(false); expect(f.changed).toHaveBeenLastCalledWith(1, 'tab', null);
  f.dialogs.clear('tab'); expect(f.changed).toHaveBeenCalledTimes(2);
});
test('a page that keeps asking can be silenced until its next document', async () => {
  const f = fixture();
  const one = f.dialogs.ask(f.page, 'alert', 'https://site.test', false, '1', '');
  // The first dialog cannot silence a page: the choice is offered from the second on.
  f.dialogs.respond(1, 'tab', f.shown().token, { accepted: true, mute: true }); await one;
  const two = f.dialogs.ask(f.page, 'alert', 'https://site.test', false, '2', '');
  expect(f.shown().suppressible).toBe(true);
  f.dialogs.respond(1, 'tab', f.shown().token, { accepted: true, mute: true }); await two;
  const calls = f.changed.mock.calls.length;
  expect(await f.dialogs.ask(f.page, 'confirm', 'https://site.test', false, '3', '')).toBe(false);
  expect(await f.dialogs.ask(f.page, 'prompt', 'https://site.test', false, '4', 'x')).toBeNull();
  expect(f.changed).toHaveBeenCalledTimes(calls);
  // A new document starts over.
  void f.dialogs.ask({ ...f.page, document: 2 }, 'alert', 'https://site.test', false, '5', '');
  expect(f.changed).toHaveBeenCalledTimes(calls + 1); expect(f.shown()).toMatchObject({ message: '5', suppressible: false });
});
