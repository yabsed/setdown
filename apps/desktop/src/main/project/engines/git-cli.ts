import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { canonicalPath } from '../../documents/file-system';
import { MAX_TEXT_FILE_BYTES } from '../../../core/document/text-codec';
import { parseIgnoreCheck } from '../../../core/project/upstream/git-resource';
import type { GitRun } from '../../../core/project/git-outcome';

const exec = promisify(execFile);
const MAX_OUTPUT_BYTES = 4_000_000;

export type GitProcessOptions = {
  /** Milliseconds before the process is stopped; 0 or absent lets it run until it ends. */
  timeout?: number;
  input?: string;
  /** Stops the process when aborted; the run then reports `cancelled`. */
  signal?: AbortSignal;
  /** The latest line of Git's progress meter, as it changes. */
  progress?(line: string): void;
};

/** Narrow adapter around Git; binary-safe reads are decoded by document policy. */
export class GitCli {
  private constructor(
    readonly workingDirectory: string,
    readonly repositoryRoot: string,
  ) {}

  static async connect(workingDirectory: string): Promise<GitCli | null> {
    try {
      const repositoryRoot = (await run(workingDirectory, ['rev-parse', '--show-toplevel'])).trim();
      return repositoryRoot ? new GitCli(canonicalPath(repositoryRoot), canonicalPath(repositoryRoot)) : null;
    } catch (error) {
      if (/not a git repository/i.test(String(error))) return null;
      throw error;
    }
  }

  static run(workingDirectory: string, args: string[], timeout?: number): Promise<string> {
    return run(workingDirectory, args, timeout);
  }

  private directory: Promise<string> | undefined;
  /** This worktree's own Git directory, where Git keeps the state of a merge or rebase in progress. */
  gitDirectory(): Promise<string> {
    this.directory ??= run(this.workingDirectory, ['rev-parse', '--absolute-git-dir']).then((output) => output.trim())
      .catch((error) => { this.directory = undefined; throw error; });
    return this.directory;
  }

  run(args: string[], timeout?: number): Promise<string> {
    return run(this.workingDirectory, args, timeout);
  }

  /** Runs an action and returns everything about how it ended; a failure is a result, not an exception. */
  execute(args: string[], options?: GitProcessOptions): Promise<GitRun> {
    return runGitProcess(this.workingDirectory, args, options);
  }

  stage(paths: string[]): Promise<string> {
    // Large binaries and clean filters can legitimately exceed the read timeout.
    // NUL stdin avoids command-line limits and preserves literal filenames.
    return paths.length
      ? run(this.workingDirectory, ['add', '--pathspec-from-file=-', '--pathspec-file-nul'], 0, `${paths.join('\0')}\0`)
      : run(this.workingDirectory, ['add', '-A', '--', '.'], 0);
  }

  checkIgnore(paths: string[]): Promise<string[]> {
    if (!paths.length) return Promise.resolve([]);
    return new Promise((resolve, reject) => {
      const child = execFile('git', ['check-ignore', '-v', '-z', '--stdin'], {
        cwd: this.workingDirectory, encoding: 'utf8', timeout: 10_000, maxBuffer: 4_000_000,
        env: { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' },
      }, (error, stdout, stderr) => {
        if (error && error.code !== 1) reject(new Error(stderr.trim() || error.message));
        else resolve(error ? [] : parseIgnoreCheck(stdout));
      });
      // NUL transport preserves spaces, newlines, leading dashes and Unicode.
      child.stdin?.on('error', reject);
      child.stdin?.end(`${paths.join('\0')}\0`, 'utf8');
    });
  }

  async objectExists(specification: string): Promise<boolean> {
    try {
      await exec('git', ['rev-parse', '--verify', '--quiet', specification], {
        cwd: this.workingDirectory, timeout: 10_000, env: { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' },
      });
      return true;
    } catch (error) {
      if ((error as { code?: number }).code === 1) return false;
      throw error;
    }
  }

  async runBytes(args: string[], timeout = 10_000, maxBytes = MAX_TEXT_FILE_BYTES): Promise<Buffer> {
    const { stdout } = await exec('git', ['--literal-pathspecs', ...args], {
      cwd: this.workingDirectory, encoding: 'buffer', timeout,
      maxBuffer: maxBytes + 1,
      env: { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' },
    });
    return stdout;
  }
}

async function run(workingDirectory: string, args: string[], timeout = 10_000, input?: string): Promise<string> {
  try {
    const task = exec('git', ['--literal-pathspecs', ...args], {
      cwd: workingDirectory,
      encoding: 'utf8',
      timeout,
      maxBuffer: 4_000_000,
      env: { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' },
    });
    if (input !== undefined) {
      // A Git startup failure can close stdin first; its exit error below owns
      // the useful diagnostic instead of an unhandled EPIPE from the stream.
      task.child.stdin?.on('error', () => {});
      task.child.stdin?.end(input, 'utf8');
    }
    const { stdout } = await task;
    return stdout;
  } catch (error) {
    const failure = error as Error & { stderr?: string; code?: string | number; killed?: boolean; signal?: string };
    const detail = failure.stderr?.trim();
    const message = detail || (failure.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
      ? `Git ${args[0]} produced more output than could be read.`
      : failure.killed && timeout > 0 ? `Git ${args[0]} did not finish within ${timeout / 1000} seconds.`
      : `Git ${args[0]} failed${failure.code !== undefined ? ` (${failure.code})` : ''}.`);
    // Node's default error embeds every argument, which can fill the sidebar
    // with hundreds of filenames while hiding the actual reason for failure.
    throw Object.assign(new Error(message), { cause: error, code: failure.code, stderr: detail ?? '', args });
  }
}

/** What a failed read left behind, in the shape the failure descriptions take. */
export function gitRunOf(error: unknown): GitRun {
  const failure = error as { message?: string; stderr?: string; code?: string | number; args?: string[] };
  return {
    args: failure.args ?? [], stdout: '', stderr: failure.stderr || String(failure.message ?? error),
    exitCode: typeof failure.code === 'number' ? failure.code : null,
    ...(typeof failure.code === 'string' && /^E[A-Z]+$/.test(failure.code) ? { spawnError: failure.code } : {}),
    durationMs: 0,
  };
}

/**
 * Environment of a Git action. LC_ALL=C keeps Git's messages in the wording the failure
 * descriptions match. No terminal is attached, so nothing may wait for one: prompts are off,
 * and the editors Git would open for a merge or rebase message accept the prepared text
 * (VS Code's `GIT_EDITOR=true` for `rebase --continue`, vendor/vscode/extensions/git/src/git.ts).
 */
export function gitActionEnvironment(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...base, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true',
    GIT_MERGE_AUTOEDIT: 'no', GIT_PAGER: 'cat' };
}

/**
 * Runs one Git action to its end. There is no default time limit: hooks, signing prompts and
 * large transfers legitimately take minutes, and stopping Git part-way is what leaves lock files
 * behind. A person stops it with the signal instead.
 */
export function runGitProcess(workingDirectory: string, args: string[], options: GitProcessOptions = {}): Promise<GitRun> {
  // Paths in Git's messages stay readable: without this, any non-ASCII name is printed as octal escapes.
  const full = ['--literal-pathspecs', '-c', 'core.quotePath=false', ...args];
  const started = Date.now();
  return new Promise((resolve) => {
    const result: GitRun = { args: full, stdout: '', stderr: '', exitCode: null, durationMs: 0 };
    let settled = false, size = 0, timer: ReturnType<typeof setTimeout> | undefined, line = '';
    const finish = (change: Partial<GitRun>) => {
      if (settled) return;
      settled = true; clearTimeout(timer); options.signal?.removeEventListener('abort', cancel);
      resolve({ ...result, ...change, durationMs: Date.now() - started });
    };
    if (options.signal?.aborted) { finish({ cancelled: true }); return; }
    // stdin is closed unless text is piped in, as in VS Code: a command that reads it can never wait for a person.
    // Its own session: stopping the action also stops the hook, ssh or helper Git started, and
    // ssh finds no terminal of the launching shell to wait on for a passphrase nobody can see.
    const grouped = process.platform !== 'win32';
    const child = spawn('git', full, { cwd: workingDirectory, env: gitActionEnvironment(), detached: grouped,
      stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], windowsHide: true });
    const stop = () => {
      try { if (grouped && child.pid) process.kill(-child.pid, 'SIGTERM'); else child.kill(); }
      catch { child.kill(); }
    };
    const cancel = () => { result.cancelled = true; stop(); };
    options.signal?.addEventListener('abort', cancel, { once: true });
    if (options.timeout) timer = setTimeout(() => { result.timedOut = true; stop(); }, options.timeout);
    const collect = (key: 'stdout' | 'stderr') => (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT_BYTES) { result.outputLimited = true; stop(); return; }
      const text = chunk.toString('utf8');
      result[key] += text;
      if (key !== 'stderr' || !options.progress) return;
      // A meter redraws its line with carriage returns; the text after the last one is its current state.
      const states = (line + text).split(/[\r\n]/);
      line = states.pop() ?? '';
      const latest = states.reverse().find((state) => state.trim());
      if (latest) options.progress(latest.trim());
    };
    child.stdout?.on('data', collect('stdout')); child.stderr?.on('data', collect('stderr'));
    child.on('error', (error: NodeJS.ErrnoException) => finish({ spawnError: error.code ?? error.message }));
    child.on('close', (code) => finish({ exitCode: result.cancelled || result.timedOut || result.outputLimited ? null : code }));
    if (options.input !== undefined) {
      // A Git startup failure can close stdin first; its exit status owns the diagnostic.
      child.stdin?.on('error', () => {});
      child.stdin?.end(options.input, 'utf8');
    }
  });
}
