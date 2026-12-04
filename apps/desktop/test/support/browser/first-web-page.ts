/**
 * How long a test waits for the first web page of a fresh profile. That page asks
 * its server only after the built-in extensions have started (`ensureReady` in
 * `main/browser/browser-manager.ts`), and uBlock compiles its filters on its first
 * run: 2–4 s on an idle machine, 15–21 s measured with every core busy. A test of
 * something else waits for that start once, here, and keeps the ordinary limit for
 * everything it is about.
 */
export const FIRST_WEB_PAGE = { timeout: 60_000 };
