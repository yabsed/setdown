# Reading positions and PDF documents

Setdown stores reading positions for Markdown, other text documents and PDFs in
one main-process store. Opening a file through the file dialog, Explorer, a local
document link or the command line restores its most recently saved position.
History survives closing a tab and restarting the application.

## Common history

`apps/desktop/src/core/reading/reading-position.ts` defines the versioned record:
file path, observed disk version, observation timestamp and a discriminated
position. Text positions contain the reading/editing surface, source anchor and
optional Monaco view state. PDF positions contain a one-based page number,
coordinates within that page in PDF units, zoom mode/value and rotation.

`main/reading/reading-position-store.ts` owns the only disk writer. It keeps at most
1,000 file records in `reading-positions.json` under Electron's user-data directory.
Updates are written through a temporary file and atomic rename when reading
pauses for a second and a half, and at least every ten seconds while a page keeps
scrolling; the renderer requests a final synchronous flush when closing. The write
is the whole history on the main thread (6–8 ms for 1,000 records), and half a
second after each first change it ran twice a second during scrolling. Corrupt or unknown
history versions do not prevent document opening. Older timestamped observations
cannot replace newer ones. IPC accepts observations only from the focused owning
window. Untitled documents have no durable reading record.

Text positions reuse Setdown's source anchor rather than a scroll percentage.
Monaco layout/cursor state is reused only when the file's size and modification
time still match. Otherwise Setdown retains the source line, clamped to the new
document. Explorer rename/move relocates both file and descendant history keys.
Renames performed outside Setdown are not tracked. Different files with the same
name in different directories have separate histories.

## PDF reader

`renderer/pdf/PdfSurface.svelte` and `pdf-runtime.ts` provide a read-only PDF.js
viewer with page navigation, continuous scrolling, selectable/searchable text,
outline navigation, zoom, rotation and password entry. PDF scripts are not run;
annotation form editing is disabled. Search operates on the PDF's embedded text;
image-only scans need an OCR text layer supplied by the document.

PDF metadata is a separate document kind. It never enters Markdown/Crossnote
preparation or creates a Monaco text model, and text-saving paths reject it.
`main/documents/pdf-file.ts` reads regular files through bounded byte-range IPC,
validating the disk version on each request. PDF.js uses a worker and range reads
with automatic full-file fetching disabled. Files changed during reading report
an error instead of silently combining revisions.

PDF.js is loaded only when a PDF surface mounts. Its compatibility build supports
the project's existing Electron runtime. Viewer CSS lives inside a shadow root,
so generic PDF.js selectors cannot restyle Markdown, editor or shell elements.
CMaps, standard fonts and WASM assets are bundled locally. Switching tabs retains the PDF worker, page views, canvases, text layers and
scroll container. The three most recently visited PDF/image surfaces share a
window-local LRU cache. Closing, eviction, file-version changes and path changes
unmount the old surface and release its resources; returning after eviction
reconstructs it from the tab's latest reading position. This is a surface-count
bound, not a hard byte budget. PDF.js still controls its per-document page buffer.
Inactive surfaces keep layout but are invisible, inert and excluded from the
accessibility tree. Their position reports and find focus are suppressed. A
resize while inactive is applied on reactivation. Unchanged warm activation does
not reopen the file, recreate the worker or reset the canvas.

PDF restoration uses page-relative coordinates, not accumulated document pixels,
so a different viewport or zoom does not confuse preceding pages with the current
page. Page numbers are clamped if the file now has fewer pages. No passwords or PDF
contents are written to reading history.

## Verification

HTTP(S) tabs also use this reader for inline `application/pdf` documents,
including extensionless URLs and redirects. Detection reads the committed main-frame MIME
type in an isolated world, without installing session request listeners (which
interfere with Chromium extension request rules). It does not use the filename; attachments keep the browser download flow. The web tab
retains its URL, navigation history and tab zoom. Its PDF surface shares the same
three-surface LRU with local media, preserving canvas, search and page state on
warm returns. Remote positions last for that navigation, not across app restarts.

`main/browser/browser-pdf.ts` downloads through the browser session (including
cookies) into a private temporary snapshot, capped at 256 MiB and two minutes.
Only the owning window and current navigation token can read bounded ranges.
Navigation, closing and window destruction cancel downloads and delete snapshots;
late completion cannot install an obsolete PDF. Save as PDF copies the original
bytes. Errors offer retry and the original browser PDF viewer. Embedded frames retain their browser behavior. The snapshot is fetched with GET;
PDFs available only from a one-time/POST response can use the original viewer. No PDF bytes enter the
Markdown preparation path. `browser/external-pdf.spec.ts` covers redirects,
cookies, MIME detection, search, outline, zoom, canvas retention, original-byte
saving, stale token rejection, Back navigation and error recovery.

Focused storage and file-reader unit tests exercise durable writes, older-write
rejection, corrupt input, file moves, bounds and changed-file detection.
`test/e2e/reading-positions.spec.ts` exercises real Electron PDF rendering, page
coordinates/zoom/rotation across restarts, text search and outline navigation,
bounded-range documents, Markdown/PDF tab switching, read-only saving, and text
and Markdown position restoration. Changes also require the existing preview
performance contract and comparative benchmark.

## Image reader

PNG, JPEG (including .jpg), WebP, GIF, AVIF and SVG open from the dialog, Explorer,
local document links and command line into an image surface that reads first
(Edit image opens the editor). The native
browser image decoder handles animation and transparency. Fit, 10–1000% zoom,
rotation, keyboard scrolling and pointer panning are available. Zoom, rotation
and normalized viewport-center coordinates share the durable reading store.
SVG is loaded through an image element, never inserted as executable document
markup. Unsupported/corrupt images display an error.

Only owned open files can be read over IPC. Image reads accept regular files up
to 64 MiB and verify the disk version before and after reading. Blob URLs are
revoked when the surface is closed or evicted. Image documents never create a
Monaco model and text-saving APIs reject them. External file changes reload
automatically, as with other unmodified documents.

`image-reader.spec.ts` checks actual Chromium decoding for every supported
format, read-only behavior, retained bitmap identity, restart restoration, SVG
isolation, changed files and invalid-image errors. `media-tabs.spec.ts` checks
PDF-to-PDF reuse, focused find, hidden resize, LRU eviction and page clamping on
reload; `reading-positions.spec.ts` checks PDF-to-Markdown canvas reuse.

## PDF tab measurement

Build both checkouts, then run:

```sh
npm run bench:pdf-tabs --workspace @setdown/desktop -- --baseline /absolute/installed/baseline --output /absolute/new-results --runs 3
```

The candidate-owned harness alternates baseline/candidate order, launches each
version's own installed Electron, and verifies page 98 canvas pixels and text
plus a nonempty native capture on every return. Markdown and another PDF are
measured separately. Initial open, first return, second return and median of
returns 3–5 remain separate. Timing includes automation, polling and capture
readback; it is not a display presentation timestamp or a claim of zero time.
All runs must complete; an exception produces an incomplete report and failure.
The ordinary/review comparative latency gate remains required as well.
