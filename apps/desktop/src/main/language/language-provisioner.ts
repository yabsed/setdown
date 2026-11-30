import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, stat, writeFile, rename } from 'node:fs/promises';
import { languageDefinition } from '../../core/document/language-catalog';
import { supportedTool } from '../../core/document/supported-languages';
import type { LanguageServerDefinition } from '../../core/document/language-definition';
import type { Options } from './server-registry';
import { LanguagePackageStore } from './language-package-store';
import { ZedLanguageHost, validatePreparedServer, type PreparedLanguageServer } from './zed-language-host';
import mason from './catalog/mason.json';
import zed from './catalog/zed.json';
import adapters from './catalog/zed-profiles.json';
import type { RuntimeLanguageCatalog, ZedAdapterBinding } from './runtime-language-catalog';
import type { LanguageCatalogEntry } from '../../protocol/language';

import { mergeLanguageSettings } from './language-settings';
import { isKotlinServer, packageFolder } from './extension-rules';
import { forgetKotlinServer, installedKotlinServers, kotlinServerForRun } from './kotlin-download';
import { programOnPath, SetAsidePrograms, type SetAside } from './program-health';
import { foundPythons, type FoundPython } from './python-toolchains';
import { usable, type Contribution } from './tool-contributions';
import { installedPackageFolder, pinnedNpmPackage, projectHasPackage, projectPackageTools } from './project-package-tools';
import { existsSync } from 'node:fs';
export { mergeLanguageSettings } from './language-settings';

export class AutomaticDownloadsDisabled extends Error {}

// Zed serializes shell environments from a HashMap. Field order must not change
// the identity of a prepared command across host/application restarts.
const orderedEnvironment = (env: NodeJS.ProcessEnv): Record<string, string> => Object.fromEntries(Object.entries(env)
  .filter((entry): entry is [string, string] => typeof entry[1] === 'string').sort(([a], [b]) => a.localeCompare(b)));

/** One installer per package/workspace configuration, shared by simultaneous document opens. */
export class LanguageProvisioner {
  private readonly host: ZedLanguageHost;
  private readonly offlineHost: ZedLanguageHost;
  private readonly packages: LanguagePackageStore;
  private readonly pending = new Map<string, Promise<PreparedLanguageServer>>();
  private readonly installed = new Map<string, string>();
  private inventory?: Promise<{ servers: string[]; languages: string[] }>;
  private loading: Promise<unknown> = Promise.resolve();
  private readonly environments = new Map<string, Promise<NodeJS.ProcessEnv>>();
  private readonly aside: SetAsidePrograms;
  constructor(private readonly directory: string, executable: string, private readonly download: typeof fetch = fetch, private readonly catalog?: RuntimeLanguageCatalog) {
    this.aside = new SetAsidePrograms(path.join(directory, 'programs-set-aside.json'));
    this.host = new ZedLanguageHost(directory, executable);
    this.offlineHost = new ZedLanguageHost(directory, executable, { ...process.env, SETDOWN_LANGUAGE_HOST_OFFLINE: '1' });
    this.packages = new LanguagePackageStore(path.join(directory, 'extensions'), download);
  }
  /** True for a program in Setdown's own folder of tools: a copy Setdown put there. */
  manages(program: string): boolean {
    const relative = path.relative(this.directory, program);
    return relative !== '' && !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative);
  }
  /** A program of this computer that cannot run is passed by from the next start on, and
   * Setdown's own copy of the tool is used (`program-health.ts`). False when nothing changed:
   * the program is Setdown's own, is gone, or was set aside before. */
  setAside(program: string, reason: { detail?: string; lasting: boolean }): Promise<boolean> {
    return this.manages(program) ? Promise.resolve(false) : this.aside.add(program, reason);
  }
  setAsideProgram(program: string): Promise<SetAside | undefined> { return this.aside.find(program); }
  /** The person asked for another try: every program found on this computer is started again,
   * and the newest build of JetBrains' Kotlin server is looked up again instead of remembered. */
  tryProgramsAgain(): Promise<void> {
    forgetKotlinServer(path.join(this.directory, 'extensions', 'work', this.catalog?.binding('kotlin-lsp')?.extension ?? 'kotlin'));
    return this.aside.clear();
  }
  private hostInventory() {
    return this.inventory ??= this.host.request<{ servers: string[]; languages: string[] }>('inventory').catch(error => { this.inventory = undefined; throw error; });
  }
  private binding(definition: LanguageServerDefinition) {
    return this.catalog?.binding(definition.id) ?? (adapters.bindings as ZedAdapterBinding[]).find(binding => binding.id === definition.id);
  }
  private adapterName(definition: LanguageServerDefinition, servers: string[]) {
    const names = [definition.id, definition.provenance?.profile, definition.launch.kind === 'native' ? definition.launch.command : undefined];
    return servers.find(name => names.includes(name));
  }
  async usesZed(definition: LanguageServerDefinition): Promise<boolean> {
    return !!this.binding(definition) || !!this.adapterName(definition, (await this.hostInventory()).servers);
  }
  projectEnvironment(root: string, inherited: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> {
    const env = orderedEnvironment(inherited);
    const key = JSON.stringify([root, env]);
    let pending = this.environments.get(key);
    if (!pending) {
      pending = this.host.request<Record<string, string>>('environment', { root, env,
        inheritEnvironment: !!(env.VIRTUAL_ENV || env.CONDA_PREFIX || env.SETDOWN_LSP_INHERIT_ENV === '1') });
      this.environments.set(key, pending);
      void pending.catch(() => this.environments.delete(key));
    }
    return pending;
  }
  resetEnvironment(): void { this.environments.clear(); }
  /** The Python environments on this computer, as Zed finds and orders them for this folder (`python-toolchains.ts`). */
  async pythonEnvironments(root: string, inherited: NodeJS.ProcessEnv): Promise<FoundPython[]> {
    return foundPythons(await this.host.request('toolchains', { root, language: 'Python', env: orderedEnvironment(inherited) }));
  }
  rank(definition: LanguageServerDefinition, languageId: string): number {
    if (supportedTool(languageId) === definition.id) return -1;
    const order = (this.catalog?.definition(languageId)??languageDefinition(languageId))?.servers ?? [];
    const index = order.findIndex(id => id === definition.id || id === definition.provenance?.profile || definition.launch.kind === 'native' && id === definition.launch.command);
    return index < 0 ? order.length + 1 : index;
  }
  canPrepare(definition: LanguageServerDefinition): boolean {
    return !!definition.automatic && (!!this.catalog?.binding(definition.id) || adapters.bindings.some(b => b.id === definition.id)
      || mason.packages.some(p => p.id === definition.id && p.source.id.startsWith('pkg:npm/'))
      || ['clangd','rust-analyzer','gopls','yaml-language-server','bash-language-server','vscode-css-language-server','vscode-json-language-server','ruff','ty','pyrefly','basedpyright','vtsls','eslint','tailwindcss-language-server'].includes(definition.id));
  }
  async installation(id: string): Promise<LanguageCatalogEntry['preparation']> {
    try {
      const saved = JSON.parse(await readFile(path.join(this.directory, 'installations', id + '.json'), 'utf8'));
      if (!Array.isArray(saved.files) || !saved.files.length) return;
      for (const file of saved.files) {
        const current = await stat(file.path);
        if (!current.isFile() || current.size !== file.size || current.mtimeMs !== file.mtime) return;
      }
      return { state: 'ready', source: 'managed', executable: saved.executable };
    } catch { return undefined; }
  }
  private async recordInstallation(id: string, executable: string, files: Array<{ path: string; size: number; mtime: number }>): Promise<void> {
    const directory = path.join(this.directory, 'installations'); await mkdir(directory, { recursive: true });
    const file = path.join(directory, id + '.json'), staging = file + '.' + randomUUID();
    await writeFile(staging, JSON.stringify({ executable, files }), { mode: 0o600 }); await rename(staging, file);
  }
  prepare(definition: LanguageServerDefinition, languageId: string, root: string, env: NodeJS.ProcessEnv, options: Options,
    progress?: (message: string) => void): Promise<PreparedLanguageServer> {
    env = orderedEnvironment(env);
    const key = JSON.stringify([definition.id,languageId,root,env,options]);
    let pending = this.pending.get(key);
    if (!pending) {
      pending = this.cachedResolve(definition,languageId,root,env,options,progress).finally(() => this.pending.delete(key));
      this.pending.set(key,pending);
    }
    return pending;
  }
  private async cachedResolve(definition: LanguageServerDefinition, languageId: string, root: string, env: NodeJS.ProcessEnv, options: Options,
    progress?: (message: string) => void): Promise<PreparedLanguageServer> {
    const binding=this.catalog?.binding(definition.id)??adapters.bindings.find(b=>b.id===definition.id);
    const pkg=binding&&(this.catalog?.package(binding.extension)??zed.packages.find(p=>p.id===binding.extension));
    const inputs=await Promise.all([...new Set([...definition.rootMarkers,'package.json','package-lock.json','pnpm-lock.yaml','yarn.lock'])].map(async name=>{
      try{const value=await stat(path.join(root,name));return [name,value.size,value.mtimeMs];}catch{return [name];}
    }));
    const { automaticInstall: _downloadPolicy, ...launchOptions } = options;
    const receiptFor = (options: Options) => path.join(this.directory, 'launches', createHash('sha256').update(JSON.stringify([definition,languageId,root,env,options,pkg?.sha256,inputs])).digest('hex') + '.json');
    const receipt = receiptFor(launchOptions);
    // Download policy does not change the installed command. Read legacy receipts
    // too, so turning downloads off never discards a previously validated install.
    let cached: PreparedLanguageServer | undefined;
    for (const candidate of new Set([receipt, receiptFor(options), ...[true, false].flatMap(automaticInstall => [receiptFor({ ...launchOptions, automaticInstall }), receiptFor({ automaticInstall, ...launchOptions })])])) try {
      if((await stat(candidate)).size>4*1024*1024)throw Error('Invalid launch receipt');
      const saved=JSON.parse(await readFile(candidate,'utf8')) as {version:number;prepared:PreparedLanguageServer;files:Array<{path:string;size:number;mtime:number}>};
      if(saved.version!==1 || !saved.files.length)throw Error('Invalid launch receipt');
      for(const file of saved.files){const current=await stat(file.path);if(!current.isFile() || current.size!==file.size || current.mtimeMs!==file.mtime)throw Error('Installed server changed');}
      const prepared = validatePreparedServer(saved.prepared);
      await this.recordInstallation(definition.id, prepared.executable, saved.files).catch(() => {});
      cached = prepared; break;
    }catch{/* A missing or stale receipt is repaired through the actual adapter. */}
    // Ask Zed again before reusing a managed command: a worktree may have gained
    // its own toolchain or external installation since its last connection.
    let resolved: PreparedLanguageServer;
    try { resolved = await this.resolve(definition,languageId,root,env,options,progress); }
    catch (error) {
      if (cached) return cached;
      throw error;
    }
    const prepared={...resolved,env:Object.fromEntries(Object.entries(resolved.env??{}).filter(([key])=>!['NODE_OPTIONS','NODE_PATH','ELECTRON_RUN_AS_NODE'].includes(key)))};
    const managed=(file:string)=>{const relative=path.relative(this.directory,file);return relative!=='' && !relative.startsWith('..'+path.sep) && relative!=='..' && !path.isAbsolute(relative);};
    const paths=[prepared.executable,...prepared.args.filter(arg=>path.isAbsolute(arg)&&managed(arg))];
    if(paths.some(managed)) {
      const files=(await Promise.all(paths.map(async file=>{try{const info=await stat(file);return info.isFile()?{path:file,size:info.size,mtime:info.mtimeMs}:undefined;}catch{return undefined;}}))).filter((value):value is {path:string;size:number;mtime:number}=>!!value);
      const overrides=Object.fromEntries(Object.entries(prepared.env??{}).filter(([key,value])=>value!==env[key]&&!['NODE_OPTIONS','NODE_PATH','ELECTRON_RUN_AS_NODE'].includes(key)));
      // What was passed by this time is not part of the command: a receipt is read when the tool cannot be asked.
      const { instead: _instead, ...command } = prepared;
      await mkdir(path.dirname(receipt),{recursive:true});await writeFile(receipt,JSON.stringify({version:1,prepared:{...command,env:overrides},files}),{mode:0o600});
      await this.recordInstallation(definition.id, prepared.executable, files);
    }
    return prepared;
  }
  private async resolve(definition: LanguageServerDefinition, languageId: string, root: string, env: NodeJS.ProcessEnv, options: Options,
    progress?: (message: string) => void): Promise<PreparedLanguageServer> {
    const inventory = await this.hostInventory();
    let server = this.adapterName(definition, inventory.servers);
    const binding = this.binding(definition);
    const downloads = options.automaticInstall !== false;
    const disabled = () => new AutomaticDownloadsDisabled(`${definition.name} has no usable external executable or prepared project cache. Automatic downloads are disabled. Choose an executable or enable downloads in Language Support.`);
    // JetBrains' Kotlin server is started as its Zed extension starts it, by rules carried over from
    // zed-extensions/kotlin 0.3.5 (the version the catalog installs):
    //   src/language_servers/kotlin_lsp.rs `language_server_binary_path`: a `kotlin-lsp` on PATH is used before any download;
    //   src/kotlin.rs `language_server_command`: the program with `--stdio`, no environment;
    //   `language_server_workspace_configuration`: the tool's settings under "kotlin"; no options at startup.
    // The extension itself is not asked, for two reasons. Its own download reads no checksum and
    // takes the build GitHub's release list names, which lags behind the builds JetBrains
    // publishes; Setdown finds the newest build, verifies it and puts it in the extension's
    // folder (`kotlin-download.ts`). And it starts a `kotlin-lsp` on PATH whatever its state: an
    // old build there ends at once with "This build of kotlin-server has expired", at every
    // start. Such a program is set aside (`program-health.ts`) and Setdown's copy is started.
    // A failure of the download is the person's to read: nothing unverified is started. Without
    // download permission the newest server that is already here is used, and the network is
    // not asked. The extension's package is not needed for any of it, so it is not loaded first.
    if (binding && isKotlinServer(definition)) {
      const start = (program: string, instead?: PreparedLanguageServer['instead']): PreparedLanguageServer => ({ executable: program, args: ['--stdio', ...(options.args ?? [])], env: {},
        languageId: binding.languageIds?.[languageId as keyof typeof binding.languageIds] ?? 'kotlin',
        settings: mergeLanguageSettings({ kotlin: options.settings ?? definition.settings }, definition.settings, options.settings),
        initializationOptions: mergeLanguageSettings({}, definition.initializationOptions, options.initializationOptions), ...(instead ? { instead } : {}) });
      const local = await programOnPath('kotlin-lsp', env, root), aside = local ? await this.aside.find(local) : undefined;
      if (local && !aside) return start(local);
      const work = path.join(this.directory, 'extensions', 'work', binding.extension);
      const found = downloads ? await kotlinServerForRun({ work, fetch: this.download,
        progress: (received, total) => progress?.(`Downloading ${definition.name}… ${total ? `${Math.floor(received / total * 100)}%` : `${Math.round(received / 1e6)} MB`}`) })
        : (await installedKotlinServers(work))[0];
      // Downloads are off and no copy is here: the program of this computer is all there is, and its own words say why it does not run.
      if (!found) { if (local) return start(local); throw disabled(); }
      return start(found.program, local ? { program: local, ...(aside?.detail ? { detail: aside.detail } : {}) } : undefined);
    }
    if (!server && binding) {
      // WASI extensions own their installation logic and may invoke package
      // managers. Without download permission only a validated receipt is used.
      if (!downloads) throw disabled();
      const pkg = this.catalog?.package(binding.extension)??zed.packages.find(p=>p.id===binding.extension)!;
      await this.packages.ensure(pkg);
      // Serializing the full retained inventory prevents Zed's sync operation from unloading peers.
      const load = this.loading.catch(()=>{}).then(async () => {
        this.installed.set(pkg.id,pkg.version);
        await this.host.request('extensions', {extensions:[...this.installed].map(([id,version])=>({id,version}))});
      });
      this.loading = load; await load; server = binding.server;
    }
    const language = this.catalog?.definition(languageId)??languageDefinition(languageId);
    // An extension that starts its tool out of the project's packages and installs none is given
    // Setdown's copy where the project has none (`project-package-tools.ts`).
    const supplied = server && binding && downloads ? await this.suppliedPackage(server, root, options.initializationOptions ?? definition.initializationOptions, progress) : {};
    if (server) {
      const name = binding?.languages[languageId as keyof typeof binding.languages]
        ?? inventory.languages.find(name => [language?.zedName,language?.name,language?.grammar,language?.label,languageId].some(candidate=>candidate?.toLowerCase()===name.toLowerCase()))
        ?? language?.zedName ?? language?.label ?? languageId;
      const request = {server,language:name,root,allowBinaryDownload:downloads,env:Object.fromEntries(Object.entries(env).filter((e): e is [string,string] => typeof e[1] === 'string')),
        settings:{[server]:{settings:options.settings??definition.settings,initialization_options:{...(options.initializationOptions??definition.initializationOptions),...supplied}}}};
      let prepared = await (downloads ? this.host : this.offlineHost).prepare(request,progress).catch(error => {
          if (!downloads && /downloading language servers disabled/i.test(String(error))) throw disabled();
          throw error;
        });
      // Zed's adapters start a program of this computer before they download their own
      // (`LspAdapter::check_if_user_installed`). One that was found unable to run is passed by:
      // the adapter is asked again without it and prepares the next program of that name or its
      // own copy. Where it has no other, the program is started and its failure is shown.
      //
      // A computer can hold several programs of one name, and each can be one that does not run:
      // rustup's `rust-analyzer` without its component hands over to the next `rust-analyzer` on
      // PATH. Every program that was set aside is passed by, until the adapter names one that was
      // not or its own copy. Asking with only the first one skipped gave the second, which was set
      // aside too, and the first was then started again although Setdown's copy was installed.
      const first = prepared, skipped: string[] = [];
      let aside = this.manages(prepared.executable) ? undefined : await this.aside.find(prepared.executable);
      const reason = aside;
      while (aside && skipped.length < 8) {
        skipped.push(prepared.executable);
        const other = await (downloads ? this.host : this.offlineHost).prepare({ ...request, skipPrograms: [...skipped] }, progress).catch((error: unknown) => {
          // The programs of this computer do not run and Setdown may not download its own: that
          // is said, beside the button that allows it, instead of starting what is known to fail.
          if (!downloads && /downloading language servers disabled/i.test(String(error))) throw disabled();
          return undefined;
        });
        if (!other || skipped.includes(other.executable)) { prepared = first; break; }
        prepared = other;
        aside = this.manages(other.executable) ? undefined : await this.aside.find(other.executable);
        if (!aside) prepared = { ...other, instead: { program: first.executable, ...(reason?.detail ? { detail: reason.detail } : {}) } };
      }
      // Eight programs of one name that all fail: the first is started and its failure is shown.
      if (aside) prepared = first;
      // Adapter arguments can contain the server script or transport switches.
      // Keep that launch command intact and append only explicit user options.
      return { ...prepared, args: [...prepared.args, ...(options.args ?? [])], languageId:binding?.languageIds?.[languageId]??prepared.languageId,settings:mergeLanguageSettings(prepared.settings,definition.settings,options.settings),
        initializationOptions:mergeLanguageSettings(prepared.initializationOptions,definition.initializationOptions,options.initializationOptions) };
    }
    if (!downloads) throw disabled();
    const source = mason.packages.find(p=>p.id===definition.id)?.source.id;
    if (source?.startsWith('pkg:npm/') && definition.launch.kind === 'native') {
      const at = source.lastIndexOf('@'), pkg = decodeURIComponent(source.slice(8,at)), version=source.slice(at+1).split('?')[0];
      const prepared = validatePreparedServer(await this.host.request<PreparedLanguageServer>('npm',{package:pkg,version,command:definition.launch.command},progress));
      return {...prepared,args:[...prepared.args,...(options.args??definition.launch.args)],languageId:protocolLanguageId(languageId),
        settings:options.settings??definition.settings,initializationOptions:options.initializationOptions??definition.initializationOptions??{}};
    }
    throw Error(`No automatic installer is available for ${definition.name}. Configure its executable in Language Support.`);
  }
  private async suppliedPackage(server: string, root: string, written: Record<string, unknown> | undefined, progress?: (message: string) => void): Promise<Record<string, string>> {
    const tool = projectPackageTools[server];
    if (!tool || written?.[tool.option] !== undefined || projectHasPackage(root, tool)) return {};
    const pinned = pinnedNpmPackage(tool.mason);
    if (!pinned || pinned.package !== tool.package) return {};
    // The host says nothing while npm works; a first installation takes several seconds.
    if (!existsSync(path.join(this.directory, 'npm', pinned.package.replaceAll('/', '--'), pinned.version, 'node_modules', ...pinned.package.split('/'), 'package.json'))) progress?.(`Downloading ${pinned.package}…`);
    const installed = validatePreparedServer(await this.host.request<PreparedLanguageServer>('npm', { package: pinned.package, version: pinned.version, command: pinned.command }, progress));
    const folder = installed.args[0] && installedPackageFolder(installed.args[0], tool.package);
    return folder ? { [tool.option]: folder } : {};
  }
  private bindings(): ZedAdapterBinding[] { return this.catalog?.bindings ?? adapters.bindings as ZedAdapterBinding[]; }
  private contributorsFile() { return path.join(this.directory, 'contributors.json'); }
  /** Which extensions added something to which tool the last time they were asked. */
  private async contributors(): Promise<Record<string, string[]>> {
    try {
      const saved = JSON.parse(await readFile(this.contributorsFile(), 'utf8'));
      if (saved?.version !== 1 || !saved.tools || typeof saved.tools !== 'object' || Array.isArray(saved.tools)) return {};
      return Object.fromEntries(Object.entries(saved.tools as Record<string, unknown>).filter((entry): entry is [string, string[]] =>
        Array.isArray(entry[1]) && entry[1].length <= 256 && entry[1].every(id => typeof id === 'string' && /^[a-z0-9][a-z0-9._-]{0,127}$/.test(id))));
    } catch { return {}; }
  }
  /** Loads an extension whose package is already on this computer in the catalog's version. Nothing is downloaded. */
  private async loadPresent(id: string): Promise<void> {
    if (this.installed.has(id)) return;
    const pkg = this.catalog?.package(id) ?? zed.packages.find(p => p.id === id);
    if (!pkg || !await this.packages.present(pkg)) return;
    const load = this.loading.catch(() => {}).then(async () => {
      this.installed.set(pkg.id, pkg.version);
      await this.host.request('extensions', { extensions: [...this.installed].map(([id, version]) => ({ id, version })) })
        .catch(error => { this.installed.delete(pkg.id); throw error; });
    });
    this.loading = load; await load;
  }
  /** What the extensions add to tools they did not set up (`tool-contributions.ts`): Vue's
   * extension tells TypeScript's server to load Vue's plugin. `servers` are the names Zed knows
   * the tools by. An extension answers only once it is loaded, so the ones that answered before
   * are loaded again when their package is still on this computer; nothing is downloaded for it.
   * An answer that names a folder or a package that is not there is left out: the extension's
   * own tool has not been set up yet. */
  async contributions(servers: string[], root: string, env: NodeJS.ProcessEnv): Promise<Record<string, Contribution[]>> {
    const known = await this.contributors();
    for (const id of new Set(servers.flatMap(server => known[server] ?? []))) await this.loadPresent(id).catch(() => {});
    await this.loading.catch(() => {});
    if (!this.installed.size) return {};
    const answered = await this.host.request<Record<string, Contribution[]>>('contributions', { servers, root, env: orderedEnvironment(env) });
    const found = (location: string, name?: string) => existsSync(location) && (!name || !!packageFolder(location, name));
    const result: Record<string, Contribution[]> = {};
    const extension = (server: string) => this.bindings().find(binding => binding.server === server)?.extension;
    let changed = false;
    for (const server of servers) {
      const all = Array.isArray(answered?.[server]) ? answered[server].filter(item => item && typeof item.server === 'string') : [];
      result[server] = all.filter(item => usable(item, found));
      // An extension that answered once stays on the list. Whether it answers depends on the
      // project (Astro's reads the project's package.json), so silence for one project says
      // nothing about the next. A listed extension whose package is gone is simply not loaded.
      const ids = [...new Set([...(known[server] ?? []), ...all.flatMap(item => extension(item.server) ?? [])])].sort();
      if (JSON.stringify(ids) !== JSON.stringify([...(known[server] ?? [])].sort())) { changed = true; if (ids.length) known[server] = ids; else delete known[server]; }
    }
    if (changed) {
      const file = this.contributorsFile(), staging = file + '.' + randomUUID();
      await writeFile(staging, JSON.stringify({ version: 1, tools: known }), { mode: 0o600 }).then(() => rename(staging, file)).catch(() => {});
    }
    return result;
  }
  dispose(): void { this.host.dispose(); this.offlineHost.dispose(); this.environments.clear(); }
  async highlight(languageId: string, text: string): Promise<Array<[number,number,string]>> {
    const grammar = (this.catalog?.definition(languageId)??languageDefinition(languageId))?.treeSitter;
    if (!grammar) return [];
    const pkg = this.catalog?.package(grammar.extension)??zed.packages.find(pkg=>pkg.id===grammar.extension);
    if (!pkg) throw Error('Language grammar package is unavailable.');
    await this.packages.ensure(pkg);
    return this.host.request('highlight',{...grammar,text});
  }
}
/** Syntax dialects retain their editor IDs; the protocol uses the server's base language. */
export function protocolLanguageId(id: string): string {
  const language = languageDefinition(id);
  return language?.grammar === 'yaml' ? 'yaml' : id;
}
