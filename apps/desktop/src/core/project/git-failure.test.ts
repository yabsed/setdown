import { describe, expect, test } from 'vitest';
import { describeGitFailure, type Phase } from './git-failure';
import { describeGitSuccess, pullRequestLink } from './git-success';
import { gitCommandLine, gitRunLog, type GitContext, type GitRequest, type GitRun } from './git-outcome';

/**
 * The texts below are what Git 2.56 printed for each situation in a scratch repository, with
 * LC_ALL=C as Setdown runs it. Only paths and commit IDs were shortened.
 */
const context = (change: Partial<GitContext> = {}): GitContext => ({
  branch: 'main', upstream: 'origin/main', remotes: ['origin'], detached: false, unborn: false, ahead: 1, behind: 0,
  conflicts: 0, hooks: [], prefersRebase: false, root: '/work/repo', ...change,
});
const run = (stderr: string, exitCode: number | null = 1, stdout = '', change: Partial<GitRun> = {}): GitRun =>
  ({ args: ['push'], stdout, stderr, exitCode, durationMs: 1, ...change });
const failed = (request: GitRequest, stderr: string, exitCode: number | null = 1, stdout = '', change: Partial<GitContext> = {}, phase?: Phase) =>
  describeGitFailure(request, run(stderr, exitCode, stdout), context(change), phase);
const push: GitRequest = { operation: 'push' }, pull: GitRequest = { operation: 'pull' }, fetch: GitRequest = { operation: 'fetch' };
const commit: GitRequest = { operation: 'commit', message: 'x' };
const labels = (outcome: { steps: Array<{ label: string }> }) => outcome.steps.map(step => step.label);

const REJECTED = (reason: string) => `To ../origin.git
 ! [rejected]        main -> main (${reason})
error: failed to push some refs to '../origin.git'
hint: Updates were rejected because the remote contains work that you do not
hint: have locally. This is usually caused by another repository pushing to
hint: the same ref. If you want to integrate the remote changes, use
hint: 'git pull' before pushing again.
hint: See the 'Note about fast-forwards' in 'git push --help' for details.
`;
const IDENTITY = (last: string) => `Author identity unknown

*** Please tell me who you are.

Run

  git config --global user.email "you@example.com"
  git config --global user.name "Your Name"

to set your account's default identity.
Omit --global to set the identity only in this repository.

fatal: ${last}
`;
const LOCK = (file: string, ref = '') => `fatal: ${ref}Unable to create '/work/repo/.git/${file}': File exists.

Another git process seems to be running in this repository, or the lock file may be stale
`;

describe('describeGitFailure', () => {
  test('a rejected push says the remote is ahead and offers to pull first', () => {
    for (const reason of ['fetch first', 'non-fast-forward']) {
      const outcome = failed(push, REJECTED(reason));
      expect(outcome).toMatchObject({ kind: 'push-rejected', severity: 'error', title: 'Push rejected: origin/main has commits you do not have yet.' });
      expect(outcome.steps).toEqual([{ label: 'Pull, Then Push', request: { operation: 'sync' } }]);
    }
    expect(failed(push, ' ! [rejected]        main -> main (stale info)\nerror: failed to push some refs to \'x\'\n'))
      .toMatchObject({ kind: 'push-rejected', title: 'origin/main changed since your last fetch.' });
  });

  test('a push the server refuses quotes the server', () => {
    const outcome = failed(push, `remote: main is protected
To ../guarded.git
 ! [remote rejected] main -> main (pre-receive hook declined)
error: failed to push some refs to '../guarded.git'
`);
    expect(outcome).toMatchObject({ kind: 'push-declined', title: 'origin refused the push to main: pre-receive hook declined.', detail: 'main is protected' });
    expect(failed(push, `remote: error: GH001: Large files detected. You may want to try Git Large File Storage - https://git-lfs.github.com.
remote: error: File big.bin is 150.00 MB; this exceeds GitHub's file size limit of 100.00 MB
 ! [remote rejected] main -> main (pre-receive hook declined)
`)).toMatchObject({ kind: 'too-large' });
  });

  test('branches that both gained commits ask how to combine them', () => {
    const ffOnly = `hint: Diverging branches can't be fast-forwarded, you need to either:
hint:
hint: 	git merge --no-ff
hint:
hint: or:
hint:
hint: 	git rebase
hint:
hint: Disable this message with "git config set advice.diverging false"
fatal: Not possible to fast-forward, aborting.
`;
    const outcome = failed(pull, ffOnly, 128, '', { ahead: 2, behind: 3 });
    expect(outcome).toMatchObject({ kind: 'diverged', severity: 'warning', title: 'main and origin/main have each gained commits, so there is no simple fast-forward.' });
    expect(outcome.detail).toContain('replays your 2 commits on top of origin/main');
    expect(outcome.steps).toEqual([{ label: 'Pull (Merge)', request: { operation: 'pull', mode: 'merge' } },
      { label: 'Pull (Rebase)', request: { operation: 'pull', mode: 'rebase' } }]);
    expect(labels(failed(pull, ffOnly, 128, '', { prefersRebase: true }))).toEqual(['Pull (Rebase)', 'Pull (Merge)']);
    expect(failed(pull, 'hint: You have divergent branches and need to specify how to reconcile them.\nfatal: Need to specify how to reconcile divergent branches.\n', 128).kind).toBe('diverged');
    expect(failed(pull, 'From ../one\n * branch            main       -> FETCH_HEAD\nfatal: refusing to merge unrelated histories\n', 128))
      .toMatchObject({ kind: 'unrelated-histories', steps: [{ label: 'Combine in Terminal', terminal: 'git pull --no-rebase --allow-unrelated-histories' }] });
  });

  test('a merge and a rebase that stop at conflicts are warnings that name the files', () => {
    const merge = failed({ operation: 'pull', mode: 'merge' }, 'From ../origin\n   c6d8288..fea2e4c  main       -> origin/main\n', 1,
      'Auto-merging a.txt\nCONFLICT (content): Merge conflict in a.txt\nAuto-merging dir/b c.txt\nCONFLICT (add/add): Merge conflict in dir/b c.txt\nAutomatic merge failed; fix conflicts and then commit the result.\n');
    expect(merge).toMatchObject({ kind: 'conflict', severity: 'warning', title: 'Pull stopped: 2 files have conflicts.' });
    expect(merge.detail).toContain('a.txt\ndir/b c.txt');
    expect(merge.steps).toEqual([{ label: 'Show Conflicts', show: 'conflicts' }]);

    const rebase = failed({ operation: 'pull', mode: 'rebase' }, `Rebasing (1/1)\rerror: could not apply 6f8fd12... one-a
hint: Resolve all conflicts manually, mark them as resolved with
hint: "git add/rm <conflicted_files>", then run "git rebase --continue".
Could not apply 6f8fd12... # one-a
`, 1, 'Auto-merging a.txt\nCONFLICT (content): Merge conflict in a.txt\n');
    expect(rebase).toMatchObject({ kind: 'conflict', severity: 'warning', title: 'The rebase stopped: 1 file has conflicts.' });
    expect(failed({ operation: 'continue' }, 'error: could not apply 1234567... next\n', 1, 'CONFLICT (modify/delete): gone.txt deleted in HEAD and modified in 1234567 (next).  Version 1234567 (next) of gone.txt left in tree.\n').title)
      .toBe('Continue stopped: 1 file has conflicts.');
  });

  test('unresolved conflicts refuse a commit, a pull and a continue with the same explanation', () => {
    const unmerged = (verb: string) => `error: ${verb} is not possible because you have unmerged files.
hint: Fix them up in the work tree, and then use 'git add/rm <file>'
hint: as appropriate to mark resolution and make a commit.
fatal: Exiting because of an unresolved conflict.
`;
    expect(failed(commit, unmerged('Committing'), 128, 'U\ta.txt\n', { conflicts: 1 }))
      .toMatchObject({ kind: 'unmerged', severity: 'warning', title: '1 file still has conflicts.', steps: [{ label: 'Show Conflicts', show: 'conflicts' }] });
    expect(failed(pull, unmerged('Pulling'), 128, '', { conflicts: 3 }).title).toBe('3 files still have conflicts.');
    expect(failed({ operation: 'continue' }, '', 1, 'a.txt: needs merge\nYou must edit all merge conflicts and then\nmark them as resolved using git add\n').kind).toBe('unmerged');
  });

  test('uncommitted changes in the way name the files and offer autostash on a pull', () => {
    const outcome = failed({ operation: 'pull', mode: 'merge' }, `From ../origin
   903c439..934a871  main       -> origin/main
error: Your local changes to the following files would be overwritten by merge:
	b.txt
	dir/c d.txt
Please commit your changes or stash them before you merge.
Aborting
`, 1, 'Updating 903c439..934a871\n');
    expect(outcome).toMatchObject({ kind: 'local-changes', title: 'Pull stopped: it would overwrite your uncommitted changes in 2 files.' });
    expect(outcome.detail).toContain('b.txt\ndir/c d.txt');
    expect(outcome.steps).toEqual([{ label: 'Pull with Autostash', request: { operation: 'pull', mode: 'merge', autostash: true } }]);
    expect(failed({ operation: 'pull', mode: 'rebase' }, 'error: cannot pull with rebase: You have unstaged changes.\nerror: Please commit or stash them.\n', 128))
      .toMatchObject({ kind: 'local-changes', title: 'Pull stopped: a rebase needs a tree without uncommitted changes.' });
    expect(failed(pull, `error: The following untracked working tree files would be overwritten by merge:
	c.txt
Please move or remove them before you merge.
Aborting
`)).toMatchObject({ kind: 'untracked-in-the-way', title: 'Pull stopped: 1 untracked file here would be overwritten.' });
  });

  test('a branch with nowhere to push is told apart: no upstream, no remote, gone, detached, mismatched', () => {
    const none = failed(push, `fatal: The current branch feature has no upstream branch.
To push the current branch and set the remote as upstream, use

    git push --set-upstream origin feature
`, 128, '', { branch: 'feature', upstream: '' });
    expect(none).toMatchObject({ kind: 'no-upstream', severity: 'info', title: 'feature is not on a remote yet.' });
    expect(none.steps).toEqual([{ label: 'Publish Branch', request: { operation: 'publish' } }]);
    expect(failed(pull, 'There is no tracking information for the current branch.\nPlease specify which branch you want to merge with.\n', 1, '', { upstream: '' }).kind).toBe('no-upstream');
    expect(failed(push, 'fatal: No configured push destination.\nEither specify the URL from the command-line or configure a remote repository using\n', 128, '', { upstream: '', remotes: [] }))
      .toMatchObject({ kind: 'no-remote', title: 'This repository has no remote to push to.', steps: [{ label: 'Add in Terminal', terminal: 'git remote add origin ' }] });
    expect(failed(pull, "Your configuration specifies to merge with the ref 'refs/heads/feature'\nfrom the remote, but no such ref was fetched.\n", 1, '', { upstream: 'origin/feature' }))
      .toMatchObject({ kind: 'upstream-gone', title: 'origin/feature no longer exists on the remote.', steps: [{ label: 'Publish Branch Again', request: { operation: 'publish' } }] });
    expect(failed(push, 'fatal: You are not currently on a branch.\nTo push the history leading to the current (detached HEAD)\nstate now, use\n', 128).kind).toBe('detached');
    expect(failed(pull, 'You are not currently on a branch.\nPlease specify which branch you want to merge with.\n').kind).toBe('detached');
    const mismatch = failed(push, `fatal: The upstream branch of your current branch does not match
the name of your current branch.  To push to the upstream branch
on the remote, use

    git push origin HEAD:main
`, 128, '', { branch: 'topic', upstream: 'origin/main' });
    expect(mismatch.kind).toBe('upstream-mismatch');
    expect(mismatch.steps).toEqual([{ label: 'Push to origin/main', request: { operation: 'push', toUpstream: true } },
      { label: 'Publish as origin/topic', request: { operation: 'publish', remote: 'origin' } }]);
    expect(failed(push, "error: src refspec main does not match any\nerror: failed to push some refs to '../origin.git'\n", 1, '', { unborn: true }))
      .toMatchObject({ kind: 'unborn', title: 'There is nothing to push yet: this branch has no commits.' });
  });

  test('a missing identity asks for name and email, however Git worded it', () => {
    for (const last of ['no email was given and auto-detection is disabled', "unable to auto-detect email address (got 'someone@host.(none)')", 'empty ident name (for <someone@host>) not allowed'])
      expect(failed(commit, IDENTITY(last), 128)).toMatchObject({ kind: 'identity', title: 'Git needs your name and email before it can commit.', steps: [{ label: 'Set Name and Email…', show: 'identity' }] });
  });

  test('a hook failure is recognised by what is missing: any message of Git\'s own', () => {
    const hooks = ['pre-commit', 'commit-msg', 'pre-push'];
    expect(failed(commit, 'lint: 2 problems found\n', 1, '', { hooks }))
      .toMatchObject({ kind: 'hook', title: 'The pre-commit or commit-msg hook stopped the commit.', detail: 'lint: 2 problems found' });
    expect(failed(push, "tests failed\nerror: failed to push some refs to '../origin.git'\n", 1, '', { hooks }))
      .toMatchObject({ kind: 'hook', title: 'The pre-push hook stopped the push.', detail: 'tests failed' });
    expect(failed(commit, 'husky - pre-commit script failed (code 1)\n', 1, 'eslint found 3 errors\n'))
      .toMatchObject({ kind: 'hook', title: 'The pre-commit hook stopped the commit.', detail: 'eslint found 3 errors' });
    // Without a hook that could have run, an unexplained exit stays unexplained.
    expect(failed(commit, 'lint: 2 problems found\n').kind).toBe('unknown');
    // Git's own refusal is not blamed on the hook that happens to exist.
    expect(failed(commit, IDENTITY('no email was given and auto-detection is disabled'), 128, '', { hooks }).kind).toBe('identity');
    expect(failed(commit, 'fatal: something else\n', 1, '', { hooks }).kind).toBe('unknown');
  });

  test('signing failures show the tool\'s reason', () => {
    const gpg = failed(commit, `error: gpg failed to sign the data:
gpg: skipped "DEADBEEF": No secret key
[GNUPG:] INV_SGNR 9 DEADBEEF
[GNUPG:] FAILURE sign 17
gpg: signing failed: No secret key

fatal: failed to write commit object
`, 128);
    expect(gpg).toMatchObject({ kind: 'signing', title: 'Git could not sign the commit.' });
    expect(gpg.detail).toContain('gpg: skipped "DEADBEEF": No secret key');
    expect(failed(commit, "error: Couldn't load public key /nonexistent/key: No such file or directory?\n\nfatal: failed to write commit object\n", 128).kind).toBe('signing');
  });

  test('a lock names the file an interrupted command may have left behind', () => {
    const index = failed({ operation: 'stage', paths: [] }, LOCK('index.lock'), 128);
    expect(index).toMatchObject({ kind: 'locked', title: 'Another Git process is using this repository.' });
    expect(index.detail).toContain('left .git/index.lock behind');
    expect(labels(index)).toEqual(['Try Again']);
    expect(failed(commit, LOCK('refs/heads/main.lock', "cannot lock ref 'HEAD': "), 128).detail).toContain('.git/refs/heads/main.lock');
    expect(failed(fetch, "error: cannot lock ref 'refs/remotes/origin/a/b': 'refs/remotes/origin/a' exists; cannot create 'refs/remotes/origin/a/b'\n ! [new branch]      a/b        -> origin/a/b  (unable to update local ref)\n"))
      .toMatchObject({ kind: 'ref-conflict', title: 'A remote branch named origin/a was replaced by branches under that name.', steps: [{ label: 'Fetch', request: fetch }] });
    expect(failed(fetch, ' ! [rejected]        v1.0       -> v1.0  (would clobber existing tag)\n'))
      .toMatchObject({ kind: 'ref-conflict', title: 'The tag v1.0 on the remote points at another commit than yours.' });
  });

  test('network, sign-in and missing repositories are told apart', () => {
    expect(failed(fetch, "fatal: unable to access 'https://nonexistent.invalid/x/y.git/': Could not resolve host: nonexistent.invalid\n", 128))
      .toMatchObject({ kind: 'network', title: 'Could not find nonexistent.invalid.' });
    expect(failed(fetch, "fatal: unable to access 'https://127.0.0.1:1/x/y.git/': Failed to connect to 127.0.0.1:1 after 0 ms: Could not connect to server\n", 128))
      .toMatchObject({ kind: 'network', title: 'Could not connect to 127.0.0.1.' });
    expect(failed(fetch, 'ssh: connect to host 127.0.0.1 port 1: Connection refused\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.\n', 128))
      .toMatchObject({ kind: 'network', title: 'Could not connect to 127.0.0.1.' });
    const prompt = failed(push, "fatal: could not read Username for 'https://github.com': terminal prompts disabled\n", 128);
    expect(prompt).toMatchObject({ kind: 'authentication', title: 'https://github.com needs you to sign in.' });
    expect(prompt.steps).toEqual([{ label: 'Push in Terminal', terminal: 'git push' }, { label: 'Try Again', request: push }]);
    const ssh = failed(fetch, 'git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.\n', 128);
    expect(ssh.kind).toBe('authentication');
    expect(ssh.detail).toContain('SSH keys');
    expect(ssh.steps[0]).toEqual({ label: 'Fetch in Terminal', terminal: 'git fetch' });
    expect(failed(push, "remote: Invalid username or token. Password authentication is not supported for Git operations.\nfatal: Authentication failed for 'https://github.com/a/b.git/'\n", 128).kind).toBe('authentication');
    expect(failed(push, "remote: Permission to a/b.git denied to someone.\nfatal: unable to access 'https://github.com/a/b.git/': The requested URL returned error: 403\n", 128))
      .toMatchObject({ kind: 'forbidden', title: 'origin refused: this account may not push here.' });
    expect(failed(fetch, "fatal: '/nonexistent/path/repo.git' does not appear to be a git repository\nfatal: Could not read from remote repository.\n", 128).kind).toBe('remote-not-found');
    expect(failed(fetch, "remote: Repository not found.\nfatal: repository 'https://github.com/a/missing.git/' not found\n", 128).kind).toBe('remote-not-found');
    expect(failed(fetch, 'Host key verification failed.\nfatal: Could not read from remote repository.\n', 128))
      .toMatchObject({ kind: 'host-key', steps: [{ label: 'Run in Terminal', terminal: 'git fetch' }] });
    expect(failed(fetch, "fatal: unable to access 'https://self.example/x.git/': SSL certificate problem: self-signed certificate\n", 128))
      .toMatchObject({ kind: 'certificate', title: 'The certificate of self.example could not be verified.' });
  });

  test('a repository Git cannot read says why: ownership, configuration, missing, damaged', () => {
    const unsafe = failed(fetch, "fatal: detected dubious ownership in repository at '/work/repo'\nTo add an exception for this directory, call:\n\n\tgit config --global --add safe.directory /work/repo\n", 128, '', {}, 'status');
    expect(unsafe).toMatchObject({ kind: 'dubious-ownership', steps: [{ label: 'Trust This Folder', request: { operation: 'trust', root: '/work/repo' } }] });
    expect(failed(fetch, 'fatal: bad config line 6 in file .git/config\n', 128, '', {}, 'status'))
      .toMatchObject({ kind: 'bad-config', detail: '.git/config, line 6', steps: [{ label: 'Open the File', file: '.git/config' }] });
    expect(failed(fetch, 'fatal: not a git repository (or any of the parent directories): .git\n', 128, '', {}, 'status').kind).toBe('not-a-repository');
    expect(failed(fetch, 'error: bad signature 0x00000000\nfatal: index file corrupt\n', 128, '', {}, 'status'))
      .toMatchObject({ kind: 'corrupt', steps: [{ label: 'Check in Terminal', terminal: 'git fsck' }] });
    // Reading has no request to repeat, so an unknown reading failure offers no "Try Again".
    expect(failed(fetch, 'fatal: something new\n', 128, '', {}, 'status')).toMatchObject({ kind: 'unknown', title: 'Reading the repository failed: something new', steps: [] });
  });

  test('a list that went stale and an ignored file are not reported as Git failures', () => {
    expect(failed({ operation: 'stage', paths: ['nope.txt'] }, "fatal: pathspec 'nope.txt' did not match any files\n", 128))
      .toMatchObject({ kind: 'stale-list', severity: 'info' });
    expect(failed({ operation: 'discard', paths: ['nope.txt'] }, "error: pathspec 'nope.txt' did not match any file(s) known to git\n").kind).toBe('stale-list');
    expect(failed({ operation: 'stage', paths: ['i.log'] }, 'The following paths are ignored by one of your .gitignore files:\ni.log\nhint: Use -f if you really want to add them.\n'))
      .toMatchObject({ kind: 'ignored-path', title: '1 file cannot be staged: a .gitignore rule excludes it.', detail: 'i.log' });
  });

  test('empty commits, empty messages and an already running operation', () => {
    expect(failed(commit, 'Aborting commit due to empty commit message.\n')).toMatchObject({ kind: 'empty-message', severity: 'warning' });
    expect(failed(commit, '', 1, 'On branch main\nnothing to commit, working tree clean\n'))
      .toMatchObject({ kind: 'nothing-to-commit', severity: 'info', steps: [{ label: 'Stage All Changes', request: { operation: 'stage', paths: [] } }] });
    expect(failed(commit, '', 1, 'On branch main\n\nInitial commit\n\nUntracked files:\n\tx\n\nnothing added to commit but untracked files present (use "git add" to track)\n').kind).toBe('nothing-to-commit');
    expect(failed({ operation: 'continue' }, "No changes - did you forget to use 'git add'?\nIf there is nothing left to stage, chances are that something else\nalready introduced the same changes; you might want to skip this patch.\n", 1, '', { sequence: { kind: 'rebase' } }))
      .toMatchObject({ kind: 'nothing-to-commit', severity: 'warning', steps: [{ label: 'Skip This Commit', request: { operation: 'skip' } }] });
    expect(failed(pull, 'error: You have not concluded your merge (MERGE_HEAD exists).\nhint: Please, commit your changes before merging.\nfatal: Exiting because of unfinished merge.\n', 128, '', { sequence: { kind: 'merge' } }))
      .toMatchObject({ kind: 'in-progress', title: 'A merge is not finished yet.', steps: [{ label: 'Abort Merge', request: { operation: 'abort' } }] });
  });

  test('the process itself: missing program, cancelled, cut off', () => {
    const describe = (change: Partial<GitRun>, request: GitRequest = push) => describeGitFailure(request, run('', null, '', change), context());
    expect(describe({ spawnError: 'ENOENT' })).toMatchObject({ kind: 'git-missing', steps: [{ label: 'Get Git', url: 'https://git-scm.com/downloads' }] });
    expect(describe({ cancelled: true })).toMatchObject({ kind: 'cancelled', severity: 'info', title: 'Push cancelled.' });
    expect(describe({ cancelled: true }, commit).detail).toContain('Check the list of changes');
    expect(describe({ timedOut: true }).kind).toBe('timed-out');
    expect(describe({ outputLimited: true }).kind).toBe('output-limit');
  });

  test('anything else keeps Git\'s own reason, as VS Code does, and never a hint line', () => {
    expect(failed(push, 'hint: something\nerror: first problem\nfatal: the real reason\n', 128))
      .toMatchObject({ kind: 'unknown', title: 'Push failed: the real reason', steps: [{ label: 'Try Again', request: push }] });
    expect(failed(push, '', 3).title).toBe('Push failed: Git gave no reason (exit code 3).');
    // The pull of a sync and its push are named for what failed.
    expect(describeGitFailure({ operation: 'sync' }, run('fatal: odd\n', 128), context(), 'push').title).toBe('Push failed: odd');
    expect(describeGitFailure({ operation: 'sync' }, run('fatal: odd\n', 128), context({ behind: 1 })).title).toBe('Pull failed: odd');
  });
});

describe('describeGitSuccess', () => {
  const ok = (args: string[], stdout = '', stderr = ''): GitRun => ({ args, stdout, stderr, exitCode: 0, durationMs: 1 });
  const after = (change: Partial<GitContext> = {}) => context({ ahead: 0, ...change });

  test('local actions are silent; the list of changes already shows them', () => {
    for (const request of [{ operation: 'stage', paths: [] }, { operation: 'unstage', paths: [] }, { operation: 'discard', paths: [] }, commit] as GitRequest[])
      expect(describeGitSuccess(request, [ok(['add'])], context(), after())).toBeUndefined();
  });

  test('a push says how much went where and offers the link the server printed', () => {
    const github = `remote:
remote: Create a pull request for 'feature' on GitHub by visiting:
remote:      https://github.com/a/b/pull/new/feature
remote:
To github.com:a/b.git
 * [new branch]      feature -> feature
`;
    expect(describeGitSuccess({ operation: 'publish' }, [ok(['push'], '', github)], context({ branch: 'feature', upstream: '' }), after({ branch: 'feature', upstream: 'origin/feature' })))
      .toEqual({ kind: 'done', severity: 'success', title: 'Published feature to origin.', steps: [{ label: 'Create Pull Request', url: 'https://github.com/a/b/pull/new/feature' }] });
    expect(describeGitSuccess(push, [ok(['push'], '', 'To ../origin.git\n   26aac4d..1657128  main -> main\n')], context({ ahead: 3 }), after())?.title)
      .toBe('Pushed 3 commits to origin/main.');
    expect(describeGitSuccess(push, [ok(['push'], '', 'Everything up-to-date\n')], context({ ahead: 0 }), after())?.title)
      .toBe('Nothing to push: origin/main already has your commits.');
  });

  test('pull request links follow the server\'s wording and ignore other addresses', () => {
    expect(pullRequestLink('remote: To create a merge request for topic, visit:\nremote:   https://gitlab.com/a/b/-/merge_requests/new?merge_request%5Bsource_branch%5D=topic\n'))
      .toEqual({ label: 'Create Merge Request', url: 'https://gitlab.com/a/b/-/merge_requests/new?merge_request%5Bsource_branch%5D=topic' });
    expect(pullRequestLink('remote: View merge request for topic:\nremote:   https://gitlab.com/a/b/-/merge_requests/7.\n'))
      .toEqual({ label: 'View Merge Request', url: 'https://gitlab.com/a/b/-/merge_requests/7' });
    expect(pullRequestLink('remote: Create pull request for topic:\nremote:   https://bitbucket.org/a/b/pull-requests/new?source=topic&t=1\n')?.label).toBe('Create Pull Request');
    expect(pullRequestLink('remote: Resolving deltas: 100% (1/1)\nTo https://github.com/a/b.git\n   1..2  main -> main\n')).toBeUndefined();
    expect(pullRequestLink('remote: See https://example.com/policy for the rules\n')).toBeUndefined();
  });

  test('pull and sync describe the direction and the amount', () => {
    expect(describeGitSuccess(pull, [ok(['pull'], 'Already up to date.\n')], context(), after())?.title).toBe('Already up to date.');
    expect(describeGitSuccess(pull, [ok(['pull'], 'Updating 1..2\nFast-forward\n a.txt | 2 +-\n 1 file changed\n')], context({ behind: 4 }), after())?.title).toBe('Pulled 4 commits from origin/main.');
    expect(describeGitSuccess(pull, [ok(['pull'], 'Updating 1..2\nFast-forward\n a.txt | 2 +-\n 2 files changed, 2 insertions(+)\n')], context({ behind: 0 }), after())?.title)
      .toBe('Pulled new commits from origin/main, changing 2 files.');
    expect(describeGitSuccess({ operation: 'pull', mode: 'rebase' }, [ok(['pull'], '', 'Successfully rebased and updated refs/heads/main.\n')], context({ ahead: 2, behind: 1 }), after({ ahead: 2 }))?.title)
      .toBe('Rebased 2 commits onto origin/main.');
    const sync = describeGitSuccess({ operation: 'sync' }, [ok(['pull'], 'Updating 1..2\nFast-forward\n'), ok(['push'], '', '   1..2  main -> main\n')], context({ ahead: 1, behind: 2 }), after());
    expect(sync?.title).toBe('Pulled 2 commits from origin/main and pushed 1 commit.');
    expect(describeGitSuccess({ operation: 'sync' }, [ok(['pull'], 'Already up to date.\n')], context({ ahead: 0 }), after())?.title).toBe('Already in sync with origin/main.');
  });

  test('changes an autostash could not put back are a warning although Git exits with 0', () => {
    const outcome = describeGitSuccess({ operation: 'pull', autostash: true }, [ok(['pull'], 'Updating 1..2\nCreated autostash: a2ebd82\nFast-forward\n',
      'Your local changes are stashed, however applying them\nresulted in conflicts.  You can either resolve the conflicts\n')], context({ behind: 1 }), after({ conflicts: 1 }));
    expect(outcome).toMatchObject({ kind: 'autostash-conflict', severity: 'warning', steps: [{ label: 'Show Conflicts', show: 'conflicts' }] });
  });

  test('a nested repository staged as a pointer is a warning with the way back', () => {
    const outcome = describeGitSuccess({ operation: 'stage', paths: [] }, [ok(['add'], '', "warning: adding embedded git repository: inner\nhint: You've added another git repository inside your current repository.\n")], context(), after());
    expect(outcome).toMatchObject({ kind: 'embedded-repository', severity: 'warning', steps: [{ label: 'Unstage', request: { operation: 'unstage', paths: ['inner'] } }] });
  });
});

describe('the output a notice can show', () => {
  test('commands read as a person would type them and progress meters keep only their last state', () => {
    expect(gitCommandLine(['--literal-pathspecs', '-c', 'core.quotePath=false', 'push', '--progress', '--set-upstream', 'origin', 'my branch'])).toBe("git push --set-upstream origin 'my branch'");
    const log = gitRunLog([{ args: ['fetch', '--progress'], stdout: '', stderr: 'Receiving objects:  10% (1/10)\rReceiving objects: 100% (10/10), done.\nFrom x\n', exitCode: 0, durationMs: 1 },
      { args: ['push'], stdout: '', stderr: 'fatal: no\n', exitCode: 128, durationMs: 1 }]);
    expect(log).toBe('$ git fetch\nReceiving objects: 100% (10/10), done.\nFrom x\n\n$ git push\nfatal: no\n(exit code 128)');
  });
});
