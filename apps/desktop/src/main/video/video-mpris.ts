import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';

/** What the desktop is told about the video that plays (seconds, volume 1 = 100 %). */
export type MprisState = {
  status: 'Playing' | 'Paused'; title: string; url: string; length: number; position: number; rate: number; volume: number;
  loop: boolean; previous: boolean; next: boolean;
};
/** What the desktop asks for: a media key, a button of its media controls, the lock screen. */
export type MprisCall =
  | { method: 'Play' | 'Pause' | 'PlayPause' | 'Stop' | 'Next' | 'Previous' | 'Raise' }
  | { method: 'Seek'; offset: number }
  | { method: 'SetPosition'; position: number }
  | { set: 'Volume'; value: number }
  | { set: 'LoopStatus'; value: boolean };

const PLAIN = new Set(['Play', 'Pause', 'PlayPause', 'Stop', 'Next', 'Previous', 'Raise']);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** A line of the helper as a call, or null for anything else it prints. */
export function readMprisCall(line: string): MprisCall | null {
  let message: Record<string, unknown>;
  try { message = JSON.parse(line) as Record<string, unknown>; } catch { return null; }
  if (!message || typeof message !== 'object') return null;
  if (message.set === 'Volume') return finite(message.value) ? { set: 'Volume', value: Math.min(1.5, Math.max(0, message.value)) } : null;
  if (message.set === 'LoopStatus') return typeof message.value === 'boolean' ? { set: 'LoopStatus', value: message.value } : null;
  const { method } = message;
  if (method === 'Seek') return finite(message.offset) ? { method, offset: message.offset } : null;
  if (method === 'SetPosition') return finite(message.position) && message.position >= 0 ? { method, position: message.position } : null;
  return typeof method === 'string' && PLAIN.has(method) ? { method } as MprisCall : null;
}

/**
 * The player on the session bus (org.mpris.MediaPlayer2), which is how a keyboard's media keys and the desktop's
 * media controls reach a player. The service itself is `video-mpris.py`, a helper like the one for "Show in
 * folder" (main/files/file-manager-launch.ts); it runs only while a video is open, so that a Setdown that shows
 * documents is no media player to the desktop. Where it cannot run (no Linux, no PyGObject) nothing else changes.
 */
export class VideoMpris {
  private child: ChildProcess | null = null;
  private unavailable = process.platform !== 'linux';

  constructor(private readonly script: string, private readonly onCall: (call: MprisCall) => void) {}

  /** Tells the desktop what plays now. `null`: no video is open, and the player leaves the bus. */
  update(state: MprisState | null, seeked = false): void {
    if (!state) { this.stop(); return; }
    const child = this.start();
    if (child) child.stdin!.write(`${JSON.stringify(seeked ? { ...state, seeked: true } : state)}\n`);
  }

  private start(): ChildProcess | null {
    if (this.child || this.unavailable) return this.child;
    let child: ChildProcess;
    try { child = spawn('/usr/bin/python3', ['-I', this.script.replace(/app\.asar([/\\])/, 'app.asar.unpacked$1')], { stdio: ['pipe', 'pipe', 'ignore'] }); }
    catch { this.unavailable = true; return null; }
    this.child = child;
    const gone = (failed: boolean) => { if (this.child === child) { this.child = null; if (failed) this.unavailable = true; } };
    child.on('error', () => gone(true));
    // A helper that ends by itself could not reach the bus or has no PyGObject: it would end again.
    child.on('exit', () => gone(true));
    child.stdin!.on('error', () => { /* The helper is gone; its exit says so. */ });
    createInterface({ input: child.stdout! }).on('line', line => { const call = readMprisCall(line); if (call) this.onCall(call); });
    return child;
  }

  stop(): void {
    const child = this.child;
    this.child = null;
    if (!child) return;
    // The helper ends when its input closes; the name leaves the bus with it.
    child.stdin?.end();
    child.kill();
  }
}
