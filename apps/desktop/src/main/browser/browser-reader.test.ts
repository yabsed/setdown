import { describe, expect, it } from 'vitest';
import { readerTrace } from './browser-reader';

describe('the line Reader writes about a conversation page', () => {
  it('names the way taken and what each way found, and nothing of the page', () => {
    const line = readerTrace('https://chatgpt.com/c/0a0a0a0a-1111-4222-8333-444444444444?model=x', {
      content: '<div><section><p>The answer the reader was reading.</p></section></div>', title: 'A private title', way: 'pieces', seen: 23,
      tried: [{ way: 'names', turns: 0 }, { way: 'headings', turns: 12, shown: 2, held: 0.13, line: false }, { way: 'stored', error: 'Cannot read properties of undefined (reading \'parentElement\')' },
        { way: 'pieces', turns: 6, shown: 2, held: 1, line: true }],
    });
    expect(line).toBe('[reader] chatgpt.com way=pieces seen=23 names:0/0 headings:12/2/0.13! stored:error(Cannot read properties of undefined (reading \'parentElement\')) pieces:6/2/1');
    expect(line).not.toMatch(/0a0a0a0a|private|answer the reader/);
  });

  it('says how long the extraction took: all of it, the page\'s part, the wait for the stored conversation, and each way', () => {
    const raw = { content: '<p>a</p>', way: 'stored', seen: 9, ms: 1840, waited: 1712,
      tried: [{ way: 'names', turns: 0, ms: 2 }, { way: 'stored', turns: 12, shown: 2, held: 1, line: true, ms: 1795 }] };
    expect(readerTrace('https://chatgpt.com/c/1', raw, 1903.4)).toBe('[reader] chatgpt.com way=stored seen=9 took=1903ms page=1840ms data=1712ms names:0/0@2ms stored:12/2/1@1795ms');
    // Nothing was waited for: no `data`.
    expect(readerTrace('https://chatgpt.com/c/1', { ...raw, waited: 0 }, 60)).toContain(' took=60ms page=1840ms names:');
    expect(readerTrace('https://chatgpt.com/c/1', null, 10_000)).toBe('[reader] chatgpt.com way=none took=10000ms');
  });

  it('says so when nothing could be read', () => {
    expect(readerTrace('https://chatgpt.com/c/1', null)).toBe('[reader] chatgpt.com way=none');
    expect(readerTrace('https://chatgpt.com/c/1', { failed: 'x is not a function' })).toBe('[reader] chatgpt.com way=none error(x is not a function)');
    expect(readerTrace('not an address', { content: '<p>a</p>', way: 'article' })).toBe('[reader]  way=article seen=0');
  });
  it('counts the figures the article keeps as the page drew them', () => {
    const content = '<div><section><p>Text</p><div data-setdown-figure="rgb(255, 255, 255)" data-setdown-style="display:flex"><div data-setdown-style="width:40%"></div></div><div data-setdown-figure="rgb(255, 255, 255)"><p>53</p></div></section></div>';
    expect(readerTrace('https://chatgpt.com/c/1', { content, way: 'headings', seen: 7, tried: [{ way: 'headings', turns: 6, shown: 2, held: 1, line: true }] }))
      .toBe('[reader] chatgpt.com way=headings seen=7 figures=2 headings:6/2/1');
  });
});
