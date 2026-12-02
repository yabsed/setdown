<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import type { BrowserApi } from '../../protocol/browser';
  import type { BrowserThemeUpdate } from '../../protocol/browser-theme';
  import { sortedThemeSites, themeSite, themeSiteLabel } from '../../core/browser/theme-sites';
  import { browser } from './browser-state.svelte';
  import { errorReason } from '../../core/ui/error-reason';

  // The sites that keep their own colours while the app theme is applied to web pages, kept in a
  // dialog of their own (View › Theme › Sites Keeping Original Colors…): the list is read here, a
  // site is added by its address and taken off by its row, and one button empties it. The menu
  // keeps only the switch for the site in front. Like the shell's other dialogs it cannot cover a
  // native page, so it announces itself and the page is replaced by its picture meanwhile. It is
  // typed into, so it also takes the keyboard from that page and gives it back when it closes.
  let { api }: { api: BrowserApi } = $props();
  let dialog: HTMLDialogElement, input = $state<HTMLInputElement>();
  let open = $state(false), sites = $state<string[]>([]), draft = $state(''), error = $state('');
  let covered = false;
  function cover(value: boolean) {
    if (covered === value) return;
    covered = value;
    // Taken while the page still shows and holds the keyboard; given back after the page is laid out again.
    if (value) api.dialogKeyboard(true);
    window.dispatchEvent(new CustomEvent('setdown:native-overlay-visibility', { detail: value }));
    if (!value) api.dialogKeyboard(false);
  }
  async function read() {
    try { sites = sortedThemeSites((await api.themeSettings()).originalSites); } catch (reason) { error = errorReason(reason); }
  }
  async function change(update: BrowserThemeUpdate) {
    error = '';
    try { sites = sortedThemeSites((await api.updateThemeSettings(update)).originalSites); } catch (reason) { error = errorReason(reason); }
  }
  function add() {
    const site = themeSite(draft);
    if (!site) { error = 'Enter a website address, such as example.com.'; input?.focus(); return; }
    draft = ''; void change({ keepSite: site }); input?.focus();
  }
  const show = () => { draft = ''; error = ''; open = true; };
  const close = () => { open = false; };
  onMount(() => {
    window.addEventListener('setdown:web-theme-sites', show);
    return () => window.removeEventListener('setdown:web-theme-sites', show);
  });
  $effect(() => {
    if (open && !dialog.open) {
      cover(true); dialog.showModal();
      queueMicrotask(() => input?.focus());
    } else if (!open && dialog.open) { dialog.close(); cover(false); }
  });
  // The list is read when the dialog opens, and again when a site's own menu or another window changes it.
  $effect(() => { void browser.revision; if (open) void read(); });
  onDestroy(() => cover(false));
</script>

<dialog bind:this={dialog} class="close-prompt-dialog web-theme-sites" aria-labelledby="web-theme-sites-title"
  oncancel={event => { event.preventDefault(); close(); }} onclose={() => { if (!dialog.open) { cover(false); open = false; } }}>
  <form class="close-prompt-form" onsubmit={event => { event.preventDefault(); add(); }}>
    <header>
      <h2 id="web-theme-sites-title">Sites Keeping Original Colors</h2>
      <button class="dialog-close" type="button" aria-label="Close" onclick={close}>×</button>
    </header>
    <div class="close-prompt-body">
      <p>The app theme is not applied to pages of these sites.</p>
      {#if sites.length}
        <ul class="site-list" aria-label="Sites keeping original colors">
          {#each sites as site (site)}
            <li><span>{themeSiteLabel(site)}</span><button class="site-remove" type="button" aria-label={`Remove ${themeSiteLabel(site)}`} onclick={() => void change({ restoreSite: site })}>×</button></li>
          {/each}
        </ul>
      {:else}
        <p class="site-empty">No site keeps its own colors.</p>
      {/if}
      <div class="site-add">
        <input bind:this={input} bind:value={draft} oninput={() => { error = ''; }} aria-label="Site address" placeholder="example.com" maxlength="2048" spellcheck="false" autocomplete="off" />
        <button type="submit" disabled={!draft.trim()}>Add</button>
      </div>
      {#if error}<p class="site-error" role="alert">{error}</p>{/if}
    </div>
    <footer>
      <button class="close-discard" type="button" disabled={!sites.length} onclick={() => void change({ restoreAll: true })}>Remove All</button>
      <button class="close-save" type="button" onclick={close}>Done</button>
    </footer>
  </form>
</dialog>

<style>
  .site-list { display: grid; max-height: 186px; margin: 10px 0 0; padding: 0; overflow: auto; list-style: none; border-block: 1px solid var(--app-border); }
  .site-list li { display: flex; align-items: center; gap: 8px; min-height: 30px; padding-left: 2px; border-bottom: 1px solid var(--app-border); font-size: 12px; }
  .site-list li:last-child { border-bottom: 0; }
  .site-list span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .site-remove { flex: none; width: 22px; height: 22px; padding: 0; color: var(--app-muted-text); border: 0; border-radius: 3px; background: transparent; font-size: 16px; line-height: 1; cursor: pointer; outline: 0; }
  .site-remove:hover { color: var(--app-text); background: var(--app-hover); }
  .site-remove:focus-visible { box-shadow: 0 0 0 2px color-mix(in srgb, var(--app-focus-ring) 48%, transparent); }
  .close-prompt-body > p.site-empty { margin-top: 10px; padding: 8px 2px; color: var(--app-muted-text); border-block: 1px solid var(--app-border); font-size: 11px; }
  .site-add { display: flex; gap: 7px; margin-top: 12px; }
  .site-add input { flex: 1; min-width: 0; height: 29px; padding: 0 8px; box-sizing: border-box; color: var(--app-text); border: 1px solid var(--app-border); border-radius: 3px; background: var(--app-canvas); font: 12px var(--app-font-family); outline: 0; }
  .site-add input:focus { border-color: var(--app-muted-text); }
  .site-add button { min-height: 29px; padding: 4px 11px; color: var(--app-text); border: 1px solid var(--app-border); border-radius: 3px; background: transparent; font-size: 11px; cursor: pointer; outline: 0; }
  .site-add button:hover:not(:disabled) { background: var(--app-hover); }
  .site-add button:focus-visible { box-shadow: 0 0 0 2px color-mix(in srgb, var(--app-focus-ring) 48%, transparent); }
  .site-add button:disabled, footer button:disabled { color: var(--app-subtle-text); cursor: default; }
  .close-prompt-body > p.site-error { margin-top: 7px; color: var(--app-danger-text); font-size: 11px; }
</style>
