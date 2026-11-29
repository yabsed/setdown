import { expect, it } from 'vitest';
import { readingMenu } from './reading-menu';
it('offers selection actions and only the files the addressed surface can be saved as', () => {
  expect(readingMenu({ selection: 'selected text', link: '', pdf: true }).map(row => row.command)).toEqual(['copy', 'search', 'select-all', 'find', 'export-pdf']);
  expect(readingMenu({ selection: '', link: 'javascript:bad()', markdown: true }).map(row => row.command)).toEqual(['select-all', 'find', 'export-markdown']);
  expect(readingMenu({ selection: '', link: 'https://example.org/' }).map(row => row.command)).toEqual(['open-link', 'open-link-foreground', 'copy-link', 'select-all', 'find']);
});
it('names its rows as a web page names them', () => {
  expect(readingMenu({ selection: '  two\n words ', link: 'https://example.org/', markdown: true, pdf: true, engine: 'Naver' }).map(row => row.label)).toEqual([
    'Open Link in New Tab', 'Open Link in Foreground Tab', 'Copy Link Address', 'Copy', 'Search Naver for “two words”',
    'Select All', 'Find', 'Save as Markdown…', 'Save as PDF…']);
  expect(readingMenu({ selection: 'x'.repeat(41), link: '' })[1].label).toBe(`Search Google for “${'x'.repeat(40)}…”`);
});
it('a PDF offers Find without Select All, with or without a selection', () => {
  expect(readingMenu({ selection: '', link: '', selectAll: false }).map(row => row.command)).toEqual(['find']);
  expect(readingMenu({ selection: 'word', link: '', selectAll: false, pdf: true }).map(row => row.command)).toEqual(['copy', 'search', 'find', 'export-pdf']);
});
