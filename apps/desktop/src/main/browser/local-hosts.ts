import { promises as fs } from 'node:fs';
import path from 'node:path';

/** Host names in a hosts file: every name after the address on a line, without comments. */
export function hostNames(text: string): Set<string> {
  const names = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const [address, ...rest] = line.replace(/#.*/, '').trim().split(/\s+/);
    if (!address) continue;
    for (const name of rest) if (/^[\w-]+(\.[\w-]+)*$/.test(name)) names.add(name.toLowerCase());
  }
  return names;
}

/**
 * Names this computer resolves from its own hosts file. A single word typed in
 * the address bar is an address when it is one of them (Min's `js/util/hosts.js`);
 * otherwise it is a search.
 */
export class LocalHosts {
  private names = new Set<string>();
  private loading?: Promise<void>;
  private readonly file = process.platform === 'win32'
    ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'drivers', 'etc', 'hosts') : '/etc/hosts';
  load(): Promise<void> {
    return this.loading ??= fs.readFile(this.file, 'utf8').then(text => { this.names = hostNames(text.slice(0, 1024 * 1024)); }, () => undefined);
  }
  has = (name: string): boolean => this.names.has(name.toLowerCase());
}
