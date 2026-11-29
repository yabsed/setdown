import { expect, test } from 'vitest';
import { DEFAULT_SEARCH_ENGINE, isSearchEngine, SEARCH_ENGINES, searchEngine, searchHome, searchURL } from './search-engines';

test('every engine has a secure address with one place for the query', () => {
  expect(new Set(SEARCH_ENGINES.map(engine => engine.id)).size).toBe(SEARCH_ENGINES.length);
  for (const engine of SEARCH_ENGINES) {
    expect(engine.url.startsWith('https://')).toBe(true); expect(engine.url.split('%s')).toHaveLength(2);
    expect(new URL(searchURL('a&b=c d#e 한글', engine.id)).href).toContain('a%26b%3Dc%20d%23e%20%ED%95%9C%EA%B8%80');
  }
});
test('an unknown or missing choice searches with the default engine', () => {
  expect(DEFAULT_SEARCH_ENGINE).toBe('google');
  expect(searchURL('x')).toBe('https://www.google.com/search?q=x');
  expect(searchEngine('nowhere' as never).id).toBe('google');
  expect(isSearchEngine('naver')).toBe(true);
  for (const value of ['Google', '', null, 3, 'https://evil.test/?q=%s']) expect(isSearchEngine(value)).toBe(false);
});

test('a new tab opens the chosen engine’s own front page', () => {
  for (const engine of SEARCH_ENGINES) {
    const home = new URL(engine.home);
    expect(home.protocol).toBe('https:'); expect(home.pathname + home.search + home.hash).toBe('/');
    // The front page belongs to the engine that answers the search.
    expect(home.hostname.split('.').slice(-2).join('.')).toBe(new URL(engine.url).hostname.split('.').slice(-2).join('.'));
  }
  expect(searchHome()).toBe('https://www.google.com/'); expect(searchHome('duckduckgo')).toBe('https://duckduckgo.com/');
});
