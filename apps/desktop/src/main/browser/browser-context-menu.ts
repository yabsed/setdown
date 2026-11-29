import { clipboard, type ContextMenuParams, type MenuItemConstructorOptions, type WebContents } from 'electron';
import { isLocalPageURL, isWebURL, localPageFileURL } from '../../core/browser/browser-url';
import { searchSetting } from './search-setting';
import { SAVE_AS_PDF, searchSelectionLabel } from '../../core/ui/command-names';

export type ContextMenuActions = {
  open(url: string, background: boolean): void;
  navigation(direction: -1 | 1): void;
  /** Reload through the owner, which asks before a submitted form is sent again. */
  reload(ignoreCache: boolean): void;
  /** "Save … As": ask where, then download there. `name` is Chromium's suggestion for the file. */
  save(url: string, name: string): void;
  /** Commands on the whole page, as from the keyboard. */
  page(command: 'save' | 'save-pdf' | 'print' | 'view-source'): void;
  /** The address to open for a link: a page file's `view-page:` address instead of the one it loads from. */
  address?(url: string): string;
};

/**
 * What a video or audio element under the pointer is asked to do. Chromium
 * reports the element's state but has no command for it, so the element is
 * found again in its frame: at the clicked point, or the frame's only player.
 */
const mediaCommand = (x: number, y: number, body: string) => `(() => {
  const all = [...document.querySelectorAll('video, audio')];
  const media = document.elementsFromPoint(${Math.round(x)}, ${Math.round(y)}).find(element => element instanceof HTMLMediaElement)
    || (all.length === 1 ? all[0] : all.find(element => !element.paused));
  if (!media) return false;
  ${body}
  return true;
})()`;

/** A native menu captures its source document/frame, never the selected tab.
 * Pass native hit-test coordinates through unchanged, including at non-100% zoom. */
export function browserContextMenu(contents: WebContents, params: ContextMenuParams,
  valid: () => boolean, actions: ContextMenuActions, canBack: boolean, canForward: boolean): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = [];
  // Electron event payloads may expose native accessors. Snapshot plain values
  // while the event is live; callbacks must not dereference its native storage.
  params = { ...params, frame: params.frame, linkURL: params.linkURL, srcURL: params.srcURL, suggestedFilename: params.suggestedFilename,
    selectionText: params.selectionText, editFlags: { ...params.editFlags }, mediaFlags: { ...params.mediaFlags },
    dictionarySuggestions: [...params.dictionarySuggestions] };
  const frame = params.frame, frameURL = frame?.url;
  const current = () => valid() && !!frame && !frame.isDestroyed() && frame.url === frameURL;
  const action = (label: string, run: () => void | Promise<unknown>, enabled = true): MenuItemConstructorOptions => ({ label, enabled,
    click: () => { if (current()) { try { void Promise.resolve(run()).catch(console.error); } catch (error) { console.error(error); } } } });
  const edit = (label: string, run: () => void, enabled: boolean) => action(label, () => {
    if (contents.focusedFrame === frame) run();
  }, enabled);
  const separator = () => { if (items.length && items[items.length - 1].type !== 'separator') items.push({ type: 'separator' }); };
  const link = actions.address?.(params.linkURL) ?? params.linkURL;
  if (isWebURL(link) || isLocalPageURL(link)) {
    items.push(action('Open Link in New Tab', () => actions.open(link, true)),
      action('Open Link in Foreground Tab', () => actions.open(link, false)),
      // A page file's link is copied as the file's own address, which every program understands.
      action('Copy Link Address', () => clipboard.writeText(localPageFileURL(link) ?? link)));
    if (isWebURL(link)) items.push(action('Save Link As…', () => actions.save(link, params.suggestedFilename)));
  } else if (/^mailto:/i.test(params.linkURL)) {
    items.push(action('Copy Email Address', () => {
      const address = params.linkURL.slice(7).split('?')[0];
      let decoded = address;
      try { decoded = decodeURIComponent(address); } catch { /* Keep malformed escapes literal. */ }
      return clipboard.writeText(decoded);
    }));
  }
  if (params.mediaType === 'image') {
    separator();
    items.push(action('Copy Image', () => contents.copyImageAt(params.x, params.y), params.hasImageContents),
      action('Copy Image Address', () => clipboard.writeText(params.srcURL), !!params.srcURL));
    if (isWebURL(params.srcURL)) items.push(action('Open Image in New Tab', () => actions.open(params.srcURL, true)));
    if (/^(https?:|data:image\/|blob:)/i.test(params.srcURL)) items.push(action('Save Image As…', () => actions.save(params.srcURL, params.suggestedFilename)));
  }
  if (params.mediaType === 'video' || params.mediaType === 'audio') {
    // As Chrome's menu on a player: Min offers Picture in Picture the same way (js/webviewMenu.js).
    const kind = params.mediaType === 'video' ? 'Video' : 'Audio', flags = params.mediaFlags;
    const run = (body: string) => frame?.executeJavaScript(mediaCommand(params.x, params.y, body), true);
    separator();
    if (flags.canLoop) items.push({ ...action('Loop', () => run('media.loop = !media.loop;')), type: 'checkbox', checked: flags.isLooping });
    if (flags.canToggleControls) items.push({ ...action('Show Controls', () => run('media.controls = !media.controls;')), type: 'checkbox', checked: flags.isControlsVisible });
    if (params.mediaType === 'video' && flags.canShowPictureInPicture) items.push(action(flags.isShowingPictureInPicture ? 'Exit Picture in Picture' : 'Picture in Picture',
      () => run('if (document.pictureInPictureElement === media) document.exitPictureInPicture(); else media.requestPictureInPicture();')));
    if (isWebURL(params.srcURL)) items.push(action(`Open ${kind} in New Tab`, () => actions.open(params.srcURL, true)));
    items.push(action(`Copy ${kind} Address`, () => clipboard.writeText(params.srcURL), !!params.srcURL && !/^blob:/i.test(params.srcURL)));
    // A stream assembled by the page's script (blob:) has no file to save.
    if (isWebURL(params.srcURL) && flags.canSave) items.push(action(`Save ${kind} As…`, () => actions.save(params.srcURL, params.suggestedFilename)));
  }
  if (params.isEditable) {
    separator();
    for (const suggestion of params.dictionarySuggestions.slice(0, 5)) items.push(edit(suggestion, () => contents.replaceMisspelling(suggestion), true));
    if (params.misspelledWord) {
      items.push(action('Add to Dictionary', () => { contents.session.addWordToSpellCheckerDictionary(params.misspelledWord); }));
      separator();
    }
    // Native editing commands follow the focused frame. If focus moved while
    // the menu was open, decline instead of editing another frame's form.
    items.push(edit('Undo', () => contents.undo(), params.editFlags.canUndo), edit('Redo', () => contents.redo(), params.editFlags.canRedo),
      { type: 'separator' }, edit('Cut', () => contents.cut(), params.editFlags.canCut), edit('Copy', () => contents.copy(), params.editFlags.canCopy),
      edit('Paste', () => contents.paste(), params.editFlags.canPaste), edit('Paste as Plain Text', () => contents.pasteAndMatchStyle(), params.editFlags.canPaste),
      edit('Select All', () => contents.selectAll(), params.editFlags.canSelectAll));
  } else if (params.selectionText) { separator(); items.push(edit('Copy', () => contents.copy(), params.editFlags.canCopy)); }
  // Do not turn a password selection into a search query.
  const selection = params.formControlType === 'input-password' ? '' : params.selectionText.trim().slice(0, 1000);
  if (selection) items.push(action(searchSelectionLabel(searchSetting.label(), selection), () => actions.open(searchSetting.url(selection), false)));
  separator();
  items.push(action('Back', () => actions.navigation(-1), canBack), action('Forward', () => actions.navigation(1), canForward),
    action('Reload', () => actions.reload(false)), action('Reload Without Cache', () => actions.reload(true)));
  // The whole page, when the pointer is on nothing more specific.
  if (!params.linkURL && params.mediaType === 'none' && !params.isEditable && !selection) {
    separator();
    items.push({ ...action('Save Page As…', () => actions.page('save')), accelerator: 'CmdOrCtrl+S', registerAccelerator: false },
      action(`${SAVE_AS_PDF}…`, () => actions.page('save-pdf')),
      { ...action('Print…', () => actions.page('print')), accelerator: 'CmdOrCtrl+P', registerAccelerator: false },
      { ...action('View Page Source', () => actions.page('view-source'), isWebURL(contents.getURL())), accelerator: 'CmdOrCtrl+U', registerAccelerator: false });
  }
  return items;
}
