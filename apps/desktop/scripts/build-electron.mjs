import { build } from 'esbuild';
import { copyFile, cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { officeViewerNotices } from './office-viewer-notices.mjs';

const shared = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  sourcemap: true,
  external: ['sharp', 'electron', 'jsonc-parser', 'crossnote', '@parcel/watcher', '@vscode/ripgrep', 'node-pty', '@xterm/headless', '@xterm/addon-serialize', 'electron-chrome-extensions', 'electron-chrome-web-store', 'turndown', 'turndown-plugin-gfm', 'sanitize-html', 'katex', 'pyright', 'basedpyright', 'typescript', 'typescript-language-server'],
};
await mkdir('dist-electron', { recursive: true });
await import('./build-language-host.mjs');
await import('./build-video-host.mjs');
await copyFile('../../LICENSE', 'dist-electron/SETDOWN-LICENSE.txt');
// The schema files VS Code's extensions bring for JSON files; the JSON server reads them from disk.
await rm('dist-electron/json-schemas', { recursive: true, force: true });
await cp('src/main/language/catalog/json-schemas', 'dist-electron/json-schemas', { recursive: true });
await copyFile('src/core/project/upstream/VSCODE-LICENSE', 'dist-electron/VSCODE-GIT-LICENSE');
await copyFile('src/core/project/upstream/NOTICE', 'dist-electron/VSCODE-GIT-NOTICE');
// Retire outputs from builds that included the removed document editor.
await Promise.all(['hwp', 'hwp-preload.cjs', 'hwp-preload.cjs.map'].map(file =>
  rm(`dist-electron/${file}`, { recursive: true, force: true })));
await Promise.all([
  build({ ...shared, entryPoints: ['src/launcher/main.ts'], outfile: 'dist-electron/launcher.cjs', format: 'cjs' }),
  build({ ...shared, entryPoints: ['src/browser-runtime/tab-drag-preload.ts'], outfile: 'dist-electron/tab-drag-preload.cjs', format: 'cjs' }),
  build({ ...shared, entryPoints: ['src/image-export-runtime/preload.ts'], outfile: 'dist-electron/image-export-preload.cjs', format: 'cjs' }),
  build({ ...shared, entryPoints: ['src/office-export-runtime/preload.ts'], outfile: 'dist-electron/office-export-preload.cjs', format: 'cjs' }),
  build({ bundle: true, platform: 'browser', target: 'chrome120', format: 'iife', entryPoints: ['src/image-export-runtime/index.ts'], outfile: 'dist-electron/image-export.js' }),
  copyFile('src/image-export-runtime/index.html', 'dist-electron/image-export.html'),
  build({ ...shared, entryPoints: ['src/main/main.ts'], outfile: 'dist-electron/main.cjs', format: 'cjs' }),
  build({ ...shared, entryPoints: ['src/preload/index.ts'], outfile: 'dist-electron/preload.cjs', format: 'cjs' }),
  build({ ...shared, entryPoints: ['src/main/preview/render-worker.ts'], outfile: 'dist-electron/render-worker.cjs', format: 'cjs' }),
  // Rendered block alignment/emphasis is also CPU work, not window/IPC work.
  build({ ...shared, entryPoints: ['src/main/preview/review-render-worker.ts'], outfile: 'dist-electron/review-render-worker.cjs', format: 'cjs' }),
  build({ ...shared, entryPoints: ['src/preview-runtime/preload.ts'], outfile: 'dist-electron/preview-preload.cjs', format: 'cjs' }),
  build({ bundle: true, platform: 'browser', target: 'chrome120', format: 'iife',
    entryPoints: ['src/preview-runtime/bridge.ts'], outfile: 'dist-electron/preview-bridge.js',
    sourcemap: false, legalComments: 'none' }),
]);

await copyFile('src/main/notebook/kernel-bridge.py', 'dist-electron/kernel-bridge.py');
// Loaded by Node before the Pyright server, so it is a file of its own (`pyright-thread.ts`).
await copyFile('src/main/language/pyright-thread-entry.cjs', 'dist-electron/pyright-thread-entry.cjs');
await copyFile('src/main/windows/x11-pinch.py', 'dist-electron/x11-pinch.py');
await copyFile('src/main/files/file-manager-dbus.py', 'dist-electron/file-manager-dbus.py');
await copyFile('src/main/files/x11-file-drag.py', 'dist-electron/x11-file-drag.py');
await copyFile('src/main/video/video-mpris.py', 'dist-electron/video-mpris.py');
await copyFile('src/main/notebook/notebook-inspect.py', 'dist-electron/notebook-inspect.py');

await import('./build-browser.mjs');
await (await import('./build-python-stubs.mjs')).buildPythonStubs();

await copyFile('src/main/language/catalog/MASON-LICENSE', 'dist-electron/MASON-LICENSE');
await copyFile('scripts/language-profiles/upstream/HELIX-LICENSE', 'dist-electron/HELIX-LICENSE');
await copyFile('scripts/language-profiles/NOTICE', 'dist-electron/HELIX-PROFILES-NOTICE');
await copyFile('src/core/theme/upstream/VSCODE-LICENSE', 'dist-electron/VSCODE-THEME-LICENSE');
await copyFile('src/core/theme/upstream/NOTICE', 'dist-electron/VSCODE-THEME-NOTICE');

for (const license of ['GITHUB-THEME-LICENSE', 'NIGHT-OWL-LICENSE', 'DRACULA-LICENSE', 'ATOM-ONE-LIGHT-LICENSE', 'SHIKI-THEMES-LICENSE', 'COMMUNITY-THEMES-NOTICE']) {
  await copyFile(`src/core/theme/upstream/${license}`, `dist-electron/${license}`);
}
await copyFile('src/core/files/SETI-NOTICE.txt', 'dist-electron/SETI-NOTICE.txt');
// The renderer bundles File Viewer's Office renderers and their parsing workers.
await writeFile('dist-electron/OFFICE-VIEWER-NOTICES.txt', officeViewerNotices());
