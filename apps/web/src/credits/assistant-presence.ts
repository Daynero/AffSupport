/**
 * Whether the assistant is on this page. Only its widget knows: the space has it by the server's
 * word, the person may edit there, a tariff is bought. The cells card offers to open the assistant
 * by this and not by the address, or its button would ask nobody.
 */
import { useSyncExternalStore } from 'react';

let widgets = 0;
const listeners = new Set<() => void>();

function change(by: 1 | -1) {
  widgets += by;
  for (const listener of listeners) listener();
}

/** The widget says it is drawn; the returned function takes that back. */
export function announceAssistant(): () => void {
  change(1);
  return () => change(-1);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAssistantHere(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => widgets > 0,
    () => false
  );
}
