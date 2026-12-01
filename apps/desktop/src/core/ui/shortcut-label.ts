/**
 * How a key combination reads on screen, from the form menus declare it in ("CmdOrCtrl+Shift+E").
 * A menu row shows it beside its command and a tooltip shows it in brackets after its label, so
 * the same keys are written the same way wherever they are named.
 */
export function shortcutLabel(accelerator: string, mac = false): string {
  return accelerator.replace(/CmdOrCtrl|CommandOrControl/g, mac ? '⌘' : 'Ctrl').replace(/(^|\+)Plus$/, '$1+');
}

/** A tooltip: what the control does, then the keys that do the same. */
export function shortcutHint(label: string, accelerator: string, mac = false): string {
  return `${label} (${shortcutLabel(accelerator, mac)})`;
}
