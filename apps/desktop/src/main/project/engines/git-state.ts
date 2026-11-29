import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import type { GitSequence } from '../../../core/project/git-outcome';
import type { GitCli } from './git-cli';

export type GitState = { sequence?: GitSequence; preparedMessage?: string; remotes: string[] };

const text = (file: string) => fs.readFile(file, 'utf8').then((value) => value.trim(), () => '');
const exists = (file: string) => fs.access(file).then(() => true, () => false);
const count = (value: string) => (/^\d+$/.test(value) ? Number(value) : undefined);

/**
 * What Git is in the middle of, read from the same state files its own `git status` reads
 * (wt_status_get_state in Git's wt-status.c), in the same order. The files are looked up in the
 * worktree's own Git directory, so linked worktrees and submodules, where `.git` is a file, work.
 * REBASE_HEAD is not a sign of a rebase: Git leaves it behind after one has finished.
 */
export async function readGitState(repository: GitCli): Promise<GitState> {
  const [directory, remotes] = await Promise.all([
    repository.gitDirectory(),
    repository.run(['remote']).then((output) => output.split('\n').map((name) => name.trim()).filter(Boolean), () => []),
  ]);
  const at = (...parts: string[]) => path.join(directory, ...parts);
  const [applying, rebasing, merging, picking, reverting, bisecting] = await Promise.all([
    exists(at('rebase-apply')), exists(at('rebase-merge')), exists(at('MERGE_HEAD')),
    exists(at('CHERRY_PICK_HEAD')), exists(at('REVERT_HEAD')), exists(at('BISECT_LOG')),
  ]);
  let sequence: GitSequence | undefined;
  if (applying) {
    const [patches, branch, step, total] = await Promise.all([exists(at('rebase-apply', 'applying')),
      text(at('rebase-apply', 'head-name')), text(at('rebase-apply', 'next')), text(at('rebase-apply', 'last'))]);
    sequence = { kind: patches ? 'am' : 'rebase', ...branchOf(branch), step: count(step), total: count(total) };
  } else if (rebasing) {
    const [branch, step, total] = await Promise.all([text(at('rebase-merge', 'head-name')),
      text(at('rebase-merge', 'msgnum')), text(at('rebase-merge', 'end'))]);
    sequence = { kind: 'rebase', ...branchOf(branch), step: count(step), total: count(total) };
  } else if (picking) sequence = { kind: 'cherry-pick' };
  else if (merging) sequence = { kind: 'merge' };
  else if (reverting) sequence = { kind: 'revert' };
  else if (bisecting) sequence = { kind: 'bisect' };
  // VS Code offers MERGE_MSG, then SQUASH_MSG, as the commit message, without Git's comment lines
  // (Repository.getInputTemplate and getMergeMessage/getSquashMessage in extensions/git/src).
  // A rebase keeps its own messages; the box stays as the person left it.
  const prepared = sequence?.kind === 'rebase' || sequence?.kind === 'am' ? ''
    : (await text(at('MERGE_MSG')) || await text(at('SQUASH_MSG'))).replace(/^\s*#.*$\n?/gm, '').trim();
  return { remotes, ...(sequence ? { sequence } : {}), ...(prepared ? { preparedMessage: prepared } : {}) };
}

function branchOf(reference: string): { branch?: string } {
  const name = reference.replace(/^refs\/heads\//, '');
  return name && name !== 'detached HEAD' ? { branch: name } : {};
}

/** Client-side hooks that exist and can run. `core.hooksPath` moves them; samples never run. */
export async function gitHooks(repository: GitCli): Promise<string[]> {
  try {
    const directory = path.resolve(repository.repositoryRoot, (await repository.run(['rev-parse', '--git-path', 'hooks'])).trim());
    const names = await fs.readdir(directory);
    const runnable = await Promise.all(names.filter((name) => !name.includes('.')).map(async (name) => {
      try {
        const file = path.join(directory, name);
        if (!(await fs.stat(file)).isFile()) return null;
        if (process.platform !== 'win32') await fs.access(file, constants.X_OK);
        return name;
      } catch { return null; }
    }));
    return runnable.filter((name): name is string => name !== null);
  } catch { return []; }
}

/**
 * VS Code's check before staging a conflicted file (extensions/git/src/commands.ts, `stage`):
 * a both-modified or both-added file that still holds conflict markers is not resolved yet.
 */
export async function hasConflictMarkers(file: string): Promise<boolean> {
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > 20_000_000) return false;
    return /^<{7}\s|^={7}$|^>{7}\s/m.test(await fs.readFile(file, 'utf8'));
  } catch { return false; }
}
