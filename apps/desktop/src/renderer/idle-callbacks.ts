/** How long an idle request that names no deadline of its own may wait. */
export const IDLE_DEADLINE_MS = 250;

/**
 * Chromium grants an idle period around the frames it draws. A page at rest that
 * asks for one after its last frame can wait until the next input: 8.5 s were
 * measured in a visible, focused window, ended by a pointer move. Monaco colours
 * code from such a callback whenever its tokens are reset (a theme change, a
 * grammar that finished loading) and names no deadline, so the code stayed plain
 * until the pointer moved. Here every request has a deadline: the browser then
 * runs it as an ordinary task when no idle period came in time.
 */
export function boundIdleCallbacks(target: Pick<Window, 'requestIdleCallback'>, deadline = IDLE_DEADLINE_MS): void {
  const request = target.requestIdleCallback.bind(target);
  target.requestIdleCallback = (callback, options) => request(callback, options?.timeout ? options : { ...options, timeout: deadline });
}
