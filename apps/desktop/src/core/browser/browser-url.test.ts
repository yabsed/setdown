import { describe, expect, it } from 'vitest';
import { browserNavigation, browserURL, isLocalPageURL, isWebURL, localPageFileURL, localPagePath, localPageURL, NEW_TAB_ADDRESS, viewSourceTarget } from './browser-url';
import { searchURL } from './search-engines';

describe('browser addresses', () => {
  it.each([
    [' example.com/a?q=1 ', 'https://example.com/a?q=1'],
    ['localhost:5173/page', 'http://localhost:5173/page'],
    ['[::1]:8080', 'http://[::1]:8080/'],
    ['https://example.com', 'https://example.com/'],
    ['한글 검색', 'https://www.google.com/search?q=%ED%95%9C%EA%B8%80%20%EA%B2%80%EC%83%89'],
    ['', 'about:blank'],
  ])('normalizes %s at the application boundary', (input, expected) => {
    expect(browserURL(input)).toBe(expected);
  });
  it.each(['javascript:alert(1)', 'file:///etc/passwd', 'file:///home/me/page.html', 'data:text/html,hello',
    'chrome-extension://unknown/page.html', 'https://user:secret@example.com', 'view-source:file:///etc/passwd',
    'view-page:file:///etc/passwd', 'view-page:https://example.com/a.html', 'view-page:file://server/share/a.html'])('rejects privileged or credential-bearing input %s', input => {
    expect(() => browserURL(input)).toThrow();
  });
  it('only persists real HTTP(S) pages', () => {
    expect(isWebURL('https://example.com/path')).toBe(true);
    for (const input of [null, {}, 'about:blank', 'javascript:alert(1)', 'file:///tmp/test', 'not a url']) expect(isWebURL(input)).toBe(false);
  });
  it('tries a typed name over HTTPS first and keeps the same address over HTTP for when that brings no page', () => {
    expect(browserNavigation('example.com/a?q=1')).toEqual({ url: 'https://example.com/a?q=1', fallback: 'http://example.com/a?q=1' });
    expect(browserNavigation('neverssl.com:8080')).toEqual({ url: 'https://neverssl.com:8080/', fallback: 'http://neverssl.com:8080/' });
    // The user wrote the scheme: nothing else is tried.
    expect(browserNavigation('https://example.com/')).toEqual({ url: 'https://example.com/' });
    expect(browserNavigation('http://example.com/')).toEqual({ url: 'http://example.com/' });
  });
  it.each([
    ['192.168.0.1', 'http://192.168.0.1/'], ['192.168.0.1:8080/admin', 'http://192.168.0.1:8080/admin'], ['10.0.0.5/setup', 'http://10.0.0.5/setup'],
    ['printer.local', 'http://printer.local/'], ['nas.lan/files', 'http://nas.lan/files'], ['app.localhost:3000', 'http://app.localhost:3000/'],
    ['router.home.arpa', 'http://router.home.arpa/'], ['nas/', 'http://nas/'], ['nas:5000', 'http://nas:5000/'], ['nas/share?a=1', 'http://nas/share?a=1'],
  ])('opens %s, which cannot have a public certificate, over HTTP at once', (input, expected) => {
    expect(browserNavigation(input)).toEqual({ url: expected });
  });
  it('reads a single word as an address only when this computer knows the name', () => {
    expect(browserURL('nas')).toBe(searchURL('nas'));
    expect(browserNavigation('nas', { localName: host => host === 'nas' })).toEqual({ url: 'http://nas/' });
    expect(browserNavigation('NAS', { localName: host => host === 'nas' })).toEqual({ url: 'http://nas/' });
  });
  it.each(['1.5', '3.14.1', '999.1.1.1', 'what is 1.1.1.1', 'node.js tutorial', 'a b.com'])('searches for %s instead of opening it', input => {
    expect(browserURL(input)).toBe(searchURL(input));
  });
  it('searches with the chosen engine', () => {
    expect(browserURL('setdown editor', { engine: 'duckduckgo' })).toBe('https://duckduckgo.com/?q=setdown%20editor');
    expect(browserURL('한글', { engine: 'naver' })).toBe('https://search.naver.com/search.naver?query=%ED%95%9C%EA%B8%80');
    expect(browserURL('setdown', { engine: 'unknown' as never })).toBe('https://www.google.com/search?q=setdown');
  });
  it('shows the source of a web page, and of nothing else', () => {
    expect(browserURL('view-source:https://example.com/a')).toBe('view-source:https://example.com/a');
    expect(browserURL('view-source:example.com')).toBe('view-source:https://example.com/');
    expect(viewSourceTarget('view-source:https://example.com/a')).toBe('https://example.com/a');
    for (const input of ['https://example.com', 'view-source:about:blank', 'view-source:javascript:alert(1)', null]) expect(viewSourceTarget(input)).toBeNull();
    expect(() => browserURL('view-source:rust tutorial')).toThrow('source');
  });
  it('shows a web page file as a page only under its own prefix; the file address stays the document', () => {
    const page = localPageURL('/home/me/내 문서/보고서 #1.html')!;
    expect(page).toBe('view-page:file:///home/me/%EB%82%B4%20%EB%AC%B8%EC%84%9C/%EB%B3%B4%EA%B3%A0%EC%84%9C%20%231.html');
    expect(isLocalPageURL(page)).toBe(true); expect(browserURL(page)).toBe(page);
    expect(localPagePath(page)).toBe('/home/me/내 문서/보고서 #1.html');
    expect(localPageFileURL(page)).toBe('file:///home/me/%EB%82%B4%20%EB%AC%B8%EC%84%9C/%EB%B3%B4%EA%B3%A0%EC%84%9C%20%231.html');
    expect(localPagePath(localPageURL('C:\\Users\\me\\page.htm')!)).toBe('C:/Users/me/page.htm');
    for (const name of ['/a/page.html', '/a/page.HTM', '/a/page.xhtml', '/a/saved.mhtml', '/a/saved.mht']) expect(localPageURL(name)).not.toBeNull();
    for (const name of ['/a/notes.md', '/a/script.js', '/a/html', 'page.html', '//server/share/page.html', '']) expect(localPageURL(name)).toBeNull();
    for (const input of ['file:///home/me/page.html', 'view-page:file:///home/me/notes.txt', 'view-page:file://host/page.html', 'https://example.com/page.html', null])
      expect(isLocalPageURL(input)).toBe(false);
  });
  it('opens the chosen engine’s front page for a new tab', () => {
    expect(browserURL(NEW_TAB_ADDRESS)).toBe('https://www.google.com/');
    expect(browserNavigation(' About:NewTab ', { engine: 'naver' })).toEqual({ url: 'https://www.naver.com/' });
    expect(browserURL('about:blank')).toBe('about:blank');
  });
});
