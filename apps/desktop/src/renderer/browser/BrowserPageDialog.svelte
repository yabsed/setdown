<script lang="ts">
  import { onDestroy } from 'svelte';
  import type { BrowserApi } from '../../protocol/browser';
  import { browser } from './browser-state.svelte';
  import { view } from '../workspace/workspace-view.svelte';
  // A page's alert(), confirm() or prompt(). The page's script waits for the answer, so the question
  // opens by itself, but only for a tab the user is looking at: a tab in the background asks when it is shown.
  let { api }: { api: BrowserApi } = $props();
  let dialog: HTMLDialogElement;
  let value = $state(''), mute = $state(false);
  const id = $derived([view.groups.find(group => group.id === view.focusedGroupId)?.activeId, ...view.groups.map(group => group.activeId)]
    .find(tab => !!tab && !!browser.dialogs[tab]) ?? null);
  const request = $derived(id ? browser.dialogs[id] : undefined);
  const title = $derived(!request ? '' : request.embedded ? `An embedded page at ${request.origin || 'this page'} says`
    : `${request.origin || 'This page'} says`);
  let shownToken: string | undefined;
  let covered = false;
  function cover(next: boolean) {
    if (covered === next) return;
    covered = next;
    window.dispatchEvent(new CustomEvent('setdown:native-overlay-visibility', { detail: next }));
  }
  function answer(accepted: boolean) {
    const tab = id, asked = request;
    if (!tab || !asked) return;
    delete browser.dialogs[tab];
    void api.answerDialog(tab, asked.token, { accepted, value: asked.kind === 'prompt' ? value : undefined, mute: asked.suppressible && mute })
      .then(() => api.command(tab, 'focus')).catch(error => { browser.error = String(error); });
  }
  $effect(() => {
    if (request && request.token !== shownToken) {
      shownToken = request.token; value = request.value; mute = false; cover(true);
      if (!dialog.open) dialog.showModal();
      const prompt = request.kind === 'prompt';
      queueMicrotask(() => {
        const target = dialog.querySelector<HTMLElement>(prompt ? 'input[type="text"]' : 'button[type="submit"]');
        target?.focus(); if (target instanceof HTMLInputElement) target.select();
      });
    } else if (!request && dialog.open) {
      dialog.close(); cover(false); shownToken = undefined;
    }
  });
  onDestroy(() => cover(false));
</script>

<dialog bind:this={dialog} class="close-prompt-dialog" aria-labelledby="browser-page-dialog-title" data-page-dialog={request?.kind}
  oncancel={event => { event.preventDefault(); answer(false); }} onclose={() => cover(false)}>
  <form class="close-prompt-form" onsubmit={event => { event.preventDefault(); answer(true); }}>
    <header><h2 id="browser-page-dialog-title">{title}</h2></header>
    <div class="close-prompt-body">
      {#if request?.message}<p class="message">{request.message}</p>{/if}
      {#if request?.kind === 'prompt'}<input type="text" aria-label="Answer" maxlength="10000" bind:value />{/if}
      {#if request?.suppressible}
        <label class="mute"><input type="checkbox" bind:checked={mute} /> Don’t let this page show more dialogs</label>
      {/if}
    </div>
    <footer class="dialog-actions">
      {#if request?.kind !== 'alert'}<button class="close-cancel" type="button" onclick={() => answer(false)}>Cancel</button>{/if}
      <button class="close-save" type="submit">OK</button>
    </footer>
  </form>
</dialog>

<style>
  .message { max-height: 40vh; overflow: auto; overflow-wrap: anywhere; white-space: pre-wrap; }
  input[type="text"] { box-sizing: border-box; width: 100%; margin: 8px 0; padding: 8px; color: var(--app-text); background: var(--app-canvas); border: 1px solid var(--app-border); border-radius: 4px; font: inherit; }
  .mute { display: flex; align-items: center; gap: 6px; margin-top: 12px; color: var(--app-muted-text); }
</style>
