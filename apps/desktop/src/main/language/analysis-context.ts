import path from 'node:path';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { parse } from 'jsonc-parser';
import type { AnalysisChoice, AnalysisContext, PythonChecking } from '../../core/document/analysis-context';
import { denoProjectIssue } from '../../core/document/analysis-context';
import type { LanguageServerDefinition } from '../../core/document/language-definition';
import { notebookPython } from '../notebook/python-environments';
import { analysisPreferences } from './analysis-preferences';
import type { Options } from './server-registry';
import type { ServerLaunch } from './server-session';
import { serverProfile, type ServerProfile } from './server-definitions';
import { applyPythonProjectSettings, nativePythonConfiguration, pythonProjectSettings, pythonSettingsContext, withLibraryStubs } from './python-project-settings';
import { envImportRoots, pythonEnvFile, pythonEnvFileSetting, readEnvFile } from './python-env-file';
import { libraryStubs } from './python-library-stubs';
import { belongsToProject, declaredPython, pythonPrefix, pythonSource, type FoundPython } from './python-toolchains';

function json(file: string): Record<string, any> | undefined {
  try { if (statSync(file).size <= 1024 * 1024) return parse(readFileSync(file, 'utf8')); } catch { /* Optional metadata. */ }
}
function fileExists(file: string): boolean { try { return statSync(file).isFile(); } catch { return false; } }
function section(value: Record<string, unknown>, key: string): unknown {
  if (Object.hasOwn(value, key)) return value[key];
  return key.split('.').reduce<unknown>((v, k) => v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined, value);
}
function setPython(configuration: Record<string, unknown>, python: string) {
  const outer = configuration.python;
  return { ...configuration, python: { ...(outer && typeof outer === 'object' ? outer : {}), pythonPath: python }, 'python.pythonPath': python };
}
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);
export type AnalysisPlan = { context: AnalysisContext; profile: ServerProfile; args: string[]; inputs: string[]; configuration(settings: Record<string, unknown>): Record<string, unknown> };

/** Builder's context → tooling → launch boundary, using Setdown's existing LSP transport.
 * Discovery reads metadata only. Python selects an unambiguous local environment and TypeScript an installed project SDK;
 * every other project choice remains explicit.
 * The plan used to explain the environment is also the plan used to start its server. */
/** The package manager a JavaScript project is installed with, by what the project itself says:
 * its `packageManager` field, then the lock file in its folder or the folders above it, up to
 * the top of the repository. The order of the lock files is the one of VS Code's npm extension
 * (vendor/vscode/extensions/npm/src/preferred-pm.ts): npm, pnpm, yarn, bun. npm where nothing says. */
export function packageManager(root: string, top: string, pkg?: Record<string, unknown>): 'npm' | 'pnpm' | 'yarn' | 'bun' {
  const named = /^(npm|pnpm|yarn|bun)@/.exec(typeof pkg?.packageManager === 'string' ? pkg.packageManager : '')?.[1];
  if (named) return named as 'npm' | 'pnpm' | 'yarn' | 'bun';
  const locks: [string, 'npm' | 'pnpm' | 'yarn' | 'bun'][] = [['package-lock.json', 'npm'], ['pnpm-lock.yaml', 'pnpm'], ['shrinkwrap.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lockb', 'bun'], ['bun.lock', 'bun']];
  for (let at = root;; at = path.dirname(at)) {
    const found = locks.find(([name]) => existsSync(path.join(at, name)));
    if (found) return found[1];
    if (at === top || path.dirname(at) === at) return 'npm';
  }
}

export class AnalysisContextService {
  private readonly cache = new Map<string, { expires: number; result: Promise<AnalysisPlan> }>();
  /** `pythons` lists the Python environments of this computer for a project folder
   * (`python-toolchains.ts`). Notebooks have a service of their own without it. */
  constructor(private readonly pythons?: (root: string) => Promise<FoundPython[]>) {}
  private readonly found = new Map<string, { expires: number; result: Promise<FoundPython[]> }>();
  invalidate(root?: string): void {
    for (const key of this.cache.keys()) if (!root || key.startsWith(root + '\0')) this.cache.delete(key);
    if (root) this.found.delete(root); else this.found.clear();
  }
  /** One search serves every Python tool of a folder. A search that fails or takes longer than
   * ten seconds leaves the environments Setdown finds itself; its answer serves the next plan. */
  private async environments(root: string, refresh: boolean): Promise<FoundPython[]> {
    if (!this.pythons) return [];
    let search = this.found.get(root);
    if (refresh || !search || search.expires <= Date.now()) {
      search = { expires: Date.now() + 30_000, result: this.pythons(root).catch(() => []) };
      if (this.found.size >= 32) this.found.delete(this.found.keys().next().value!);
      this.found.set(root, search);
    }
    let timer: NodeJS.Timeout | undefined;
    try { return await Promise.race([search.result, new Promise<FoundPython[]>(resolve => { timer = setTimeout(() => resolve([]), 10_000); })]); }
    finally { clearTimeout(timer); }
  }
  async resolve(root: string, reason: string, definition: LanguageServerDefinition, options: Options = {}, refresh = false, notebookPythonOverride?: string): Promise<AnalysisPlan> {
    const preferences = analysisPreferences.get(root);
    const key = root + '\0' + digest([definition, options, preferences, notebookPythonOverride]);
    const existing = this.cache.get(key);
    if (!refresh && existing && existing.expires > Date.now()) return existing.result;
    const result = this.build(root, reason, definition, options, notebookPythonOverride, refresh);
    if (this.cache.size >= 128) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, { expires: Date.now() + 30_000, result });
    try { return await result; } catch (error) { this.cache.delete(key); throw error; }
  }
  private async build(root: string, reason: string, definition: LanguageServerDefinition, options: Options, notebookPythonOverride?: string, refresh = false): Promise<AnalysisPlan> {
    const preferences = analysisPreferences.get(root), profile = serverProfile(definition, options);
    const context: AnalysisContext = { id: '', root, rootReason: reason, environment: 'usable', choices: [], evidence: [], issues: [] };
    let configuration = (settings: Record<string, unknown>): Record<string, unknown> => settings;
    const inputs = new Set<string>(), args = [...(options.args ?? definition.launch.args)];
    const issue = (code: string, message: string, required = false) => { context.issues.push({ code, message }); if (required || context.environment !== 'action-needed') context.environment = required ? 'action-needed' : 'partial'; };
    // An inference from the project's files. The tool has not said that anything is wrong, so it
    // changes no status; it is shown beside a symptom once the tool reports one.
    const hint = (code: string, message: string, command?: { line: string; cwd: string }) => { (context.hints ??= []).push({ code, message, ...(command ? { command } : {}) }); };
    // A change to a watched file starts the analysis again; a file only offered as a choice is not watched.
    const choice = (file: string, source: string, name = path.basename(file), available = fileExists(file), watched = true): AnalysisChoice => {
      const item = { id: digest(file), path: file, source, name, available };
      if (!context.choices.some(c => c.id === item.id)) context.choices.push(item);
      if (watched) inputs.add(file);
      return item;
    };
    if (definition.languages.some(l => l.languageId === 'python')) {
      context.kind = 'python'; context.label = 'Python environment';
      const project = pythonProjectSettings(root), server = /basedpyright/.test(definition.id) ? 'basedpyright' : 'pyright';
      const native = nativePythonConfiguration(root, server);
      const explicitChecking = section(options.settings ?? {}, `${server === 'basedpyright' ? 'basedpyright' : 'python'}.analysis.typeCheckingMode`) !== undefined;
      profile.configuration = applyPythonProjectSettings(profile.configuration, project, server, explicitChecking, preferences['python-checking']);
      context.checking = { mode: section(profile.configuration, `${server === 'basedpyright' ? 'basedpyright' : 'python'}.analysis.typeCheckingMode`) as PythonChecking,
        override: preferences['python-checking'], source: preferences['python-checking'] ? 'Project selection' : explicitChecking ? 'Connection settings' : project.checkingSource ?? 'Setdown default',
        projectConfiguration: native };
      for (const [key, value] of pythonSettingsContext(project, profile.configuration, server, native)) context.evidence.push(`${key}: ${value}`);
      for (const name of ['pyrightconfig.json', 'pyproject.toml', '.vscode/settings.json', '.venv', 'venv']) inputs.add(path.join(root, name));
      const listed = await notebookPython.list(path.join(root, '__setdown_analysis__.py'), root, !!preferences.python);
      for (const candidate of listed.candidates) choice(candidate.path, candidate.source, candidate.name, true);
      // The environments Zed's search finds: those of pyenv, Poetry, Pipenv, Hatch, Pixi, Conda
      // and uv lie outside the project or under names Setdown does not look for. All of them can
      // be chosen. One that was made for this project counts as the project's own, and the rule
      // stays what it was: one environment of the project is used, several are asked about.
      const found = notebookPythonOverride ? [] : await this.environments(root, refresh);
      // An environment is its folder: Setdown's `bin/python` and Zed's `bin/python3.12` are one row.
      const rows = new Map<string, string>(), counted = new Set<string>();
      for (const candidate of listed.candidates) { const prefix = pythonPrefix(candidate); if (!rows.has(prefix)) rows.set(prefix, candidate.path); if (candidate.source === 'Project') counted.add(prefix); }
      const declared = declaredPython(root), projectOwn: { path: string; source: string }[] = [];
      for (const python of found) {
        const prefix = pythonPrefix(python), seen = rows.get(prefix) ?? listed.candidates.find(candidate => candidate.path === python.path)?.path;
        if (!seen) { rows.set(prefix, python.path); choice(python.path, pythonSource(python), python.name, true, false); }
        if (!counted.has(prefix) && belongsToProject(python, root, declared)) { counted.add(prefix); projectOwn.push({ path: seen ?? python.path, source: `${pythonSource(python)} environment` }); }
      }
      const explicit = listed.selectionSource === 'Notebook override' || listed.selectionSource === 'Project selection';
      const local = listed.selectionNeeded ? 2 : listed.selectionSource === 'Project environment' ? 1 : 0;
      const environments = explicit || !projectOwn.length ? listed
        : local + projectOwn.length > 1 ? { ...listed, selected: undefined, selectionNeeded: true }
        : { ...listed, selected: projectOwn[0].path, selectionSource: projectOwn[0].source, selectionNeeded: false };
      const configured = section(profile.configuration, 'python.pythonPath');
      const inherited = (typeof configured === 'string' && configured ? path.resolve(root, configured) : undefined) ?? environments.selected;
      context.selectionSource = notebookPythonOverride ? 'notebook' : preferences.python ? 'project' : configured ? 'connection' : 'automatic';
      if (inherited) context.inherited = choice(inherited, configured ? 'Connection settings' : environments.selectionSource ?? 'Automatic selection');
      const selected = notebookPythonOverride ?? preferences.python ?? inherited;
      if (selected) {
        const item = choice(selected, notebookPythonOverride ? 'Notebook environment' : preferences.python ? 'Project selection' : configured ? 'Connection settings' : environments.selectionSource ?? 'Host environment');
        context.selected = item.id;
        if (!item.available) issue('python-missing', `The selected Python environment is missing: ${selected}. Choose an environment to restore imports.`, true);
        // Retain even a missing explicit choice; never silently substitute a different interpreter.
        profile.configuration = setPython(profile.configuration, selected);
      } else {
        context.unselected = 'None selected';
        if (!environments.selectionNeeded) hint('python-unknown', 'No Python environment is selected for this project, so its dependencies may not be found.');
      }
      // The folders the project's `.env` file adds to `PYTHONPATH`. Microsoft's Python extension
      // reads the file and tells its server; Pyright is told through its analysis paths, after
      // the person's own (`python-env-file.ts`). The file is watched: a change starts the analysis again.
      const envFile = pythonEnvFile(root, section(options.settings ?? {}, pythonEnvFileSetting) !== undefined ? options.settings
        : project.envFile !== undefined ? { [pythonEnvFileSetting]: project.envFile } : undefined);
      const envRoots = envImportRoots(readEnvFile(envFile, process.env), root).extraPaths;
      if (envFile) inputs.add(envFile);
      if (envRoots.length) context.evidence.push(`PYTHONPATH from ${path.relative(root, envFile!) || envFile}: ${envRoots.map(folder => path.relative(root, folder) || '.').join(', ')}`.slice(0, 1000));
      profile.configuration = withLibraryStubs(profile.configuration, server, envRoots);
      // Decided per environment: each interpreter has its own libraries and its own stubs.
      const stubs = selected ? libraryStubs(root, await notebookPython.searchPaths(selected)) : { paths: [], evidence: [] };
      context.evidence.push(...stubs.evidence);
      profile.configuration = withLibraryStubs(profile.configuration, server, stubs.paths);
      inputs.add(path.join(root, 'typings'));
      configuration = settings => {
        const scoped = withLibraryStubs(applyPythonProjectSettings(settings, project, server, explicitChecking, preferences['python-checking']), server, [...envRoots, ...stubs.paths]);
        return selected && (notebookPythonOverride || preferences.python || section(scoped, 'python.pythonPath') === undefined) ? setPython(scoped, selected) : scoped;
      };
      if (!notebookPythonOverride && !preferences.python && !configured && environments.selectionNeeded)
        hint('python-project-environment', 'This project has several Python environments and none is selected.');
      for (const message of project.errors) issue('python-settings', message);
    } else if (definition.id === 'typescript-language-server') {
      context.kind = 'typescript'; context.label = 'TypeScript SDK';
      const bundled = require.resolve('typescript/lib/tsserver.js').replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
      const bundledVersion = json(path.join(path.dirname(bundled), '..', 'package.json'))?.version;
      const bundledChoice = choice(bundled, 'Bundled', `Bundled TypeScript${bundledVersion ? ` ${bundledVersion}` : ''}`);
      let directory = root, project: AnalysisChoice | undefined;
      for (let depth = 0; depth < 64; depth++) {
        const sdk = path.join(directory, 'node_modules/typescript/lib/tsserver.js');
        inputs.add(path.join(directory, 'node_modules/typescript/package.json'));
        if (fileExists(sdk)) {
          const version = json(path.join(path.dirname(sdk), '..', 'package.json'))?.version;
          // In Setdown's own checkout the installed TypeScript is the bundled one.
          if (sdk !== bundled) project = choice(sdk, 'Project', `Project TypeScript${version ? ` ${version}` : ''}`);
          break;
        }
        if (existsSync(path.join(directory, '.git')) || path.dirname(directory) === directory) break;
        directory = path.dirname(directory);
      }
      // serverProfile() always fills in the bundled path; only the connection's own options are an explicit setting.
      const configured = section(options.initializationOptions ?? definition.initializationOptions ?? {}, 'tsserver.path');
      // As in Zed's adapters, a project that installs TypeScript is analysed with that
      // version, so diagnostics match its own `tsc`. TypeScript 7 ships no tsserver.js
      // and is therefore not discovered. Explicit choices still win.
      const automatic = typeof configured === 'string' && configured ? choice(configured, 'Connection settings', 'Configured TypeScript SDK') : project ?? bundledChoice;
      context.selectionSource = preferences.typescript ? 'project' : automatic.source === 'Connection settings' ? 'connection' : 'automatic';
      context.inherited = automatic;
      const selected = preferences.typescript === 'bundled' ? bundled : preferences.typescript ?? automatic.path;
      const item = context.choices.find(c => c.path === selected) ?? choice(selected, 'Project selection', 'Selected TypeScript SDK');
      context.selected = item.id; context.evidence.push(`TypeScript SDK: ${selected}`);
      if (!item.available) issue('typescript-sdk-missing', `The selected TypeScript SDK is missing: ${selected}. Choose the bundled SDK or restore the project SDK.`, true);
      const previous = profile.initializationOptions?.tsserver;
      profile.initializationOptions = { ...profile.initializationOptions, tsserver: { ...(previous && typeof previous === 'object' ? previous : {}), path: selected } };
      for (const name of ['tsconfig.json', 'jsconfig.json', 'package.json']) {
        const file = path.join(root, name); inputs.add(file); if (existsSync(file)) context.evidence.push(`Project configuration: ${file}`);
      }
      // Deno reads its own configuration file and no tsconfig.json. In such a project TypeScript's
      // server knows neither the `Deno` global nor `jsr:` and `npm:` imports, and marks them as
      // errors; VS Code's Deno extension turns the built-in service off there for that reason.
      const deno = ['deno.json', 'deno.jsonc'].map(name => path.join(root, name));
      for (const file of deno) inputs.add(file);
      if (deno.some(existsSync) && !['tsconfig.json', 'jsconfig.json'].some(name => existsSync(path.join(root, name))))
        issue(denoProjectIssue, "This is a Deno project (deno.json). TypeScript's own server reports Deno's globals and imports as errors; Deno's tool understands them.");
      const pkg = json(path.join(root, 'package.json'));
      // The packages a project names are looked for in `node_modules` of its folder and of every
      // folder above it (a workspace installs them at its top). The hint was once given only where
      // the project's folder was itself the top of a repository, so a folder that was downloaded
      // as an archive, and a package inside a repository, got none: the person saw imports
      // underlined in red and no word about why.
      const installed = (() => { for (let at = root;; at = path.dirname(at)) { if (existsSync(path.join(at, 'node_modules'))) return true; if (path.dirname(at) === at) return false; } })();
      if ((pkg?.dependencies || pkg?.devDependencies) && !installed) {
        const line = `${packageManager(root, directory, pkg)} install`;
        hint('typescript-dependencies', `This project's packages are not installed yet: it lists dependencies and has no node_modules folder. "${line}" installs them.`, { line, cwd: root });
      }
    } else if (definition.id === 'clangd') {
      context.kind = 'compilation'; context.label = 'C / C++ build configuration';
      const index = args.findIndex(arg => arg === '--compile-commands-dir' || arg.startsWith('--compile-commands-dir='));
      const configured = index < 0 ? undefined : args[index].slice('--compile-commands-dir='.length) || args[index + 1];
      const directories = new Set([root, path.join(root, 'build'), path.join(root, 'builddir'), path.join(root, 'out/build')]);
      // Literal local presets are useful metadata. Do not evaluate environment macros, includes or scripts.
      for (const name of ['CMakePresets.json', 'CMakeUserPresets.json']) {
        const file = path.join(root, name); inputs.add(file);
        const presets = json(file)?.configurePresets;
        for (const preset of (Array.isArray(presets) ? presets.slice(0, 32) : [])) {
          if (!preset || typeof preset !== 'object') continue;
          if (typeof preset.binaryDir !== 'string') continue;
          const dir = preset.binaryDir.replaceAll('${sourceDir}', root).replaceAll('${presetName}', String(preset.name));
          if (!dir.includes('$')) directories.add(path.resolve(root, dir));
          if (directories.size >= 32) break;
        }
      }
      for (const directory of directories) {
        const database = path.join(directory, 'compile_commands.json'); inputs.add(database);
        if (fileExists(database)) choice(database, 'Detected build', path.relative(root, directory) || 'Project root');
      }
      context.selectionSource = preferences.compilation ? 'project' : configured ? 'connection' : 'automatic';
      const detected = context.choices.find(c => c.path === path.join(root, 'compile_commands.json')) ?? (context.choices.length === 1 ? context.choices[0] : undefined);
      context.inherited = configured ? choice(path.resolve(root, configured, 'compile_commands.json'), 'Connection arguments') : detected;
      const explicit = preferences.compilation ?? (configured ? path.resolve(root, configured, 'compile_commands.json') : undefined);
      const selected = explicit ? choice(explicit, preferences.compilation ? 'Project selection' : 'Connection arguments', path.basename(path.dirname(explicit)))
        : detected;
      if (selected) {
        context.selected = selected.id;
        if (!selected.available) issue('compilation-missing', `The selected compilation database is missing: ${selected.path}. Choose or configure a build.`, true);
        // The selected database changes the actual process argv, not just the status label.
        if (index >= 0) args.splice(index, args[index] === '--compile-commands-dir' ? 2 : 1);
        args.push(`--compile-commands-dir=${path.dirname(selected.path)}`);
        context.evidence.push(`Compilation database: ${selected.path}`);
      } else {
        // clangd also reads `.clangd` and `compile_flags.txt` from every folder above the file, and
        // answers without any of them. Whether it found what a file includes is its to say.
        context.unselected = 'None · clangd defaults';
        if (context.choices.length > 1) hint('compilation-choice', 'Several build configurations were found and none is selected.');
        else if (fileExists(path.join(root, 'compile_flags.txt')) || fileExists(path.join(root, '.clangd')))
          context.evidence.push('clangd project flags are configured; the server interprets them.');
        else hint('compilation-unknown', 'No build configuration was found in this project, so clangd is using its default flags.');
      }
      for (const name of ['.clangd', 'compile_flags.txt', 'CMakeLists.txt', 'meson.build']) inputs.add(path.join(root, name));
      if (fileExists(path.join(root, 'CMakeLists.txt'))) context.preparation = 'cmake';
      else if (fileExists(path.join(root, 'meson.build'))) context.preparation = 'meson';
    } else if (definition.id === 'rust-analyzer' || definition.id === 'gopls') {
      const names = definition.id === 'rust-analyzer' ? ['Cargo.toml', 'Cargo.lock', 'rust-toolchain.toml', 'rust-toolchain', '.cargo/config.toml'] : ['go.work', 'go.mod', 'go.sum'];
      for (const name of names) { const file = path.join(root, name); inputs.add(file); if (fileExists(file)) context.evidence.push(`Toolchain configuration: ${file}`); }
      context.evidence.push('The language server resolves the project toolchain and dependencies. Connection alone does not mean analysis has completed.');
    }
    context.id = digest([root, definition.id, context.selected, context.issues, context.hints, options, preferences]);
    return { context, profile, args, inputs: [...inputs], configuration };
  }
  launch(plan: AnalysisPlan, launch: ServerLaunch, definition: LanguageServerDefinition): ServerLaunch {
    // Bundled Node's entry point was already prefixed by ServerRegistry.
    return { ...launch, args: definition.launch.kind === 'bundledNode' ? [launch.args[0], ...plan.args] : plan.args };
  }
}
