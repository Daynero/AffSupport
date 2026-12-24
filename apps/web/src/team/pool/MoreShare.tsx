import { ShareAsk } from './ShareAsk';
import { useTeamPool } from './useTeamPool';

/**
 * «Попросити ще» where a screen knows only that the room is a share of the pool: it reads what is
 * asked already. Nothing until then, and nothing for anyone who has no share to ask for.
 */
export function MoreShare({
  teamId,
  gb,
  primary
}: {
  teamId: string;
  /** The shortage, when it is counted. */
  gb?: number;
  primary?: boolean;
}) {
  const { view, act } = useTeamPool(teamId);
  if (!view?.pool || view.scope !== 'share') return null;
  return (
    <ShareAsk
      teamId={teamId}
      wantsGb={view.wantsGb}
      act={act}
      {...(gb ? { gb } : {})}
      {...(primary ? { primary } : {})}
    />
  );
}
