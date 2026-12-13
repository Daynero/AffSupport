import { useEffect, useSyncExternalStore } from 'react';
import { privateCacheActor } from '../team/private-cache-scope';
const work = new Map<string, string>();
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
function change(key: string, label: string) {
  if (label) work.set(key, label);
  else work.delete(key);
  for (const listener of listeners) listener();
}
export function useStudioActivity(teamId: string) {
  const key = JSON.stringify([privateCacheActor(), teamId]);
  return useSyncExternalStore(
    subscribe,
    () => work.get(key) ?? '',
    () => ''
  );
}
export function usePublishStudioActivity(scope: string, label: string) {
  useEffect(() => {
    if (!label) return;
    change(scope, label);
    return () => change(scope, '');
  }, [scope, label]);
}
