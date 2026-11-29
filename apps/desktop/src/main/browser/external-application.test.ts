import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { applicationLabel, desktopEntryName } from './external-application';

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'setdown-external-app-')); });
afterEach(() => rm(root, { recursive: true, force: true }));

test('reads the name of the application itself, not of one of its actions', () => {
  expect(desktopEntryName('[Desktop Entry]\nType=Application\nName[ko]=줌\nName=Zoom Workplace\nExec=zoom %U\n\n[Desktop Action Mute]\nName=Mute')).toBe('Zoom Workplace');
  expect(desktopEntryName('# comment\n[Desktop Action New]\nName=New Window\n[Desktop Entry]\nName = Mail \n')).toBe('Mail');
  expect(desktopEntryName('[Desktop Entry]\nExec=tool\n[Desktop Action A]\nName=Action')).toBe('');
});
test('names a link handler by its desktop entry, looked up in the user folder before the system folders', async () => {
  const user = path.join(root, 'user'), system = path.join(root, 'system');
  await mkdir(path.join(user, 'applications'), { recursive: true }); await mkdir(path.join(system, 'applications'), { recursive: true });
  await writeFile(path.join(system, 'applications', 'us.zoom.Zoom.desktop'), '[Desktop Entry]\nName=Zoom\n');
  await writeFile(path.join(system, 'applications', 'mail.desktop'), '[Desktop Entry]\nName=System Mail\n');
  await writeFile(path.join(user, 'applications', 'mail.desktop'), '[Desktop Entry]\nName=My Mail\n');
  const env = { XDG_DATA_HOME: user, XDG_DATA_DIRS: `relative:${system}` };
  expect(applicationLabel('us.zoom.Zoom.desktop', env)).toBe('Zoom');
  expect(applicationLabel('mail.desktop', env)).toBe('My Mail');
  // Without its entry, the file's name without the suffix; a name that is not a desktop file is shown as given.
  expect(applicationLabel('unknown-app.desktop', env)).toBe('unknown-app');
  expect(applicationLabel('Google Chrome', env)).toBe('Google Chrome');
  expect(applicationLabel('../../etc/passwd.desktop', env)).toBe('../../etc/passwd.desktop');
});
