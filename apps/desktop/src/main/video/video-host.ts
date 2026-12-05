import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Duplex } from 'node:stream';

/**
 * One `setdown-video-host` process: libmpv outside the application (tooling/video-host/video-host.c says why).
 * This file only speaks its channels; what is played and where the pictures go is decided by the manager.
 */
export type HostEvent =
  | { event: 'ready'; mode: 'gpu' | 'software'; mpv: string; renderer: string }
  | { event: 'pool'; generation: number; width: number; height: number; stride: number; modifier: string; explicitModifier: boolean; slots: number }
  | { event: 'memory'; generation: number; width: number; height: number; stride: number; slots: number; path: string }
  | { event: 'frame'; generation: number; slot: number; serial: number; probe?: boolean }
  | { event: 'fatal'; message: string };
/** mpv's own events, as its JSON channel sends them. */
export type MpvEvent = { event: string; name?: string; data?: unknown; id?: number; reason?: string; file_error?: string; [key: string]: unknown };
type DescriptorAddon = { socketPair(): [number, number]; receive(descriptor: number): number[] | null; close(descriptor: number): void };

/** Where the build put the host, its library and the descriptor addon; outside the archive in a packaged app. */
export const videoHostDirectory = (): string => path.join(__dirname, 'video-host').replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
export function videoHostAvailable(): boolean {
  const directory = videoHostDirectory();
  return process.platform === 'linux' && existsSync(path.join(directory, 'setdown-video-host')) && existsSync(path.join(directory, 'libmpv.so.2'));
}
let addon: DescriptorAddon | null | undefined;
/** The addon that receives buffers; null when it cannot be loaded, which leaves the software path. */
function descriptorAddon(): DescriptorAddon | null {
  if (addon !== undefined) return addon;
  try { addon = createRequire(__filename)(path.join(videoHostDirectory(), 'video-fd.node')) as DescriptorAddon; }
  catch (error) { console.warn('[video] descriptors cannot be received, pictures will be copied:', error); addon = null; }
  return addon;
}

function lines(stream: NodeJS.ReadableStream, each: (line: string) => void): void {
  let pending = '';
  stream.setEncoding('utf8');
  stream.on('data', (text: string) => {
    pending += text;
    let end: number;
    while ((end = pending.indexOf('\n')) >= 0) { const line = pending.slice(0, end); pending = pending.slice(end + 1); if (line) each(line); }
  });
}

export type VideoHostOptions = {
  software: boolean;
  renderNode?: string;
  memoryDirectory: string;
  /** mpv options set before it starts, `name=value`. */
  options: readonly string[];
  onHostEvent(event: HostEvent): void;
  onMpvEvent(event: MpvEvent): void;
  onExit(code: number | null, signal: NodeJS.Signals | null): void;
};

export class VideoHost {
  private readonly child: ChildProcess;
  private readonly mpv: Duplex;
  private readonly pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  private readonly socket: number | null = null;
  private readonly descriptors = descriptorAddon();
  private nextRequest = 1;
  private gone = false;

  constructor(private readonly options: VideoHostOptions) {
    const directory = videoHostDirectory();
    const args = ['--memory-directory', options.memoryDirectory, ...options.options.flatMap(option => ['--option', option])];
    let theirs: number | null = null;
    if (!options.software && this.descriptors) {
      [this.socket, theirs] = this.descriptors.socketPair();
      // The child sees the socket as descriptor 4, whatever number it has here.
      args.push('--fd-socket', '4');
      if (options.renderNode) args.push('--render-node', options.renderNode);
    } else args.push('--software');
    this.child = spawn(path.join(directory, 'setdown-video-host'), args, {
      stdio: ['pipe', 'pipe', 'pipe', 'pipe', ...(theirs === null ? [] : [theirs])],
      // mpv parses numbers in its options with the C library; a comma as the decimal sign would break them.
      env: { ...process.env, LC_NUMERIC: 'C' },
    });
    if (theirs !== null) this.descriptors!.close(theirs);
    this.mpv = this.child.stdio[3] as Duplex;
    lines(this.child.stdout!, line => {
      let event: HostEvent;
      try { event = JSON.parse(line) as HostEvent; } catch { console.warn('[video] unreadable line from the host:', line.slice(0, 200)); return; }
      options.onHostEvent(event);
    });
    lines(this.child.stderr!, line => console.warn(`[video] ${line.slice(0, 500)}`));
    lines(this.mpv, line => this.fromMpv(line));
    // A host that died takes its pipes with it; writes after that must not throw into the event loop.
    for (const stream of [this.child.stdin!, this.mpv]) stream.on('error', () => {});
    this.child.on('error', error => { console.warn('[video] the host could not start:', error.message); this.finish(null, null); });
    this.child.on('exit', (code, signal) => this.finish(code, signal));
  }

  get pid(): number | undefined { return this.child.pid; }
  get alive(): boolean { return !this.gone; }

  private finish(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.gone) return;
    this.gone = true;
    if (this.socket !== null) this.descriptors!.close(this.socket);
    for (const request of this.pending.values()) request.reject(new Error('The video engine stopped.'));
    this.pending.clear();
    this.options.onExit(code, signal);
  }
  private fromMpv(line: string): void {
    let message: MpvEvent & { request_id?: number; error?: string };
    try { message = JSON.parse(line) as typeof message; } catch { return; }
    if (typeof message.request_id === 'number' && message.error !== undefined) {
      const request = this.pending.get(message.request_id);
      this.pending.delete(message.request_id);
      if (!request) return;
      if (message.error === 'success') request.resolve(message.data); else request.reject(new Error(String(message.error)));
    } else if (typeof message.event === 'string') this.options.onMpvEvent(message);
  }

  /** An mpv command; resolves with its result. */
  command(...args: (string | number | boolean | Record<string, string>)[]): Promise<unknown> {
    if (this.gone) return Promise.reject(new Error('The video engine stopped.'));
    const id = this.nextRequest++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.mpv.write(`${JSON.stringify({ command: args, request_id: id })}\n`);
    });
  }
  /** A command whose failure means nothing to the caller (a key with no binding, a seek in a file that is closing). */
  send(...args: (string | number | boolean | Record<string, string>)[]): void { void this.command(...args).catch(() => {}); }
  /** A line for the host itself: size, release, visible, probe, redraw, quit. */
  tell(line: string): void { if (!this.gone) this.child.stdin!.write(`${line}\n`); }

  /** The descriptors of the pool the host just announced. */
  receiveDescriptors(): number[] { return this.socket === null ? [] : this.descriptors!.receive(this.socket) ?? []; }
  closeDescriptors(descriptors: readonly number[]): void { for (const descriptor of descriptors) this.descriptors?.close(descriptor); }

  /** Ends the host: asked first, killed if it does not go. */
  stop(): void {
    if (this.gone) return;
    this.tell('quit');
    const timer = setTimeout(() => { if (!this.gone) this.child.kill('SIGKILL'); }, 2000);
    timer.unref();
  }
}
