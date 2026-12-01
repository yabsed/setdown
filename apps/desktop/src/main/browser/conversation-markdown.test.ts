import { describe, expect, it } from 'vitest';
import { fillConversation, renderConversationMarkdown } from './conversation-markdown';

describe('a conversation turn rendered from its stored Markdown', () => {
  it('renders headings, emphasis, tables, lists and code', () => {
    const html = renderConversationMarkdown('## Title\n\nA **bold** word and `code`.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- one\n- two\n\n```python\nx = "$5 \\( y \\)"\n```');
    for (const part of ['<h2>Title</h2>', '<strong>bold</strong>', '<code>code</code>', '<table>', '<td>2</td>', '<li>one</li>', '<pre><code class="language-python">']) expect(html).toContain(part);
    // Code keeps what looks like a formula.
    expect(html).toContain('$5 \\( y \\)');
    expect(html).not.toContain('data-setdown-math');
  });

  it('hands formulas to Reader as TeX, inline and displayed', () => {
    const html = renderConversationMarkdown('Mass \\(E = mc^2\\) and\n\n\\[\n\\int_0^1 x < 1\n\\]\n\nand $$a & b$$.');
    expect(html).toContain('<span data-setdown-math="inline">E = mc^2</span>');
    expect(html).toContain('<span data-setdown-math="display">\\int_0^1 x &lt; 1</span>');
    expect(html).toContain('<span data-setdown-math="display">a &amp; b</span>');
  });

  it('keeps markup written in a message as text', () => {
    expect(renderConversationMarkdown('<script>alert(1)</script> <img src=x onerror=alert(1)>')).not.toMatch(/<script|<img/);
  });

  it('puts each rendered turn where its placeholder stands, and leaves an article without fills alone', () => {
    const content = '<div><section><h4>You</h4><p>Q</p></section><section><h4>ChatGPT</h4><div data-setdown-fill="0"></div></section></div>';
    expect(fillConversation(content, ['The **answer**.'])).toBe('<div><section><h4>You</h4><p>Q</p></section><section><h4>ChatGPT</h4><p>The <strong>answer</strong>.</p>\n</section></div>');
    expect(fillConversation(content, undefined)).toBe(content);
    expect(fillConversation(content, [42])).toBe(content);
  });
});
