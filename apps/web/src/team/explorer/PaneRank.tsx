import { Award } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useI18n } from '../../i18n';
import { MaterialRank } from '../ranks/MaterialRank';
import { FRESHNESS_LABEL, LEAGUE_LABEL, RankEmblem } from '../ranks/RankEmblem';
import { rankFactsText } from '../ranks/RankFacts';
import { emptyRank, freshnessOf, leagueOf } from '../ranks/creativeRanks';
import { useCreativeRanks } from '../ranks/useCreativeRanks';
import { PaneFold, PaneFoldWait } from './PaneFold';

/**
 * A creative's league as one line in the file's card (090, FR-036): the small emblem, the league
 * and its state, the launches. The whole card — the ladder and, for the owner, the way down —
 * opens under the line when it is pressed, so nothing the card could do is lost, it is only not
 * in the way of the tags and the note.
 */
export function PaneRank({
  teamId,
  materialId,
  isOwner,
  ranksRevision
}: {
  teamId: string;
  materialId: string;
  isOwner: boolean;
  ranksRevision: number;
}) {
  const { t, language } = useI18n();
  const read = useCreativeRanks(teamId, [materialId], ranksRevision);
  if (!read.known) return <PaneFoldWait />;
  const rank = read.ranks.get(materialId) ?? emptyRank(materialId);
  const league = leagueOf(rank.rankCredit);
  const freshness = freshnessOf(rank.lastLaunchedAt, read.now);
  const facts = rankFactsText(rank, t, language, read.now);
  return (
    <PaneFold
      icon={
        league ? (
          <RankEmblem league={league} freshness={freshness} size="list" />
        ) : (
          <Award size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        )
      }
      title={league ? t(LEAGUE_LABEL[league]) : t('creativeRankUnranked')}
      summary={league ? `${t(FRESHNESS_LABEL[freshness])} · ${facts}` : facts}
    >
      <MaterialRank
        teamId={teamId}
        materialId={materialId}
        isOwner={isOwner}
        ranksRevision={ranksRevision}
      />
    </PaneFold>
  );
}
