import { useEffect, useSyncExternalStore } from 'react';
import { Button } from '../../../components/ui';

/** One line about what was just done, over the page and never in its flow, with the way back. */
interface Said {
  id: number;
  text: string;
  undo?: () => void;
}

const SHOWN_MS = 6000;
let said: Said | null = null;
let serial = 0;
const listeners = new Set<() => void>();

function set(next: Said | null): void {
  said = next;
  listeners.forEach(listener => listener());
}

export function say(text: string, undo?: () => void): void {
  serial += 1;
  set({ id: serial, text, undo });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function Toast() {
  const now = useSyncExternalStore(subscribe, () => said);
  useEffect(() => {
    if (!now) return;
    const timer = window.setTimeout(() => set(null), SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [now]);
  return (
    <div className="np-c-toast-place" role="status">
      {now && (
        <div className="np-c-toast" key={now.id}>
          <span>{now.text}</span>
          {now.undo && (
            <Button
              size="sm"
              variant="soft"
              color="secondary"
              onClick={() => {
                now.undo?.();
                set(null);
              }}
            >
              Повернути
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
