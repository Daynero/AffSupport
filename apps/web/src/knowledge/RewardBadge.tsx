import { useState } from 'react';
import { Check } from 'lucide-react';
import { CreditIcon, ICON_STROKE } from '../components/icons';
import type { Language } from '../i18n';
import type { KnowledgeLesson, KnowledgeReward } from './knowledge-list';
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
  video,
  language
}: {
  cells: number;
  paid: boolean;
  /** How much of what has to be played is behind, 0…1. */
  part: number;
  /** Seconds left to play, said only after the end was reached without them. */
  left: number | null;
  /** Where its чарунки leave from: `hearPlayed` finds the badge by this. */
  video: number | null;
  language: Language;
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
    <span className="kg-reward" data-face={face} data-video={video ?? undefined}>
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

/** The badge of one video, from what the database says of it. */
export function LessonReward({
  lesson,
  reward,
  short,
  language
}: {
  lesson: KnowledgeLesson;
  reward: KnowledgeReward;
  /** The end was reached with parts jumped over. */
  short: boolean;
  language: Language;
}) {
  const { id, left, durationSeconds } = lesson;
  // As the database counts it: nine tenths of the length.
  const needs = Math.ceil((durationSeconds ?? 1) * 0.9);
  return (
    <RewardBadge
      cells={reward.cells}
      paid={id !== null && reward.paid.has(id)}
      part={left === null ? 0 : Math.min(1, Math.max(0, 1 - left / needs))}
      left={short ? left : null}
      video={id}
      language={language}
    />
  );
}

/** The same «Ще 0:42», said once to a screen reader when the video ends too soon. */
export function RewardLeft({
  lesson,
  short,
  language
}: {
  lesson: KnowledgeLesson;
  short: boolean;
  language: Language;
}) {
  const [said, setSaid] = useState('');
  const text =
    short && lesson.left ? rewardWords[language].left(formatVideoLength(lesson.left)!) : '';
  // The number goes on falling while the rest is played: only the first one is news.
  if (!short && said) setSaid('');
  else if (text && !said) setSaid(text);
  return (
    <span className="visually-hidden" role="status">
      {said}
    </span>
  );
}

/** What the videos of a list still pay. It keeps its line while the list is on its way. */
export function RewardMore({
  lessons,
  reward,
  language
}: {
  lessons: readonly KnowledgeLesson[];
  reward: KnowledgeReward | null;
  language: Language;
}) {
  const words = rewardWords[language];
  // The same clip twice pays once.
  const more = new Set(
    lessons.filter(row => row.id !== null && !reward?.paid.has(row.id)).map(row => row.youtubeId)
  ).size;
  const text = !reward ? '' : more > 0 ? words.more(more, more * reward.cells) : words.all;
  return (
    <p className="kg-reward-more" data-none={reward && more === 0 ? '' : undefined}>
      <span key={text}>{text || '\u00a0'}</span>
    </p>
  );
}
