import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Check, ChevronDown, ChevronUp, FolderSearch, RotateCcw, X } from 'lucide-react';
import type {
  NativeActionKind,
  NativeActivityItem,
  NativePreviewProgress
} from '@video-compressor/shared';
import { Button, IconButton } from '../components/ui/Button';
import { HexGlyph } from '../components/ui/HexGlyph';
import { ICON_STROKE } from '../components/icons';
import {
  clamp,
  cutHead,
  etaMinutes,
  glyphFor,
  previewsPercent,
  splitName,
  widgetView,
  type WidgetMode,
  type WidgetSnapshot,
  type WidgetView
} from './model';
import type { WidgetKey, WidgetTranslate } from './widget-strings';

/**
 * The activity widget: the agent's progress panel under the menu-bar icon, in the four
 * states the owner approved — the list (W-list), the list finishing after the current file
 * (W-finishing), the pill (W-pill) and the end (W-done).
 *
 * Pure: it draws one snapshot and reports what was pressed. Reading the agent, talking to the
 * native window and deciding the mode belong to `WidgetApp`, so `/design` and the tests can
 * show any state from a fixture. No explanatory text anywhere: words are the counts, the names
 * and the actions; a hint carries a control's name only where the icon alone does not.
 */

export type WidgetAction =
  | { type: 'cancel-all' }
  | { type: 'finish-after-current' }
  | { type: 'cancel'; id: string }
  | { type: 'retry'; id: string }
  | { type: 'reveal'; id: string }
  | { type: 'reveal-all' }
  | { type: 'collapse' }
  | { type: 'expand' }
  | { type: 'close' };

export type WidgetPlatform = 'mac' | 'windows';

export interface ActivityWidgetProps {
  snapshot: WidgetSnapshot;
  mode: WidgetMode;
  t: WidgetTranslate;
  platform?: WidgetPlatform;
  onAction: (action: WidgetAction) => void;
}

/** The check of a finished row is a touch heavier than the line icons, as in the approved sheet. */
const CHECK_STROKE = 2.25;

const KIND_LABEL: Record<NativeActionKind, WidgetKey> = {
  transcription: 'widgetKindTranscription',
  compress: 'widgetKindCompress',
  'compress-trim': 'widgetKindCompressTrim',
  'image-conversion': 'widgetKindConversion'
};

/** `translateX` of a full-width fill: the end stays round at every width, and only transform moves. */
function fill(percent: number): CSSProperties {
  return { '--fill-ratio': clamp(percent) / 100 } as CSSProperties;
}

let measuring: CanvasRenderingContext2D | null | undefined;

/** Text width in the element's own font, from one shared canvas: no layout reads per try. */
function textMeasure(element: HTMLElement): ((text: string) => number) | null {
  if (measuring === undefined) measuring = document.createElement('canvas').getContext('2d');
  const context = measuring;
  if (!context) return null;
  const style = getComputedStyle(element);
  context.font = style.font || `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`.trim();
  return text => context.measureText(text).width;
}

/**
 * The width the name may take. In the list the grid gives the cell its width whatever the text;
 * in the pill the name shrinks to its text up to a cap, so the cap is the room — measuring the
 * box there would shrink the cut on every pass.
 */
function roomFor(element: HTMLElement): number {
  const cap = Number.parseFloat(getComputedStyle(element).maxWidth);
  return Number.isFinite(cap) ? cap : element.clientWidth;
}

/**
 * A file name cut in the middle with the ellipsis tight against the tail. The cut is measured
 * once per width and redone only when the width or the name changes; until then (and wherever
 * measuring is not possible) CSS `text-overflow` on the head is the fallback.
 */
function FileName({ name, tail }: { name: string; tail?: number }) {
  const parts = splitName(name, tail);
  const box = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState<string | null>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    let width = -1;
    const fit = () => {
      const room = roomFor(element);
      if (room === width) return;
      width = room;
      // Nothing laid out (a hidden window, a test DOM): leave the CSS cut alone.
      const measure = room > 0 ? textMeasure(element) : null;
      // One pixel of slack: canvas and layout round sub-pixel widths differently.
      setCut(measure ? cutHead(parts.head, parts.tail, room - 1, measure) : null);
    };
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, [parts.head, parts.tail]);
  return (
    <span className="widget-name" title={name} ref={box}>
      <span className="widget-name-head">{cut ?? parts.head}</span>
      <span className="widget-name-tail">{parts.tail}</span>
    </span>
  );
}

function Bar({ percent, tone }: { percent: number; tone: 'live' | 'failed' | 'total' }) {
  return (
    <div className={`widget-bar is-${tone}`} aria-hidden="true">
      <div className="widget-bar-fill" style={fill(percent)} />
    </div>
  );
}

function RowGlyph({ item, t }: { item: NativeActivityItem; t: WidgetTranslate }) {
  const glyph = glyphFor(item.kind);
  const label = t(KIND_LABEL[item.kind]);
  switch (item.status) {
    case 'processing':
      return <HexGlyph glyph={glyph} tone="active" progress={clamp(item.progress)} label={label} />;
    case 'completed':
      return <HexGlyph glyph={glyph} tone="done" progress={100} label={label} />;
    case 'failed':
      return <HexGlyph glyph={glyph} tone="quiet" alert label={label} />;
    case 'cancelled':
      return <HexGlyph glyph={glyph} tone="quiet" faded label={label} />;
    default:
      return <HexGlyph glyph={glyph} tone="quiet" label={label} />;
  }
}

function previewsLabel(previews: NativePreviewProgress, t: WidgetTranslate): string {
  return previews.total === null
    ? t('widgetPreviews')
    : t('widgetPreviewsCount', { done: previews.done, total: previews.total });
}

/** The background picture work as one line of the list: nothing to cancel, only how far it is. */
function PreviewsRow({ previews, t }: { previews: NativePreviewProgress; t: WidgetTranslate }) {
  const percent = previewsPercent(previews);
  return (
    <li className="widget-row is-processing is-previews">
      <HexGlyph glyph="idle" tone="active" progress={percent} />
      <span className="widget-name widget-number">{previewsLabel(previews, t)}</span>
      <span className="widget-row-trailing" />
      {percent !== null && <Bar percent={percent} tone="live" />}
    </li>
  );
}

/** Only pictures are being made: the card is that one line, with the way out. */
function PreviewsCard({
  previews,
  t,
  onClose
}: {
  previews: NativePreviewProgress;
  t: WidgetTranslate;
  onClose: () => void;
}) {
  const percent = previewsPercent(previews);
  return (
    <section className="widget-card widget-panel is-running">
      <header className="widget-head">
        <div className="widget-head-row">
          <span className="widget-title widget-number">{previewsLabel(previews, t)}</span>
          <span className="widget-meta widget-number">
            {percent !== null && <span>{t('widgetPercent', { percent })}</span>}
          </span>
          <IconButton
            size="xs"
            label={t('widgetClose')}
            title=""
            className="widget-icon"
            onClick={onClose}
          >
            <X strokeWidth={ICON_STROKE} />
          </IconButton>
        </div>
        {percent !== null && <Bar percent={percent} tone="total" />}
      </header>
    </section>
  );
}

function Row({
  item,
  t,
  revealLabel,
  onAction
}: {
  item: NativeActivityItem;
  t: WidgetTranslate;
  revealLabel: string;
  onAction: (action: WidgetAction) => void;
}) {
  const percent = clamp(item.progress);
  let trailing = null;
  let bar = null;
  switch (item.status) {
    case 'processing':
      trailing = (
        <>
          <span className="widget-number">{t('widgetPercent', { percent })}</span>
          <IconButton
            size="xs"
            label={t('widgetCancelItem')}
            title=""
            className="widget-icon is-on-hover"
            onClick={() => onAction({ type: 'cancel', id: item.id })}
          >
            <X strokeWidth={ICON_STROKE} />
          </IconButton>
        </>
      );
      bar = <Bar percent={percent} tone="live" />;
      break;
    case 'queued':
      trailing = (
        <IconButton
          size="xs"
          label={t('widgetRemoveItem')}
          title=""
          className="widget-icon is-on-hover"
          onClick={() => onAction({ type: 'cancel', id: item.id })}
        >
          <X strokeWidth={ICON_STROKE} />
        </IconButton>
      );
      break;
    case 'failed':
      trailing = (
        <IconButton
          size="xs"
          label={t('widgetRetry')}
          className="widget-icon"
          onClick={() => onAction({ type: 'retry', id: item.id })}
        >
          <RotateCcw strokeWidth={ICON_STROKE} />
        </IconButton>
      );
      bar = <Bar percent={100} tone="failed" />;
      break;
    case 'completed':
      trailing = (
        <>
          <Check
            className="widget-check is-off-hover"
            strokeWidth={CHECK_STROKE}
            aria-hidden="true"
          />
          <IconButton
            size="xs"
            label={revealLabel}
            className="widget-icon is-on-hover"
            onClick={() => onAction({ type: 'reveal', id: item.id })}
          >
            <FolderSearch strokeWidth={ICON_STROKE} />
          </IconButton>
        </>
      );
      break;
    default:
      break;
  }
  return (
    <li className={`widget-row is-${item.status}`} data-id={item.id}>
      <RowGlyph item={item} t={t} />
      <FileName name={item.name} />
      <span className="widget-row-trailing">{trailing}</span>
      {bar}
    </li>
  );
}

function Footer({
  view,
  t,
  revealLabel,
  onAction
}: {
  view: WidgetView;
  t: WidgetTranslate;
  revealLabel: string;
  onAction: (action: WidgetAction) => void;
}) {
  if (view.state === 'done') {
    if (!view.hasResults) return null;
    return (
      <footer className="widget-foot">
        <Button
          size="sm"
          color="neutral"
          variant="soft"
          className="widget-action is-soft"
          leading={<FolderSearch strokeWidth={ICON_STROKE} />}
          onClick={() => onAction({ type: 'reveal-all' })}
        >
          {revealLabel}
        </Button>
      </footer>
    );
  }
  return (
    <footer className="widget-foot">
      {view.hasQueued && (
        <Button
          size="sm"
          color="neutral"
          variant="soft"
          className="widget-action is-soft"
          onClick={() => onAction({ type: 'finish-after-current' })}
        >
          {t('widgetFinishAfterThis')}
        </Button>
      )}
      <Button
        size="sm"
        color="neutral"
        variant="ghost"
        className="widget-action is-quiet"
        onClick={() => onAction({ type: 'cancel-all' })}
      >
        {t('widgetCancelAll')}
      </Button>
    </footer>
  );
}

function Pill({
  view,
  t,
  onAction
}: {
  view: WidgetView;
  t: WidgetTranslate;
  onAction: (action: WidgetAction) => void;
}) {
  const current = view.current;
  return (
    <div className="widget-card widget-pill">
      {current ? (
        <>
          <HexGlyph
            glyph={glyphFor(current.kind)}
            tone="active"
            progress={clamp(current.progress)}
            label={t(KIND_LABEL[current.kind])}
          />
          <FileName name={current.name} tail={7} />
          <span className="widget-number widget-muted">
            {t('widgetPercent', { percent: clamp(current.progress) })}
          </span>
        </>
      ) : (
        <HexGlyph glyph="idle" tone="active" />
      )}
      <span className="widget-pill-count widget-number">
        {t('widgetCount', { done: view.finished, total: view.counted })}
      </span>
      <IconButton
        size="xs"
        label={t('widgetExpand')}
        title=""
        className="widget-icon"
        onClick={() => onAction({ type: 'expand' })}
      >
        <ChevronDown strokeWidth={ICON_STROKE} />
      </IconButton>
    </div>
  );
}

/**
 * The card with nothing to list — no work, or a feed never read: a title and a way out. The
 * window is transparent, so a page that draws nothing is a click on the icon that does nothing.
 */
export function NoticeCard({
  title,
  t,
  onClose
}: {
  title: string;
  t: WidgetTranslate;
  onClose: () => void;
}) {
  return (
    <section className="widget-card widget-panel is-notice">
      <header className="widget-head">
        <div className="widget-head-row">
          <span className="widget-title">{title}</span>
          <span className="widget-meta" />
          <IconButton
            size="xs"
            label={t('widgetClose')}
            title=""
            className="widget-icon"
            onClick={onClose}
          >
            <X strokeWidth={ICON_STROKE} />
          </IconButton>
        </div>
      </header>
    </section>
  );
}

export function ActivityWidget({
  snapshot,
  mode,
  t,
  platform = 'mac',
  onAction
}: ActivityWidgetProps) {
  const view = widgetView(snapshot);
  const { previews } = snapshot;
  if (previews && view.items.length === 0) {
    return <PreviewsCard previews={previews} t={t} onClose={() => onAction({ type: 'close' })} />;
  }
  if (view.state === 'idle') {
    return <NoticeCard title={t('widgetIdle')} t={t} onClose={() => onAction({ type: 'close' })} />;
  }
  const revealLabel = t(platform === 'windows' ? 'widgetRevealExplorer' : 'widgetRevealFinder');
  if (mode === 'pill' && view.state === 'running') {
    return <Pill view={view} t={t} onAction={onAction} />;
  }
  const done = view.state === 'done';
  const minutes = etaMinutes(view.etaSec);
  return (
    <section className={`widget-card widget-panel is-${view.state}`}>
      <header className="widget-head">
        <div className="widget-head-row">
          <span className="widget-title widget-number">
            {done
              ? t('widgetDone')
              : t('widgetCount', { done: view.finished, total: view.counted })}
          </span>
          <span className="widget-meta widget-number">
            {done ? (
              <span>{t('widgetCount', { done: view.completed, total: view.counted })}</span>
            ) : (
              <>
                {minutes !== null && (
                  <>
                    <span>{t('widgetEta', { minutes })}</span>
                    <span className="widget-meta-dot" aria-hidden="true">
                      ·
                    </span>
                  </>
                )}
                <span>{t('widgetPercent', { percent: view.percent })}</span>
              </>
            )}
          </span>
          {done ? (
            <IconButton
              size="xs"
              label={t('widgetClose')}
              title=""
              className="widget-icon"
              onClick={() => onAction({ type: 'close' })}
            >
              <X strokeWidth={ICON_STROKE} />
            </IconButton>
          ) : (
            <IconButton
              size="xs"
              label={t('widgetCollapse')}
              title=""
              className="widget-icon"
              onClick={() => onAction({ type: 'collapse' })}
            >
              <ChevronUp strokeWidth={ICON_STROKE} />
            </IconButton>
          )}
        </div>
        {!done && <Bar percent={view.percent} tone="total" />}
      </header>
      <ul className="widget-list">
        {view.items.map(item => (
          <Row key={item.id} item={item} t={t} revealLabel={revealLabel} onAction={onAction} />
        ))}
        {previews && <PreviewsRow previews={previews} t={t} />}
      </ul>
      <Footer view={view} t={t} revealLabel={revealLabel} onAction={onAction} />
    </section>
  );
}
