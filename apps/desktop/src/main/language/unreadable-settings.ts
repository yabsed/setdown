import { renameSync } from 'node:fs';
import path from 'node:path';

// A settings file that cannot be read must not take language support with it.
//
// `language-servers.json` holds what a person chose in Language Support, and `catalog.json` what
// was last learned about the tools of other languages. Each is checked whole when it is read, and
// one value that is not understood (a file edited by hand, a file a newer version wrote, a write
// cut short by a full disk) made every read fail. Every language then showed "No project checks
// are active" beside an internal error, for every file and at every start, and nothing in the app
// could repair it: the only way out was to find and delete a hidden file.
//
// The file is not thrown away and not repaired by guessing. It is kept beside itself under a name
// that says when it was set aside, the settings start from their defaults, and the person is told
// once, in Language Support, what happened and where the file is.

export type UnreadableSettings = { file: string; kept: string; reason: string };

/** Opens what reads `file`. If that fails, the file is kept under another name and the opening is tried once more without it. */
export function openOrSetAside<T>(file: string, open: () => T, now: Date = new Date()): { value: T; unreadable?: UnreadableSettings } {
  try { return { value: open() }; }
  catch (error) {
    // The time on the person's clock: the name is read by them, beside the files of that folder.
    const two = (value: number) => String(value).padStart(2, '0');
    const stamp = [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate()), two(now.getHours()), two(now.getMinutes()), two(now.getSeconds())].join('-');
    const kept = path.join(path.dirname(file), `${path.basename(file, '.json')}.unreadable-${stamp}.json`);
    // Where the file cannot be moved (a folder that may not be written) nothing can be repaired here: the first failure is the one to report.
    try { renameSync(file, kept); } catch { throw error; }
    const reason = (error instanceof Error ? error.message : String(error)).split('\n')[0].slice(0, 200);
    console.warn(`${file} could not be read (${reason}). It was kept as ${kept}; the defaults are in use.`);
    return { value: open(), unreadable: { file, kept, reason } };
  }
}

/** The one sentence a person reads about it. */
export function unreadableNotice(found: UnreadableSettings): string {
  return `Your language settings could not be read, so the defaults are in use. The file was kept as ${path.basename(found.kept)} in ${path.dirname(found.kept)}.`;
}
