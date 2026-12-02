import { expect, test } from 'vitest';
import type { ApplicationMenuEntry } from '../../protocol/desktop-api';
import { WEB_THEME_SITE, withWebThemeSite } from './web-theme-menu';

const row = (id: string, submenu?: ApplicationMenuEntry[]): ApplicationMenuEntry => ({ id, label: id, type: submenu ? 'submenu' : 'normal', enabled: true, checked: false, ...(submenu ? { submenu } : {}) });
const site = (rows: ApplicationMenuEntry[]): ApplicationMenuEntry | undefined => rows.flatMap(item => item.id === WEB_THEME_SITE ? [item] : item.submenu ? [site(item.submenu)!] : []).find(Boolean);
const view = [row('menu-reload'), row('menu-theme', [row('preview-theme-paper'), row('menu-theme-web'), { ...row(WEB_THEME_SITE), type: 'checkbox', checked: true }, row('menu-theme-web-sites')])];
const settings = { mode: 'app' as const, originalSites: ['https://mail.example.com'] };

test('the row is checked when the site in front keeps its own colours', () => {
  expect(site(withWebThemeSite(view, settings, 'https://mail.example.com'))).toMatchObject({ enabled: true, checked: true });
  expect(site(withWebThemeSite(view, settings, 'https://www.example.org'))).toMatchObject({ enabled: true, checked: false });
});

test('with another kind of tab in front there is no site to keep', () => {
  expect(site(withWebThemeSite(view, settings, null))).toMatchObject({ enabled: false, checked: false });
});

test('the row is found under the menu button too, and no other row changes', () => {
  const root = withWebThemeSite([row('application-menu-view', view)], settings, 'https://mail.example.com');
  expect(site(root)).toMatchObject({ enabled: true, checked: true });
  const changed = withWebThemeSite(view, settings, null);
  expect(changed[0]).toEqual(view[0]);
  expect(changed[1].submenu!.filter(item => item.id !== WEB_THEME_SITE)).toEqual(view[1].submenu!.filter(item => item.id !== WEB_THEME_SITE));
  // The menu that was given is left as it was.
  expect(site(view)).toMatchObject({ enabled: true, checked: true });
});
