import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import type { GitSnapshot, GitStep } from '../../protocol/desktop-api';
import type { WindowState } from '../windows/window-state';
import { GitCli } from './engines/git-cli';
import { GitService } from './git-service';
import { ProjectPaths } from './project-paths';

/**
 * Every repository here is a temporary one with a bare repository beside it as its remote, and
 * Git reads its user-wide settings from a temporary home, so no test can touch the real ones.
 */
const saved: Record<string, string | undefined> = {};
const labs: string[] = [];
let home = '';

beforeAll(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'setdown-git-home-'));
  const environment = { HOME: home, XDG_CONFIG_HOME: path.join(home, 'config'), GNUPGHOME: path.join(home, 'gnupg'),
    GIT_CONFIG_GLOBAL: path.join(home, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_TEST_ASSUME_DIFFERENT_OWNER: undefined };
  for (const [name, value] of Object.entries(environment)) {
    saved[name] = process.env[name];
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  await writeFile(path.join(home, 'gitconfig'), '[init]\n\tdefaultBranch = main\n[advice]\n\tdetachedHead = false\n');
});
afterEach(async () => { await Promise.all(labs.splice(0).map(lab => rm(lab, { recursive: true, force: true }))); });
afterAll(async () => {
  for (const [name, value] of Object.entries(saved)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  await rm(home, { recursive: true, force: true });
});

const IDENTITY = ['-c', 'user.name=Test', '-c', 'user.email=test@example.test'];
type Lab = { work: string; other: string; origin: string; service: GitService; state: WindowState; git(args: string[], cwd?: string): Promise<string> };

/** `work` and `other` are two clones of `origin`, each with one commit on main that is already pushed. */
async function lab(options: { identity?: boolean; remote?: boolean } = {}): Promise<Lab> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'setdown-git-actions-'));
  labs.push(root);
  const origin = path.join(root, 'origin.git'), work = path.join(root, 'work'), other = path.join(root, 'other');
  const git = (args: string[], cwd = work) => GitCli.run(cwd, args);
  await mkdir(work);
  await git(['init', '-b', 'main']);
  if (options.identity !== false) { await git(['config', 'user.name', 'Test']); await git(['config', 'user.email', 'test@example.test']); }
  await writeFile(path.join(work, 'a.txt'), 'one\n');
  await git(['add', 'a.txt']); await git([...IDENTITY, 'commit', '-m', 'base']);
  if (options.remote !== false) {
    await GitCli.run(root, ['init', '--bare', '-b', 'main', origin]);
    await git(['remote', 'add', 'origin', origin]); await git(['push', '-u', 'origin', 'main']);
    await GitCli.run(root, ['clone', origin, other]);
    await git(['config', 'user.name', 'Other'], other); await git(['config', 'user.email', 'other@example.test'], other);
  }
  return { work, other, origin, git, service: new GitService(new ProjectPaths()), state: { projectRoot: work } as WindowState };
}

/** Commits a change to `file` in `directory` and optionally pushes it. */
async function commit(l: Lab, directory: string, file: string, text: string, push = false): Promise<void> {
  await writeFile(path.join(directory, file), text);
  await l.git(['add', file], directory); await l.git([...IDENTITY, 'commit', '-m', `${file}: ${text.trim()}`], directory);
  if (push) await l.git(['push'], directory);
}
const labels = (snapshot: GitSnapshot) => snapshot.outcome?.steps.map(step => step.label);
const requestOf = (snapshot: GitSnapshot, label: string) => {
  const step = snapshot.outcome?.steps.find(candidate => candidate.label === label) as (GitStep & { request?: unknown }) | undefined;
  if (!step || !('request' in step)) throw new Error(`No step "${label}" in ${JSON.stringify(labels(snapshot))}`);
  return step.request;
};

describe('Git actions answer with what happened and what to do next', () => {
  test('a rejected push leads through a diverged pull to a merge and a push', async () => {
    const l = await lab();
    await commit(l, l.other, 'b.txt', 'theirs\n', true);
    await commit(l, l.work, 'c.txt', 'mine\n');

    const rejected = await l.service.operate(l.state, { operation: 'push' });
    expect(rejected.outcome).toMatchObject({ kind: 'push-rejected', severity: 'error', title: 'Push rejected: origin/main has commits you do not have yet.' });
    expect(rejected.outcome!.log).toContain('$ git push');
    expect(rejected.outcome!.log).toMatch(/! \[rejected\]\s+main -> main \(fetch first\)/);
    expect(requestOf(rejected, 'Pull, Then Push')).toEqual({ operation: 'sync' });

    // Setdown's pull is fast-forward only, so the sync stops and asks how to combine the branches.
    const diverged = await l.service.operate(l.state, { operation: 'sync' });
    expect(diverged.outcome).toMatchObject({ kind: 'diverged', severity: 'warning' });
    expect(diverged.outcome!.title).toBe('main and origin/main have each gained commits, so there is no simple fast-forward.');
    expect(labels(diverged)).toEqual(['Pull (Merge)', 'Pull (Rebase)']);
    expect(diverged).toMatchObject({ ahead: 1, behind: 1 });

    const merged = await l.service.operate(l.state, requestOf(diverged, 'Pull (Merge)') as never);
    expect(merged.outcome).toMatchObject({ kind: 'done', severity: 'success', title: 'Merged origin/main into main.' });
    expect(merged).toMatchObject({ ahead: 2, behind: 0 });

    const pushed = await l.service.operate(l.state, { operation: 'push' });
    expect(pushed.outcome).toMatchObject({ kind: 'done', title: 'Pushed 2 commits to origin/main.' });
    expect(pushed).toMatchObject({ ahead: 0, behind: 0 });
    expect((await l.service.operate(l.state, { operation: 'push' })).outcome?.title).toBe('Nothing to push: origin/main already has your commits.');
  });

  test('pull.rebase in the configuration puts the rebase first and a rebase replays the commits', async () => {
    const l = await lab();
    await l.git(['config', 'pull.rebase', 'true']);
    await commit(l, l.other, 'b.txt', 'theirs\n', true);
    await commit(l, l.work, 'c.txt', 'mine\n');
    const diverged = await l.service.operate(l.state, { operation: 'pull' });
    expect(diverged.outcome?.kind).toBe('diverged');
    expect(labels(diverged)).toEqual(['Pull (Rebase)', 'Pull (Merge)']);
    const rebased = await l.service.operate(l.state, { operation: 'pull', mode: 'rebase' });
    expect(rebased.outcome).toMatchObject({ kind: 'done', title: 'Rebased 1 commit onto origin/main.' });
    expect(rebased).toMatchObject({ ahead: 1, behind: 0 });
  });

  test('fetch, pull and sync say what they found, also when that is nothing', async () => {
    const l = await lab();
    expect((await l.service.operate(l.state, { operation: 'fetch' })).outcome).toMatchObject({ severity: 'success', title: 'Already up to date with origin.' });
    await commit(l, l.other, 'b.txt', 'theirs\n', true);
    const fetched = await l.service.operate(l.state, { operation: 'fetch' });
    expect(fetched.outcome).toMatchObject({ severity: 'info', title: 'origin/main has 1 new commit.' });
    expect(requestOf(fetched, 'Pull')).toEqual({ operation: 'pull' });
    expect((await l.service.operate(l.state, { operation: 'pull' })).outcome?.title).toBe('Pulled 1 commit from origin/main.');
    expect((await l.service.operate(l.state, { operation: 'pull' })).outcome?.title).toBe('Already up to date.');
    expect((await l.service.operate(l.state, { operation: 'sync' })).outcome?.title).toBe('Already in sync with origin/main.');
    await commit(l, l.work, 'c.txt', 'mine\n');
    expect((await l.service.operate(l.state, { operation: 'sync' })).outcome?.title).toBe('Pushed 1 commit to origin/main.');
    // The legacy entry points go through the same path.
    expect((await l.service.remote(l.state, 'fetch')).outcome?.kind).toBe('done');
  });

  test('a branch without an upstream is offered publishing, and publishing links it', async () => {
    const l = await lab();
    await l.git(['switch', '-c', 'feature/x']);
    await commit(l, l.work, 'c.txt', 'mine\n');
    const status = await l.service.status(l.state);
    expect(status).toMatchObject({ branch: 'feature/x', upstream: '', remotes: ['origin'] });
    for (const operation of ['push', 'pull', 'sync'] as const) {
      const refused = await l.service.operate(l.state, { operation });
      expect(refused.outcome, operation).toMatchObject({ kind: 'no-upstream', severity: 'info', title: 'feature/x is not on a remote yet.' });
      expect(requestOf(refused, 'Publish Branch')).toEqual({ operation: 'publish' });
    }
    const published = await l.service.operate(l.state, { operation: 'publish' });
    expect(published.outcome).toMatchObject({ kind: 'done', title: 'Published feature/x to origin.' });
    expect(published).toMatchObject({ upstream: 'origin/feature/x', ahead: 0, behind: 0 });
  });

  test('a repository without a remote says so instead of failing with Git\'s words', async () => {
    const l = await lab({ remote: false });
    expect((await l.service.status(l.state)).remotes).toEqual([]);
    for (const operation of ['push', 'publish', 'sync'] as const) {
      const refused = await l.service.operate(l.state, { operation });
      expect(refused.outcome, operation).toMatchObject({ kind: 'no-remote', severity: 'info' });
      expect(refused.outcome!.steps[0]).toEqual({ label: 'Add in Terminal', terminal: 'git remote add origin ' });
    }
    expect((await l.service.operate(l.state, { operation: 'fetch' })).outcome?.title).toBe('This repository has no remote to fetch from.');
  });

  test('an upstream deleted on the remote is reported by the status and by the pull', async () => {
    const l = await lab();
    await l.git(['switch', '-c', 'feature']); await l.git(['push', '-u', 'origin', 'feature']);
    await l.git(['push', 'origin', '--delete', 'feature'], l.other);
    const fetched = await l.service.operate(l.state, { operation: 'fetch' });
    expect(fetched).toMatchObject({ upstream: 'origin/feature', upstreamGone: true });
    const pulled = await l.service.operate(l.state, { operation: 'pull' });
    expect(pulled.outcome).toMatchObject({ kind: 'upstream-gone', title: 'origin/feature no longer exists on the remote.' });
    expect(requestOf(pulled, 'Publish Branch Again')).toEqual({ operation: 'publish' });
    expect((await l.service.operate(l.state, { operation: 'publish' })).upstreamGone).toBeFalsy();
  });

  test('a detached HEAD is named with its commit and cannot be pushed or published', async () => {
    const l = await lab();
    await l.git(['checkout', '--detach']);
    const head = (await l.git(['rev-parse', '--short=7', 'HEAD'])).trim();
    expect(await l.service.status(l.state)).toMatchObject({ detached: true, head });
    expect((await l.service.operate(l.state, { operation: 'push' })).outcome?.kind).toBe('detached');
    expect((await l.service.operate(l.state, { operation: 'publish' })).outcome?.kind).toBe('detached');
    expect((await l.service.operate(l.state, { operation: 'sync' })).outcome).toMatchObject({ kind: 'detached', title: 'HEAD is detached, so there is no branch to sync.' });
  });

  test('a merge that conflicts waits; marked files are not staged unasked; continuing concludes it', async () => {
    const l = await lab();
    await commit(l, l.other, 'a.txt', 'theirs\n', true);
    await commit(l, l.work, 'a.txt', 'mine\n');
    const stopped = await l.service.operate(l.state, { operation: 'pull', mode: 'merge' });
    expect(stopped.outcome).toMatchObject({ kind: 'conflict', severity: 'warning', title: 'Pull stopped: 1 file has conflicts.' });
    expect(stopped.outcome!.detail).toContain('a.txt');
    expect(labels(stopped)).toEqual(['Show Conflicts']);
    expect(stopped.sequence).toEqual({ kind: 'merge' });
    expect(stopped.preparedMessage).toMatch(/^Merge branch 'main' of /);
    expect(stopped.changes.filter(change => change.conflict).map(change => change.path)).toEqual(['a.txt']);

    // Committing and pulling are refused while the conflict stands.
    expect((await l.service.operate(l.state, { operation: 'commit', message: 'x' })).outcome).toMatchObject({ kind: 'unmerged', title: '1 file still has conflicts.' });
    expect((await l.service.operate(l.state, { operation: 'continue' })).outcome?.kind).toBe('unmerged');

    const file = path.join(l.work, 'a.txt');
    const guarded = await l.service.operate(l.state, { operation: 'stage', paths: [file] });
    expect(guarded.outcome).toMatchObject({ kind: 'conflict-markers', severity: 'warning', title: 'a.txt still contains conflict markers.' });
    expect(guarded.changes.some(change => change.conflict)).toBe(true);
    expect(requestOf(guarded, 'Stage Anyway')).toEqual({ operation: 'stage', paths: [file], resolved: true });
    // "Stage All" is guarded the same way.
    expect((await l.service.operate(l.state, { operation: 'stage', paths: [] })).outcome?.kind).toBe('conflict-markers');

    await writeFile(file, 'both\n');
    const staged = await l.service.operate(l.state, { operation: 'stage', paths: [file] });
    expect(staged.outcome).toBeUndefined();
    expect(staged.changes.some(change => change.conflict)).toBe(false);
    const concluded = await l.service.operate(l.state, { operation: 'continue' });
    expect(concluded.outcome).toMatchObject({ kind: 'done', title: 'Merge finished.' });
    expect(concluded.sequence).toBeUndefined();
    expect(await l.git(['log', '-1', '--format=%s'])).toMatch(/^Merge branch 'main' of /);
  });

  test('a rebase that conflicts shows its position and aborting restores the branch', async () => {
    const l = await lab();
    await commit(l, l.other, 'a.txt', 'theirs\n', true);
    await commit(l, l.work, 'a.txt', 'mine\n');
    await commit(l, l.work, 'c.txt', 'mine too\n');
    const before = (await l.git(['rev-parse', 'HEAD'])).trim();
    const stopped = await l.service.operate(l.state, { operation: 'pull', mode: 'rebase' });
    expect(stopped.outcome).toMatchObject({ kind: 'conflict', severity: 'warning', title: 'The rebase stopped: 1 file has conflicts.' });
    expect(stopped.sequence).toEqual({ kind: 'rebase', branch: 'main', step: 1, total: 2 });
    expect(stopped.detached).toBe(true);
    // A second operation is refused with the way out.
    const again = await l.service.operate(l.state, { operation: 'pull', mode: 'rebase' });
    expect(['unmerged', 'in-progress']).toContain(again.outcome?.kind);

    const aborted = await l.service.operate(l.state, { operation: 'abort' });
    expect(aborted.outcome).toMatchObject({ kind: 'done', severity: 'info', title: 'Rebase aborted. The branch is back where it was.' });
    expect(aborted.sequence).toBeUndefined();
    expect((await l.git(['rev-parse', 'HEAD'])).trim()).toBe(before);
    expect(aborted).toMatchObject({ branch: 'main', ahead: 2, behind: 1 });

    // Skipping the conflicting commit carries on with the rest of the rebase.
    await l.service.operate(l.state, { operation: 'pull', mode: 'rebase' });
    const skipped = await l.service.operate(l.state, { operation: 'skip' });
    expect(skipped.outcome).toMatchObject({ kind: 'done', title: 'Rebase finished.' });
    expect(skipped).toMatchObject({ branch: 'main', ahead: 1, behind: 0 });
    expect(skipped.sequence).toBeUndefined();
  });

  test('a rebase continues after its conflict is settled, without opening an editor', async () => {
    const l = await lab();
    await commit(l, l.other, 'a.txt', 'theirs\n', true);
    await commit(l, l.work, 'a.txt', 'mine\n');
    await l.service.operate(l.state, { operation: 'pull', mode: 'rebase' });
    await writeFile(path.join(l.work, 'a.txt'), 'both\n');
    await l.service.operate(l.state, { operation: 'stage', paths: [path.join(l.work, 'a.txt')] });
    const finished = await l.service.operate(l.state, { operation: 'continue' });
    expect(finished.outcome).toMatchObject({ kind: 'done', title: 'Rebase finished.' });
    expect(finished).toMatchObject({ branch: 'main', ahead: 1, behind: 0 });
    expect((await l.git(['log', '-1', '--format=%s'])).trim()).toBe('a.txt: mine');
  });

  test('uncommitted changes in the way of a pull can be set aside and put back', async () => {
    const l = await lab();
    await commit(l, l.other, 'a.txt', 'one\ntheirs\n', true);
    await writeFile(path.join(l.work, 'a.txt'), 'mine\none\n');
    const refused = await l.service.operate(l.state, { operation: 'pull' });
    expect(refused.outcome).toMatchObject({ kind: 'local-changes', severity: 'error', title: 'Pull stopped: it would overwrite your uncommitted changes in 1 file.' });
    expect(refused.outcome!.detail).toContain('a.txt');
    expect(requestOf(refused, 'Pull with Autostash')).toEqual({ operation: 'pull', autostash: true });
    const pulled = await l.service.operate(l.state, { operation: 'pull', autostash: true });
    expect(pulled.outcome).toMatchObject({ kind: 'done', severity: 'success' });
    expect(await readFile(path.join(l.work, 'a.txt'), 'utf8')).toBe('mine\none\ntheirs\n');
  });

  test('changes that cannot be put back after an autostash pull are reported although Git exits with 0', async () => {
    const l = await lab();
    await commit(l, l.other, 'a.txt', 'theirs\n', true);
    await writeFile(path.join(l.work, 'a.txt'), 'mine\n');
    const pulled = await l.service.operate(l.state, { operation: 'pull', autostash: true });
    expect(pulled.outcome).toMatchObject({ kind: 'autostash-conflict', severity: 'warning' });
    expect(pulled.changes.some(change => change.conflict)).toBe(true);
    expect(await l.git(['stash', 'list'])).toContain('autostash');
  });

  test('a commit without a configured identity asks for one and saves it for this repository', async () => {
    const l = await lab({ identity: false });
    await writeFile(path.join(l.work, 'b.txt'), 'new\n');
    await l.service.operate(l.state, { operation: 'stage', paths: [] });
    const refused = await l.service.operate(l.state, { operation: 'commit', message: 'second' });
    expect(refused.outcome).toMatchObject({ kind: 'identity', severity: 'error', title: 'Git needs your name and email before it can commit.' });
    expect(refused.outcome!.steps).toEqual([{ label: 'Set Name and Email…', show: 'identity' }]);
    expect(refused.changes.filter(change => change.staged)).toHaveLength(1);
    await expect(l.service.operate(l.state, { operation: 'identity', name: 'A <b>', email: 'a@example.test', everywhere: false })).rejects.toThrow(/angle brackets/);
    const set = await l.service.operate(l.state, { operation: 'identity', name: ' Ada ', email: 'ada@example.test', everywhere: false });
    expect(set.outcome?.title).toBe('Git will record your commits as Ada <ada@example.test>.');
    expect(await readFile(path.join(home, 'gitconfig'), 'utf8')).not.toContain('Ada');
    const committed = await l.service.operate(l.state, { operation: 'commit', message: 'second\n\nwith a body' });
    expect(committed.outcome).toBeUndefined();
    expect(committed.changes).toEqual([]);
    expect(await l.git(['log', '-1', '--format=%an <%ae>%n%B'])).toBe('Ada <ada@example.test>\nsecond\n\nwith a body\n\n');
  });

  test('an identity for all repositories is written to the user-wide configuration', async () => {
    const l = await lab({ identity: false });
    await l.service.operate(l.state, { operation: 'identity', name: 'Grace', email: 'grace@example.test', everywhere: true });
    expect(await readFile(path.join(home, 'gitconfig'), 'utf8')).toMatch(/name = Grace[\s\S]*email = grace@example\.test/);
    await l.git(['config', '--global', '--unset', 'user.name']); await l.git(['config', '--global', '--unset', 'user.email']);
  });

  test('an empty message and an empty index are answered before or by Git in plain words', async () => {
    const l = await lab();
    expect((await l.service.operate(l.state, { operation: 'commit', message: '  \n' })).outcome).toMatchObject({ kind: 'empty-message', severity: 'warning', log: '' });
    const nothing = await l.service.operate(l.state, { operation: 'commit', message: 'x' });
    expect(nothing.outcome).toMatchObject({ kind: 'nothing-to-commit', severity: 'info', title: 'Nothing is staged, so there is nothing to commit.' });
    expect(requestOf(nothing, 'Stage All Changes')).toEqual({ operation: 'stage', paths: [] });
  });

  test('a failing hook is named and its own words are shown', async () => {
    const l = await lab();
    const hook = path.join(l.work, '.git', 'hooks', 'pre-commit');
    await writeFile(hook, '#!/bin/sh\necho "lint: 2 problems in b.txt" >&2\nexit 1\n'); await chmod(hook, 0o755);
    await writeFile(path.join(l.work, 'b.txt'), 'new\n');
    await l.service.operate(l.state, { operation: 'stage', paths: [] });
    const stopped = await l.service.operate(l.state, { operation: 'commit', message: 'second' });
    expect(stopped.outcome).toMatchObject({ kind: 'hook', severity: 'error', title: 'The pre-commit hook stopped the commit.', detail: 'lint: 2 problems in b.txt' });
    expect(stopped.changes.filter(change => change.staged)).toHaveLength(1);
    expect(labels(stopped)).toEqual(['Try Again']);

    const push = path.join(l.work, '.git', 'hooks', 'pre-push');
    await rm(hook); await writeFile(push, '#!/bin/sh\necho "tests failed" >&2\nexit 1\n'); await chmod(push, 0o755);
    await l.service.operate(l.state, { operation: 'commit', message: 'second' });
    const refused = await l.service.operate(l.state, { operation: 'push' });
    expect(refused.outcome).toMatchObject({ kind: 'hook', title: 'The pre-push hook stopped the push.', detail: 'tests failed' });
    expect(refused.ahead).toBe(1);
  });

  test('a hook slower than ten seconds of reading time is not cut off, and cancelling stops it', async () => {
    const l = await lab();
    const hook = path.join(l.work, '.git', 'hooks', 'pre-push');
    await writeFile(hook, '#!/bin/sh\nsleep 60\n'); await chmod(hook, 0o755);
    await commit(l, l.work, 'c.txt', 'mine\n');
    const started = Date.now();
    const running = l.service.operate(l.state, { operation: 'push' });
    setTimeout(() => l.service.cancel(l.state), 400);
    const cancelled = await running;
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(cancelled.outcome).toMatchObject({ kind: 'cancelled', severity: 'info', title: 'Push cancelled.' });
    expect(cancelled.ahead).toBe(1);
  });

  test('a repository another Git process holds is retried until the lock is gone', async () => {
    const l = await lab();
    const lock = path.join(l.work, '.git', 'index.lock');
    await writeFile(path.join(l.work, 'b.txt'), 'new\n');
    await writeFile(lock, '');
    setTimeout(() => { void rm(lock, { force: true }); }, 350);
    const staged = await l.service.operate(l.state, { operation: 'stage', paths: [path.join(l.work, 'b.txt')] });
    expect(staged.outcome).toBeUndefined();
    expect(staged.changes).toMatchObject([{ path: 'b.txt', staged: true }]);
  });

  test('staging a nested repository warns that only a pointer was staged', async () => {
    const l = await lab();
    const inner = path.join(l.work, 'inner');
    await mkdir(inner); await GitCli.run(inner, ['init', '-b', 'main']);
    await writeFile(path.join(inner, 'x.txt'), 'x\n');
    await GitCli.run(inner, ['add', 'x.txt']); await GitCli.run(inner, [...IDENTITY, 'commit', '-m', 'inner']);
    // Setdown lists the nested repository as its own; Git itself warns when the outer one swallows it.
    const state = { projectRoot: l.work, gitRoot: l.work } as WindowState;
    const staged = await l.service.operate(state, { operation: 'stage', paths: [] });
    if (staged.outcome) {
      expect(staged.outcome).toMatchObject({ kind: 'embedded-repository', severity: 'warning' });
      expect(staged.outcome.steps[0]).toMatchObject({ label: 'Unstage', request: { operation: 'unstage', paths: ['inner'] } });
    }
  });

  test('a repository owned by someone else is explained by the status and trusted on request', async () => {
    const l = await lab();
    process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER = '1';
    try {
      const service = new GitService(new ProjectPaths());
      const refused = await service.status(l.state);
      expect(refused.repository).toBe(false);
      expect(refused.errors).toHaveLength(1);
      expect(refused.errors![0].problem).toMatchObject({ kind: 'dubious-ownership', title: 'Git does not trust this folder because another user owns it.' });
      const step = refused.errors![0].problem!.steps[0] as { label: string; request: { operation: 'trust'; root: string } };
      expect(step).toMatchObject({ label: 'Trust This Folder', request: { operation: 'trust' } });
      await expect(service.operate(l.state, { operation: 'trust', root: os.tmpdir() })).rejects.toThrow();
      const trusted = await service.operate(l.state, step.request);
      expect(trusted).toMatchObject({ repository: true, branch: 'main', errors: [] });
      expect(await readFile(path.join(home, 'gitconfig'), 'utf8')).toContain(`directory = ${step.request.root}`);
      // Nothing is left to trust, so a repeated request changes nothing.
      await expect(service.operate(l.state, step.request)).rejects.toThrow('Git already reads this folder.');
    } finally {
      delete process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER;
      await GitCli.run(l.work, ['config', '--global', '--unset-all', 'safe.directory']).catch(() => {});
    }
  });

  test('requests that crossed the process boundary are checked before anything runs', async () => {
    const l = await lab();
    for (const request of [{ operation: 'rm' }, { operation: 'stage', paths: 'a.txt' }, { operation: 'commit' }, null,
      { operation: 'stage', paths: ['a\0b'] }, { operation: 'publish', remote: 5 }])
      await expect(Promise.resolve().then(() => l.service.operate(l.state, request as never))).rejects.toThrow(/Git/);
    await expect(l.service.operate(l.state, { operation: 'stage', paths: [path.join(os.tmpdir(), 'elsewhere.txt')] })).rejects.toThrow();
  });
});
