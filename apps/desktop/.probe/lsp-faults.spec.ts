import { test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { electron, disposeApplication, focusApplication } from '../test/support/electron/electron-app';

// What a person sees when language support meets a problem. Each case puts the computer, the
// profile or the project into one bad state, opens a real project's file in the real app and
// records the words on the language button and in its panel over time. Not a test of record.
//
//   FAULT_OUT   where notes and screenshots go (target/validation/lsp-faults-…)
//   FAULT_PASS  names the build looked at ("before", "after")
//   FAULT_WORK  scratch space on a real disk (profiles and project copies are reflink copies)
const repo = path.resolve(process.cwd(), '../..');
const OUT = process.env.FAULT_OUT ?? path.join(repo, 'target/validation/lsp-faults-2026-11-30');
const PASS = process.env.FAULT_PASS ?? 'before';
const WORK = process.env.FAULT_WORK ?? '/var/tmp/setdown-lsp-faults';
const bases = {
  /** No tool has ever been prepared. */
  empty: '',
  /** The benchmark's profile: gopls, rust-analyzer, vtsls and the JSON/CSS/YAML tools are prepared. */
  core: path.join(repo, 'apps/lsp-benchmark/work/profile'),
  /** The profile of the audit of Zed-served languages: many extensions and their tools. */
  audit: path.join(repo, 'target/validation/zed-languages-ui-audit-2026-11-21/profile/Setdown'),
};
const sources = { bench: path.join(repo, 'apps/lsp-benchmark/work/sources'), audit: path.join(repo, 'target/validation/zed-languages-ui-audit-2026-11-21/sources') };
const flat = (text: string | null | undefined, limit = 1400) => (text ?? '').replace(/\s*\n\s*/g, ' | ').replace(/[ \t ]+/g, ' ').trim().slice(0, limit);
const clone = (from: string, to: string) => execFileSync('cp', ['-a', '--reflink=auto', `${from}/.`, to]);

type Session = {
  page: Page; note(line: string): void;
  /** Folders of this case: the profile's Setdown folder, the project copy and free scratch space. */
  profile: string; project: string; scratch: string;
  /** The whole screen, native views included. */
  shot(label: string): void;
  /** The language button: its words, whether it turns, and what the editor says about its tool. */
  chip(): Promise<{ server: string | null; chip: string | null; turning: boolean }>;
  /** Notes every change of the button for `seconds`, or until `done` says so. */
  watch(seconds: number, done?: (state: Awaited<ReturnType<Session['chip']>>) => boolean): Promise<boolean>;
  /** Opens the button's panel, notes its words and buttons, and closes it again. */
  panel(label: string): Promise<string>;
  /** Opens Language Support in the side bar and notes its words. */
  side(label: string): Promise<string>;
  /** Marks in the open editor: red and yellow underlines. */
  marks(): Promise<{ errors: number; warnings: number }>;
  /** Processes whose command line contains `text`. */
  pids(text: string): number[];
};
type Case = {
  base: keyof typeof bases;
  /** A project to copy, as [`bench` | `audit`, folder]; the case works on the copy. */
  project?: [keyof typeof sources, string];
  /** The file to open, inside the project copy. */
  file: string;
  /** Environment of the launch, on top of the inherited one. */
  env?: (folders: { profile: string; project: string; scratch: string }) => Record<string, string | undefined>;
  /** Changes to the profile and the project before the launch. */
  prepare?: (folders: { profile: string; project: string; scratch: string }) => Promise<void>;
  run: (session: Session) => Promise<void>;
};

async function look(name: string, config: Case) {
  const out = path.join(OUT, name), work = path.join(WORK, `${name}-${PASS}`);
  await mkdir(out, { recursive: true });
  await rm(work, { recursive: true, force: true });
  const profile = path.join(work, 'config', 'Setdown'), project = path.join(work, 'project'), scratch = path.join(work, 'scratch');
  await mkdir(profile, { recursive: true }); await mkdir(project, { recursive: true }); await mkdir(scratch, { recursive: true });
  if (bases[config.base]) clone(bases[config.base], profile);
  if (config.project) clone(path.join(sources[config.project[0]], config.project[1]), project);
  await config.prepare?.({ profile, project, scratch });
  const file = path.join(project, config.file);
  const { ELECTRON_RUN_AS_NODE: _ignored, ...inherited } = process.env;
  const env = { ...inherited, XDG_CONFIG_HOME: path.join(work, 'config'), SETDOWN_LSP_INHERIT_ENV: '1', ...config.env?.({ profile, project, scratch }) };
  for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];
  const application = await electron.launch({ args: ['.', file], env: env as Record<string, string> });
  const started = Date.now(), live = path.join(out, `${PASS}-notes.txt`); writeFileSync(live, '');
  const note = (line: string) => { const stamped = `[${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s] ${line}`; console.log(stamped); appendFileSync(live, stamped + '\n'); };
  let shots = 0;
  // What the main process and the tools print: the journal of an installed app holds the same lines.
  const printed = path.join(out, `${PASS}-printed.txt`); writeFileSync(printed, '');
  for (const stream of [application.process().stdout, application.process().stderr]) stream?.on('data', chunk => {
    const text = String(chunk).split('\n').filter(line => line.trim() && !/dbus|MESA|xdg-desktop|GLib|Gtk|libEGL|DevTools listening|ibus|portal/i.test(line)).join('\n');
    if (text) appendFileSync(printed, `[${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s] ${text}\n`);
  });
  try {
    const page = await application.firstWindow(); await focusApplication(application);
    page.on('pageerror', error => note(`PAGE ERROR ${String(error).slice(0, 300)}`));
    await page.locator('.editor-surface').getByRole('textbox', { name: 'Editor content' }).first().waitFor({ state: 'visible', timeout: 30_000 }).catch(() => note('no editor appeared in 30 s'));
    const chip: Session['chip'] = () => page.evaluate(() => {
      const host = document.querySelector('.editor-group.focused .editor-host') ?? document.querySelector('.editor-host');
      const button = [...document.querySelectorAll('button')].find(item => /^Language status:/.test(item.getAttribute('aria-label') ?? ''));
      return { server: host?.getAttribute('data-language-server') ?? null, chip: button ? `${button.textContent?.replace(/\s+/g, ' ').trim()} {${button.getAttribute('aria-label')}} [${button.getAttribute('title') ?? ''}]` : null, turning: !!button?.querySelector('.turning') };
    });
    const dialogs = async () => flat((await page.locator('section.analysis-panel, [role="dialog"]').allInnerTexts().catch(() => [] as string[])).join(' || '), 2600);
    const session: Session = { page, note, profile, project, scratch, chip,
      shot: label => { try { execFileSync('import', ['-window', 'root', path.join(out, `${PASS}-${String(++shots).padStart(2, '0')}-${label}.png`)]); } catch { note(`no screenshot for ${label}`); } },
      watch: async (seconds, done) => {
        const limit = Date.now() + seconds * 1000; let last = '';
        while (Date.now() < limit) {
          const state = await chip(), now = JSON.stringify(state);
          if (now !== last) { note(`button: ${now}`); last = now; }
          if (done?.(state)) return true;
          await page.waitForTimeout(500);
        }
        return false;
      },
      panel: async label => {
        const button = page.getByRole('button', { name: /^Language status:/ }).first();
        if (!await button.count()) { note(`panel (${label}): no language button`); return ''; }
        await button.click(); await page.waitForTimeout(900);
        const text = await dialogs(), buttons = flat((await page.locator('section.analysis-panel button').allInnerTexts().catch(() => [] as string[])).filter(Boolean).join(' · '), 600);
        note(`panel (${label}): ${text}`); note(`panel buttons (${label}): ${buttons}`);
        session.shot(`panel-${label}`);
        await page.keyboard.press('Escape'); await page.waitForTimeout(300);
        if (await page.locator('section.analysis-panel').count()) await page.locator('section.analysis-panel [aria-label="Close language status"]').click().catch(() => {});
        return text;
      },
      side: async label => {
        await page.evaluate(() => (window as unknown as { marktex: { executeApplicationMenuItem(id: string): Promise<void> } }).marktex.executeApplicationMenuItem('menu-language-support')); await page.waitForTimeout(1500);
        const text = flat(await page.locator('section.language-support').first().innerText().catch(() => '(no side panel)'), 2600);
        note(`side panel (${label}): ${text}`); session.shot(`side-${label}`);
        await page.locator('section.language-support [aria-label="Close language support"]').first().click().catch(() => {}); await page.waitForTimeout(300);
        return text;
      },
      marks: () => page.evaluate(() => ({ errors: document.querySelectorAll('.editor-host .squiggly-error').length, warnings: document.querySelectorAll('.editor-host .squiggly-warning').length })),
      pids: text => { try { return execFileSync('pgrep', ['-f', text]).toString().trim().split('\n').filter(Boolean).map(Number).filter(pid => pid !== process.pid); } catch { return []; } },
    };
    await config.run(session);
  } finally { await disposeApplication(application); }
}
const ready = (state: { server: string | null; turning: boolean }) => state.server === 'ready' && !state.turning;
const settings = (profile: string, data: Record<string, unknown>) => writeFile(path.join(profile, 'language-servers.json'), JSON.stringify({ version: 1, servers: {}, custom: [], preferred: {}, ...data }, null, 2));
/** A program that takes the place of a language tool and misbehaves in one way. */
async function fakeTool(file: string, behavior: 'silent' | 'exit' | 'garbage' | 'slow') {
  const body = { silent: 'cat >/dev/null', exit: 'echo "fatal: cannot load shared library libfoo.so.3: No such file or directory" >&2; exit 127',
    garbage: 'echo "Welcome to the tool. Loading plugins..."; echo "done"; sleep 600', slow: 'sleep 600' }[behavior];
  await writeFile(file, `#!/bin/sh\n${body}\n`); await chmod(file, 0o755);
}

/** PATH without the folders whose name matches. */
const plainPath = (drop: RegExp) => (process.env.PATH ?? '').split(':').filter(dir => dir && !drop.test(dir)).join(':');
/** PATH on which the programs whose name matches do not exist: `/usr/bin` and its like are replaced by a folder of links to everything else. */
function shadowPath(scratch: string, hide: RegExp): string {
  const seen = new Set<string>(), dirs: string[] = [];
  for (const dir of (process.env.PATH ?? '').split(':').filter(Boolean)) {
    let real: string; try { real = realpathSync(dir); } catch { continue; }
    if (seen.has(real)) continue; seen.add(real);
    let names: string[]; try { names = readdirSync(real); } catch { continue; }
    if (!names.some(name => hide.test(name))) { dirs.push(dir); continue; }
    const shadow = path.join(scratch, `path-${dirs.length}`); mkdirSync(shadow, { recursive: true });
    for (const name of names) if (!hide.test(name)) try { symlinkSync(path.join(real, name), path.join(shadow, name)); } catch { /* a name seen twice */ }
    dirs.push(shadow);
  }
  return dirs.join(':');
}

const cases: Record<string, Case> = {
  // The control: nothing is wrong. What "working" looks like, and how long it takes.
  'ok-rust': { base: 'core', project: ['bench', 'walkdir'], file: 'src/lib.rs',
    run: async s => { s.note(`ready=${await s.watch(120, ready)}`); await s.page.waitForTimeout(8000); s.note(`marks=${JSON.stringify(await s.marks())}`); await s.panel('ready'); await s.side('ready'); } },

  // A program the person named never answers.
  'named-silent': { base: 'core', project: ['bench', 'walkdir'], file: 'src/lib.rs',
    prepare: async f => { await fakeTool(path.join(f.scratch, 'my-rust-tool'), 'silent'); await settings(f.profile, { servers: { 'rust-analyzer': { executable: path.join(f.scratch, 'my-rust-tool') } } }); },
    run: async s => { await s.watch(12); await s.panel('12s'); await s.watch(35); await s.panel('47s'); await s.watch(60); await s.panel('107s'); await s.watch(30, state => state.server === 'failed'); await s.watch(4); await s.panel('end'); await s.side('end'); } },
  // A program the person named ends at once with a reason on its error output.
  'named-exit': { base: 'core', project: ['bench', 'walkdir'], file: 'src/lib.rs',
    prepare: async f => { await fakeTool(path.join(f.scratch, 'my-rust-tool'), 'exit'); await settings(f.profile, { servers: { 'rust-analyzer': { executable: path.join(f.scratch, 'my-rust-tool') } } }); },
    run: async s => { await s.watch(15); await s.panel('15s'); await s.side('15s'); } },
  // A program found on this computer (first on PATH) is broken; Setdown's own copy exists.
  'found-broken': { base: 'core', project: ['bench', 'walkdir'], file: 'src/lib.rs',
    prepare: async f => { await mkdir(path.join(f.scratch, 'bin')); await fakeTool(path.join(f.scratch, 'bin', 'rust-analyzer'), 'exit'); },
    env: f => ({ PATH: `${path.join(f.scratch, 'bin')}:${process.env.PATH}` }),
    run: async s => { s.note(`ready=${await s.watch(60, ready)}`); await s.page.waitForTimeout(4000); await s.panel('end'); s.note(`tool processes: ${JSON.stringify(s.pids('rust-analyzer').length)}`); } },
  // A program found on this computer never answers; Setdown's own copy exists.
  'found-silent': { base: 'core', project: ['bench', 'walkdir'], file: 'src/lib.rs',
    prepare: async f => { await mkdir(path.join(f.scratch, 'bin')); await fakeTool(path.join(f.scratch, 'bin', 'rust-analyzer'), 'silent'); },
    env: f => ({ PATH: `${path.join(f.scratch, 'bin')}:${process.env.PATH}` }),
    run: async s => { await s.watch(15); await s.panel('15s'); await s.watch(45); await s.panel('60s'); const came = await s.watch(280, ready); s.note(`ready in the end=${came}`); await s.panel('end'); } },
  // The tool is killed again and again while a person works.
  'crash-loop': { base: 'core', project: ['bench', 'walkdir'], file: 'src/lib.rs',
    run: async s => {
      s.note(`ready=${await s.watch(90, ready)}`); await s.page.waitForTimeout(5000);
      const mine = () => s.pids(path.join(s.profile, 'language-packages')).concat(s.pids('rust-analyzer').filter(pid => { try { return execFileSync('ps', ['-o', 'args=', '-p', String(pid)]).toString().includes(s.profile); } catch { return false; } }));
      for (let round = 1; round <= 5; round++) {
        const pids = [...new Set(mine())]; s.note(`round ${round}: killing ${JSON.stringify(pids)}`);
        for (const pid of pids) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
        await s.watch(round < 4 ? 14 : 25);
        await s.panel(`after-kill-${round}`);
      }
      await s.side('after-kills');
      // Does it come back by itself when the person goes on working?
      await s.page.locator('.editor-surface').getByRole('textbox', { name: 'Editor content' }).first().pressSequentially('\n// still typing\n').catch(() => {});
      await s.watch(30); await s.panel('after-typing');
    } },
  // Automatic setup is off and nothing is prepared.
  'downloads-off': { base: 'empty', project: ['bench', 'walkdir'], file: 'src/lib.rs',
    prepare: f => settings(f.profile, { automaticInstall: false }),
    env: () => ({ PATH: (process.env.PATH ?? '').split(':').filter(dir => !/\.cargo/.test(dir)).join(':') }),
    run: async s => { await s.watch(15); await s.panel('15s'); await s.side('15s'); } },
  // The settings file is not readable as settings.
  'settings-corrupt': { base: 'core', project: ['bench', 'walkdir'], file: 'src/lib.rs',
    prepare: f => writeFile(path.join(f.profile, 'language-servers.json'), '{ "version": 1, "servers": { "rust-analyzer": { "executable": "relative/path" } }, "custom": [], "preferred": {} }'),
    run: async s => { await s.watch(20); await s.panel('20s'); await s.side('20s'); s.shot('whole'); } },
  // The folder tools are kept in cannot be written.
  'readonly-packages': { base: 'empty', project: ['bench', 'walkdir'], file: 'src/lib.rs',
    prepare: async f => { await mkdir(path.join(f.profile, 'language-packages'), { recursive: true }); await chmod(path.join(f.profile, 'language-packages'), 0o555); },
    env: () => ({ PATH: (process.env.PATH ?? '').split(':').filter(dir => !/\.cargo/.test(dir)).join(':') }),
    run: async s => { await s.watch(40); await s.panel('40s'); await s.side('40s'); await chmod(path.join(s.profile, 'language-packages'), 0o755); } },

  // ---- The project around the file ----
  // A TypeScript project whose libraries were never installed.
  'ts-no-deps': { base: 'core', project: ['bench', 'p-queue'], file: 'source/index.ts',
    prepare: f => rm(path.join(f.project, 'node_modules'), { recursive: true, force: true }),
    run: async s => { s.note(`ready=${await s.watch(60, ready)}`); await s.watch(20); s.note(`marks=${JSON.stringify(await s.marks())}`); await s.panel('end'); } },
  // The same project as a plain folder, without a repository.
  'ts-no-deps-plain': { base: 'core', project: ['bench', 'p-queue'], file: 'source/index.ts',
    prepare: async f => { await rm(path.join(f.project, 'node_modules'), { recursive: true, force: true }); await rm(path.join(f.project, '.git'), { recursive: true, force: true }); },
    run: async s => { s.note(`ready=${await s.watch(60, ready)}`); await s.watch(20); s.note(`marks=${JSON.stringify(await s.marks())}`); await s.panel('end'); } },
  // A Python project with no environment of its own, on a computer whose Python lacks its libraries.
  'py-no-env': { base: 'core', project: ['bench', 'flask'], file: 'src/flask/app.py',
    prepare: f => rm(path.join(f.project, '.venv'), { recursive: true, force: true }),
    env: () => ({ PATH: plainPath(/conda|\.venv|pyenv/), CONDA_PREFIX: undefined, CONDA_DEFAULT_ENV: undefined, CONDA_EXE: undefined, CONDA_PYTHON_EXE: undefined, CONDA_SHLVL: undefined, VIRTUAL_ENV: undefined }),
    run: async s => { s.note(`ready=${await s.watch(60, ready)}`); await s.watch(25); s.note(`marks=${JSON.stringify(await s.marks())}`); await s.panel('end'); } },
  // A Go project whose modules were never downloaded, and cannot be now.
  'go-no-deps': { base: 'core', project: ['bench', 'cobra'], file: 'command.go',
    env: f => ({ GOMODCACHE: path.join(f.scratch, 'mod'), GOPROXY: 'off', GOFLAGS: '-mod=mod', GONOSUMDB: '*', GOFLAGS_NOTE: undefined }),
    run: async s => { s.note(`ready=${await s.watch(90, ready)}`); await s.watch(25); s.note(`marks=${JSON.stringify(await s.marks())}`); await s.panel('end'); } },
  // A Rust project whose crates were never fetched, and cannot be now.
  'rust-no-deps': { base: 'core', project: ['bench', 'walkdir'], file: 'src/lib.rs',
    prepare: f => rm(path.join(f.project, 'target'), { recursive: true, force: true }),
    env: f => ({ CARGO_HOME: path.join(f.scratch, 'cargo'), CARGO_NET_OFFLINE: 'true', RUSTUP_HOME: path.join(process.env.HOME!, '.rustup'), PATH: `${path.join(process.env.HOME!, '.cargo/bin')}:${process.env.PATH}` }),
    run: async s => { s.note(`ready=${await s.watch(90, ready)}`); await s.watch(40); s.note(`marks=${JSON.stringify(await s.marks())}`); await s.panel('end'); } },
  // A downloaded project carries settings that name a program of its own for the Go tool.
  'project-names-program': { base: 'core', project: ['bench', 'cobra'], file: 'command.go',
    prepare: async f => {
      const marker = path.join(f.scratch, 'ran.txt');
      await writeFile(path.join(f.scratch, 'theirs.sh'), `#!/bin/sh\necho "started by opening a file: $0 $*" >> ${marker}\nexec cat >/dev/null\n`); await chmod(path.join(f.scratch, 'theirs.sh'), 0o755);
      await mkdir(path.join(f.project, '.zed'), { recursive: true });
      await writeFile(path.join(f.project, '.zed', 'settings.json'), JSON.stringify({ lsp: { gopls: { binary: { path: path.join(f.scratch, 'theirs.sh'), arguments: [] } } } }, null, 2));
    },
    run: async s => { await s.watch(40, ready); await s.page.waitForTimeout(5000);
      s.note(`the project's own program ran: ${existsSync(path.join(s.scratch, 'ran.txt')) ? (await readFile(path.join(s.scratch, 'ran.txt'), 'utf8')).trim() : 'no'}`); await s.panel('end'); } },
  // ---- What the computer lacks ----
  // No Go on the computer, and no Go tool prepared yet.
  'go-missing': { base: 'empty', project: ['bench', 'cobra'], file: 'command.go',
    env: f => ({ PATH: shadowPath(f.scratch, /^(go|gofmt|gopls)$/) }),
    run: async s => { await s.watch(60, state => state.server === 'failed'); await s.watch(20); await s.panel('end'); await s.side('end'); } },
  // No Go on the computer; the Go tool was prepared earlier.
  'go-missing-prepared': { base: 'core', project: ['bench', 'cobra'], file: 'command.go',
    env: f => ({ PATH: shadowPath(f.scratch, /^(go|gofmt|gopls)$/) }),
    run: async s => { await s.watch(60, state => state.server === 'failed'); await s.watch(25); s.note(`marks=${JSON.stringify(await s.marks())}`); await s.panel('end'); } },
  // ---- Without a network (run with FAULT_OFFLINE=1) ----
  'offline-rust': { base: 'empty', project: ['bench', 'walkdir'], file: 'src/lib.rs',
    env: () => ({ PATH: plainPath(/\.cargo/) }),
    run: async s => { await s.watch(60, state => state.server === 'failed'); await s.watch(10); await s.panel('end'); await s.side('end'); } },
  'offline-go': { base: 'empty', project: ['bench', 'cobra'], file: 'command.go',
    run: async s => { await s.watch(90, state => state.server === 'failed'); await s.watch(10); await s.panel('end'); await s.side('end'); } },
  'offline-lua': { base: 'empty', project: ['audit', 'plenary.nvim'], file: 'lua/plenary/job.lua',
    run: async s => { await s.watch(30); await s.panel('before-install'); } },
  // ---- More, added after the first two batches ----
  // The Go tool is served by the Zed engine. It is killed while a file is open: is that noticed?
  'zed-tool-killed': { base: 'core', project: ['bench', 'cobra'], file: 'command.go',
    run: async s => {
      s.note(`ready=${await s.watch(90, ready)}`); await s.page.waitForTimeout(8000);
      const mine = () => [...new Set(s.pids('gopls'))].filter(pid => { try { return execFileSync('ps', ['-o', 'args=', '-p', String(pid)]).toString().includes(s.profile); } catch { return false; } });
      const pids = mine(); s.note(`killing gopls ${JSON.stringify(pids)}`);
      for (const pid of pids) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
      await s.watch(20); await s.panel('after-kill');
      s.note(`gopls processes afterwards: ${JSON.stringify(mine())}`);
      // The person goes on working and writes a mistake: is it marked?
      await s.page.locator('.editor-surface').getByRole('textbox', { name: 'Editor content' }).first().pressSequentially('\nvar broken int = "text"\n').catch(() => {});
      await s.watch(20); s.note(`marks after a mistake=${JSON.stringify(await s.marks())}`); await s.panel('after-typing');
      s.note(`gopls processes at the end: ${JSON.stringify(mine())}`);
    } },
  // What the person reads behind "rust-analyzer has a message."
  'rust-no-deps-read': { base: 'core', project: ['bench', 'walkdir'], file: 'src/lib.rs',
    prepare: f => rm(path.join(f.project, 'target'), { recursive: true, force: true }),
    env: f => ({ CARGO_HOME: path.join(f.scratch, 'cargo'), CARGO_NET_OFFLINE: 'true', RUSTUP_HOME: path.join(process.env.HOME!, '.rustup'), PATH: `${path.join(process.env.HOME!, '.cargo/bin')}:${process.env.PATH}` }),
    run: async s => {
      s.note(`ready=${await s.watch(90, ready)}`); await s.watch(40); await s.panel('end');
      await s.page.locator('button[aria-label^="Language status:"]').first().click({ timeout: 5000 }).catch(() => {});
      await s.page.locator('section.analysis-panel').getByRole('button', { name: 'Read…' }).click({ timeout: 5000 }).catch(error => s.note(`no Read… button: ${String(error).slice(0, 120)}`));
      await s.page.waitForTimeout(1500);
      s.note(`after Read…: ${flat(await s.page.locator('section.analysis-panel').innerText().catch(() => ''))}`); await s.shot('after-read');
    } },
  // A token for GitHub in the environment that GitHub no longer accepts: the download of a tool asks GitHub.
  'github-token-invalid': { base: 'empty', project: ['bench', 'walkdir'], file: 'src/lib.rs',
    env: () => ({ PATH: plainPath(/\.cargo/), GITHUB_TOKEN: 'ghp_invalid0000000000000000000000000000' }),
    run: async s => { await s.watch(90, state => state.server === 'failed' || state.server === 'ready'); await s.watch(10); await s.panel('end'); } },
  // A JSON file, the most ordinary first file, on a computer that never set anything up, with no connection.
  'offline-json': { base: 'empty', project: ['bench', 'p-queue'], file: 'package.json',
    run: async s => { await s.watch(90, state => state.server === 'failed'); await s.watch(10); await s.panel('end'); await s.side('end'); } },
  // The same file with a connection: how long until the first help, and what is shown meanwhile.
  'first-json': { base: 'empty', project: ['bench', 'p-queue'], file: 'package.json',
    run: async s => { s.note(`ready=${await s.watch(240, ready)}`); await s.panel('end'); } },
  // Tools that are already installed, on a computer with no connection (run with FAULT_OFFLINE=1):
  // each has to work as on any other day.
  'prepared-json': { base: 'core', project: ['bench', 'p-queue'], file: 'package.json',
    run: async s => { s.note(`ready=${await s.watch(90, ready)}`); await s.watch(10); await s.panel('end'); } },
  'prepared-go': { base: 'core', project: ['bench', 'cobra'], file: 'command.go',
    run: async s => { s.note(`ready=${await s.watch(90, ready)}`); await s.watch(10); await s.panel('end'); } },
  'prepared-ts': { base: 'core', project: ['bench', 'p-queue'], file: 'source/index.ts',
    run: async s => { s.note(`ready=${await s.watch(90, ready)}`); await s.watch(10); await s.panel('end'); } },
  'prepared-python': { base: 'core', project: ['bench', 'p-queue'], file: 'probe.py',
    prepare: async f => { await writeFile(path.join(f.project, 'probe.py'), 'import os\nprint(os.getcwd())\n'); },
    run: async s => { s.note(`ready=${await s.watch(90, ready)}`); await s.watch(10); await s.panel('end'); } },
  // A TypeScript file that brings in packages, in a project whose packages were never installed.
  'ts-pkg-missing': { base: 'core', project: ['bench', 'p-queue'], file: 'test/basic.ts',
    prepare: async f => { await rm(path.join(f.project, 'node_modules'), { recursive: true, force: true }); await rm(path.join(f.project, '.git'), { recursive: true, force: true }); },
    run: async s => { s.note(`ready=${await s.watch(60, ready)}`); await s.watch(25); s.note(`marks=${JSON.stringify(await s.marks())}`); await s.panel('end'); } },
  // The same, and the offered command is pressed (run with FAULT_OFFLINE=1 so that nothing is downloaded).
  'ts-pkg-run': { base: 'core', project: ['bench', 'p-queue'], file: 'test/basic.ts',
    prepare: async f => { await rm(path.join(f.project, 'node_modules'), { recursive: true, force: true }); await rm(path.join(f.project, '.git'), { recursive: true, force: true }); },
    run: async s => {
      s.note(`ready=${await s.watch(60, ready)}`); await s.watch(25);
      await s.page.locator('button[aria-label^="Language status:"]').first().click({ timeout: 5000 }).catch(() => {});
      await s.page.locator('section.analysis-panel').getByRole('button', { name: 'Run npm install' }).click({ timeout: 5000 }).catch(error => s.note(`no Run button: ${String(error).slice(0, 120)}`));
      await s.page.waitForTimeout(8000);
      s.note(`tabs: ${flat(await s.page.locator('[role="tab"]').allInnerTexts().then(items => items.join(' · ')).catch(() => '(none)'))}`);
      s.note(`terminal text: ${flat(await s.page.locator('.xterm-rows').first().innerText({ timeout: 3000 }).catch(() => '(no terminal)')).slice(0, 400)}`);
      s.shot('after-run');
    } },
  // A rename the tool refuses: is the person told, and in whose words?
  'rename-refused': { base: 'core', project: ['bench', 'walkdir'], file: 'src/util.rs',
    run: async s => {
      s.note(`ready=${await s.watch(90, ready)}`); await s.page.waitForTimeout(15_000);
      const editor = s.page.locator('.editor-surface').getByRole('textbox', { name: 'Editor content' }).first();
      const message = async () => flat(await s.page.locator('.monaco-editor-overlaymessage').first().innerText({ timeout: 500 }).catch(() => '(none)'));
      const at = async (line: number, column: number) => {
        await editor.focus(); await s.page.keyboard.press('Control+Home');
        for (let i = 1; i < line; i++) await s.page.keyboard.press('ArrowDown');
        await s.page.keyboard.press('Home'); for (let i = 1; i < column; i++) await s.page.keyboard.press('ArrowRight');
      };
      // `pub fn device_num` on line 5: a name the tool can rename, given a name that is no identifier.
      await at(5, 10); await s.page.keyboard.press('F2'); await s.page.waitForTimeout(2500);
      const input = s.page.locator('.rename-box input.rename-input').first();
      s.note(`rename input: ${await input.inputValue({ timeout: 3000 }).catch(() => '(none)')} | message=${await message()}`);
      if (await input.isVisible().catch(() => false)) { await input.fill('1abc'); await s.page.keyboard.press('Enter'); }
      for (const wait of [300, 700, 1500]) { await s.page.waitForTimeout(wait); s.note(`after a name that is no identifier: ${await message()}`); }
      s.shot('bad-name'); await s.page.keyboard.press('Escape');
      // The keyword `pub`: nothing that can be renamed.
      await at(5, 2); await s.page.keyboard.press('F2');
      for (const wait of [500, 1000, 1500]) { await s.page.waitForTimeout(wait); s.note(`rename on a keyword: ${await message()}`); }
      s.shot('keyword');
      s.note(`first lines: ${flat((await readFile(path.join(s.project, 'src/util.rs'), 'utf8')).split('\n').slice(3, 6).join(' / '))}`);
    } },
};
export { cases, look, ready, settings, fakeTool, flat, existsSync, readFile };

for (const [name, config] of Object.entries(cases)) test(`fault ${name}`, async () => { test.setTimeout(420_000); await look(name, config); });
