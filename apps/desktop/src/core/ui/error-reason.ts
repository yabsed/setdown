/**
 * What a failure says, without the wrapping it picked up on the way to the screen. A rejected
 * request arrives as "Error: Error invoking remote method 'x': Error: reason"; only "reason" is
 * for reading. Every place that shows a failure to the user passes it through here.
 */
export function errorReason(error: unknown): string {
  return (error instanceof Error ? error.message : String(error))
    .replace(/^(?:Error: )?Error invoking remote method '[^']+': /, '').replace(/^(?:Error: )+/, '');
}
