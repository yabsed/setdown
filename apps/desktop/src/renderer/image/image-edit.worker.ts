import type { Bitmap } from '../../core/image/image-ops';
import { applyOps, type ImageOp } from '../../core/image/image-recipe';

/** The editor's pixel work off the window's thread, so a slider can be dragged while a blur is computed. */
export type EditRequest = { id: number; bitmap: Bitmap; ops: ImageOp[]; scale: number };
export type EditReply = { id: number; bitmap?: Bitmap; error?: string };
const scope = self as unknown as { onmessage: ((event: MessageEvent<EditRequest>) => void) | null; postMessage(reply: EditReply, transfer?: Transferable[]): void };
scope.onmessage = event => {
  const { id, bitmap, ops, scale } = event.data;
  try {
    const result = applyOps(bitmap, ops, scale);
    scope.postMessage({ id, bitmap: result }, [result.data.buffer as ArrayBuffer]);
  } catch (error) { scope.postMessage({ id, error: String(error) }); }
};
