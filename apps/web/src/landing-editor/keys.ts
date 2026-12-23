/** What a key does to the landing as a whole. */
export type HistoryKey = 'undo' | 'redo';

/**
 * A Latin letter goes by what it types, wherever the layout keeps it; on a layout with other
 * letters (Z types «я») the key goes by its place on the keyboard, as in the montage.
 */
export function historyKey(
  event: Pick<KeyboardEvent, 'key' | 'code' | 'shiftKey' | 'altKey' | 'metaKey' | 'ctrlKey'>
): HistoryKey | null {
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return null;
  const letter = /^[a-z]$/iu.test(event.key) ? `Key${event.key.toUpperCase()}` : event.code;
  if (letter === 'KeyZ') return event.shiftKey ? 'redo' : 'undo';
  return letter === 'KeyY' && event.ctrlKey ? 'redo' : null;
}
