import type { TeamMaterialRowKind } from '@video-compressor/shared';
import { Clapperboard } from 'lucide-react';
import { ICON_STROKE } from '../../components/icons';
import { useI18n } from '../../i18n';
import { useGivenInserts } from '../inserts/givenStore';
import { KindIcon } from './KindIcon';

/**
 * The glyph of a row, with the sign of a folder the space gives to the Studio as inserts (100).
 * The folders come from the answer the settings and the Studio already read. Outside a team
 * there is no sign: nothing there is called a team's.
 */
export function ExplorerKindIcon({
  kind,
  teamId,
  id
}: {
  kind: TeamMaterialRowKind;
  teamId: string;
  id: string;
}) {
  const { t } = useI18n();
  const given = useGivenInserts(kind === 'folder' ? teamId : null);
  if (!given?.team || !given.folders.includes(id)) return <KindIcon kind={kind} />;
  return (
    <span className="team-kind-marked">
      <KindIcon kind={kind} />
      <span
        className="team-kind-mark"
        role="img"
        aria-label={t('teamInsertsTitle')}
        title={t('teamInsertsTitle')}
      >
        <Clapperboard strokeWidth={ICON_STROKE} aria-hidden="true" />
      </span>
    </span>
  );
}
