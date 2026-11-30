import type * as Monaco from 'monaco-editor';
import { StandaloneServices } from 'monaco-editor/editor/standalone/browser/standaloneServices';
import { INotificationService } from 'monaco-editor/platform/notification/common/notification';

import { errorReason } from '../../core/ui/error-reason';

// What an editor command has to say to the person, shown where they are looking.
//
// The editor reports the end of a command that did nothing through its notification service: a
// rename a tool refused ("rename.js": `this._notificationService.info(renameResult.rejectReason)`),
// a rename or a quick fix whose edits could not be applied (`notificationService.error(…)` in
// "rename.js" and "codeAction.js"). Used as a component, the editor has no place for
// notifications and writes them to the console (`StandaloneNotificationService.notify`), so the
// rename box closed, nothing changed and nothing was said. VS Code shows the same sentences as a
// notification; Zed shows a failed rename to the person as well
// (vendor/zed/crates/editor/src/element.rs, `detach_and_notify_err`).
//
// Here the sentence appears at the cursor of the editor the command ran in, and leaves by itself
// or with the next key, like the editor's own "No definition found". Nothing stays over the text.

type Notice = { severity?: number; message?: unknown };
type Service = { notify(notice: Notice): unknown; info(message: unknown): unknown; warn(message: unknown): unknown; error(message: unknown): unknown };
type MessageController = { showMessage?(message: string, position: Monaco.IPosition): void };

/** The words of one notification, as a person reads them: one line, without what each layer wrapped around it. */
export function noticeText(message: unknown): string | undefined {
  const parts = Array.isArray(message) ? message : [message];
  const text = parts.map(part => part instanceof Error || typeof part === 'string' ? errorReason(part) : part && typeof part === 'object' && 'message' in part ? errorReason((part as { message: unknown }).message) : '')
    .filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, 500) : undefined;
}

/** Shows one sentence at the cursor of the editor that has, or last had, the keyboard. */
export function showAtCursor(api: typeof Monaco, text: string, last?: Monaco.editor.ICodeEditor): boolean {
  const editors = api.editor.getEditors();
  const editor = editors.find(item => item.hasTextFocus()) ?? editors.find(item => item.hasWidgetFocus()) ?? (last && editors.includes(last) ? last : undefined);
  const at = editor?.getPosition(), controller = editor?.getContribution('editor.contrib.messageController') as MessageController | null | undefined;
  if (!editor || !at || !controller?.showMessage) return false;
  controller.showMessage(text, at);
  return true;
}

let installed = false;
export function installMonacoNotifications(api: typeof Monaco): void {
  if (installed) return;
  installed = true;
  let last: Monaco.editor.ICodeEditor | undefined;
  api.editor.onDidCreateEditor(editor => { editor.onDidFocusEditorWidget(() => { last = editor; }); editor.onDidDispose(() => { if (last === editor) last = undefined; }); });
  StandaloneServices.withServices(() => {
    const service = StandaloneServices.get<Service>(INotificationService), own = service.notify.bind(service);
    // `info`, `warn` and `error` all end in `notify`: one place sees every notification.
    service.notify = notice => {
      const text = noticeText(notice?.message);
      // The console keeps what it had: the whole error, for whoever looks there.
      const result = own(notice);
      if (text) showAtCursor(api, text, last);
      return result;
    };
    return { dispose: () => { service.notify = own; } };
  });
}
