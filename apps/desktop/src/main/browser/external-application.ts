import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** `Name` in the main group of a desktop entry; translated names are not read. */
export function desktopEntryName(text: string): string {
  let main = false;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('[')) { if (main) break; main = line.trim() === '[Desktop Entry]'; continue; }
    const name = main ? /^Name\s*=\s*(.+)$/.exec(line)?.[1].trim() : undefined;
    if (name) return name.slice(0, 80);
  }
  return '';
}

/**
 * The name people know an application by. On Linux Electron names the handler
 * of a link by its desktop file (`us.zoom.Zoom.desktop`); the name is in that file.
 */
export function applicationLabel(handler: string, env: NodeJS.ProcessEnv = process.env): string {
  if (!/^[\w.+-]+\.desktop$/.test(handler)) return handler.slice(0, 80);
  const folders = [env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), ...(env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':')];
  for (const folder of folders) {
    if (!path.isAbsolute(folder)) continue;
    try { const name = desktopEntryName(readFileSync(path.join(folder, 'applications', handler), 'utf8').slice(0, 65536)); if (name) return name; }
    catch { /* Not in this folder. */ }
  }
  return handler.replace(/\.desktop$/, '');
}
