import MarkdownIt from 'markdown-it';

/**
 * A conversation turn that the page draws in a way a copy cannot read arrives as the Markdown ChatGPT
 * stores for it (core/browser/conversation-data.ts), and a placeholder stands in the article where the
 * turn's body belongs. Raw HTML in the Markdown stays text; the renderer sanitizes the article again.
 */
const markdown = new MarkdownIt({ html: false, linkify: true });
const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Formulas leave as the carriers Reader draws with KaTeX (core/browser/reader-math.ts). Code keeps its backslashes and dollar signs. */
export function renderConversationMarkdown(source: string): string {
  const formulas: { tex: string; display: boolean }[] = [];
  const hold = (tex: string, display: boolean) => `${formulas.push({ tex: tex.trim(), display }) - 1}`;
  const text = source.replace(/[]/g, '').split(/(```[\s\S]*?(?:```|$)|`[^`\n]+`)/).map((part, index) => index % 2 ? part
    : part.replace(/\\\[([\s\S]+?)\\\]|\$\$([\s\S]+?)\$\$|\\\(([\s\S]+?)\\\)/g, (_, block?: string, dollars?: string, inline?: string) =>
      inline !== undefined ? hold(inline, false) : hold(block ?? dollars ?? '', true))).join('');
  return markdown.render(text).replace(/(\d+)/g, (_, index: string) => {
    const formula = formulas[Number(index)];
    return formula ? `<span data-setdown-math="${formula.display ? 'display' : 'inline'}">${escape(formula.tex)}</span>` : '';
  });
}

/** Put each turn's rendered Markdown where the page-side extraction left `<div data-setdown-fill="n"></div>`. */
export function fillConversation(content: string, fills: unknown): string {
  if (!Array.isArray(fills)) return content;
  return fills.slice(0, 50).reduce<string>((html, fill, index) => typeof fill === 'string' && fill.length <= 400_000
    ? html.replace(`<div data-setdown-fill="${index}"></div>`, () => renderConversationMarkdown(fill)) : html, content);
}
