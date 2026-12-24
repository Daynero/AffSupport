import {
  useLayoutEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode
} from 'react';
import { useOptionalAuth } from '../../auth/AuthContext';
import { SidePanel } from '../../components/ui/SidePanel';
import { useInnerWidth, useSidePanelWidth } from '../../components/ui/useSidePanelWidth';
import { useI18n } from '../../i18n';
import { BeforeChange } from '../../lib/before-change';
import { useKeptEye } from '../../lib/kept-eye';
import { panelWidthForColumns, tileFit, tilesIn } from '../../lib/tile-fit';
import { useMediaQuery } from '../../lib/useMediaQuery';

/* The sheet's own numbers (`space-shell.css`, `.team-beside`). */
const GAP = 16;
/** What a list of rows keeps before the panel may grow. */
const ROWS_FLOOR = 380;
/** Narrower than this a launch's or a task's fields stand one under another: only by hand. */
const ROOMY = 420;
const FULL_SCREEN = '(max-width: 768px)';
const FIELDS = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

export interface BesidePanel {
  /** Which item is open: its value in the item's `data-…` attribute. */
  id: string;
  label: string;
  title: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  content: ReactNode;
}

/**
 * A board of cards or rows with the side panel beside it: Launches, Tasks.
 *
 * The board keeps its cards' size — the row holds fewer of them — and the open one stays at the
 * height it was pressed at. The arrows go through the board and the panel shows what they reach.
 */
export function ListBesidePanel({
  section,
  item,
  tile,
  usual,
  panel,
  onStep,
  children
}: {
  /** Whose width is remembered: a section has its own. */
  section: string;
  /** The item's `data-…` attribute, which holds its id. */
  item: string;
  /** The board's smallest card and its gap; null for a list of rows. */
  tile: { min: number; gap: number } | null;
  /** The panel's width nobody has changed. */
  usual: number;
  panel: BesidePanel | null;
  /** An arrow reached another item. */
  onStep: (id: string) => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const host = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const owner = useOptionalAuth()?.user?.id ?? 'device';
  const full = useInnerWidth(host);
  const fullScreen = useMediaQuery(FULL_SCREEN);
  const card = tile ? tileFit(full, tile.min, tile.gap).size : 0;
  // Two cards in a row where the window has them, one where it does not.
  const two = tile ? 2 * card + tile.gap : ROWS_FLOOR;
  const floor = tile && full - GAP - ROOMY < Math.floor(two) ? card : two;
  const size = useSidePanelWidth({
    section,
    owner,
    hostWidth: full,
    reserve: Math.ceil(floor) + GAP,
    usual: ({ max }) =>
      tile && full > 0
        ? panelWidthForColumns({
            full,
            tile: card,
            tileGap: tile.gap,
            panelGap: GAP,
            initial: usual,
            min: Math.min(ROOMY, max),
            max
          })
        : usual
  });
  const beside = panel !== null && !fullScreen;
  const columns = tile ? tilesIn(beside ? full - GAP - size.width : full, card, tile.gap) : 1;
  const flow = `${beside}:${tile ? columns : size.width}`;
  const find = (id: string) =>
    list.current?.querySelector<HTMLElement>(`[${item}="${CSS.escape(id)}"]`) ?? null;
  const open = panel?.id;
  const beforeFlow = useKeptEye({
    scope: list,
    flow,
    movers: `[${item}]`,
    items: `[${item}]`,
    chosen: node => node.getAttribute(item) === open
  });

  const onKeyDown = (event: KeyboardEvent) => {
    if (!open || event.defaultPrevented) return;
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const step = { ArrowUp: -columns, ArrowDown: columns, ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!step || (!tile && Math.abs(step) !== columns)) return;
    if (!(event.target instanceof Element) || event.target.closest(FIELDS)) return;
    // A card's menu or a question over the board is not in it, though its keys pass through here.
    if (!list.current?.contains(event.target)) return;
    if (!tile && !event.key.endsWith('Up') && !event.key.endsWith('Down')) return;
    const items = [...(list.current?.querySelectorAll<HTMLElement>(`[${item}]`) ?? [])];
    const at = items.findIndex(node => node.getAttribute(item) === open);
    const next = at < 0 ? undefined : items[at + step];
    event.preventDefault();
    if (!next) return;
    next.scrollIntoView({ block: 'nearest' });
    opener(next)?.focus({ preventScroll: true });
    onStep(next.getAttribute(item)!);
  };

  // The open one is marked in the board. A card does not know about the panel, so the mark is put
  // on its element; drawn again, the board is marked again.
  useLayoutEffect(() => {
    const node = beside && open ? find(open) : null;
    node?.setAttribute('aria-current', 'true');
    return () => node?.removeAttribute('aria-current');
  });

  const style = useMemo(
    () => (tile ? ({ '--beside-tile': `${Math.floor(card * 100) / 100}px` } as CSSProperties) : {}),
    [card, tile]
  );
  return (
    <div
      ref={host}
      className={`team-beside${panel ? ' has-side-panel' : ''}`}
      data-open={open}
      style={style}
    >
      <BeforeChange of={flow} run={beforeFlow} />
      <div ref={list} className="team-beside-list" onKeyDown={onKeyDown}>
        {children}
      </div>
      {panel && (
        <SidePanel
          label={panel.label}
          title={panel.title}
          actions={panel.actions}
          footer={panel.footer}
          shows={panel.id}
          closeLabel={t('teamClose')}
          widthLabel={t('sidePanelWidth')}
          size={size}
          onClose={panel.onClose}
          returnFocus={() => {
            const node = find(panel.id);
            return node && opener(node);
          }}
        >
          {panel.content}
        </SidePanel>
      )}
    </div>
  );
}

/** What of a card or a row takes the focus: itself, or the button that opens it. */
function opener(node: HTMLElement): HTMLElement | null {
  return node.tabIndex >= 0 ? node : node.querySelector<HTMLElement>('button, a[href]');
}
