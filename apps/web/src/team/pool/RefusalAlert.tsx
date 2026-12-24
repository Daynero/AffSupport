import { useMemo, type ReactNode } from 'react';
import { Alert, type AlertProps } from '../../components/ui/index';
import { useStorageWords } from '../storage/useSpaceStorage';
import { PoolSettingsLink } from './PoolSettingsLink';
import { quotaRefusalOf, quotaRefusalText, shortageGb } from './quotaRefusal';
import { ShareAsk } from './ShareAsk';
import { useTeamPool } from './useTeamPool';

/**
 * A refusal for room in the words of the pool, with the one action that helps: a buyer asks for
 * the shortage, who runs the pool opens the space's settings. Null for any other failure and in a
 * space without a pool, where the screen says what it always said. The pool is read only then.
 */
export function useQuotaRefusal(
  teamId: string,
  cause: unknown
): { text: string | null; action: ReactNode } | null {
  const refusal = useMemo(() => quotaRefusalOf(cause), [cause]);
  const { view, act } = useTeamPool(teamId, { enabled: refusal !== null });
  const words = useStorageWords();
  if (!refusal || (!view?.pool && !refusal.share)) return null;
  const text = quotaRefusalText(refusal, view, words);
  if (!view?.pool) return { text, action: null };
  if (view.scope === 'pool') return { text, action: <PoolSettingsLink teamId={teamId} /> };
  // Given more, or something deleted, since the refusal: nothing to ask for any longer.
  if (refusal.share && refusal.needBytes !== null && view.freeBytes >= refusal.needBytes)
    return { text: words.t('shareFitsNow'), action: null };
  const gb = shortageGb(refusal.needBytes, refusal.freeBytes);
  return {
    text,
    action: <ShareAsk teamId={teamId} wants={view.wantsGb} act={act} {...(gb ? { gb } : {})} />
  };
}

/** An error's alert that knows a refusal for room: `children` are the words for everything else. */
export function RefusalAlert({
  teamId,
  cause,
  children,
  ...alert
}: { teamId: string; cause: unknown } & Omit<AlertProps, 'action' | 'color'>) {
  const room = useQuotaRefusal(teamId, cause);
  return (
    <Alert color="error" {...alert} action={room?.action}>
      {room?.text ?? children}
    </Alert>
  );
}
