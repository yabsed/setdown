/** A position as Cine writes it (vendor/cine/src/utils.py:281-296): minutes and seconds, with hours only from one hour on. */
export function formatTime(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '0:00';
  const total = Math.floor(Math.abs(seconds)), negative = seconds < 0 && total > 0;
  const hours = Math.floor(total / 3600), minutes = Math.floor(total % 3600 / 60), rest = total % 60;
  const text = hours ? `${hours}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}` : `${minutes}:${String(rest).padStart(2, '0')}`;
  return negative ? `-${text}` : text;
}
/** The time left, with Cine's leading minus (window.py:1107-1135). */
export const formatRemaining = (position: number, duration: number): string => `-${formatTime(Math.max(0, duration - position))}`;
