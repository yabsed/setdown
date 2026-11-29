import type { GitContext, GitOutcome, GitRequest, GitRun, GitSequence, GitStep } from './git-outcome';
import { cleanProgress } from './git-outcome';
import { SEQUENCE_NAMES } from './git-failure';

/** The repository after the operation, as far as a result sentence needs it. */
export type GitAftermath = { ahead: number; behind: number; upstream: string; branch: string; conflicts: number; sequence?: GitSequence };
type Result = Omit<GitOutcome, 'request' | 'log'>;

/**
 * Says what a finished operation did, when the list of changes does not already show it.
 *
 * Staging, unstaging, discarding and committing change the list in front of the person, so they
 * report nothing, as in VS Code and Zed. Talking to a remote changes nothing visible when there
 * was nothing new, so those always answer. The conditions on Git's output are Zed's
 * `format_output` (vendor/zed/crates/git_ui/src/remote_output.rs); the sentences add the counts
 * and branch names Zed leaves behind its "View Log" button.
 */
export function describeGitSuccess(
  request: GitRequest, runs: readonly GitRun[], context: GitContext, after: GitAftermath,
): Result | undefined {
  const done = (title: string, detail?: string, steps: GitStep[] = [], severity: Result['severity'] = 'success'): Result =>
    ({ kind: 'done', severity, title, ...(detail ? { detail } : {}), steps });
  const run = (command: string) => runs.find((candidate) => candidate.args.includes(command));
  const upstream = after.upstream || context.upstream;
  const remote = upstream.split('/')[0] || context.remotes[0] || 'the remote';

  // Git stashed uncommitted changes for the pull and could not put them back cleanly. It exits with 0.
  const pull = run('pull');
  if (pull && /resulted in conflicts/i.test(pull.stderr)) return {
    kind: 'autostash-conflict', severity: 'warning',
    title: 'Pulled, but putting your uncommitted changes back caused conflicts.',
    detail: 'Settle them under Merge Changes. Git also kept your changes in the stash, so nothing is lost.',
    steps: [{ label: 'Show Conflicts', show: 'conflicts' }],
  };

  switch (request.operation) {
    case 'stage': {
      const embedded = [...(run('add')?.stderr ?? '').matchAll(/warning: adding embedded git repository: (.+)/g)].map((match) => match[1].trim());
      if (!embedded.length) return undefined;
      return { kind: 'embedded-repository', severity: 'warning',
        title: `${embedded.join(', ')} ${embedded.length === 1 ? 'is itself a Git repository' : 'are Git repositories themselves'}, so only a pointer to ${embedded.length === 1 ? 'it' : 'them'} was staged.`,
        detail: 'A clone of this repository will not contain those files. Unstage it unless you mean to add a submodule.',
        steps: [{ label: 'Unstage', request: { operation: 'unstage', paths: embedded } }] };
    }
    case 'fetch': {
      if (!context.remotes.length) return done('This repository has no remote to fetch from.', undefined, [], 'info');
      if (after.behind > 0) return done(`${upstream} has ${plural(after.behind, 'new commit')}.`, undefined,
        [after.ahead > 0 ? { label: 'Pull, Then Push', request: { operation: 'sync' } } : { label: 'Pull', request: { operation: 'pull' } }], 'info');
      return done(refUpdates(runs) ? `Fetched from ${remotesOf(context)}. Nothing new for ${after.branch}.` : `Already up to date with ${remotesOf(context)}.`);
    }
    case 'pull': return done(pulled(pull, context, upstream));
    case 'push':
    case 'publish': {
      const push = run('push');
      const link = pullRequestLink(push?.stderr ?? '');
      if (push && /Everything up-to-date/.test(push.stderr)) return done(`Nothing to push: ${upstream || remote} already has your commits.`);
      const created = request.operation === 'publish' || /\[new branch\]/.test(push?.stderr ?? '');
      return done(created ? `Published ${after.branch} to ${remote}.`
        : `Pushed ${context.ahead ? plural(context.ahead, 'commit') : 'your commits'} to ${upstream}.`, undefined, link ? [link] : []);
    }
    case 'sync': {
      const push = run('push'), link = pullRequestLink(push?.stderr ?? '');
      const received = pull && !/Already up to date/.test(pull.stdout);
      const sent = push && !/Everything up-to-date/.test(push.stderr);
      if (!received && !sent) return done(`Already in sync with ${upstream}.`);
      const parts = [received ? pulled(pull, context, upstream).replace(/\.$/, '') : '',
        sent ? `${received ? 'pushed' : 'Pushed'} ${context.ahead ? plural(context.ahead, 'commit') : 'your commits'}${received ? '' : ` to ${upstream}`}` : ''].filter(Boolean);
      return done(`${parts.join(' and ')}.`, undefined, link ? [link] : []);
    }
    case 'continue':
      if (after.sequence) return undefined; // The primary button and the banner already show the next stop.
      return done(`${context.sequence ? SEQUENCE_NAMES[context.sequence.kind] : 'Operation'} finished.`);
    case 'skip': return after.sequence ? undefined : done(`${context.sequence ? SEQUENCE_NAMES[context.sequence.kind] : 'Operation'} finished.`);
    case 'abort': return done(`${context.sequence ? SEQUENCE_NAMES[context.sequence.kind] : 'Operation'} aborted. The branch is back where it was.`, undefined, [], 'info');
    case 'identity': return done(`Git will record your commits as ${request.name} <${request.email}>.`);
    default: return undefined;
  }
}

function pulled(pull: GitRun | undefined, context: GitContext, upstream: string): string {
  const out = pull?.stdout ?? '', err = pull?.stderr ?? '';
  if (/Already up to date/.test(out)) return 'Already up to date.';
  if (/Successfully rebased/.test(`${out}\n${err}`)) return `Rebased ${context.ahead ? plural(context.ahead, 'commit') : 'your commits'} onto ${upstream}.`;
  if (/^Merge made by|^Merge /m.test(out)) return `Merged ${upstream} into ${context.branch}.`;
  // "Updating a..b" then "Fast-forward": the count of commits is what was behind before the pull,
  // unless the fetch inside the pull found more; then only the direction is certain.
  const files = /(\d+) files? changed/.exec(out)?.[1];
  return context.behind ? `Pulled ${plural(context.behind, 'commit')} from ${upstream}.`
    : `Pulled new commits from ${upstream}${files ? `, changing ${plural(Number(files), 'file')}` : ''}.`;
}

/** Lines such as ` * [new branch] main -> origin/main` or `   a1b2..c3d4  main -> origin/main`. */
function refUpdates(runs: readonly GitRun[]): boolean {
  return runs.some((run) => /^ [ *+\-!t=] .* -> /m.test(cleanProgress(run.stderr)));
}

function remotesOf(context: GitContext): string {
  return context.remotes.length === 1 ? context.remotes[0] : `${context.remotes.length} remotes`;
}

/**
 * The address a server prints for opening a pull or merge request after a push. Zed's rule
 * (remote_output.rs): on `remote:` lines only, a known phrase arms the label and the first
 * address on that or a following `remote:` line is the link.
 */
export function pullRequestLink(stderr: string): GitStep | undefined {
  let label = '';
  for (const raw of stderr.split('\n')) {
    const line = raw.trimStart();
    if (!line.startsWith('remote:')) { label = ''; continue; }
    if (/Create a pull request|Create pull request|Create a new pull request/.test(line)) label = 'Create Pull Request';
    else if (/create a merge request/i.test(line)) label = 'Create Merge Request';
    else if (/View merge request/.test(line)) label = 'View Merge Request';
    else if (/View pull request/i.test(line)) label = 'View Pull Request';
    const url = /https?:\/\/\S+/.exec(line)?.[0].replace(/[,.)\]>]+$/, '');
    if (label && url) return { label, url };
  }
  return undefined;
}

function plural(count: number, noun: string): string { return `${count} ${noun}${count === 1 ? '' : 's'}`; }
