import { useCallback } from 'react';
import { TOOLS } from '../model';
import type { PlaceId, ToolId } from '../model';
import { createLocalStore, useLocalStore } from '../shared/local-store';

/**
 * What a person keeps on the rail of variant C, in this browser.
 *
 * - The pins: every tool there is today, in the order of use, until the person
 *   changes it. A tool that arrives later is not pinned for anyone: it shows in
 *   «Ще» and in the overview, marked as new, and each person decides.
 * - The last tool opened that is not pinned: it keeps one cell under the pins, so
 *   a second visit is one press.
 * - Which of the new tools were opened, and where each space was left.
 */
const DEFAULT_PINS: ReadonlyArray<ToolId> = [
  'explorer',
  'launches',
  'tasks',
  'studio',
  'catalogs',
  'accounts'
];

function isToolId(value: unknown): value is ToolId {
  return TOOLS.some(tool => tool.id === value);
}

function toolList(value: unknown): ReadonlyArray<ToolId> | null {
  return Array.isArray(value) ? value.filter(isToolId) : null;
}

const pinStore = createLocalStore<ReadonlyArray<ToolId>>(
  'soty.nav-proto.c.pins.v2',
  toolList,
  DEFAULT_PINS
);
const recentStore = createLocalStore<ToolId | null>(
  'soty.nav-proto.c.recent',
  value => (isToolId(value) ? value : null),
  null
);
const openedStore = createLocalStore<ReadonlyArray<ToolId>>(
  'soty.nav-proto.c.opened',
  toolList,
  []
);
const lastPlaceStore = createLocalStore<Readonly<Record<string, PlaceId>>>(
  'soty.nav-proto.c.last-place',
  value =>
    value && typeof value === 'object' ? (value as Readonly<Record<string, PlaceId>>) : null,
  {}
);

export interface Pins {
  pins: ReadonlyArray<ToolId>;
  /** The tool last opened that is not pinned, if any. */
  recent: ToolId | null;
  isPinned: (tool: ToolId) => boolean;
  /** A tool of next year that this person has not opened yet. */
  isNew: (tool: ToolId) => boolean;
  toggle: (tool: ToolId) => void;
  /** Puts a pin before another one, or last when `before` is null. */
  move: (tool: ToolId, before: ToolId | null) => void;
  /** One step up or down the rail. */
  nudge: (tool: ToolId, by: -1 | 1) => void;
  visit: (tool: ToolId) => void;
  reset: () => void;
}

export function usePins(): Pins {
  const pins = useLocalStore(pinStore);
  const recentRaw = useLocalStore(recentStore);
  const opened = useLocalStore(openedStore);
  const recent = recentRaw && !pins.includes(recentRaw) ? recentRaw : null;

  const toggle = useCallback((tool: ToolId) => {
    const now = pinStore.read();
    pinStore.write(now.includes(tool) ? now.filter(id => id !== tool) : [...now, tool]);
  }, []);
  const move = useCallback((tool: ToolId, before: ToolId | null) => {
    if (tool === before) return;
    const rest = pinStore.read().filter(id => id !== tool);
    const at = before ? rest.indexOf(before) : -1;
    pinStore.write(at < 0 ? [...rest, tool] : [...rest.slice(0, at), tool, ...rest.slice(at)]);
  }, []);
  const nudge = useCallback((tool: ToolId, by: -1 | 1) => {
    const now = [...pinStore.read()];
    const from = now.indexOf(tool);
    const to = from + by;
    if (from < 0 || to < 0 || to >= now.length) return;
    [now[from], now[to]] = [now[to]!, now[from]!];
    pinStore.write(now);
  }, []);
  const visit = useCallback((tool: ToolId) => {
    if (!pinStore.read().includes(tool) && recentStore.read() !== tool) recentStore.write(tool);
    const seen = openedStore.read();
    if (!seen.includes(tool)) openedStore.write([...seen, tool]);
  }, []);
  const reset = useCallback(() => {
    pinStore.write(DEFAULT_PINS);
    recentStore.write(null);
  }, []);
  const isPinned = useCallback((tool: ToolId) => pins.includes(tool), [pins]);
  const isNew = useCallback(
    (tool: ToolId) =>
      Boolean(TOOLS.find(item => item.id === tool)?.future) && !opened.includes(tool),
    [opened]
  );
  return { pins, recent, isPinned, isNew, toggle, move, nudge, visit, reset };
}

/** Where each space was left: switching to a space returns there, not to its first tool. */
export function rememberPlace(spaceId: string, place: PlaceId): void {
  const now = lastPlaceStore.read();
  if (now[spaceId] !== place) lastPlaceStore.write({ ...now, [spaceId]: place });
}

export function lastPlace(spaceId: string): PlaceId {
  return lastPlaceStore.read()[spaceId] ?? 'explorer';
}
