/**
 * The bar above the tracks: undo and redo, what can be done to the selected block, the way to
 * the next repeated clip, and the view (all of it, closer, further). Every control is an icon
 * named by its tooltip.
 */

import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Dices,
  MoveHorizontal,
  Redo2,
  SquareSplitHorizontal,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut
} from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Button, IconButton, Slider } from '../../components/ui';
import { useI18n } from '../../i18n';
import { SLIDER_MAX } from './view';

export interface TimelineToolsProps {
  canUndo: boolean;
  canRedo: boolean;
  undo: () => void;
  redo: () => void;
  /** An insert or the hook is selected: it can be swapped or taken out. */
  canAct: boolean;
  /** One of them is: several are taken out together, but not swapped. */
  canReroll: boolean;
  reroll: () => void;
  /** The playhead stands on an insert with room for both halves. */
  canSplit: boolean;
  split: () => void;
  /** An insert is selected. */
  canDuplicate: boolean;
  duplicate: () => void;
  remove: () => void;
  /** How many inserts repeat a clip shown before; the button is not drawn at 0. */
  repeats: number;
  nextRepeat: () => void;
  /** How many inserts the words say nothing of; nothing is drawn at 0. */
  unspoken: number;
  stepUnspoken: (direction: 1 | -1) => void;
  /** An insert or the hook stands on a clip the space no longer has. */
  lost: boolean;
  replaceLost: () => void;
  /** No video yet: there is nothing to zoom. */
  empty: boolean;
  fitted: boolean;
  fit: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  zoom: number;
  setZoom: (value: number) => void;
}

const icon = (Glyph: typeof Undo2) => (
  <Glyph size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
);

export function TimelineTools(props: TimelineToolsProps) {
  const { t } = useI18n();
  return (
    <div className="montage-tools">
      <IconButton size="sm" label={t('insertsUndo')} disabled={!props.canUndo} onClick={props.undo}>
        {icon(Undo2)}
      </IconButton>
      <IconButton size="sm" label={t('insertsRedo')} disabled={!props.canRedo} onClick={props.redo}>
        {icon(Redo2)}
      </IconButton>
      <span className="montage-tools-gap" aria-hidden="true" />
      <IconButton
        size="sm"
        label={t('montageSplit')}
        disabled={!props.canSplit}
        onClick={props.split}
      >
        {icon(SquareSplitHorizontal)}
      </IconButton>
      <IconButton
        size="sm"
        label={t('insertsReroll')}
        disabled={!props.canReroll}
        onClick={props.reroll}
      >
        {icon(Dices)}
      </IconButton>
      <IconButton
        size="sm"
        label={t('quickCatalogDuplicate')}
        disabled={!props.canDuplicate}
        onClick={props.duplicate}
      >
        {icon(Copy)}
      </IconButton>
      <IconButton
        size="sm"
        label={t('insertsRemove')}
        disabled={!props.canAct}
        onClick={props.remove}
      >
        {icon(Trash2)}
      </IconButton>
      {props.repeats > 0 ? (
        <Button size="sm" variant="ghost" onClick={props.nextRepeat}>
          {t('studioRepeatNext', { count: props.repeats })}
        </Button>
      ) : null}
      {props.unspoken > 0 ? (
        <>
          <IconButton
            size="sm"
            label={t('insertsUnspokenPrevious')}
            onClick={() => props.stepUnspoken(-1)}
          >
            {icon(ChevronLeft)}
          </IconButton>
          <span className="montage-tools-count" role="status">
            {t('insertsUnspokenCount', { count: props.unspoken })}
          </span>
          <IconButton
            size="sm"
            label={t('insertsUnspokenNext')}
            onClick={() => props.stepUnspoken(1)}
          >
            {icon(ChevronRight)}
          </IconButton>
        </>
      ) : null}
      {props.lost ? (
        <Button size="sm" variant="ghost" onClick={props.replaceLost}>
          {t('montageReplaceGone')}
        </Button>
      ) : null}
      <div className="montage-tools-end">
        <IconButton
          size="sm"
          label={t('montageFit')}
          aria-pressed={props.fitted}
          disabled={props.empty}
          onClick={props.fit}
        >
          {icon(MoveHorizontal)}
        </IconButton>
        <IconButton
          size="sm"
          label={t('montageZoomOut')}
          disabled={props.empty}
          onClick={props.zoomOut}
        >
          {icon(ZoomOut)}
        </IconButton>
        <Slider
          size="sm"
          aria-label={t('insertsZoomLevel')}
          min={0}
          max={SLIDER_MAX}
          step={1}
          value={Math.round(props.zoom)}
          disabled={props.empty}
          onChange={props.setZoom}
        />
        <IconButton
          size="sm"
          label={t('montageZoomIn')}
          disabled={props.empty}
          onClick={props.zoomIn}
        >
          {icon(ZoomIn)}
        </IconButton>
      </div>
    </div>
  );
}
