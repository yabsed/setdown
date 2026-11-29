import { DEFAULT_SEARCH_ENGINE, searchEngine, searchURL, type SearchEngineId } from '../../core/browser/search-engines';

/**
 * The user's search engine, read wherever the application turns words into a
 * search address: the address bar, "Search for …" on a page, and a reader's
 * "Search". `main.ts` points `engine` at the stored choice.
 */
export const searchSetting = {
  engine: (): SearchEngineId => DEFAULT_SEARCH_ENGINE,
  label(): string { return searchEngine(this.engine()).label; },
  url(query: string): string { return searchURL(query, this.engine()); },
};
