import { shortcutHint, shortcutLabel } from '../../core/ui/shortcut-label';

const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '');

/** The keys as this platform names them, e.g. "Ctrl+E" for "CmdOrCtrl+E". */
export const keys = (accelerator: string) => shortcutLabel(accelerator, mac);
/** A tooltip: the label, then its keys in brackets. */
export const hint = (label: string, accelerator: string) => shortcutHint(label, accelerator, mac);
