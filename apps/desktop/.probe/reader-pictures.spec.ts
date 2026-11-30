import { expect, test } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fixture } from '../test/support/browser/browser-fixture';

// Exploration only: how large the pictures of real news articles are in reader mode.
// PROBE_URLS = space-separated article addresses, PROBE_OUT = output folder, PROBE_SIZE = "width,height" of the window.
const out = process.env.PROBE_OUT!;
const urls = (process.env.PROBE_URLS ?? '').split(/\s+/).filter(Boolean);
const [width, height] = (process.env.PROBE_SIZE ?? '1000,808').split(',').map(Number);
test('reader pictures probe', async () => {
  test.setTimeout(400_000);
  await mkdir(out, { recursive: true });
  const f = await fixture();
  const note = (label: string, value: unknown) => console.log(`== ${label} ${JSON.stringify(value)}`.slice(0, 6000));
  try {
    await f.app.evaluate(({ BrowserWindow }, size) => { const window = BrowserWindow.getAllWindows()[0]; window.unmaximize(); window.setSize(size[0], size[1]); }, [width, height]);
    for (const [index, url] of urls.entries()) {
      await f.page.evaluate(url => window.marktex.openLink(url), url);
      const enter = f.page.getByRole('button', { name: 'Enter reader mode' });
      await expect(enter).toBeEnabled({ timeout: 90_000 });
      await f.page.waitForTimeout(6000);
      await enter.click();
      const reader = f.page.getByRole('region', { name: 'Reader mode', exact: true });
      await expect(reader).toBeVisible({ timeout: 30_000 });
      await f.page.waitForTimeout(5000);
      const report = await reader.evaluate(async element => {
        const images = [...element.querySelectorAll('img')];
        await Promise.all(images.map(image => image.complete ? null : new Promise(resolve => { image.addEventListener('load', resolve, { once: true }); image.addEventListener('error', resolve, { once: true }); setTimeout(resolve, 8000); })));
        const pane = element.getBoundingClientRect(), column = element.querySelector('.web-reader-content')!.getBoundingClientRect();
        return {
          pane: [Math.round(pane.width), Math.round(pane.height)], column: Math.round(column.width),
          images: images.map(image => { const box = image.getBoundingClientRect(); return {
            box: [Math.round(box.width), Math.round(box.height)], left: Math.round(box.left - column.left), natural: [image.naturalWidth, image.naturalHeight],
            attributes: [image.getAttribute('width'), image.getAttribute('height')], parent: image.parentElement!.tagName, figure: !!image.closest('figure'), alt: (image.alt ?? '').slice(0, 30) }; }),
          figures: [...element.querySelectorAll('figure')].slice(0, 3).map(figure => figure.outerHTML.replace(/\s+/g, ' ').slice(0, 900)),
          svgs: [...element.querySelectorAll('svg')].filter(svg => !svg.closest('.katex')).slice(0, 6).map(svg => { const box = svg.getBoundingClientRect(); return {
            box: [Math.round(box.width), Math.round(box.height)], parents: [svg.parentElement!.tagName, svg.parentElement!.parentElement?.tagName], html: svg.outerHTML.slice(0, 160) }; }),
        };
      });
      note(`article ${index} ${url}`, report);
      await writeFile(path.join(out, `article-${index}.html`), await reader.evaluate(element => element.querySelector('.web-reader-content')!.innerHTML));
      // One screenshot for each of the first pictures, scrolled so the picture starts just under the top edge.
      const count = Math.min(4, report.images.filter(image => image.box[1] > 80).length);
      for (let picture = 0; picture < count; picture++) {
        await reader.evaluate((element, picture) => {
          const image = [...element.querySelectorAll('img')].filter(image => image.getBoundingClientRect().height > 80)[picture];
          element.scrollTop += image.getBoundingClientRect().top - element.getBoundingClientRect().top - 60;
        }, picture);
        await f.page.waitForTimeout(500);
        await f.page.screenshot({ path: path.join(out, `article-${index}-picture-${picture}.png`) });
      }
    }
    note('errors', f.errors);
  } finally { await f.dispose(); }
});
