import type { Ref } from 'react';
import { IconButton } from '../components/ui';
import { useI18n } from '../i18n';
import './guide-mark.css';

/**
 * The «Науковиця» (094, variant A): the line version of the workspace bee — flying goggles
 * pushed up on the forehead, two antennae tipped with honey. The product's own mark, drawn
 * the same in every place, so not a lucide icon (the same exception as `HexGlyph`,
 * docs/DESIGN.md). Paint comes from `guide-mark.css`: ink is `currentColor`, honey is
 * `--hex-honey`, and nothing here names a colour.
 *
 * `size` 16 is the pin's drawing; 64 adds the wings and a smile for the atlas.
 */
export function GuideBee({
  size = 16,
  state = 'new',
  className
}: {
  size?: 16 | 64;
  state?: 'new' | 'seen';
  className?: string;
}) {
  const large = size === 64;
  return (
    <svg
      className={['kg', 'kg-a', `is-${state}`, className].filter(Boolean).join(' ')}
      width={size}
      height={size}
      viewBox={large ? '0 0 32 32' : '0 0 16 16'}
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <g transform={large ? 'scale(2)' : undefined} strokeWidth={large ? 0.85 : 1.25}>
        {large && (
          <g className="kg-wings">
            <ellipse
              className="kg-wing"
              cx="13.9"
              cy="8.6"
              rx="2.6"
              ry="1.5"
              transform="rotate(-28 13.9 8.6)"
            />
            <ellipse
              className="kg-wing"
              cx="2.3"
              cy="11.6"
              rx="2.2"
              ry="1.3"
              transform="rotate(24 2.3 11.6)"
            />
          </g>
        )}
        <ellipse className="kg-ink kg-head" cx="8" cy="9.9" rx="5.3" ry="4.8" />
        <g className="kg-antenna kg-antenna-l">
          <path className="kg-ink" d="M6.3 5.3Q5.6 3.4 4.4 2.5" />
          <circle className="kg-honey-fill" cx="4.1" cy="2.2" r="1.05" />
        </g>
        <g className="kg-antenna kg-antenna-r">
          <path className="kg-ink" d="M9.7 5.3Q10.6 3 11.9 1.9" />
          <circle className="kg-honey-fill" cx="12.2" cy="1.6" r="1.05" />
        </g>
        <circle className="kg-ink-fill" cx="6.2" cy="11.1" r="0.85" />
        <circle className="kg-ink-fill" cx="9.8" cy="11.1" r="0.85" />
        {large && <path className="kg-ink" strokeWidth="0.6" d="M7.4 12.9Q8 13.35 8.6 12.9" />}
        <g className="kg-goggles">
          {large && (
            <path className="kg-ink" strokeWidth="0.6" d="M3 8.3L4.3 7.9M11.7 7.9L13 8.3" />
          )}
          <circle className="kg-honey-soft kg-honey-line" cx="5.9" cy="7.6" r="1.65" />
          <circle className="kg-honey-soft kg-honey-line" cx="10.1" cy="7.6" r="1.65" />
          <path className="kg-honey-line" d="M7.55 7.6H8.45" />
        </g>
      </g>
    </svg>
  );
}

/** A video's length as the pin and the atlas say it: `0:45`. */
export function formatVideoLength(seconds: number | null | undefined): string | null {
  if (!seconds) return null;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export interface GuideMarkProps {
  /** The place's title, for the accessible name «Відеопідказка: {place}». */
  placeLabel: string;
  /** `new`: this video was never opened — a honey dot and a ring, and the antennae perk up. */
  state: 'new' | 'seen';
  /** The video's length, `0:45`; the pin says it when the pointer or focus is on it. */
  length?: string | null;
  /** Where the pin stands against its anchor: over it (a tail points down) or beside it. */
  side?: 'above' | 'end';
  expanded?: boolean;
  onPress: () => void;
  ref?: Ref<HTMLButtonElement>;
}

/**
 * The pin itself: a round plate with the bee, an inventory `IconButton` (ghost) over it. Under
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
  const { t } = useI18n();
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
        <GuideBee size={64} state={state} />
      </IconButton>
      {state === 'new' && <span className="kg-pin-dot" aria-hidden="true" />}
    </span>
  );
}
