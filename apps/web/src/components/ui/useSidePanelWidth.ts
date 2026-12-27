import { useCallback, useEffect, useState, type RefObject } from 'react';

/** The panel's own bounds and the width it has until somebody moves its edge. */
export const SIDE_PANEL_WIDTH = { min: 320, initial: 400, max: 760 } as const;

export interface SidePanelSize {
  width: number;
  min: number;
  max: number;
  /** The edge is being held: the width follows the pointer and is not stored yet. */
  dragging: boolean;
  onChange: (width: number) => void;
  onChangeEnd: (width: number) => void;
  /** Back to the usual width (a double click on the edge). */
  reset: () => void;
}

const PREFIX = 'soty.side-panel.v1';

export function sidePanelKey(owner: string, section: string): string {
  return `${PREFIX}:${owner}:${section}`;
}

function readWidth(key: string): number | null {
  try {
    const value = Number(window.localStorage.getItem(key) ?? Number.NaN);
    return Number.isFinite(value) && value > 0 ? Math.round(value) : null;
  } catch {
    return null;
  }
}

function writeWidth(key: string, width: number | null): void {
  try {
    if (width === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, String(width));
  } catch {
    // Storage full or blocked: the width still holds on this page.
  }
}

/** The bounds in a host this wide: the list keeps what it needs before the panel grows. */
export function sidePanelBounds(hostWidth: number, reserve: number): { min: number; max: number } {
  const { min, max } = SIDE_PANEL_WIDTH;
  return {
    min,
    max: hostWidth > 0 ? Math.max(min, Math.min(max, Math.floor(hostWidth - reserve))) : max
  };
}

/**
 * How wide the side panel is: the person's own width for this section on this device, held
 * within what the section can spare.
 *
 * What was chosen is stored as it was chosen. A narrower window shows less of it, and the wide
 * one gets it back.
 */
function useWidth({
  section,
  owner,
  hostWidth,
  reserve,
  usual
}: {
  section: string;
  /** Whose width it is — the account. */
  owner: string;
  /** The width the list and the panel share; 0 while it is not known. */
  hostWidth: number;
  /** What of it is not the panel's: the list's floor, the gaps, what stands before the list. */
  reserve: number;
  /** The width nobody has changed, when the section has a better one than the common. */
  usual?: (bounds: { min: number; max: number }) => number;
}): SidePanelSize {
  const key = sidePanelKey(owner, section);
  const [stored, setStored] = useState<{ key: string; width: number | null }>(() => ({
    key,
    width: readWidth(key)
  }));
  if (stored.key !== key) setStored({ key, width: readWidth(key) });
  const [held, setHeld] = useState<number | null>(null);

  const { min, max } = sidePanelBounds(hostWidth, reserve);
  const chosen = held ?? stored.width ?? usual?.({ min, max }) ?? SIDE_PANEL_WIDTH.initial;
  const store = useCallback(
    (width: number | null) => {
      setHeld(null);
      setStored({ key, width });
      writeWidth(key, width);
    },
    [key]
  );
  return {
    width: Math.min(max, Math.max(min, chosen)),
    min,
    max,
    dragging: held !== null,
    onChange: setHeld,
    onChangeEnd: store,
    reset: useCallback(() => store(null), [store])
  };
}

export const NO_PANEL: SidePanelSize = {
  width: SIDE_PANEL_WIDTH.initial,
  min: SIDE_PANEL_WIDTH.min,
  max: SIDE_PANEL_WIDTH.max,
  dragging: false,
  onChange: () => {},
  onChangeEnd: () => {},
  reset: () => {}
};

/** `useWidth`; in a build without the panel, nothing (`lib/side-panel-flag.ts`). */
export const useSidePanelWidth: typeof useWidth =
  import.meta.env.VITE_SIDE_PANEL === false ? () => NO_PANEL : useWidth;

/** The width inside an element's padding, kept current; 0 until it has been measured. */
export function useInnerWidth(ref: RefObject<HTMLElement | null>, enabled = true): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const node = ref.current;
    if (!node || !enabled || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(entries => {
      const next = entries[entries.length - 1]?.contentRect.width ?? 0;
      // A section kept mounted while another is shown measures nothing: its last width stands.
      if (next > 0) setWidth(next);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [enabled, ref]);
  return width;
}
