import type { GitRepositoryView } from '../../../core/project/git-view';
import { gitChangeGroups } from '../../../core/project/git-change-groups';
import type { GitSnapshot } from '../../../protocol/desktop-api';

/** The selected repository as the next-action rules see it: its branch state and how much is listed in each group. */
export function repositoryView(snapshot: GitSnapshot): GitRepositoryView {
  const groups = gitChangeGroups(snapshot.changes, snapshot.settings);
  return {
    // During a rebase HEAD is detached; the branch being rebuilt is the one the person is on.
    branch: snapshot.sequence?.branch ?? snapshot.branch, upstream: snapshot.upstream, upstreamGone: snapshot.upstreamGone,
    detached: snapshot.detached && !snapshot.sequence?.branch, unborn: snapshot.unborn, head: snapshot.head,
    ahead: snapshot.ahead, behind: snapshot.behind, remotes: snapshot.remotes, sequence: snapshot.sequence,
    staged: groups.staged.length, conflicts: groups.conflicts.length, unstaged: groups.changed.length + groups.untracked.length,
  };
}
