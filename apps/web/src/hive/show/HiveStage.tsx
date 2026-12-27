import { AudioLines, Combine, Eye, Shrink, SlidersHorizontal } from 'lucide-react';
import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { Tabs } from '../../components/ui/index';
import { useCalm } from '../../start/stage-clock';
import '../../styles/hive-show.lazy.css';
import { cx, glowOf, ShowPanel, useShowWords } from './kit';
import { createStage, type Stage, type StageHandle } from './stage';
import type { ToolShowId } from './stories';
import { TOOL_VIEWS } from './ToolShows';

const ICONS = {
  compress: Shrink,
  cover: Combine,
  transcribe: AudioLines,
  landopt: SlidersHorizontal,
  landview: Eye
} as const satisfies Record<ToolShowId, unknown>;

const panelId = (tool: ToolShowId) => `hive-tool-${tool}`;
const nothing = () => {};

/**
 * The tools at work: a title, a tab for each and the panel a cell of the wall opens into. React
 * draws the picture once; the story, the opening and the marks on the tabs are written straight
 * into the page by `createStage`, a frame at a time, when the page's director says so.
 */
export function HiveStage({
  tools,
  pinned = false,
  id = 'tools',
  onWake = nothing,
  ref
}: {
  tools: readonly ToolShowId[];
  /** True inside the pinned first screen, where the panel opens from the wall. */
  pinned?: boolean;
  id?: string;
  /** Called when something started that needs frames, so a sleeping loop can start again. */
  onWake?: () => void;
  ref?: Ref<StageHandle>;
}) {
  const words = useShowWords();
  const calm = useCalm();
  const section = useRef<HTMLElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const stage = useRef<Stage | null>(null);
  const kept = useRef<{ tool: ToolShowId; ready: boolean; open: number } | undefined>(undefined);
  const latest = useRef({ words, onWake });
  const [picked, setPicked] = useState<ToolShowId>(tools[0]!);
  const tool = tools.includes(picked) ? picked : tools[0]!;
  const list = tools.join();

  useLayoutEffect(() => {
    latest.current = { words, onWake };
  });

  useLayoutEffect(() => {
    const made = createStage(section.current!, {
      calm,
      pinned,
      words: () => latest.current.words,
      onPick: setPicked,
      onWake: () => latest.current.onWake(),
      start: kept.current
    });
    stage.current = made;
    return () => {
      kept.current = { tool: made.tool, ready: made.ready, open: made.open };
      stage.current = null;
      made.destroy();
    };
  }, [calm, pinned, list]);

  // Other words have other widths, and the letters being typed change with them.
  useLayoutEffect(() => stage.current?.size(), [words]);

  // On a phone the row scrolls sideways: the picked tab comes to its middle.
  useLayoutEffect(() => {
    const row = strip.current?.querySelector<HTMLElement>('[role="tablist"]');
    const tab = row?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!row || !tab || row.scrollWidth <= row.clientWidth) return;
    row.scrollTo({
      left: tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2,
      behavior: calm ? 'auto' : 'smooth'
    });
  }, [tool, calm]);

  useImperativeHandle(
    ref,
    () => ({
      get element() {
        return section.current;
      },
      get tool() {
        return stage.current?.tool ?? tool;
      },
      get ready() {
        return stage.current?.ready ?? false;
      },
      get busy() {
        return stage.current?.busy ?? false;
      },
      pick: (next, byPerson) => stage.current?.pick(next, byPerson),
      prepare: () => stage.current?.prepare(),
      setOpen: (q, cell) => stage.current?.setOpen(q, cell),
      setHeads: share => stage.current?.setHeads(share),
      setShown: (shown, reachable) => stage.current?.setShown(shown, reachable),
      frame: seconds => stage.current?.frame(seconds),
      size: () => stage.current?.size(),
      load: () => stage.current?.load()
    }),
    [tool]
  );

  return (
    <section
      ref={section}
      id={id}
      className={cx('hive-show hs-tools', pinned && 'is-pinned')}
      style={glowOf(tool)}
    >
      <div className="hs-wrap">
        <div className="hs-head">
          <h2>{words.toolsHead}</h2>
          <p className="hs-lines">
            {tools.map(item => (
              <span
                key={item}
                className={cx(item === tool && 'is-on')}
                aria-hidden={item === tool ? undefined : true}
              >
                {words[TOOL_VIEWS[item].line]}
              </span>
            ))}
          </p>
        </div>
        <div ref={strip} className="hs-tabbar">
          <Tabs
            className="hs-tabs"
            variant="pill"
            label={words.toolTabs}
            value={tool}
            onChange={next => stage.current?.pick(next, true)}
            panelId={panelId}
            items={tools.map(item => {
              const Icon = ICONS[item];
              return {
                id: item,
                label: (
                  <span style={glowOf(item)}>
                    <Icon aria-hidden="true" />
                    {words[TOOL_VIEWS[item].name]}
                    <i className="hs-tab-time" aria-hidden="true" />
                  </span>
                )
              };
            })}
          />
        </div>
        <div className="hs-panels">
          {tools.map(item => {
            const { View, seed, alt } = TOOL_VIEWS[item];
            return (
              <div
                key={item}
                id={panelId(item)}
                role="tabpanel"
                aria-labelledby={`tab-${item}`}
                className={cx('hs-tool', item === tool && 'is-on')}
                inert={item !== tool}
                style={glowOf(item)}
              >
                <ShowPanel id={item} seed={seed} alt={words[alt]}>
                  <View words={words} />
                </ShowPanel>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

/** A chunk of its own (`livePart`), which is asked for again by its default export. */
export default HiveStage;
