<script lang="ts">
  import type { AppActions } from '../ports/ui-actions';
  import type { BrowserPlace } from '../../protocol/browser';
  import { browser, downloadBadgeCount, downloadBadgeStatus } from './browser-state.svelte';
  import BrowserBookmarks from './BrowserBookmarks.svelte';
  import BrowserDownloads from './BrowserDownloads.svelte';
  import BrowserExtensions from './BrowserExtensions.svelte';
  import BrowserPasswords from './BrowserPasswords.svelte';
  import BrowserClearData from './BrowserClearData.svelte';
  import { hint } from '../shell/shortcut-hint';
  import { errorReason } from '../../core/ui/error-reason';
  let { actions }: { actions: AppActions } = $props();
  // Opened from a badged activity icon, the view starts where the badge points, as a browser's download button does.
  let query = $state(''), section = $state<'bookmarks' | 'history' | 'downloads' | 'passwords' | 'extensions'>(downloadBadgeCount() ? 'downloads' : 'bookmarks');
  let rows = $state<BrowserPlace[]>([]), error = $state(''), loading = $state(false), confirming = $state(false), deleting = $state(false);
  const downloadCount = $derived(downloadBadgeCount());
  $effect(() => {
    const text = query, scope = section; void browser.revision;
    if (scope !== 'history') return;
    let current = true; loading = true;
    const timer = setTimeout(() => void actions.browserPlaces(text, scope).then(result => {
      if (current) { rows = result; error = ''; }
    }).catch(reason => { if (current) error = errorReason(reason); }).finally(() => { if (current) loading = false; }), 100);
    return () => { current = false; clearTimeout(timer); };
  });
  async function deleteHistory(url?: string) {
    deleting = true; error = '';
    try { await actions.browserDeleteHistory(url); confirming = false; }
    catch (reason) { error = errorReason(reason); }
    finally { deleting = false; }
  }
  // Choosing a section shows that section: a panel left open over the list (clear browsing data) closes.
  function select(value: typeof section) { section = value; query = ''; error = ''; confirming = false; browser.clearingData = false; }
  // A panel opened by a starting download shows that download, whichever section it was left on.
  $effect(() => { if (browser.downloadsRequested) { browser.downloadsRequested = false; select('downloads'); } });
</script>

<div class="browser-sidebar">
  <header><span>Browser</span><button aria-label="New web tab" title={hint('New web tab', 'CmdOrCtrl+T')} onclick={() => actions.newWebTab()}>+</button></header>
  <nav aria-label="Browser library">
    <button class:selected={section === 'bookmarks'} aria-pressed={section === 'bookmarks'} onclick={() => select('bookmarks')}>Bookmarks</button>
    <button class:selected={section === 'history'} aria-pressed={section === 'history'} onclick={() => select('history')}>History</button>
    <button class:selected={section === 'downloads'} aria-pressed={section === 'downloads'} title={downloadCount ? downloadBadgeStatus(downloadCount) : undefined}
      onclick={() => select('downloads')}>Downloads{#if downloadCount}<span class="count" aria-hidden="true">{downloadCount > 99 ? '99+' : downloadCount}</span>{/if}</button>
    <button class:selected={section === 'passwords'} aria-pressed={section === 'passwords'} onclick={() => select('passwords')}>Passwords</button>
    <button class:selected={section === 'extensions'} aria-pressed={section === 'extensions'} onclick={() => select('extensions')}>Extensions</button>
  </nav>
  {#if browser.clearingData}
    <BrowserClearData {actions} close={() => { browser.clearingData = false; }} />
  {:else}
  {#if section !== 'extensions'}<input aria-label={section === 'downloads' ? 'Search downloads' : section === 'passwords' ? 'Search passwords' : 'Search bookmarks and history'} placeholder={`Search ${section}`} bind:value={query} />{/if}
  {#if section === 'extensions'}
    <BrowserExtensions {actions} />
  {:else if section === 'downloads'}
    <BrowserDownloads {actions} {query} />
  {:else if section === 'passwords'}
    <BrowserPasswords {actions} {query} />
  {:else if section === 'bookmarks'}<BrowserBookmarks {actions} {query} />
  {:else}
  {#if error}<p role="alert">{error}</p>{/if}
  {#if section === 'history'}
    {#if confirming}
      <div class="history-confirm" role="group" aria-label="Confirm clear history">
        <span>Clear all browsing history?</span><small>Your bookmarks will be kept.</small>
        <div><button disabled={deleting} onclick={() => { confirming = false; }}>Cancel</button><button disabled={deleting} onclick={() => void deleteHistory()}>Clear all history</button></div>
      </div>
    {:else}<div class="clear-actions"><button class="clear-history" disabled={deleting} onclick={() => { confirming = true; }}>Clear history…</button><button class="clear-history" onclick={() => { browser.clearingData = true; }}>Clear browsing data…</button></div>{/if}
  {/if}
  {#if !loading && !rows.length}<p class="empty">Your recently visited pages appear here.</p>{/if}
  <div class="places">
    {#each rows as place (place.url)}
      <div class="place">
        <button class="open-place" title={place.url} onclick={() => actions.newWebTab(place.url)}
          onauxclick={event => { if (event.button === 1) { event.preventDefault(); actions.newWebTab(place.url, true); } }}>
          <span class="place-title">{place.title || place.url}</span><small>{place.url}</small>
        </button>
        <button class="bookmark" aria-label={place.bookmarked ? `Remove bookmark: ${place.title}` : `Bookmark: ${place.title}`}
          onclick={() => void actions.browserBookmark(place.url, place.title, !place.bookmarked)}>{place.bookmarked ? '★' : '☆'}</button>
        {#if section === 'history'}<button class="delete-history" aria-label={`Delete history: ${place.title}`} title="Delete this visit" disabled={deleting}
          onclick={() => void deleteHistory(place.url)}>×</button>{/if}
      </div>
    {/each}
  </div>
  {/if}
  {/if}
</div>

<style>
  .browser-sidebar { display: flex; flex-direction: column; height: 100%; min-height: 0; min-width: 0; color: var(--app-text); font: 12px var(--app-font-family); }
  header { display: flex; align-items: center; justify-content: space-between; padding: 9px 12px; font-weight: 600; }
  button { border: 0; border-radius: 5px; background: none; color: inherit; cursor: pointer; } button:hover { background: var(--app-hover); }
  header button { font-size: 20px; width: 27px; height: 27px; }
  input { margin: 0 12px 10px; padding: 7px 9px; min-width: 0; border: 1px solid var(--app-border); border-radius: 5px; background: var(--app-canvas); color: inherit; font: inherit; }
  /* Four sections cannot share one nowrap row at sidebar widths; wrap to a
     second row instead of overflowing past the panel into the native view. */
  nav { display: flex; flex-wrap: wrap; gap: 2px; margin: 0 8px 10px; min-width: 0; }
  nav button { flex: 1 1 40%; min-width: 0; padding: 6px; font: inherit; opacity: .6; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  nav .selected { background: var(--app-hover); opacity: 1; }
  .count { display: inline-grid; place-items: center; min-width: 16px; height: 16px; margin-left: 5px; padding: 0 3px; box-sizing: border-box;
    border-radius: 9px; background: var(--app-text); color: var(--app-chrome); font: 600 10px/1 var(--app-font-family); font-variant-numeric: tabular-nums; vertical-align: 1px; }
  .clear-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 2px; margin: 0 12px 6px; }
  .clear-history { padding: 5px 7px; font: inherit; color: var(--app-muted-text); }
  .history-confirm { display: flex; flex-direction: column; gap: 7px; margin: 0 12px 10px; padding: 9px; border: 1px solid var(--app-border); border-radius: 5px; }
  .history-confirm button { padding: 6px; font: inherit; } button:disabled { opacity: var(--app-disabled-opacity, .4); cursor: default; }
  .delete-history { width: 22px; height: 28px; font-size: 17px; opacity: .6; }
  .places { overflow: auto; min-height: 0; padding: 0 6px 12px; } .place { display: flex; align-items: center; gap: 3px; }
  .open-place { display: flex; flex: 1; min-width: 0; flex-direction: column; gap: 5px; text-align: left; padding: 9px 7px; }
  .place-title, small { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .place-title { font: 12px var(--app-font-family); } small { font: 10px var(--app-font-family); opacity: .5; }
  .bookmark { width: 25px; height: 28px; opacity: .6; } .empty, p { margin: 10px 14px; line-height: 1.7; opacity: .65; }
</style>
