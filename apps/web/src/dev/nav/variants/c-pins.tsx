import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { TOOLS } from '../model';
import type { ToolId } from '../model';

const KEY = 'soty.nav-proto.c.pins';
const EVENT = 'soty:nav-proto-c-pins';
/** The four most used tools by rank. */
const DEFAULT_PINS: ReadonlyArray<ToolId> = ['explorer', 'launches', 'tasks', 'studio'];

function isToolId(value: unknown): value is ToolId {
  return TOOLS.some(tool => tool.id === value);
}

function readRaw(): string {
  try {
    return window.localStorage.getItem(KEY) ?? '';
  } catch {
    return '';
  }
}

function parse(raw: string): ReadonlyArray<ToolId> {
  if (!raw) return DEFAULT_PINS;
  try {
    const value: unknown = JSON.parse(raw);
    if (Array.isArray(value)) return value.filter(isToolId);
  } catch {
    // A corrupt value falls back to the defaults below.
  }
  return DEFAULT_PINS;
}

function subscribe(listener: () => void): () => void {
  window.addEventListener(EVENT, listener);
  window.addEventListener('storage', listener);
  return () => {
    window.removeEventListener(EVENT, listener);
    window.removeEventListener('storage', listener);
  };
}

/** The tools pinned to the rail, shared by the rail and the overview through one store. */
export function usePins(): {
  pins: ReadonlyArray<ToolId>;
  isPinned: (tool: ToolId) => boolean;
  toggle: (tool: ToolId) => void;
} {
  const raw = useSyncExternalStore(subscribe, readRaw);
  const pins = useMemo(() => parse(raw), [raw]);

  const toggle = useCallback(
    (tool: ToolId) => {
      const next = pins.includes(tool) ? pins.filter(id => id !== tool) : [...pins, tool];
      try {
        window.localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        // Storage may be blocked; the rail then simply keeps its pins.
      }
      window.dispatchEvent(new Event(EVENT));
    },
    [pins]
  );
  const isPinned = useCallback((tool: ToolId) => pins.includes(tool), [pins]);
  return { pins, isPinned, toggle };
}
