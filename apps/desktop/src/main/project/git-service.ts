import { GitPreferences } from './git-preferences';
import { gitSettings, type GitSettings } from '../../core/project/git-settings';
import { discoverRepositories, submodulePaths } from './engines/git-repositories';
import { gitChangeGroups } from '../../core/project/git-change-groups';
import { gitFileDecorations } from '../../core/project/git-file-decorations';
import { isInside } from '../documents/file-system';
import { GitMetadataWatcher } from './engines/git-metadata-watcher';
import path from 'node:path';
import { shell } from 'electron';
import type {
  GitChange,
  GitDiff,
  GitDiffHunk,
  GitProblem,
  GitRemoteAction,
  GitSnapshot,
} from '../../protocol/desktop-api';
import type { WindowState } from '../windows/window-state';
import { GitCli, gitRunOf, runGitProcess } from './engines/git-cli';
import { gitHooks, hasConflictMarkers, readGitState, type GitState } from './engines/git-state';
import { describeGitFailure, noRemote, noUpstream, SEQUENCE_NAMES, type Phase } from '../../core/project/git-failure';
import { describeGitSuccess } from '../../core/project/git-success';
import { gitRunLog, type GitContext, type GitOutcome, type GitRequest, type GitRun } from '../../core/project/git-outcome';
import { ProjectPaths } from './project-paths';
import { comparedDocumentKind, fileNotes, gitComparedFile, gitComparedText, readPastStrict, workingComparedFile, workingComparedText } from './git-compare';
import { isImageDocument } from '../../core/document/document-profile';
import { readGitImage, readWorkingImage } from './git-image';
import { promises as fs } from 'node:fs';

const CONFLICTS = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);
const EMPTY: GitSnapshot = {
  repository: false,
  branch: '',
  upstream: '',
  ahead: 0,
  behind: 0,
  changes: [],
  pendingChanges: 0,
};

type ParsedStatus = Omit<GitSnapshot, 'repository'>;

/** Turns unified patch runs into exact changed line ranges, excluding context lines. */
export function parseGitDiffHunks(patch: string): GitDiffHunk[] {
  const hunks: GitDiffHunk[] = [];
  let oldLine = 0;
  let newLine = 0;
  let active: GitDiffHunk | null = null;
  let inHunk = false;
  const flush = () => {
    if (active && (active.oldLines > 0 || active.newLines > 0)) hunks.push(active);
    active = null;
  };
  for (const line of patch.split(/\r?\n/)) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (header) {
      flush();
      inHunk = true;
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      continue;
    }
    if (line.startsWith('diff --git ')) { flush(); inHunk = false; }
    if (!inHunk) continue;
    if (line.startsWith('-')) {
      active ??= { oldStart: oldLine, oldLines: 0, newStart: newLine, newLines: 0 };
      active.oldLines += 1;
      oldLine += 1;
    } else if (line.startsWith('+')) {
      active ??= { oldStart: oldLine, oldLines: 0, newStart: newLine, newLines: 0 };
      active.newLines += 1;
      newLine += 1;
    } else if (line.startsWith(' ')) {
      flush();
      oldLine += 1;
      newLine += 1;
    }
  }
  flush();
  return hunks;
}

/** Parses Git's stable porcelain-v2 NUL protocol; filenames are never guessed or unquoted. */
export function parseGitStatus(output: string): ParsedStatus {
  const parsed: ParsedStatus = { branch: 'HEAD', upstream: '', ahead: 0, behind: 0, changes: [] };
  const records = output.split('\0');
  let compared = false;
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (record.startsWith('# branch.head ')) {
      parsed.branch = record.slice(14) || 'HEAD';
      if (parsed.branch === '(detached)') parsed.detached = true;
    } else if (record === '# branch.oid (initial)') parsed.unborn = true;
    else if (record.startsWith('# branch.oid ')) parsed.head = record.slice(13, 20);
    else if (record.startsWith('# branch.upstream ')) parsed.upstream = record.slice(18);
    else if (record.startsWith('# branch.ab ')) {
      const match = /^# branch\.ab \+(\d+) -(\d+)$/.exec(record);
      parsed.ahead = Number(match?.[1] ?? 0);
      parsed.behind = Number(match?.[2] ?? 0);
      compared = true;
    } else if (record.startsWith('? ')) {
      if (record.endsWith('/')) continue;
      parsed.changes.push(change('??', record.slice(2)));
    } else {
      const ordinary = /^1 (\S{2}) \S+ \S+ \S+ \S+ \S+ \S+ ([\s\S]*)$/.exec(record);
      const renamed = /^2 (\S{2}) \S+ \S+ \S+ \S+ \S+ \S+ \S+ ([\s\S]*)$/.exec(record);
      const unmerged = /^u (\S{2}) \S+ \S+ \S+ \S+ \S+ \S+ \S+ \S+ ([\s\S]*)$/.exec(record);
      const match = ordinary ?? renamed ?? unmerged;
      if (match) parsed.changes.push({ ...change(match[1], match[2]),
        ...(renamed ? { previousPath: records[index + 1] } : {}) });
      if (renamed) index += 1;
    }
  }
  // Git names the upstream but cannot compare with it: its branch was deleted on the remote.
  if (parsed.upstream && !compared) parsed.upstreamGone = true;
  return parsed;
}

function change(rawCode: string, changePath: string): GitChange {
  const code = rawCode.replaceAll('.', ' ');
  const indexStatus = code[0] ?? ' ';
  const workingTreeStatus = code[1] ?? ' ';
  const untracked = code === '??';
  const conflict = CONFLICTS.has(code);
  return {
    path: changePath,
    filePath: '',
    status: conflict ? '!' : untracked ? 'U'
      : workingTreeStatus !== ' ' ? workingTreeStatus : indexStatus.trim() || '?',
    indexStatus,
    workingTreeStatus,
    staged: !untracked && 'MADRC'.includes(indexStatus),
    unstaged: untracked || workingTreeStatus !== ' ',
    conflict,
  };
}

export class GitService {
  private readonly discoveries = new Map<string, { time: number; task: ReturnType<typeof discoverRepositories> }>();
  readonly watcher = new GitMetadataWatcher();
  private readonly mutations = new Map<string, Promise<unknown>>();
  private readonly running = new Map<number, AbortController>();
  /** How often an action waits for another Git process to let go of the repository before giving up. */
  lockRetries = 10;
  private readonly preferences: GitPreferences;
  private readonly repositories = new Map<string, Promise<GitCli | null>>();

  constructor(
    private readonly paths: ProjectPaths,
    private readonly trash: (filePath: string) => Promise<void> = (filePath) => shell.trashItem(filePath),
    preferencesFile?: () => string | null,
  ) { this.preferences = new GitPreferences(preferencesFile); }

  async status(state: WindowState, observe = true): Promise<GitSnapshot> {
    const explorerRoot = this.paths.root(state);
    const preferences = await this.preferences.get(explorerRoot), settings = preferences.settings;
    const discovery = await this.discover(explorerRoot, settings);
    if (preferences.parent === discovery.parent && discovery.parent) discovery.roots = [discovery.parent, ...discovery.roots];
    if (state.projectRoot !== explorerRoot) return { ...EMPTY, changes: [] };
    state.gitRepositories = discovery.roots;
    const visibleRoots = discovery.roots.filter(root => !preferences.hidden.includes(root));
    const selected = state.gitRoot && visibleRoots.includes(state.gitRoot) ? state.gitRoot : visibleRoots[0];
    state.gitRoot = selected ?? null;
    const errors: NonNullable<GitSnapshot['errors']> = [...discovery.errors], repositories: GitCli[] = [];
    const results = new Map<string, ParsedStatus>(), submodules = new Map<string, string[]>();
    let selectedState: GitState | undefined;
    // A failed repository never discards successful snapshots or their counts.
    // Read the list and badge from the same bounded batch, including after edits.
    for (let offset = 0; offset < visibleRoots.length; offset += 4) {
      await Promise.all(visibleRoots.slice(offset, offset + 4).map(async root => {
        try {
          const repository = await this.repository(root);
          if (!repository) throw Error('Repository is no longer available.');
          repositories.push(repository);
          const [status, modules, repositoryState] = await Promise.all([this.readStatus(repository, settings), this.submodules(root),
            root === selected ? readGitState(repository) : undefined]);
          results.set(root, status); submodules.set(root, modules);
          if (repositoryState) selectedState = repositoryState;
        } catch (error) {
          errors.push({ root, command: 'git status --porcelain=v2 -z --branch --ahead-behind', message: String(error), problem: gitProblem(gitRunOf(error), root) });
        }
      }));
    }
    if (state.projectRoot !== explorerRoot) return { ...EMPTY, changes: [] };
    if (observe) {
      if (repositories.length) void this.watcher.watch(state, repositories[0], repositories.slice(1));
      else this.watcher.unwatch(state.webContentsId);
    }
    const counted = settings.scmCountBadge === 'focused' ? (selected ? [selected] : []) : visibleRoots;
    const pendingChanges = settings.scmCountBadge === 'off' ? 0 : counted.reduce((sum, root) => sum + gitChangeGroups(results.get(root)?.changes, settings).badge, 0);
    const parsed = selected ? results.get(selected) : undefined;
    return {
      ...EMPTY, ...parsed, ...(parsed ? selectedState : undefined), repository: discovery.roots.length > 0, root: selected,
      roots: discovery.roots, visibleRoots, settings, parentRepository: discovery.parent,
      discoveryLimited: discovery.limited, selectedError: !!selected && !parsed,
      // Discovery can meet the same unreadable folder twice, as the open folder and as a repository in it.
      errors: errors.filter((error, index) => errors.findIndex(other => other.root === error.root && other.message === error.message) === index)
        .map(error => error.problem ? error
          : { ...error, problem: gitProblem({ args: [], stdout: '', stderr: error.message, exitCode: null, durationMs: 0 }, error.root) }),
      countIncomplete: settings.scmCountBadge !== 'off' && settings.countBadge !== 'off'
        && ((settings.scmCountBadge === 'all' && discovery.errors.length > 0)
          || errors.some(error => counted.includes(error.root)) || counted.some(root => results.get(root)?.statusLimited)),
      pendingChanges,
      decorations: visibleRoots.flatMap(root => [...gitFileDecorations(results.get(root)?.changes ?? [], submodules.get(root))]
        .map(([relative, decoration]) => ({ ...decoration, path: path.join(root, relative) }))),
      changes: (parsed?.changes ?? []).map(change => ({ ...change, filePath: path.join(selected!, change.path) })),
    };
  }

  /** Declared submodule directories of one repository for its Explorer
   * decorations, read with every status like VS Code's Repository.submodules.
   * An unreadable .gitmodules costs only these colors, never the status;
   * discovery reports that failure when submodule detection is on. */
  private async submodules(root: string): Promise<string[]> {
    const declared = await submodulePaths(root).catch(() => []);
    return declared.map(value => path.resolve(root, value))
      .filter(candidate => candidate !== root && isInside(root, candidate))
      .map(candidate => path.relative(root, candidate).split(path.sep).join('/'));
  }

  /** Like GitIgnoreDecorationProvider: batch only requested tree entries per
   * repository, and let Git handle nested/global ignores, negation and the index. */
  async ignoredPaths(state: WindowState, candidates: string[]): Promise<string[]> {
    const explorerRoot = this.paths.root(state);
    if (!Array.isArray(candidates) || candidates.length > 10_000) throw Error('Too many Explorer paths.');
    const paths = [...new Set(candidates.map(candidate => this.paths.entry(state, candidate)))];
    const preferences = await this.preferences.get(explorerRoot);
    const discovery = await this.discover(explorerRoot, preferences.settings);
    const roots = [...discovery.roots, ...(discovery.parent && preferences.parent === discovery.parent ? [discovery.parent] : [])]
      .sort((a, b) => b.length - a.length);
    const batches = new Map<string, string[]>();
    for (const candidate of paths) {
      const root = roots.find(root => isInside(root, candidate));
      // Do not let a hidden child repository inherit a parent's ignore rules.
      if (!root || preferences.hidden.includes(root)) continue;
      const batch = batches.get(root) ?? []; batch.push(candidate); batches.set(root, batch);
    }
    const ignored: string[] = [];
    const entries = [...batches];
    for (let offset = 0; offset < entries.length; offset += 4) {
      await Promise.all(entries.slice(offset, offset + 4).map(async ([root, paths]) => {
        const repository = await this.repository(root);
        if (repository) ignored.push(...await repository.checkIgnore(paths));
      }));
    }
    return state.projectRoot === explorerRoot ? ignored : [];
  }

  private async readStatus(repository: GitCli, settings: GitSettings): Promise<ParsedStatus> {
    const parsed = parseGitStatus(await repository.run([
      '--no-optional-locks', 'status', '--porcelain=v2', '-z', '--branch', '--ahead-behind',
      `--untracked-files=${settings.untrackedChanges === 'hidden' ? 'no' : 'all'}`,
      `--find-renames=${settings.similarityThreshold}%`,
      ...(settings.ignoreSubmodules ? ['--ignore-submodules=all'] : []), '--', '.',
    ]));
    const limit = settings.statusLimit;
    if (parsed.changes.length > limit) { parsed.statusLimited = true; parsed.changes = parsed.changes.slice(0, limit); }
    return parsed;
  }

  async configure(state: WindowState, update: { settings?: Partial<GitSettings>; visibleRoots?: string[] }): Promise<GitSnapshot> {
    const root = this.paths.root(state), preferences = await this.preferences.get(root);
    const settings = gitSettings({ ...preferences.settings, ...update.settings });
    if (update.settings) {
      const changed = Object.fromEntries(Object.keys(update.settings).filter(key => key in settings)
        .map(key => [key, settings[key as keyof GitSettings]]));
      await this.preferences.set(root, { settings: { ...preferences.overrides, ...changed } });
    }
    if (update.visibleRoots) {
      const discovery = await this.discover(root, settings);
      await this.preferences.set(root, { hidden: discovery.roots.filter(candidate => !update.visibleRoots!.includes(candidate)) });
    }
    this.discoveries.clear();
    return this.status(state);
  }

  async initialize(state: WindowState): Promise<GitSnapshot> {
    const root = this.paths.root(state);
    await GitCli.run(root, ['init']);
    this.repositories.delete(root); this.discoveries.clear();
    return this.status(state);
  }

  async diff(state: WindowState, candidate: string, staged: boolean): Promise<GitDiff> {
    const preferences = await this.preferences.get(this.paths.root(state));
    const discovery = await this.discover(this.paths.root(state), preferences.settings);
    const roots = [...discovery.roots, ...(preferences.parent === discovery.parent && discovery.parent ? [discovery.parent] : [])];
    if (!path.isAbsolute(candidate) || !roots.some(root => isInside(root, candidate))) throw Error('The path is outside the open repositories.');
    // Deleted files can have deleted parents too. Resolve against discovered
    // repositories instead of using a possibly nonexistent directory as cwd.
    const root = roots.filter(root => isInside(root, candidate)).sort((a, b) => b.length - a.length)[0];
    const repository = await this.repository(root);
    if (!repository || !roots.includes(root)) throw new Error('The file is not in an open Git repository.');
    const filePath = this.paths.entry({ ...state, projectRoot: root }, candidate);
    const relative = path.relative(root, filePath);
    const repositoryRelative = path.relative(repository.repositoryRoot, filePath).split(path.sep).join('/');
    const change = (await this.status({ ...state, gitRoot: root }, false)).changes.find((item) => item.filePath === filePath);
    if (change?.conflict) staged = false;
    const originalPath = change?.previousPath === undefined ? repositoryRelative
      : path.relative(repository.repositoryRoot, path.resolve(root, change.previousPath)).split(path.sep).join('/');
    if (isImageDocument(filePath)) {
      const original = await readGitImage(repository, staged ? `HEAD:${originalPath}`
        : change?.indexStatus === '?' ? undefined : `${change?.conflict ? ':2:' : ':'}${repositoryRelative}`, filePath);
      const modified = staged ? await readGitImage(repository, `:${repositoryRelative}`, filePath) : await readWorkingImage(filePath);
      const conflict = change?.conflict ? {
        base: await readGitImage(repository, `:1:${repositoryRelative}`, filePath), ours: original,
        theirs: await readGitImage(repository, `:3:${repositoryRelative}`, filePath),
      } : undefined;
      return { path: relative, filePath, staged, readOnly: true, patch: '', hunks: [],
        originalText: null, modifiedText: null,
        originalLabel: conflict ? 'OURS (unresolved conflict)' : staged ? 'HEAD' : change?.indexStatus === '?' ? 'EMPTY' : 'INDEX',
        modifiedLabel: staged ? 'INDEX' : 'WORKTREE',
        ...(conflict ? { conflict: { base: null, ours: null, theirs: null } } : {}),
        images: { original, modified, ...(conflict ? { conflict } : {}) } };
    }
    const labels = {
      originalLabel: change?.conflict ? 'OURS (unresolved conflict)' : staged ? 'HEAD' : change?.indexStatus === '?' ? 'EMPTY' : 'INDEX',
      modifiedLabel: staged ? 'INDEX' : 'WORKTREE',
    };
    const former = staged ? `HEAD:${originalPath}` : change?.indexStatus === '?' ? undefined : `${change?.conflict ? ':2:' : ':'}${repositoryRelative}`;
    const kind = comparedDocumentKind(filePath);
    if (kind) {
      // Both versions for Setdown's own reader of this type, as images are compared.
      const original = await gitComparedFile(repository, former);
      const modified = staged ? await gitComparedFile(repository, `:${repositoryRelative}`) : await workingComparedFile(filePath);
      return { path: relative, filePath, staged: Boolean(staged), readOnly: true, patch: '', hunks: [],
        originalText: null, modifiedText: null, ...labels, documents: { kind, original, modified }, sides: fileNotes(original, modified) };
    }
    const original = await gitComparedText(repository, former, filePath);
    const modified = staged ? await gitComparedText(repository, `:${repositoryRelative}`, filePath) : await workingComparedText(filePath);
    let patch: string;
    if (!staged && change?.indexStatus === '?' && change.workingTreeStatus === '?') {
      const text = modified.text;
      if (text === null) patch = 'Binary or unreadable file.';
      else {
        const lines = text.split(/\r\n|\r|\n/);
        patch = `--- /dev/null\n+++ b/${relative}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join('\n')}`;
      }
    } else {
      patch = await this.run(root, ['diff', '--no-ext-diff', '--no-color',
        ...(staged ? ['--cached'] : []), '--', relative,
        ...(staged && change?.previousPath ? [change.previousPath] : [])]);
    }
    const originalText = original.text, modifiedText = modified.text;
    return {
      path: relative,
      filePath,
      staged: Boolean(staged),
      // Text read past the strict decoder of editable documents is compared, never edited.
      ...(readPastStrict(original, modified) ? { readOnly: true } : {}),
      patch,
      ...(change?.conflict ? { conflict: {
        base: (await gitComparedText(repository, `:1:${repositoryRelative}`, filePath)).text,
        ours: originalText,
        theirs: (await gitComparedText(repository, `:3:${repositoryRelative}`, filePath)).text,
      } } : {}),
      originalText,
      modifiedText,
      ...labels,
      sides: { original: original.note, modified: modified.note },
      hunks: parseGitDiffHunks(patch),
    };
  }

  stage(state: WindowState, candidates: string[]): Promise<GitSnapshot> {
    return this.operate(state, { operation: 'stage', paths: candidates });
  }

  unstage(state: WindowState, candidates: string[]): Promise<GitSnapshot> {
    return this.operate(state, { operation: 'unstage', paths: candidates });
  }

  discard(state: WindowState, candidates: string[]): Promise<GitSnapshot> {
    return this.operate(state, { operation: 'discard', paths: candidates });
  }

  commit(state: WindowState, message: string): Promise<GitSnapshot> {
    return this.operate(state, { operation: 'commit', message });
  }

  remote(state: WindowState, action: GitRemoteAction): Promise<GitSnapshot> {
    if (!['fetch', 'pull', 'push', 'sync'].includes(action)) throw new Error('Unknown Git remote action.');
    return this.operate(state, { operation: action });
  }

  /**
   * Runs one Source Control action and answers with the status after it. What Git itself refuses
   * is not an exception: it comes back as `outcome`, in plain words, next to that status, because
   * hooks and remote operations can change the repository before they fail.
   */
  async operate(state: WindowState, candidate: GitRequest): Promise<GitSnapshot> {
    const request = gitRequest(candidate);
    if (request.operation === 'trust') return this.trust(state, request.root);
    return this.mutate(state, captured => this.act(captured, request));
  }

  /** Stops the action this window is running. Git ends it as a cancelled command. */
  cancel(state: WindowState): void { this.running.get(state.webContentsId)?.abort(); }

  private async act(state: WindowState, request: GitRequest): Promise<GitSnapshot> {
    const repository = await this.requireRepository(state), root = repository.repositoryRoot;
    // Sentences such as "Pushed 2 commits" need the counts from before the action.
    const before = LIST_ACTIONS.has(request.operation) ? null : await this.status(state, false);
    const controller = new AbortController();
    this.running.set(state.webContentsId, controller);
    const action = new GitAction(repository, controller.signal, this.progress(state, root), this.lockRetries);
    let stop: GitStop | null = null;
    try { await this.perform(action, state, request, gitContext(before, root)); }
    catch (error) { if (error instanceof GitStop) stop = error; else throw error; }
    finally { if (this.running.get(state.webContentsId) === controller) this.running.delete(state.webContentsId); }

    let snapshot: GitSnapshot;
    try { snapshot = await this.status(state, false); }
    catch (error) {
      // The repository can no longer be read at all; the reason the action gave is the useful one.
      if (stop?.run) throw new Error(describeGitFailure(request, stop.run, gitContext(before, root), stop.phase).title);
      throw error;
    }
    const after = gitContext(snapshot, root), was = before ? gitContext(before, root) : after;
    let described: Omit<GitOutcome, 'request' | 'log'> | undefined;
    if (!stop) described = describeGitSuccess(request, action.runs, was, after);
    else if (stop.described) described = stop.described;
    else {
      const [hooks, prefersRebase] = await Promise.all([gitHooks(repository), this.prefersRebase(repository)]);
      // Conflicts and the operation in progress are what the failure left behind, not what was there before.
      described = describeGitFailure(request, stop.run!, { ...was, conflicts: after.conflicts, sequence: after.sequence ?? was.sequence, hooks, prefersRebase }, stop.phase);
      if (request.operation === 'sync' && stop.phase === 'push')
        described = { ...described, detail: ['The pull finished. Your commits are still only on this computer.', described.detail].filter(Boolean).join('\n') };
    }
    return described ? { ...snapshot, outcome: { ...described, request, log: gitRunLog(action.runs) } } : snapshot;
  }

  private async perform(action: GitAction, state: WindowState, request: GitRequest, context: GitContext): Promise<void> {
    const repository = action.repository, root = repository.repositoryRoot;
    const inRoot = { ...state, projectRoot: root };
    switch (request.operation) {
      case 'stage': {
        const selected = this.relativePaths(inRoot, request.paths);
        if (!request.resolved) {
          const unmerged = (await repository.run(['diff', '--name-only', '--diff-filter=U', '-z'])).split('\0').filter(Boolean);
          const chosen = new Set(selected.map(file => file.split(path.sep).join('/')));
          const marked: string[] = [];
          for (const file of unmerged) {
            if ((!selected.length || chosen.has(file)) && await hasConflictMarkers(path.join(root, file))) marked.push(file);
          }
          if (marked.length) throw new GitStop(null, 'stage', {
            kind: 'conflict-markers', severity: 'warning',
            title: `${marked.length === 1 ? marked[0] : `${marked.length} files`} still ${marked.length === 1 ? 'contains' : 'contain'} conflict markers.`,
            detail: [marked.length > 1 ? marked.slice(0, 6).join('\n') : '', 'Staging a conflicted file tells Git the conflict is settled. Nothing was staged.'].filter(Boolean).join('\n'),
            steps: [{ label: 'Stage Anyway', request: { ...request, resolved: true } }],
          });
        }
        // NUL stdin avoids command-line limits and preserves literal filenames.
        if (selected.length) await action.git(['add', '--pathspec-from-file=-', '--pathspec-file-nul'], 'stage', { input: `${selected.join('\0')}\0` });
        else await action.git(['add', '-A', '--', '.'], 'stage');
        return;
      }
      case 'unstage': {
        const selected = this.relativePaths(inRoot, request.paths);
        for (const change of (await this.status(state, false)).changes) {
          if (change.previousPath && selected.includes(change.path)) selected.push(change.previousPath);
        }
        const scope = selected.length ? [...new Set(selected)] : ['.'];
        if (await repository.objectExists('HEAD')) await action.git(['reset', '-q', 'HEAD', '--', ...scope], 'unstage');
        else await action.git(['rm', '-r', '--cached', '--ignore-unmatch', '--', ...scope], 'unstage');
        return;
      }
      case 'discard': {
        const byPath = new Map((await this.status(state, false)).changes.map((change) => [change.filePath, change]));
        const tracked: string[] = [];
        for (const filePath of this.absolutePaths(inRoot, request.paths)) {
          const change = byPath.get(filePath);
          if (!change?.unstaged) continue;
          if (change.indexStatus === '?' && change.workingTreeStatus === '?') await this.trash(filePath);
          else tracked.push(path.relative(root, filePath));
        }
        if (tracked.length) await action.git(['restore', '--worktree', '--', ...tracked], 'discard');
        return;
      }
      case 'commit': {
        const message = request.message.trim();
        if (!message) throw new GitStop(null, 'commit', { kind: 'empty-message', severity: 'warning', title: 'Enter a commit message.', steps: [] });
        // VS Code's git.requireGitUserConfig: never author a commit with an address Git guessed from the host name.
        await action.git(['-c', 'user.useConfigOnly=true', 'commit', '--file=-'], 'commit', { input: message });
        return;
      }
      case 'fetch':
        await action.git(['fetch', '--all', '--prune', '--progress'], 'fetch', { remote: true });
        return;
      case 'pull':
        await action.git(pullArguments(request.mode, request.autostash), 'pull', { remote: true });
        return;
      case 'push': {
        if (!request.toUpstream) { await action.git(['push', '--progress'], 'push', { remote: true }); return; }
        const [remote, ...branch] = context.upstream.split('/');
        if (!remote || !branch.length) throw new GitStop(null, 'push', noUpstream(context, 'push'));
        await action.git(['push', '--progress', remote, `HEAD:refs/heads/${branch.join('/')}`], 'push', { remote: true });
        return;
      }
      case 'publish': {
        if (context.detached) throw new GitStop(null, 'publish', detached('publish'));
        if (!context.remotes.length) throw new GitStop(null, 'publish', noRemote('push'));
        if (context.unborn) throw new GitStop(null, 'publish', { kind: 'unborn', severity: 'info',
          title: 'There is nothing to publish yet: this branch has no commits.', steps: [] });
        const remote = request.remote && context.remotes.includes(request.remote) ? request.remote
          : context.remotes.includes('origin') ? 'origin' : context.remotes[0];
        await action.git(['push', '--progress', '--set-upstream', remote, `refs/heads/${context.branch}:refs/heads/${context.branch}`], 'publish', { remote: true });
        return;
      }
      case 'sync': {
        if (context.detached) throw new GitStop(null, 'push', detached('sync'));
        if (!context.upstream) throw new GitStop(null, 'push', noUpstream(context, 'sync'));
        await action.git(pullArguments('ff', false), 'pull', { remote: true });
        // As VS Code's sync: push only when there is something to send, or when that cannot be told.
        const ahead = await repository.run(['rev-list', '--count', '@{upstream}..HEAD']).then(output => Number(output.trim()), () => Number.NaN);
        if (ahead !== 0) await action.git(['push', '--progress'], 'push', { remote: true });
        return;
      }
      case 'continue':
      case 'skip':
      case 'abort': {
        const kind = context.sequence?.kind;
        const command = kind && SEQUENCE_COMMANDS[kind][request.operation];
        if (!kind || !command) throw new GitStop(null, request.operation, { kind: 'in-progress', severity: 'info',
          title: kind ? `${SEQUENCE_NAMES[kind]} has no step to ${request.operation}.` : 'Nothing is in progress any more.', steps: [] });
        await action.git(command, request.operation);
        return;
      }
      case 'identity': {
        const scope = request.everywhere ? ['--global'] : [];
        await action.git(['config', ...scope, 'user.name', request.name], 'identity');
        await action.git(['config', ...scope, 'user.email', request.email], 'identity');
        return;
      }
      default: throw new Error('Unknown Git action.');
    }
  }

  /**
   * Marks a repository another user owns as safe to read, as VS Code's "Manage Unsafe
   * Repositories" and Zed's "Trust Directory" do. Only a folder Git refuses for that reason right
   * now is accepted, so the call cannot add arbitrary entries to the global configuration.
   */
  private async trust(state: WindowState, candidate: string): Promise<GitSnapshot> {
    const open = this.paths.root(state), root = path.resolve(candidate);
    if (!isInside(open, root) && !isInside(root, open)) throw new Error('Choose a repository of the open folder.');
    const refusal = await GitCli.connect(root).then(() => '', error => String(error));
    if (!/dubious ownership|is owned by someone else/i.test(refusal)) throw new Error('Git already reads this folder.');
    const run = await runGitProcess(open, ['config', '--global', '--add', 'safe.directory', root]);
    this.repositories.delete(root); this.discoveries.clear();
    const snapshot = await this.status(state);
    if (run.exitCode === 0) return snapshot;
    const request: GitRequest = { operation: 'trust', root };
    return { ...snapshot, outcome: { ...describeGitFailure(request, run, gitContext(snapshot, open), 'trust'), request, log: gitRunLog([run]) } };
  }

  private prefersRebase(repository: GitCli): Promise<boolean> {
    return repository.run(['config', '--get', 'pull.rebase']).then(value => !['', 'false', 'no', 'off', '0'].includes(value.trim().toLowerCase()), () => false);
  }

  /** Git's progress meter redraws many times a second; the view needs its latest state a few times a second. */
  private progress(state: WindowState, root: string): (text: string) => void {
    let last = 0, pending: ReturnType<typeof setTimeout> | undefined, latest = '';
    const send = () => {
      pending = undefined; last = Date.now();
      const contents = state.window?.webContents;
      if (contents && !contents.isDestroyed()) contents.send('project:git-progress', { root, text: latest });
    };
    return (text) => {
      latest = text;
      if (pending) return;
      const wait = 120 - (Date.now() - last);
      if (wait <= 0) send(); else pending = setTimeout(send, wait);
    };
  }

  async select(state: WindowState, root: string): Promise<GitSnapshot> {
    const open = this.paths.root(state), preferences = await this.preferences.get(open);
    this.discoveries.clear();
    const discovery = await this.discover(open, preferences.settings);
    if (state.projectRoot !== open || (!discovery.roots.includes(root) && discovery.parent !== root)) throw Error('Choose a repository in the open folder.');
    await this.preferences.set(open, { hidden: preferences.hidden.filter(candidate => candidate !== root),
      ...(root === discovery.parent ? { parent: root } : {}) });
    this.watcher.unwatch(state.webContentsId); state.gitRoot = root;
    return this.status(state);
  }
  private discover(root: string, settings: GitSettings): ReturnType<typeof discoverRepositories> {
    const key = JSON.stringify([root, settings]);
    let entry = this.discoveries.get(key);
    if (!entry || Date.now() - entry.time > 60_000) {
      entry = { time: Date.now(), task: discoverRepositories(root, settings) }; this.discoveries.set(key, entry);
      const task = entry.task;
      void task.then(discovery => {
        if (!discovery.roots.length && this.discoveries.get(key)?.task === task) this.discoveries.delete(key);
      }, () => { if (this.discoveries.get(key)?.task === task) this.discoveries.delete(key); });
    }
    return entry.task.then(async discovery => {
      const candidates = [...new Set([...discovery.roots, ...(discovery.parent ? [discovery.parent] : [])])];
      const missing = (await Promise.all(candidates.map(async candidate => {
        try { await fs.stat(path.join(candidate, '.git')); return null; }
        catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? candidate : null; }
      }))).filter((candidate): candidate is string => candidate !== null);
      if (missing.length) {
        // A removed repository is an ordinary folder, not a failed cached repo.
        // Re-scan so surviving nested repositories and parent policy still apply.
        for (const candidate of missing) this.repositories.delete(candidate);
        this.discoveries.delete(key);
        return discoverRepositories(root, settings);
      }
      return { ...discovery, roots: [...discovery.roots] };
    });
  }

  private async mutate(state: WindowState, action: (state: WindowState) => Promise<GitSnapshot>): Promise<GitSnapshot> {
    const captured = { ...state };
    const root = (await this.requireRepository(captured)).repositoryRoot;
    const task = (this.mutations.get(root) ?? Promise.resolve()).catch(() => {}).then(() => action(captured));
    this.mutations.set(root, task);
    try { return await task; } finally { if (this.mutations.get(root) === task) this.mutations.delete(root); }
  }

  private async requireRepository(state: WindowState): Promise<GitCli> {
    const repository = await this.repository(state.gitRoot ?? this.paths.root(state));
    if (!repository) throw new Error('The open folder is not a Git repository.');
    const open = this.paths.root(state), preferences = await this.preferences.get(open);
    if (repository.repositoryRoot !== open && isInside(repository.repositoryRoot, open) && preferences.parent !== repository.repositoryRoot
      && preferences.settings.openRepositoryInParentFolders !== 'always') throw Error('Open the parent repository before changing it.');
    return repository;
  }

  private absolutePaths(state: WindowState, candidates: string[]): string[] {
    return [...new Set((Array.isArray(candidates) ? candidates : [])
      .map((candidate) => this.paths.entry(state, String(candidate))))];
  }

  private relativePaths(state: WindowState, candidates: string[]): string[] {
    return this.absolutePaths(state, candidates).map((candidate) => path.relative(this.paths.root(state), candidate));
  }

  private repository(root: string): Promise<GitCli | null> {
    const cached = this.repositories.get(root);
    if (cached) return cached;
    const repository = GitCli.connect(root).then(value => {
      if (!value && this.repositories.get(root) === repository) this.repositories.delete(root);
      return value;
    }).catch(error => { this.repositories.delete(root); throw error; });
    this.repositories.set(root, repository);
    return repository;
  }

  private async run(root: string, args: string[], timeout?: number): Promise<string> {
    const repository = await this.repository(root);
    if (!repository) throw new Error('The open folder is not a Git repository.');
    return repository.run(args, timeout);
  }
}

/** Said before Git is asked, in the words `describeGitFailure` uses for Git's own refusal. */
function detached(verb: string): Omit<GitOutcome, 'request' | 'log'> {
  return { kind: 'detached', severity: 'error', title: `HEAD is detached, so there is no branch to ${verb}.`,
    detail: 'Commits made here belong to no branch. Create one from this commit with git switch -c <name> to keep and push them.',
    steps: [{ label: 'Open Terminal', terminal: '' }] };
}

/** Actions on the list of changes. They need no picture of the branch beforehand. */
const LIST_ACTIONS = new Set<GitRequest['operation']>(['stage', 'unstage', 'discard', 'identity']);

type SequenceKind = NonNullable<GitContext['sequence']>['kind'];
/** How each unfinished operation is continued, skipped past or abandoned. Editors are answered by GIT_EDITOR=true. */
const SEQUENCE_COMMANDS: Record<SequenceKind, Partial<Record<'continue' | 'skip' | 'abort', string[]>>> = {
  merge: { continue: ['-c', 'user.useConfigOnly=true', 'commit', '--no-edit'], abort: ['merge', '--abort'] },
  rebase: { continue: ['-c', 'user.useConfigOnly=true', 'rebase', '--continue'], skip: ['rebase', '--skip'], abort: ['rebase', '--abort'] },
  'cherry-pick': { continue: ['-c', 'user.useConfigOnly=true', 'cherry-pick', '--continue'], skip: ['cherry-pick', '--skip'], abort: ['cherry-pick', '--abort'] },
  revert: { continue: ['-c', 'user.useConfigOnly=true', 'revert', '--continue'], skip: ['revert', '--skip'], abort: ['revert', '--abort'] },
  am: { continue: ['am', '--continue'], skip: ['am', '--skip'], abort: ['am', '--abort'] },
  bisect: { abort: ['bisect', 'reset'] },
};

/**
 * Setdown's own pull only fast-forwards, so it never rewrites or merges without being asked.
 * `--ff` and `--rebase` are explicit so that a `pull.ff=only` in the user's configuration does
 * not turn the merge or rebase they chose back into the fast-forward that just failed.
 */
function pullArguments(mode: 'ff' | 'merge' | 'rebase' = 'ff', autostash = false): string[] {
  return ['pull', '--progress',
    ...(mode === 'merge' ? ['--no-rebase', '--ff', '--no-edit'] : mode === 'rebase' ? ['--rebase'] : ['--ff-only']),
    ...(autostash ? ['--autostash'] : [])];
}

function gitContext(snapshot: GitSnapshot | null, root: string): GitContext {
  return {
    branch: snapshot?.sequence?.branch ?? snapshot?.branch ?? '', upstream: snapshot?.upstream ?? '',
    remotes: snapshot?.remotes ?? [], detached: !!snapshot?.detached && !snapshot.sequence?.branch, unborn: !!snapshot?.unborn,
    ahead: snapshot?.ahead ?? 0, behind: snapshot?.behind ?? 0, sequence: snapshot?.sequence,
    conflicts: snapshot?.changes.filter(change => change.conflict).length ?? 0, hooks: [], prefersRebase: false, root,
  };
}

/** Why a repository could not be read, for the list of repositories that failed. */
function gitProblem(run: GitRun, root: string): GitProblem {
  const { kind, title, detail, steps } = describeGitFailure({ operation: 'fetch' }, run, gitContext(null, root), 'status');
  // Reading is retried by refreshing; only steps that change something belong here.
  return { kind, title, ...(detail ? { detail } : {}), steps: steps.filter(step => !('request' in step) || step.request.operation === 'trust') };
}

/** Checks the shape of a request that crossed the process boundary. Paths are checked where they are resolved. */
function gitRequest(value: GitRequest): GitRequest {
  const text = (candidate: unknown, limit: number) => {
    if (typeof candidate !== 'string' || candidate.length > limit || candidate.includes('\0')) throw new Error('Invalid Git request.');
    return candidate;
  };
  const paths = (candidate: unknown) => {
    if (!Array.isArray(candidate) || candidate.length > 100_000) throw new Error('Invalid Git request.');
    return candidate.map(item => text(item, 32_768));
  };
  switch (value?.operation) {
    case 'stage': return { operation: 'stage', paths: paths(value.paths), ...(value.resolved === true ? { resolved: true } : {}) };
    case 'unstage': case 'discard': return { operation: value.operation, paths: paths(value.paths) };
    case 'commit': return { operation: 'commit', message: text(value.message, 1_000_000) };
    case 'fetch': case 'sync': case 'continue': case 'skip': case 'abort': return { operation: value.operation };
    case 'pull': return { operation: 'pull', ...(value.mode === 'merge' || value.mode === 'rebase' ? { mode: value.mode } : {}),
      ...(value.autostash === true ? { autostash: true } : {}) };
    case 'push': return { operation: 'push', ...(value.toUpstream === true ? { toUpstream: true } : {}) };
    case 'publish': return { operation: 'publish', ...(value.remote === undefined ? {} : { remote: text(value.remote, 255) }) };
    case 'identity': {
      const name = text(value.name, 255).trim(), email = text(value.email, 255).trim();
      if (!name || !email || /[<>\n\r]/.test(name + email)) throw new Error('Enter a name and an email address without angle brackets.');
      return { operation: 'identity', name, email, everywhere: value.everywhere !== false };
    }
    case 'trust': return { operation: 'trust', root: text(value.root, 32_768) };
    default: throw new Error('Unknown Git action.');
  }
}

/** Git refused, or Setdown stopped before asking it. Carries the whole run instead of one line of it. */
class GitStop extends Error {
  constructor(readonly run: GitRun | null, readonly phase: Phase, readonly described?: Omit<GitOutcome, 'request' | 'log'>) { super(described?.title ?? 'Git stopped.'); }
}

/** The commands of one action, in order, with what each printed. */
class GitAction {
  readonly runs: GitRun[] = [];
  constructor(readonly repository: GitCli, private readonly signal: AbortSignal, private readonly report: (text: string) => void,
    private readonly lockRetries = 10) {}

  /**
   * Runs one command of the action; anything but success stops the action. A repository another
   * Git process holds is retried as VS Code does (Repository.retryRun in extensions/git/src/
   * repository.ts): up to ten more times, waiting attempt² × 50 ms, about 19 seconds in all.
   * Fetch and pull also retry a remote-tracking branch that could not be locked.
   */
  async git(args: string[], phase: Phase, options: { input?: string; remote?: boolean } = {}): Promise<GitRun> {
    for (let attempt = 1; ; attempt += 1) {
      const run = await this.repository.execute(args, { input: options.input, signal: this.signal,
        ...(options.remote ? { progress: this.report } : {}) });
      const locked = /Another git process seems to be running in this repository|If no other git process is currently running/.test(run.stderr)
        || (!!options.remote && /cannot lock ref|unable to update local ref/i.test(run.stderr) && !/exists; cannot create/.test(run.stderr));
      if (run.exitCode !== 0 && locked && attempt <= this.lockRetries && !this.signal.aborted) {
        this.report('Waiting for another Git process to finish…');
        await new Promise<void>(resolve => {
          const timer = setTimeout(done, attempt * attempt * 50), signal = this.signal;
          function done() { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); }
          signal.addEventListener('abort', done, { once: true });
        });
        if (this.signal.aborted) { this.runs.push({ ...run, cancelled: true, exitCode: null }); throw new GitStop({ ...run, cancelled: true, exitCode: null }, phase); }
        continue;
      }
      this.runs.push(run);
      if (run.exitCode !== 0) throw new GitStop(run, phase);
      return run;
    }
  }
}

