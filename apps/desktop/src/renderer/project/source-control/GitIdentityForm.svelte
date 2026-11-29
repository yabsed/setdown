<script lang="ts">
  /**
   * Git records a name and an email in every commit and refuses to commit without them. VS Code
   * answers with a link to the Git documentation; this asks for the two values where the commit was started.
   */
  let { busy = false, saveLabel = 'Save', onsave, oncancel }: {
    busy?: boolean; saveLabel?: string;
    onsave(identity: { name: string; email: string; everywhere: boolean }): void; oncancel(): void;
  } = $props();
  let name = $state(''), email = $state(''), everywhere = $state(true);
  const ready = $derived(!!name.trim() && /^[^\s<>@]+@[^\s<>@]+$/.test(email.trim()) && !/[<>]/.test(name));
  function submit(event: SubmitEvent) {
    event.preventDefault();
    if (ready && !busy) onsave({ name: name.trim(), email: email.trim(), everywhere });
  }
  const focus = (node: HTMLInputElement) => { node.focus({ preventScroll: true }); };
  /** Escape in any field closes the form, as it closes a dialog. */
  function escape(node: HTMLFormElement) {
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); oncancel(); } };
    node.addEventListener('keydown', close);
    node.scrollIntoView({ block: 'nearest' });
    return { destroy: () => node.removeEventListener('keydown', close) };
  }
</script>

<form class="git-identity" aria-label="Name and email for commits" onsubmit={submit} use:escape>
  <strong>Who is committing?</strong>
  <p>Git records this name and email as the author of every commit you make.</p>
  <label>Name <input type="text" autocomplete="name" spellcheck="false" bind:value={name} use:focus /></label>
  <label>Email <input type="email" autocomplete="email" spellcheck="false" bind:value={email} /></label>
  <label class="git-identity-scope"><input type="checkbox" bind:checked={everywhere} /> Use for all repositories on this computer</label>
  <div><button type="button" onclick={oncancel}>Cancel</button>
    <button type="submit" class="primary" disabled={!ready || busy}>{saveLabel}</button></div>
</form>

<style>
  .git-identity {
    display: flex; flex-direction: column; flex-shrink: 0; gap: 6px; margin: 8px; padding: 10px;
    color: var(--app-text); border: 1px solid var(--app-strong-border); border-radius: 4px; background: var(--app-raised-surface);
    font-size: 12px; line-height: 1.45;
  }
  .git-identity p { margin: 0; color: var(--app-muted-text); font-size: 11.5px; }
  .git-identity label { display: flex; flex-direction: column; gap: 2px; color: var(--app-muted-text); font-size: 11px; }
  .git-identity input[type="text"], .git-identity input[type="email"] {
    min-width: 0; padding: 4px 6px; color: var(--app-text); border: 1px solid var(--app-strong-border); border-radius: 3px;
    outline: 0; background: var(--app-surface); font: inherit; font-size: 12px;
  }
  .git-identity input:focus-visible { border-color: var(--app-focus-ring); }
  .git-identity .git-identity-scope { flex-direction: row; align-items: center; gap: 6px; color: var(--app-text); }
  .git-identity div { display: flex; justify-content: flex-end; gap: 5px; margin-top: 2px; }
  .git-identity button { padding: 3px 10px; color: var(--app-text); border: 1px solid var(--app-strong-border); border-radius: 3px; background: transparent; font: inherit; font-size: 11.5px; cursor: pointer; }
  .git-identity button.primary { color: var(--app-surface); border-color: transparent; background: var(--app-text); }
  .git-identity button:disabled { opacity: var(--app-disabled-opacity, .4); cursor: default; }
  .git-identity button:focus-visible { outline: 1px solid var(--app-focus-ring); outline-offset: 1px; }
</style>
