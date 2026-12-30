/** «Щоразу одна з 24 · Моє 8 · Команда 16»: what the next videos will begin or end with (102). */

import '../../styles/restitch-levels.lazy.css';
import type { RestitchSlot } from '@video-compressor/shared';
import type { RestitchLevel, RestitchPools } from '../../api/team-restitch-pools';
import { Badge } from '../../components/ui/index';
import { useI18n, type TranslationKey } from '../../i18n';
import { takenOf, useRestitchPools } from './restitchPools';

export const LEVEL_KEYS: Record<RestitchLevel, TranslationKey> = {
  mine: 'restitchLevelMine',
  space: 'restitchLevelSpace',
  crew: 'restitchLevelCrew'
};
export const LEVEL_COLORS = { mine: 'primary', space: 'neutral', crew: 'secondary' } as const;

export function RestitchTakes({
  pools,
  slot,
  video
}: {
  pools: RestitchPools;
  slot: RestitchSlot;
  video: boolean;
}) {
  const { t } = useI18n();
  const taken = takenOf(pools, pools[slot], video);
  const text =
    taken.total === 0
      ? t(video ? 'teamRestitchBuiltinVideoName' : 'teamRestitchBuiltinName')
      : taken.total === 1
        ? t(video ? 'restitchTakesVideoOne' : 'restitchTakesOne')
        : t(video ? 'restitchTakesVideo' : 'teamRestitchRandomPick', { count: taken.total });
  return (
    <p className="restitch-takes" role="status">
      <span>{text}</span>
      {/* One level says nothing the number has not; from two on it is whose they are. */}
      {pools[slot].groups.length > 1 &&
        taken.levels.map(({ level, count }) => (
          <Badge key={level} color={LEVEL_COLORS[level]} variant="soft">
            {t(LEVEL_KEYS[level])} {count}
          </Badge>
        ))}
      {taken.total === 0 && taken.allOff && (
        <Badge color="warning" variant="soft">
          {t('restitchAllOff')}
        </Badge>
      )}
    </p>
  );
}

/** The same beside a launch's or a catalog's own switch: the final of what it is about to make. */
export function RestitchTakesLine({
  teamId,
  end
}: {
  teamId: string;
  end: 'image' | 'video' | null;
}) {
  const pools = useRestitchPools(end ? teamId : null).value;
  return pools && end ? <RestitchTakes pools={pools} slot="end" video={end === 'video'} /> : null;
}
