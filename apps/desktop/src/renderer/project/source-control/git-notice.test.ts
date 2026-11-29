import assert from 'node:assert/strict';
import { afterEach, beforeEach, test, vi } from 'vitest';
import type { GitOutcome, GitProgress, GitRequest, GitSnapshot } from '../../../protocol/desktop-api';
import type { DesktopPort } from '../../ports/desktop-port';
import { project } from '../project-state.svelte';
import { SourceControlController } from './source-control-controller';

vi.mock('../project-state.svelte', () => ({ project: {} }));

const change = (path: string, staged: boolean, conflict = false) => ({ path, filePath: `/project/${path}`, indexStatus: staged ? 'M' : '.',
  workingTreeStatus: staged ? '.' : 'M', staged, unstaged: !staged, conflict }) as GitSnapshot['changes'][number];
const snapshot = (change: Partial<GitSnapshot> = {}): GitSnapshot =>
  ({ repository: true, root: '/project', branch: 'main', upstream: 'origin/main', ahead: 0, behind: 0, remotes: ['origin'], changes: [], ...change });
const outcome = (request: GitRequest, kind: GitOutcome['kind'], severity: GitOutcome['severity'], title: string): GitOutcome =>
  ({ request, kind, severity, title, steps: [], log: '$ git x' });

beforeEach(() => {
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout });
  Object.assign(project, {
    folder: { path: '/project', name: 'project' }, git: null, gitLoading: false, gitBusy: false, gitTask: null, gitNotice: null,
    gitDiffTabs: [], activeGitDiffId: null, gitDiffTarget: null, gitDiffActive: false, gitDiffMode: 'source',
    error: '', gitError: '', commitMessage: '',
  });
});
afterEach(() => vi.unstubAllGlobals());

function fixture(answers: Array<GitSnapshot | Error | (() => Promise<GitSnapshot>)>) {
  const requests: GitRequest[] = [], reads: GitSnapshot[] = [];
  let progress: ((value: GitProgress) => void) | undefined, cancelled = 0;
  const desktop = {
    getGitStatus: async () => reads.shift() ?? project.git ?? snapshot(),
    runGit: (request: GitRequest) => {
      requests.push(request);
      const answer = answers.shift();
      return answer instanceof Error ? Promise.reject(answer) : typeof answer === 'function' ? answer() : Promise.resolve(answer ?? snapshot());
    },
    cancelGit: () => { cancelled += 1; },
    onGitProgress: (listener: (value: GitProgress) => void) => { progress = listener; return () => { progress = undefined; }; },
    showPreview() {}, destroyPreview() {}, updateGitReviewState() {},
  } as unknown as DesktopPort;
  const controller = new SourceControlController({
    desktop, openWorkingTree: async () => true, activateWorkingTree: () => true,
    workingTreeBuffer: () => null, workingTreeChanged() {}, reviewChanged() {},
  });
  return { controller, requests, reads, report: (value: GitProgress) => progress?.(value), cancelled: () => cancelled };
}

test('what Git refuses becomes the notice of the Source Control view and keeps the commit message', async () => {
  const commit: GitRequest = { operation: 'commit', message: 'fix the thing' };
  const refused = outcome(commit, 'hook', 'error', 'The pre-commit hook stopped the commit.');
  const f = fixture([snapshot({ changes: [change('a.md', true)], outcome: refused }), snapshot()]);
  project.commitMessage = 'fix the thing';

  assert.equal(await f.controller.run(commit), false);
  assert.equal(project.error, '', 'the sidebar\'s shared error line is not used for Git');
  assert.equal(project.gitNotice?.title, 'The pre-commit hook stopped the commit.');
  assert.equal(project.gitNotice?.root, '/project');
  assert.equal(project.commitMessage, 'fix the thing');
  assert.equal(project.git?.outcome, undefined, 'the status holds the repository, the notice holds the answer');
  assert.equal(project.gitBusy, false); assert.equal(project.gitTask, null);

  // The commit that then succeeds says nothing: the notice it answers and the message both go.
  assert.equal(await f.controller.run(commit), true);
  assert.equal(project.gitNotice, null);
  assert.equal(project.commitMessage, '');
});

test('a notice about something else stays through a quiet success and is replaced by the next answer', async () => {
  const push: GitRequest = { operation: 'push' };
  const f = fixture([
    snapshot({ ahead: 1, outcome: outcome(push, 'push-rejected', 'error', 'Push rejected') }),
    snapshot({ ahead: 1, changes: [change('a.md', true)] }),
    snapshot({ outcome: outcome(push, 'done', 'success', 'Pushed 1 commit to origin/main.') }),
  ]);
  await f.controller.run(push);
  const first = project.gitNotice!.id;
  await f.controller.stage(['/project/a.md']);
  assert.equal(project.gitNotice?.id, first);
  assert.equal(await f.controller.run(push), true);
  assert.equal(project.gitNotice?.title, 'Pushed 1 commit to origin/main.');
  assert.notEqual(project.gitNotice?.id, first, 'a new answer is a new notice, announced again');
  f.controller.dismissNotice();
  assert.equal(project.gitNotice, null);
});

test('a notice leaves when a later status shows it no longer holds', async () => {
  const pull: GitRequest = { operation: 'pull', mode: 'merge' };
  const merging = { sequence: { kind: 'merge' as const }, changes: [change('a.md', false, true)] };
  const f = fixture([snapshot({ ...merging, outcome: outcome(pull, 'conflict', 'warning', 'Pull stopped: 1 file has conflicts.') })]);
  f.reads.push(snapshot(merging));
  await f.controller.run(pull);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(project.gitNotice?.kind, 'conflict');
  // The merge was aborted in a terminal; the next status read finds nothing in progress.
  f.reads.push(snapshot());
  await f.controller.refresh();
  assert.equal(project.gitNotice, null);
});

test('a request the main process rejects is a notice too, in its own words', async () => {
  const f = fixture([new Error("Error invoking remote method 'project:git-run': Error: Open the parent repository before changing it.")]);
  assert.equal(await f.controller.run({ operation: 'stage', paths: [] }), false);
  assert.deepEqual({ kind: project.gitNotice?.kind, severity: project.gitNotice?.severity, title: project.gitNotice?.title },
    { kind: 'unknown', severity: 'error', title: 'Open the parent repository before changing it.' });
  assert.equal(project.error, '');
});

test('the running action is named, shows Git\'s progress and can be cancelled', async () => {
  let finish!: (value: GitSnapshot) => void;
  const f = fixture([() => new Promise<GitSnapshot>(resolve => { finish = resolve; })]);
  const pushing = f.controller.run({ operation: 'push' });
  assert.deepEqual({ ...project.gitTask }, { operation: 'push', label: 'Pushing…', progress: '' });
  f.report({ root: '/project', text: 'Writing objects:  40% (4/10)' });
  assert.equal(project.gitTask?.progress, 'Writing objects:  40% (4/10)');
  // A second action is not started while one runs.
  assert.equal(await f.controller.run({ operation: 'fetch' }), false);
  assert.equal(f.requests.length, 1);
  f.controller.cancel();
  assert.equal(f.cancelled(), 1);
  finish(snapshot({ ahead: 1, outcome: outcome({ operation: 'push' }, 'cancelled', 'info', 'Push cancelled.') }));
  assert.equal(await pushing, false);
  assert.equal(project.gitTask, null);
  assert.equal(project.gitNotice?.title, 'Push cancelled.');
});

test('the message Git prepared for a merge fills an empty box and leaves with the merge', async () => {
  const merging = { sequence: { kind: 'merge' as const }, preparedMessage: "Merge branch 'main' of origin" };
  const f = fixture([]);
  f.reads.push(snapshot(merging));
  await f.controller.refresh();
  assert.equal(project.commitMessage, "Merge branch 'main' of origin");
  // Cleared by the person, it is not put back by the next status read.
  project.commitMessage = '';
  f.reads.push(snapshot(merging));
  await f.controller.refresh();
  assert.equal(project.commitMessage, '');
  // An edited message survives the end of the merge; an untouched one would not.
  project.commitMessage = 'my own words';
  f.reads.push(snapshot());
  await f.controller.refresh();
  assert.equal(project.commitMessage, 'my own words');

  const g = fixture([]);
  project.commitMessage = 'work in progress';
  g.reads.push(snapshot(merging));
  await g.controller.refresh();
  assert.equal(project.commitMessage, 'work in progress', 'a message already being written is never replaced');
});
