import { EventEmitter } from 'node:events';
import { expect, it } from 'vitest';
import { observeWindowsOnce } from './host-bridge';

/** The part of electron-chrome-extensions 4.9 that the guard is for: its store announces a window
 * whenever a tab is added to a window it does not hold, and its windows API observes each time. */
class Store extends EventEmitter {
  windows = new Set<EventEmitter>(); tabs = new Map<object, EventEmitter>();
  addTab(tab: object, window: EventEmitter) { this.tabs.set(tab, window); if (!this.windows.has(window)) { this.windows.add(window); this.emit('window-added', window); } }
  removeTab(tab: object) { const window = this.tabs.get(tab)!; this.tabs.delete(tab); if (![...this.tabs.values()].includes(window)) this.windows.delete(window); }
}

it('observes a window once however often its last web tab closes and another opens', () => {
  const store = new Store(), created: EventEmitter[] = [];
  store.on('window-added', (window: EventEmitter) => { window.on('focus', () => {}); window.on('resized', () => {}); window.once('closed', () => {}); created.push(window); });
  store.on('tab-added', () => {});
  observeWindowsOnce(store);
  const first = new EventEmitter(), second = new EventEmitter();
  for (let cycle = 0; cycle < 20; cycle++) { const tab = {}; store.addTab(tab, first); store.removeTab(tab); }
  expect(['focus', 'resized', 'closed'].map(name => first.listenerCount(name))).toEqual([1, 1, 1]);
  // Another window is still announced, and other events pass through.
  store.addTab({}, second);
  expect(created).toEqual([first, second]);
  expect(store.emit('tab-added', {})).toBe(true);
});
