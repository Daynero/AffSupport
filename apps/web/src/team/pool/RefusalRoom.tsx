import { useEffect, useMemo, type ReactNode } from 'react';
import { Alert } from '../../components/ui/index';
import { useStorageWords } from '../storage/useSpaceStorage';
import { PoolSettingsLink } from './PoolSettingsLink';
import { quotaRefusalText, shortageGb, type QuotaRefusal } from './quotaRefusal';
import { ShareAsk } from './ShareAsk';
import { useTeamPool } from './useTeamPool';

/** A refusal for room in the words of the pool; null text keeps the screen's own. */
export interface Room {
  text: string | null;
  action: ReactNode;
}

type Refused = QuotaRefusal & { teamId: string };

/**
 * A refusal for room in the words of the pool, with the one action that helps: a buyer asks for
 * the shortage, who runs the pool opens the space's settings. Null in a space without a pool, where
 * the screen says what it always said.
 */
function useRoom({ teamId, needBytes, freeBytes, share }: Refused): Room | null {
  const { view, act } = useTeamPool(teamId);
  const words = useStorageWords();
  const text = quotaRefusalText({ needBytes, freeBytes, share }, view, words);
  const fitsNow = words.t('shareFitsNow');
  return useMemo(() => {
    if (!view?.pool) return share ? { text, action: null } : null;
    if (view.scope === 'pool') return { text, action: <PoolSettingsLink teamId={teamId} /> };
    // Given more, or something deleted, since the refusal: nothing to ask for any longer.
    if (share && needBytes !== null && view.freeBytes >= needBytes)
      return { text: fitsNow, action: null };
    const gb = shortageGb(needBytes, freeBytes);
    return {
      text,
      action: <ShareAsk teamId={teamId} wants={view.wantsGb} act={act} {...(gb ? { gb } : {})} />
    };
  }, [act, fitsNow, freeBytes, needBytes, share, teamId, text, view]);
}

/** Behind an alert that is already on screen: draws nothing, hands over what to say in it. */
export function RefusalRoom({
  onRoom,
  ...refused
}: Refused & { onRoom: (room: Room | null) => void }) {
  const room = useRoom(refused);
  useEffect(() => {
    onRoom(room);
    return () => onRoom(null);
  }, [onRoom, room]);
  return null;
}

/** An alert of its own, for a list whose rows say the rest: only where there is a pool. */
export function RoomAlert({ teamId }: { teamId: string }) {
  const room = useRoom({ teamId, needBytes: null, freeBytes: null, share: false });
  return (
    room && (
      <Alert color="error" action={room.action}>
        {room.text}
      </Alert>
    )
  );
}
