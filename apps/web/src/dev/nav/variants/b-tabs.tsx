/* Navigation prototype B (dev only): the tool tabs of the one bar, and how they give up room. */
import { Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { flushSync } from 'react-dom';
import { Ellipsis, Settings, Users } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { IconButton, Popover, Tooltip } from '../../../components/ui';
import { ICON_SIZE, ICON_STROKE } from '../../../components/icons';
import { followInApp, PEOPLE } from '../model';
import type { ProtoNav, Tool, ToolId } from '../model';
import { AvatarStack, MenuRow, ToolMark } from '../shared/index';

/** How much of its words a tab keeps. */
type TabMode = 'full' | 'icon';

/** Natural widths read from the hidden measurer; the bar never reads its own tabs. */
interface Measures {
  widths: Readonly<Record<string, number>>;
  gap: number;
}

interface Plan {
  /** 1 — everything with words, 2 — words kept, tail in «Ще», 3 — icons (active keeps its word), tail in «Ще». */
  stage: 1 | 2 | 3;
  visible: ReadonlyArray<Tool>;
  hidden: ReadonlyArray<Tool>;
}

/** Fewer worded tabs than this and the bar gives up the words. */
const MIN_WORDED = 3;

function widthOf(measures: Measures, key: string): number {
  return measures.widths[key] ?? 0;
}

function rowWidth(widths: ReadonlyArray<number>, gap: number): number {
  if (widths.length === 0) return 0;
  return widths.reduce((sum, width) => sum + width, 0) + gap * (widths.length - 1);
}

/**
 * Which stage the tabs need for a given room: a pure function of measured widths, so a
 * resize can never feed back into it.
 */
export function planTabs(
  tools: ReadonlyArray<Tool>,
  active: ToolId | null,
  spaceActive: boolean,
  room: number,
  measures: Measures
): Plan {
  const { gap } = measures;
  const spaceWidth = (mode: TabMode) => widthOf(measures, `${mode}:space`);
  const toolWidth = (tool: Tool, mode: TabMode) =>
    widthOf(measures, `${mode === 'icon' && tool.id === active ? 'full' : mode}:${tool.id}`);

  const full = [...tools.map(tool => toolWidth(tool, 'full')), spaceWidth('full')];
  if (rowWidth(full, gap) <= room) return { stage: 1, visible: tools, hidden: [] };

  const more = widthOf(measures, 'more');
  const activeTool = tools.find(tool => tool.id === active) ?? null;
  const pick = (count: number): ReadonlyArray<Tool> => {
    let keep = tools.slice(0, count);
    if (activeTool && !keep.includes(activeTool)) {
      keep = count > 0 ? [...keep.slice(0, -1), activeTool] : [activeTool];
    }
    return tools.filter(tool => keep.includes(tool));
  };
  const planFor = (stage: 2 | 3, visible: ReadonlyArray<Tool>): Plan => ({
    stage,
    visible,
    hidden: tools.filter(tool => !visible.includes(tool))
  });

  // Stage 2: words stay, the tail goes to «Ще»; only while at least three tabs keep their words.
  for (let count = tools.length - 1; count >= MIN_WORDED; count -= 1) {
    const visible = pick(count);
    const widths = [...visible.map(tool => toolWidth(tool, 'full')), more, spaceWidth('full')];
    if (rowWidth(widths, gap) <= room) return planFor(2, visible);
  }

  // Stage 3: narrow window — icons (the active tab keeps its word), the rest in «Ще».
  const spaceMode: TabMode = spaceActive ? 'full' : 'icon';
  let best = planFor(3, []);
  for (let count = tools.length - 1; count >= 0; count -= 1) {
    const visible = pick(count);
    best = planFor(3, visible);
    const widths = [...visible.map(tool => toolWidth(tool, 'icon')), more, spaceWidth(spaceMode)];
    if (rowWidth(widths, gap) <= room) return best;
  }
  return best;
}

function sameMeasures(left: Measures | null, right: Measures): boolean {
  if (!left || left.gap !== right.gap) return false;
  const keys = Object.keys(right.widths);
  if (keys.length !== Object.keys(left.widths).length) return false;
  return keys.every(key => left.widths[key] === right.widths[key]);
}

function Tab({
  href,
  label,
  icon: Icon,
  mode,
  active,
  onGo,
  mark,
  measureKey
}: {
  href: string;
  label: string;
  icon: LucideIcon;
  mode: TabMode;
  active: boolean;
  onGo: () => void;
  mark?: ToolId;
  /** Set only in the hidden measurer: the copy is not a control. */
  measureKey?: string;
}) {
  const link = (
    <a
      className={mode === 'icon' ? 'np-b-tab is-icon' : 'np-b-tab'}
      href={href}
      aria-current={active ? 'page' : undefined}
      aria-label={mode === 'icon' ? label : undefined}
      tabIndex={measureKey ? -1 : undefined}
      data-measure={measureKey}
      onClick={event => followInApp(event, onGo)}
    >
      <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      {mode === 'full' && <span className="np-b-tab-label">{label}</span>}
      {mark && <ToolMark tool={mark} compact={mode === 'icon'} />}
    </a>
  );
  if (measureKey) return link;
  return (
    <Tooltip label={label} placement="bottom" asChild disabled={mode === 'full'}>
      {link}
    </Tooltip>
  );
}

function MoreButton({
  open,
  onPress,
  buttonRef,
  measureKey
}: {
  open: boolean;
  onPress: () => void;
  buttonRef?: RefObject<HTMLButtonElement | null>;
  measureKey?: string;
}) {
  return (
    <button
      type="button"
      ref={buttonRef}
      className="np-b-tab np-b-more"
      aria-haspopup="dialog"
      aria-expanded={open}
      tabIndex={measureKey ? -1 : undefined}
      data-measure={measureKey}
      onClick={onPress}
    >
      <Ellipsis size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      <span className="np-b-tab-label">Ще</span>
    </button>
  );
}

function MembersLink({ nav, narrow }: { nav: ProtoNav; narrow: boolean }) {
  if (narrow) {
    return (
      <IconButton label="Учасники" size="md" onClick={() => nav.go('settings', 'space-members')}>
        <Users size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
    );
  }
  return (
    <AvatarStack
      people={PEOPLE}
      max={3}
      label="Учасники"
      href={nav.href('settings', 'space-members')}
      onPress={() => nav.go('settings', 'space-members')}
    />
  );
}

/**
 * The tabs of the space, the space's own tab, and the people of the space — in the room
 * the bar leaves them. The room is the slot's width; the tabs' natural widths come from a
 * hidden copy of them, so what is on screen never decides what is on screen.
 */
export function ToolStrip({
  nav,
  tools,
  active,
  spaceActive,
  narrow
}: {
  nav: ProtoNav;
  tools: ReadonlyArray<Tool>;
  active: ToolId | null;
  spaceActive: boolean;
  narrow: boolean;
}): ReactNode {
  const slotRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const [slotWidth, setSlotWidth] = useState(0);
  const [slotGap, setSlotGap] = useState(0);
  const [measures, setMeasures] = useState<Measures | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const toolKey = tools.map(tool => tool.id).join(',');

  useLayoutEffect(() => {
    const slot = slotRef.current;
    if (!slot) return;
    const read = () => {
      setSlotWidth(Math.floor(slot.getBoundingClientRect().width));
      setSlotGap(Number.parseFloat(getComputedStyle(slot).columnGap) || 0);
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    // The slot's width comes from the bar, never from the tabs inside it (it is a flexible
    // box with no basis), so observing it cannot loop.
    const observer = new ResizeObserver(() => flushSync(read));
    observer.observe(slot);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const root = measureRef.current;
    if (!root) return;
    let cancelled = false;
    const read = () => {
      const widths: Record<string, number> = {};
      for (const element of root.querySelectorAll<HTMLElement>('[data-measure]')) {
        widths[element.dataset.measure ?? ''] = Math.ceil(element.getBoundingClientRect().width);
      }
      const gap = Number.parseFloat(getComputedStyle(root).columnGap) || 0;
      const next: Measures = { widths, gap };
      setMeasures(previous => (sameMeasures(previous, next) ? previous : next));
    };
    read();
    // The first read may have used the fallback face; the real one is wider.
    void document.fonts?.ready.then(() => {
      if (!cancelled) read();
    });
    return () => {
      cancelled = true;
    };
  }, [toolKey, narrow]);

  const plan = useMemo<Plan | null>(() => {
    if (!measures || slotWidth <= 0) return null;
    const room = slotWidth - widthOf(measures, 'members') - slotGap;
    return planTabs(tools, active, spaceActive, room, measures);
  }, [measures, slotWidth, slotGap, tools, active, spaceActive]);

  const stage = plan?.stage ?? 1;
  const visible = plan?.visible ?? tools;
  const hidden = plan?.hidden ?? [];
  const toolMode: TabMode = stage === 3 ? 'icon' : 'full';
  const spaceMode: TabMode = stage < 3 || spaceActive ? 'full' : 'icon';
  const moreShown = moreOpen && hidden.length > 0;
  if (moreOpen && hidden.length === 0) setMoreOpen(false);

  const toolTab = (tool: Tool, mode: TabMode, measureKey?: string) => (
    <Tab
      key={measureKey ?? tool.id}
      href={nav.href(tool.id)}
      label={tool.label}
      icon={tool.icon}
      mode={mode === 'icon' && tool.id === active && !measureKey ? 'full' : mode}
      active={tool.id === active}
      onGo={() => nav.go(tool.id)}
      mark={tool.id}
      measureKey={measureKey}
    />
  );
  const spaceTab = (mode: TabMode, measureKey?: string) => (
    <Tab
      href={nav.href('settings', 'space-general')}
      label="Простір"
      icon={Settings}
      mode={mode}
      active={spaceActive}
      onGo={() => nav.go('settings', 'space-general')}
      measureKey={measureKey}
    />
  );

  return (
    <div className="np-b-slot" ref={slotRef}>
      <nav
        className={plan ? 'np-b-tabs' : 'np-b-tabs is-pending'}
        aria-label="Інструменти простору"
      >
        {visible.map(tool => toolTab(tool, toolMode))}
        {hidden.length > 0 && (
          <MoreButton
            open={moreShown}
            onPress={() => setMoreOpen(open => !open)}
            buttonRef={moreRef}
          />
        )}
        {spaceTab(spaceMode)}
      </nav>
      <MembersLink nav={nav} narrow={narrow} />
      <Popover
        open={moreShown}
        onClose={() => setMoreOpen(false)}
        anchor={moreRef}
        placement="bottom-end"
        frequent
        label="Інші інструменти"
        className="np-b-menu"
      >
        {hidden.map(tool => (
          <MenuRow
            key={tool.id}
            icon={tool.icon}
            label={tool.label}
            href={nav.href(tool.id)}
            current={tool.id === active}
            trailing={<ToolMark tool={tool.id} />}
            onPress={() => {
              setMoreOpen(false);
              nav.go(tool.id);
            }}
          />
        ))}
      </Popover>
      <div className="np-b-measure" aria-hidden="true">
        <div className="np-b-measure-row" ref={measureRef}>
          {tools.map(tool => (
            <Fragment key={tool.id}>
              {toolTab(tool, 'full', `full:${tool.id}`)}
              {toolTab(tool, 'icon', `icon:${tool.id}`)}
            </Fragment>
          ))}
          {spaceTab('full', 'full:space')}
          {spaceTab('icon', 'icon:space')}
          <MoreButton open={false} onPress={() => undefined} measureKey="more" />
          <span className="np-b-measure-item" data-measure="members">
            <MembersLink nav={nav} narrow={narrow} />
          </span>
        </div>
      </div>
    </div>
  );
}
