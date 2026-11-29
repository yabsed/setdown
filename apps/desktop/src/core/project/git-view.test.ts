import { describe, expect, test } from 'vitest';
import type { GitOutcome, GitRequest } from './git-outcome';
import { gitBranchNote, gitMessagePlaceholder, gitNoticeHolds, gitPrimaryAction, gitRemoteAction, gitSequenceSummary,
  nextGitNotice, type GitRepositoryView } from './git-view';

const view = (change: Partial<GitRepositoryView> = {}): GitRepositoryView => ({
  branch: 'main', upstream: 'origin/main', ahead: 0, behind: 0, remotes: ['origin'], staged: 0, conflicts: 0, unstaged: 0, ...change });
const outcome = (kind: GitOutcome['kind'], request: GitRequest, severity: GitOutcome['severity'] = 'error'): GitOutcome =>
  ({ kind, request, severity, title: kind, steps: [], log: '' });

describe('the button under the commit message', () => {
  test('commits while there are changes and says what is missing when it cannot', () => {
    expect(gitPrimaryAction(view({ staged: 2 }), 'fix')).toMatchObject({ label: 'Commit', title: 'Commit 2 staged files on main', request: { operation: 'commit', message: 'fix' } });
    expect(gitPrimaryAction(view({ staged: 1 }), '  ')).toEqual({ label: 'Commit', title: 'Enter a commit message' });
    // A message without anything staged is one click away from a commit.
    expect(gitPrimaryAction(view({ unstaged: 3 }), 'fix')).toEqual({ label: 'Commit', title: 'Stage changes before committing',
      reason: 'Nothing is staged yet.', remedy: { label: 'Stage All Changes', request: { operation: 'stage', paths: [] } } });
    expect(gitPrimaryAction(view({ unstaged: 3 }), '')).toEqual({ label: 'Commit', title: 'Stage changes before committing' });
    const conflicted = gitPrimaryAction(view({ staged: 1, conflicts: 1 }), 'fix');
    expect(conflicted).toMatchObject({ label: 'Commit', reason: expect.stringContaining('Resolve the conflicts') });
    expect(conflicted.request).toBeUndefined();
    expect(gitPrimaryAction(view(), '')).toEqual({ label: 'Commit', title: 'No changes to commit' });
  });

  test('with a clean tree it becomes the exchange with the remote the branch is ready for', () => {
    expect(gitPrimaryAction(view({ ahead: 2 }), '')).toEqual({ label: 'Push', counts: '⇡2', request: { operation: 'push' }, title: 'Push 2 commits to origin/main' });
    expect(gitPrimaryAction(view({ behind: 1 }), '')).toEqual({ label: 'Pull', counts: '⇣1', request: { operation: 'pull' }, title: 'Pull 1 commit from origin/main' });
    expect(gitPrimaryAction(view({ ahead: 1, behind: 3 }), '')).toEqual({ label: 'Sync Changes', counts: '⇣3 ⇡1', request: { operation: 'sync' },
      title: 'Pull 3 commits from origin/main, then push 1 commit' });
    expect(gitPrimaryAction(view({ branch: 'topic', upstream: '' }), '')).toEqual({ label: 'Publish Branch', request: { operation: 'publish' }, title: 'Publish topic to origin' });
    expect(gitPrimaryAction(view({ branch: 'topic', upstream: 'fork/topic', upstreamGone: true, remotes: ['origin', 'fork'] }), '').title)
      .toBe('fork/topic no longer exists on the remote. Publish topic to fork again.');
    // Changes come first, as in VS Code: the exchange stays reachable from the branch row.
    expect(gitPrimaryAction(view({ ahead: 2, unstaged: 1 }), '').label).toBe('Commit');
    expect(gitRemoteAction(view({ ahead: 2, unstaged: 1 }))?.label).toBe('Push');
  });

  test('nothing is offered that Git would refuse: no remote, no commits, detached, in the middle of an operation', () => {
    expect(gitRemoteAction(view({ upstream: '', remotes: [] }))).toBeUndefined();
    expect(gitRemoteAction(view({ upstream: '', unborn: true }))).toBeUndefined();
    expect(gitRemoteAction(view({ detached: true, upstream: '' }))).toBeUndefined();
    expect(gitRemoteAction(view({ ahead: 1, sequence: { kind: 'rebase' } }))).toBeUndefined();
  });

  test('an operation in progress is continued, once its conflicts are resolved', () => {
    const waiting = gitPrimaryAction(view({ sequence: { kind: 'rebase' }, conflicts: 2 }), '');
    expect(waiting.label).toBe('Continue Rebase'); expect(waiting.request).toBeUndefined();
    expect(gitPrimaryAction(view({ sequence: { kind: 'merge' }, conflicts: 1 }), 'Merge it'))
      .toEqual({ label: 'Commit Merge', title: expect.stringContaining('Resolve the conflicts') });
    expect(gitPrimaryAction(view({ sequence: { kind: 'rebase' }, staged: 1 }), '')).toMatchObject({ label: 'Continue Rebase', request: { operation: 'continue' } });
    expect(gitPrimaryAction(view({ sequence: { kind: 'cherry-pick' } }), 'ignored')).toMatchObject({ label: 'Continue Cherry-pick', request: { operation: 'continue' } });
    // A merge ends with its commit: the message in the box when there is one, else the one Git prepared.
    expect(gitPrimaryAction(view({ sequence: { kind: 'merge' }, staged: 1 }), 'Merge it')).toMatchObject({ label: 'Commit Merge', request: { operation: 'commit', message: 'Merge it' } });
    expect(gitPrimaryAction(view({ sequence: { kind: 'merge' } }), '')).toMatchObject({ label: 'Commit Merge', request: { operation: 'continue' } });
    // A bisect has nothing to continue from here; committing works as usual.
    expect(gitPrimaryAction(view({ sequence: { kind: 'bisect' }, staged: 1, detached: true }), 'x')).toMatchObject({ label: 'Commit', title: 'Commit 1 staged file' });
  });
});

describe('the branch row and the banner', () => {
  test('what is unusual about the branch is named', () => {
    expect(gitBranchNote(view())).toBeUndefined();
    expect(gitBranchNote(view({ upstream: '' }))?.text).toBe('not published');
    expect(gitBranchNote(view({ upstream: '', remotes: [] }))?.text).toBe('no remote');
    expect(gitBranchNote(view({ upstreamGone: true }))?.text).toBe('upstream gone');
    expect(gitBranchNote(view({ detached: true, head: 'abc1234', upstream: '' }))).toMatchObject({ text: 'detached', title: expect.stringContaining('abc1234') });
    expect(gitBranchNote(view({ unborn: true, upstream: '' }))?.text).toBe('no commits yet');
    expect(gitBranchNote(view({ detached: true, sequence: { kind: 'rebase' } }))).toBeUndefined();
  });

  test('the placeholder names the branch a commit lands on', () => {
    expect(gitMessagePlaceholder(view())).toBe('Message (Ctrl+Enter to commit on "main")');
    expect(gitMessagePlaceholder(view({ detached: true }), 'Cmd')).toBe('Message (Cmd+Enter to commit)');
  });

  test('an operation in progress says where it stands and what it waits for', () => {
    expect(gitSequenceSummary({ kind: 'rebase', branch: 'main', step: 2, total: 5 }, 1))
      .toEqual({ title: 'Rebase in progress — commit 2 of 5 of main', detail: 'Resolve 1 conflict under Merge Changes and stage each file, then continue.' });
    expect(gitSequenceSummary({ kind: 'merge' }, 0)).toEqual({ title: 'Merge in progress', detail: 'Nothing is in conflict. Commit to conclude the merge.' });
    expect(gitSequenceSummary({ kind: 'am', step: 1, total: 3 }, 0).title).toBe('Applying patches in progress — patch 1 of 3');
    expect(gitSequenceSummary({ kind: 'bisect' }, 0).detail).toContain('searching for the commit');
  });
});

describe('how long a notice stays', () => {
  const push: GitRequest = { operation: 'push' }, stage: GitRequest = { operation: 'stage', paths: [] }, commit: GitRequest = { operation: 'commit', message: 'x' };

  test('an answer replaces the notice; a quiet success removes only the notice it answers', () => {
    const rejected = outcome('push-rejected', push), hook = outcome('hook', commit), fresh = outcome('done', push, 'success');
    expect(nextGitNotice(rejected, push, fresh)).toBe(fresh);
    // Staging a file does not make a rejected push or a failed hook go away.
    expect(nextGitNotice(rejected, stage, undefined)).toBe(rejected);
    expect(nextGitNotice(hook, stage, undefined)).toBe(hook);
    // The commit that then succeeds does.
    expect(nextGitNotice(hook, commit, undefined)).toBeNull();
    expect(nextGitNotice(outcome('identity', commit), commit, undefined)).toBeNull();
    expect(nextGitNotice(outcome('nothing-to-commit', commit, 'info'), stage, undefined)).toBeNull();
    expect(nextGitNotice(outcome('conflict-markers', stage, 'warning'), { operation: 'stage', paths: ['a'], resolved: true }, undefined)).toBeNull();
    expect(nextGitNotice(null, stage, undefined)).toBeNull();
  });

  test('a notice leaves when the repository no longer is as it says', () => {
    const pull: GitRequest = { operation: 'pull' };
    expect(gitNoticeHolds(outcome('conflict', pull, 'warning'), view({ conflicts: 1, sequence: { kind: 'merge' } }))).toBe(true);
    // The merge was concluded or aborted in a terminal.
    expect(gitNoticeHolds(outcome('conflict', pull, 'warning'), view())).toBe(false);
    expect(gitNoticeHolds(outcome('no-upstream', push, 'info'), view())).toBe(false);
    expect(gitNoticeHolds(outcome('no-upstream', push, 'info'), view({ upstream: '' }))).toBe(true);
    expect(gitNoticeHolds(outcome('diverged', pull, 'warning'), view({ ahead: 1 }))).toBe(false);
    expect(gitNoticeHolds(outcome('upstream-gone', pull), view())).toBe(false);
    expect(gitNoticeHolds(outcome('detached', push), view())).toBe(false);
    expect(gitNoticeHolds(outcome('nothing-to-commit', commit, 'info'), view({ staged: 1 }))).toBe(false);
    // Nothing in the status can show that a rejected push or a missing sign-in was dealt with.
    expect(gitNoticeHolds(outcome('push-rejected', push), view())).toBe(true);
    expect(gitNoticeHolds(outcome('authentication', push), view())).toBe(true);
  });
});
