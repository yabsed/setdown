/** The engines a typed search, "Search for …" and a reader's "Search" can use. Addresses follow Min's `js/util/searchEngine.js`. */
export const SEARCH_ENGINES = [
  { id: 'google', label: 'Google', url: 'https://www.google.com/search?q=%s', home: 'https://www.google.com/' },
  { id: 'bing', label: 'Bing', url: 'https://www.bing.com/search?q=%s', home: 'https://www.bing.com/' },
  { id: 'duckduckgo', label: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s', home: 'https://duckduckgo.com/' },
  { id: 'naver', label: 'Naver', url: 'https://search.naver.com/search.naver?query=%s', home: 'https://www.naver.com/' },
  { id: 'brave', label: 'Brave Search', url: 'https://search.brave.com/search?q=%s', home: 'https://search.brave.com/' },
  { id: 'ecosia', label: 'Ecosia', url: 'https://www.ecosia.org/search?q=%s', home: 'https://www.ecosia.org/' },
  { id: 'startpage', label: 'Startpage', url: 'https://www.startpage.com/do/search?q=%s', home: 'https://www.startpage.com/' },
  { id: 'yahoo', label: 'Yahoo', url: 'https://search.yahoo.com/search?p=%s', home: 'https://search.yahoo.com/' },
] as const;
export type SearchEngineId = typeof SEARCH_ENGINES[number]['id'];
export const DEFAULT_SEARCH_ENGINE: SearchEngineId = 'google';

export const isSearchEngine = (value: unknown): value is SearchEngineId => SEARCH_ENGINES.some(engine => engine.id === value);
export const searchEngine = (id: SearchEngineId | undefined) => SEARCH_ENGINES.find(engine => engine.id === id) ?? SEARCH_ENGINES[0];
/** The page a new web tab opens: the chosen engine's own front page. */
export const searchHome = (id?: SearchEngineId): string => searchEngine(id).home;
/** The address that searches `query` with the chosen engine. */
export const searchURL = (query: string, id?: SearchEngineId): string => searchEngine(id).url.replace('%s', encodeURIComponent(query));
