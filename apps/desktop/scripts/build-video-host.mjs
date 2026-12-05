import { spawn } from 'node:child_process';
import { copyFile, cp, mkdir, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The video player's engine: libmpv with FFmpeg inside, the program that plays with it and the addon that receives
// its pictures (tooling/media-build, tooling/video-host, tooling/video-fd). It is built in a container, because the
// result has to run on every distribution the app runs on, and copied to dist-electron/video-host.
// Linux only for now: elsewhere the app plays with Chromium's own decoders, as it does when this directory is absent.
const desktop = fileURLToPath(new URL('../', import.meta.url));
const root = path.resolve(desktop, '../..');
const destination = path.join(desktop, 'dist-electron/video-host');
const FILES = ['libmpv.so.2', 'setdown-video-host', 'video-fd.node'];

const run = (command, args, options = {}) => new Promise((resolve, reject) => {
  let output = '';
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'inherit'], ...options });
  child.stdout.setEncoding('utf8'); child.stdout.on('data', text => { output += text; });
  child.on('error', reject);
  child.on('exit', code => code === 0 ? resolve(output.trim()) : reject(Error(`${path.basename(command)} exited ${code}`)));
});

// A library that cannot be loaded, or an mpv without its renderer, fails the build and not somebody's video.
const smokeTest = directory => new Promise((resolve, reject) => {
  const child = spawn(path.join(directory, 'setdown-video-host'), ['--software', '--option', 'ao=null'], { stdio: ['pipe', 'pipe', 'inherit', 'pipe'] });
  let output = '';
  const timer = setTimeout(() => { child.kill('SIGKILL'); reject(Error('The video host did not answer.')); }, 20000);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', text => { output += text; if (output.includes('\n')) child.stdin.end('quit\n'); });
  for (const stream of [child.stdin, child.stdio[3]]) stream.on('error', () => {});
  child.on('error', error => { clearTimeout(timer); reject(error); });
  child.on('exit', () => {
    clearTimeout(timer);
    try {
      const ready = JSON.parse(output.split('\n')[0] || 'null');
      if (ready?.event !== 'ready' || !ready.mpv) throw Error(`The video host said: ${output.slice(0, 200) || 'nothing'}`);
      resolve(ready.mpv);
    } catch (error) { reject(error); }
  });
});

if (process.platform !== 'linux') console.log('[video-host] not built on this platform; videos play with Chromium\'s decoders');
else if (process.env.SETDOWN_VIDEO_HOST === 'skip') console.log('[video-host] skipped (SETDOWN_VIDEO_HOST=skip)');
else {
  const built = await run('bash', [path.join(root, 'tooling/media-build/build.sh')], { cwd: root });
  const version = await smokeTest(built);
  await mkdir(destination, { recursive: true });
  // A running app still executes the installed files; each new one is written beside its old one and takes its name.
  for (const name of FILES) {
    const installed = path.join(destination, name), fresh = `${installed}.new`;
    await copyFile(path.join(built, name), fresh);
    await rename(fresh, installed);
  }
  await copyFile(path.join(built, 'SOURCES.txt'), path.join(destination, 'SOURCES.txt'));
  await copyFile(path.join(root, 'tooling/video-host/NOTICE'), path.join(destination, 'NOTICE'));
  await cp(path.join(root, 'tooling/video-host/shaders'), path.join(destination, 'shaders'), { recursive: true });
  await rm(path.join(destination, 'licenses'), { recursive: true, force: true });
  await cp(path.join(built, 'licenses'), path.join(destination, 'licenses'), { recursive: true });
  // Each change to the recipe or the sources gets a directory of its own; only the current one is kept.
  const media = path.dirname(built);
  for (const name of await readdir(media))
    if (/^(partial-)?[0-9a-f]{16}$/.test(name) && name !== path.basename(built)) await rm(path.join(media, name), { recursive: true, force: true });
  console.log(`[video-host] ${version}`);
}
