import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { Notebook, getDefaultNotebookConfig, type FileSystemApi } from 'crossnote';
import { keepStandaloneImagesAsImages, type BlockParser } from './standalone-images';

const reads: string[] = [];
const fs: FileSystemApi = {
  readFile: async (file) => { reads.push(file); throw Object.assign(Error(`ENOENT: ${file}`), { code: 'ENOENT' }); },
  writeFile: async () => {}, mkdir: async () => {},
  exists: async () => false, readdir: async () => [], unlink: async () => {},
  stat: async () => ({ mtimeMs: 0, ctimeMs: 0, size: 0,
    isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false }),
};
let notebook: Notebook;
const keep = (text: string) => keepStandaloneImagesAsImages(text, notebook.md as unknown as BlockParser);

async function preview(text: string) {
  const engine = notebook.getNoteMarkdownEngine('/notes/draft.md');
  const { html } = await engine.parseMD(keep(text), {
    isForPreview: true, useRelativeFilePath: false, hideFrontMatter: false,
  });
  return html;
}

beforeAll(async () => {
  notebook = await Notebook.init({ notebookPath: '/notes', fs, config: {
    ...getDefaultNotebookConfig(), markdownParser: 'markdown-it', enableScriptExecution: false,
    protocolsWhiteList: 'http://, https://, file://, marktex-resource://, mailto:, tel:',
  } });
});

afterEach(() => { reads.length = 0; vi.unstubAllGlobals(); });

const WSJ = 'https://images.wsj.net/im-85854286?width=1280&size=1.77777778';

test.each([
  ['a pasted web image', `![Remote image](<${WSJ}>)`],
  ['the same address without brackets', `![Remote image](${WSJ})`],
  ['an address with a recognised extension', '![Remote image](https://example.test/photo.png)'],
  ['a pasted local image', '![Pasted image](<draft.assets/pasted-20261204-101010.png>)'],
])('shows %s as an image without reading or downloading it', async (_, line) => {
  const fetch = vi.fn(async () => new Response('\xff\xd8\xff\xe0JFIF'));
  vi.stubGlobal('fetch', fetch);
  const html = await preview(`# Title\n\n${line}\n\nAfter.`);
  expect(html).toMatch(/<img [^>]*alt="(?:Remote|Pasted) image"/);
  expect(html).not.toContain('ENOENT');
  expect(html).not.toContain('JFIF');
  expect(reads).toEqual([]);
  expect(fetch).not.toHaveBeenCalled();
});

test('keeps a plain local path as a Crossnote file embed', async () => {
  expect(keep('![](notes.md)')).toBe('![](notes.md)');
  await preview('![](notes.md)');
  expect(reads).toEqual(['/notes/notes.md']);
});

test('changes only the end of image lines in paragraph or heading text', () => {
  const text = [
    '---',
    `cover: ![c](${WSJ})`,
    `![front](${WSJ})`,
    '---',
    `![a](<${WSJ}>)  `,
    `> ![quoted](${WSJ})`,
    'Text before ![inline](https://example.test/x?s=1.5) text after.',
    '```markdown',
    `![in code](${WSJ})`,
    '```',
    '',
    `    ![indented code](${WSJ})`,
    '',
    `![with attributes](${WSJ}){width=300}`,
    `![titled](<${WSJ}> "Micron")\r`,
  ].join('\n');
  expect(keep(text).split('\n')).toEqual([
    '---',
    `cover: ![c](${WSJ})`,
    `![front](${WSJ})`,
    '---',
    `![a](<${WSJ}>)<!---->  `,
    `> ![quoted](${WSJ})<!---->`,
    'Text before ![inline](https://example.test/x?s=1.5) text after.',
    '```markdown',
    `![in code](${WSJ})`,
    '```',
    '',
    `    ![indented code](${WSJ})`,
    '',
    `![with attributes](${WSJ}){width=300}<!---->`,
    `![titled](<${WSJ}> "Micron")<!---->\r`,
  ]);
});

test('leaves documents without such lines as the same string', () => {
  const text = '# Plain\n\n![local](image.png)\n\n```\n![](https://example.test/a)\n```';
  expect(keep(text)).toBe(text);
  expect(keep('No images.')).toBe('No images.');
});

test('the rendered image keeps alt text, title and attributes', async () => {
  vi.stubGlobal('fetch', vi.fn());
  const html = await preview(`![titled](<${WSJ}> "Micron"){width=300}`);
  const image = html.match(/<img [^>]*>/)?.[0] ?? '';
  expect(image).toContain(`src="${WSJ.replace(/&/g, '&amp;')}"`);
  expect(image).toContain('alt="titled"');
  expect(image).toContain('title="Micron"');
  expect(image).toContain('width="300"');
});
