<script lang="ts">
  import { tick } from 'svelte';
  import type { AppActions } from '../../ports/ui-actions';
  import type { GitRequest, GitStep } from '../../../protocol/desktop-api';
  import { SEQUENCE_NAMES } from '../../../core/project/git-failure';
  import { gitBranchNote, gitMessagePlaceholder, gitPrimaryAction, gitRemoteAction, gitSequenceSummary } from '../../../core/project/git-view';
  import { project } from '../project-state.svelte';
  import NativeOverlay from '../../shell/NativeOverlay.svelte';
  import { confirmationFocus } from '../../shell/confirmation-focus';
  import SideViewMenu from '../SideViewMenu.svelte';
  import GitHistoryPane from './GitHistoryPane.svelte';
  import ChangeGroup from './ChangeGroup.svelte';
  import GitIdentityForm from './GitIdentityForm.svelte';
  import GitNoticeCard from './GitNoticeCard.svelte';
  import { gitChangeGroups } from './git-change-groups';
  import { repositoryView } from './git-repository-view';

  let { actions }: { actions: AppActions } = $props();
  let groups = $derived(gitChangeGroups(project.git?.changes, project.git?.settings));
  let conflicts = $derived(groups.conflicts);
  let staged = $derived(groups.staged);
  let changed = $derived(groups.changed);
  const groupExpanded = (title: string) => !project.collapsedGitGroups.includes(title);

  // What the repository is ready for decides the branch row, the banner and the one button under the message.
  let view = $derived(project.git?.repository ? repositoryView(project.git) : null);
  let primary = $derived(view ? gitPrimaryAction(view, project.commitMessage) : null);
  let exchange = $derived(view ? gitRemoteAction(view) : undefined);
  let note = $derived(view ? gitBranchNote(view) : undefined);
  let sequence = $derived(project.git?.sequence);
  let summary = $derived(sequence ? gitSequenceSummary(sequence, conflicts.length) : null);
  // A rebase and a series of picks keep the messages of their commits; only a merge and an ordinary commit take one here.
  let takesMessage = $derived(!sequence || sequence.kind === 'merge' || sequence.kind === 'bisect');
  let busy = $derived(project.gitBusy);
  let repository = $derived(!!project.git?.repository);
  const modifier = /Mac|iPhone|iPad/.test(navigator.platform) ? 'Cmd' : 'Ctrl';

  let discardPaths = $state<string[] | null>(null);
  let discardRoot: string | undefined;
  function requestDiscard(paths: string[]) { discardRoot = project.git?.root; discardPaths = [...paths]; }
  function confirmDiscard() {
    // Svelte state arrays are proxies; IPC requires a plain, cloneable value.
    const paths = discardPaths && [...discardPaths]; discardPaths = null;
    if (paths && discardRoot === project.git?.root) actions.discardProjectGit(paths);
  }

  /** "Stage all" means all that is listed: untracked files the settings hide are not swept in. */
  function run(request: GitRequest): Promise<boolean> {
    if (request.operation !== 'stage' || request.paths.length) return actions.runProjectGit(request);
    const paths = [...changed, ...groups.untracked].map(change => change.filePath);
    return paths.length ? actions.runProjectGit({ ...request, paths }) : Promise.resolve(false);
  }
  function commit(event?: KeyboardEvent) {
    if (event && !(event.key === 'Enter' && (event.ctrlKey || event.metaKey))) return;
    event?.preventDefault();
    if (!busy && primary?.request && ['commit', 'continue'].includes(primary.request.operation)) void run(primary.request);
  }

  // Aborting and skipping throw away work on conflicts, so both ask first.
  let confirming = $state<'abort' | 'skip' | null>(null);
  let sequenceName = $derived(sequence ? SEQUENCE_NAMES[sequence.kind] : '');
  function confirmSequence() {
    const operation = confirming; confirming = null;
    if (operation && project.git?.sequence) void run({ operation });
  }

  // The identity form opens from the notice that asked for it and repeats that action once the values are saved.
  let identityFor = $state<GitRequest | null>(null);
  let identityOpen = $state(false);
  async function saveIdentity(identity: { name: string; email: string; everywhere: boolean }) {
    const repeat = identityFor;
    if (!await run({ operation: 'identity', ...identity })) return;
    identityOpen = false; identityFor = null;
    if (repeat) void run(repeat);
  }

  let pane = $state<HTMLDivElement>();
  async function step(candidate: GitStep) {
    if ('show' in candidate) {
      if (candidate.show === 'identity') {
        const asked = project.gitNotice?.request;
        identityFor = asked && (asked.operation === 'commit' || asked.operation === 'continue') ? asked : null;
        identityOpen = true;
        return;
      }
      if (!groupExpanded('MERGE CHANGES')) actions.toggleProjectGitGroup('MERGE CHANGES');
      await tick();
      // Merge Changes is the first group, so the first listed change is a conflicted file.
      const row = pane?.querySelector<HTMLElement>('.scm-groups .git-change') ?? pane?.querySelector<HTMLElement>('.scm-groups');
      row?.scrollIntoView({ block: 'nearest' });
      row?.querySelector<HTMLElement>('.git-change-open')?.focus({ preventScroll: true });
      return;
    }
    if (!('request' in candidate)) { actions.runProjectGitStep(candidate); return; }
    // Aborting and skipping ask first wherever they are offered.
    const operation = candidate.request.operation;
    if ((operation === 'abort' || operation === 'skip') && project.git?.sequence) confirming = operation; else void run(candidate.request);
  }
  // The answer to an action appears above the list; someone who scrolled down the list still gets to see it.
  $effect(() => {
    if (project.gitNotice?.id === undefined) return;
    void tick().then(() => pane?.querySelector('.git-notice')?.scrollIntoView({ block: 'nearest' }));
  });
  // A status problem's "Open the File" names the file relative to the repository that could not be read.
  const problemStep = (root: string, candidate: GitStep) =>
    step('file' in candidate && !/^(?:[A-Za-z]:[\\/]|\/)/.test(candidate.file) ? { ...candidate, file: `${root}/${candidate.file}` } : candidate);
</script>

<header class="side-view-title">
  <span>SOURCE CONTROL</span>
  <button type="button" title="Refresh Source Control" aria-label="Refresh Source Control"
    aria-busy={project.gitLoading} disabled={!project.folder || project.gitBusy}
    onclick={actions.refreshProjectGit}>
    <svg viewBox="0 0 16 16"><path d="M13 8a5 5 0 1 1-1.46-3.54L13 6M13 2v4H9"/></svg>
  </button>
  <SideViewMenu items={[
    { label: 'Fetch', disabled: !repository || busy, run: () => void run({ operation: 'fetch' }) },
    { label: 'Pull', disabled: !repository || busy, run: () => void run({ operation: 'pull' }) },
    { label: 'Pull (Merge)', disabled: !repository || busy, run: () => void run({ operation: 'pull', mode: 'merge' }) },
    { label: 'Pull (Rebase)', disabled: !repository || busy, run: () => void run({ operation: 'pull', mode: 'rebase' }) },
    { label: 'Push', disabled: !repository || busy, run: () => void run({ operation: 'push' }) },
    { label: 'Publish Branch', disabled: !repository || busy || !!view?.detached, run: () => void run({ operation: 'publish' }) },
    { label: 'Sync Changes', disabled: !repository || busy, run: () => void run({ operation: 'sync' }) },
    { label: 'Set Name and Email…', disabled: !repository || busy, run: () => { identityFor = null; identityOpen = true; } },
  ]} />
</header>

  {#if project.git?.errors?.length}<div class="scm-errors">
    {#each project.git.errors as error (error.root + error.command)}
      <GitNoticeCard {busy} onstep={(candidate) => problemStep(error.root, candidate)} notice={{ severity: 'error',
        title: error.problem?.title ?? `Could not read ${error.root.split(/[\\/]/).at(-1)}`,
        detail: [error.problem?.detail, error.problem?.detail?.includes(error.root) ? '' : error.root].filter(Boolean).join('\n'),
        steps: error.problem?.steps ?? [], log: `$ ${error.command}\n${error.message.replace(/^Error: /, '')}` }} />
    {/each}
  </div>{/if}

{#if !project.folder}
  <div class="side-view-welcome"><p>Open a folder to use source control.</p>
    <button type="button" onclick={actions.chooseProjectFolder}>Open Folder</button></div>
{:else if project.gitLoading && !project.git}
  <p class="side-view-message">Reading repository…</p>
{:else if project.gitError && !project.git}
  <GitNoticeCard onstep={() => actions.refreshProjectGit()} notice={{ severity: 'error', title: 'Could not read the repository status.',
    detail: project.gitError, steps: [{ label: 'Try Again', request: { operation: 'fetch' } }] }} />
{:else if !project.git?.repository && project.git?.parentRepository}
  <div class="side-view-welcome"><p>This folder belongs to a repository in a parent folder.</p>
    <button type="button" title={project.git.parentRepository} onclick={() => actions.selectGitRepository(project.git!.parentRepository!)}>Open Parent Repository</button></div>
{:else if !project.git?.repository && project.git?.errors?.length}
  <p class="side-view-message">Repository discovery could not finish. Resolve the reported error and refresh Source Control.</p>
{:else if !project.git?.repository}
  <div class="scm-empty"><p>The open folder is not a Git repository.</p>
    <button type="button" disabled={project.gitBusy} onclick={actions.initializeProjectGit}>Initialize Repository</button></div>
{:else}
  <div class="scm-split">
  <div class="scm-changes-pane" bind:this={pane}>
  {#if project.gitError}<GitNoticeCard onstep={() => actions.refreshProjectGit()} notice={{ severity: 'warning',
    title: 'The list below may be out of date: the repository could not be read again.', detail: project.gitError,
    steps: [{ label: 'Try Again', request: { operation: 'fetch' } }] }} />{/if}
  <div class="git-branch">
    <svg viewBox="0 0 16 16"><circle cx="4" cy="3" r="1.5"/><circle cx="4" cy="13" r="1.5"/><circle cx="12" cy="5" r="1.5"/><path d="M4 4.5v7M5.5 4c3 0 2 3 5 2.5"/></svg>
    <strong title={project.git.root}>{view?.detached ? (project.git.head ?? 'HEAD') : (view?.branch ?? project.git.branch)}</strong>
    {#if note}<em class="git-branch-note" title={note.title}>{note.text}</em>{/if}
    {#if busy}{#if !project.gitTask}<small role="status">Running…</small>{/if}
    {:else if exchange}<button type="button" class="git-branch-exchange" title={exchange.title} aria-label={exchange.title}
      onclick={() => void run(exchange.request!)}>{exchange.counts ?? '⇡ Publish'}</button>
    {:else if project.git.upstream && !project.git.upstreamGone && !sequence}<button type="button" class="git-branch-exchange is-even"
      title={`Level with ${project.git.upstream} as of the last fetch. Fetch again.`} aria-label={`Fetch from ${project.git.upstream}`}
      onclick={() => void run({ operation: 'fetch' })}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.46-3.54L13 6M13 2v4H9"/></svg></button>{/if}
  </div>
  {#if (project.git.roots?.length ?? 0) > 1}
    <label class="git-branch scm-repository">Repository <select aria-label="Git repository" title={project.git.root} value={project.git.root} disabled={project.gitBusy} onchange={event => actions.selectGitRepository(event.currentTarget.value)}>
      {#each project.git.roots ?? [] as root}<option value={root}>{root}</option>{/each}
    </select></label>
  {/if}
  {#if project.git.statusLimited}<p class="side-view-message">Showing the first {project.git.settings?.statusLimit} changes. The count is incomplete.</p>{/if}
  {#if project.git.settings || project.git.discoveryLimited}<details class="scm-settings"><summary><span class="scm-settings-title">Repositories and Count</span>
    {#if project.git.discoveryLimited}<span class="scm-scan-limit" title="Repository scan limited. Expand for details.">
      <svg viewBox="0 0 16 16" role="img" aria-label="Repository scan limited"><circle cx="8" cy="8" r="5.5"/><path d="M8 7v4M8 4.5v1"/></svg>
    </span>{/if}
  </summary>
    {#if project.git.discoveryLimited}<p class="scm-discovery-detail">Repository discovery reached a configured limit. Open a more specific folder or adjust Git discovery settings to include more repositories.</p>{/if}
    {#if project.git.settings}
    {#each project.git.roots ?? [] as root}<label title={root}><input type="checkbox" checked={project.git.visibleRoots?.includes(root) ?? true}
      onchange={event => actions.configureGit({ visibleRoots: event.currentTarget.checked ? [...(project.git?.visibleRoots ?? []), root] : project.git?.visibleRoots?.filter(value => value !== root) })}/><span>{root}</span></label>{/each}
    <label>Activity badge <select aria-label="Source Control badge scope" value={project.git.settings.scmCountBadge}
      onchange={event => actions.configureGit({ settings: { scmCountBadge: event.currentTarget.value as 'all' | 'focused' | 'off' } })}>
      <option value="all">Visible repositories</option><option value="focused">Focused repository</option><option value="off">Off</option></select></label>
    <label>Count <select aria-label="Git count badge" value={project.git.settings.countBadge}
      onchange={event => actions.configureGit({ settings: { countBadge: event.currentTarget.value as 'all' | 'tracked' | 'off' } })}>
      <option value="all">All changes</option><option value="tracked">Tracked changes</option><option value="off">Off</option></select></label>
    <label>Untracked files <select aria-label="Untracked changes" value={project.git.settings.untrackedChanges}
      onchange={event => actions.configureGit({ settings: { untrackedChanges: event.currentTarget.value as 'mixed' | 'separate' | 'hidden' } })}>
      <option value="mixed">Mixed</option><option value="separate">Separate group</option><option value="hidden">Hidden</option></select></label>
    {/if}
  </details>{/if}
  {#if sequence && summary}<section class="git-sequence" aria-label={summary.title}>
    <strong>{summary.title}</strong>
    <p>{summary.detail}</p>
    <div>
      {#if sequence.kind !== 'merge' && sequence.kind !== 'bisect'}<button type="button" disabled={busy} title="Leave this commit out and go on with the next"
        onclick={() => confirming = 'skip'}>Skip This Commit</button>{/if}
      <button type="button" disabled={busy} title={sequence.kind === 'bisect' ? 'End the search and return to the branch it started from' : 'Return to the state before it started'}
        onclick={() => confirming = 'abort'}>{sequence.kind === 'bisect' ? 'End Bisect' : `Abort ${sequenceName}`}</button>
    </div>
  </section>{/if}
  <div class="scm-commit">
    {#if takesMessage}<textarea rows="2" placeholder={view ? gitMessagePlaceholder(view, modifier) : 'Message'} aria-label="Commit message"
      bind:value={project.commitMessage} onkeydown={commit}></textarea>{/if}
    {#if primary}<button type="button" class="scm-primary" disabled={busy || !primary.request} title={primary.title}
      onclick={() => primary.request && void run(primary.request)}>{project.gitTask?.label ?? primary.label}{#if primary.counts && !busy}<span aria-hidden="true">{primary.counts}</span>{/if}</button>
      {#if primary.reason && !busy}<p class="scm-reason">{primary.reason}{#if primary.remedy}{' '}<button type="button"
        onclick={() => void run(primary.remedy!.request)}>{primary.remedy.label}</button>{/if}</p>{/if}{/if}
    {#if project.gitTask}<div class="git-task" role="status">
      <span class="git-task-meter" aria-hidden="true"></span>
      <span class="git-task-progress">{project.gitTask.progress || 'Waiting for Git…'}</span>
      <button type="button" onclick={actions.cancelProjectGit}>Cancel</button>
    </div>{/if}
  </div>
  {#if identityOpen}<GitIdentityForm {busy} saveLabel={identityFor?.operation === 'commit' ? 'Save and Commit' : identityFor ? 'Save and Continue' : 'Save'}
    onsave={saveIdentity} oncancel={() => { identityOpen = false; identityFor = null; }} />{/if}
  {#if project.gitNotice && !(identityOpen && project.gitNotice.kind === 'identity')}{#key project.gitNotice.id}
    <GitNoticeCard notice={project.gitNotice} {busy} onstep={step} ondismiss={actions.dismissProjectGitNotice}
      expires={(project.gitNotice.kind === 'done' || project.gitNotice.kind === 'cancelled') && !project.gitNotice.steps.length} />
  {/key}{/if}
  <div class="scm-groups">
    <ChangeGroup title="MERGE CHANGES" changes={conflicts} primaryLabel="Stage"
      expanded={groupExpanded('MERGE CHANGES')} toggle={() => actions.toggleProjectGitGroup('MERGE CHANGES')}
      primary={actions.stageProjectGit} review={(path, options) => actions.reviewProjectGitChange(path, false, options)}
      open={actions.openProjectFile} />
    <ChangeGroup title="STAGED CHANGES" staged={true} changes={staged} primaryLabel="Unstage"
      expanded={groupExpanded('STAGED CHANGES')} toggle={() => actions.toggleProjectGitGroup('STAGED CHANGES')}
      primary={actions.unstageProjectGit} review={(path, options) => actions.reviewProjectGitChange(path, true, options)}
      open={actions.openProjectFile} />
    <ChangeGroup title="CHANGES" changes={changed} primaryLabel="Stage"
      expanded={groupExpanded('CHANGES')} toggle={() => actions.toggleProjectGitGroup('CHANGES')}
      primary={actions.stageProjectGit} discard={requestDiscard}
      review={(path, options) => actions.reviewProjectGitChange(path, false, options)} open={actions.openProjectFile} />
    <ChangeGroup title="UNTRACKED CHANGES" changes={groups.untracked} primaryLabel="Stage"
      expanded={groupExpanded('UNTRACKED CHANGES')} toggle={() => actions.toggleProjectGitGroup('UNTRACKED CHANGES')}
      primary={actions.stageProjectGit} discard={requestDiscard}
      review={(path, options) => actions.reviewProjectGitChange(path, false, options)} open={actions.openProjectFile} />
    {#if !project.git.selectedError && project.git.root && conflicts.length + staged.length + changed.length + groups.untracked.length === 0}<p class="side-view-message">No changes.</p>{/if}
  </div>
  </div>
  {#if project.git.root}{#key project.git.root}<GitHistoryPane {actions} root={project.git.root} />{/key}{/if}
  </div>
{/if}

{#if confirming && sequence}
  <NativeOverlay />
  <div class="project-confirm" role="alertdialog" aria-modal="true" aria-labelledby="sequence-confirm-title" use:confirmationFocus={() => confirming = null}>
    {#if confirming === 'skip'}
      <strong id="sequence-confirm-title">Skip this commit?</strong>
      <span>Its changes are left out of the branch, and what you resolved for it is discarded. The {sequenceName.toLowerCase()} goes on with the next commit.</span>
      <div><button type="button" class="ghost" onclick={() => confirming = null}>Cancel</button>
        <button type="button" class="danger" onclick={confirmSequence}>Skip This Commit</button></div>
    {:else if sequence.kind === 'bisect'}
      <strong id="sequence-confirm-title">End the bisect?</strong>
      <span>HEAD returns to where the search started. What you marked good or bad so far is forgotten.</span>
      <div><button type="button" class="ghost" onclick={() => confirming = null}>Cancel</button>
        <button type="button" class="danger" onclick={confirmSequence}>End Bisect</button></div>
    {:else}
      <strong id="sequence-confirm-title">Abort the {sequenceName.toLowerCase()}?</strong>
      <span>The branch returns to the state before the {sequenceName.toLowerCase()} started. Conflicts you resolved for it are discarded.</span>
      <div><button type="button" class="ghost" onclick={() => confirming = null}>Cancel</button>
        <button type="button" class="danger" onclick={confirmSequence}>Abort {sequenceName}</button></div>
    {/if}
  </div>
{/if}

{#if discardPaths}
  <NativeOverlay />
  <div class="project-confirm" role="alertdialog" aria-modal="true" aria-labelledby="discard-title" use:confirmationFocus={() => discardPaths = null}>
    <strong id="discard-title">Discard changes in {discardPaths.length === 1 ? '1 file' : `${discardPaths.length} files`}?</strong>
    <span>Tracked files revert to the index. Untracked files move to Trash. Unsaved editor edits are kept.</span>
    <span>{discardPaths.map(path => path.split(/[\\/]/).at(-1)).join(', ')}</span>
    <div><button type="button" class="ghost" onclick={() => discardPaths = null}>Cancel</button>
      <button type="button" class="danger" onclick={confirmDiscard}>Discard Changes</button></div>
  </div>
{/if}

<style>
  .scm-settings { padding: 6px 12px; font-size: 12px; overflow-wrap: anywhere; }
  .scm-settings summary { cursor: pointer; }
  .scm-errors { flex-shrink: 0; max-height: 45%; overflow-y: auto; }
  .git-branch-note {
    flex-shrink: 0; padding: 0 5px; color: var(--app-muted-text); border: 1px solid var(--app-border); border-radius: 8px;
    font-size: 9.5px; font-style: normal; line-height: 1.5; white-space: nowrap;
  }
  .git-branch > small, .git-branch-exchange { margin-left: auto; }
  .git-branch-exchange {
    display: flex; flex-shrink: 0; align-items: center; padding: 2px 6px; color: var(--app-muted-text);
    border: 1px solid transparent; border-radius: 3px; background: transparent;
    font: inherit; font-size: 10px; font-variant-numeric: tabular-nums; white-space: nowrap; cursor: pointer;
  }
  .git-branch-exchange:not(.is-even) { color: var(--app-text); border-color: var(--app-border); }
  .git-branch-exchange:hover { color: var(--app-text); background: var(--app-hover); }
  .git-branch-exchange:focus-visible { outline: 1px solid var(--app-focus-ring); outline-offset: -1px; }
  .git-branch-exchange svg { width: 12px; height: 12px; }
  .git-sequence {
    --sequence-color: var(--vscode-gitDecoration-modifiedResourceForeground, var(--app-warning-border));
    display: flex; flex-direction: column; flex-shrink: 0; gap: 4px; padding: 8px 10px 8px 9px;
    border-bottom: 1px solid var(--app-border); border-left: 3px solid var(--sequence-color);
    background: color-mix(in srgb, var(--sequence-color) 8%, transparent); font-size: 11.5px; line-height: 1.45;
  }
  .git-sequence p { margin: 0; color: var(--app-muted-text); font-size: 11px; }
  .git-sequence div { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 5px; margin-top: 2px; }
  .git-sequence button, .git-task button {
    padding: 2px 8px; color: var(--app-text); border: 1px solid var(--app-strong-border); border-radius: 3px;
    background: transparent; font: inherit; font-size: 10.5px; cursor: pointer;
  }
  .git-sequence button:hover:not(:disabled), .git-task button:hover { background: var(--app-hover); }
  .git-sequence button:disabled { opacity: var(--app-disabled-opacity, .4); cursor: default; }
  .git-sequence button:focus-visible, .git-task button:focus-visible, .scm-reason button:focus-visible { outline: 1px solid var(--app-focus-ring); outline-offset: 1px; }
  .scm-primary { display: flex; justify-content: center; gap: 6px; }
  .scm-primary span { font-variant-numeric: tabular-nums; opacity: .8; }
  .scm-reason { margin: 0; color: var(--app-muted-text); font-size: 10.5px; line-height: 1.4; }
  .scm-reason button { padding: 0; color: var(--app-text); border: 0; background: none; font: inherit; text-decoration: underline; cursor: pointer; }
  /* A commit without hooks is over in a blink: the row with Cancel takes its place only once the action lasts. */
  .git-task {
    display: flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; color: var(--app-muted-text);
    font-size: 10.5px; animation: git-task-in 140ms 400ms both;
  }
  @keyframes git-task-in { from { max-height: 0; margin-top: -5px; opacity: 0; } to { max-height: 24px; margin-top: 0; opacity: 1; } }
  .git-task-progress { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .git-task-meter {
    flex: 0 0 10px; height: 10px; border: 1.5px solid var(--app-strong-border); border-top-color: var(--app-text);
    border-radius: 50%; animation: git-task-turn .8s linear infinite;
  }
  @keyframes git-task-turn { to { transform: rotate(1turn); } }
  @media (prefers-reduced-motion: reduce) { .git-task-meter { animation: none; } .git-task { animation-duration: 0s; } }
  .scm-settings summary { display: flex; align-items: center; gap: 6px; min-height: 18px; }
  .scm-settings summary::before { content: '▸'; flex: 0 0 8px; }
  .scm-settings[open] summary::before { content: '▾'; }
  .scm-settings-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .scm-scan-limit { display: flex; flex: 0 0 14px; align-items: center; margin-left: auto; color: var(--app-muted-text); }
  .scm-scan-limit svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.2; stroke-linecap: round; }
  .scm-discovery-detail { margin: 6px 0; color: var(--app-muted-text); font-size: 11px; line-height: 1.5; }
  .scm-settings label { display: flex; align-items: center; gap: 6px; margin: 6px 0; min-width: 0; }
  .scm-settings label span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .scm-settings select { min-width: 0; flex: 1; background: var(--app-surface); color: var(--app-text); border: 1px solid var(--app-border); }
  .scm-split { display: flex; flex-direction: column; flex: 1; min-height: 0; overflow: hidden; }
  .scm-changes-pane { display: flex; flex-direction: column; flex: 1; min-width: 0; min-height: 0; overflow-x: hidden; overflow-y: auto; }
  .scm-repository { min-width: 0; flex-shrink: 0; }
  .scm-repository select {
    flex: 1; width: 0; min-width: 0; padding: 3px 5px;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    border: 1px solid var(--app-strong-border); border-radius: 3px;
    background: var(--app-surface); color: var(--app-text); font: inherit;
  }
  .scm-repository select:focus-visible { outline: 1px solid var(--app-focus-ring); outline-offset: -1px; }
</style>
