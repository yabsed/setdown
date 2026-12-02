import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { TAB_STRIP_HEIGHT } from './chrome-metrics';

test('the window buttons are drawn at the height the shell gives the tab strip', () => {
  const css = readFileSync(path.join(process.cwd(), 'src/renderer/style.css'), 'utf8');
  expect(css.match(/--tab-strip-height:\s*(\d+)px/g)).toEqual([`--tab-strip-height: ${TAB_STRIP_HEIGHT}px`]);
});
