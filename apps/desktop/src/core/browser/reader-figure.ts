/**
 * Figures in web Reader: what a page draws with boxes instead of letters. A chart's bars, the boxes and
 * arrows of a diagram, the frame of a card, an icon beside its title.
 *
 * Reader shows an article in its own type and drops the page's styling with it (classes and `style`).
 * A figure is made of that styling alone: a bar is an empty element with a width and a colour. Until
 * 2026-12-02 Reader therefore showed a chart as its numbers, one per line, and nothing said whose they were.
 *
 * The page's side (stampFigures in conversation-reader.ts) writes how each element of a figure is drawn as
 * a list of declarations in READER_STYLE, with sizes relative to the text. This side decides what of that
 * is applied. The article is untrusted page content, so a declaration is applied only when its property is
 * listed here and its value has the listed form: lengths, keywords and colours, never a function that can
 * load or compute something (`url()`, `var()`), and no position outside the figure (Reader's own rule
 * keeps a figure's content inside it).
 */

/** On the copy and in the article: an element the page draws as a figure. Its content keeps its elements. */
export const READER_FIGURE = 'data-setdown-figure';
/** On the copy and in the article: how the page draws an element of a figure, as CSS declarations. */
export const READER_STYLE = 'data-setdown-style';

const LENGTH = '(?:auto|0|-?\\d*\\.?\\d+(?:em|px|%))';
const COLOUR = '(?:#[0-9a-f]{3,8}|rgba?\\([\\d\\s.,%/]+\\)|(?:hsla?|oklch|oklab|lch|lab|color)\\([\\w\\s.,%/-]+\\)|[a-z]+)';
const WORD = '[a-z]+(?:-[a-z]+)*';
const NUMBER = '\\d*\\.?\\d+';
const lengths = (most: number) => new RegExp(`^${LENGTH}(?: ${LENGTH}){0,${most - 1}}$`);
const one = (pattern: string) => new RegExp(`^(?:${pattern})$`, 'i');

/** The properties a figure may carry, each with the form its value must have. */
const ALLOWED: Record<string, RegExp> = {
  display: one('block|inline|inline-block|flex|inline-flex|grid|inline-grid|contents'),
  position: one('relative|absolute'),
  left: lengths(1), top: lengths(1), width: lengths(1), height: lengths(1), 'min-width': lengths(1), 'min-height': lengths(1), 'max-width': one(`none|${LENGTH}`),
  'object-fit': one('contain|cover|none|scale-down|fill'),
  margin: lengths(4), padding: lengths(4), gap: lengths(2), 'border-radius': lengths(4),
  'flex-direction': one('row|row-reverse|column|column-reverse'), 'flex-wrap': one('wrap|nowrap|wrap-reverse'),
  flex: one(`${NUMBER} ${NUMBER} (?:auto|content|${LENGTH})`), 'flex-shrink': one(NUMBER), 'flex-grow': one(NUMBER),
  'justify-content': one(`${WORD}(?: ${WORD})?`), 'align-items': one(`${WORD}(?: ${WORD})?`), 'align-self': one(`${WORD}(?: ${WORD})?`), 'justify-items': one(`${WORD}(?: ${WORD})?`),
  'grid-template-columns': one(`(?:${NUMBER}fr|auto|min-content|max-content)(?: (?:${NUMBER}fr|auto|min-content|max-content)){0,23}`),
  'grid-column': one('(?:auto|span \\d+|\\d+)(?: / (?:auto|span \\d+|\\d+))?'),
  border: one(`${NUMBER}px (?:solid|dashed|dotted|double) ${COLOUR}`),
  'border-top': one(`${NUMBER}px (?:solid|dashed|dotted|double) ${COLOUR}`), 'border-right': one(`${NUMBER}px (?:solid|dashed|dotted|double) ${COLOUR}`),
  'border-bottom': one(`${NUMBER}px (?:solid|dashed|dotted|double) ${COLOUR}`), 'border-left': one(`${NUMBER}px (?:solid|dashed|dotted|double) ${COLOUR}`),
  'background-color': one(COLOUR), color: one(COLOUR), fill: one(COLOUR), stroke: one(COLOUR), 'stroke-width': one(`${NUMBER}(?:px)?`),
  opacity: one(NUMBER), 'font-weight': one('[1-9]00|bold|normal'), 'font-size': one(`${NUMBER}em`), 'font-style': one('italic|normal'),
  'text-align': one('left|right|center|justify|start|end'), 'white-space': one('nowrap|normal|pre-wrap'), 'line-height': one(NUMBER), overflow: one('hidden|visible'),
};

/** The declarations of `css` that a figure may carry, as [property, value] pairs. The others are left out. */
export function figureDeclarations(css: string): [string, string][] {
  const kept: [string, string][] = [];
  for (const declaration of css.split(';')) {
    const colon = declaration.indexOf(':');
    if (colon < 0) continue;
    const property = declaration.slice(0, colon).trim().toLowerCase(), value = declaration.slice(colon + 1).trim().replace(/\s+/g, ' ');
    if (!Object.hasOwn(ALLOWED, property) || value.length > 200 || !ALLOWED[property].test(value) || /url|var|expression|attr|image|calc|env/i.test(value)) continue;
    // Text a page shrinks to nothing or blows up is not a figure's doing.
    if (property === 'font-size' && !(parseFloat(value) >= 0.5 && parseFloat(value) <= 3)) continue;
    kept.push([property, value]);
  }
  return kept;
}

/** The same as one `style` value, for a document that is written out (the exported page). */
export function figureStyle(css: string): string {
  return figureDeclarations(css).map(([property, value]) => `${property}:${value}`).join(';');
}

type Colour = [number, number, number, number];
/** A colour as the browser reports it, as red, green, blue (0–255) and alpha. Another form is not known here. */
function colourOf(value: string): Colour | null {
  const legacy = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+)(%)?)?\s*\)$/.exec(value);
  if (legacy) return [Number(legacy[1]), Number(legacy[2]), Number(legacy[3]), legacy[4] === undefined ? 1 : legacy[5] ? Number(legacy[4]) / 100 : Number(legacy[4])];
  const srgb = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)$/.exec(value);
  return srgb ? [Number(srgb[1]) * 255, Number(srgb[2]) * 255, Number(srgb[3]) * 255, srgb[4] === undefined ? 1 : Number(srgb[4])] : null;
}
/** How far apart two colours are in lightness, from 1 (the same) to 21 (black on white). */
export function colourContrast(one: string, other: string): number | null {
  const a = colourOf(one), b = colourOf(other);
  if (!a || !b) return null;
  const light = (colour: Colour) => {
    const [red, green, blue] = colour.slice(0, 3).map(part => { const share = part / 255; return share <= 0.03928 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  const high = Math.max(light(a), light(b)), low = Math.min(light(a), light(b));
  return (high + 0.05) / (low + 0.05);
}

/**
 * Draw the figures of an article that is in a document: every READER_STYLE inside a READER_FIGURE becomes
 * that element's style, through the style object (a `style` attribute is what the shell's content policy
 * and the sanitizer keep out). Outside a figure the attribute is dropped: the page does not style Reader's text.
 * The declarations are set as important: Reader's theme has rules of its own for a paragraph or a heading,
 * and in a figure the page's drawing stands.
 *
 * Two things only the place it is drawn in can tell:
 * - A figure that paints no background was drawn for the page's. Where its text cannot be read on Reader's
 *   (a light page in a dark theme), it gets the page's background as its own.
 * - Reader's type may be wider than the page's. A column the page gave one width (the names of a chart's
 *   bars) becomes as wide as its widest cell needs, in every row alike.
 */
export function drawFigures(root: ParentNode): void {
  for (const el of Array.from(root.querySelectorAll<HTMLElement | SVGElement>(`[${READER_STYLE}]`))) {
    const css = el.getAttribute(READER_STYLE) ?? '';
    el.removeAttribute(READER_STYLE);
    if (!el.closest(`[${READER_FIGURE}]`)) continue;
    for (const [property, value] of figureDeclarations(css)) el.style.setProperty(property, value, 'important');
  }
  for (const figure of Array.from(root.querySelectorAll<HTMLElement>(`[${READER_FIGURE}]`))) {
    const view = figure.ownerDocument.defaultView, ground = figureDeclarations(`background-color:${figure.getAttribute(READER_FIGURE) ?? ''}`)[0]?.[1];
    if (!view || figure.dataset.setdownDrawn !== undefined) continue;
    figure.dataset.setdownDrawn = '';
    const own = colourOf(view.getComputedStyle(figure).backgroundColor);
    if (ground && !(own && own[3] >= 0.5)) {
      let surface = '';
      for (let node = figure.parentElement; node && !surface; node = node.parentElement) { const colour = colourOf(view.getComputedStyle(node).backgroundColor); if (colour && colour[3] >= 0.5) surface = view.getComputedStyle(node).backgroundColor; }
      const contrast = surface ? colourContrast(view.getComputedStyle(figure).color, surface) : null;
      if (contrast !== null && contrast < 3) {
        figure.style.setProperty('background-color', ground, 'important');
        if (!(parseFloat(view.getComputedStyle(figure).paddingLeft) >= 4)) { figure.style.setProperty('padding', '0.75em', 'important'); figure.style.setProperty('border-radius', '0.5em', 'important'); }
      }
    }
    const columns = new Map<string, HTMLElement[]>();
    for (const cell of Array.from(figure.querySelectorAll<HTMLElement>('*'))) {
      if (!cell.style || cell.style.flexGrow !== '0' || cell.style.flexShrink !== '0' || !/em$/.test(cell.style.flexBasis) || cell.style.whiteSpace !== 'nowrap' || !cell.parentElement) continue;
      const key = `${Array.prototype.indexOf.call(cell.parentElement.children, cell)}|${cell.style.flexBasis}`;
      columns.set(key, (columns.get(key) ?? []).concat(cell));
    }
    for (const cells of columns.values()) {
      if (!cells.some(cell => cell.scrollWidth > cell.clientWidth + 1)) continue;
      const size = parseFloat(view.getComputedStyle(cells[0]).fontSize) || 16, needed = Math.max(...cells.map(cell => cell.scrollWidth)) + 1;
      for (const cell of cells) cell.style.setProperty('flex-basis', `${Math.round(needed / size * 1000) / 1000}em`, 'important');
    }
  }
}
