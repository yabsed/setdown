import type { GitOperation, GitOutcome, GitOutcomeKind, GitRequest, GitSequence } from './git-outcome';
import { SEQUENCE_NAMES } from './git-failure';

/** What the Source Control view needs to know about the selected repository to offer the next action. */
export type GitRepositoryView = {
  branch: string; upstream: string; upstreamGone?: boolean; detached?: boolean; unborn?: boolean; head?: string;
  ahead: number; behind: number; remotes?: string[]; sequence?: GitSequence;
  /** Counts of the listed changes. */
  staged: number; conflicts: number; unstaged: number;
};

export type GitPrimaryAction = {
  label: string;
  /** `⇣2 ⇡1`, shown after the label. */
  counts?: string;
  title: string;
  /** Absent when the action cannot run yet; `reason` then says what is missing. */
  request?: GitRequest;
  reason?: string;
  /** A way to remove the reason, offered beside it. */
  remedy?: { label: string; request: GitRequest };
};

const counts = (view: Pick<GitRepositoryView, 'ahead' | 'behind'>) =>
  [view.behind ? `⇣${view.behind}` : '', view.ahead ? `⇡${view.ahead}` : ''].filter(Boolean).join(' ');
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;
const UNRESOLVED = 'Resolve the conflicts under Merge Changes, then stage each file to mark it resolved.';

/**
 * The exchange with the remote the branch is ready for: nothing, a pull, a push, both, or
 * publishing. Zed's button states (vendor/zed/crates/git_ui/src/git_ui.rs, `render_remote_button`)
 * with VS Code's wording for the tooltips (extensions/git/src/actionButton.ts).
 */
export function gitRemoteAction(view: GitRepositoryView): GitPrimaryAction | undefined {
  if (view.detached || view.sequence) return undefined;
  const remote = view.upstream.split('/')[0] || (view.remotes?.includes('origin') ? 'origin' : view.remotes?.[0]) || '';
  if (!view.upstream || view.upstreamGone) {
    if (!remote || view.unborn) return undefined;
    return { label: 'Publish Branch', request: { operation: 'publish' },
      title: view.upstreamGone ? `${view.upstream} no longer exists on the remote. Publish ${view.branch} to ${remote} again.`
        : `Publish ${view.branch} to ${remote}` };
  }
  if (view.ahead && view.behind) return { label: 'Sync Changes', counts: counts(view), request: { operation: 'sync' },
    title: `Pull ${plural(view.behind, 'commit')} from ${view.upstream}, then push ${plural(view.ahead, 'commit')}` };
  if (view.behind) return { label: 'Pull', counts: counts(view), request: { operation: 'pull' },
    title: `Pull ${plural(view.behind, 'commit')} from ${view.upstream}` };
  if (view.ahead) return { label: 'Push', counts: counts(view), request: { operation: 'push' },
    title: `Push ${plural(view.ahead, 'commit')} to ${view.upstream}` };
  return undefined;
}

/**
 * The one button under the commit message. VS Code's order (actionButton.ts): continue the
 * operation in progress, else commit while there are changes, else publish or sync. A button that
 * cannot run yet keeps its label and says what is missing, as Zed's commit button does.
 */
export function gitPrimaryAction(view: GitRepositoryView, message: string): GitPrimaryAction {
  const sequence = view.sequence?.kind;
  if (sequence && sequence !== 'bisect') {
    const name = SEQUENCE_NAMES[sequence];
    // A merge is concluded by its commit, with the message in the box. The others keep their own messages.
    // The banner of the operation says what is left to resolve, so the button gives no second reason.
    if (view.conflicts) return { label: sequence === 'merge' ? 'Commit Merge' : `Continue ${name}`, title: UNRESOLVED };
    if (sequence === 'merge') return message.trim()
      ? { label: 'Commit Merge', title: 'Conclude the merge with this message', request: { operation: 'commit', message } }
      : { label: 'Commit Merge', title: 'Conclude the merge with the message Git prepared', request: { operation: 'continue' } };
    return { label: `Continue ${name}`, title: `Go on with the ${name.toLowerCase()}`, request: { operation: 'continue' } };
  }
  if (view.conflicts) return { label: 'Commit', title: UNRESOLVED, reason: UNRESOLVED };
  if (view.staged) return message.trim()
    ? { label: 'Commit', title: `Commit ${plural(view.staged, 'staged file')}${view.detached ? '' : ` on ${view.branch}`}`, request: { operation: 'commit', message } }
    : { label: 'Commit', title: 'Enter a commit message' };
  if (view.unstaged) return { label: 'Commit', title: 'Stage changes before committing',
    ...(message.trim() ? { reason: 'Nothing is staged yet.', remedy: { label: 'Stage All Changes', request: { operation: 'stage', paths: [] } } } : {}) };
  return gitRemoteAction(view) ?? { label: 'Commit', title: 'No changes to commit' };
}

/** `Message (Ctrl+Enter to commit on "main")`, VS Code's placeholder. */
export function gitMessagePlaceholder(view: GitRepositoryView, modifier = 'Ctrl'): string {
  return view.detached || !view.branch ? `Message (${modifier}+Enter to commit)` : `Message (${modifier}+Enter to commit on "${view.branch}")`;
}

/** What is unusual about the branch, next to its name. */
export function gitBranchNote(view: GitRepositoryView): { text: string; title: string } | undefined {
  if (view.sequence) return undefined; // The banner of the operation in progress says more.
  if (view.detached) return { text: 'detached', title: `HEAD is at commit ${view.head ?? ''} and on no branch. Commits made here are lost unless you create a branch.` };
  if (view.unborn) return { text: 'no commits yet', title: 'This branch gets its first commit when you commit.' };
  if (view.upstreamGone) return { text: 'upstream gone', title: `${view.upstream} no longer exists on the remote.` };
  if (!view.upstream) return view.remotes?.length ? { text: 'not published', title: 'This branch exists only on this computer.' }
    : { text: 'no remote', title: 'This repository has no remote to push to or pull from.' };
  return undefined;
}

/** `Rebase in progress — commit 2 of 5 of main` and what to do about it. */
export function gitSequenceSummary(sequence: GitSequence, conflicts: number): { title: string; detail: string } {
  const name = SEQUENCE_NAMES[sequence.kind];
  const position = sequence.step && sequence.total ? `${sequence.kind === 'am' ? 'patch' : 'commit'} ${sequence.step} of ${sequence.total}` : '';
  const title = [`${name === 'Patches' ? 'Applying patches' : name} in progress`,
    [position, sequence.branch ? `${position ? 'of' : 'on'} ${sequence.branch}` : ''].filter(Boolean).join(' ')].filter(Boolean).join(' — ');
  if (sequence.kind === 'bisect') return { title, detail: 'Git is searching for the commit that introduced a problem. Mark commits good or bad in a terminal, or end the search.' };
  return { title, detail: conflicts ? `Resolve ${plural(conflicts, 'conflict')} under Merge Changes and stage each file, then continue.`
    : sequence.kind === 'merge' ? 'Nothing is in conflict. Commit to conclude the merge.' : 'Nothing is in conflict. Continue to go on.' };
}

/** Problems a later success of the same kind of action has dealt with. */
const SETTLED_BY: Partial<Record<GitOperation, GitOutcomeKind[]>> = {
  stage: ['conflict-markers', 'nothing-to-commit', 'stale-list', 'ignored-path'],
  unstage: ['embedded-repository', 'stale-list'],
  discard: ['stale-list'],
  commit: ['identity', 'hook', 'signing', 'unmerged', 'empty-message', 'nothing-to-commit', 'conflict-markers'],
};

/**
 * The notice to show after an action. An action that says something replaces the notice. A quiet
 * success removes the notice it answers and leaves any other standing: staging a file does not
 * make a rejected push go away.
 */
export function nextGitNotice(previous: GitOutcome | null, request: GitRequest, outcome: GitOutcome | undefined): GitOutcome | null {
  if (outcome) return outcome;
  if (!previous) return null;
  const answered = previous.request.operation === request.operation || SETTLED_BY[request.operation]?.includes(previous.kind);
  return answered ? null : previous;
}

/** Whether a notice is still true of the repository, which a terminal or another program may have changed. */
export function gitNoticeHolds(notice: GitOutcome, view: GitRepositoryView): boolean {
  switch (notice.kind) {
    case 'conflict': case 'unmerged': case 'conflict-markers': case 'autostash-conflict': return view.conflicts > 0 || !!view.sequence;
    case 'in-progress': return !!view.sequence;
    case 'no-upstream': return !view.upstream;
    case 'upstream-gone': return !!view.upstreamGone;
    case 'no-remote': return !view.remotes?.length;
    case 'detached': return !!view.detached;
    case 'diverged': return view.ahead > 0 && view.behind > 0;
    case 'nothing-to-commit': return notice.severity !== 'info' || view.staged === 0;
    default: return true;
  }
}

/** What the view shows while an action runs. */
export const GIT_TASK_LABELS: Record<GitOperation, string> = {
  stage: 'Staging…', unstage: 'Unstaging…', discard: 'Discarding…', commit: 'Committing…', fetch: 'Fetching…', pull: 'Pulling…',
  push: 'Pushing…', publish: 'Publishing…', sync: 'Syncing…', continue: 'Continuing…', skip: 'Skipping…', abort: 'Aborting…',
  identity: 'Saving…', trust: 'Trusting…',
};
/** Actions that rewrite files of the working tree, after which open folders and documents are read again. */
export const GIT_CHANGES_FILES = new Set<GitOperation>(['pull', 'sync', 'continue', 'skip', 'abort', 'discard']);
