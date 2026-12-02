import { expect, test } from '@playwright/test';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { fixture, evaluatePage, captureNativeMenus, chooseNativeMenu, findOverlay, MATH_ARTICLE } from '../../support/browser/browser-fixture';
import { anonymousConversation, CONVERSATION, paragraphText, signedInConversation, signedOutConversation, storedConversation, UNNAMED, unnamedConversation, EXCHANGES, exchangeConversation, FIGURES, figureConversation } from '../../support/browser/conversation-fixture';
import { CLAUDE, claudeConversation, storedClaudeConversation } from '../../support/browser/claude-fixture';
import { THEME_IDS } from '../../../src/core/theme/theme-catalog';
import { previews } from '../../support/preview/preview-view';
import { nativeInput } from '../../support/electron/native-input';
import { openApplicationMenu } from '../../support/electron/application-menu';

test('reading surfaces offer native copy/search menus and local Markdown PDF export', async () => {
  const f = await fixture();
  try {
    await captureNativeMenus(f.app);
    const menu = async () => f.app.evaluate(async ({ BrowserWindow }) => {
      const view = BrowserWindow.getAllWindows()[0].contentView.children.find(view => view.getVisible()
        && 'webContents' in view && (view as Electron.WebContentsView).webContents.getURL().startsWith('marktex-preview:')) as Electron.WebContentsView;
      const wc = view.webContents; wc.focus();
      const point = await wc.executeJavaScript(`(() => { const p=document.querySelector('.markdown-preview p'); const range=document.createRange(); range.selectNodeContents(p); const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);const r=p.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}; })()`);
      await new Promise<void>(resolve => {
        wc.once('context-menu', () => resolve());
        wc.sendInputEvent({ type: 'mouseDown', ...point, button: 'right', clickCount: 1 });
        wc.sendInputEvent({ type: 'mouseUp', ...point, button: 'right', clickCount: 1 });
      });
    });
    await menu();
    await chooseNativeMenu(f.app, ['Copy']);
    expect(await f.app.evaluate(({ clipboard }) => clipboard.readText())).toContain('Keep the reader intact.');
    await menu(); await chooseNativeMenu(f.app, ['Search Google for “Keep the reader intact.”']);
    await expect(f.page.getByRole('tab', { name: /Google/ })).toBeVisible();
    expect(await f.page.getByRole('textbox', { name: 'Address or file path' }).inputValue()).toContain('search?q=Keep%20the%20reader');
    await f.page.getByRole('tab', { name: /notes.md/ }).click();
    const target = test.info().outputPath('notes.pdf');
    await f.app.evaluate(({ dialog }, target) => { dialog.showSaveDialog = (async () => ({ canceled: false, filePath: target })) as typeof dialog.showSaveDialog; }, target);
    await menu(); await chooseNativeMenu(f.app, ['Save as PDF…']);
    await expect.poll(() => readFile(target).then(data => data.subarray(0, 5).toString()).catch(() => '')).toBe('%PDF-');
    await expect(f.page.getByRole('tab', { name: /notes.md/ })).toHaveAttribute('aria-selected', 'true');
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('web reader searches the visible article and exports its snapshot as Markdown and PDF', async () => {
  const f = await fixture();
  try {
    await captureNativeMenus(f.app);
    await f.page.evaluate(url => window.marktex.openLink(url), `${f.origin}/article`);
    const tab = f.page.getByRole('tab', { name: /Long article/ }); await expect(tab).toBeVisible();
    const id = (await tab.getAttribute('data-tab-id'))!;
    await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
    const reader = f.page.getByRole('region', { name: 'Reader mode', exact: true });
    await expect(reader).toBeVisible();
    await expect(reader.getByRole('button')).toHaveCount(0);
    await f.app.evaluate(({ webContents }, origin) => {
      const wc = webContents.getAllWebContents().find(wc => wc.getURL() === `${origin}/article`)!;
      (globalThis as any).__readerNativeFind = 0;
      const find = wc.findInPage.bind(wc);
      wc.findInPage = (...args) => { (globalThis as any).__readerNativeFind++; return find(...args); };
    }, f.origin);
    await f.page.keyboard.press('Control+f');
    const panel = await findOverlay(f.app);
    const find = panel.getByRole('textbox', { name: 'Find in web page' });
    await expect(find).toBeFocused(); await find.fill('Paragraph ');
    await expect(panel.locator('.find-count')).toHaveText('1 / 40');
    await find.press('Enter'); await expect(panel.locator('.find-count')).toHaveText('2 / 40');
    await find.press('Shift+Enter'); await expect(panel.locator('.find-count')).toHaveText('1 / 40');
    await find.press('Shift+Enter'); await expect(panel.locator('.find-count')).toHaveText('40 / 40');
    await find.fill('Save as Markdown'); await expect(panel.locator('.find-count')).toHaveText('0 / 0');
    await find.fill('Paragraph 39');
    await expect(panel.locator('.find-count')).toHaveText('1 / 1');
    expect(await f.app.evaluate(() => (globalThis as any).__readerNativeFind)).toBe(0);
    expect(await reader.evaluate((element, id) => {
      const highlight = CSS.highlights.get(`reader-${id}-active`)!;
      const range = [...highlight][0] as Range; const rect = range.getBoundingClientRect(), viewport = element.getBoundingClientRect();
      return range.toString() === 'Paragraph 39' && rect.top >= viewport.top && rect.bottom <= viewport.bottom;
    }, id)).toBe(true);
    await find.press('Escape'); await expect(reader).toBeFocused();
    const paragraph = reader.locator('p').filter({ hasText: 'Paragraph 39:' });
    await paragraph.evaluate(p => { const range = document.createRange(); range.selectNodeContents(p); const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range); });
    await paragraph.click({ button: 'right' }); await chooseNativeMenu(f.app, ['Copy']);
    expect(await f.app.evaluate(({ clipboard }) => clipboard.readText())).toContain('Paragraph 39:');
    const markdown = test.info().outputPath('article.md'), pdf = test.info().outputPath('article.pdf');
    await f.app.evaluate(({ dialog }, { markdown, pdf }) => {
      dialog.showSaveDialog = (async (_owner, options) => ({ canceled: false, filePath: options!.defaultPath!.endsWith('.pdf') ? pdf : markdown })) as typeof dialog.showSaveDialog;
    }, { markdown, pdf });
    const openReaderMenu = async () => {
      const generation = await f.app.evaluate(() => (globalThis as any).__browserTestMenuGeneration ?? 0);
      await paragraph.click({ button: 'right' });
      await expect.poll(() => f.app.evaluate(() => (globalThis as any).__browserTestMenuGeneration ?? 0)).toBe(generation + 1);
    };
    await openReaderMenu(); await chooseNativeMenu(f.app, ['Save as Markdown…']);
    await expect.poll(() => readFile(markdown, 'utf8').catch(() => '')).toContain('Paragraph 39:');
    const text = await readFile(markdown, 'utf8'); expect(text).toContain('# The Long Article Title'); expect(text).toContain(`${f.origin}/article`);
    expect(text).not.toContain('Copyright noise');
    await openReaderMenu(); await chooseNativeMenu(f.app, ['Save as PDF…']);
    await expect.poll(() => readFile(pdf).then(data => data.subarray(0, 5).toString()).catch(() => '')).toBe('%PDF-');
    await expect(reader).toBeVisible(); await expect(tab).toHaveAttribute('aria-selected', 'true');
    await rm(pdf);
    await openApplicationMenu(f.page, 'File');
    await expect(f.page.getByRole('menuitem', { name: 'Save as PDF…', exact: true })).toBeEnabled();
    await f.page.getByRole('menuitem', { name: 'Save as PDF…', exact: true }).click();
    await expect.poll(() => readFile(pdf).then(data => data.subarray(0, 5).toString()).catch(() => '')).toBe('%PDF-');
    await f.page.keyboard.press('Control+f'); await find.fill('Paragraph 39');
    await expect(panel.locator('.find-count')).toHaveText('1 / 1');
    await paragraph.dblclick(); await expect(reader).toHaveCount(0);
    await expect.poll(() => f.app.evaluate(() => (globalThis as any).__readerNativeFind)).toBeGreaterThan(0);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('web reader draws each formula of a page once, as the page drew it, and exports it as mathematics', async () => {
  const f = await fixture();
  try {
    await captureNativeMenus(f.app);
    await f.page.evaluate(url => window.marktex.openLink(url), `${f.origin}/article-math`);
    await expect(f.page.getByRole('tab', { name: /Formula article/ })).toBeVisible();
    await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
    const reader = f.page.getByRole('region', { name: 'Reader mode', exact: true });
    await expect(reader).toBeVisible();
    // The page holds every formula three times (MathML, its TeX, the drawing). The reader draws it once from the TeX.
    await expect(reader.locator('span[data-setdown-math] .katex')).toHaveCount(4);
    await expect(reader.locator('.katex-display')).toHaveCount(3);
    const shown = await reader.evaluate(async element => {
      await document.fonts.ready;
      // Text outside a drawn formula that is a formula's source, or the flattened text of its MathML.
      const stray: string[] = [], walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null)
        if (!node.parentElement!.closest('.katex') && (node.data.includes('\\left') || node.data.includes('^{') || node.data.includes('n1/3') || node.data.includes('(n3)'))) stray.push(node.data);
      const box = (node: Element) => node.getBoundingClientRect();
      return {
        stray,
        font: getComputedStyle(element.querySelector('.katex')!).fontFamily.split(',')[0],
        loaded: [...document.fonts].filter(face => face.status === 'loaded').map(face => face.family.replace(/"/g, '')).filter(family => family.startsWith('KaTeX')),
        // What KaTeX writes for assistive technology takes no room beside the drawing.
        hidden: [...element.querySelectorAll('.katex-mathml')].map(node => Math.round(box(node).width)),
        // The root sign and the stretched brackets are SVGs with a calculated height.
        drawings: [...element.querySelectorAll('.katex svg')].map(svg => Math.round(box(svg).height) > 10),
        inline: Math.round(box(element.querySelector('span[data-setdown-math="inline"]')!).width),
        own: [...element.querySelectorAll('math')].filter(math => !math.closest('.katex')).map(math => ({ markup: math.outerHTML, height: Math.round(box(math).height) })),
        paragraph: element.querySelector('p[data-setdown-block]')!.textContent!.slice(0, 14),
      };
    });
    expect(shown.stray).toEqual([]);
    expect(shown.font).toBe('KaTeX_Main');
    expect(shown.loaded).toEqual(expect.arrayContaining(['KaTeX_Main', 'KaTeX_Math']));
    expect(shown.hidden).toEqual([1, 1, 1, 1]);
    expect(shown.drawings.length).toBeGreaterThan(0);
    expect(shown.drawings).not.toContain(false);
    expect(shown.inline).toBeGreaterThan(5);
    expect(shown.inline).toBeLessThan(40);
    // MathML the page wrote itself stays MathML, drawn by Chromium.
    expect(shown.own.map(math => math.markup)).toEqual(['<math><mfrac><mn>1</mn><mn>2</mn></mfrac></math>']);
    expect(shown.own[0].height).toBeGreaterThan(10);
    expect(shown.paragraph).toBe('입력 정수의 비트 길이를 ');
    await f.page.screenshot({ path: test.info().outputPath('reader-formulas.png') });

    const markdown = test.info().outputPath('formulas.md'), pdf = test.info().outputPath('formulas.pdf');
    await f.app.evaluate(({ dialog }, { markdown, pdf }) => {
      dialog.showSaveDialog = (async (_owner, options) => ({ canceled: false, filePath: options!.defaultPath!.endsWith('.pdf') ? pdf : markdown })) as typeof dialog.showSaveDialog;
    }, { markdown, pdf });
    const paragraph = reader.locator('p').filter({ hasText: 'Formula paragraph 11:' });
    const openReaderMenu = async () => {
      const generation = await f.app.evaluate(() => (globalThis as any).__browserTestMenuGeneration ?? 0);
      await paragraph.click({ button: 'right' });
      await expect.poll(() => f.app.evaluate(() => (globalThis as any).__browserTestMenuGeneration ?? 0)).toBe(generation + 1);
    };
    await openReaderMenu(); await chooseNativeMenu(f.app, ['Save as Markdown…']);
    await expect.poll(() => readFile(markdown, 'utf8').catch(() => '')).toContain('Formula paragraph 11:');
    const text = await readFile(markdown, 'utf8');
    expect(text).toContain('입력 정수의 비트 길이를 $' + MATH_ARTICLE.inline + '$이라고 하면');
    for (const formula of [MATH_ARTICLE.heuristic, MATH_ARTICLE.cubic, MATH_ARTICLE.stretched]) expect(text).toContain('$$\n' + formula + '\n$$');
    expect(text).toContain('<math><mfrac><mn>1</mn><mn>2</mn></mfrac></math>');
    // Each formula's source is written once.
    expect(text.split(MATH_ARTICLE.heuristic)).toHaveLength(2);

    await openReaderMenu(); await chooseNativeMenu(f.app, ['Save as PDF…']);
    await expect.poll(() => readFile(pdf).then(data => data.subarray(-64).toString('latin1').includes('%%EOF')).catch(() => false), { timeout: 30_000 }).toBe(true);
    const bytes = await readFile(pdf);
    // The PDF carries the fonts KaTeX drew with, and none of the text of its pages is a formula's source.
    const fonts = new Set(bytes.toString('latin1').match(/KaTeX_[A-Za-z0-9]+-[A-Za-z]+/g) ?? []);
    expect([...fonts]).toEqual(expect.arrayContaining(['KaTeX_Main-Regular', 'KaTeX_Math-Italic']));
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const printedDocument = await pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
    let printed = '';
    for (let number = 1; number <= printedDocument.numPages; number++)
      printed += (await (await printedDocument.getPage(number)).getTextContent()).items.map(item => 'str' in item ? item.str : '').join('') + '\n';
    expect(printed).toContain('Formula paragraph 11:');
    for (const source of ['\\exp', '\\left', '\\frac', '^{']) expect(printed).not.toContain(source);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('Namu reader extracts hashed div layouts, keeps tables and anchors and restores the live paragraph', async () => {
  const f = await fixture();
  try {
    const raster = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ioAAAAASUVORK5CYII=';
    const svgNoise = `<svg viewBox="0 0 24 24"><text>SVG icon noise</text><path d="M0 0h24v24H0z"/></svg>
      <img src="data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%3E%3C/svg%3E" alt="SVG data icon">
      <img src="/icons/decoration.SVG?cache=1" alt="SVG file icon"><img src="/icons/diagram%2Esvgz" alt="Compressed SVG icon">
      <img src="${raster}" srcset="/icons/responsive.svg 2x" alt="Raster illustration">`;
    const markup = `<!doctype html><title>Fixture wiki - 나무위키</title>
        <style>body{margin:0}h1{height:80px}td{padding:12px}.leaf{margin-bottom:28px}</style><h1>Fixture wiki</h1><nav>Site navigation, edit, history</nav>
        <div class="random-root"><table><tr><th>Name</th><th>Value</th></tr><tr><td>Identity</td><td>Preserved table</td></tr></table>${svgNoise}<div id="toc"><a href="#s-1">1. Overview</a><a href="#s-2">2. More</a></div>
        <div class="hash-A"><div class="empty">&nbsp;</div><div class="hash-B"><h2><a id="s-1" href="#toc">1.</a><span id="Overview">Overview<a href="/edit/Fixture?section=1">[편집]</a></span></h2></div></div>
        ${Array.from({ length: 25 }, (_, i) => `<div class="layout-${i}"><div>&nbsp;</div><div class="leaf">Wiki paragraph ${i}: useful content in a leaf div, containing <a href="/w/Other">a wiki link</a>. Reading preserves paragraphs despite changing obfuscated CSS classes.</div></div>`).join('')}
        <h2><a id="s-2" href="#toc">2.</a>More</h2><details><summary>Folded section</summary><div>Folded wiki content must remain readable.</div></details><p id="fn-1">Footnote preserved.</p></div><aside>Recent changes sidebar noise</aside>`;
    let served = 0;
    const fallback = `<!doctype html><title>Fallback article</title><article><h1>Fallback article</h1>${svgNoise}
      ${Array.from({ length: 25 }, (_, i) => `<p>Fallback paragraph ${i}: an ordinary article without wiki section anchors must still filter SVG icons and retain readable text with its raster image. The normal Readability extraction path remains available for this page.</p>`).join('')}</article>`;
    await f.app.context().route('https://namu.wiki/**', route => {
      served++; return route.fulfill({ contentType: 'text/html; charset=utf-8', body: route.request().url().endsWith('/w/Fallback') ? fallback : markup });
    });
    await f.page.evaluate(() => window.marktex.openLink('https://namu.wiki/w/Fixture'));
    await expect(f.page.getByRole('tab', { name: /Fixture wiki/ })).toBeVisible();
    expect(served).toBeGreaterThan(0);
    await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
    const reader = f.page.getByRole('region', { name: 'Reader mode', exact: true }); await expect(reader).toBeVisible();
    await expect(reader.locator('table')).toContainText('Preserved table');
    await expect(reader.locator('p').filter({ hasText: 'Wiki paragraph 20:' })).toBeVisible();
    await expect(reader.locator('a[href="https://namu.wiki/w/Other"]').first()).toBeAttached();
    await expect(reader.locator('details')).toHaveAttribute('open', '');
    await expect(reader.locator('svg')).toHaveCount(0);
    await expect(reader.getByRole('img', { name: /SVG.*icon/ })).toHaveCount(0);
    await expect(reader.getByRole('img', { name: 'Raster illustration' })).toHaveAttribute('src', raster);
    await expect(reader.getByRole('img', { name: 'Raster illustration' })).not.toHaveAttribute('srcset');
    await expect(reader).not.toContainText('SVG icon noise');
    const id = (await f.page.getByRole('tab', { name: /Fixture wiki/ }).getAttribute('data-tab-id'))!;
    const snapshot = await f.page.evaluate(id => window.marktex.browser.readerExtract(id), id);
    expect(snapshot!.article.content).not.toMatch(/<svg\b|data:image\/svg|\.svgz?(?:[?"'\s]|$)/i);
    await expect(reader).not.toContainText('[편집]'); await expect(reader).not.toContainText('Recent changes sidebar noise');
    const paragraph = reader.locator('p').filter({ hasText: 'Wiki paragraph 20:' });
    await paragraph.dblclick(); await expect(reader).toHaveCount(0);
    expect(await evaluatePage(f.app, 'https://namu.wiki/w/Fixture', `(() => { const p=[...document.querySelectorAll('.leaf')].find(p=>p.textContent.startsWith('Wiki paragraph 20:')); const r=p.getBoundingClientRect(); return r.bottom>0 && r.top<innerHeight; })()`)).toBe(true);
    expect(await evaluatePage(f.app, 'https://namu.wiki/w/Fixture', 'document.querySelectorAll("svg").length')).toBe(1);
    await f.page.evaluate(() => window.marktex.openLink('https://namu.wiki/w/Fallback'));
    await expect(f.page.getByRole('tab', { name: /Fallback article/ })).toBeVisible();
    await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
    await expect(reader).toBeVisible(); await expect(reader).toContainText('Fallback paragraph 24:');
    await expect(reader.locator('svg')).toHaveCount(0); await expect(reader).not.toContainText('SVG icon noise');
    await expect(reader.locator('img')).toHaveCount(1);
    await expect(reader.getByRole('img', { name: 'Raster illustration' })).toHaveAttribute('src', raster);
    await expect(reader.getByRole('img', { name: 'Raster illustration' })).not.toHaveAttribute('srcset');
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('a ChatGPT conversation: Reader shows the turn on the reading line with its question, opens at that line and returns to it', async () => {
  test.setTimeout(120_000);
  const f = await fixture(false);
  try {
    // The site's two front ends (test/support/browser/conversation-fixture.ts), served under its own host.
    await f.app.context().route('https://chatgpt.com/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8',
      body: new URL(route.request().url()).pathname.startsWith('/share/') ? signedOutConversation() : signedInConversation(2) }));
    const reader = f.page.locator('.web-reader');
    const paragraphsOf = (answer: number) => `Answer ${answer} paragraph`;
    /** The turns Reader shows, each under the page's speaker heading, with nothing of the others and none of the page's controls. */
    const shows = async (answers: number[]) => {
      await expect(reader).toBeVisible();
      await expect(reader.locator('h1').first()).toContainText(CONVERSATION.title);
      await expect(reader.locator('h4')).toHaveText(answers.flatMap(() => [CONVERSATION.you, CONVERSATION.assistant]));
      for (const answer of [1, 2, 3]) {
        if (!answers.includes(answer)) { await expect(reader).not.toContainText(paragraphsOf(answer)); await expect(reader).not.toContainText(CONVERSATION.prompts[answer - 1].split('\n')[0]); continue; }
        await expect(reader).toContainText(CONVERSATION.prompts[answer - 1].split('\n')[0]);
        await expect(reader).toContainText(paragraphText(answer, 0)); await expect(reader).toContainText(paragraphText(answer, CONVERSATION.lengths[answer - 1] - 1));
      }
      for (const noise of CONVERSATION.noise) await expect(reader).not.toContainText(noise);
      await expect(reader).not.toContainText('not loaded');
      await expect(reader.locator('button, svg')).toHaveCount(0);
    };
    /** The paragraph on Reader's reading line. */
    const readerLine = () => reader.evaluate(el => {
      const golden = el.getBoundingClientRect().top + el.clientHeight * 0.372;
      const hit = [...el.querySelectorAll('[data-setdown-block]')].find(block => { const rect = block.getBoundingClientRect(); return rect.top <= golden && rect.bottom > golden; });
      return hit?.textContent?.trim().slice(0, 22) ?? '';
    });
    /** Bring a paragraph into Reader's view and double-click it; where it stood in the pane. */
    const leaveAt = async (paragraph: string) => {
      const target = reader.locator('[data-setdown-block]', { hasText: paragraph }).first();
      await target.scrollIntoViewIfNeeded();
      const ratio = await target.evaluate(el => { const pane = el.closest('.web-reader')!.getBoundingClientRect(); return (el.getBoundingClientRect().top - pane.top) / pane.height; });
      await target.dblclick(); await expect(reader).toHaveCount(0);
      return ratio;
    };
    const pageRatio = (url: string, marker: string) => evaluatePage<number>(f.app, url, `document.querySelector('[data-marker="${marker}"]').getBoundingClientRect().top / innerHeight`);
    /** Each wheel the page heard: [vertical distance, came from the reader's wheel]. */
    const heard = (url: string) => evaluatePage<[number, boolean][]>(f.app, url, 'window.wheels.map(wheel => [Math.abs(wheel.y), wheel.trusted])');

    // Signed in: turns deep inside a pane that scrolls, the earliest two not loaded. The second answer is the
    // longest, and Readability alone kept only that one, whatever answer the page showed.
    const signedIn = 'https://chatgpt.com/c/fixture';
    await f.page.evaluate(url => window.marktex.openLink(url), signedIn);
    await expect(f.page.getByRole('tab', { name: /Hash tables/ })).toBeVisible();
    await expect.poll(() => evaluatePage<number>(f.app, signedIn, 'document.readyState === "complete" ? document.querySelectorAll("[data-testid^=conversation-turn-]").length : 0')).toBe(6);
    /** Scroll the pane until a paragraph stands on the page's reading line; what the window then shows. */
    const stand = (marker: string) => evaluatePage<{ marker: string; pane: number; page: number; turns: number[] }>(f.app, signedIn, `(() => {
      const pane = document.querySelector('.pane'), golden = innerHeight * 0.372;
      pane.scrollTop += document.querySelector('[data-marker="${marker}"]').getBoundingClientRect().top - golden + 5;
      const hit = [...document.querySelectorAll('[data-marker]')].find(p => { const rect = p.getBoundingClientRect(); return rect.top <= golden && rect.bottom > golden; });
      const turns = [...document.querySelectorAll('[data-testid^=conversation-turn-]')].map((turn, index) => { const rect = turn.getBoundingClientRect(); return rect.bottom > 40 && rect.top < innerHeight - 40 ? index : -1; });
      return { marker: hit ? hit.dataset.marker : '', pane: pane.scrollTop, page: scrollY, turns: turns.filter(index => index >= 0) };
    })()`);
    // The window shows the third answer alone: Reader shows it with its question, and nothing of the longer second answer.
    let before = await stand('3-5');
    expect(before).toMatchObject({ marker: '3-5', page: 0, turns: [5] }); expect(before.pane).toBeGreaterThan(1000);
    await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
    await shows([3]);
    await expect.poll(readerLine).toContain('Answer 3 paragraph 5:');
    // Back at another paragraph of that answer: the pane takes the place, since the page cannot scroll.
    let ratio = await leaveAt('Answer 3 paragraph 9:');
    await expect.poll(async () => Math.abs(await pageRatio(signedIn, '3-9') - ratio)).toBeLessThan(0.02);
    expect(await evaluatePage<number[]>(f.app, signedIn, '[scrollY, document.querySelector(".pane").scrollTop]')).toEqual([0, expect.any(Number)]);
    // The place stays once the page is shown again: what tells a conversation page that its reader scrolled must not scroll it.
    await f.page.waitForTimeout(1200);
    expect(Math.abs(await pageRatio(signedIn, '3-9') - ratio)).toBeLessThan(0.02);
    expect(await heard(signedIn)).toEqual([[0, true]]);

    // The window shows the end of the first answer, the second question and the start of its answer, and the
    // reading line stands on the second answer: Reader shows that answer with its question and nothing of the
    // first. (Until 2026-12-02 it showed every turn of the window; its reader asked for the one being read alone.)
    before = await stand('2-0');
    expect(before).toMatchObject({ marker: '2-0', turns: [1, 2, 3] });
    await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
    await shows([2]);
    await expect.poll(readerLine).toContain('Answer 2 paragraph 0:');
    ratio = await leaveAt('Answer 2 paragraph 6:');
    await expect.poll(async () => Math.abs(await pageRatio(signedIn, '2-6') - ratio)).toBeLessThan(0.02);
    await f.page.waitForTimeout(1200);
    expect(Math.abs(await pageRatio(signedIn, '2-6') - ratio)).toBeLessThan(0.02);
    expect(await heard(signedIn)).toEqual([[0, true], [0, true]]);

    // The same turns in the window, with the reading line on the end of the first answer: the first exchange alone,
    // written as the page shows it, and nothing of the question and the answer below the line.
    before = await stand('1-11');
    expect(before).toMatchObject({ marker: '1-11', turns: [1, 2, 3] });
    await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
    await shows([1]);
    await expect(reader.locator('strong', { hasText: CONVERSATION.bold })).toHaveCount(1);
    await expect(reader.locator('p', { hasText: 'First question' }).locator('br')).toHaveCount(1);
    await expect(reader.locator('p', { hasText: CONVERSATION.card })).toHaveCount(1);
    await expect(reader.locator('pre code')).toHaveText(CONVERSATION.code);
    // That paragraph is the exchange's last, and Reader ends with it: it stands in Reader's window, on the reading
    // line or as near to it as the end of the article allows.
    await expect.poll(() => reader.evaluate(el => {
      const box = el.getBoundingClientRect(), golden = box.top + el.clientHeight * 0.372;
      const block = [...el.querySelectorAll('[data-setdown-block]')].find(candidate => candidate.textContent?.trim().startsWith('Answer 1 paragraph 11:'));
      if (!block) return 'absent';
      const rect = block.getBoundingClientRect();
      if (rect.top <= golden && rect.bottom > golden) return 'on the line';
      return rect.top >= box.top && rect.bottom <= box.bottom && rect.top > golden && el.scrollTop >= el.scrollHeight - el.clientHeight - 1 ? 'below the line, at the end' : 'elsewhere';
    })).toMatch(/^on the line$|^below the line, at the end$/);
    ratio = await leaveAt('Answer 1 paragraph 6:');
    await expect.poll(async () => Math.abs(await pageRatio(signedIn, '1-6') - ratio)).toBeLessThan(0.02);
    expect(await evaluatePage<number>(f.app, signedIn, 'document.querySelector(".pane").scrollTop')).toBeLessThan(before.pane - 200);
    await f.page.waitForTimeout(1200);
    expect(Math.abs(await pageRatio(signedIn, '1-6') - ratio)).toBeLessThan(0.02);
    expect(await heard(signedIn)).toEqual([[0, true], [0, true], [0, true]]);

    // Signed out: turns are list items of a page that scrolls and holds itself at its last message.
    const signedOut = 'https://chatgpt.com/share/fixture';
    await f.page.evaluate(url => window.marktex.openLink(url), signedOut);
    const atEnd = 'scrollY > 1000 && Math.abs(scrollY + innerHeight - document.documentElement.scrollHeight) < 2';
    // The tab's page exists a moment after the link is opened.
    await expect.poll(() => evaluatePage<boolean>(f.app, signedOut, atEnd).catch(() => false)).toBe(true);
    await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
    await shows([3]);
    // The page stood at the end of its last answer, and so does Reader.
    await expect.poll(() => reader.locator('p', { hasText: 'Answer 3 paragraph 11:' }).evaluate(el => {
      const pane = el.closest('.web-reader')!.getBoundingClientRect(), rect = el.getBoundingClientRect();
      return rect.bottom > pane.top && rect.top < pane.bottom;
    })).toBe(true);
    // The page undoes a place set by script a quarter of a second later, until it hears its reader's wheel.
    ratio = await leaveAt('Answer 3 paragraph 2:');
    await expect.poll(async () => Math.abs(await pageRatio(signedOut, '3-2') - ratio)).toBeLessThan(0.02);
    await f.page.waitForTimeout(1200);
    expect(Math.abs(await pageRatio(signedOut, '3-2') - ratio)).toBeLessThan(0.02);
    expect(await evaluatePage<boolean>(f.app, signedOut, atEnd)).toBe(false);
    expect(await heard(signedOut)).toEqual([[0, true]]);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('a ChatGPT conversation on the signed-in front end of 2026-12: Reader shows the one exchange on the reading line, at once and without asking the site', async () => {
  test.setTimeout(120_000);
  const f = await fixture(false);
  try {
    // The structure a reader's own page had on 2026-12-02 (test/support/browser/conversation-fixture.ts): each
    // exchange in an element of its own, turns without a box. Reader then showed whichever exchange the page
    // listed first, or the whole conversation, after two to four seconds of waiting for the site.
    const own = '2a2a2a2a-1111-4222-8333-444444444444', page = `https://chatgpt.com/c/${own}`, asked: string[] = [];
    await f.app.context().route('https://chatgpt.com/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path.startsWith('/api/') || path.startsWith('/backend-api/')) { asked.push(path); return route.fulfill({ status: 404, body: '' }); }
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: exchangeConversation() });
    });
    const reader = f.page.locator('.web-reader');
    await f.page.evaluate(url => window.marktex.openLink(url), page);
    await expect(f.page.getByRole('tab', { name: /Hash tables/ })).toBeVisible();
    await expect.poll(() => evaluatePage<number>(f.app, page, 'document.readyState === "complete" ? document.querySelectorAll("[data-marker]").length : 0').catch(() => 0)).toBeGreaterThan(50);
    expect(await evaluatePage<number>(f.app, page, 'document.querySelectorAll("[data-testid^=conversation-turn-], [data-message-author-role], [data-turn]").length')).toBe(0);
    // A turn's wrapper has no box of its own.
    expect(await evaluatePage<number>(f.app, page, 'document.querySelector(".wrap").getBoundingClientRect().height')).toBe(0);
    const stand = (marker: string) => evaluatePage<string>(f.app, page, `(() => {
      const pane = document.querySelector('.pane'), golden = innerHeight * 0.372;
      pane.scrollTop += document.querySelector('[data-marker="${marker}"]').getBoundingClientRect().top - golden + 5;
      const hit = [...document.querySelectorAll('[data-marker]')].find(p => { const rect = p.getBoundingClientRect(); return rect.top <= golden && rect.bottom > golden; });
      return hit ? hit.dataset.marker : '';
    })()`);
    /** Reader holds one exchange: the question and its answer whole, under the page's speaker headings, and nothing else of the page. */
    const shows = async (answer: number) => {
      await expect(reader).toBeVisible();
      await expect(reader.locator('h4')).toHaveText([CONVERSATION.you, CONVERSATION.assistant]);
      await expect(reader).toContainText(CONVERSATION.prompts[answer - 1].split('\n')[0]);
      await expect(reader).toContainText(paragraphText(answer, 0)); await expect(reader).toContainText(paragraphText(answer, CONVERSATION.lengths[answer - 1] - 1));
      for (const other of [1, 2, 3].filter(number => number !== answer)) { await expect(reader).not.toContainText(`Answer ${other} paragraph`); await expect(reader).not.toContainText(CONVERSATION.prompts[other - 1].split('\n')[0]); }
      for (const noise of [...CONVERSATION.noise, EXCHANGES.thought, EXCHANGES.stray, 'Top note', 'decoration']) await expect(reader).not.toContainText(noise);
      await expect(reader.locator('button, svg')).toHaveCount(0);
    };
    const readerLine = () => reader.evaluate(el => {
      const golden = el.getBoundingClientRect().top + el.clientHeight * 0.372;
      const hit = [...el.querySelectorAll('[data-setdown-block]')].find(block => { const rect = block.getBoundingClientRect(); return rect.top <= golden && rect.bottom > golden; });
      return hit?.textContent?.trim().slice(0, 22) ?? '';
    });
    // In the middle of the longest answer, the second: not the first exchange and not the last.
    expect(await stand('2-14')).toBe('2-14');
    await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
    await shows(2);
    await expect.poll(readerLine).toContain('Answer 2 paragraph 14:');
    await f.page.getByRole('button', { name: 'Exit reader mode' }).click(); await expect(reader).toHaveCount(0);
    // The window shows the end of the second answer, the third question and the start of its answer; the reading line is on that answer.
    expect(await stand('3-0')).toBe('3-0');
    await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
    await shows(3);
    await f.page.getByRole('button', { name: 'Exit reader mode' }).click(); await expect(reader).toHaveCount(0);
    // The reading line on a question: the question and the answer it got.
    expect(await evaluatePage<boolean>(f.app, page, `(() => {
      const pane = document.querySelector('.pane'), golden = innerHeight * 0.372, bubble = document.querySelectorAll('.bubble')[1];
      pane.scrollTop += bubble.getBoundingClientRect().top - golden + 5;
      const rect = bubble.getBoundingClientRect(); return rect.top <= golden && rect.bottom > golden;
    })()`)).toBe(true);
    await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
    await shows(2);
    await f.page.getByRole('button', { name: 'Exit reader mode' }).click(); await expect(reader).toHaveCount(0);
    // The first exchange, written as the page shows it.
    expect(await stand('1-6')).toBe('1-6');
    await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
    await shows(1);
    await expect(reader.locator('strong', { hasText: CONVERSATION.bold })).toHaveCount(1);
    await expect(reader.locator('pre code')).toHaveText(CONVERSATION.code);
    // The page says who speaks and holds the text: the site was asked nothing, at the key or ahead of it.
    await f.page.waitForTimeout(3500);
    expect(asked).toEqual([]);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('a ChatGPT conversation that only the site can tell apart: the site is asked before Reader\'s key, and the key does not wait for it', async () => {
  test.setTimeout(120_000);
  const f = await fixture(false);
  try {
    // A reader's own conversation takes two requests and two to four seconds (from a reader's log, 2026-12-02).
    // Until then they were made when the key was pressed, and Reader appeared after them.
    const own = '3b3b3b3b-1111-4222-8333-444444444444', page = `https://chatgpt.com/c/${own}`, asked: string[] = [], SLOW = 1500;
    await f.app.context().route('https://chatgpt.com/**', async route => {
      const path = new URL(route.request().url()).pathname, json = (body: unknown) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
      if (path.startsWith('/api/') || path.startsWith('/backend-api/')) { asked.push(path); await new Promise(resolve => setTimeout(resolve, SLOW)); }
      if (path === '/api/auth/session') return json({ accessToken: 'fixture-token' });
      if (path === `/backend-api/conversation/${own}`) return json(storedConversation());
      if (path.startsWith('/api/') || path.startsWith('/backend-api/')) return route.fulfill({ status: 404, body: '' });
      // No attribute names a turn and no heading says who speaks.
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: anonymousConversation('signed-in') });
    });
    const reader = f.page.locator('.web-reader');
    await f.page.evaluate(url => window.marktex.openLink(url), page);
    await expect(f.page.getByRole('tab', { name: /Hash tables/ })).toBeVisible();
    await expect.poll(() => evaluatePage<number>(f.app, page, 'document.readyState === "complete" ? document.querySelectorAll("[data-marker]").length : 0').catch(() => 0)).toBeGreaterThan(50);
    // Nothing is pressed. The page stands still, and the site is asked; its answer is kept in the page.
    await expect.poll(() => asked, { timeout: 20_000 }).toEqual(['/api/auth/session', `/backend-api/conversation/${own}`]);
    await expect.poll(() => evaluatePage<boolean>(f.app, page, `!!window[Symbol.for('setdown.conversation')]?.data`), { timeout: 20_000 }).toBe(true);
    const marker = await evaluatePage<string>(f.app, page, `(() => {
      const pane = document.querySelector('.pane'), golden = innerHeight * 0.372;
      pane.scrollTop += document.querySelector('[data-marker="2-14"]').getBoundingClientRect().top - golden + 5;
      const hit = [...document.querySelectorAll('[data-marker]')].find(p => { const rect = p.getBoundingClientRect(); return rect.top <= golden && rect.bottom > golden; });
      return hit ? hit.dataset.marker : '';
    })()`);
    expect(marker).toBe('2-14');
    // The key: one exchange, told apart by the site's record, sooner than the site could answer once.
    const began = Date.now();
    await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
    await expect(reader.locator('h4')).toHaveText(['You said:', 'ChatGPT said:']);
    expect(Date.now() - began).toBeLessThan(SLOW);
    await expect(reader).toContainText(CONVERSATION.prompts[1]); await expect(reader).toContainText(paragraphText(2, 0)); await expect(reader).toContainText(paragraphText(2, 29));
    await expect(reader).not.toContainText('Answer 1 paragraph'); await expect(reader).not.toContainText('Answer 3 paragraph');
    // Another place in the conversation: the same record serves, and the site is not asked again.
    await f.page.getByRole('button', { name: 'Exit reader mode' }).click(); await expect(reader).toHaveCount(0);
    await evaluatePage<number>(f.app, page, `(() => { const pane = document.querySelector('.pane'); pane.scrollTop += document.querySelector('[data-marker="3-5"]').getBoundingClientRect().top - innerHeight * 0.372 + 5; return pane.scrollTop; })()`);
    const again = Date.now();
    await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
    await expect(reader.locator('h4')).toHaveText(['You said:', 'ChatGPT said:']);
    expect(Date.now() - again).toBeLessThan(SLOW);
    await expect(reader).toContainText(paragraphText(3, 5)); await expect(reader).not.toContainText('Answer 2 paragraph');
    expect(asked).toHaveLength(2);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('a ChatGPT answer with figures: Reader draws a chart\'s bars, a diagram\'s boxes and a card\'s frame and icon as the page draws them', async () => {
  test.setTimeout(120_000);
  const f = await fixture(false);
  try {
    // Until 2026-12-02 Reader dropped every style of the page, and with it what the page draws by style alone:
    // a chart was its numbers, one per line; a diagram was a list of lines; an icon stood alone above its title.
    const own = '4c4c4c4c-1111-4222-8333-444444444444', page = `https://chatgpt.com/c/${own}`;
    await f.app.context().route('https://chatgpt.com/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path.startsWith('/api/') || path.startsWith('/backend-api/')) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: figureConversation() });
    });
    const reader = f.page.locator('.web-reader');
    await f.page.evaluate(url => window.marktex.openLink(url), page);
    await expect(f.page.getByRole('tab', { name: /Hash tables/ })).toBeVisible();
    await expect.poll(() => evaluatePage<number>(f.app, page, 'document.readyState === "complete" ? document.querySelectorAll("[data-marker]").length : 0').catch(() => 0)).toBeGreaterThan(20);
    // The reading line on the chart's first bar.
    expect(await evaluatePage<boolean>(f.app, page, `(() => {
      const pane = document.querySelector('.pane'), golden = innerHeight * 0.372, row = document.querySelector('.bar-row');
      pane.scrollTop += row.getBoundingClientRect().top - golden + 12;
      const rect = row.getBoundingClientRect(); return rect.top <= golden && rect.bottom > golden;
    })()`)).toBe(true);
    // What the page draws, asked of the page: a web tab is drawn in the application's theme, which changes the
    // colours a page names. Reader carries what is drawn.
    const shown = await evaluatePage<{ fill: string; name: string; text: string; box: string; last: string; arrow: string; icons: string[]; keys: string[]; track: string; parts: string[]; count: string }>(f.app, page, `(() => {
      const style = (selector, property) => getComputedStyle(document.querySelector(selector))[property];
      return { fill: style('.bar-fill', 'backgroundColor'), name: style('.bar-name', 'color'), text: style('.card', 'color'), box: style('.flow-box', 'backgroundColor'), last: style('.flow-box.last', 'backgroundColor'), arrow: style('.flow-arrow', 'color'),
        icons: [...document.querySelectorAll('.icon circle')].map(circle => getComputedStyle(circle).stroke), keys: [style('.dot.series-0', 'backgroundColor'), style('.dot.series-1', 'backgroundColor')], track: style('.track', 'backgroundColor'),
        parts: [style('.part-0', 'backgroundColor'), style('.part-1', 'backgroundColor'), style('.part-2', 'backgroundColor')], count: style('.segment', 'color') };
    })()`);
    // The page draws these in colours of their own, each different from the next.
    expect(new Set([shown.fill, shown.box, shown.last, shown.track, ...shown.parts]).size).toBe(7); expect(shown.keys[0]).not.toBe(shown.keys[1]); expect(shown.icons).toHaveLength(2); expect(shown.icons[0]).not.toBe(shown.icons[1]);
    await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
    await expect(reader).toBeVisible();
    await expect(reader.locator('h4')).toHaveText([CONVERSATION.you, CONVERSATION.assistant]);
    await expect(reader).toContainText(FIGURES.prompt);
    await expect(reader).toContainText(paragraphText(1, 0)); await expect(reader).toContainText(paragraphText(1, 23));
    await expect(reader.locator('.web-reader-column')).not.toHaveClass(/pending/);
    const drawn = await reader.evaluate((el, { FIGURES, shown }) => {
      type Box = { left: number; right: number; top: number; bottom: number; width: number; height: number };
      const box = (node: { getBoundingClientRect(): DOMRect }): Box => { const rect = node.getBoundingClientRect(); return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height }; };
      const words = (node: Element) => { const range = document.createRange(); range.selectNodeContents(node); return box(range); };
      const style = (node: Element) => getComputedStyle(node);
      /** Where these words are written, whatever stands beside them in their element. */
      const written = (root: Element, text: string) => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), range = document.createRange();
        while (walker.nextNode()) if (walker.currentNode.nodeValue!.trim() === text) { range.selectNodeContents(walker.currentNode); break; }
        return box(range);
      };
      const figures = [...el.querySelectorAll<HTMLElement>('[data-setdown-figure]')].filter(figure => !figure.parentElement!.closest('[data-setdown-figure]'));
      const figureOf = (text: string) => figures.find(figure => figure.textContent!.includes(text))!;
      const all = (root: Element) => [...root.querySelectorAll<HTMLElement>('*')];
      /** The innermost element whose text is this. */
      const saying = (root: Element, text: string) => all(root).filter(node => node.textContent!.trim() === text).at(-1)!;
      const painted = (root: Element, colour: string) => all(root).filter(node => style(node).backgroundColor === colour);
      const size = (node: Element) => parseFloat(style(node).fontSize);
      const bars = figureOf(FIGURES.bars.title), fills = painted(bars, shown.fill);
      const flow = figureOf(FIGURES.flow[0]), boxes = FIGURES.flow.map(step => { let node = saying(flow, step); while (node.parentElement !== flow) node = node.parentElement!; return node; });
      const cards = figureOf(FIGURES.cards[0].title), chart = figureOf(FIGURES.chart.title), seats = figureOf(FIGURES.seats.title);
      const forged = [...el.querySelectorAll('p')].find(paragraph => paragraph.textContent!.includes(FIGURES.forged))!, plain = [...el.querySelectorAll('p')].find(paragraph => paragraph.textContent!.startsWith('Answer 1 paragraph 0:'))!;
      const golden = el.getBoundingClientRect().top + el.clientHeight * 0.372;
      return {
        figures: figures.length, marks: el.querySelectorAll('[data-setdown-style]').length, question: !!el.querySelector('section')!.querySelector('[data-setdown-figure]'),
        line: box(bars).top <= golden && box(bars).bottom > golden,
        bars: {
          frame: [style(bars).borderTopWidth, style(bars).borderTopStyle, parseFloat(style(bars).borderTopLeftRadius) > 4, box(bars).width > box(el.querySelector('.web-reader-content')!).width - 2],
          title: { weight: style(saying(bars, FIGURES.bars.title)).fontWeight, size: size(saying(bars, FIGURES.bars.title)) / size(bars), words: saying(bars, FIGURES.bars.title).tagName },
          fills: fills.map(fill => ({ ...box(fill), letters: fill.textContent!.trim().length, radius: parseFloat(style(fill).borderTopLeftRadius) > 2 })),
          rows: FIGURES.bars.rows.map(([name, value], index) => ({ name: words(saying(bars, name)), value: words(saying(bars, value)), fill: box(fills[index]), colour: style(saying(bars, name)).color, weight: style(saying(bars, value)).fontWeight })),
          inside: box(bars), source: saying(bars, 'Example Library')?.tagName,
        },
        flow: {
          boxes: boxes.map((node, index) => ({ box: box(node), words: words(node), colour: style(node).backgroundColor, weight: style(node).fontWeight, edge: style(node).borderTopWidth, text: FIGURES.flow[index] })),
          arrows: all(flow).filter(node => node.textContent!.trim() === '↓' && !node.children.length).map(node => ({ words: words(node), colour: style(node).color })), inside: box(flow),
        },
        cards: FIGURES.cards.map((card, index) => {
          const title = saying(cards, card.title); let frame = title; while (frame.parentElement !== cards && style(frame).borderTopWidth === '0px') frame = frame.parentElement!;
          const icon = cards.querySelectorAll('svg')[index];
          return { frame: box(frame), edge: style(frame).borderTopWidth, title: words(title), weight: style(title).fontWeight, icon: icon ? box(icon) : null, colour: icon ? style(icon).color : '', stroke: icon ? style(icon.querySelector('circle')!).stroke : '', em: icon ? box(icon).width / size(title) : 0, text: words(saying(cards, card.text)) };
        }),
        chart: {
          keys: FIGURES.chart.keys.map(([name], index) => { const dot = painted(chart, shown.keys[index]).filter(node => !node.textContent!.trim() && Math.abs(box(node).width - box(node).height) < 0.5)[0]; return { dot: dot ? box(dot) : null, round: dot ? style(dot).borderTopLeftRadius : '', name: written(chart, name) }; }),
          fills: shown.keys.flatMap(colour => painted(chart, colour).filter(node => !node.textContent!.trim() && box(node).width - box(node).height > 0.5).map(fill => ({ share: box(fill).width / box(fill.parentElement!).width, track: style(fill.parentElement!).backgroundColor, top: box(fill).top }))).sort((one, other) => one.top - other.top).map(fill => ({ share: fill.share, track: fill.track })),
          edge: style(chart).borderTopWidth,
        },
        seats: FIGURES.seats.parts.map(([count], index) => { const part = painted(seats, shown.parts[index])[0]; return { box: box(part), words: words(part), colour: style(saying(seats, String(count))).color }; }),
        forged: { figure: !!forged.closest('[data-setdown-figure]'), attribute: forged.hasAttribute('data-setdown-style'), position: style(forged).position, ground: style(forged).backgroundColor, size: size(forged) / size(plain), inline: forged.getAttribute('style') },
      };
    }, { FIGURES, shown });
    // Five figures, each drawn once; what said how to draw them is used up; the question's bubble is not a figure.
    expect(drawn.figures).toBe(5); expect(drawn.marks).toBe(0); expect(drawn.question).toBe(false);
    // Reader opens where the reader was: on the chart.
    expect(drawn.line).toBe(true);
    const near = (value: number, wanted: number, by: number) => expect(Math.abs(value - wanted), `${value} near ${wanted}`).toBeLessThanOrEqual(by);
    const overlap = (one: { top: number; bottom: number }, other: { top: number; bottom: number }) => Math.min(one.bottom, other.bottom) - Math.max(one.top, other.top);
    // The bar chart: its frame, its title in the size the page gave it, and on each line a name, a bar and a value.
    expect(drawn.bars.frame).toEqual(['1px', 'solid', true, true]);
    expect(Number(drawn.bars.title.weight)).toBeGreaterThanOrEqual(600); near(drawn.bars.title.size, 18 / 16, 0.02);
    expect(drawn.bars.fills).toHaveLength(2);
    for (const fill of drawn.bars.fills) { expect(fill.letters).toBe(0); expect(fill.radius).toBe(true); expect(fill.height).toBeGreaterThan(24); }
    // The bars are as long as their shares: 100 to 14.2857.
    near(drawn.bars.fills[0].width / drawn.bars.fills[1].width, 7, 0.15);
    for (const row of drawn.bars.rows) {
      expect(overlap(row.name, row.fill)).toBeGreaterThan(8); expect(overlap(row.value, row.fill)).toBeGreaterThan(8);
      expect(row.name.right).toBeLessThanOrEqual(row.fill.left + 1); expect(row.value.left).toBeGreaterThanOrEqual(row.fill.right - 1);
      expect(row.colour).toBe(shown.name); expect(Number(row.weight)).toBeGreaterThanOrEqual(600);
      expect(row.value.right).toBeLessThanOrEqual(drawn.bars.inside.right);
    }
    // Both bars begin at one place and both values end at one place.
    near(drawn.bars.rows[0].fill.left, drawn.bars.rows[1].fill.left, 1); near(drawn.bars.rows[0].value.right, drawn.bars.rows[1].value.right, 1);
    expect(drawn.bars.source).toBe('CITE');
    // The diagram: each box painted, its words in its middle, an arrow between two boxes in the middle of the figure.
    expect(drawn.flow.boxes).toHaveLength(4); expect(drawn.flow.arrows).toHaveLength(3);
    drawn.flow.boxes.forEach((step, index) => {
      near((step.words.left + step.words.right) / 2, (step.box.left + step.box.right) / 2, 2);
      expect(step.colour, step.text).toBe(index === 3 ? shown.last : shown.box); expect(step.edge).toBe(index === 3 ? '1px' : '0px');
      expect(Number(step.weight)).toBe(index === 0 || index === 3 ? 700 : 400);
      expect(step.box.height - step.words.height).toBeGreaterThan(16);
      if (index) expect(step.box.top).toBeGreaterThan(drawn.flow.boxes[index - 1].box.bottom);
    });
    for (const arrow of drawn.flow.arrows) { near((arrow.words.left + arrow.words.right) / 2, (drawn.flow.inside.left + drawn.flow.inside.right) / 2, 2); expect(arrow.colour).toBe(shown.arrow); }
    // The cards: side by side, each with its frame; the icon in its colour, beside its title, as large as the page drew it.
    expect(drawn.cards[1].frame.left).toBeGreaterThan(drawn.cards[0].frame.right); near(drawn.cards[0].frame.top, drawn.cards[1].frame.top, 1); near(drawn.cards[0].frame.width, drawn.cards[1].frame.width, 1);
    drawn.cards.forEach((card, index) => {
      expect(card.edge).toBe('1px'); expect(Number(card.weight)).toBeGreaterThanOrEqual(600);
      expect(card.icon).not.toBeNull(); expect(card.stroke).toBe(shown.icons[index]);
      near(card.em, 20 / 16, 0.05);
      expect(overlap(card.icon!, card.title)).toBeGreaterThan(8); expect(card.icon!.right).toBeLessThanOrEqual(card.title.left);
      expect(card.text.top).toBeGreaterThanOrEqual(card.title.bottom - 1);
    });
    // The chart outside any frame: its legend's dots, and each bar as long as its share of its track.
    expect(drawn.chart.edge).toBe('0px');
    for (const key of drawn.chart.keys) { expect(key.dot).not.toBeNull(); expect(key.dot!.width).toBeGreaterThan(6); expect(parseFloat(key.round)).toBeGreaterThan(3); expect(overlap(key.dot!, key.name)).toBeGreaterThan(4); expect(key.dot!.right).toBeLessThanOrEqual(key.name.left); }
    expect(drawn.chart.fills.map(fill => Math.round(fill.share * 100))).toEqual(FIGURES.chart.groups.flatMap(([, first, second]) => [first, second]));
    for (const fill of drawn.chart.fills) expect(fill.track).toBe(shown.track);
    // The bar of segments: each as wide as its share, its number in its middle, in white.
    near(drawn.seats[0].box.width / drawn.seats[2].box.width, 53 / 19, 0.12); near(drawn.seats[1].box.width / drawn.seats[2].box.width, 48 / 19, 0.12);
    for (const part of drawn.seats) {
      expect(part.box.height).toBeGreaterThan(28); expect(part.colour).toBe(shown.count);
      near((part.words.left + part.words.right) / 2, (part.box.left + part.box.right) / 2, 2); near((part.words.top + part.words.bottom) / 2, (part.box.top + part.box.bottom) / 2, 3);
    }
    near(drawn.seats[0].box.top, drawn.seats[2].box.top, 1); expect(drawn.seats[1].box.left).toBeGreaterThan(drawn.seats[0].box.right);
    // What the page itself wrote in Reader's marks is not taken: that paragraph is text like the others.
    expect(drawn.forged).toEqual({ figure: false, attribute: false, position: 'static', ground: 'rgba(0, 0, 0, 0)', size: 1, inline: null });
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('a ChatGPT conversation whose markup says nothing is read through the conversation ChatGPT stores', async () => {
  test.setTimeout(120_000);
  const f = await fixture(false);
  try {
    const own = '11111111-2222-4333-8444-555555555555', shared = '66666666-7777-4888-8999-aaaaaaaaaaaa', asked: string[] = [];
    // On the shared page the last answer is drawn inside a closed shadow root: on the screen, and in no copy of the document.
    const hollow = signedOutConversation().replace('</body>', `<script>(() => { const body = document.querySelector('#assistant-3 [data-assistant-markdown-root]'), host = document.createElement('div');
      body.replaceWith(host); host.attachShadow({ mode: 'closed' }).append(body); })();</script></body>`);
    await f.app.context().route('https://chatgpt.com/**', route => {
      const request = route.request(), path = new URL(request.url()).pathname, json = (body: unknown) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
      if (path.startsWith('/api/') || path.startsWith('/backend-api/')) asked.push(`${path} ${request.headers().authorization ?? ''}`.trim());
      if (path === '/api/auth/session') return json(request.headers().referer?.includes('/share/') ? {} : { accessToken: 'fixture-token' });
      if (path === `/backend-api/conversation/${own}`) return request.headers().authorization === 'Bearer fixture-token' ? json(storedConversation()) : route.fulfill({ status: 401, body: '' });
      if (path === `/backend-api/share/${shared}`) return json(storedConversation());
      if (path.startsWith('/api/') || path.startsWith('/backend-api/')) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: path.startsWith('/share/') ? hollow : anonymousConversation('signed-in') });
    });
    const reader = f.page.locator('.web-reader');

    // No attribute names a turn and no heading says who speaks: the stored messages are found on the page by their text.
    const page = `https://chatgpt.com/c/${own}`;
    await f.page.evaluate(url => window.marktex.openLink(url), page);
    await expect(f.page.getByRole('tab', { name: /Hash tables/ })).toBeVisible();
    await expect.poll(() => evaluatePage<number>(f.app, page, 'document.readyState === "complete" ? document.querySelectorAll("[data-marker]").length : 0').catch(() => 0)).toBeGreaterThan(50);
    expect(await evaluatePage<number>(f.app, page, 'document.querySelectorAll("[data-testid^=conversation-turn-], [data-message-author-role], h4").length')).toBe(0);
    const marker = await evaluatePage<string>(f.app, page, `(() => {
      const pane = document.querySelector('.pane'), golden = innerHeight * 0.372;
      pane.scrollTop += document.querySelector('[data-marker="3-5"]').getBoundingClientRect().top - golden + 5;
      const hit = [...document.querySelectorAll('[data-marker]')].find(p => { const rect = p.getBoundingClientRect(); return rect.top <= golden && rect.bottom > golden; });
      return hit ? hit.dataset.marker : '';
    })()`);
    expect(marker).toBe('3-5');
    await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
    await expect(reader).toBeVisible();
    await expect(reader.locator('h4')).toHaveText(['You said:', 'ChatGPT said:']);
    await expect(reader).toContainText(CONVERSATION.prompts[2]); await expect(reader).toContainText(paragraphText(3, 0)); await expect(reader).toContainText(paragraphText(3, 11));
    await expect(reader).not.toContainText('Answer 2 paragraph'); await expect(reader).not.toContainText('Answer 1 paragraph');
    for (const noise of CONVERSATION.noise) await expect(reader).not.toContainText(noise);
    await expect.poll(() => reader.evaluate(el => {
      const golden = el.getBoundingClientRect().top + el.clientHeight * 0.372;
      const hit = [...el.querySelectorAll('[data-setdown-block]')].find(block => { const rect = block.getBoundingClientRect(); return rect.top <= golden && rect.bottom > golden; });
      return hit?.textContent?.trim().slice(0, 22) ?? '';
    })).toContain('Answer 3 paragraph 5:');
    expect(asked).toEqual(['/api/auth/session', `/backend-api/conversation/${own} Bearer fixture-token`]);
    // Entering again asks nothing: the page has not changed.
    await f.page.getByRole('button', { name: 'Exit reader mode' }).click(); await expect(reader).toHaveCount(0);
    await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
    await expect(reader).toContainText(paragraphText(3, 11));
    expect(asked).toHaveLength(2);

    // A turn on the screen that no copy can read is given the text ChatGPT stores for it, rendered from its Markdown.
    const share = `https://chatgpt.com/share/${shared}`;
    await f.page.evaluate(url => window.marktex.openLink(url), share);
    await expect.poll(() => evaluatePage<boolean>(f.app, share, 'scrollY > 500 && Math.abs(scrollY + innerHeight - document.documentElement.scrollHeight) < 2').catch(() => false)).toBe(true);
    expect(await evaluatePage<string>(f.app, share, 'document.querySelector("#assistant-3").textContent')).not.toContain('Answer 3 paragraph');
    await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
    await expect(reader).toBeVisible();
    await expect(reader.locator('h4')).toHaveText([CONVERSATION.you, CONVERSATION.assistant]);
    await expect(reader).toContainText(CONVERSATION.prompts[2]);
    await expect(reader.locator('h2')).toHaveText('Heading of answer 3');
    await expect(reader.locator('p', { hasText: 'Answer 3 paragraph' })).toHaveCount(CONVERSATION.lengths[2]);
    await expect(reader).not.toContainText('Answer 2 paragraph');
    expect(asked.slice(2)).toEqual(['/api/auth/session', `/backend-api/share/${shared}`]);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('a ChatGPT conversation is read from what the window shows when its markup names nothing this code knows, a part of it, or nothing at all', async () => {
  test.setTimeout(180_000);
  const f = await fixture(false);
  try {
    const unnamed = '0a0a0a0a-1111-4222-8333-444444444444', partial = '0b0b0b0b-1111-4222-8333-444444444444';
    const blind = '0c0c0c0c-1111-4222-8333-444444444444', listed = '0d0d0d0d-1111-4222-8333-444444444444', asked: string[] = [];
    const pages: Record<string, string> = {
      // The recording of 2026-12-01: a signed-in page none of whose names this code knew. Readability kept its longest answer.
      // Its third answer holds a chart: each bar a row with its name at one end and its value at the other.
      [`/share/${unnamed}`]: unnamedConversation().replace('Heading of answer 3</h2>', `Heading of answer 3</h2><div style="width: 420px">`
        + `<div style="display: flex; justify-content: space-between"><div>Load factor</div><div>0.75</div></div><div style="height: 6px; background: #ccc"><div style="height: 6px; width: 75%; background: #36c"></div></div>`
        + `<div style="display: flex; justify-content: space-between"><div>Buckets in use</div><div>12 of 16</div></div><div style="height: 6px; background: #ccc"></div></div>`),
      // Only the questions carry a name this code knows.
      [`/c/${partial}`]: signedInConversation(0).replace(/ data-testid="conversation-turn-\d+" data-turn="assistant"/g, ''),
      // No name, no heading, and no stored conversation to read.
      [`/c/${blind}`]: anonymousConversation('signed-in'),
      // The same, where the turns are items of a list that stands beside a notice of the page.
      [`/share/${listed}`]: anonymousConversation('signed-out').replace('<ol class="x9"', '<div class="notice">Notice of the shared page.</div><ol class="x9"'),
    };
    await f.app.context().route('https://chatgpt.com/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/auth/session') { asked.push(path); return route.fulfill({ contentType: 'application/json', body: '{}' }); }
      if (path.startsWith('/api/') || path.startsWith('/backend-api/')) { asked.push(path); return route.fulfill({ status: 404, body: '' }); }
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: pages[path] ?? '<!doctype html><title>None</title>' });
    });
    const reader = f.page.locator('.web-reader');
    const readerLine = () => reader.evaluate(el => {
      const golden = el.getBoundingClientRect().top + el.clientHeight * 0.372;
      const hit = [...el.querySelectorAll('[data-setdown-block]')].find(block => { const rect = block.getBoundingClientRect(); return rect.top <= golden && rect.bottom > golden; });
      return hit?.textContent?.trim().slice(0, 22) ?? '';
    });
    const open = async (url: string) => {
      await f.page.evaluate(address => window.marktex.openLink(address), url);
      await expect.poll(() => evaluatePage<number>(f.app, url, 'document.readyState === "complete" ? document.querySelectorAll("[data-marker]").length : 0').catch(() => 0)).toBeGreaterThan(50);
    };
    /** Scroll the page's pane until a paragraph stands on the reading line. */
    const stand = async (url: string, marker: string) => expect(await evaluatePage<string>(f.app, url, `(() => {
      const pane = document.querySelector('.pane'), golden = innerHeight * 0.372;
      pane.scrollTop += document.querySelector('[data-marker="${marker}"]').getBoundingClientRect().top - golden + 5;
      const hit = [...document.querySelectorAll('[data-marker]')].find(p => { const rect = p.getBoundingClientRect(); return rect.top <= golden && rect.bottom > golden; });
      return hit ? hit.dataset.marker : '';
    })()`)).toBe(marker);
    const enter = async () => { await f.page.getByRole('button', { name: 'Enter reader mode' }).click(); await expect(reader).toBeVisible(); };
    const leave = async () => { await f.page.getByRole('button', { name: 'Exit reader mode' }).click(); await expect(reader).toHaveCount(0); };
    /** Reader holds these answers whole, each with its question, and nothing of the others. */
    const holds = async (answers: number[], questions = true) => {
      for (const answer of [1, 2, 3]) {
        if (!answers.includes(answer)) { await expect(reader).not.toContainText(`Answer ${answer} paragraph`); continue; }
        await expect(reader).toContainText(paragraphText(answer, 0)); await expect(reader).toContainText(paragraphText(answer, CONVERSATION.lengths[answer - 1] - 1));
        if (questions) await expect(reader).toContainText(CONVERSATION.prompts[answer - 1].split('\n')[0]);
      }
      for (const noise of CONVERSATION.noise) await expect(reader).not.toContainText(noise);
    };

    // Names this code does not know, and a heading before each turn: every answer is shown where the window stands on
    // it, the first and the third as well as the second, which is the longest.
    let url = `https://chatgpt.com/share/${unnamed}`;
    await open(url);
    expect(await evaluatePage<number>(f.app, url, 'document.querySelectorAll("[data-testid^=conversation-turn-], [data-conversation-transcript]").length')).toBe(0);
    for (const answer of [3, 1, 2]) {
      await stand(url, `${answer}-5`);
      await enter();
      await expect(reader.locator('h4')).toHaveText([UNNAMED.you, UNNAMED.assistant]);
      await holds([answer]);
      await expect.poll(readerLine).toContain(`Answer ${answer} paragraph 5:`);
      // The chart is drawn as the page draws it: a bar's name and its value at the two ends of one line, the bar under them filled to its share.
      if (answer === 3) {
        await expect(reader.locator('[data-setdown-figure]')).toHaveCount(1);
        const chart = await reader.locator('[data-setdown-figure]').evaluate(figure => {
          const all = [...figure.querySelectorAll<HTMLElement>('*')], saying = (text: string) => all.filter(node => node.textContent!.trim() === text).at(-1)!.getBoundingClientRect();
          const bare = all.filter(node => !node.textContent!.trim()), fill = bare.find(node => bare.includes(node.parentElement!))!;
          const name = saying('Load factor'), value = saying('0.75'), bar = fill.parentElement!.getBoundingClientRect();
          return { line: Math.min(name.bottom, value.bottom) - Math.max(name.top, value.top), apart: value.left - name.right, under: bar.top - name.bottom, share: fill.getBoundingClientRect().width / bar.width,
            wide: bar.width / figure.getBoundingClientRect().width, tall: bar.height, tracks: bare.length - 1, lines: ['Buckets in use', '12 of 16'].map(text => saying(text).top) };
        });
        expect(chart.line).toBeGreaterThan(8); expect(chart.apart).toBeGreaterThan(100); expect(chart.under).toBeGreaterThanOrEqual(-1);
        expect(Math.abs(chart.share - 0.75)).toBeLessThan(0.01); expect(chart.wide).toBeGreaterThan(0.98); expect(chart.tall).toBeGreaterThan(3); expect(chart.tracks).toBe(2);
        expect(Math.abs(chart.lines[0] - chart.lines[1])).toBeLessThan(2);
      }
      await leave();
    }
    expect(asked).toEqual([]);

    // Questions named and answers not: the window stands on an answer, which the named turns leave out.
    url = `https://chatgpt.com/c/${partial}`;
    await open(url);
    expect(await evaluatePage<number>(f.app, url, 'document.querySelectorAll("[data-testid^=conversation-turn-]").length')).toBe(3);
    await stand(url, '3-5');
    await enter();
    await expect(reader.locator('h4')).toHaveText([CONVERSATION.you, CONVERSATION.assistant]);
    await holds([3]);
    await expect.poll(readerLine).toContain('Answer 3 paragraph 5:');
    await leave();
    expect(asked).toEqual([]);

    // Nothing named and nothing stored: the piece of the page the window stands on, which is that answer.
    url = `https://chatgpt.com/c/${blind}`;
    await open(url);
    expect(await evaluatePage<number>(f.app, url, 'document.querySelectorAll("[data-testid^=conversation-turn-], [data-message-author-role], h4").length')).toBe(0);
    await stand(url, '3-5');
    await enter();
    await expect(reader.locator('h4')).toHaveCount(0);
    await holds([3], false);
    await expect.poll(readerLine).toContain('Answer 3 paragraph 5:');
    await leave();
    expect(asked).toEqual(['/api/auth/session']);
    await stand(url, '1-5');
    await enter();
    await holds([1], false);
    await expect.poll(readerLine).toContain('Answer 1 paragraph 5:');
    await leave();

    // The same where the turns cannot be told from the page around them: the whole conversation, at the place the
    // window shows, and its list of turns not drawn as a numbered list.
    url = `https://chatgpt.com/share/${listed}`;
    await f.page.evaluate(address => window.marktex.openLink(address), url);
    await expect.poll(() => evaluatePage<boolean>(f.app, url, 'scrollY > 500 && Math.abs(scrollY + innerHeight - document.documentElement.scrollHeight) < 2').catch(() => false)).toBe(true);
    const line = await evaluatePage<string>(f.app, url, `(() => { const golden = innerHeight * 0.372;
      const hit = [...document.querySelectorAll('[data-marker]')].find(p => { const rect = p.getBoundingClientRect(); return rect.top <= golden && rect.bottom > golden; });
      return hit ? hit.textContent.trim().slice(0, 22) : ''; })()`);
    expect(line).toContain('Answer 3 paragraph');
    await enter();
    await holds([1, 2, 3]);
    await expect(reader).not.toContainText('Notice of the shared page.');
    await expect(reader.locator('li', { hasText: 'Answer 3 paragraph 0:' })).toHaveCount(0);
    // The page stands at its end, with its message box below the last answer; Reader ends with the answer. The
    // paragraph on the page's reading line is in Reader's window, on its reading line or as near as its end allows.
    await expect.poll(() => reader.evaluate((el, wanted) => {
      const box = el.getBoundingClientRect(), golden = box.top + el.clientHeight * 0.372;
      const block = [...el.querySelectorAll('[data-setdown-block]')].find(candidate => candidate.textContent?.trim().startsWith(wanted));
      if (!block) return 'absent';
      const rect = block.getBoundingClientRect();
      if (rect.top <= golden && rect.bottom > golden) return 'on the line';
      return rect.top >= box.top && rect.bottom <= box.bottom && rect.top > golden && el.scrollTop >= el.scrollHeight - el.clientHeight - 1 ? 'below the line, at the end' : 'elsewhere';
    }, line)).toMatch(/^on the line$|^below the line, at the end$/);
    // The article grows above the place (a picture that learns its size late) and the browser moves the scroll with
    // it. Nobody scrolled: leaving returns to the paragraph the page stood on, not to the one Reader's line is on now.
    const scrolledTo = await reader.evaluate(el => el.scrollTop);
    await reader.evaluate(el => { const spacer = document.createElement('div'); spacer.style.height = '140px'; el.querySelector('[data-setdown-block]')!.before(spacer); });
    await expect.poll(() => reader.evaluate(el => el.scrollTop)).toBeGreaterThan(scrolledTo + 100);
    await f.page.waitForTimeout(300);
    await leave();
    expect(await evaluatePage<string>(f.app, url, `(() => { const golden = innerHeight * 0.372;
      const hit = [...document.querySelectorAll('[data-marker]')].find(p => { const rect = p.getBoundingClientRect(); return rect.top <= golden && rect.bottom > golden; });
      return hit ? hit.textContent.trim().slice(0, 22) : ''; })()`)).toBe(line);
    expect(asked.slice(1)).toEqual(['/api/auth/session', `/backend-api/share/${listed}`]);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('a ChatGPT conversation: Reader holds what the window shows where the page keeps its conversation outside its main, or names one turn alone', async () => {
  test.setTimeout(180_000);
  const f = await fixture(false);
  try {
    const beside = '1a1a1a1a-1111-4222-8333-444444444444', besideBlind = '1b1b1b1b-1111-4222-8333-444444444444', single = '1c1c1c1c-1111-4222-8333-444444444444';
    // The recording of 2026-12-02, made with every earlier way in the build: three of the four ways looked for the
    // conversation inside the page's first main. A page whose first main is another part of it left them all
    // empty-handed, and an article finder chose the longest answer in the document, whatever the window showed.
    const outside = (html: string) => {
      const moved = html.replace('<main><div><div class="pane"', '<main style="flex: none; width: 0; overflow: hidden"><p>Another part of the page.</p></main><div style="flex: 1; min-width: 0"><div><div class="pane"')
        .replace('</div></div></div></main></div><script>', '</div></div></div></div></div><script>');
      expect(moved).not.toBe(html); expect(moved.match(/<main/g)).toHaveLength(1); expect(moved.match(/<\/main>/g)).toHaveLength(1);
      return moved;
    };
    const pages: Record<string, string> = {
      // Names this code does not know, a heading before each turn, and the conversation outside the main.
      [`/c/${beside}`]: outside(unnamedConversation()),
      // The same with no heading either, and no stored conversation: nothing but the window says what to read.
      [`/c/${besideBlind}`]: outside(anonymousConversation('signed-in')),
      // One turn alone carries a name this code knows, the second answer. Nothing stands beside it in its slot,
      // so no neighbour gives the others away: only the article tells that it is not what the window shows.
      [`/c/${single}`]: signedInConversation(0).replace(/ data-testid="conversation-turn-(\d+)" data-turn="[a-z]+"/g, (all, number: string) => number === '4' ? all : ''),
    };
    const asked: string[] = [];
    await f.app.context().route('https://chatgpt.com/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/auth/session') { asked.push(path); return route.fulfill({ contentType: 'application/json', body: '{}' }); }
      if (path.startsWith('/api/') || path.startsWith('/backend-api/')) { asked.push(path); return route.fulfill({ status: 404, body: '' }); }
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: pages[path] ?? '<!doctype html><title>None</title>' });
    });
    const reader = f.page.locator('.web-reader');
    const readerLine = () => reader.evaluate(el => {
      const golden = el.getBoundingClientRect().top + el.clientHeight * 0.372;
      const hit = [...el.querySelectorAll('[data-setdown-block]')].find(block => { const rect = block.getBoundingClientRect(); return rect.top <= golden && rect.bottom > golden; });
      return hit?.textContent?.trim().slice(0, 22) ?? '';
    });
    const pageLine = (url: string) => evaluatePage<string>(f.app, url, `(() => { const golden = innerHeight * 0.372;
      const hit = [...document.querySelectorAll('[data-marker]')].find(p => { const rect = p.getBoundingClientRect(); return rect.top <= golden && rect.bottom > golden; });
      return hit ? hit.dataset.marker : ''; })()`);
    const open = async (url: string) => {
      await f.page.evaluate(address => window.marktex.openLink(address), url);
      await expect.poll(() => evaluatePage<number>(f.app, url, 'document.readyState === "complete" ? document.querySelectorAll("[data-marker]").length : 0').catch(() => 0)).toBeGreaterThan(50);
    };
    const stand = async (url: string, marker: string) => {
      await evaluatePage(f.app, url, `(() => { const pane = document.querySelector('.pane'); pane.scrollTop += document.querySelector('[data-marker="${marker}"]').getBoundingClientRect().top - innerHeight * 0.372 + 5; })()`);
      expect(await pageLine(url)).toBe(marker);
    };
    const enter = async () => { await f.page.getByRole('button', { name: 'Enter reader mode' }).click(); await expect(reader).toBeVisible(); };
    const leave = async () => { await f.page.getByRole('button', { name: 'Exit reader mode' }).click(); await expect(reader).toHaveCount(0); };
    /** Reader holds the answer the window stands on, whole, and none of the others; then the page is where it was. */
    const reads = async (url: string, answer: number, speakers: string[] | null) => {
      await stand(url, `${answer}-5`);
      await enter();
      for (const other of [1, 2, 3]) {
        if (other !== answer) { await expect(reader).not.toContainText(`Answer ${other} paragraph`); continue; }
        await expect(reader).toContainText(paragraphText(answer, 0)); await expect(reader).toContainText(paragraphText(answer, CONVERSATION.lengths[answer - 1] - 1));
      }
      if (speakers) { await expect(reader.locator('h4')).toHaveText(speakers); await expect(reader).toContainText(CONVERSATION.prompts[answer - 1].split('\n')[0]); }
      await expect(reader).not.toContainText('Another part of the page.');
      for (const noise of CONVERSATION.noise) await expect(reader).not.toContainText(noise);
      await expect.poll(readerLine).toContain(`Answer ${answer} paragraph 5:`);
      await leave();
      await expect.poll(() => pageLine(url)).toBe(`${answer}-5`);
    };

    let url = `https://chatgpt.com/c/${beside}`;
    await open(url);
    expect(await evaluatePage<boolean>(f.app, url, 'document.querySelector("main").contains(document.querySelector("[data-marker]"))')).toBe(false);
    // The third and the first answer: the second is the longest, the one an article finder keeps.
    for (const answer of [3, 1, 2]) await reads(url, answer, [UNNAMED.you, UNNAMED.assistant]);
    expect(asked).toEqual([]);

    url = `https://chatgpt.com/c/${besideBlind}`;
    await open(url);
    expect(await evaluatePage<number>(f.app, url, 'document.querySelectorAll("[data-testid^=conversation-turn-], [data-message-author-role], h4").length')).toBe(0);
    for (const answer of [3, 1]) await reads(url, answer, null);
    expect(asked).toEqual(['/api/auth/session']);

    url = `https://chatgpt.com/c/${single}`;
    await open(url);
    expect(await evaluatePage<number>(f.app, url, 'document.querySelectorAll("[data-testid^=conversation-turn-]").length')).toBe(1);
    for (const answer of [3, 1]) await reads(url, answer, [CONVERSATION.you, CONVERSATION.assistant]);
    // On the named turn itself the name is right: that answer, which is all the window shows.
    await reads(url, 2, null);
    await stand(url, '2-5'); await enter();
    await expect(reader.locator('h4')).toHaveText([CONVERSATION.assistant]);
    await leave();
    expect(asked).toEqual(['/api/auth/session']);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('a Claude conversation: Reader shows the one exchange on the reading line by the page\'s names, returns to it, and asks the site nothing', async () => {
  test.setTimeout(120_000);
  const f = await fixture(false);
  try {
    // Until 2026-12-02 claude.ai went to the article finder: Reader held one answer whatever answer the window
    // showed, and leaving Reader moved the page to that answer (a reader's recording of their own conversation).
    // The page here is a model of Claude's (test/support/browser/claude-fixture.ts): it names what a turn says.
    const own = '4c4c4c4c-1111-4222-8333-444444444444', page = `https://claude.ai/chat/${own}`, asked: string[] = [];
    await f.app.context().route('https://claude.ai/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path.startsWith('/api/')) { asked.push(path); return route.fulfill({ status: 404, body: '' }); }
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: claudeConversation() });
    });
    const reader = f.page.locator('.web-reader');
    await f.page.evaluate(url => window.marktex.openLink(url), page);
    await expect(f.page.getByRole('tab', { name: /Hash tables/ })).toBeVisible();
    await expect.poll(() => evaluatePage<number>(f.app, page, 'document.readyState === "complete" ? document.querySelectorAll("[data-marker]").length : 0').catch(() => 0)).toBeGreaterThan(50);
    const stand = (marker: string) => evaluatePage<string>(f.app, page, `(() => {
      const pane = document.querySelector('.pane'), golden = innerHeight * 0.372;
      pane.scrollTop += document.querySelector('[data-marker="${marker}"]').getBoundingClientRect().top - golden + 5;
      const hit = [...document.querySelectorAll('[data-marker]')].find(p => { const rect = p.getBoundingClientRect(); return rect.top <= golden && rect.bottom > golden; });
      return hit ? hit.dataset.marker : '';
    })()`);
    const place = () => evaluatePage<number>(f.app, page, 'Math.round(document.querySelector(".pane").scrollTop)');
    /** Reader holds one exchange: the question and its answer whole, each under a heading Reader wrote, and nothing else of the page. */
    const shows = async (answer: number) => {
      await expect(reader).toBeVisible();
      await expect(reader.locator('h4')).toHaveText(['You said:', 'Claude said:']);
      await expect(reader).toContainText(CONVERSATION.prompts[answer - 1].split('\n')[0]);
      await expect(reader).toContainText(paragraphText(answer, 0)); await expect(reader).toContainText(paragraphText(answer, CONVERSATION.lengths[answer - 1] - 1));
      for (const other of [1, 2, 3].filter(number => number !== answer)) { await expect(reader).not.toContainText(`Answer ${other} paragraph`); await expect(reader).not.toContainText(CONVERSATION.prompts[other - 1].split('\n')[0]); }
      for (const noise of [...CLAUDE.noise, CLAUDE.notice, CLAUDE.thought]) await expect(reader).not.toContainText(noise);
      await expect(reader.locator('button, svg')).toHaveCount(0);
    };
    const readerLine = () => reader.evaluate(el => {
      const golden = el.getBoundingClientRect().top + el.clientHeight * 0.372;
      const hit = [...el.querySelectorAll('[data-setdown-block]')].find(block => { const rect = block.getBoundingClientRect(); return rect.top <= golden && rect.bottom > golden; });
      return hit?.textContent?.trim().slice(0, 22) ?? '';
    });
    // In the middle of the longest answer, the second: the one an article finder keeps is not what decides.
    expect(await stand('2-14')).toBe('2-14');
    await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
    await shows(2);
    await expect.poll(readerLine).toContain('Answer 2 paragraph 14:');
    // Leaving Reader leaves the page where it stood.
    const stood = await place();
    await f.page.getByRole('button', { name: 'Exit reader mode' }).click(); await expect(reader).toHaveCount(0);
    await expect.poll(async () => Math.abs(await place() - stood)).toBeLessThanOrEqual(24);
    // The third answer: not the longest, and not the first.
    expect(await stand('3-4')).toBe('3-4');
    await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
    await shows(3);
    await expect.poll(readerLine).toContain('Answer 3 paragraph 4:');
    const third = await place();
    await f.page.getByRole('button', { name: 'Exit reader mode' }).click(); await expect(reader).toHaveCount(0);
    await expect.poll(async () => Math.abs(await place() - third)).toBeLessThanOrEqual(24);
    expect(await evaluatePage<number>(f.app, page, 'window.wheels.filter(wheel => wheel.y !== 0).length')).toBe(0);
    // The first exchange, written as the page wrote it, with what was attached to the question.
    expect(await stand('1-6')).toBe('1-6');
    await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
    await shows(1);
    await expect(reader).toContainText(CLAUDE.file);
    await expect(reader.locator('strong', { hasText: CONVERSATION.bold })).toHaveCount(1);
    await expect(reader.locator('pre code')).toHaveText(CONVERSATION.code);
    // The page says who speaks and holds the text: the site was asked nothing, at the key or ahead of it.
    await f.page.waitForTimeout(3500);
    expect(asked).toEqual([]);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('a Claude conversation whose names say nothing: the conversation Claude stores is asked before Reader\'s key and tells the turns apart', async () => {
  test.setTimeout(120_000);
  const f = await fixture(false);
  try {
    // Claude changes its page's names as ChatGPT does. Then only the text is left, and the site's own record:
    // a reader's own conversation belongs to an organisation, asked for with the page's own session.
    const own = '5d5d5d5d-1111-4222-8333-444444444444', organisation = '6e6e6e6e-1111-4222-8333-444444444444', page = `https://claude.ai/chat/${own}`, asked: string[] = [];
    await f.app.context().route('https://claude.ai/**', async route => {
      const url = new URL(route.request().url()), path = url.pathname, json = (body: unknown) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
      if (path.startsWith('/api/')) asked.push(path + url.search);
      if (path === '/api/organizations') return json([{ uuid: 'other', capabilities: ['api'] }, { uuid: organisation, capabilities: ['chat', 'claude_pro'] }]);
      if (path === `/api/organizations/${organisation}/chat_conversations/${own}`) return json(storedClaudeConversation());
      if (path.startsWith('/api/')) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: claudeConversation('none') });
    });
    const reader = f.page.locator('.web-reader');
    await f.page.evaluate(url => window.marktex.openLink(url), page);
    await expect(f.page.getByRole('tab', { name: /Hash tables/ })).toBeVisible();
    await expect.poll(() => evaluatePage<number>(f.app, page, 'document.readyState === "complete" ? document.querySelectorAll("[data-marker]").length : 0').catch(() => 0)).toBeGreaterThan(50);
    expect(await evaluatePage<number>(f.app, page, 'document.querySelectorAll("[data-testid], .font-claude-response, .font-claude-message").length')).toBe(0);
    // Nothing is pressed. The page stands still, and the site is asked: the organisations, then the conversation as its messages.
    await expect.poll(() => asked, { timeout: 20_000 }).toEqual(['/api/organizations',
      `/api/organizations/${organisation}/chat_conversations/${own}?tree=True&rendering_mode=messages&render_all_tools=true`]);
    await expect.poll(() => evaluatePage<boolean>(f.app, page, `!!window[Symbol.for('setdown.conversation')]?.data`), { timeout: 20_000 }).toBe(true);
    const stand = (marker: string) => evaluatePage<string>(f.app, page, `(() => {
      const pane = document.querySelector('.pane'), golden = innerHeight * 0.372;
      pane.scrollTop += document.querySelector('[data-marker="${marker}"]').getBoundingClientRect().top - golden + 5;
      const hit = [...document.querySelectorAll('[data-marker]')].find(p => { const rect = p.getBoundingClientRect(); return rect.top <= golden && rect.bottom > golden; });
      return hit ? hit.dataset.marker : '';
    })()`);
    for (const [marker, answer] of [['2-14', 2], ['3-5', 3], ['1-6', 1]] as const) {
      expect(await stand(marker)).toBe(marker);
      await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
      await expect(reader.locator('h4')).toHaveText(['You said:', 'Claude said:']);
      await expect(reader).toContainText(CONVERSATION.prompts[answer - 1].split('\n')[0]);
      await expect(reader).toContainText(paragraphText(answer, 0)); await expect(reader).toContainText(paragraphText(answer, CONVERSATION.lengths[answer - 1] - 1));
      for (const other of [1, 2, 3].filter(number => number !== answer)) await expect(reader).not.toContainText(`Answer ${other} paragraph`);
      for (const noise of ['Sidebar conversation', 'Message composer note', CLAUDE.notice]) await expect(reader).not.toContainText(noise);
      await f.page.getByRole('button', { name: 'Exit reader mode' }).click(); await expect(reader).toHaveCount(0);
    }
    // The same record served every press: the site was not asked again.
    expect(asked).toHaveLength(2);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('Esc opens reader mode at the same block and double-click returns to the live page at the clicked block', async () => {
  test.setTimeout(90_000);
  const f = await fixture(false);
  try {
    await f.page.evaluate(url => window.marktex.openLink(url), `${f.origin}/article`);
    await expect(f.page.getByRole('tab', { name: /Long article/ })).toBeVisible();
    await expect.poll(() => evaluatePage<boolean>(f.app, f.origin,
      'document.readyState === "complete" && !!document.querySelector("[data-marker=\\"30\\"]")')).toBe(true);
    const before = await evaluatePage<{ marker: number }>(f.app, f.origin, `(() => {
      document.querySelector('#draft').value = 'keep me';
      const el = document.querySelector('[data-marker="18"]');
      window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - innerHeight * 0.372 + 5);
      const golden = innerHeight * 0.372;
      const hit = [...document.querySelectorAll('[data-marker]')].find(p => {
        const rect = p.getBoundingClientRect(); return rect.top <= golden && rect.bottom > golden;
      });
      return { marker: hit ? Number(hit.dataset.marker) : -1 };
    })()`);
    expect(before.marker).toBe(18);
    await f.app.evaluate(({ BrowserWindow }) => {
      const view = BrowserWindow.getAllWindows()[0].contentView.children.find(v => v.getVisible()) as import('electron').WebContentsView;
      view.webContents.focus();
      view.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
      view.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    });
    const reader = f.page.locator('.web-reader');
    await expect(reader).toBeVisible();
    await expect(reader.locator('h1').first()).toContainText('Long article');
    await expect(reader).toContainText('The Long Article Title');
    await expect(reader).not.toContainText('Copyright noise');
    const look = await reader.evaluate(el => {
      const style = getComputedStyle(el);
      return { font: style.fontFamily, size: style.fontSize };
    });
    expect(look.font.split(',')[0].replaceAll('"', '').trim()).toBe('Monoplex KR');
    expect(look.size).toBe('16.2px');
    await expect.poll(() => reader.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const golden = rect.top + el.clientHeight * 0.372;
      const hit = [...el.querySelectorAll('[data-setdown-block]')].find(block => {
        const bounds = block.getBoundingClientRect(); return bounds.top <= golden && bounds.bottom > golden;
      });
      return hit ? hit.textContent.trim().slice(0, 40) : '';
    })).toContain('Paragraph 18:');
    const target = reader.locator('[data-setdown-block]', { hasText: 'Paragraph 30:' }).first();
    await target.scrollIntoViewIfNeeded();
    await target.dblclick();
    await expect(reader).toHaveCount(0);
    await expect.poll(() => evaluatePage<{ value: string; ratio: number }>(f.app, f.origin, `(() => {
      const rect = document.querySelector('[data-marker="30"]').getBoundingClientRect();
      return { value: document.querySelector('#draft').value, ratio: rect.top / innerHeight };
    })()`)).toEqual(expect.objectContaining({ value: 'keep me' }));
    const after = await evaluatePage<{ ratio: number }>(f.app, f.origin,
      '({ ratio: document.querySelector("[data-marker=\\"30\\"]").getBoundingClientRect().top / innerHeight })');
    expect(after.ratio).toBeGreaterThan(-0.25);
    expect(after.ratio).toBeLessThan(0.5);
    // The address-bar toggle enters and leaves reader mode as well; leaving
    // via the button returns at the reader's published golden-line place.
    const toggle = f.page.getByRole('button', { name: 'Enter reader mode' });
    await toggle.click();
    await expect(reader).toBeVisible();
    await expect(f.page.getByRole('button', { name: 'Exit reader mode' })).toHaveAttribute('aria-pressed', 'true');
    // The column fills a narrow pane (minus 2em padding) and is centered at no more than 840px at any zoom.
    expect(await reader.evaluate(el => {
      const column = el.querySelector('.web-reader-column')!.getBoundingClientRect(), pane = el.getBoundingClientRect();
      const em = parseFloat(getComputedStyle(el).fontSize);
      return [column.width - Math.min(el.clientWidth - 4 * em, 840), (column.left - pane.left) - (pane.left + el.clientWidth - column.right)];
    })).toEqual([expect.closeTo(0, 0), expect.closeTo(0, 0)]);
    await reader.locator('[data-setdown-block]', { hasText: 'Paragraph 12:' }).first().scrollIntoViewIfNeeded();
    await f.page.waitForTimeout(150);
    const readerMarker = await reader.evaluate(el => {
      const golden = el.getBoundingClientRect().top + el.clientHeight * 0.372;
      let best = -1;
      for (const block of el.querySelectorAll('[data-setdown-block]')) {
        if (block.getBoundingClientRect().top > golden) break;
        best = Number(/Paragraph (\d+):/.exec(block.textContent)?.[1] ?? best);
      }
      return best;
    });
    // Paragraph 12 is on screen; the golden line can sit a few blocks either side of it.
    expect(Math.abs(readerMarker - 12)).toBeLessThanOrEqual(3);
    await f.page.getByRole('button', { name: 'Exit reader mode' }).click();
    await expect(reader).toHaveCount(0);
    // The golden line can fall in a paragraph gap, so land on the last
    // paragraph that started above it.
    const landedAt = () => evaluatePage<number>(f.app, f.origin, `(() => {
      const golden = innerHeight * 0.372;
      let best = -1;
      for (const p of document.querySelectorAll('[data-marker]')) {
        if (p.getBoundingClientRect().top > golden) break;
        best = Number(p.dataset.marker);
      }
      return best;
    })()`);
    // Page and reader typeset paragraphs at different heights, so the
    // golden-line paragraph can shift by a couple of blocks; it must stay
    // the passage the reader was showing, not the old position near 30.
    await expect.poll(async () => Math.abs((await landedAt()) - readerMarker)).toBeLessThanOrEqual(2);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('reader mode opens at an article block when only lists of the page stand at the reading line', async () => {
  test.setTimeout(90_000);
  const f = await fixture(false);
  try {
    await f.page.evaluate(url => window.marktex.openLink(url), `${f.origin}/article-chrome`);
    await expect(f.page.getByRole('tab', { name: /Article beside lists/ })).toBeVisible();
    await expect.poll(() => evaluatePage<boolean>(f.app, f.origin,
      'document.readyState === "complete" && !!document.querySelector("[data-marker=\\"39\\"]")')).toBe(true);
    const reader = f.page.locator('.web-reader');
    /** Scroll the live page, then say which list items and which paragraph cross its reading line. */
    const pageAt = (scroll: string) => evaluatePage<{ lists: string[]; marker: number }>(f.app, f.origin, `(() => {
      ${scroll};
      const golden = innerHeight * 0.372, crosses = el => { const rect = el.getBoundingClientRect(); return rect.top <= golden && rect.bottom > golden; };
      const paragraph = [...document.querySelectorAll('[data-marker]')].find(crosses);
      return { lists: [...document.querySelectorAll('li')].filter(crosses).map(el => el.textContent.split(' ')[0]), marker: paragraph ? Number(paragraph.dataset.marker) : -1 };
    })()`);
    /** What the Reader shows: its scroll position, the block on its reading line, and whether its last paragraph is in view. */
    const shown = () => reader.evaluate(el => {
      const pane = el.getBoundingClientRect(), golden = pane.top + el.clientHeight * 0.372;
      const blocks = [...el.querySelectorAll<HTMLElement>('[data-setdown-block]')];
      const hit = blocks.find(block => { const rect = block.getBoundingClientRect(); return rect.top <= golden && rect.bottom > golden; });
      const last = blocks[blocks.length - 1].getBoundingClientRect();
      return { top: Math.round(el.scrollTop), max: el.scrollHeight - el.clientHeight, line: hit?.textContent?.trim().slice(0, 14) ?? '',
        lastInView: last.top >= pane.top - 1 && last.top < pane.bottom };
    });
    const enter = async () => {
      await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
      await expect(reader).toBeVisible();
      await expect(reader).toContainText('Paragraph 39:');
    };
    const leave = async () => { await f.page.getByRole('button', { name: 'Exit reader mode' }).click(); await expect(reader).toHaveCount(0); };

    // The top of the page: the article starts under the reading line, and items of both lists cross it.
    // The Reader has neither list. It opens at the article's start, not at the block before a missing one.
    let page = await pageAt('scrollTo(0, 0)');
    expect(page.marker).toBe(-1); expect(new Set(page.lists)).toEqual(new Set(['Contents', 'Latest']));
    await enter();
    await expect(reader).not.toContainText('Latest item'); await expect(reader).not.toContainText('Contents item');
    await expect.poll(async () => (await shown()).top).toBe(0);
    expect((await shown()).max).toBeGreaterThan(1000);
    await leave();

    // The middle of the article: a paragraph crosses the line, and so does an item of the fixed list,
    // which is shorter than the paragraph and comes before the article. The Reader opens at the paragraph.
    page = await pageAt(`scrollTo(0, document.querySelector('[data-marker="18"]').getBoundingClientRect().top + scrollY - innerHeight * 0.372 + 5)`);
    expect(page.marker).toBe(18); expect(page.lists).toContain('Contents');
    await enter();
    await expect.poll(async () => (await shown()).line).toContain('Paragraph 18:');
    await leave();

    // Below the article: only the fixed list crosses the line. The Reader opens at the article's end.
    page = await pageAt('scrollTo(0, document.documentElement.scrollHeight)');
    expect(page.marker).toBe(-1); expect(page.lists).toEqual(['Contents']);
    await enter();
    await expect.poll(async () => (await shown()).lastInView).toBe(true);
    expect((await shown()).top).toBeGreaterThan(1000);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('reader toolbar and wheel share the live website tab zoom while other Markdown tabs stay independent', async () => {
  const f = await fixture();
  try {
    const textReset = f.page.getByRole('button', { name: 'Reset text zoom', exact: true });
    await expect(textReset).toHaveText('100%');
    await f.page.getByRole('button', { name: 'Zoom text in', exact: true }).click();
    await expect(textReset).toHaveText('110%');
    await f.page.evaluate(url => window.marktex.openLink(url), `${f.origin}/article`);
    const websiteReset = f.page.getByRole('button', { name: 'Reset website zoom', exact: true });
    await expect(websiteReset).toHaveText('100%');
    await expect(f.page.getByRole('button', { name: 'uBlock Origin', exact: true })).toHaveCount(0);
    const bookmark = f.page.getByRole('button', { name: 'Bookmark page', exact: true });
    const enter = f.page.getByRole('button', { name: 'Enter reader mode', exact: true });
    expect((await bookmark.boundingBox())!.x).toBeLessThan((await enter.boundingBox())!.x);
    expect((await enter.boundingBox())!.x).toBeLessThan((await websiteReset.boundingBox())!.x);
    await f.page.getByRole('button', { name: 'Zoom website in', exact: true }).click();
    await expect(websiteReset).toHaveText('110%');
    await f.page.getByRole('button', { name: 'Zoom website in', exact: true }).click();
    await expect(websiteReset).toHaveText('120%');
    // Shell zoom controls exist before native navigation commits. Wait for
    // the actual form before writing it; keep all zoom/identity assertions.
    await expect.poll(() => f.app.evaluate(async ({ webContents }, origin) => {
      const page = webContents.getAllWebContents().find(page => page.getURL() === `${origin}/article`);
      return page ? page.executeJavaScript('!!document.querySelector("#draft")') : false;
    }, f.origin)).toBe(true);
    await evaluatePage(f.app, f.origin, "document.querySelector('#draft').value = 'keep zoom state'");
    await enter.click();
    const reader = f.page.getByRole('region', { name: 'Reader mode', exact: true });
    await expect(reader).toBeVisible();
    await expect(websiteReset).toHaveCount(0);
    await expect(textReset).toHaveText('120%');
    await f.page.getByRole('button', { name: 'Zoom text in', exact: true }).click();
    await expect(textReset).toHaveText('130%');
    await expect.poll(() => reader.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeCloseTo(21.06, 2);
    await reader.hover();
    await f.page.keyboard.down('Control'); await f.page.mouse.wheel(0, -80); await f.page.keyboard.up('Control');
    await expect(textReset).toHaveText('140%');
    await expect.poll(() => f.page.evaluate(() => window.marktex.getZoom())).toMatchObject({ app: 100, text: 100, terminal: 100 });
    await f.page.screenshot({ path: test.info().outputPath('reader-toolbar.png') });
    await f.page.getByRole('button', { name: 'Exit reader mode', exact: true }).click();
    await expect(websiteReset).toHaveText('140%');
    expect(await evaluatePage(f.app, f.origin, "document.querySelector('#draft').value")).toBe('keep zoom state');
    await f.page.getByRole('tab', { name: /notes.md/ }).click();
    await expect(textReset).toHaveText('110%');
    await textReset.click(); await expect(textReset).toHaveText('100%');
    await f.page.getByRole('button', { name: 'Switch to Editor', exact: true }).click();
    await f.page.getByRole('button', { name: 'Zoom text in', exact: true }).click();
    await expect.poll(() => f.page.locator('.monaco-editor .view-line').first().evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeCloseTo(15.4, 1);
    await f.page.screenshot({ path: test.info().outputPath('markdown-toolbar.png') });
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('native Markdown reader leaves Ctrl+L alone, selects the address through its menu, and retains Back', async () => {
  const f = await fixture();
  const previous = path.join(f.root, 'previous.txt');
  await writeFile(previous, 'Previous file content\n');
  try {
    const address = f.page.getByRole('textbox', { name: 'Address or file path' });
    await expect(f.page.locator('.document-tab[aria-selected="true"]')).toContainText('notes.md');
    await address.fill(previous); await address.press('Enter');
    await expect(f.page.locator('.document-tab[aria-selected="true"]')).toContainText('previous.txt');
    await address.fill(path.join(f.root, 'notes.md')); await address.press('Enter');
    await expect(f.page.locator('.shell')).toHaveAttribute('data-surface', 'viewer');
    await expect.poll(() => f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]
      .contentView.children.filter(v => v.getVisible()).length)).toBe(1);
    const send = async (keyCode: string, modifier: 'control' | 'alt') => {
      await f.app.evaluate(({ BrowserWindow }, { keyCode, modifier }) => {
        const view = BrowserWindow.getAllWindows()[0].contentView.children.find(v => v.getVisible()) as import('electron').WebContentsView;
        view.webContents.focus();
        view.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers: [modifier] });
        view.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers: [modifier] });
      }, { keyCode, modifier });
    };
    await send('L', 'control');
    await expect(address).not.toBeFocused();
    await f.page.evaluate(() => window.marktex.executeApplicationMenuItem('menu-location'));
    await expect(address).toBeFocused();
    expect(await address.evaluate(input => {
      const value = input as HTMLInputElement;
      return value.selectionStart === 0 && value.selectionEnd === value.value.length;
    })).toBe(true);
    await send('Left', 'alt');
    await expect(f.page.locator('.document-tab[aria-selected="true"]')).toContainText('previous.txt');
    await expect(f.page.locator('.shell')).toHaveAttribute('data-surface', 'editor');
    await expect(f.page.locator('.document-tab')).toHaveCount(1);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('web Reader keeps location controls stationary and the compact extension strip available', async () => {
  const f = await fixture();
  try {
    await f.page.evaluate(url => window.marktex.openLink(url), `${f.origin}/article`);
    await expect(f.page.getByRole('tab', { name: /Long article/ })).toBeVisible();
    const positions = () => f.page.locator('.location-bar').evaluate(bar => [...bar.querySelectorAll('.location-icon, .extensions-button, .page-zoom, input')].map(node => {
      const rect = node.getBoundingClientRect(); return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }));
    const before = await positions();
    const button = f.page.getByRole('button', { name: 'Extensions menu', exact: true });
    const address = (await f.page.getByRole('textbox', { name: 'Address or file path' }).boundingBox())!;
    const site = (await f.page.getByRole('button', { name: 'Site controls', exact: true }).boundingBox())!;
    const extension = (await button.boundingBox())!;
    expect(extension.x).toBeGreaterThanOrEqual(address.x + address.width);
    expect(extension.x + extension.width).toBeLessThanOrEqual(site.x);
    expect(await button.evaluate(node => getComputedStyle(node).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
    await f.page.getByRole('button', { name: 'Enter reader mode', exact: true }).click();
    const reader = f.page.getByRole('region', { name: 'Reader mode', exact: true });
    await expect(reader).toBeVisible();
    expect(await positions()).toEqual(before);
    await button.click();
    await expect.poll(() => f.app.windows().some(page => page.url().endsWith('/extension-panel.html'))).toBe(true);
    const panel = f.app.windows().find(page => page.url().endsWith('/extension-panel.html'))!;
    await expect(panel.getByRole('toolbar', { name: 'Extensions' })).toBeVisible();
    await expect(panel.locator('header, .label')).toHaveCount(0);
    expect(await panel.locator('html').evaluate(node => getComputedStyle(node).backgroundColor))
      .toBe(await f.page.locator('.location-bar').evaluate(node => getComputedStyle(node).backgroundColor));
    await expect.poll(() => f.app.evaluate(({ BrowserWindow, WebContentsView, webContents }) => {
      const owner = BrowserWindow.getAllWindows()[0];
      const view = owner.contentView.children.find(view => view instanceof WebContentsView && view.webContents.getURL().endsWith('/extension-panel.html')) as Electron.WebContentsView | undefined;
      return { visible: view?.getVisible(), focused: webContents.getFocusedWebContents() === view?.webContents };
    })).toEqual({ visible: true, focused: true });
    await nativeInput({ keys: ['Escape'] });
    await expect.poll(() => f.app.windows().some(page => page.url().endsWith('/extension-panel.html'))).toBe(false);
    await expect(reader).toBeVisible();
    const state = await f.app.evaluate(({ BrowserWindow, WebContentsView, webContents }, origin) => {
      const owner = BrowserWindow.getAllWindows()[0];
      const page = owner.contentView.children.find(view => view instanceof WebContentsView && view.webContents.getURL() === `${origin}/article`);
      return { hidden: !page || !page.getVisible(), shellFocused: webContents.getFocusedWebContents() === owner.webContents };
    }, f.origin);
    expect(state).toEqual({ hidden: true, shellFocused: true });
    await f.page.getByRole('button', { name: 'Exit reader mode', exact: true }).click();
    await expect(reader).toHaveCount(0);
    expect(await positions()).toEqual(before);
    for (const theme of ['paper', 'night']) {
      await f.page.evaluate(theme => window.marktex.executeApplicationMenuItem(`preview-theme-${theme}`), theme);
      await expect.poll(() => f.page.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
      await button.click();
      await expect.poll(() => f.app.windows().some(page => page.url().endsWith('/extension-panel.html'))).toBe(true);
      const themed = f.app.windows().find(page => page.url().endsWith('/extension-panel.html'))!;
      await expect(themed.getByRole('toolbar', { name: 'Extensions' })).toBeVisible();
      expect(await themed.locator('html').evaluate(node => getComputedStyle(node).backgroundColor))
        .toBe(await f.page.locator('.location-bar').evaluate(node => getComputedStyle(node).backgroundColor));
      await expect.poll(() => f.app.evaluate(({ webContents }) => webContents.getFocusedWebContents()?.getURL().endsWith('/extension-panel.html'))).toBe(true);
      await nativeInput({ keys: ['Escape'] });
      await expect.poll(() => f.app.windows().some(page => page.url().endsWith('/extension-panel.html'))).toBe(false);
    }
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});


test('web articles share native Markdown typography and theme styles without affecting the shell', async () => {
  test.setTimeout(180_000);
  const body = `<h2>Section heading</h2><h3>Subheading</h3><h4>Fourth heading</h4><h5>Fifth heading</h5><h6>Sixth heading</h6>
    <p>Typography paragraph with <strong>strong emphasis</strong>, <em>italics</em>, <a href="https://example.com/">a link</a> and <code>inline code</code>.</p>
    <ul><li>First item<ul><li>Nested item</li></ul></li><li><p>Item paragraph</p></li></ul>
    <ol><li>Numbered item</li></ol><blockquote><p>Quoted paragraph.</p></blockquote>
    <pre><code>const message = "shared typography";</code></pre>
    <table><thead><tr><th>Column</th><th>Value</th></tr></thead><tbody><tr><td>Row</td><td>Preserved</td></tr></tbody></table><hr>`;
  const paragraphs = Array.from({ length: 40 }, (_, i) => `<p>Passage ${i}: A long article keeps its readable text, original page state, and reading position while its typography follows the same selected theme as the local Markdown document.</p>`).join('');
  const f = await fixture(true, `# Long article\n\n${body}${paragraphs}`);
  try {
    const native = previews(f.app);
    await expect.poll(() => native.evaluate('!!document.querySelector(".markdown-preview table")')).toBe(true);
    await f.page.evaluate(url => window.marktex.openLink(url), `${f.origin}/article`);
    const web = f.page.getByRole('tab', { name: /Long article/ }); await expect(web).toBeVisible();
    await evaluatePage(f.app, f.origin, `document.querySelector('article').innerHTML = ${JSON.stringify('<h1>Long article</h1>' + body + paragraphs)}; true`);
    await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
    const reader = f.page.getByRole('region', { name: 'Reader mode', exact: true });
    // Reader is the Markdown theme scaled to its larger body (16.2px against 14px), so
    // lengths are compared in em of each surface's body size.
    const measure = (root: Element) => {
      const base = parseFloat(getComputedStyle(root).fontSize);
      const em = (value: string) => value.replace(/(-?\d*\.?\d+)px/g, (_, px) => `${Math.round(Number(px) / base * 1e4) / 1e4}em`);
      const properties = ['font-family', 'font-size', 'font-weight', 'font-style', 'font-synthesis', 'text-rendering', 'letter-spacing', 'line-height', 'color', 'background-color',
        'margin-top', 'margin-bottom', 'padding-left', 'padding-right', 'padding-top', 'padding-bottom',
        'border-left-width', 'border-left-color', 'list-style-type', 'border-collapse'];
      const result = Object.fromEntries(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p:not(.meta)', 'strong', 'em', 'a', 'code',
        'ul', 'ul ul', 'li > p', 'ol', 'blockquote', 'blockquote p', 'pre', 'table', 'th', 'td', 'hr']
        .map(selector => {
          const element = root.querySelector(selector);
          if (!element) throw Error(`Missing typography probe: ${selector}`);
          const style = getComputedStyle(element);
          return [selector, Object.fromEntries(properties.map(property => [property, em(style.getPropertyValue(property))]))];
        }));
      const walker = document.createTreeWalker(root.querySelector('pre')!, NodeFilter.SHOW_TEXT);
      let text = walker.nextNode();
      while (text && !text.textContent?.trim()) text = walker.nextNode();
      if (!text?.parentElement) throw Error('Missing code block text');
      const style = getComputedStyle(text.parentElement);
      result['code block text'] = Object.fromEntries(['font-family', 'font-size', 'line-height', 'color']
        .map(property => [property, em(style.getPropertyValue(property))]));
      return result;
    };
    const shell = () => f.page.locator('.location-bar').evaluate(el => ({
      size: getComputedStyle(el).fontSize, padding: getComputedStyle(el).padding,
    }));
    // The display's real pointer rests wherever the test before left it, or in the middle of the screen, and a
    // native preview takes its hover from that pointer, not from this driver's. In the middle it lies on the
    // probed link in the night theme alone, whose hover colour then fails the comparison (seen 2026-12-02).
    // It is put on the tab strip, which is shell chrome whichever tab shows.
    const strip = (await f.page.getByRole('tab', { name: /notes.md/ }).boundingBox())!;
    const origin = await f.app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0], bounds = window.getContentBounds();
      return { x: bounds.x, y: bounds.y, zoom: window.webContents.getZoomFactor() };
    });
    await nativeInput({ pointer: [{ x: origin.x + (strip.x + strip.width / 2) * origin.zoom, y: origin.y + (strip.y + strip.height / 2) * origin.zoom }] });
    const shellBefore = await shell();
    const differences: { theme: string; selector: string; property: string; expected: string; actual: string }[] = [];
    // Lengths match within half of 0.01em. Comparing strings rounded to 0.01em splits equal
    // values that sit on a rounding boundary: h2's 0.525em bottom padding is 7.35px of 14px
    // and 8.505px of 16.2px, which can round to 0.53em and 0.52em.
    const lengths = /-?\d*\.?\d+em/g;
    const sameLengths = (actual: string | undefined, expected: string, tolerance: number) => {
      const a = actual?.match(lengths) ?? [], b = expected.match(lengths) ?? [];
      return a.length > 0 && a.length === b.length && actual!.replace(lengths, '#') === expected.replace(lengths, '#')
        && a.every((value, index) => Math.abs(parseFloat(value) - parseFloat(b[index])) <= tolerance + 1e-9);
    };
    for (const theme of THEME_IDS) {
      await f.page.getByRole('tab', { name: /notes.md/ }).click();
      await f.page.evaluate(theme => window.marktex.executeApplicationMenuItem(`preview-theme-${theme}`), theme);
      await expect.poll(() => native.evaluate('document.body.dataset.setdownPreviewTheme')).toBe(theme);
      await native.evaluate(`Promise.all(document.querySelector('.markdown-preview').getAnimations({subtree:true}).map(animation => animation.finished)).then(() => true)`);
      const markdown = await native.evaluate<Record<string, Record<string, string>>>(`(() => { const __name = fn => fn; try { return (${measure.toString()})(document.querySelector('.markdown-preview')); } catch (error) { return { error: String(error) }; } })()`);
      expect(markdown).not.toBeNull();
      expect(markdown).not.toHaveProperty('error');
      await web.click();
      await expect(reader).toHaveAttribute('data-reader-theme', theme);
      await reader.evaluate(async el => { await Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished)); });
      const article = await reader.locator('.web-reader-content').evaluate(measure);
      for (const [selector, style] of Object.entries(markdown!)) for (const [property, expected] of Object.entries(style)) {
        const actual = article[selector]?.[property];
        // Borders snap to whole device pixels, so a scaled hairline may differ by one pixel.
        const close = sameLengths(actual, expected, property === 'border-left-width' ? 0.08 : 0.005);
        if (actual !== expected && !close) differences.push({ theme, selector, property, expected, actual });
      }
      expect(await shell()).toEqual(shellBefore);
    }
    expect(differences).toEqual([]);
    // Change the theme on a scrolled, already mounted article while the
    // address owns focus. Theme loading must preserve both owners.
    await reader.locator('p').filter({ hasText: 'Passage 20:' }).scrollIntoViewIfNeeded();
    await expect.poll(() => reader.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    const anchor = await reader.locator('p').filter({ hasText: 'Passage 20:' }).boundingBox();
    const address = f.page.getByRole('textbox', { name: 'Address or file path' }); await address.focus();
    await f.page.evaluate(() => window.marktex.executeApplicationMenuItem('preview-theme-solarized-light'));
    await expect(reader).toHaveAttribute('data-reader-theme', 'solarized-light');
    await expect(address).toBeFocused();
    expect(Math.abs((await reader.locator('p').filter({ hasText: 'Passage 20:' }).boundingBox())!.y - anchor!.y)).toBeLessThan(2);
    await f.page.screenshot({ path: test.info().outputPath('web-reader-markdown-typography.png') });
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('web Reader pictures keep their own measure and half the pane, strips keep the column, and a click opens a picture', async () => {
  const f = await fixture(false);
  try {
    const size = (width: number, height: number) => f.app.evaluate(({ BrowserWindow }, size) => {
      const window = BrowserWindow.getAllWindows()[0]; window.unmaximize(); window.setContentSize(size[0], size[1]); }, [width, height]);
    await size(1100, 800);
    await f.page.evaluate(url => window.marktex.openLink(url), `${f.origin}/article-pictures`);
    await expect(f.page.getByRole('tab', { name: /Picture article/ })).toHaveAttribute('aria-selected', 'true');
    await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
    const reader = f.page.locator('.web-reader');
    await expect(reader).toHaveAttribute('data-reader-theme', /.+/);
    const picture = (alt: string) => reader.locator(`img[alt="${alt}"]`);
    for (const alt of ['Declared landscape', 'Plain landscape', 'Portrait', 'Small declared', 'Strip', 'Linked']) {
      await expect.poll(() => picture(alt).evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0), { message: alt }).toBe(true);
    }
    type Box = { width: number; height: number; left: number; right: number; state: string };
    const measure = () => reader.evaluate(element => {
      const column = element.querySelector('.web-reader-content')!.getBoundingClientRect();
      const box = (target: Element): Box => { const rect = target.getBoundingClientRect(); return { width: rect.width, height: rect.height,
        left: rect.left - column.left, right: column.right - rect.right, state: (target as HTMLElement).dataset.readerPicture ?? '' }; };
      const pictures = Object.fromEntries([...element.querySelectorAll('img')].map(image => [image.alt, box(image)])) as Record<string, Box>;
      const figure = element.querySelector('figure')!, caption = figure.querySelector('figcaption')!, icon = figure.querySelector('svg');
      return { pane: element.clientHeight, column: column.width, body: parseFloat(getComputedStyle([...element.querySelectorAll('.web-reader-content p')].find(paragraph => paragraph.textContent!.startsWith('Picture paragraph'))!).fontSize),
        pictures, figure: box(figure), caption: { size: parseFloat(getComputedStyle(caption).fontSize), align: getComputedStyle(caption).textAlign, ...box(caption) },
        icon: icon ? getComputedStyle(icon).display : 'removed' };
    });
    const near = (actual: number, expected: number, label: string) => expect(Math.abs(actual - expected), `${label}: ${actual} against ${expected}`).toBeLessThanOrEqual(1);
    const MEASURE = 560;
    await expect.poll(async () => Math.round((await measure()).column)).toBe(840);
    let seen = await measure();
    const half = seen.pane / 2;
    expect(half).toBeGreaterThan(240);
    // A photograph with declared dimensions: bounded by half the pane through its shape, never by its declared 616px alone.
    near(seen.pictures['Declared landscape'].height, Math.min(half, MEASURE * 717 / 1000), 'declared height');
    near(seen.pictures['Declared landscape'].width, seen.pictures['Declared landscape'].height * 1000 / 717, 'declared shape');
    // Without declared dimensions the picture's own shape decides which of the two bounds applies.
    near(seen.pictures['Plain landscape'].width, Math.min(MEASURE, half * 1.5), 'plain width');
    near(seen.pictures['Plain landscape'].height, seen.pictures['Plain landscape'].width / 1.5, 'plain shape');
    near(seen.pictures['Portrait'].height, half, 'portrait height');
    near(seen.pictures['Portrait'].width, half * 2 / 3, 'portrait shape');
    // A width the page declared stays an upper bound; a strip keeps the column; a link's picture is bounded like any other.
    near(seen.pictures['Small declared'].width, 48, 'small declared'); near(seen.pictures['Small declared'].height, 48, 'small declared');
    expect(seen.pictures['Strip'].state).toBe('long');
    near(seen.pictures['Strip'].width, 840, 'strip width'); near(seen.pictures['Strip'].height, 2520, 'strip height');
    near(seen.pictures['Linked'].width, seen.pictures['Plain landscape'].width, 'linked width');
    // A figure is centered, as wide as the picture measure at most, with a smaller centered caption and without the page's icon.
    near(seen.figure.width, MEASURE, 'figure width'); near(seen.figure.left, seen.figure.right, 'figure centered');
    near(seen.pictures['Declared landscape'].left, seen.pictures['Declared landscape'].right, 'picture centered');
    near(seen.caption.size, seen.body * .85, 'caption size'); expect(seen.caption.align).toBe('center');
    expect(seen.caption.width).toBeLessThanOrEqual(MEASURE + 1);
    expect(seen.icon).toBe('none');
    // Tab zoom changes the text, not the pictures.
    const before = seen.pictures['Portrait'];
    await f.page.getByRole('button', { name: 'Zoom text in', exact: true }).click();
    await expect.poll(async () => (await measure()).body).toBeGreaterThan(seen.body);
    seen = await measure();
    near(seen.pictures['Portrait'].height, before.height, 'zoomed portrait height'); near(seen.pictures['Portrait'].width, before.width, 'zoomed portrait width');
    await f.page.getByRole('button', { name: 'Zoom text out', exact: true }).click();
    // The pointer shows which pictures a click opens. A click opens the picture to the column, the next click closes it.
    await picture('Plain landscape').scrollIntoViewIfNeeded(); await picture('Plain landscape').hover();
    await expect(picture('Plain landscape')).toHaveCSS('cursor', 'zoom-in');
    await picture('Plain landscape').click();
    await expect(picture('Plain landscape')).toHaveAttribute('data-reader-picture', 'open');
    await expect(picture('Plain landscape')).toHaveCSS('cursor', 'zoom-out');
    seen = await measure();
    near(seen.pictures['Plain landscape'].width, 840, 'opened width'); near(seen.pictures['Plain landscape'].height, 560, 'opened height');
    await picture('Plain landscape').click();
    await expect(picture('Plain landscape')).not.toHaveAttribute('data-reader-picture');
    near((await measure()).pictures['Plain landscape'].width, Math.min(MEASURE, half * 1.5), 'closed width');
    await picture('Small declared').scrollIntoViewIfNeeded(); await picture('Small declared').hover();
    await expect(picture('Small declared')).not.toHaveAttribute('data-reader-openable');
    await picture('Small declared').click(); await f.page.waitForTimeout(400);
    await expect(picture('Small declared')).not.toHaveAttribute('data-reader-picture');
    // A lower pane gives lower pictures, down to 240px. A column narrower than the picture measure gives a picture its whole width.
    await size(1100, 620);
    await expect.poll(async () => { const value = await measure(); return Math.abs(value.pictures['Portrait'].height - Math.max(240, value.pane / 2)) <= 1 && value.pane < 600; }).toBe(true);
    await size(1100, 420);
    await expect.poll(async () => Math.round((await measure()).pictures['Portrait'].height)).toBe(240);
    await size(540, 800);
    await expect.poll(async () => (await measure()).column).toBeLessThan(MEASURE);
    seen = await measure();
    near(seen.pictures['Plain landscape'].width, seen.column, 'narrow column picture'); near(seen.figure.width, seen.column, 'narrow column figure');
    near(seen.pictures['Strip'].width, seen.column, 'narrow column strip');
    // A double-click on a picture still returns to the page, and leaves the picture as it was.
    await size(1100, 800);
    await picture('Portrait').scrollIntoViewIfNeeded(); await picture('Portrait').dblclick();
    await expect(reader).toHaveCount(0);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('rendered Markdown keeps a centered 840px reading column while tab zoom changes only the text', async () => {
  const f = await fixture(true, `# Measure\n\n${Array.from({ length: 12 }, (_, i) => `Paragraph ${i}: a long line of prose that wraps inside the reading column instead of stretching across a wide window.`).join('\n\n')}\n`);
  try {
    await f.app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window.unmaximize(); window.setContentSize(1500, 800); });
    const native = previews(f.app);
    const measure = () => native.evaluate<{ column: number; left: number; right: number; font: number; zoom: number }>(`(() => {
      const el = document.querySelector('.markdown-preview'); if (!el) return null;
      const style = getComputedStyle(el), left = parseFloat(style.paddingLeft), right = parseFloat(style.paddingRight);
      const zoom = Number(getComputedStyle(document.documentElement).getPropertyValue('--setdown-content-zoom') || 1);
      return { column: (el.clientWidth - left - right) * zoom, left, right, font: parseFloat(style.fontSize) * zoom, zoom };
    })()`);
    // 100%: Markdown's 14px body in an 840px column with equal side space.
    await expect.poll(async () => Math.round((await measure())?.column ?? 0)).toBe(840);
    const initial = (await measure())!;
    expect(initial.font).toBeCloseTo(14, 1);
    expect(Math.abs(initial.left - initial.right)).toBeLessThan(1);
    // Zooming the tab changes the text size; the column keeps its on-screen width.
    for (const expected of [12.6, 11.2]) {
      await f.page.getByRole('button', { name: 'Zoom text out', exact: true }).click();
      await expect.poll(async () => Math.round(((await measure())?.font ?? 0) * 10) / 10).toBe(expected);
      await expect.poll(async () => Math.round((await measure())?.column ?? 0)).toBe(840);
    }
    // A pane narrower than the measure uses its whole width with 2em of padding.
    await f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(700, 800));
    await expect.poll(async () => { const value = await measure(); return value ? Math.round(value.left / (value.font / value.zoom) * 10) / 10 : 0; }).toBe(2);
    expect((await measure())!.column).toBeLessThan(700);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('reader tabs return to the exact place they were left at and keep keyboard scrolling', async () => {
  test.setTimeout(90_000);
  const f = await fixture(false);
  try {
    const reader = f.page.locator('.web-reader');
    const tab = (name: string) => f.page.getByRole('tab', { name: new RegExp(name) });
    const top = () => reader.evaluate(el => el.scrollTop);
    /** Select a reader tab and wait until it has settled where it was left. */
    const returnTo = async (name: string, expected: number) => {
      await tab(name).click();
      await expect(reader).toHaveAttribute('data-reader-theme', /.+/);
      await expect(reader).toContainText(name === 'Figure article' ? 'Figure paragraph 0' : 'Break paragraph 0');
      await expect.poll(async () => Math.abs(await top() - expected), { message: `${name} returns to ${expected}` }).toBeLessThanOrEqual(1);
      // Late image loads and the settle timer re-apply the position; it must hold.
      await f.page.waitForTimeout(600);
      expect(Math.abs(await top() - expected)).toBeLessThanOrEqual(1);
    };
    for (const [route, title] of [['/article-breaks', 'Newsletter article'], ['/article-figure', 'Figure article']]) {
      await f.page.evaluate(url => window.marktex.openLink(url), `${f.origin}${route}`);
      await expect(tab(title)).toHaveAttribute('aria-selected', 'true');
      await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
      await expect(reader).toHaveAttribute('data-reader-theme', /.+/);
    }
    // The fixtures have the two shapes an anchor cannot express: a block taller than the
    // reading offset, and text far below the last block that carries an ordinal.
    await expect.poll(() => reader.locator('img').evaluate((img: HTMLImageElement) => img.getBoundingClientRect().height > innerHeight)).toBe(true);
    await reader.hover(); await f.page.mouse.wheel(0, 100_000);
    await expect.poll(() => reader.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
    const figureEnd = await top();
    expect(await reader.locator('img').evaluate(img => img.getBoundingClientRect().top)).toBeLessThan(0);

    await tab('Newsletter article').click();
    await expect(reader).toContainText('Break paragraph 39');
    expect(await reader.locator('[data-setdown-block]').count()).toBeLessThan(5);
    await reader.hover(); await f.page.mouse.wheel(0, 2400);
    await expect.poll(top).toBeGreaterThan(2000);
    const newsletterMiddle = await top();

    await returnTo('Figure article', figureEnd);
    await returnTo('Newsletter article', newsletterMiddle);
    // A second visit without scrolling must not drift: the restored place is not re-measured.
    await returnTo('Figure article', figureEnd);
    await returnTo('Newsletter article', newsletterMiddle);
    // Scrolling away and back to the restored place is the user's scrolling too.
    await reader.evaluate((el, y) => { el.scrollTo(0, y - 400); }, newsletterMiddle);
    await expect.poll(top).toBe(newsletterMiddle - 400);
    await f.page.waitForTimeout(100);
    await reader.evaluate((el, y) => { el.scrollTo(0, y); }, newsletterMiddle);
    await expect.poll(top).toBe(newsletterMiddle);
    await returnTo('Figure article', figureEnd);
    await returnTo('Newsletter article', newsletterMiddle);

    // After a real click on its tab the reader owns the keyboard, without a click in the article.
    const atEnd = () => reader.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
    const focused = () => f.app.evaluate(({ webContents }) => webContents.getFocusedWebContents()?.getURL() ?? '');
    const clickTab = async (name: string) => {
      const box = (await tab(name).boundingBox())!;
      const origin = await f.app.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0], bounds = window.getContentBounds();
        return { x: bounds.x, y: bounds.y, zoom: window.webContents.getZoomFactor() };
      });
      await nativeInput({ click: { x: origin.x + (box.x + box.width / 2) * origin.zoom, y: origin.y + (box.y + box.height / 2) * origin.zoom } });
      await expect(tab(name)).toHaveAttribute('aria-selected', 'true');
      await expect(reader).toHaveAttribute('data-reader-theme', /.+/);
    };
    await clickTab('Figure article'); await clickTab('Newsletter article');
    await expect(reader).toBeFocused();
    await nativeInput({ keys: ['End'] });
    await expect.poll(atEnd).toBeLessThan(2);
    const newsletterEnd = await top();
    await returnTo('Figure article', figureEnd);
    await returnTo('Newsletter article', newsletterEnd);

    // A keyboard tab switch hides the live page that holds native focus. The reader it lands on
    // must receive the keys, not the hidden page.
    await f.page.evaluate(url => window.marktex.openLink(url), `${f.origin}/first`);
    await expect(tab('Research page')).toHaveAttribute('aria-selected', 'true');
    await expect.poll(focused).toBe(`${f.origin}/first`);
    await f.app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('menu-previous-tab')!.click());
    await expect(tab('Newsletter article')).toHaveAttribute('aria-selected', 'true');
    await expect(reader).toHaveAttribute('data-reader-theme', /.+/);
    await expect.poll(async () => Math.abs(await top() - newsletterEnd)).toBeLessThanOrEqual(1);
    await expect.poll(focused).toBe(f.page.url());
    await expect(reader).toBeFocused();
    await nativeInput({ keys: ['Home'] });
    await expect.poll(top).toBe(0);
    await returnTo('Figure article', figureEnd);
    await returnTo('Newsletter article', 0);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('a reader whose theme cannot be loaded shows the plain article and reports it, then takes the next theme', async () => {
  const f = await fixture(false);
  try {
    const reader = f.page.locator('.web-reader');
    await f.page.evaluate(url => window.marktex.openLink(url), `${f.origin}/article-breaks`);
    await expect(f.page.getByRole('tab', { name: /Newsletter article/ })).toHaveAttribute('aria-selected', 'true');
    // Theme assembly is the first use of replaceSync in a fresh shell; fail it once.
    await f.page.evaluate(() => {
      const original = CSSStyleSheet.prototype.replaceSync;
      CSSStyleSheet.prototype.replaceSync = function () { CSSStyleSheet.prototype.replaceSync = original; throw new Error('theme assembly failed'); };
    });
    await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
    await expect(reader.locator('h1').first()).toBeVisible();
    await expect(reader.getByText('Break paragraph 0')).toBeVisible();
    await expect(reader).toHaveAttribute('data-reader-theme', '');
    await expect(reader).toBeFocused();
    const report = f.page.getByRole('alert').filter({ hasText: 'Reader theme could not be loaded: theme assembly failed' });
    await expect(report).toBeVisible();
    // The failed load is not remembered: the next theme styles the article and retires the report.
    await f.page.evaluate(() => window.marktex.executeApplicationMenuItem('preview-theme-solarized-light'));
    await expect(reader).toHaveAttribute('data-reader-theme', 'solarized-light');
    await expect(reader.getByText('Break paragraph 0')).toBeVisible();
    await expect(report).toHaveCount(0);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});

test('a reader first opened after a code file was highlighted still gets its theme', async () => {
  // The grammar engine and the reader theme read the same theme catalog, and here the engine comes
  // first. Every language server is off, so only the bundled grammar colors the script.
  const f = await fixture(false, undefined, { prepare: async root => {
    const settings = path.join(root, 'config/Setdown'); await mkdir(settings, { recursive: true });
    const profiles = (await Promise.all(['profiles.json', 'zed-profiles.json'].map(async name =>
      JSON.parse(await readFile(path.resolve('src/main/language/catalog', name), 'utf8')).profiles as { id: string }[]))).flat();
    await writeFile(path.join(settings, 'language-servers.json'), JSON.stringify({ version: 1, preferred: {}, custom: [],
      servers: Object.fromEntries(profiles.map(profile => [profile.id, { enabled: false }])) }));
    await writeFile(path.join(root, 'deploy.sh'), '#!/usr/bin/env bash\naws sts get-caller-identity --query Account\n');
  } });
  try {
    await f.page.evaluate(file => window.marktex.openLink(`marktex-resource://file${file}`), path.join(f.root, 'deploy.sh'));
    await expect(f.page.getByRole('tab', { name: /deploy\.sh/ })).toHaveAttribute('aria-selected', 'true');
    // Monaco's own shell tokenizer leaves a command name in the plain foreground: this color is the engine's.
    await expect(f.page.locator('.editor-surface .view-line > span > span').filter({ hasText: /^aws\s*$/ }))
      .toHaveCSS('color', 'rgb(9, 105, 218)');
    await f.page.evaluate(url => window.marktex.openLink(url), `${f.origin}/article-breaks`);
    await expect(f.page.getByRole('tab', { name: /Newsletter article/ })).toHaveAttribute('aria-selected', 'true');
    await f.page.getByRole('button', { name: 'Enter reader mode' }).click();
    const reader = f.page.locator('.web-reader');
    await expect(reader.getByText('Break paragraph 0')).toBeVisible();
    await expect(reader).toHaveAttribute('data-reader-theme', 'github-light');
    await expect(f.page.getByRole('alert').filter({ hasText: 'Reader theme could not be loaded' })).toHaveCount(0);
    expect(f.errors).toEqual([]);
  } finally { await f.dispose(); }
});
