/**
 * What is selected, on the right (087): the captions when nothing is, an insert, the hook or
 * the music otherwise. Only this column changes with the selection; the picture and the
 * timeline stay where they are.
 *
 * Volume is not here: it is the line on the clip itself, drawn over its sound. Every control
 * changes the document through `edit`, and one gesture is one step of the history.
 */

import {
  CAPTION_STYLES,
  INSERT_BLUR_DEFAULT,
  INSERT_BLUR_MAX,
  INSERT_CAPTION_SCALE_RANGE,
  INSERT_HOOK_MAX_SECONDS,
  INSERT_FRAME_SCALE_MAX,
  INSERT_FRAME_SCALE_MIN,
  INSERT_HOOK_MIN_MS,
  type DrawnCaptionStyle,
  type InsertFrame,
  type InsertWord,
  type InsertCaptionStyle,
  type InsertPlacement
} from '@video-compressor/shared';
import { Ban, CopyCheck, Dices, Replace, RotateCcw } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import {
  Button,
  IconButton,
  Input,
  InputNumber,
  RadioGroup,
  Slider,
  Switch
} from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { useRef } from 'react';
import { CAPTION_FONT_FAMILY } from '../preview/captionDraw';
import type { TranslationKey } from '../../i18n';
import {
  blocksOf,
  blursOf,
  dragInsert,
  withBlur,
  withFrame,
  withHookLength,
  withZoom,
  type MontageContext
} from './document';
import { CaptionList, type CaptionFocus, type CaptionListProps } from './CaptionList';
import type {
  MediaLibrary,
  MontageBlock,
  MontageClock,
  MontageDoc,
  MontageEdit,
  MontageSelection
} from './types';
import { MenuValue, SettingRow } from './settings';
import { approved, isUnspoken } from './unspoken';
import { UnspokenNote } from './UnspokenNote';
import type { MontageItem } from './useEditing';

export interface InspectorProps {
  doc: MontageDoc;
  selection: MontageSelection;
  /** Several blocks selected together; empty for one or none. */
  group?: readonly MontageBlock[];
  onSelectAll?(): void;
  context: MontageContext;
  library: MediaLibrary;
  edit: MontageEdit;
  settle(): void;
  /** Listens to the video anew; null when its words cannot be heard again. */
  onListenAgain: (() => void) | null;
  onReplace(target: MontageItem): void;
  onReroll(target: MontageItem): void;
  onRemove(target: MontageItem): void;
  /** The recognised words and the clock, for the list of caption lines. */
  words: readonly InsertWord[];
  clock: MontageClock;
  /** The line the lane asked to show. */
  captionFocus: CaptionFocus | null;
  /** The video's captions are burned in: there are none to choose or write. */
  finished?: boolean;
  onCaptionText: CaptionListProps['onText'];
}

const STYLES: readonly InsertCaptionStyle[] = ['none', 'classic', 'bold', 'karaoke'];
const STYLE_KEYS: Record<InsertCaptionStyle, TranslationKey> = {
  none: 'insertsCaptionsNone',
  classic: 'insertsCaptionsClassic',
  bold: 'insertsCaptionsBold',
  karaoke: 'insertsCaptionsKaraoke'
};
const ZOOMS: readonly InsertPlacement['zoom'][] = ['combo', 'in', 'out', 'none'];
const ZOOM_KEYS: Record<InsertPlacement['zoom'], TranslationKey> = {
  combo: 'insertsZoomCombo',
  in: 'insertsZoomIn',
  out: 'insertsZoomOut',
  none: 'insertsZoomNone'
};

/** Tenths of a second, as the fields show them. */
const tenths = (ms: number) => Math.round(ms / 100) / 10;
const ms = (seconds: number) => Math.round(seconds * 1000);

/**
 * Whether the column has anything to show: the item selected, or else the captions. A finished
 * video has no captions of its own, so with nothing selected its column is empty.
 */
export function inspectorShows(
  doc: MontageDoc,
  selection: MontageSelection,
  finished: boolean
): boolean {
  if (typeof selection === 'number' && doc.placements.some(item => item.slotIndex === selection))
    return true;
  if (selection === 'hook' && doc.hook) return true;
  if (selection === 'music' && doc.music) return true;
  return !finished;
}

export function Inspector(props: InspectorProps) {
  const { doc, selection, library, context } = props;
  const { t } = useI18n();
  const placement =
    typeof selection === 'number'
      ? doc.placements.find(item => item.slotIndex === selection)
      : undefined;
  const nameOf = (key: string) => library.facts(key)?.name ?? '';
  const group = props.group ?? [];
  const blur = (targets: readonly MontageBlock[]) => (
    <BlurRows
      key={targets.join()}
      doc={doc}
      targets={targets}
      edit={props.edit}
      settle={props.settle}
    />
  );
  const all = blocksOf(doc).length;
  const selectAll = all > 1 && group.length < all ? props.onSelectAll : undefined;

  if (group.length)
    return (
      <>
        <Head name={t('montageSelected', { count: group.length })} onSelectAll={selectAll} />
        <div className="montage-scroll">
          <section className="montage-section">
            <ul className="montage-rows">{blur(group)}</ul>
          </section>
        </div>
      </>
    );

  if (placement)
    return (
      <>
        <Head name={nameOf(placement.clipKey)} onSelectAll={selectAll} />
        <div className="montage-scroll">
          <section className="montage-section">
            {isUnspoken(placement) && (
              <UnspokenNote
                item={placement}
                words={props.words}
                finished={props.finished === true}
                onApprove={() => props.edit(next => approved(next, placement.slotIndex))}
                onRemove={() => props.onRemove(placement.slotIndex)}
              />
            )}
            <Actions
              onReplace={() => props.onReplace(placement.slotIndex)}
              onAnother={() => props.onReroll(placement.slotIndex)}
            />
            <ul className="montage-rows">
              <SettingRow label={t('montageStartAt')}>
                <Seconds
                  label={t('montageStartAt')}
                  value={tenths(placement.startMs)}
                  min={0}
                  max={tenths(context.totalMs)}
                  onChange={value =>
                    props.edit(next =>
                      dragInsert(
                        next,
                        placement.slotIndex,
                        'move',
                        ms(value) - placement.startMs,
                        context
                      )
                    )
                  }
                />
              </SettingRow>
              <SettingRow label={t('montageLength')}>
                <Seconds
                  label={t('montageLength')}
                  value={tenths(placement.endMs - placement.startMs)}
                  min={0.1}
                  max={tenths(context.totalMs)}
                  onChange={value =>
                    props.edit(next =>
                      dragInsert(
                        next,
                        placement.slotIndex,
                        'end',
                        ms(value) - (placement.endMs - placement.startMs),
                        context
                      )
                    )
                  }
                />
              </SettingRow>
              <SettingRow label={t('montageMotion')}>
                <MenuValue
                  label={t('montageMotion')}
                  value={t(ZOOM_KEYS[placement.zoom])}
                  items={ZOOMS.map(zoom => ({
                    id: zoom,
                    label: t(ZOOM_KEYS[zoom]),
                    checked: placement.zoom === zoom,
                    onSelect: () => props.edit(next => withZoom(next, zoom, placement.slotIndex))
                  }))}
                />
              </SettingRow>
              <FrameRow
                frame={placement.frame}
                edit={props.edit}
                settle={props.settle}
                target={placement.slotIndex}
              />
              {blur([placement.slotIndex])}
            </ul>
          </section>
        </div>
      </>
    );

  if (selection === 'hook' && doc.hook) {
    const { hook } = doc;
    return (
      <>
        <Head name={nameOf(hook.clipKey)} onSelectAll={selectAll} />
        <div className="montage-scroll">
          <section className="montage-section">
            <Actions
              onReplace={() => props.onReplace('hook')}
              onAnother={() => props.onReroll('hook')}
            />
            <ul className="montage-rows">
              <SettingRow label={t('montageLength')}>
                <Seconds
                  label={t('montageLength')}
                  value={tenths(hook.durationMs)}
                  min={INSERT_HOOK_MIN_MS / 1000}
                  max={INSERT_HOOK_MAX_SECONDS}
                  onChange={value => props.edit(next => withHookLength(next, ms(value), context))}
                />
              </SettingRow>
              <SettingRow label={t('montageText')}>
                <Input
                  size="sm"
                  value={doc.hookText}
                  maxLength={120}
                  aria-label={t('montageText')}
                  placeholder={t('insertsHookTextPlaceholder')}
                  onChange={event =>
                    props.edit(next => ({ ...next, hookText: event.target.value }), true)
                  }
                  onBlur={props.settle}
                />
              </SettingRow>
              <FrameRow frame={hook.frame} edit={props.edit} settle={props.settle} target="hook" />
              {blur(['hook'])}
            </ul>
          </section>
        </div>
      </>
    );
  }

  if (selection === 'music' && doc.music)
    return (
      <>
        <Head name={nameOf(doc.music.clipKey)} />
        <div className="montage-scroll">
          <section className="montage-section">
            <Actions
              onReplace={() => props.onReplace('music')}
              onAnother={() => props.onReroll('music')}
            />
          </section>
        </div>
      </>
    );

  return props.finished ? null : <Captions {...props} />;
}

// ---------------------------------------------------------------- the captions

function Captions({
  doc,
  edit,
  settle,
  onListenAgain,
  words,
  clock,
  captionFocus,
  onCaptionText
}: InspectorProps) {
  const { t } = useI18n();
  const style = doc.captions;
  const layout = doc.captionLayout;
  const [minScale, maxScale] = INSERT_CAPTION_SCALE_RANGE;
  const spec = style === 'none' ? null : CAPTION_STYLES[style];
  // The slider reads from the bottom; the layout keeps the line's bottom edge from the top.
  const highest = spec ? Math.floor((0.98 - spec.size * layout.scale) * 100) : 0;
  const fromBottom = spec
    ? Math.min(highest, Math.max(2, Math.round((1 - (layout.y ?? spec.bottom)) * 100)))
    : 0;

  return (
    <>
      <div className="montage-inspector-head">{t('insertsCaptions')}</div>
      <div className="montage-scroll is-captions">
        <section className="montage-section">
          <RadioGroup<InsertCaptionStyle>
            variant="cards"
            className="montage-styles"
            label={t('insertsCaptions')}
            value={style}
            options={STYLES.map(value => ({
              value,
              label: (
                <>
                  <span className="visually-hidden">{t(STYLE_KEYS[value])}</span>
                  {value === 'none' ? (
                    <Ban size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  ) : (
                    <StyleSample style={value} word={t(STYLE_KEYS[value])} />
                  )}
                </>
              )
            }))}
            onChange={captions => edit(current => ({ ...current, captions }))}
          />
          {spec && (
            <ul className="montage-rows">
              <SettingRow label={t('montageSize')}>
                <Slider
                  size="sm"
                  aria-label={t('montageSize')}
                  min={minScale * 100}
                  max={maxScale * 100}
                  step={5}
                  value={Math.round(layout.scale * 100)}
                  onChange={value =>
                    edit(
                      current => ({
                        ...current,
                        captionLayout: { ...current.captionLayout, scale: value / 100 }
                      }),
                      true
                    )
                  }
                  onChangeEnd={settle}
                />
              </SettingRow>
              <SettingRow label={t('montageHeight')}>
                <Slider
                  size="sm"
                  aria-label={t('montageHeight')}
                  min={2}
                  max={highest}
                  step={1}
                  value={fromBottom}
                  onChange={value =>
                    edit(
                      current => ({
                        ...current,
                        captionLayout: { ...current.captionLayout, y: 1 - value / 100 }
                      }),
                      true
                    )
                  }
                  onChangeEnd={settle}
                />
              </SettingRow>
            </ul>
          )}
          {onListenAgain && (
            <Button
              size="sm"
              variant="ghost"
              className="justify-self-start"
              onClick={onListenAgain}
            >
              {t('montageListenAgain')}
            </Button>
          )}
        </section>
        {spec && (
          <CaptionList
            words={words}
            fixes={doc.captionFixes}
            clock={clock}
            focus={captionFocus}
            onText={onCaptionText}
          />
        )}
      </div>
    </>
  );
}

/**
 * A style's word drawn the way the picture draws it: the same size relative to the others, the
 * same weight, colours, outline and capitals, and the same font stack. What the tile promises is
 * what the picture gets.
 */
const SAMPLE_FRAME = 300;
const SAMPLE_WIDTH = 120;
const SAMPLE_HEIGHT = 44;

function StyleSample({ style, word }: { style: DrawnCaptionStyle; word: string }) {
  const { language } = useI18n();
  const spec = CAPTION_STYLES[style];
  const text = spec.upper ? word.toLocaleUpperCase(language) : word;
  const size = spec.size * SAMPLE_FRAME;
  // Where the spoken word begins, for a style that marks it.
  const marked = spec.highlight !== spec.fill ? Math.ceil(text.length * 0.55) : text.length;
  return (
    <svg
      className="montage-style-sample"
      viewBox={`0 0 ${SAMPLE_WIDTH} ${SAMPLE_HEIGHT}`}
      aria-hidden="true"
    >
      <text
        x={SAMPLE_WIDTH / 2}
        y={SAMPLE_HEIGHT / 2 + size * 0.36}
        textAnchor="middle"
        fontFamily={CAPTION_FONT_FAMILY}
        fontSize={size}
        fontWeight={spec.bold ? 800 : 600}
        fill={spec.fill}
        stroke={spec.stroke}
        strokeWidth={size * spec.outline * 2}
        strokeLinejoin="round"
        paintOrder="stroke"
      >
        {text.slice(0, marked)}
        {marked < text.length && <tspan fill={spec.highlight}>{text.slice(marked)}</tspan>}
      </text>
    </svg>
  );
}

// ---------------------------------------------------------------- the pieces

function Head({ name, onSelectAll }: { name: string; onSelectAll?: () => void }) {
  const { t } = useI18n();
  return (
    <div className="montage-inspector-head">
      <span className="montage-name" title={name}>
        {name}
      </span>
      {onSelectAll && (
        <IconButton size="sm" label={t('montageSelectAll')} onClick={onSelectAll}>
          <CopyCheck size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      )}
    </div>
  );
}

function Actions({ onReplace, onAnother }: { onReplace(): void; onAnother(): void }) {
  const { t } = useI18n();
  return (
    <div className="montage-actions">
      <Button
        size="sm"
        variant="soft"
        leading={<Replace size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
        onClick={onReplace}
      >
        {t('montageReplace')}
      </Button>
      <Button
        size="sm"
        variant="soft"
        leading={<Dices size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
        onClick={onAnother}
      >
        {t('montageAnother')}
      </Button>
    </div>
  );
}

/** How big the clip stands in the picture, and the way back to the whole of it. */
function FrameRow({
  frame,
  edit,
  settle,
  target
}: {
  frame: InsertFrame | undefined;
  edit: MontageEdit;
  settle(): void;
  target: number | 'hook';
}) {
  const { t } = useI18n();
  return (
    <SettingRow label={t('montageSize')}>
      <div className="montage-row-slider">
        <Slider
          size="sm"
          aria-label={t('montageSize')}
          min={INSERT_FRAME_SCALE_MIN * 100}
          max={INSERT_FRAME_SCALE_MAX * 100}
          step={1}
          value={Math.round((frame?.scale ?? 1) * 100)}
          onChange={value =>
            edit(
              current =>
                withFrame(current, target, {
                  scale: value / 100,
                  x: frame?.x ?? 0,
                  y: frame?.y ?? 0
                }),
              true
            )
          }
          onChangeEnd={settle}
        />
        <IconButton
          size="sm"
          label={t('montageSizeReset')}
          disabled={!frame}
          onClick={() => edit(current => withFrame(current, target, null))}
        >
          <RotateCcw size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      </div>
    </SettingRow>
  );
}

/**
 * The blur of what is selected: one number for all of it. Where the clips differ, the field says
 * from what to what, and the first move makes them one. The switch is on only when all of them are
 * blurred, so that its press on a mixed choice hides the rest and uncovers none.
 */
function BlurRows({
  doc,
  targets,
  edit,
  settle
}: {
  doc: MontageDoc;
  targets: readonly MontageBlock[];
  edit: MontageEdit;
  settle(): void;
}) {
  const { t } = useI18n();
  const blurs = blursOf(doc, targets);
  const most = Math.max(0, ...blurs);
  const least = Math.min(most, ...blurs);
  // Turned off and on again, it is what it was.
  const last = useRef(INSERT_BLUR_DEFAULT);
  if (most > 0) last.current = most;
  const put = (percent: number, live?: boolean) =>
    edit(current => withBlur(current, targets, percent), live);
  return (
    <>
      <SettingRow label={t('montageBlur')}>
        <div className="montage-row-blur">
          <Switch
            size="sm"
            aria-label={t('montageBlur')}
            checked={least > 0}
            onChange={on => put(on ? last.current : 0)}
          />
          <InputNumber
            size="sm"
            suffix="%"
            aria-label={t('montageBlurStrength')}
            value={least === most ? most : Number.NaN}
            placeholder={least === most ? undefined : `${least}–${most}`}
            min={0}
            max={INSERT_BLUR_MAX}
            step={1}
            onChange={next => Number.isFinite(next) && put(next)}
          />
        </div>
      </SettingRow>
      <li className="montage-row-wide">
        <Slider
          size="sm"
          aria-label={t('montageBlurStrength')}
          min={0}
          max={INSERT_BLUR_MAX}
          step={1}
          value={most}
          formatOptions={{ style: 'unit', unit: 'percent' }}
          onChange={value => put(value, true)}
          onChangeEnd={settle}
        />
      </li>
    </>
  );
}

/** A length of time in seconds to the tenth, the way the timeline reads it. */
function Seconds({
  label,
  value,
  min,
  max,
  onChange
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange(value: number): void;
}) {
  const { t } = useI18n();
  return (
    <InputNumber
      size="sm"
      suffix={t('secondsUnit')}
      aria-label={label}
      value={value}
      min={min}
      max={max}
      step={0.1}
      onChange={next => Number.isFinite(next) && onChange(next)}
    />
  );
}
