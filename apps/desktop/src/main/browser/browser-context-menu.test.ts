import { expect, test, vi } from 'vitest';
import type { ContextMenuParams, WebContents } from 'electron';
vi.mock('electron', () => ({ clipboard: { writeText: vi.fn() } }));
import { clipboard } from 'electron';
import { browserContextMenu } from './browser-context-menu';
function fixture(overrides: Partial<ContextMenuParams> = {}) {
  const frame = { url: 'https://site.test/frame', isDestroyed: () => false };
  const wc = { focusedFrame: frame, copyImageAt: vi.fn(), pasteAndMatchStyle: vi.fn(), downloadURL: vi.fn(), copy: vi.fn(), getURL: () => 'https://site.test/' };
  const params = { frame, x: 35, y: 49, linkURL: '', srcURL: '', selectionText: '', mediaType: 'none', isEditable: false, suggestedFilename: '',
    dictionarySuggestions: [], editFlags: { canPaste: true, canCopy: true }, mediaFlags: {}, ...overrides } as ContextMenuParams;
  const valid = vi.fn(() => true), open = vi.fn(), save = vi.fn(), reload = vi.fn(), page = vi.fn();
  const menu = browserContextMenu(wc as unknown as WebContents, params, valid,
    { open, navigation: vi.fn(), reload, save, page, address: url => url.replace('setdown-local://key', 'view-page:file://') }, false, false);
  const click = (label: string) => menu.find(item => item.label === label)!.click!({} as never, {} as never, {} as never);
  return { wc, frame, menu, valid, open, save, reload, page, click };
}
test('copies actual image pixels without rescaling hit-test coordinates; "Save As" asks for the place', () => {
  const f = fixture({ mediaType: 'image', srcURL: 'https://site.test/pic.png', hasImageContents: true, suggestedFilename: 'pic.png' });
  f.click('Copy Image'); expect(f.wc.copyImageAt).toHaveBeenCalledWith(35, 49);
  f.click('Save Image As…'); expect(f.save).toHaveBeenCalledWith('https://site.test/pic.png', 'pic.png');
  expect(f.wc.downloadURL).not.toHaveBeenCalled();
  f.click('Open Image in New Tab'); expect(f.open).toHaveBeenCalledWith('https://site.test/pic.png', true);
  f.valid.mockReturnValue(false); f.click('Copy Image'); expect(f.wc.copyImageAt).toHaveBeenCalledTimes(1);
});
test('native editing refuses changed frames and navigated menu targets', () => {
  const f = fixture({ isEditable: true });
  f.click('Paste as Plain Text'); expect(f.wc.pasteAndMatchStyle).toHaveBeenCalledTimes(1);
  f.wc.focusedFrame = { ...f.frame }; f.click('Paste as Plain Text'); expect(f.wc.pasteAndMatchStyle).toHaveBeenCalledTimes(1);
  f.frame.url = 'https://site.test/another'; f.click('Paste as Plain Text'); expect(f.wc.pasteAndMatchStyle).toHaveBeenCalledTimes(1);
});
test('mail addresses omit query parameters; password selections have no search action', () => {
  const f = fixture({ linkURL: 'mailto:user%2Btag@example.com?subject=Secret' }); f.click('Copy Email Address');
  expect(clipboard.writeText).toHaveBeenCalledWith('user+tag@example.com');
  expect(fixture({ selectionText: 'password', formControlType: 'input-password' }).menu.some(item => item.label?.startsWith('Search'))).toBe(false);
});
test('a video or audio element offers what Chrome offers on a player', async () => {
  const run = vi.fn(async (_code: string, _gesture?: boolean) => true);
  const f = fixture({ mediaType: 'video', srcURL: 'https://site.test/clip.mp4', suggestedFilename: 'clip.mp4',
    mediaFlags: { canLoop: true, isLooping: false, canToggleControls: true, isControlsVisible: true, canShowPictureInPicture: true, isShowingPictureInPicture: false, canSave: true } as never });
  (f.frame as unknown as { executeJavaScript: typeof run }).executeJavaScript = run;
  expect(f.menu.find(item => item.label === 'Show Controls')).toMatchObject({ type: 'checkbox', checked: true });
  f.click('Loop'); expect(run.mock.calls[0][0]).toContain('media.loop = !media.loop');
  f.click('Picture in Picture'); expect(run.mock.calls[1][0]).toContain('requestPictureInPicture');
  f.click('Open Video in New Tab'); expect(f.open).toHaveBeenCalledWith('https://site.test/clip.mp4', true);
  f.click('Copy Video Address'); expect(clipboard.writeText).toHaveBeenCalledWith('https://site.test/clip.mp4');
  f.click('Save Video As…'); expect(f.save).toHaveBeenCalledWith('https://site.test/clip.mp4', 'clip.mp4');
  // A stream the page assembles itself has no file behind it.
  const stream = fixture({ mediaType: 'audio', srcURL: 'blob:https://site.test/1', mediaFlags: { canSave: true } as never });
  expect(stream.menu.some(item => item.label === 'Save Audio As…')).toBe(false);
  expect(stream.menu.find(item => item.label === 'Copy Audio Address')?.enabled).toBe(false);
});
test('the page itself offers Save, Print and View Source; reload goes through the owner', () => {
  const f = fixture();
  f.click('Save as PDF…'); expect(f.page).toHaveBeenCalledWith('save-pdf');
  f.click('Print…'); expect(f.page).toHaveBeenCalledWith('print');
  f.click('View Page Source'); expect(f.page).toHaveBeenCalledWith('view-source');
  f.click('Reload'); expect(f.reload).toHaveBeenCalledWith(false);
  f.click('Reload Without Cache'); expect(f.reload).toHaveBeenCalledWith(true);
  expect(fixture({ linkURL: 'https://site.test/a' }).menu.some(item => item.label === 'Print…')).toBe(false);
});
test('a link between page files opens at its page address and is copied as a file address', () => {
  const f = fixture({ linkURL: 'setdown-local://key/docs/next.html' });
  f.click('Open Link in New Tab'); expect(f.open).toHaveBeenCalledWith('view-page:file:///docs/next.html', true);
  f.click('Copy Link Address'); expect(clipboard.writeText).toHaveBeenCalledWith('file:///docs/next.html');
  expect(f.menu.some(item => item.label === 'Save Link As…')).toBe(false);
});
