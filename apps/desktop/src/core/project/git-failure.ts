import type { GitContext, GitOutcome, GitOutcomeKind, GitRequest, GitRun, GitStep } from './git-outcome';
import { cleanProgress } from './git-outcome';

/**
 * Says in plain words why a Git command failed and what the person can do next.
 *
 * Git reports almost every failure as exit code 1 or 128 plus English text, so the text is the only
 * signal there is. Setdown runs Git with LC_ALL=C, which keeps that text untranslated. The patterns
 * follow VS Code's `getGitErrorCode` (vendor/vscode/extensions/git/src/git.ts) and Zed's
 * `is_non_fast_forward_error` (vendor/zed/crates/git_ui_core/src/notifications.rs), and add the
 * cases both leave as "Git: <first line>" or "git push failed": credentials, the network, hooks,
 * signing, locks, and histories that cannot be combined. Each pattern was checked against the
 * output of Git 2.56; `git-failure.test.ts` holds those outputs.
 *
 * `phase` is the command that failed inside a larger request: the pull or the push of a sync.
 */
export function describeGitFailure(
  request: GitRequest, run: GitRun, context: GitContext, phase: Phase = phaseOf(request, context),
): Omit<GitOutcome, 'request' | 'log'> {
  const err = cleanProgress(run.stderr), out = run.stdout, all = `${err}\n${out}`;
  const did = ACTIONS[phase];
  const upstream = context.upstream || (context.remotes[0] ? `${context.remotes[0]}/${context.branch}` : 'the remote');
  const remote = context.upstream.split('/')[0] || context.remotes[0] || 'the remote';
  const retry: GitStep = { label: 'Try Again', request };
  const retrying = phase === 'status' ? [] : [retry];
  const terminal = (label = 'Run in Terminal'): GitStep => ({ label, terminal: TERMINAL_COMMANDS[phase] ?? '' });
  const result = (kind: GitOutcomeKind, severity: GitOutcome['severity'], title: string, detail?: string,
    steps: GitStep[] = []) => ({ kind, severity, title, ...(detail ? { detail } : {}), steps });
  const failure = (kind: GitOutcomeKind, title: string, detail?: string, steps: GitStep[] = []) =>
    result(kind, 'error', title, detail, steps);

  // The process itself.
  if (run.spawnError === 'ENOENT') return failure('git-missing', 'Git is not installed, or it is not on PATH.',
    'Setdown runs the git program for every Source Control action.', [{ label: 'Get Git', url: 'https://git-scm.com/downloads' }]);
  if (run.cancelled) return result('cancelled', 'info', `${did.noun} cancelled.`,
    phase === 'commit' || phase === 'pull' || phase === 'continue'
      ? 'Git was stopped part-way. Check the list of changes before going on.' : undefined);
  if (run.timedOut) return failure('timed-out', `${did.noun} gave no result in time and was stopped.`, undefined, [retry]);
  if (run.outputLimited) return failure('output-limit', `${did.noun} printed more than Setdown reads.`,
    'The command may have finished. Refresh to see the current state.');

  // Another process holds the repository, or an interrupted one left its lock file.
  const refCollision = /cannot lock ref '([^']+)': '([^']+)' exists; cannot create/.exec(err);
  if (refCollision) return failure('ref-conflict', `A remote branch named ${short(refCollision[2])} was replaced by branches under that name.`,
    `Git still remembers the old branch, so it cannot store ${short(refCollision[1])}. Fetch removes the remembered branches that no longer exist.`,
    [{ label: 'Fetch', request: { operation: 'fetch' } }]);
  const clobber = /!\s+\[rejected\]\s+(\S+)\s+->\s+\S+\s+\(would clobber existing tag\)/.exec(err);
  if (clobber) return failure('ref-conflict', `The tag ${clobber[1]} on the remote points at another commit than yours.`,
    `Git keeps your tag. ${phase === 'push' || phase === 'publish' ? 'Nothing was pushed.' : 'Everything else was fetched.'} Replacing a tag is a decision to make by hand.`,
    [{ label: 'Replace in Terminal', terminal: phase === 'push' || phase === 'publish' ? '' : 'git fetch --tags --force' }]);
  const lock = /Unable to create '([^']+\.lock)': File exists/.exec(err);
  if (lock || /Another git process seems to be running|could not lock config file|Unable to write new index file/i.test(err)) {
    const file = lock ? relativeTo(context.root, lock[1]) : '';
    return failure('locked', 'Another Git process is using this repository.',
      `Setdown waited and tried again several times.${file ? ` If no other Git command is running, an interrupted one left ${file} behind: delete that file, then try again.` : ''}`,
      [retry]);
  }
  // VS Code's CantLockRef. Seen when a remote branch changed case or a fetch was interrupted.
  if (/cannot lock ref|unable to update local ref/i.test(err)) return failure('ref-conflict',
    'Git could not update one of the remembered remote branches.',
    `${firstLine(without(err, /^From |^ [ *+\-!t=] /))}\nFetch removes remembered branches that no longer exist, which usually clears this.`,
    [{ label: 'Fetch', request: { operation: 'fetch' } }]);

  // The repository cannot be read at all.
  const unsafe = /detected dubious ownership in repository at '([^']+)'/.exec(err) ?? /unsafe repository \('([^']+)' is owned by someone else\)/.exec(err);
  if (unsafe) return failure('dubious-ownership', 'Git does not trust this folder because another user owns it.',
    `Git reads a repository owned by someone else only after you mark it as safe.\n${unsafe[1]}`,
    [{ label: 'Trust This Folder', request: { operation: 'trust', root: unsafe[1] } }]);
  const badConfig = /bad config line (\d+) in file (.+)/.exec(err) ?? /bad config (?:variable|value) .* in file '?([^'\n]+?)'? at line (\d+)/.exec(err);
  if (badConfig || /fatal: bad (?:numeric|boolean) config value|fatal: bad config/.test(err)) {
    const [file, line] = !badConfig ? ['', ''] : /^\d+$/.test(badConfig[1]) ? [badConfig[2], badConfig[1]] : [badConfig[1], badConfig[2]];
    return failure('bad-config', 'A Git configuration file has a mistake in it.',
      file ? `${file.trim()}, line ${line}` : firstLine(err), file ? [{ label: 'Open the File', file: file.trim() }] : []);
  }
  if (/not a git repository/i.test(err)) return failure('not-a-repository', 'This folder is no longer a Git repository.',
    'Its .git folder was moved or deleted.');
  if (/index file corrupt|bad signature 0x|index file smaller than expected|loose object \S+ .*is corrupt|object file \S+ is empty|fatal: bad object|unable to read tree|bad tree object|packfile \S+ .*corrupt|missing (?:blob|tree|commit) /i.test(err))
    return failure('corrupt', "Part of the repository's data is damaged.", firstLine(err), [{ label: 'Check in Terminal', terminal: 'git fsck' }]);
  if (/No space left on device|Disk quota exceeded/i.test(all)) return failure('no-space', 'The disk is full.', firstLine(err), [retry]);

  // Committing.
  if (/Please tell me who you are|identity unknown|unable to auto-detect email address|empty ident name|no (?:email|name) was given and auto-detection is disabled/i.test(err))
    return failure('identity', 'Git needs your name and email before it can commit.',
      'They are recorded as the author of every commit you make.', [{ label: 'Set Name and Email…', show: 'identity' }]);
  if (/gpg failed to sign the data|failed to sign the data|Couldn't load public key|No secret key|signing failed|cannot run gpg|unable to start (?:gpg|ssh-keygen)|failed to write commit object[\s\S]*(?:gpg|sign)|(?:gpg|ssh-keygen)[\s\S]*failed to write commit object/i.test(err))
    return failure('signing', `Git could not sign the ${phase === 'continue' ? 'commits' : 'commit'}.`,
      `${lines(err, /gpg: |ssh-keygen|public key|passphrase|secret key|pinentry/i, 4) || firstLine(err)}\nA signing key that asks for a passphrase can only ask in a terminal.`,
      [retry, { label: 'Open Terminal', terminal: '' }]);
  if (/Aborting commit due to empty commit message/i.test(err))
    return result('empty-message', 'warning', 'Enter a commit message.');
  if (/No changes - did you forget to use 'git add'|The previous cherry-pick is now empty|nothing to commit[\s\S]*--allow-empty/i.test(all) && context.sequence && context.sequence.kind !== 'merge')
    return result('nothing-to-commit', 'warning', 'This commit has become empty: the branch already contains its changes.',
      'Skipping leaves it out and goes on with the next one.', [{ label: 'Skip This Commit', request: { operation: 'skip' } }]);
  if (phase === 'commit' && /nothing to commit|nothing added to commit|no changes added to commit/i.test(out))
    return result('nothing-to-commit', 'info', 'Nothing is staged, so there is nothing to commit.',
      'Stage the changes that belong in this commit first.', [{ label: 'Stage All Changes', request: { operation: 'stage', paths: [] } }]);
  if (/Committing is not possible because you have unmerged files|Pulling is not possible because you have unmerged files|Exiting because of an unresolved conflict|you need to resolve your current index first|You must edit all merge conflicts|: needs merge$/im.test(all)) {
    const count = context.conflicts;
    return result('unmerged', 'warning',
      count ? `${plural(count, 'file')} still ${count === 1 ? 'has' : 'have'} conflicts.` : 'Some files still have conflicts.',
      'Open each one under Merge Changes, settle the conflict, then stage the file to mark it resolved.',
      [{ label: 'Show Conflicts', show: 'conflicts' }]);
  }
  if (/You have not concluded your (merge|cherry-pick|revert)|(?:merge|rebase|cherry-pick|revert) is already in progress|already a rebase-(?:merge|apply) directory|unfinished (?:merge|rebase|cherry-pick|revert)/i.test(err)) {
    const what = context.sequence ? SEQUENCES[context.sequence.kind] : 'An earlier operation';
    return result('in-progress', 'warning', `${what} is not finished yet.`,
      `Finish it or abort it before you ${did.verb}.`, context.sequence && context.sequence.kind !== 'bisect'
        ? [{ label: `Abort ${SEQUENCE_NAMES[context.sequence.kind]}`, request: { operation: 'abort' } }] : []);
  }

  // The operation stopped at a conflict: Git did what was asked and now waits for a person.
  const conflicts = conflictPaths(out);
  if (conflicts.length || /Automatic merge failed; fix conflicts|could not apply [0-9a-f]{4,}|could not revert [0-9a-f]{4,}|Merge conflict in/i.test(all)) {
    const stashed = /resulted in conflicts/i.test(err);
    const subject = /Rebasing|could not apply/.test(err) && phase !== 'continue' ? 'The rebase' : did.noun;
    return result('conflict', 'warning',
      `${subject} stopped: ${conflicts.length ? `${plural(conflicts.length, 'file')} ${conflicts.length === 1 ? 'has' : 'have'} conflicts` : 'there are conflicts'}.`,
      [fileList(conflicts), stashed ? 'They come from putting your uncommitted changes back, which Git also kept in the stash.'
        : 'Settle each file and stage it, then continue.'].filter(Boolean).join('\n'),
      // Aborting is offered by the banner of the operation in progress, which asks before it discards work.
      [{ label: 'Show Conflicts', show: 'conflicts' }]);
  }

  // Combining the local and the remote branch.
  const overwritten = filesAfter(err, /Your local changes to the following files would be overwritten by \w+:/);
  if (overwritten.length || /cannot pull with rebase: (?:You have unstaged changes|Your index contains uncommitted changes)|cannot rebase: You have unstaged changes|Please commit or stash them|Please,? commit your changes (?:or stash them )?before you/i.test(err)) {
    const pull = request.operation === 'pull' ? request : { operation: 'pull' as const };
    return failure('local-changes',
      overwritten.length ? `${did.noun} stopped: it would overwrite your uncommitted changes in ${plural(overwritten.length, 'file')}.`
        : `${did.noun} stopped: a rebase needs a tree without uncommitted changes.`,
      [fileList(overwritten), 'Commit or discard them first. Or let Git set them aside, pull, and put them back.'].filter(Boolean).join('\n'),
      phase === 'pull' ? [{ label: 'Pull with Autostash', request: { ...pull, autostash: true } }] : []);
  }
  const blocking = filesAfter(err, /The following untracked working tree files would be (?:overwritten|removed) by \w+:/);
  if (blocking.length) return failure('untracked-in-the-way',
    `${did.noun} stopped: ${plural(blocking.length, 'untracked file')} here would be overwritten.`,
    `${fileList(blocking)}\nThe incoming commits add files with the same names. Move, rename or delete yours, then try again.`, [retry]);
  if (/Not possible to fast-forward|Need to specify how to reconcile divergent branches|Diverging branches can't be fast-forwarded/i.test(err)) {
    const merge: GitStep = { label: 'Pull (Merge)', request: { operation: 'pull', mode: 'merge' } };
    const rebase: GitStep = { label: 'Pull (Rebase)', request: { operation: 'pull', mode: 'rebase' } };
    return result('diverged', 'warning', `${context.branch} and ${upstream} have each gained commits, so there is no simple fast-forward.`,
      `Choose how to combine them. A merge keeps both histories and adds a merge commit. A rebase replays your ${context.ahead ? plural(context.ahead, 'commit') : 'commits'} on top of ${upstream}.`,
      context.prefersRebase ? [rebase, merge] : [merge, rebase]);
  }
  if (/refusing to merge unrelated histories/i.test(err)) return failure('unrelated-histories',
    `${context.branch} and ${upstream} share no history.`,
    'This happens when the remote repository was started separately, for example with a README. Combining them is a decision to make by hand.',
    [{ label: 'Combine in Terminal', terminal: 'git pull --no-rebase --allow-unrelated-histories' }]);

  // Where to push or pull.
  if (/You are not currently on a branch/i.test(err)) return failure('detached',
    `HEAD is detached, so there is no branch to ${did.verb}.`,
    'Commits made here belong to no branch. Create one from this commit with git switch -c <name> to keep and push them.',
    [{ label: 'Open Terminal', terminal: '' }]);
  if (/does not match\s+the name of your current branch/i.test(err)) {
    const steps: GitStep[] = [{ label: `Push to ${context.upstream}`, request: { operation: 'push', toUpstream: true } },
      { label: `Publish as ${remote}/${context.branch}`, request: { operation: 'publish', remote } }];
    return failure('upstream-mismatch', `${context.branch} tracks ${context.upstream}, a branch with another name, so Git will not guess where to push.`,
      undefined, steps);
  }
  if (/has no upstream branch|There is no tracking information for the current branch/i.test(err)) return noUpstream(context, did.verb);
  if (/no such ref was fetched|couldn't find remote ref/i.test(err)) return failure('upstream-gone',
    `${context.upstream || 'The upstream branch'} no longer exists on the remote.`,
    'It was deleted there, usually after its pull request was merged.',
    context.remotes.length ? [{ label: 'Publish Branch Again', request: { operation: 'publish' } }] : []);
  if (/No configured push destination|No remote repository specified|No such remote|^fatal: '[^'/]+' does not appear to be a git repository/im.test(err)) return noRemote(did.verb);
  if (/src refspec \S+ does not match any/i.test(err)) return failure('unborn',
    context.unborn ? 'There is nothing to push yet: this branch has no commits.' : `Git found no branch named ${/src refspec (\S+)/.exec(err)?.[1]} to push.`);

  // What the remote answered to a push.
  if (/GH001|exceeds GitHub's file size limit|Large files detected|HTTP 413|Request Entity Too Large|pack exceeds maximum allowed size|exceeds the maximum (?:allowed )?size/i.test(err))
    return failure('too-large', `${remote} refused the push: a file or the upload is larger than it allows.`, remoteSaid(err) || firstLine(err));
  const declined = /!\s+\[remote rejected\]\s+\S+\s+->\s+(\S+)\s+\(([^)]+)\)/.exec(err);
  if (declined) return failure('push-declined', `${remote} refused the push to ${declined[1]}: ${declined[2]}.`,
    remoteSaid(err) || 'A rule or a hook on the server rejected these commits.');
  if (/\[rejected\].*\(stale info\)/.test(err)) return failure('push-rejected',
    `${upstream} changed since your last fetch.`, 'Fetch, review what changed there, then push again.', [{ label: 'Fetch', request: { operation: 'fetch' } }]);
  // Zed's is_non_fast_forward_error, plus VS Code's PushRejected.
  if ((/\[rejected\]/.test(err) && /\((?:non-fast-forward|fetch first)\)/.test(err)) || /Updates were rejected because/.test(err))
    return failure('push-rejected', `Push rejected: ${upstream} has commits you do not have yet.`,
      'Git never overwrites them. Pull them in first, then push.',
      [{ label: 'Pull, Then Push', request: { operation: 'sync' } }]);
  if (/\[rejected\]/.test(err)) return failure('push-rejected', `Push rejected: ${/\[rejected\].*\(([^)]+)\)/.exec(err)?.[1] ?? 'the remote did not accept it'}.`,
    remoteSaid(err) || undefined);

  // Reaching the remote. A failed SSH connection ends with "Could not read from remote repository",
  // whatever the reason, so the specific reasons are tested before that sentence.
  const host = /Could not resolve host(?:name)?:? ?([^\s:]+)/i.exec(err)?.[1] ?? /ssh: connect to host (\S+)/i.exec(err)?.[1]
    ?? /Failed to connect to (\S+?)(?::\d+)? /i.exec(err)?.[1] ?? /unable to access '[a-z]+:\/\/(?:[^@/']+@)?([^/':]+)/i.exec(err)?.[1];
  if (/SSL certificate problem|server certificate verification failed|certificate verify failed|unable to get local issuer certificate|self[- ]signed certificate|certificate has expired/i.test(err))
    return failure('certificate', `The certificate of ${host ?? 'the server'} could not be verified.`,
      `${firstLine(err)}\nGit refuses the connection rather than talk to a server it cannot identify.`, [retry]);
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(err)) return failure('host-key',
    `The SSH key of ${host ?? 'the server'} is not the one this computer remembers.`,
    'Either the server was set up again, or something is intercepting the connection. Check with whoever runs the server before going on.');
  if (/Host key verification failed|authenticity of host .+ can't be established|No \S+ host key is known for/i.test(err)) return failure('host-key',
    `SSH has not connected to ${host ?? 'this server'} before and needs you to confirm its key.`,
    'It asks once, in a terminal.', [terminal()]);
  if (/Could not resolve host|Temporary failure in name resolution|Name or service not known|nodename nor servname/i.test(err))
    return failure('network', `Could not find ${host ?? 'the server'}.`, 'Check the network connection, or the address of the remote.', [retry]);
  if (/Failed to connect to|Could not connect to server|ssh: connect to host|Connection (?:timed out|refused|reset by peer)|Network is unreachable|No route to host|Operation timed out|Connection closed by|kex_exchange_identification/i.test(err))
    return failure('network', `Could not connect to ${host ?? 'the server'}.`, lines(err, /connect|Connection|unreachable|timed out|route/i, 2), [retry]);
  if (/The requested URL returned error: 5\d\d|remote end hung up unexpectedly|RPC failed|early EOF|unexpected disconnect|was not closed cleanly|TLS connection was non-properly terminated|gnutls_handshake\(\) failed|Recv failure|Empty reply from server|fetch-pack: invalid index-pack output/i.test(err))
    return failure('network', `The connection to ${host ?? 'the server'} broke off before ${did.noun.toLowerCase()} finished.`, firstLine(err), [retry]);
  if (/remote: Permission to \S+ denied|The requested URL returned error: 403|You are not allowed to push|Write access to repository not granted|protected branch|not allowed to (?:push|upload)|remote: Access denied/i.test(err))
    return failure('forbidden', `${remote} refused: this account may not ${did.verb} here.`,
      `${remoteSaid(err) || firstLine(err)}\nYou are signed in, but without the permission this needs.`, [retry]);
  if (/Authentication failed|could not read (?:Username|Password)|terminal prompts disabled|Permission denied \([^)]*(?:publickey|password|keyboard-interactive)|Invalid username or (?:password|token)|password authentication was removed|HTTP Basic: Access denied|The requested URL returned error: 401|Missing or invalid credentials|Too many authentication failures|incorrect passphrase|Load key "[^"]+":|UNPROTECTED PRIVATE KEY FILE|sign_and_send_pubkey|No anonymous write access|Bad credentials/i.test(err)) {
    const site = /(?:for|to) '(https?:\/\/[^'/]+)/.exec(err)?.[1] ?? host;
    const why = /Permission denied \(|Load key|PRIVATE KEY|sign_and_send_pubkey|passphrase/i.test(err)
      ? 'The server accepted none of your SSH keys. A key that needs a passphrase can only ask for it in a terminal.'
      : /terminal prompts disabled|could not read (?:Username|Password)/i.test(err)
        ? 'Git asked for a user name and password and nothing answered. Sign in once in a terminal; a credential helper then remembers it.'
        : 'The server did not accept the saved user name, password or token.';
    return failure('authentication', `${site ?? remote} needs you to sign in.`, why, [terminal(`${did.noun} in Terminal`), retry]);
  }
  if (/Repository not found|remote: Not Found|repository '[^']+' not found|does not appear to be a git repository|The requested URL returned error: 404|project you were looking for could not be found/i.test(err))
    return failure('remote-not-found', 'The remote repository was not found.',
      `${/'([^']+)'/.exec(err)?.[1] ?? remote} does not exist, or this account cannot see it. Private repositories answer the same way to someone not signed in.`,
      [terminal(`${did.noun} in Terminal`), retry]);
  if (/Could not read from remote repository/i.test(err)) return failure('remote-not-found', `Could not read from ${remote}.`,
    'Either the repository does not exist there or this account has no access to it.', [terminal(`${did.noun} in Terminal`), retry]);

  // Programs Git runs for file contents.
  if (/git-lfs.*(?:not found|not a git command)|'lfs' is not a git command|git-lfs: command not found/i.test(all)) return failure('lfs',
    'This repository stores large files with Git LFS, which is not installed.', firstLine(err), [{ label: 'Get Git LFS', url: 'https://git-lfs.com' }]);
  if (/smudge filter lfs failed|LFS: |batch response:|lfs-/i.test(err)) return failure('lfs', 'Git LFS could not transfer the large files.', lines(err, /LFS|lfs|batch/, 3), [retry]);
  const filter = /external filter '([^']+)' failed|(?:clean|smudge) filter '?([^' ]+)'? failed/i.exec(err);
  if (filter) return failure('filter', `The file filter ${filter[1] ?? filter[2]} failed.`, firstLine(err), [retry]);
  if (/in submodule path|Submodule '[^']+' (?:could not|cannot)|Unable to (?:checkout|fetch) '[^']*' in submodule/i.test(err))
    return failure('submodule', 'A submodule could not be updated.', lines(err, /submodule/i, 3), [retry]);

  // The view acted on a list that had changed underneath it.
  if (/pathspec '[^']*' did not match any file/i.test(err)) return result('stale-list', 'info',
    'The list of changes was out of date. It has been refreshed.', undefined, []);
  const ignored = filesAfter(err, /The following paths are ignored by one of your \.gitignore files:/);
  if (ignored.length) return failure('ignored-path', `${plural(ignored.length, 'file')} cannot be staged: a .gitignore rule excludes ${ignored.length === 1 ? 'it' : 'them'}.`, fileList(ignored));
  if (/Permission denied|insufficient permission|Operation not permitted|Read-only file system/i.test(err))
    return failure('permission', 'Git could not write to the repository folder.', firstLine(err), [retry]);
  if (/^(?:error|fatal): unknown (?:option|switch)|is not a git command|^usage: git /im.test(err)) return failure('unsupported',
    'The installed Git is too old for this action.', `${firstLine(err)}\nSetdown needs Git 2.27 or newer.`, [{ label: 'Get Git', url: 'https://git-scm.com/downloads' }]);

  // A hook prints whatever it likes and Git adds nothing of its own, so a commit that
  // fails without any message Git is known to write was stopped by one of the hooks.
  const husky = /husky - (\S+) (?:hook|script) (?:exited|failed)/i.exec(err)?.[1];
  const hooks = context.hooks.filter((name) => HOOKS[phase]?.includes(name));
  if (husky || (hooks.length && run.exitCode === 1 && !/^(?:fatal|error): /m.test(without(err, /failed to push some refs/)))) {
    const names = husky ? [husky] : hooks;
    return failure('hook', `The ${names.join(' or ')} hook stopped the ${did.noun.toLowerCase()}.`,
      tail(without(all, /failed to push some refs|^> husky|^husky - /), 12) || 'It printed no reason.', [retry]);
  }

  return failure('unknown', `${did.noun} failed: ${hintLine(run) || `Git gave no reason (exit code ${run.exitCode ?? 'none'}).`}`, undefined, retrying);
}

/** A problem Setdown sees before running anything, so the wording matches Git's own failure. */
export function noUpstream(context: Pick<GitContext, 'branch' | 'remotes' | 'detached'>, verb: string): Omit<GitOutcome, 'request' | 'log'> {
  if (!context.remotes.length) return noRemote(verb);
  return { kind: 'no-upstream', severity: 'info', title: `${context.branch} is not on a remote yet.`,
    detail: 'Publishing creates the branch there and links the two, so later pushes and pulls know where to go.',
    steps: [{ label: 'Publish Branch', request: { operation: 'publish' } }] };
}

export function noRemote(verb: string): Omit<GitOutcome, 'request' | 'log'> {
  return { kind: 'no-remote', severity: 'info', title: `This repository has no remote to ${verb === 'pull' || verb === 'fetch' ? `${verb} from` : `${verb} to`}.`,
    detail: 'Add the address of a repository on a server, such as GitHub, with git remote add origin <address>.',
    steps: [{ label: 'Add in Terminal', terminal: 'git remote add origin ' }] };
}

/** `status` is reading the repository for the list of changes, which no request names. */
export type Phase = 'stage' | 'unstage' | 'discard' | 'commit' | 'fetch' | 'pull' | 'push' | 'publish' | 'continue' | 'skip' | 'abort' | 'identity' | 'trust' | 'status';

function phaseOf(request: GitRequest, context: GitContext): Phase {
  return request.operation === 'sync' ? (context.behind || !context.ahead ? 'pull' : 'push') : request.operation;
}

const ACTIONS: Record<Phase, { noun: string; verb: string }> = {
  stage: { noun: 'Staging', verb: 'stage' }, unstage: { noun: 'Unstaging', verb: 'unstage' },
  discard: { noun: 'Discarding', verb: 'discard' }, commit: { noun: 'Commit', verb: 'commit' },
  fetch: { noun: 'Fetch', verb: 'fetch' }, pull: { noun: 'Pull', verb: 'pull' }, push: { noun: 'Push', verb: 'push' },
  publish: { noun: 'Publish', verb: 'push' }, continue: { noun: 'Continue', verb: 'continue' },
  skip: { noun: 'Skip', verb: 'skip' }, abort: { noun: 'Abort', verb: 'abort' },
  identity: { noun: 'Saving your name and email', verb: 'save' }, trust: { noun: 'Trusting the folder', verb: 'trust' },
  status: { noun: 'Reading the repository', verb: 'read' },
};
/** What a person types to see the same prompt Git could not show inside Setdown. */
const TERMINAL_COMMANDS: Partial<Record<Phase, string>> = { fetch: 'git fetch', pull: 'git pull', push: 'git push', publish: 'git push' };
const HOOKS: Partial<Record<Phase, string[]>> = {
  commit: ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'pre-merge-commit'],
  continue: ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'pre-rebase'], push: ['pre-push'], publish: ['pre-push'],
  pull: ['pre-rebase', 'pre-merge-commit'],
};
const SEQUENCES = { merge: 'A merge', rebase: 'A rebase', 'cherry-pick': 'A cherry-pick', revert: 'A revert', am: 'A patch series', bisect: 'A bisect' };
export const SEQUENCE_NAMES = { merge: 'Merge', rebase: 'Rebase', 'cherry-pick': 'Cherry-pick', revert: 'Revert', am: 'Patches', bisect: 'Bisect' };

function plural(count: number, noun: string): string { return `${count} ${noun}${count === 1 ? '' : 's'}`; }
function short(ref: string): string { return ref.replace(/^refs\/(?:heads|remotes|tags)\//, ''); }
function relativeTo(root: string, file: string): string {
  return file.startsWith(`${root}/`) || file.startsWith(`${root}\\`) ? file.slice(root.length + 1) : file;
}
function without(text: string, pattern: RegExp): string {
  return text.split('\n').filter((line) => !pattern.test(line)).join('\n');
}
function firstLine(text: string): string {
  return text.split('\n').map((line) => line.trim()).find((line) => line && !line.startsWith('hint:')) ?? '';
}
/** Up to `limit` lines that match, for a detail that quotes the tool's own words. */
function lines(text: string, pattern: RegExp, limit: number): string {
  return text.split('\n').map((line) => line.trim()).filter((line) => line && pattern.test(line)).slice(0, limit).join('\n');
}
function tail(text: string, limit: number): string {
  const kept = text.split('\n').map((line) => line.trimEnd()).filter((line) => line.trim() && !line.startsWith('hint:'));
  return (kept.length > limit ? ['…', ...kept.slice(-limit)] : kept).join('\n');
}
/** The lines a server sent back, without Git's `remote:` prefix and its padding. */
function remoteSaid(text: string): string {
  return text.split('\n').filter((line) => /^remote: /.test(line)).map((line) => line.slice(8).trim())
    .filter((line) => line && !/^-+$/.test(line)).slice(0, 8).join('\n');
}
/** Git lists the files a message is about as tab-indented lines after its heading. */
function filesAfter(text: string, heading: RegExp): string[] {
  const all = text.split('\n'), start = all.findIndex((line) => heading.test(line));
  if (start < 0) return [];
  const files: string[] = [];
  for (const line of all.slice(start + 1)) {
    if (/^\t/.test(line)) files.push(line.trim()); else if (/^[\w./-]+$/.test(line.trim()) && !/^(?:Aborting|Please)/.test(line)) files.push(line.trim()); else break;
  }
  return files;
}
function conflictPaths(stdout: string): string[] {
  const paths = new Set<string>();
  for (const line of stdout.split('\n')) {
    const match = /^CONFLICT \([^)]*\): (?:Merge conflict in (.+)|(\S+) deleted in .+|(.+?) (?:renamed|added|modified) .*)$/.exec(line);
    if (match) paths.add((match[1] ?? match[2] ?? match[3]).trim());
  }
  return [...paths];
}
function fileList(files: readonly string[], limit = 6): string {
  return files.length > limit ? `${files.slice(0, limit).join('\n')}\nand ${files.length - limit} more` : files.join('\n');
}

/**
 * VS Code's fallback for an unclassified failure (commands.ts, `createCommand`): the first line of
 * stderr without its `error:` prefix and without husky's banner, or the last line of stdout.
 * `fatal:` is preferred here because Git puts the reason there when it prints both.
 */
function hintLine(run: GitRun): string {
  const kept = cleanProgress(run.stderr).split('\n').map((line) => line.trim())
    .filter((line) => line && !/^hint:|^> husky|^husky - /.test(line));
  const chosen = kept.find((line) => /^fatal: /.test(line)) ?? kept.find((line) => /^error: /.test(line)) ?? kept[0]
    ?? run.stdout.split('\n').map((line) => line.trim()).filter(Boolean).at(-1) ?? '';
  return chosen.replace(/^(?:fatal|error): /, '');
}
