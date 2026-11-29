import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEFAULT_SEARCH_ENGINE, isSearchEngine, type SearchEngineId } from '../../core/browser/search-engines';

/** The engine a typed search and "Search for …" use, kept in its own small file like the other menu choices. */
export class SearchEngineStore {
  engine: SearchEngineId = DEFAULT_SEARCH_ENGINE;
  constructor(private readonly file: string) {}
  load(): SearchEngineId {
    try {
      const stored = JSON.parse(readFileSync(this.file, 'utf8')) as { engine?: unknown };
      this.engine = isSearchEngine(stored.engine) ? stored.engine : DEFAULT_SEARCH_ENGINE;
    } catch { /* First launch or invalid settings. */ this.engine = DEFAULT_SEARCH_ENGINE; }
    return this.engine;
  }
  set(engine: SearchEngineId): void {
    if (!isSearchEngine(engine)) return;
    this.engine = engine;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file + '.tmp', JSON.stringify({ engine }));
      renameSync(this.file + '.tmp', this.file);
    } catch (error) { console.error(`Could not save ${this.file}`, error); }
  }
}
