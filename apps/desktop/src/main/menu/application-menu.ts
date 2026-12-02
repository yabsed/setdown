import { app, Menu, webContents } from 'electron';
import type { BrowserWindow, MenuItem } from 'electron';
import type { ApplicationMenuEntry, AppCommand } from '../../protocol/desktop-api';
import { PREVIEW_THEMES, type PreviewThemeId } from '../../core/preview/preview-preferences';
import { SEARCH_ENGINES, type SearchEngineId } from '../../core/browser/search-engines';
import { officeEditorOf } from '../../core/document/document-capabilities';
import type { WindowState } from '../windows/window-state';
import { FIND, SAVE_AS_PDF } from '../../core/ui/command-names';

type MenuContext = {
  showMemory?: () => void;
  focusedState: () => WindowState | null;
  createWindow: () => unknown;
  openDocument: (state: WindowState) => unknown;
  reloadWindow: (state: WindowState, ignoreCache?: boolean) => void;
  /** Toggles the active web tab's DevTools; false when the active tab is not a web page. */
  toggleWebDevTools: (state: WindowState) => boolean;
  sendCommand: (command: AppCommand) => void;
  selectReaderContents: (state: WindowState) => boolean;
  setTheme: (theme: PreviewThemeId) => void;
  theme: () => PreviewThemeId;
  webTheme: () => boolean;
  toggleWebTheme: () => void;
  /** The site of the web page in front of the window keeps its own colours, or wears the theme again. */
  toggleWebThemeSite: (state: WindowState) => void;
  autoSave: () => boolean;
  toggleAutoSave: () => boolean;
  markdownWordWrap: () => boolean;
  toggleMarkdownWordWrap: () => boolean;
  zoom: (steps: number, scope?: 'app' | 'text' | 'terminal') => void;
  chooseDefaultBrowser: (state: WindowState) => void;
  /** The engine a typed search, "Search for …" on a page and a reader's "Search" use. */
  searchEngine: () => SearchEngineId;
  setSearchEngine: (engine: SearchEngineId) => void;
};

const TOP_LEVEL_IDS = new Set([
  'application-menu-file',
  'application-menu-view',
  'application-menu-edit',
  'application-menu-window',
]);

function serialize(items: readonly MenuItem[], parentId: string): ApplicationMenuEntry[] {
  return items.filter((item) => item.visible).map((item, index) => ({
    id: item.id || `${parentId}-separator-${index}`,
    label: item.label,
    ...(item.accelerator ? { accelerator: String(item.accelerator) } : {}),
    type: item.submenu ? 'submenu'
      : item.type === 'separator' || item.type === 'checkbox' || item.type === 'radio'
        ? item.type : 'normal',
    enabled: item.enabled,
    checked: item.checked,
    ...(item.submenu ? { submenu: serialize(item.submenu.items, item.id || parentId) } : {}),
  }));
}

function find(items: readonly MenuItem[], id: string): MenuItem | null {
  for (const item of items) {
    if (item.id === id) return item;
    const nested = item.submenu && find(item.submenu.items, id);
    if (nested) return nested;
  }
  return null;
}

/** The single menu button: File, View, Edit and Window as its submenus. */
export const APPLICATION_MENU_ROOT = 'application-menu-root';

export function applicationMenuEntries(menuId: unknown): ApplicationMenuEntry[] {
  const menu = Menu.getApplicationMenu();
  if (!menu || typeof menuId !== 'string') return [];
  if (menuId === APPLICATION_MENU_ROOT) return serialize(menu.items.filter(item => TOP_LEVEL_IDS.has(item.id)), menuId);
  if (!TOP_LEVEL_IDS.has(menuId)) return [];
  const item = menu.getMenuItemById(menuId);
  return item?.submenu ? serialize(item.submenu.items, menuId) : [];
}

export function executeApplicationMenu(itemId: unknown, window: BrowserWindow) {
  const menu = Menu.getApplicationMenu();
  if (!menu || typeof itemId !== 'string') return;
  const item = find(menu.items, itemId);
  if (!item?.click || item.submenu || item.type === 'separator') return;
  item.click(item, window, { triggeredByAccelerator: false } as Electron.KeyboardEvent);
}

export function installApplicationMenu(context: MenuContext) {
  const state = () => context.focusedState();
  const contents = () => state()?.window.webContents;
  const command = context.sendCommand;
  const toggleDevTools = () => { const current = state(); if (!current || !context.toggleWebDevTools(current)) contents()?.toggleDevTools(); };
  const focusedNativeContents = () => {
    const current = state(), focused = webContents.getFocusedWebContents();
    return focused && focused !== current?.window.webContents
      && current?.window.contentView.children.some(view => view.getVisible()
        && 'webContents' in view && view.webContents === focused) ? focused : undefined;
  };
  const history = (action: 'undo' | 'redo') => {
    const native = focusedNativeContents();
    if (native) { native[action](); return; }
    const current = state()?.currentDocument, kind = current?.kind;
    if (kind === 'image') { command(`${kind}:${action}`); return; }
    // The Word and presentation editors keep their own history; Chromium's would only replay prevented DOM input.
    if (officeEditorOf(current)) { command(`office:${action}`); return; }
    if (!state()?.explorerEditTarget) contents()?.[action]();
  };
  const edit = (name: 'cut' | 'copy' | 'paste' | 'select-all') => {
    const current = state();
    if (current?.explorerEditTarget && current.window.webContents.isFocused()) return command(`explorer:${name}`);
    const native = focusedNativeContents(), target = native ?? contents();
    if (name === 'select-all') {
      // Native pages and overlay inputs own all edit commands. A shell Reader
      // still needs a scoped range instead of selecting every split.
      if (native) native.selectAll();
      else if (!current || !context.selectReaderContents(current)) target?.selectAll();
    }
    else target?.[name]();
  };
  const menu = Menu.buildFromTemplate([
    {
      id: 'application-menu-file', label: 'File', submenu: [
        { id: 'menu-editor-commands', label: 'Commands…', accelerator: 'CmdOrCtrl+Shift+P', click: () => command('editor-commands') },
        { type: 'separator' },
        // New: one row for each kind of tab, in the order of the tab strip's buttons, then a window.
        { id: 'menu-new-document', label: 'New Document', accelerator: 'CmdOrCtrl+N', click: () => command('new-document') },
        { id: 'menu-new-web', label: 'New Web Tab', accelerator: 'CmdOrCtrl+T', click: () => command('new-web-tab') },
        { id: 'menu-new-terminal', label: 'New Terminal', click: () => command('new-terminal') },
        { id: 'menu-new-folder-tab', label: 'New Folder Tab', accelerator: 'CmdOrCtrl+Shift+E', click: () => command('new-folder-tab') },
        { id: 'menu-new-window', label: 'New Window', accelerator: 'CmdOrCtrl+Shift+N', click: () => context.createWindow() },
        { type: 'separator' },
        { id: 'menu-open-document', label: 'Open…', accelerator: 'CmdOrCtrl+O', click: () => {
          const current = state();
          if (current) void context.openDocument(current);
        } },
        { id: 'menu-open-folder', label: 'Open Folder…', click: () => command('open-folder') },
        { id: 'menu-location', label: 'Open Location…', click: () => command('focus-location') },
        { id: 'menu-reopen-web', label: 'Reopen Closed Web Tab', accelerator: 'CmdOrCtrl+Shift+T', click: () => command('reopen-web-tab') },
        { type: 'separator' },
        // Out to a file or to paper. "Save as PDF…" is the same command on every tab that can become one.
        { id: 'save', label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => command('save') },
        { id: 'menu-save-as', label: 'Save As…', accelerator: 'CmdOrCtrl+Shift+S', click: () => command('save-as') },
        { id: 'menu-export-pdf', label: `${SAVE_AS_PDF}…`, click: () => command('export-pdf') },
        // The key belongs to the page first (an online editor prints its own document); the page preload sends it on.
        { id: 'menu-print-web', label: 'Print…', accelerator: 'CmdOrCtrl+P', registerAccelerator: false, click: () => command('print-web-page') },
        { type: 'separator' },
        // How this window browses the web.
        { id: 'menu-search-engine', label: 'Search Engine', submenu: SEARCH_ENGINES.map(engine => ({
          id: `search-engine-${engine.id}`, label: engine.label, type: 'radio' as const,
          checked: engine.id === context.searchEngine(), click: () => context.setSearchEngine(engine.id),
        })) },
        { id: 'menu-default-browser', label: 'Set as Default Browser…', click: () => { const current = state(); if (current) context.chooseDefaultBrowser(current); } },
        { id: 'menu-clear-browsing-data', label: 'Clear Browsing Data…', accelerator: 'CmdOrCtrl+Shift+Delete', click: () => command('clear-browsing-data') },
        { type: 'separator' },
        { id: 'menu-close-tab', label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: () => command('close-tab') },
        { type: 'separator' },
        { id: 'menu-quit', label: 'Quit', accelerator: 'CmdOrCtrl+Q', click: () => app.quit() },
      ],
    },
    {
      id: 'application-menu-view', label: 'View', submenu: [
        // What the tab shows.
        { id: 'menu-toggle-surface', label: 'Toggle Reader / Editor', accelerator: 'CmdOrCtrl+E', click: () => command('toggle-surface') },
        { id: 'preview-find', label: FIND, accelerator: 'CmdOrCtrl+F', click: () => command('open-find') },
        { id: 'menu-reload', label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => {
          const current = state();
          if (current) context.reloadWindow(current);
        } },
        { id: 'menu-reload-no-cache', label: 'Reload Without Cache', accelerator: 'CmdOrCtrl+Shift+R', click: () => {
          const current = state(); if (current) context.reloadWindow(current, true);
        } },
        { type: 'separator' },
        // Where things are in the window.
        { id: 'menu-toggle-folder-tools', label: 'Toggle Folder Tools', click: () => command('toggle-folder-tools') },
        { id: 'menu-toggle-terminal', label: 'Toggle Terminal Sessions', accelerator: 'Ctrl+`', click: () => command('toggle-terminal') },
        { id: 'menu-next-tab', label: 'Next Tab', accelerator: 'Ctrl+Tab', click: () => command('next-tab') },
        { id: 'menu-previous-tab', label: 'Previous Tab', accelerator: 'Ctrl+Shift+Tab', click: () => command('previous-tab') },
        { type: 'separator' },
        // How it looks.
        {
          id: 'menu-theme', label: 'Theme', submenu: [...PREVIEW_THEMES.map((theme) => ({
            id: `preview-theme-${theme.id}`,
            label: theme.label,
            type: 'radio' as const,
            checked: theme.id === context.theme(),
            click: () => context.setTheme(theme.id),
          })), { type: 'separator' }, {
            id: 'menu-theme-web', label: 'Apply Theme to Web Pages', type: 'checkbox',
            checked: context.webTheme(), click: () => context.toggleWebTheme(),
          }, {
            // Whether it is checked, and whether there is a site to keep, is told per window when the menu is read (web-theme-menu.ts).
            id: 'menu-theme-web-site', label: 'Keep Original Colors for This Site', type: 'checkbox', checked: false,
            click: () => { const current = state(); if (current) context.toggleWebThemeSite(current); },
          }, { id: 'menu-theme-web-sites', label: 'Sites Keeping Original Colors…', click: () => command('web-theme-sites') }],
        },
        { id: 'menu-markdown-word-wrap', label: 'Markdown Word Wrap', type: 'checkbox', checked: context.markdownWordWrap(),
          click: (item) => { item.checked = context.toggleMarkdownWordWrap(); } },
        // The whole window's size. A tab's own zoom is at the end of its address bar.
        { id: 'menu-zoom-in', label: 'App Zoom In', accelerator: 'CmdOrCtrl+Plus', click: () => context.zoom(1) },
        { id: 'menu-zoom-out', label: 'App Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => context.zoom(-1) },
        { id: 'menu-reset-zoom', label: 'Reset App Zoom', accelerator: 'CmdOrCtrl+0', click: () => context.zoom(0) },
        { type: 'separator' },
        // For looking inside.
        { id: 'menu-memory', label: 'Memory Usage…', click: () => context.showMemory?.() },
        // A web tab is inspected like a page in any browser; other tabs have only the app itself to inspect.
        { id: 'menu-toggle-devtools', label: 'Toggle Developer Tools', accelerator: 'CmdOrCtrl+Shift+I', click: toggleDevTools },
        // Declared twice to give the same command its second, conventional key.
        { id: 'menu-toggle-devtools-f12', label: 'Toggle Developer Tools', accelerator: 'F12', visible: false, click: toggleDevTools },
        { id: 'menu-toggle-app-devtools', label: 'Toggle App Developer Tools', accelerator: 'CmdOrCtrl+Shift+Alt+I', click: () => contents()?.toggleDevTools() },
      ],
    },
    {
      id: 'application-menu-edit', label: 'Edit', submenu: [
        { id: 'menu-undo', label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: () => history('undo') },
        { id: 'menu-redo', label: 'Redo', accelerator: 'CmdOrCtrl+Shift+Z', click: () => history('redo') },
        { type: 'separator' },
        { id: 'menu-cut', label: 'Cut', accelerator: 'CmdOrCtrl+X', click: () => edit('cut') },
        { id: 'menu-copy', label: 'Copy', accelerator: 'CmdOrCtrl+C', click: () => edit('copy') },
        { id: 'menu-paste', label: 'Paste', accelerator: 'CmdOrCtrl+V', click: () => edit('paste') },
        { type: 'separator' },
        { id: 'menu-select-all', label: 'Select All', accelerator: 'CmdOrCtrl+A', click: () => edit('select-all') },
        { type: 'separator' },
        { id: 'menu-language-support', label: 'Language Support…', click: () => command('language-support') },
        { type: 'separator' },
        { id: 'menu-auto-save', label: 'Auto Save', type: 'checkbox', checked: context.autoSave(),
          click: (item) => { item.checked = context.toggleAutoSave(); } },
      ],
    },
    {
      id: 'application-menu-window', label: 'Window', submenu: [
        { id: 'menu-minimize-window', label: 'Minimize', accelerator: 'CmdOrCtrl+M', click: () => state()?.window.minimize() },
        { id: 'menu-toggle-maximize-window', label: 'Toggle Maximize', click: () => {
          const window = state()?.window;
          if (window?.isMaximized()) window.unmaximize();
          else window?.maximize();
        } },
        { id: 'menu-close-window', label: 'Close Window', accelerator: 'CmdOrCtrl+Shift+W', click: () => state()?.window.close() },
      ],
    },
  ]);
  Menu.setApplicationMenu(menu);
}
