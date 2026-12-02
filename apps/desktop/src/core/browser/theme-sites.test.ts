import { expect, test } from 'vitest';
import { sortedThemeSites, themeSite, themeSiteLabel } from './theme-sites';

test('a typed address names its site, and a host alone is an HTTPS site', () => {
  expect(themeSite('mail.example.com')).toBe('https://mail.example.com');
  expect(themeSite('  https://mail.example.com/mail/u/0/#inbox  ')).toBe('https://mail.example.com');
  expect(themeSite('HTTP://Example.org:8080/a?b=c')).toBe('http://example.org:8080');
  expect(themeSite('localhost:3000')).toBe('https://localhost:3000');
  expect(themeSite('http://127.0.0.1:42059/theme')).toBe('http://127.0.0.1:42059');
  // The default port is not part of a site's name.
  expect(themeSite('https://example.org:443')).toBe('https://example.org');
});

test('what names no website is not a site', () => {
  for (const address of ['', '   ', 'two words', 'file:///home/me/page.html', 'about:blank', 'chrome-extension://abc/page.html', 'https://', '://x'])
    expect(themeSite(address), address).toBeNull();
});

test('the list names a site by its host and shows each site once, by name', () => {
  expect(themeSiteLabel('https://mail.example.com')).toBe('mail.example.com');
  expect(themeSiteLabel('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080');
  expect(sortedThemeSites(['https://www.example.org', 'http://127.0.0.1:8080', 'https://mail.example.com', 'https://www.example.org']))
    .toEqual(['http://127.0.0.1:8080', 'https://mail.example.com', 'https://www.example.org']);
});
