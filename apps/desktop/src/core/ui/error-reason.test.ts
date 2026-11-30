import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { errorReason } from './error-reason';

test('only the reason of a rejected request is shown', () => {
  expect(errorReason(new Error("Error invoking remote method 'browser:command': Error: The page is gone."))).toBe('The page is gone.');
  expect(errorReason("Error: Error invoking remote method 'project:git-run': Error: Open the parent repository first.")).toBe('Open the parent repository first.');
  expect(errorReason("Error invoking remote method 'x': TypeError: bad")).toBe('TypeError: bad');
});
test('a plain failure keeps its words', () => {
  expect(errorReason(new Error('No space left on device'))).toBe('No space left on device');
  expect(errorReason('Error: Error: nested')).toBe('nested');
  expect(errorReason(undefined)).toBe('undefined');
});

test('the window never words a caught failure by hand', () => {
  // A rejected request arrives wrapped, so `error.message` put "Error invoking remote method
  // 'project:git-diff-preview': Error: …" on screen. Thirty-odd places did that before 2026-11-30.
  const root = path.resolve(__dirname, '../../renderer');
  const byHand = /(\w+) instanceof Error \? \1\.message : (?:String\(\1\)|\1\))/;
  const offenders = (readdirSync(root, { recursive: true }) as string[])
    .filter(file => /\.(?:ts|svelte)$/.test(file) && !/\.test\.ts$/.test(file))
    .filter(file => byHand.test(readFileSync(path.join(root, file), 'utf8')));
  expect(offenders).toEqual([]);
});
