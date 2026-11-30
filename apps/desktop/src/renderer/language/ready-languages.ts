/** The languages Language Support lists as ready, one for each name a person reads.
 *
 * The catalog tells dialects apart that a person does not: five kinds of YAML file are all named
 * "YAML", and `gomod`, `gowork` and `gotmpl` have no written name at all, only the id the editor
 * gives them. The list showed "YAML" five times and those ids beside "Go". A name is listed once,
 * under the language whose id is that name where there is one; a language without a written name
 * is left out when a listed language already stands for every tool that serves it. */
export function readyLanguageList<T extends { id: string; name: string; servers: readonly string[] }>(languages: readonly T[], working: ReadonlySet<string>): T[] {
  const written = (name: string) => name !== name.toLocaleLowerCase();
  const named = new Map<string, T>();
  for (const item of languages) {
    if (!item.servers.some(id => working.has(id))) continue;
    const held = named.get(item.name);
    if (!held || held.id !== held.name.toLocaleLowerCase() && item.id === item.name.toLocaleLowerCase()) named.set(item.name, item);
  }
  const spoken = new Set([...named.values()].filter(item => written(item.name)).flatMap(item => item.servers.filter(id => working.has(id))));
  return [...named.values()].filter(item => written(item.name) || !item.servers.filter(id => working.has(id)).every(id => spoken.has(id)))
    .sort((a, b) => a.name.localeCompare(b.name));
}
