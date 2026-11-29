/** How `git pull` combines the two branches. Setdown's own pull is fast-forward only. */
export type GitPullMode = 'ff' | 'merge' | 'rebase';

/** A Git action the Source Control view can ask for. The main process validates every field. */
export type GitRequest =
  /** `resolved` stages files that still contain conflict markers, after the user confirmed. */
  | { operation: 'stage'; paths: string[]; resolved?: boolean }
  | { operation: 'unstage' | 'discard'; paths: string[] }
  | { operation: 'commit'; message: string }
  | { operation: 'fetch' | 'sync' }
  | { operation: 'pull'; mode?: GitPullMode; autostash?: boolean }
  /** `toUpstream` pushes to the tracked branch although its name differs from the local one. */
  | { operation: 'push'; toUpstream?: boolean }
  | { operation: 'publish'; remote?: string }
  /** Continue, skip the current commit of, or abort the merge, rebase, cherry-pick or revert in progress. */
  | { operation: 'continue' | 'skip' | 'abort' }
  | { operation: 'identity'; name: string; email: string; everywhere: boolean }
  | { operation: 'trust'; root: string };
export type GitOperation = GitRequest['operation'];

/** The operation Git stopped in the middle of, read from its own state files. */
export type GitSequence = {
  kind: 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'am' | 'bisect';
  /** The branch a rebase rewrites; HEAD is detached while it runs. */
  branch?: string;
  /** Position in a rebase or a series of patches. */
  step?: number;
  total?: number;
};

/** One follow-up a notice offers. Each kind is something the view itself can start. */
export type GitStep = { label: string } & (
  | { request: GitRequest }
  /** A command line typed into a new terminal in the repository; '' opens the terminal only. */
  | { terminal: string }
  | { url: string }
  | { file: string }
  | { show: 'conflicts' | 'identity' });

export type GitOutcomeKind =
  // The operation did not run to its end for a reason outside the repository's content.
  | 'cancelled' | 'timed-out' | 'git-missing' | 'unsupported' | 'output-limit'
  // The repository itself.
  | 'not-a-repository' | 'dubious-ownership' | 'bad-config' | 'corrupt' | 'locked' | 'no-space' | 'permission'
  // Committing.
  | 'identity' | 'empty-message' | 'nothing-to-commit' | 'unmerged' | 'in-progress' | 'conflict-markers' | 'hook' | 'signing'
  // Combining histories.
  | 'conflict' | 'diverged' | 'local-changes' | 'untracked-in-the-way' | 'unrelated-histories'
  // Where to push or pull.
  | 'no-upstream' | 'upstream-gone' | 'upstream-mismatch' | 'no-remote' | 'detached' | 'unborn' | 'ref-conflict'
  // What the remote answered.
  | 'push-rejected' | 'push-declined' | 'too-large' | 'authentication' | 'forbidden' | 'host-key' | 'remote-not-found'
  | 'network' | 'certificate'
  // Tools Git calls.
  | 'lfs' | 'filter' | 'submodule'
  // The view's own list was older than the repository.
  | 'stale-list' | 'ignored-path'
  | 'unknown'
  // Results worth telling although nothing failed.
  | 'done' | 'embedded-repository' | 'autostash-conflict';

export type GitOutcome = {
  request: GitRequest;
  kind: GitOutcomeKind;
  /** `error`: nothing was done. `warning`: Git stopped part-way and waits for the user. */
  severity: 'error' | 'warning' | 'info' | 'success';
  /** One sentence saying what happened, in plain words. */
  title: string;
  /** What it means or which files it concerns. May have several lines. */
  detail?: string;
  steps: GitStep[];
  /** Every command of the operation and all Git printed. Empty when no command ran. */
  log: string;
};

/** One finished Git process, kept whole so a failure is never reduced to its first line. */
export type GitRun = {
  args: string[];
  stdout: string;
  stderr: string;
  /** null when the process was killed or never started. */
  exitCode: number | null;
  /** Node's code for a process that could not start, such as ENOENT. */
  spawnError?: string;
  timedOut?: boolean;
  cancelled?: boolean;
  outputLimited?: boolean;
  durationMs: number;
};

/** What was true in the repository when the operation started. */
export type GitContext = {
  branch: string;
  /** `origin/main`, or '' without an upstream. */
  upstream: string;
  remotes: string[];
  detached: boolean;
  unborn: boolean;
  ahead: number;
  behind: number;
  sequence?: GitSequence;
  conflicts: number;
  /** Client-side hooks that exist and can run, by name. */
  hooks: string[];
  /** `pull.rebase` is set to a rebase mode in the user's configuration. */
  prefersRebase: boolean;
  root: string;
};

const PLUMBING = new Set(['--literal-pathspecs', '--no-optional-locks', '--progress']);

/** The command as a person would type it: without the flags Setdown adds for its own parsing. */
export function gitCommandLine(args: readonly string[]): string {
  const shown: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    if (PLUMBING.has(value)) continue;
    if (value === '-c' && /^(?:core\.quotePath|color\.ui|advice\.)/.test(args[index + 1] ?? '')) { index += 1; continue; }
    shown.push(/^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`);
  }
  return `git ${shown.join(' ')}`;
}

/** The text a "Show Output" disclosure holds: each command, then everything it printed. */
export function gitRunLog(runs: readonly GitRun[]): string {
  return runs.map((run) => {
    const printed = [run.stdout.trimEnd(), cleanProgress(run.stderr).trimEnd()].filter(Boolean).join('\n');
    const end = run.spawnError ? `(could not start: ${run.spawnError})`
      : run.cancelled ? '(cancelled)' : run.timedOut ? '(stopped: no result in time)'
      : run.exitCode ? `(exit code ${run.exitCode})` : '';
    return [`$ ${gitCommandLine(run.args)}`, printed, end].filter(Boolean).join('\n');
  }).join('\n\n');
}

/** Progress meters rewrite one terminal line with carriage returns; keep only each line's last state. */
export function cleanProgress(text: string): string {
  return text.split('\n').map((line) => {
    const states = line.split('\r').filter((state) => state.trim());
    return states.at(-1) ?? '';
  }).join('\n');
}
