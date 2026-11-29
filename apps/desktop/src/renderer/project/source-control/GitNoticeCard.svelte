<script lang="ts">
  import type { GitStep } from '../../../protocol/desktop-api';

  /**
   * How a Git action ended, or why a repository cannot be read: one sentence, what it means,
   * what to do next, and everything Git printed behind a disclosure. VS Code shows a modal dialog
   * with "Open Git Log"; Zed a toast with "View Log" and no sentence. Here the answer stays in
   * the view the action was started from, beside the changes it is about.
   */
  type Shown = { severity: 'error' | 'warning' | 'info' | 'success'; title: string; detail?: string; steps: GitStep[]; log?: string };
  let { notice, busy = false, expires = false, onstep, ondismiss }: {
    notice: Shown; busy?: boolean;
    /** Leaves by itself after a few seconds, unless the pointer or the keyboard is on it. */
    expires?: boolean;
    onstep(step: GitStep): void; ondismiss?: () => void;
  } = $props();
  let held = $state(false), copied = $state(false);
  const urgent = $derived(notice.severity === 'error' || notice.severity === 'warning');

  $effect(() => {
    if (!expires || held || !ondismiss) return;
    const timer = setTimeout(ondismiss, 6000);
    return () => clearTimeout(timer);
  });
  async function copy() {
    try { await navigator.clipboard.writeText(notice.log ?? ''); copied = true; setTimeout(() => copied = false, 1500); } catch { /* The text stays selectable. */ }
  }
  const hint = (step: GitStep) => 'terminal' in step ? 'Opens a terminal in the repository' : 'url' in step ? step.url : 'file' in step ? step.file : undefined;
</script>

<section class="git-notice" class:is-dismissible={!!ondismiss} data-severity={notice.severity} role={urgent ? 'alert' : 'status'}
  onpointerenter={() => held = true} onpointerleave={() => held = false} onfocusin={() => held = true} onfocusout={() => held = false}>
  <svg class="git-notice-icon" viewBox="0 0 16 16" aria-hidden="true">
    {#if notice.severity === 'error'}<circle cx="8" cy="8" r="6"/><path d="m5.8 5.8 4.4 4.4M10.2 5.8l-4.4 4.4"/>
    {:else if notice.severity === 'warning'}<path d="M8 2.2 14.2 13H1.8ZM8 6.4v3.2M8 11.2v.4"/>
    {:else if notice.severity === 'success'}<circle cx="8" cy="8" r="6"/><path d="m5.2 8.2 2 2 3.6-4.2"/>
    {:else}<circle cx="8" cy="8" r="6"/><path d="M8 7.2v3.8M8 4.8v.4"/>{/if}
  </svg>
  <div class="git-notice-body">
    <p class="git-notice-title">{notice.title}</p>
    {#if notice.detail}<p class="git-notice-detail">{notice.detail}</p>{/if}
    {#if notice.steps.length}<div class="git-notice-steps">
      {#each notice.steps as step, index}<button type="button" class:primary={index === 0} disabled={busy && 'request' in step} title={hint(step)}
        onclick={() => onstep(step)}>{step.label}</button>{/each}
    </div>{/if}
    {#if notice.log}<details class="git-notice-log">
      <summary>Git output</summary>
      <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
      <pre tabindex="0">{notice.log}</pre>
      <button type="button" onclick={copy}>{copied ? 'Copied' : 'Copy'}</button>
    </details>{/if}
  </div>
  {#if ondismiss}<button type="button" class="git-notice-dismiss" aria-label="Dismiss" title="Dismiss" onclick={ondismiss}>
    <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4.5 4.5 7 7M11.5 4.5l-7 7"/></svg></button>{/if}
</section>

<style>
  .git-notice {
    --notice-color: var(--app-accent);
    position: relative; display: flex; gap: 7px; flex-shrink: 0; margin: 8px; padding: 9px 9px 9px 8px;
    color: var(--app-text); border: 1px solid color-mix(in srgb, var(--notice-color) 34%, var(--app-border));
    border-left: 3px solid var(--notice-color); border-radius: 4px;
    background: color-mix(in srgb, var(--notice-color) 7%, var(--app-surface));
    font-size: 12px; line-height: 1.45; overflow-wrap: anywhere;
  }
  .git-notice[data-severity="error"] { --notice-color: var(--vscode-gitDecoration-deletedResourceForeground, var(--app-danger-text)); }
  .git-notice[data-severity="warning"] { --notice-color: var(--vscode-gitDecoration-modifiedResourceForeground, var(--app-warning-border)); }
  .git-notice[data-severity="success"] { --notice-color: var(--vscode-gitDecoration-addedResourceForeground, var(--app-accent)); }
  .git-notice-icon { flex: 0 0 16px; width: 16px; height: 16px; margin-top: 1px; fill: none; stroke: var(--notice-color); stroke-width: 1.3; stroke-linecap: round; stroke-linejoin: round; }
  .git-notice-body { display: flex; flex: 1; flex-direction: column; gap: 5px; min-width: 0; }
  .git-notice-body p { margin: 0; }
  .git-notice-title { font-weight: 600; }
  .git-notice.is-dismissible .git-notice-title { padding-right: 18px; }
  .git-notice-detail { max-height: 132px; overflow-y: auto; color: var(--app-muted-text); font-size: 11.5px; white-space: pre-wrap; }
  .git-notice-steps { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 2px; }
  .git-notice button { font: inherit; cursor: pointer; }
  .git-notice-steps button, .git-notice-log button {
    padding: 3px 9px; color: var(--app-text); border: 1px solid var(--app-strong-border); border-radius: 3px; background: transparent; font-size: 11.5px;
  }
  .git-notice-steps button.primary { color: var(--app-surface); border-color: transparent; background: var(--app-text); }
  .git-notice-steps button:hover:not(:disabled), .git-notice-log button:hover { background: var(--app-hover); }
  .git-notice-steps button.primary:hover:not(:disabled) { background: color-mix(in srgb, var(--app-text) 86%, var(--app-surface)); }
  .git-notice-steps button:disabled { opacity: var(--app-disabled-opacity, .4); cursor: default; }
  .git-notice button:focus-visible, .git-notice-log summary:focus-visible, .git-notice-log pre:focus-visible { outline: 1px solid var(--app-focus-ring); outline-offset: 1px; }
  .git-notice-log { color: var(--app-muted-text); font-size: 11px; }
  .git-notice-log summary { width: fit-content; cursor: pointer; user-select: none; }
  .git-notice-log summary:hover { color: var(--app-text); }
  .git-notice-log pre {
    max-height: 190px; margin: 5px 0; padding: 6px 7px; overflow: auto; color: var(--app-text);
    border: 1px solid var(--app-border); border-radius: 3px; background: var(--app-surface);
    font: 11px/1.45 var(--app-font-family); white-space: pre-wrap; user-select: text;
  }
  .git-notice-dismiss {
    position: absolute; top: 5px; right: 5px; display: grid; place-items: center; width: 20px; height: 20px; padding: 0;
    color: var(--app-subtle-text); border: 0; border-radius: 3px; background: transparent;
  }
  .git-notice-dismiss:hover { color: var(--app-text); background: var(--app-hover); }
  .git-notice-dismiss svg { width: 12px; height: 12px; fill: none; stroke: currentColor; stroke-width: 1.4; stroke-linecap: round; }
</style>
