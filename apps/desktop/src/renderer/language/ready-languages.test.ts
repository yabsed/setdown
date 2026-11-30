import { expect, test } from 'vitest';
import { readyLanguageList } from './ready-languages';

test('a name is listed once, and an id without a written name gives way to the language that speaks for its tool', () => {
  // The names and ids the catalog gave in a real run (target/validation/lsp-faults-2026-11-30/ok-rust/before-notes.txt).
  const languages = [
    { id: 'go', name: 'Go', servers: ['gopls'] }, { id: 'gomod', name: 'gomod', servers: ['gopls'] }, { id: 'gowork', name: 'gowork', servers: ['gopls'] },
    { id: 'gotmpl', name: 'gotmpl', servers: ['gopls'] }, { id: 'json', name: 'JSON', servers: ['json-lsp'] }, { id: 'json-ld', name: 'json-ld', servers: ['json-lsp'] },
    { id: 'github-action', name: 'YAML', servers: ['yaml-language-server'] }, { id: 'yaml', name: 'YAML', servers: ['yaml-language-server'] },
    { id: 'dockercompose', name: 'YAML', servers: ['yaml-language-server'] }, { id: 'docker-bake', name: 'docker-bake', servers: ['docker-language-server'] },
    { id: 'zig', name: 'Zig', servers: ['zls'] },
  ];
  const working = new Set(['gopls', 'json-lsp', 'yaml-language-server', 'docker-language-server']);
  expect(readyLanguageList(languages, working).map(item => `${item.name}:${item.id}`)).toEqual(['docker-bake:docker-bake', 'Go:go', 'JSON:json', 'YAML:yaml']);
  // A dialect whose own language is not ready still appears: nothing else stands for its tool.
  expect(readyLanguageList([{ id: 'gomod', name: 'gomod', servers: ['gopls'] }], working).map(item => item.id)).toEqual(['gomod']);
});
