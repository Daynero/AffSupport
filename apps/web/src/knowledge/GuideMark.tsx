import type { Ref } from 'react';
import { IconButton } from '../components/ui';
import { KnowledgeGlyph } from './KnowledgeGlyph';
import { knowledgeNames, useWords } from './knowledge-names';
import './guide-mark.css';

export { formatVideoLength } from './knowledge-marks';

export interface GuideMarkProps {
  /** The place's title, for the accessible name «Відеопідказка: {place}». */
  placeLabel: string;
  /** `new`: this video was never opened — a honey dot and a ring, and the antennae perk up. */
  state: 'new' | 'seen';
  /** The video's length, `0:45`; the pin says it when the pointer or focus is on it. */
  length?: string | null;
  /**
   * Where the pin stands against its anchor: over it (a tail points down), beside it, or in
   * the space's tab row (`row`: the small, 28 px pin).
   */
  side?: 'above' | 'end' | 'row';
  expanded?: boolean;
  onPress: () => void;
  ref?: Ref<HTMLButtonElement>;
}

/**
 * The pin itself: a round plate with the mark (KnowledgeGlyph), an inventory `IconButton` (ghost) over it. Under
 * the pointer or focus the plate opens to the right and says «Нове тут · 0:45» (only the length
 * once opened) — the plate is clipped, not resized, so nothing around it moves. Where it
 * stands and how it is dragged is the layer's business (KnowledgeLayer).
 */
export function GuideMark({
  placeLabel,
  state,
  length,
  side = 'end',
  expanded,
  onPress,
  ref
}: GuideMarkProps) {
  const { t } = useWords(knowledgeNames);
  const caption =
    state === 'new'
      ? length
        ? t('knowledgePinNew', { length })
        : t('knowledgePinNewShort')
      : (length ?? null);
  return (
    <span className={`kg-pin-body is-${state} kg-pin-body--${side}`}>
      {state === 'new' && <span className="kg-pin-halo" aria-hidden="true" />}
      <span className={`kg-pin-plate${caption ? '' : ' is-bare'}`} aria-hidden="true">
        {caption && <span className="kg-pin-caption">{caption}</span>}
      </span>
      <span className="kg-pin-ring" aria-hidden="true" />
      {side === 'above' && <span className="kg-pin-tail" aria-hidden="true" />}
      <IconButton
        ref={ref}
        size="md"
        variant="ghost"
        title=""
        className="kg-trigger"
        label={t('knowledgeMarkLabel', { place: placeLabel })}
        aria-haspopup="dialog"
        aria-expanded={expanded}
        data-kg-state={state}
        onClick={onPress}
      >
        <KnowledgeGlyph size={30} state={state} />
      </IconButton>
      {state === 'new' && <span className="kg-pin-dot" aria-hidden="true" />}
    </span>
  );
}
