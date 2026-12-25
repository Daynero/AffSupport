import { Check } from 'lucide-react';
import type { Ref } from 'react';
import { CreditIcon, ICON_STROKE } from '../components/icons';
import type { Language } from '../i18n';
import { formatVideoLength } from './knowledge-marks';
import { rewardWords } from './reward-words';
import './reward-badge.css';

/**
 * 094 — what a video pays: «+20 чарунок», and «Отримано» once it did. The cell fills with honey
 * as the video is played. A person who jumped forward reads how much is left instead. The faces
 * lie in one place, so nothing beside them moves when one flows into another.
 */
export function RewardBadge({
  cells,
  paid,
  part,
  left,
  language,
  ref
}: {
  cells: number;
  paid: boolean;
  /** How much of what has to be played is behind, 0…1. */
  part: number;
  /** Seconds left to play, said only after the end was reached without them. */
  left: number | null;
  language: Language;
  ref?: Ref<HTMLSpanElement>;
}) {
  const words = rewardWords[language];
  const face = paid ? 'paid' : left ? 'left' : 'offer';
  const faces = {
    offer: (
      <>
        +{cells}
        <span className="kg-reward-noun"> {words.noun(cells)}</span>
      </>
    ),
    left: words.left(formatVideoLength(left ?? 1)!),
    paid: words.paid
  };
  return (
    <span ref={ref} className="kg-reward" data-face={face}>
      <span className="kg-reward-mark" aria-hidden="true">
        <span className="kg-reward-honey">
          <i style={{ transform: `translateY(${Math.round((1 - part) * 100)}%)` }} />
        </span>
        <CreditIcon size={16} />
        <Check size={14} strokeWidth={ICON_STROKE} />
      </span>
      <span className="kg-reward-faces">
        {(['offer', 'left', 'paid'] as const).map(name => (
          <span key={name} data-is={name} aria-hidden={name === face ? undefined : 'true'}>
            {faces[name]}
          </span>
        ))}
      </span>
    </span>
  );
}
