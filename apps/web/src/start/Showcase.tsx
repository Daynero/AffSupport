import '../styles/start-showcase.lazy.css';
import {
  Ban,
  Broom,
  Check,
  CircleCheck,
  Copy,
  Pause,
  Play,
  RefreshCw,
  Trash2,
  X
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, type ReactNode } from 'react';
import { fileCountKey, landingCountKey, useI18n, type TranslationKey } from '../i18n';
import { ShowcasePreview } from './ShowcasePreview';
import { cx, useWords } from './scene-kit';
import { Action, DropZone, Tool, Track, type Change, type Say, type Words } from './showcase-kit';
import { showWords, type ShowWord } from './showcase-words';
import {
  HOLD,
  TOOL_WORDS,
  addExample,
  advance,
  finish,
  isBusy,
  newStory,
  overall,
  type Row,
  type RowTool,
  type ShowTool,
  type Story
} from './showcase-story';
import { leaveGhost, stillCopy, useCalm, useFrames, useOnStage } from './stage-clock';

/** How long a person's own picture stays after they leave, in milliseconds. */
const AWAY = 15_000;
const SAID_FOR = 1_800;
const FLASH_FOR = 1_500;
const TRAVEL = 280;
const STATES = {
  ready: 'statusReady',
  wait: 'launchesBulkQueued',
  done: 'statusCompleted',
  stop: 'stitcherCancelled'
} as const;
/** The stitcher's own stages, in the order it goes through them. */
const STAGES = [
  'stitcherStagePreparing',
  'stitcherStageScreens',
  'stitcherStageJoining',
  'stitcherStageVerifying'
] as const;

/** «42,9 МБ» in Ukrainian, «42.9 MB» in English; whole megabytes from ten up. */
function useSize(word: Words) {
  const { language } = useI18n();
  const format = new Intl.NumberFormat(language, { maximumFractionDigits: 1 });
  return (n: number) => `${format.format(n < 10 ? n : Math.round(n))} ${word('mb')}`;
}

/** Where each row stood before a person's press, so the list can move instead of jumping. */
type Places = Map<string, { top: number; ghost: HTMLElement | null }>;

const hasFiles = (event: { dataTransfer: DataTransfer | null }) =>
  Boolean(event.dataTransfer?.types.includes('Files'));

const rowsOf = (pane: HTMLElement | null) =>
  pane ? [...pane.querySelectorAll<HTMLElement>('.show-row')] : [];

/** Removed rows melt to the right; the rest travel to their new places. */
function travel(pane: HTMLElement, before: Places) {
  const box = pane.getBoundingClientRect();
  const list = pane.querySelector<HTMLElement>('.show-list');
  // Rows on their way reach past the list's edge: a list that fits must not grow a scrollbar.
  if (list && list.scrollHeight <= list.clientHeight) {
    list.style.overflowY = 'hidden';
    window.setTimeout(() => list.style.removeProperty('overflow-y'), TRAVEL);
  }
  for (const row of rowsOf(pane)) {
    const old = before.get(row.dataset.row ?? '');
    before.delete(row.dataset.row ?? '');
    const way = old ? old.top - (row.getBoundingClientRect().top - box.top) : 0;
    if (way)
      row.animate([{ transform: `translateY(${way}px)` }, { transform: 'none' }], {
        duration: TRAVEL,
        easing: 'cubic-bezier(.22,.9,.3,1)'
      });
  }
  for (const { top, ghost } of before.values()) {
    if (!ghost) continue;
    ghost.classList.add('is-leaving');
    ghost.style.top = `${top}px`;
    stillCopy(ghost, pane);
    ghost.animate(
      [
        { opacity: 1, transform: 'none' },
        { opacity: 0, transform: 'translateX(32px)' }
      ],
      { duration: 220, easing: 'ease-in', fill: 'forwards' }
    ).onfinish = () => ghost.remove();
  }
}

/**
 * The tools at work, on examples: one clock leads whichever tool is open. It stops off screen and
 * in a hidden tab, with reduced motion the finished state stands still, and whatever a person
 * presses really happens to the examples. A tool a person has touched keeps its state between
 * visits; an untouched one starts over.
 */
export default function Showcase({ tool }: { tool: ShowTool }) {
  const stage = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const ghosts = useRef<HTMLDivElement>(null);
  const calm = useCalm();
  const seen = useOnStage(stage);
  const { language } = useI18n();
  const word = useWords<ShowWord>(showWords);
  const count = (kind: typeof fileCountKey, n: number) => word(kind(language, n), { count: n });
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const near = useRef({ inside: false, acted: 0 });
  const said = useRef({ text: '', flash: '' });
  const timers = useRef({ said: 0, flash: 0 });
  const places = useRef<Places | null>(null);

  const stories = useRef<Partial<Record<ShowTool, Story>>>({});
  const open = useRef<ShowTool | null>(null);
  if (open.current !== tool) {
    open.current = tool;
    if (!stories.current[tool]?.touched) stories.current[tool] = newStory(tool);
  }
  const story = (stories.current[tool] ??= newStory(tool));
  if (calm && story.rows.some(isBusy)) finish(story);

  useEffect(() => {
    const running = timers.current;
    // A file let go beside the drop zone must not open instead of the page. Dragged text may land.
    const stay = (event: DragEvent) => {
      if (hasFiles(event)) event.preventDefault();
    };
    window.addEventListener('dragover', stay);
    window.addEventListener('drop', stay);
    return () => {
      window.removeEventListener('dragover', stay);
      window.removeEventListener('drop', stay);
      window.clearTimeout(running.said);
      window.clearTimeout(running.flash);
    };
  }, []);

  useFrames(seen && !calm, seconds => {
    const { inside, acted } = near.current;
    const repeat = () => {
      // A keyboard reader's place is not taken away: the story repeats once they move on.
      if (pane.current?.querySelector(':focus-visible')) return;
      if (pane.current && ghosts.current) leaveGhost(pane.current, ghosts.current);
      stories.current[tool] = newStory(tool);
      redraw();
    };
    if (!story.empty && story.rows.some(isBusy) && !story.paused) {
      story.hold = 0;
      if (story.lead > 0) story.lead -= seconds;
      else advance(story.rows, seconds);
    } else if (story.touched) {
      if (!inside && performance.now() - acted > AWAY) return repeat();
    } else {
      if (!pane.current?.querySelector('button:hover')) story.hold += seconds;
      if (story.hold >= HOLD) return repeat();
    }
    const real = overall(story);
    const gap = real - story.shown;
    const next =
      Math.abs(gap) < 3 ? real : story.shown + gap * (1 - Math.exp(-Math.min(1, seconds * 9)));
    if (next === story.shown && (story.paused || !story.rows.some(row => row.phase === 'run')))
      return;
    story.shown = next;
    redraw();
  });

  const change = useCallback<Change>(
    move => {
      near.current.acted = performance.now();
      story.touched = true;
      if (!calm && pane.current) {
        const { top } = pane.current.getBoundingClientRect();
        const view = pane.current.querySelector('.show-list')?.getBoundingClientRect();
        places.current = new Map(
          rowsOf(pane.current).map(row => {
            const box = row.getBoundingClientRect();
            // A row scrolled out of the list has no picture to leave behind.
            const inView = view && box.top >= view.top - 1 && box.bottom <= view.bottom + 1;
            const ghost = inView ? (row.cloneNode(true) as HTMLElement) : null;
            return [row.dataset.row ?? '', { top: box.top - top, ghost }];
          })
        );
      }
      move(story);
      redraw();
    },
    [calm, story]
  );

  useLayoutEffect(() => {
    const before = places.current;
    places.current = null;
    if (before && pane.current && typeof pane.current.animate === 'function')
      travel(pane.current, before);
  });

  const say = (text: string) => {
    said.current.text = text;
    window.clearTimeout(timers.current.said);
    timers.current.said = window.setTimeout(() => {
      said.current.text = '';
      redraw();
    }, SAID_FOR);
    redraw();
  };
  /** The texts are made up: the answer is shown, the person's own clipboard is left alone. */
  const copy = (id: string, answer: ShowWord) => {
    change(() => undefined);
    said.current.flash = id;
    window.clearTimeout(timers.current.flash);
    timers.current.flash = window.setTimeout(() => {
      said.current.flash = '';
      redraw();
    }, FLASH_FOR);
    say(word(answer));
  };

  return (
    <div
      ref={stage}
      className="show"
      role="group"
      aria-label={word('label')}
      onPointerEnter={() => {
        near.current.inside = true;
      }}
      onPointerLeave={() => {
        near.current.inside = false;
        // Whoever only passed over it waits less than whoever just pressed something.
        near.current.acted = Math.max(near.current.acted, performance.now() - AWAY + 6_000);
      }}
      onKeyDown={() => {
        near.current.acted = performance.now();
      }}
      onDrop={event => {
        // The zone answers for itself.
        const zone = event.target instanceof Element && event.target.closest('.show-drop');
        if (hasFiles(event) && !zone) say(word('ownFile'));
      }}
    >
      <div ref={pane} className="show-pane">
        {tool === 'preview' ? (
          <ShowcasePreview
            story={story}
            word={word}
            total={count(landingCountKey, story.rows.length)}
            calm={calm}
            change={change}
            say={answer => say(word(answer))}
          />
        ) : (
          <Rows
            tool={tool}
            story={story}
            word={word}
            total={count(tool === 'landing' ? landingCountKey : fileCountKey, story.rows.length)}
            flash={said.current.flash}
            calm={calm}
            change={change}
            copy={copy}
            say={answer => say(word(answer))}
          />
        )}
      </div>
      <div ref={ghosts} className="show-ghosts" />
      <p className="show-said" role="status">
        {said.current.text && <span>{said.current.text}</span>}
      </p>
    </div>
  );
}

function Rows({
  tool,
  story,
  word,
  total,
  flash,
  calm,
  change,
  copy,
  say
}: {
  tool: RowTool;
  story: Story;
  word: Words;
  total: string;
  flash: string;
  calm: boolean;
  change: Change;
  copy: (id: string, answer: ShowWord) => void;
  say: Say;
}) {
  const size = useSize(word);
  const { rows, picked, paused } = story;
  const { verb, drop, formats, pauses } = TOOL_WORDS[tool];
  const done = rows.filter(row => row.phase === 'done');
  const busy = rows.filter(isBusy).length;
  const startable = rows.filter(row => picked.has(row.name) && !isBusy(row));
  const before = done.reduce((sum, row) => sum + row.from, 0);
  const after = done.reduce((sum, row) => sum + row.to, 0);
  const list = useRef<HTMLUListElement>(null);
  // A new example stands first: a list scrolled down goes up to it.
  useLayoutEffect(() => {
    if (story.added && list.current) list.current.scrollTop = 0;
  }, [story.added]);
  const shrinks = tool === 'compressor' || tool === 'landing';
  const keep = (stays: (row: Row) => boolean) =>
    change(now => {
      now.rows = now.rows.filter(stays);
      now.picked = new Set(now.rows.filter(r => now.picked.has(r.name)).map(r => r.name));
      if (!now.rows.some(isBusy)) now.paused = false;
    });

  return (
    <>
      <DropZone
        title={word(drop)}
        formats={/^[a-z]/u.test(formats) ? word(formats as TranslationKey) : formats}
        onDrop={own => {
          if (own) return say('ownFile');
          change(now => {
            if (!addExample(tool, now)) say('enough');
          });
        }}
      />
      {rows.length > 0 && (
        <section className="show-card show-bar">
          <div className={cx('show-bar-row', picked.size > 0 && 'has-picked')}>
            <label className="show-all">
              <input
                type="checkbox"
                checked={picked.size === rows.length}
                onChange={() =>
                  change(now => {
                    now.picked =
                      now.picked.size === now.rows.length
                        ? new Set()
                        : new Set(now.rows.map(row => row.name));
                  })
                }
              />
              <span>{word('selectAll')}</span>
            </label>
            <div className="show-counts">
              <span>{total}</span>
              {busy > 0 && <span className="is-busy">{word('working', { n: busy })}</span>}
              {done.length > 0 && (
                <span className="is-done">{word('finished', { n: done.length })}</span>
              )}
            </div>
            <span className="show-gap" />
            {busy > 0 ? (
              <>
                {pauses && (
                  <Action
                    Icon={paused ? Play : Pause}
                    tone="main"
                    onClick={() =>
                      change(now => {
                        now.paused = !now.paused;
                      })
                    }
                  >
                    {word(paused ? 'jobResume' : 'jobPause')}
                  </Action>
                )}
                <Action
                  Icon={Ban}
                  tone="danger"
                  onClick={() =>
                    change(now => {
                      const stopped = now.rows.filter(isBusy);
                      for (const row of stopped) Object.assign(row, { phase: 'ready', p: 0 });
                      now.picked = new Set([...now.picked, ...stopped.map(row => row.name)]);
                      now.paused = false;
                    })
                  }
                >
                  {word('batchStop')}
                </Action>
              </>
            ) : startable.length > 0 ? (
              <Action
                Icon={Play}
                tone="main"
                onClick={() =>
                  change(now => {
                    for (const row of startable) Object.assign(row, { phase: 'wait', p: 0 });
                    now.picked = new Set();
                    now.lead = 0;
                  })
                }
              >
                {word(verb)} ({startable.length})
              </Action>
            ) : (
              tool === 'transcription' &&
              done.length > 0 && (
                <Action
                  Icon={flash === '*' ? Check : Copy}
                  tone="main"
                  onClick={() => copy('*', 'allCopied')}
                >
                  {word('copyAll', { n: done.length })}
                </Action>
              )
            )}
            <Tool
              Icon={Trash2}
              danger
              label={word('removeSelected')}
              disabled={!picked.size}
              onClick={() => keep(row => !picked.has(row.name))}
            />
            <Tool
              Icon={Broom}
              label={word('clearFinished')}
              disabled={!done.length}
              onClick={() => keep(row => row.phase !== 'done')}
            />
          </div>
          {busy > 0 ? (
            <div className="show-sum">
              <span>{word('of', { n: done.length, all: rows.length })}</span>
              <Track value={story.shown} label={word('landingOverallProgress')} />
              <span className="show-percent">
                {paused ? word('jobPaused') : word('percent', { n: Math.floor(story.shown) })}
              </span>
            </div>
          ) : (
            done.length > 0 && (
              <div className="show-sum is-total">
                <CircleCheck aria-hidden="true" />
                <span>{word('doneOf', { n: done.length, all: rows.length })}</span>
                {shrinks && (
                  <>
                    <span className="show-sizes">
                      {size(before)} → {size(after)}
                    </span>
                    <em>{word('saved', { n: Math.round(100 - (after / before) * 100) })}</em>
                  </>
                )}
              </div>
            )
          )}
        </section>
      )}
      <ul ref={list} className="show-list">
        {rows.map(row => (
          <RowCard
            key={row.name}
            tool={tool}
            row={row}
            paused={paused}
            picked={picked.has(row.name)}
            copied={flash === row.name}
            word={word}
            size={size}
            onPick={() =>
              change(now => {
                const next = new Set(now.picked);
                if (!next.delete(row.name)) next.add(row.name);
                now.picked = next;
              })
            }
            onPause={() =>
              change(now => {
                now.paused = !now.paused;
              })
            }
            onAgain={() => {
              change(now => {
                Object.assign(row, { phase: 'wait', p: 0 });
                now.lead = 0;
              });
              // With reduced motion it is done at once, and the picture alone would not say so.
              if (calm) say(tool === 'landing' ? 'landingStatusDone' : 'statusCompleted');
            }}
            onCopy={() => copy(row.name, 'copied')}
            onRemove={() => keep(other => other !== row)}
          />
        ))}
      </ul>
    </>
  );
}

function RowCard({
  tool,
  row,
  paused,
  picked,
  copied,
  word,
  size,
  onPick,
  onPause,
  onAgain,
  onCopy,
  onRemove
}: {
  tool: RowTool;
  row: Row;
  paused: boolean;
  picked: boolean;
  copied: boolean;
  word: Words;
  size: (n: number) => string;
  onPick: () => void;
  onPause: () => void;
  onAgain: () => void;
  onCopy: () => void;
  onRemove: () => void;
}) {
  const { name, from, to, phase, p } = row;
  const { run, pauses } = TOOL_WORDS[tool];
  const state =
    phase === 'run'
      ? paused
        ? 'jobPaused'
        : run
      : phase === 'done' && tool === 'landing'
        ? 'landingStatusDone'
        : STATES[phase];
  const meta =
    tool === 'landing'
      ? word(row.meta as ShowWord)
      : tool === 'transcription' && phase !== 'ready'
        ? word('transcriptionMeta', { n: row.meta })
        : row.meta;
  const stage = STAGES[Math.min(3, Math.floor(p / 25))]!;

  let result: ReactNode = tool !== 'transcription' && (
    <small className="show-note">{size(from)}</small>
  );
  if (phase === 'run')
    result = (
      <>
        <div className="show-run">
          <Track value={p} label={name} />
          <span className="show-percent">{word('percent', { n: Math.floor(p) })}</span>
        </div>
        {tool === 'stitcher' && <small className="show-note">{word(stage)}</small>}
      </>
    );
  else if (phase === 'done')
    result =
      tool === 'transcription' ? (
        <p className="show-text" lang="tr">
          {row.note}
        </p>
      ) : (
        <>
          <p className="show-text">
            <span>{size(from)} →</span> <b>{size(to)}</b>
            {to < from && <em>−{word('percent', { n: Math.round((1 - to / from) * 100) })}</em>}
          </p>
          <small className="show-note">
            {tool === 'stitcher'
              ? word('stitcherNow', { n: row.note })
              : tool === 'landing'
                ? word(row.note as ShowWord)
                : name.replace('.mp4', '_compressed.mp4')}
          </small>
        </>
      );

  return (
    <li className={cx('show-card show-row', `is-${phase}`, picked && 'is-picked')} data-row={name}>
      <input
        type="checkbox"
        aria-label={`${word('select')} ${name}`}
        checked={picked}
        onChange={onPick}
      />
      <div className="show-name">
        <div>
          <b>{name}</b>
          <span key={state} className="show-badge">
            {word(state)}
          </span>
        </div>
        <small className="show-note">{meta}</small>
      </div>
      <div key={phase} className="show-result">
        {result}
      </div>
      <div className="show-acts">
        {phase === 'run' && pauses && (
          <Tool
            Icon={paused ? Play : Pause}
            label={`${word(paused ? 'jobResume' : 'jobPause')}: ${name}`}
            onClick={onPause}
          />
        )}
        {phase === 'done' && tool === 'transcription' && (
          <Action Icon={copied ? Check : Copy} tone="small" onClick={onCopy}>
            {word('transcriptionCopy')}
          </Action>
        )}
        {phase === 'done' && (
          <Tool
            Icon={RefreshCw}
            label={`${word(tool === 'landing' ? 'landingRepeat' : 'retry')}: ${name}`}
            onClick={onAgain}
          />
        )}
        {isBusy(row) ? (
          <Tool Icon={X} danger label={`${word('cancel')}: ${name}`} onClick={onRemove} />
        ) : (
          <Tool
            Icon={Trash2}
            danger
            label={`${word('quickCatalogRemove')}: ${name}`}
            onClick={onRemove}
          />
        )}
      </div>
    </li>
  );
}
