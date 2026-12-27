import { ShareAsk } from './ShareAsk';
import { useTeamPool } from './useTeamPool';

/**
 * «Попросити ще» where a screen knows only that the room is a share of the pool: it reads what is
 * asked already. Nothing until then, and nothing for anyone who has no share to ask for.
 */
export function MoreShare({
  teamId,
  gb,
  seat,
  primary
}: {
  teamId: string;
  /** The shortage, when it is counted. */
  gb?: number;
  /** A helper's place is what is missing, not gigabytes. */
  seat?: boolean;
  primary?: boolean;
}) {
  const { view, act } = useTeamPool(teamId);
  if (!view?.pool || view.scope !== 'share') return null;
  return (
    <ShareAsk
      teamId={teamId}
      wants={seat ? view.wantsSeats : view.wantsGb}
      act={act}
      {...(gb ? { gb } : {})}
      {...(seat ? { seat } : {})}
      {...(primary ? { primary } : {})}
    />
  );
}
