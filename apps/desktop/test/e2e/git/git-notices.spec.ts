import { electron, disposeApplication } from '../../support/electron/electron-app';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test, type Page } from '@playwright/test';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const exec = promisify(execFile);

/**
 * One repository with a bare repository beside it as its remote and a second clone that plays
 * "someone else". Git reads its user-wide settings from a temporary home, so the commit starts
 * without an identity and nothing touches the real configuration.
 */
test('Git answers in the Source Control view: what happened, what to do next, and what Git printed', async () => {
  test.setTimeout(120_000);
  const lab = await mkdtemp(path.join(os.tmpdir(), 'setdown-git-notices-'));
  const home = path.join(lab, 'home'), origin = path.join(lab, 'origin.git'), work = path.join(lab, 'work'), other = path.join(lab, 'other');
  const { ELECTRON_RUN_AS_NODE: _ignored, ...inherited } = process.env;
  const environment = { ...inherited, HOME: home, XDG_CONFIG_HOME: path.join(home, 'config'), GNUPGHOME: path.join(home, 'gnupg'),
    GIT_CONFIG_GLOBAL: path.join(home, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  const git = (cwd: string, ...args: string[]) => exec('git', args, { cwd, env: { ...environment, LC_ALL: 'C' } });
  const as = (name: string) => ['-c', `user.name=${name}`, '-c', `user.email=${name.toLowerCase()}@example.test`];
  let application: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await mkdir(path.join(home, 'config'), { recursive: true }); await mkdir(work);
    await writeFile(path.join(home, 'gitconfig'), '[init]\n\tdefaultBranch = main\n');
    await git(lab, 'init', '--bare', '-b', 'main', origin);
    await git(work, 'init', '-b', 'main');
    await writeFile(path.join(work, 'a.md'), '# One\n');
    await git(work, 'add', '.'); await git(work, ...as('Setup'), 'commit', '-m', 'base');
    await git(work, 'remote', 'add', 'origin', origin); await git(work, 'push', '-u', 'origin', 'main');
    await git(lab, 'clone', origin, other);

    application = await electron.launch({ args: ['.', path.join(work, 'a.md')], env: environment });
    const page = await application.firstWindow();
    await page.evaluate(async (folder) => {
      await (window as typeof window & { marktex: { restoreProjectFolder(path: string): Promise<unknown> } }).marktex.restoreProjectFolder(folder);
    }, work);
    await Promise.all([page.waitForEvent('load'), page.reload()]);
    await page.getByRole('button', { name: 'Toggle Folder Tools' }).click();
    const icon = page.getByRole('button', { name: 'Source Control', exact: true });
    await icon.click();

    const notice = page.locator('.scm-changes-pane > .git-notice');
    const primary = page.locator('.scm-primary');
    const message = page.getByRole('textbox', { name: 'Commit message' });
    const step = (name: string) => notice.getByRole('button', { name, exact: true });
    const menu = async (name: string) => {
      await page.locator('.project-sidebar').getByRole('button', { name: 'More Actions', exact: true }).click();
      await page.getByRole('menuitem', { name, exact: true }).click();
    };

    // A clean branch that is level with its upstream has nothing to do; the button says why it is off.
    await expect(page.locator('.git-branch strong')).toHaveText('main');
    await expect(message).toHaveAttribute('placeholder', /^Message \((Ctrl|Cmd)\+Enter to commit on "main"\)$/);
    await expect(primary).toHaveText('Commit'); await expect(primary).toBeDisabled();
    await expect(primary).toHaveAttribute('title', 'No changes to commit');

    // 1. A commit without a configured identity asks for one in place and then commits.
    await writeFile(path.join(work, 'b.md'), '# Two\n');
    await expect(page.locator('.git-change-open')).toHaveCount(1);
    await message.fill('add b');
    // A message with nothing staged is one click from a commit.
    await expect(page.locator('.scm-reason')).toHaveText('Nothing is staged yet. Stage All Changes');
    await page.locator('.scm-reason').getByRole('button', { name: 'Stage All Changes' }).click();
    await expect(page.locator('.scm-reason')).toHaveCount(0);
    await expect(primary).toBeEnabled();
    await message.press('Control+Enter');
    await expect(notice).toHaveAttribute('data-severity', 'error');
    await expect(notice).toHaveAttribute('role', 'alert');
    await expect(notice.locator('.git-notice-title')).toHaveText('Git needs your name and email before it can commit.');
    // The answer is in the view the action was started from, not in the sidebar's shared error line.
    await expect(page.locator('.project-error')).toHaveCount(0);
    await expect(message).toHaveValue('add b');
    await notice.locator('.git-notice-log summary').click();
    await expect(notice.locator('.git-notice-log pre')).toContainText('$ git -c user.useConfigOnly=true commit --file=-');
    await expect(notice.locator('.git-notice-log pre')).toContainText('Please tell me who you are');
    await step('Set Name and Email…').click();
    const identity = page.getByRole('form', { name: 'Name and email for commits' });
    await expect(identity.getByLabel('Name')).toBeFocused();
    const save = identity.getByRole('button', { name: 'Save and Commit' });
    await expect(save).toBeDisabled();
    await identity.getByLabel('Name').fill('Ada Lovelace');
    await identity.getByLabel('Email').fill('ada@example.test');
    await identity.getByLabel('Use for all repositories on this computer').uncheck();
    await save.click();
    await expect(identity).toHaveCount(0);
    await expect(page.locator('.git-change-open')).toHaveCount(0);
    await expect(message).toHaveValue('');
    expect((await git(work, 'log', '-1', '--format=%an <%ae> %s')).stdout.trim()).toBe('Ada Lovelace <ada@example.test> add b');
    expect(await readFile(path.join(home, 'gitconfig'), 'utf8')).not.toContain('Ada');
    await expect(notice).toHaveAttribute('data-severity', 'success');
    await expect(notice).toHaveAttribute('role', 'status');

    // 2. With a clean tree the button becomes the exchange the branch is ready for.
    await expect(primary).toHaveText('Push⇡1');
    await expect(primary).toHaveAttribute('title', 'Push 1 commit to origin/main');

    // 3. A rejected push leads, step by step, to a pull that combines the branches and a push that works.
    await writeFile(path.join(other, 'c.md'), '# Theirs\n');
    await git(other, 'add', '.'); await git(other, ...as('Other'), 'commit', '-m', 'theirs'); await git(other, 'push');
    await primary.click();
    await expect(notice.locator('.git-notice-title')).toHaveText('Push rejected: origin/main has commits you do not have yet.');
    await expect(notice).toHaveAttribute('data-severity', 'error');
    await notice.locator('.git-notice-log summary').click();
    await expect(notice.locator('.git-notice-log pre')).toContainText('! [rejected]');
    // Someone who went to another view sees on the icon that Git has something to say.
    await page.getByRole('button', { name: 'Explorer', exact: true }).click();
    await expect(icon.locator('.activity-attention')).toBeVisible();
    await expect(icon).toHaveAccessibleDescription(/a Git action needs attention$/);
    await icon.click();
    await expect(icon.locator('.activity-attention')).toHaveCount(0);
    await expect(notice.locator('.git-notice-title')).toHaveText('Push rejected: origin/main has commits you do not have yet.');
    await step('Pull, Then Push').click();
    await expect(notice.locator('.git-notice-title')).toHaveText('main and origin/main have each gained commits, so there is no simple fast-forward.');
    await expect(notice).toHaveAttribute('data-severity', 'warning');
    await expect(page.locator('.git-branch-exchange')).toHaveText('⇣1 ⇡1');
    await expect(notice.locator('.git-notice-steps button')).toHaveText(['Pull (Merge)', 'Pull (Rebase)']);
    await step('Pull (Rebase)').click();
    await expect(notice.locator('.git-notice-title')).toHaveText('Rebased 1 commit onto origin/main.');
    await expect(primary).toHaveText('Push⇡1');
    await primary.click();
    await expect(notice.locator('.git-notice-title')).toHaveText('Pushed 1 commit to origin/main.');
    await expect(primary).toHaveText('Commit');
    await expect(page.locator('.git-branch-exchange')).toHaveAttribute('aria-label', 'Fetch from origin/main');
    // A success notice needs no answer: it can be dismissed and leaves by itself.
    await notice.getByRole('button', { name: 'Dismiss' }).click();
    await expect(notice).toHaveCount(0);

    // 4. A merge that conflicts waits for the person: banner, prepared message, guarded staging, abort with confirmation.
    await writeFile(path.join(other, 'a.md'), '# Theirs\n');
    await git(other, 'pull'); await git(other, 'add', '.'); await git(other, ...as('Other'), 'commit', '-m', 'theirs a'); await git(other, 'push');
    await writeFile(path.join(work, 'a.md'), '# Mine\n');
    await git(work, 'add', '.'); await git(work, 'commit', '-m', 'mine a');
    await expect(page.locator('.git-branch-exchange')).toHaveText('⇡1');
    await menu('Pull (Merge)');
    await expect(notice.locator('.git-notice-title')).toHaveText('Pull stopped: 1 file has conflicts.');
    await expect(notice).toHaveAttribute('data-severity', 'warning');
    const banner = page.locator('.git-sequence');
    await expect(banner.locator('strong')).toHaveText('Merge in progress');
    await expect(banner.locator('p')).toHaveText('Resolve 1 conflict under Merge Changes and stage each file, then continue.');
    await expect(message).toHaveValue(/^Merge branch 'main' of /);
    await expect(primary).toHaveText('Commit Merge'); await expect(primary).toBeDisabled();
    await expect(primary).toHaveAttribute('title', /^Resolve the conflicts under Merge Changes/);
    // The banner says what is left to do, once.
    await expect(page.locator('.scm-reason')).toHaveCount(0);
    await expect(notice.locator('.git-notice-steps button')).toHaveText(['Show Conflicts']);
    await step('Show Conflicts').click();
    const merging = page.locator('.scm-group').filter({ has: page.getByText('MERGE CHANGES', { exact: true }) });
    await expect(merging.locator('.git-change-open')).toBeFocused();
    await merging.getByRole('button', { name: 'Stage All Changes', exact: true }).click();
    await expect(notice.locator('.git-notice-title')).toHaveText('a.md still contains conflict markers.');
    await expect(merging.locator('.git-change-open')).toHaveCount(1);
    await expect(step('Stage Anyway')).toBeVisible();
    await banner.getByRole('button', { name: 'Abort Merge' }).click();
    const confirm = page.getByRole('alertdialog');
    await expect(confirm).toContainText('Abort the merge?');
    await confirm.getByRole('button', { name: 'Abort Merge' }).click();
    await expect(banner).toHaveCount(0);
    await expect(notice.locator('.git-notice-title')).toHaveText('Merge aborted. The branch is back where it was.');
    await expect(message).toHaveValue('');
    await expect(merging).toHaveCount(0);
    expect(await readFile(path.join(work, 'a.md'), 'utf8')).toBe('# Mine\n');

    // 5. A push that a hook holds up shows that it is running and can be stopped.
    await git(work, 'reset', '--hard', 'origin/main');
    await writeFile(path.join(work, 'd.md'), '# Four\n');
    await git(work, 'add', '.'); await git(work, 'commit', '-m', 'four');
    await expect(page.locator('.git-branch-exchange')).toHaveText('⇡1');
    const hook = path.join(work, '.git', 'hooks', 'pre-push');
    await writeFile(hook, '#!/bin/sh\nsleep 60\n'); await chmod(hook, 0o755);
    await page.locator('.git-branch-exchange').click();
    await expect(primary).toHaveText('Pushing…');
    await expect(primary).toBeDisabled();
    const task = page.locator('.git-task');
    await expect(task.getByRole('button', { name: 'Cancel' })).toBeVisible();
    await task.getByRole('button', { name: 'Cancel' }).click();
    await expect(notice.locator('.git-notice-title')).toHaveText('Push cancelled.');
    await expect(notice).toHaveAttribute('data-severity', 'info');
    await expect(task).toHaveCount(0);
    await expect(page.locator('.project-error')).toHaveCount(0);

    // 6. A hook that refuses is named, with its own words.
    await writeFile(hook, '#!/bin/sh\necho "tests failed: 2 of 40" >&2\nexit 1\n');
    await menu('Push');
    await expect(notice.locator('.git-notice-title')).toHaveText('The pre-push hook stopped the push.');
    await expect(notice.locator('.git-notice-detail')).toHaveText('tests failed: 2 of 40');
    await expect(step('Try Again')).toBeVisible();
  } finally {
    if (application) await disposeApplication(application);
    await rm(lab, { recursive: true, force: true });
  }
});

test('a repository Git cannot read is explained where its changes would be listed', async () => {
  test.setTimeout(60_000);
  const lab = await mkdtemp(path.join(os.tmpdir(), 'setdown-git-unreadable-'));
  const home = path.join(lab, 'home'), work = path.join(lab, 'work');
  const { ELECTRON_RUN_AS_NODE: _ignored, ...inherited } = process.env;
  // Git's own test switch: every repository counts as owned by someone else.
  const environment = { ...inherited, HOME: home, XDG_CONFIG_HOME: path.join(home, 'config'), GIT_CONFIG_GLOBAL: path.join(home, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1', GIT_TEST_ASSUME_DIFFERENT_OWNER: '1' };
  let application: Awaited<ReturnType<typeof electron.launch>> | undefined;
  const open = async (page: Page) => {
    await page.evaluate(async (folder) => {
      await (window as typeof window & { marktex: { restoreProjectFolder(path: string): Promise<unknown> } }).marktex.restoreProjectFolder(folder);
    }, work);
    await Promise.all([page.waitForEvent('load'), page.reload()]);
    await page.getByRole('button', { name: 'Toggle Folder Tools' }).click();
    await page.getByRole('button', { name: 'Source Control', exact: true }).click();
  };
  try {
    await mkdir(path.join(home, 'config'), { recursive: true }); await mkdir(work);
    await writeFile(path.join(home, 'gitconfig'), '');
    await exec('git', ['init', '-b', 'main'], { cwd: work, env: { ...inherited, HOME: home, GIT_CONFIG_GLOBAL: path.join(home, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' } });
    await writeFile(path.join(work, 'a.md'), '# One\n');
    application = await electron.launch({ args: ['.', path.join(work, 'a.md')], env: environment });
    const page = await application.firstWindow();
    await open(page);
    const problem = page.locator('.scm-errors .git-notice');
    await expect(problem).toHaveCount(1);
    await expect(problem.locator('.git-notice-title')).toHaveText('Git does not trust this folder because another user owns it.');
    await expect(problem.locator('.git-notice-detail')).toContainText(work);
    await problem.locator('.git-notice-log summary').click();
    await expect(problem.locator('.git-notice-log pre')).toContainText('detected dubious ownership');
    await problem.getByRole('button', { name: 'Trust This Folder', exact: true }).click();
    await expect(page.locator('.scm-errors')).toHaveCount(0);
    await expect(page.locator('.git-branch strong')).toHaveText('main');
    await expect(page.locator('.git-branch-note')).toHaveText('no commits yet');
    await expect(page.locator('.git-change-open')).toHaveCount(1);
    expect(await readFile(path.join(home, 'gitconfig'), 'utf8')).toContain(`directory = ${work}`);
  } finally {
    if (application) await disposeApplication(application);
    await rm(lab, { recursive: true, force: true });
  }
});
