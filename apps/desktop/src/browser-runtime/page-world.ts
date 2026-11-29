import { contextBridge, ipcRenderer } from 'electron';

/**
 * Web APIs that Electron leaves unfinished are completed in the page's own
 * world, where a page's script calls them:
 *
 * - `prompt()` asks in the tab and returns the user's answer. Electron replaces
 *   it with a function that only throws. (`alert` and `confirm` stay Chromium's
 *   own; the application answers them from `-run-dialog`, browser-manager.ts.)
 * - A permission the user was never asked for reads "prompt" / "default", as in
 *   Chrome. Electron's check handler can only answer granted or denied.
 * - A passkey / security-key request tells the shell it is waiting, so the user
 *   sees what to do and can cancel (Electron shows nothing).
 *
 * The page gets no new name to call, and as little as possible is replaced:
 * sites that guard against automation compare the functions they depend on with
 * the browser's own, `navigator.permissions.query` first of all. That function
 * is left alone; the state is corrected where it is read. The functions below
 * reach this isolated world through closures alone.
 */
type Bridge = {
  prompt(message: string, value: string): unknown;
  undecided(name: string): boolean;
  permissionChanged(listener: () => void): void;
  credentialStarted(cancel: () => void): void;
  credentialEnded(): void;
};

/** Serialized into the page's world: it must not use anything outside its own body. */
function completeWebApis(bridge: Bridge): void {
  const text = (value: unknown) => { try { return String(value); } catch { return ''; } };
  const describe = Function.prototype.toString;

  // Methods of an object literal: like the browser's own functions they have no `prototype` and cannot be constructed.
  const shown = {
    prompt() {
      const answer = bridge.prompt(arguments.length ? text(arguments[0]) : '', arguments.length > 1 && arguments[1] !== undefined ? text(arguments[1]) : '');
      return typeof answer === 'string' ? answer : null;
    },
  };
  // Electron installs its own `prompt` again for each document of a frame, after this script has run for
  // the frame. Its function is the only native one of that name left in this world; a page's own
  // replacement is kept as usual.
  let prompt: unknown = shown.prompt;
  const electronOwn = (value: unknown) => {
    try { return typeof value === 'function' && value.name === 'prompt' && /\{\s*\[native code\]\s*\}\s*$/.test(describe.call(value)); } catch { return false; }
  };
  Object.defineProperty(window, 'prompt', { configurable: true, enumerable: true, get: () => prompt, set: value => { if (!electronOwn(value)) prompt = value; } });

  const status = window.isSecureContext && window.PermissionStatus ? window.PermissionStatus.prototype : undefined;
  const state = status && Object.getOwnPropertyDescriptor(status, 'state'), named = status && Object.getOwnPropertyDescriptor(status, 'name');
  const query = window.Permissions && window.Permissions.prototype.query;
  if (status && state?.get && named?.get && query) {
    const nativeState = state.get as (this: PermissionStatus) => string, nativeName = named.get as (this: PermissionStatus) => string;
    // Chromium has named the camera and the microphone both ways.
    const names: Record<string, string> = { geolocation: 'geolocation', notifications: 'notifications', camera: 'camera', video_capture: 'camera',
      microphone: 'microphone', audio_capture: 'microphone', 'clipboard-read': 'clipboard-read', clipboard_read: 'clipboard-read', midi: 'midi' };
    // Electron never updates a status object: the state after the user's later answer is kept beside it.
    const later = new WeakMap<PermissionStatus, string>(), reported = new WeakMap<PermissionStatus, string>();
    const watched: Array<WeakRef<PermissionStatus>> = [];
    const effective = (name: string, native: string) => native === 'denied' && bridge.undecided(name) ? 'prompt' : native;
    /** Remembers a status the page reads or listens to, so that it can be told of the user's answer. Returns the permission's name. */
    const watch = (target: PermissionStatus): string | undefined => {
      const name = names[nativeName.call(target)];
      if (name && !reported.has(target)) {
        watched.push(new WeakRef(target)); if (watched.length > 64) watched.splice(0, watched.length - 64);
        reported.set(target, effective(name, nativeState.call(target)));
      }
      return name;
    };
    const handler = Object.getOwnPropertyDescriptor(status, 'onchange'), nativeHandler = handler?.set as ((this: PermissionStatus, value: unknown) => void) | undefined;
    const listen = status.addEventListener;
    const corrected = {
      get state() {
        const self = this as unknown as PermissionStatus;
        // A wrong receiver gets the browser's own error.
        const native = nativeState.call(self), name = watch(self);
        if (!name) return native;
        const value = effective(name, later.get(self) ?? native);
        reported.set(self, value);
        return value;
      },
      set onchange(value: unknown) {
        const self = this as unknown as PermissionStatus;
        nativeHandler!.call(self, value);
        watch(self);
      },
      addEventListener(this: PermissionStatus) {
        const result = listen.apply(this, arguments as unknown as Parameters<typeof listen>);
        try { watch(this); } catch { /* Not a status: the call above has answered. */ }
        return result;
      },
    };
    Object.defineProperty(status, 'state', { configurable: state.configurable, enumerable: state.enumerable, get: Object.getOwnPropertyDescriptor(corrected, 'state')!.get, set: state.set });
    if (handler?.get && nativeHandler) Object.defineProperty(status, 'onchange', { configurable: handler.configurable, enumerable: handler.enumerable, get: handler.get,
      set: Object.getOwnPropertyDescriptor(corrected, 'onchange')!.set });
    // Listening is inherited from EventTarget, which is left as it is: only a permission status listens through this.
    Object.defineProperty(status, 'addEventListener', { configurable: true, enumerable: false, writable: true, value: corrected.addEventListener });
    bridge.permissionChanged(() => {
      for (const item of watched.slice()) {
        const target = item.deref();
        if (!target) { watched.splice(watched.indexOf(item), 1); continue; }
        const name = names[nativeName.call(target)];
        void query.call(navigator.permissions, { name: name as PermissionName }).then(fresh => {
          const native = nativeState.call(fresh), value = effective(name, native);
          later.set(target, native);
          if (value === reported.get(target)) return;
          reported.set(target, value); target.dispatchEvent(new Event('change'));
        }, () => undefined);
      }
    });
    const notification = window.Notification, permission = notification && Object.getOwnPropertyDescriptor(notification, 'permission');
    // As in Chrome, only the page itself may ask to show notifications.
    if (permission?.get && window.top === window) {
      const native = permission.get as (this: unknown) => string;
      Object.defineProperty(notification, 'permission', { configurable: permission.configurable, enumerable: permission.enumerable, set: permission.set,
        get: Object.getOwnPropertyDescriptor({ get permission() { const value = native.call(this); return value === 'denied' && bridge.undecided('notifications') ? 'default' : value; } }, 'permission')!.get });
    }
  }

  const credentials = window.CredentialsContainer && window.CredentialsContainer.prototype;
  if (credentials) {
    const waiting = (native: (this: CredentialsContainer, options?: CredentialRequestOptions) => Promise<Credential | null>, self: CredentialsContainer, args: IArguments) => {
      const options = args[0] as (CredentialRequestOptions & { mediation?: string }) | undefined;
      let waits = false;
      // A conditional request waits behind a form field by design; it is not something to tell the user about.
      try { waits = !!options && !!(options as { publicKey?: unknown }).publicKey && options.mediation !== 'conditional' && !options.signal?.aborted; } catch { /* Native validation answers. */ }
      if (!waits) return native.apply(self, args as unknown as [CredentialRequestOptions?]);
      const controller = new AbortController(), outer = options!.signal;
      let cancelled = false, ended = false;
      const end = () => { if (!ended) { ended = true; bridge.credentialEnded(); } };
      outer?.addEventListener('abort', () => controller.abort(outer.reason), { once: true });
      bridge.credentialStarted(() => { cancelled = true; controller.abort(); });
      return native.call(self, Object.assign({}, options, { signal: controller.signal })).then(value => { end(); return value; }, error => {
        end();
        // What Chrome reports when the user closes its security-key dialog.
        if (cancelled) throw new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError');
        throw error;
      });
    };
    const nativeGet = credentials.get, nativeCreate = credentials.create;
    const replaced = {
      get(this: CredentialsContainer) { return waiting(nativeGet, this, arguments); },
      create(this: CredentialsContainer) { return waiting(nativeCreate as typeof nativeGet, this, arguments); },
    };
    if (typeof nativeGet === 'function') credentials.get = replaced.get;
    if (typeof nativeCreate === 'function') credentials.create = replaced.create as typeof credentials.create;
  }
}

export function installPageWorld(): void {
  const undecided = new Map<string, boolean>(), listeners: Array<() => void> = [], cancels = new Set<() => void>();
  let waiting = 0;
  ipcRenderer.on('browser:permission-change', () => { undecided.clear(); for (const listener of listeners) { try { listener(); } catch { /* A page's listener. */ } } });
  ipcRenderer.on('browser:credential-cancel', () => { for (const cancel of [...cancels]) { try { cancel(); } catch { /* Already settled. */ } } });
  const bridge: Bridge = {
    // The page's script waits for the answer, as it does in every browser.
    prompt: (message, value) => ipcRenderer.sendSync('browser:page-prompt', String(message).slice(0, 10_000), String(value).slice(0, 10_000)),
    undecided: name => {
      let value = undecided.get(name);
      if (value === undefined) { value = ipcRenderer.sendSync('browser:permission-undecided', name) === true; undecided.set(name, value); }
      return value;
    },
    permissionChanged: listener => { if (listeners.length < 4) listeners.push(listener); },
    credentialStarted: cancel => { cancels.add(cancel); if (++waiting === 1) ipcRenderer.send('browser:credential', true); },
    credentialEnded: () => { cancels.clear(); if (waiting && --waiting === 0) ipcRenderer.send('browser:credential', false); },
  };
  try { contextBridge.executeInMainWorld({ func: completeWebApis, args: [bridge] }); }
  catch (error) { console.error('Setdown could not complete this page’s web APIs:', error); }
}
