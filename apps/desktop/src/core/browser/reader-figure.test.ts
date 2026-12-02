// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { colourContrast, drawFigures, figureDeclarations, figureStyle, READER_FIGURE, READER_STYLE } from './reader-figure';

describe('figures in web Reader', () => {
  it('keeps the declarations that draw a figure: layout, sizes relative to the text, frames and colours', () => {
    const css = 'display:flex;flex-direction:column;gap:0.5em 0;padding:1em 1.5em 1em 1.5em;border:1px solid rgba(13, 13, 13, 0.1);border-radius:1.25em 1.25em 1.25em 1.25em;'
      + 'background-color:rgb(139, 120, 171);color:rgb(47, 47, 47);width:14.29%;height:2.5em;flex:1 1 0%;font-weight:600;font-size:1.125em;text-align:center;position:absolute;left:0%;top:0%;'
      + 'grid-template-columns:338fr 338fr;min-height:2.375em;object-fit:contain;fill:none;stroke:rgb(16, 163, 127);stroke-width:2px;white-space:nowrap;line-height:1.5;overflow:hidden;opacity:0.6';
    expect(figureDeclarations(css).map(([property]) => property)).toEqual(['display', 'flex-direction', 'gap', 'padding', 'border', 'border-radius', 'background-color', 'color', 'width', 'height',
      'flex', 'font-weight', 'font-size', 'text-align', 'position', 'left', 'top', 'grid-template-columns', 'min-height', 'object-fit', 'fill', 'stroke', 'stroke-width', 'white-space', 'line-height', 'overflow', 'opacity']);
    expect(figureStyle('width: 50% ; COLOR : rgb(1, 2, 3)')).toBe('width:50%;color:rgb(1, 2, 3)');
  });

  it('leaves out what could load something, compute something, leave the figure or make text unreadable', () => {
    for (const css of ['background-image:url(https://example.org/a.png)', 'background-color:url(a)', 'color:var(--x)', 'width:calc(100% + 900px)', 'position:fixed', 'position:sticky', 'z-index:99',
      'font-family:Evil', 'content:"x"', 'transform:scale(9)', 'width:expression(alert(1))', 'left:10vw', 'height:100vh', 'font-size:40em', 'font-size:0.01em', 'font-size:20px', 'display:none',
      'margin:1em 1em 1em 1em 1em', 'border:1px solid url(a)', '}body{color:red', 'color:red}body{color:blue', 'filter:blur(9px)', 'pointer-events:none', 'visibility:hidden', `width:${'1'.repeat(300)}px`]) {
      expect(figureDeclarations(css), css).toEqual([]);
    }
    // One refused declaration does not take the others with it.
    expect(figureStyle('position:fixed;color:rgb(1, 2, 3);background-image:url(a);width:2em')).toBe('color:rgb(1, 2, 3);width:2em');
  });

  it('draws what the page drew inside a figure, over the rules of Reader\'s theme, and nothing outside one', () => {
    document.body.innerHTML = `<div id="article"><div ${READER_FIGURE}="rgb(255, 255, 255)" ${READER_STYLE}="display:flex;color:rgb(47, 47, 47);position:fixed">`
      + `<div id="bar" ${READER_STYLE}="width:14.29%;height:2.5em;background-color:rgb(139, 120, 171);background-image:url(https://example.org/a.png)"></div></div>`
      + `<p id="plain" ${READER_STYLE}="position:absolute;background-color:rgb(255, 0, 0)">text</p></div>`;
    const article = document.getElementById('article')!;
    drawFigures(article);
    const figure = article.firstElementChild as HTMLElement, bar = document.getElementById('bar')!, plain = document.getElementById('plain')!;
    expect(figure.style.display).toBe('flex'); expect(figure.style.getPropertyPriority('display')).toBe('important'); expect(figure.style.position).toBe('');
    expect(bar.style.width).toBe('14.29%'); expect(bar.style.backgroundColor).toBe('rgb(139, 120, 171)'); expect(bar.style.backgroundImage).toBe('');
    expect(plain.getAttribute('style')).toBeNull();
    expect(article.querySelector(`[${READER_STYLE}]`)).toBeNull();
    // A second pass over the same article changes nothing.
    const before = article.innerHTML;
    drawFigures(article);
    expect(article.innerHTML).toBe(before);
  });

  it('gives a figure the page\'s background where its text could not be read on Reader\'s', () => {
    const figure = (surface: string) => {
      document.body.innerHTML = `<div style="background-color:${surface}"><div id="figure" ${READER_FIGURE}="rgb(255, 255, 255)" ${READER_STYLE}="color:rgb(13, 13, 13)"><p>12.6%</p></div></div>`;
      drawFigures(document.body);
      return document.getElementById('figure')!;
    };
    // A light page in a dark theme: dark text on a dark surface.
    const dark = figure('rgb(24, 24, 24)');
    expect(dark.style.backgroundColor).toBe('rgb(255, 255, 255)'); expect(dark.style.padding).toBe('0.75em');
    // The same theme as the page's: the figure stands on Reader's surface as it stood on the page's.
    const light = figure('rgb(250, 250, 250)');
    expect(light.style.backgroundColor).toBe(''); expect(light.style.padding).toBe('');
    expect(colourContrast('rgb(0, 0, 0)', 'rgb(255, 255, 255)')).toBeCloseTo(21, 5);
    expect(colourContrast('rgb(13, 13, 13)', 'rgba(24, 24, 24, 1)')).toBeLessThan(3);
    expect(colourContrast('color(srgb 1 1 1)', 'rgb(0 0 0 / 50%)')).toBeCloseTo(21, 5);
    expect(colourContrast('oklch(0.7 0.1 200)', 'rgb(0, 0, 0)')).toBeNull();
  });
});
