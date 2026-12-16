/**
 * The captions as a list of lines (087, wave 3B): all the text at once, the line under the
 * playhead marked, a click to go to it and a second one to write over it. The words are the
 * recognised ones with the person's lines (`captionFixes`) in place; what is written here is
 * what the preview, the lane and the exported file say.
 *
 * Only the line under the playhead follows the clock, through a selector that answers a number,
 * so nothing is drawn again on a frame. A long list stays light with `content-visibility`.
 */

import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent
} from 'react';
import {
  CAPTION_HOLD_MS,
  captionTexts,
  type CaptionFix,
  type InsertWord
} from '@video-compressor/shared';
import { RotateCcw } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { IconButton, Textarea } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { decimalMark, formatTimelineMs } from '../time';
import { phraseIndexAt } from '../timeline/Phrases';
import { isPlaying, useClock } from './clock';
import type { MontageClock } from './types';

/** A line to show: a click on a phrase of the lane asks for one, and each ask is a new object. */
export interface CaptionFocus {
  startMs: number;
}

export interface CaptionListProps {
  words: readonly InsertWord[];
  fixes: readonly CaptionFix[] | undefined;
  clock: MontageClock;
  focus: CaptionFocus | null;
  /** The text of the recognised line `startMs`..`endMs` is now this (empty takes it off). */
  onText(startMs: number, endMs: number, text: string): void;
  onRevert(startMs: number, endMs: number): void;
}

interface RowProps {
  index: number;
  startMs: number;
  endMs: number;
  /** The start, as the timeline writes it. */
  time: string;
  text: string;
  /** What was recognised: shown, struck through, while the line is taken off. */
  recognised: string;
  fixed: boolean;
  now: boolean;
  picked: boolean;
  editing: boolean;
  onPick(index: number): void;
  onEdit(index: number): void;
  onSave(index: number, text: string | null, next: boolean): void;
  onRevert(startMs: number, endMs: number): void;
}

const Row = memo(function Row(props: RowProps) {
  const { index, startMs, endMs, time, text, recognised, fixed, now, picked, editing } = props;
  const { t } = useI18n();
  const classes = [
    'montage-caption-row',
    now ? 'is-now' : '',
    picked ? 'is-picked' : '',
    fixed ? 'is-fixed' : '',
    fixed && !text ? 'is-off' : ''
  ];
  if (editing)
    return (
      <li className={`${classes.join(' ')} is-editing`} data-line={index}>
        <span className="montage-caption-time">{time}</span>
        <LineEditor text={text} onSave={(value, next) => props.onSave(index, value, next)} />
      </li>
    );
  return (
    <li className={classes.filter(Boolean).join(' ')} data-line={index}>
      <button
        type="button"
        className="montage-caption-line"
        aria-current={now || undefined}
        onClick={() => (picked ? props.onEdit(index) : props.onPick(index))}
        onDoubleClick={() => props.onEdit(index)}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          props.onEdit(index);
        }}
      >
        <span className="montage-caption-time">{time}</span>
        <span className="montage-caption-text">{text || recognised}</span>
      </button>
      {fixed && (
        <IconButton
          size="sm"
          className="montage-caption-revert"
          label={t('montageRevert')}
          onClick={() => props.onRevert(startMs, endMs)}
        >
          <RotateCcw size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      )}
    </li>
  );
});

/** The line being written: grows with its text; Enter keeps it, Escape does not. */
function LineEditor({
  text,
  onSave
}: {
  text: string;
  onSave(text: string | null, next: boolean): void;
}) {
  const { t } = useI18n();
  const area = useRef<HTMLTextAreaElement>(null);
  const [value, setValue] = useState(text);
  // Every way out of the field comes here, and the first one wins: Enter unmounts the field,
  // which blurs it, which would save it a second time.
  const closed = useRef(false);
  const finish = (save: boolean, next = false) => {
    if (closed.current) return;
    closed.current = true;
    onSave(save ? value : null, next);
  };
  useLayoutEffect(() => {
    const node = area.current;
    if (!node) return;
    node.focus({ preventScroll: true });
    node.select();
  }, []);
  useLayoutEffect(() => {
    const node = area.current;
    if (!node) return;
    node.style.height = 'auto';
    // `scrollHeight` is without the border.
    node.style.height = `${node.scrollHeight + node.offsetHeight - node.clientHeight}px`;
  }, [value]);
  return (
    <Textarea
      ref={area}
      size="sm"
      rows={1}
      className="montage-caption-field"
      aria-label={t('montageText')}
      value={value}
      onChange={event => setValue(event.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault();
          finish(true, true);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          finish(false);
        }
      }}
    />
  );
}

export function CaptionList({ words, fixes, clock, focus, onText, onRevert }: CaptionListProps) {
  const lines = useMemo(() => captionTexts(words, fixes), [words, fixes]);
  const recognised = useMemo(() => captionTexts(words, undefined), [words]);
  // A line stays up to a moment after its last word, as the captions do.
  const spans = useMemo(
    () =>
      lines.map((line, at) => ({
        startMs: line.startMs,
        endMs: Math.min(line.endMs + CAPTION_HOLD_MS, lines[at + 1]?.startMs ?? Infinity)
      })),
    [lines]
  );
  const read = useCallback((source: MontageClock) => phraseIndexAt(spans, source.now()), [spans]);
  const current = useClock(clock, read);
  const playing = useClock(clock, isPlaying);

  const { language } = useI18n();
  const mark = useMemo(() => decimalMark(language), [language]);
  const list = useRef<HTMLUListElement>(null);
  const [picked, setPicked] = useState<number | null>(() => {
    const at = focus ? lines.findIndex(line => line.startMs === focus.startMs) : -1;
    return at >= 0 ? at : null;
  });
  const [editing, setEditing] = useState<number | null>(null);
  // The lane asked for a line: it is the picked one, whatever was picked before.
  const [asked, setAsked] = useState(focus);
  if (focus !== asked) {
    setAsked(focus);
    const at = focus ? lines.findIndex(line => line.startMs === focus.startMs) : -1;
    if (at >= 0) setPicked(at);
  }

  // The list keeps the line under the playhead in sight, unless the person has moved the list
  // since: wheel and touch are theirs, a scroll made here is not.
  const moved = useRef(false);
  const reveal = useCallback((at: number) => {
    const row = list.current?.querySelector<HTMLElement>(`[data-line="${at}"]`);
    const box = list.current;
    if (!row || !box) return;
    if (row.offsetTop < box.scrollTop) box.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight)
      box.scrollTop = row.offsetTop + row.offsetHeight - box.clientHeight;
  }, []);
  const played = useRef(playing);
  useLayoutEffect(() => {
    const turned = played.current !== playing;
    played.current = playing;
    // Stopped: nothing has moved, so neither does the list.
    if (turned && !playing) return;
    // It starts to play, or the playhead was put elsewhere by hand: the list goes along again.
    if (turned || !playing) moved.current = false;
    if (!moved.current && current >= 0) reveal(current);
  }, [current, playing, reveal]);
  useLayoutEffect(() => {
    if (picked !== null) reveal(picked);
  }, [picked, reveal]);

  const pick = useCallback(
    (at: number) => {
      moved.current = false;
      setPicked(at);
      const line = lines[at];
      if (line) clock.seek(line.startMs);
    },
    [lines, clock]
  );
  const edit = useCallback(
    (at: number) => {
      const line = lines[at];
      if (!line) return;
      clock.pause();
      if (picked !== at) {
        setPicked(at);
        clock.seek(line.startMs);
      }
      setEditing(at);
    },
    [lines, clock, picked]
  );
  const save = useCallback(
    (at: number, text: string | null, next: boolean) => {
      const line = lines[at];
      setEditing(null);
      if (line && text !== null && text.replace(/\s+/g, ' ').trim() !== line.text)
        onText(line.startMs, line.endMs, text);
      if (next && at + 1 < lines.length) edit(at + 1);
    },
    [lines, onText, edit]
  );

  const markMoved = () => {
    moved.current = true;
  };
  if (!lines.length) return null;
  return (
    <ul ref={list} className="montage-captions" onWheel={markMoved} onTouchMove={markMoved}>
      {lines.map((line, at) => (
        <Row
          key={`${line.startMs}-${line.endMs}`}
          index={at}
          startMs={line.startMs}
          endMs={line.endMs}
          time={formatTimelineMs(line.startMs, true, mark)}
          text={line.text}
          recognised={recognised[at]?.text ?? ''}
          fixed={line.fixed}
          now={at === current}
          picked={at === picked}
          editing={at === editing}
          onPick={pick}
          onEdit={edit}
          onSave={save}
          onRevert={onRevert}
        />
      ))}
    </ul>
  );
}
