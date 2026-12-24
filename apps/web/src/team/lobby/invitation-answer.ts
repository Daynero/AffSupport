import { useCallback, useEffect, useRef, useState } from 'react';
import type { LinkedInvitation, TeamContextSnapshot } from '../../api/team';
import { TeamApiError } from '../../api/team';
import { useToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import { teamErrorMessage } from '../errors';
import { useEnterJoinedSpace } from './enter-space';

export interface InvitationAnswerClient {
  acceptInvitation: (invitationId: string) => Promise<unknown>;
  declineInvitation: (invitationId: string) => Promise<unknown>;
  /** What an invitation means to this person now, when it is not simply waiting. */
  readLinkedInvitation?: (invitationId: string) => Promise<LinkedInvitation>;
  listTeams?: () => Promise<TeamContextSnapshot[]>;
}

/** What became of the invitation, in one sentence; null while it waits for an answer. */
export function invitationFate(
  link: Pick<LinkedInvitation, 'state' | 'teamName'>,
  t: ReturnType<typeof useI18n>['t'],
  email = ''
): string | null {
  const space = link.teamName;
  if (link.state === 'pending') return null;
  if (link.state === 'member')
    return t('teamInvitationAlreadyIn', { space: space ?? t('teamInvitationUnknownSpace') });
  if (link.state === 'expired')
    return space ? t('teamInvitationSpaceExpired', { space }) : t('teamInvitationLinkExpired');
  if (link.state === 'closed')
    return space ? t('teamInvitationSpaceClosed', { space }) : t('teamInvitationLinkClosed');
  return t(
    link.state === 'other_account' ? 'teamInvitationOtherAccount' : 'teamInvitationLinkUnknown',
    { email }
  );
}

export interface InvitationAnswer {
  /** The person went into the space. */
  entered: boolean;
  /** The invitation no longer waits, whoever or whatever answered it. */
  settled: boolean;
  /** What it turned out to be, when it was not waiting any more. */
  fate?: LinkedInvitation;
}

/** Accept and decline, the same wherever an invitation is shown: the inbox and the showcase. */
export function useInvitationAnswer(client: InvitationAnswerClient) {
  const { t } = useI18n();
  const { push } = useToasts();
  const enter = useEnterJoinedSpace(client.listTeams);
  const [busy, setBusy] = useState<{ id: string; action: 'accept' | 'decline' } | null>(null);
  /** Accepted, but its seat is not paid for yet: said on the row, and asked again from there. */
  const [waits, setWaits] = useState<readonly string[]>([]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const answer = useCallback(
    async (
      invitation: { id: string; teamId?: string },
      action: 'accept' | 'decline'
    ): Promise<InvitationAnswer> => {
      setBusy({ id: invitation.id, action });
      try {
        if (action === 'accept') {
          await client.acceptInvitation(invitation.id);
          push({ tone: 'success', text: t('teamToastInvitationAccepted') });
          // The row stays, busy, until the space is there to go into.
          await enter(invitation.teamId);
          return { entered: true, settled: true };
        }
        await client.declineInvitation(invitation.id);
        push({ tone: 'info', text: t('teamToastInvitationDeclined') });
        return { entered: false, settled: true };
      } catch (cause) {
        const code = cause instanceof TeamApiError ? cause.code : null;
        if (code === 'SEAT_AWAITS_PAYMENT') {
          setWaits(ids => [...ids, invitation.id]);
          return { entered: false, settled: false };
        }
        if (action === 'accept' && code === 'ALREADY_MEMBER') {
          await enter(invitation.teamId);
          return { entered: true, settled: true };
        }
        if (code === 'EXPIRED' || code === 'NOT_FOUND') {
          // One refusal for several stories: accepted in another tab, withdrawn, past its date.
          const fate = await client.readLinkedInvitation?.(invitation.id).catch(() => undefined);
          if (fate?.state === 'member' && action === 'accept') {
            await enter(fate.teamId ?? invitation.teamId);
            return { entered: true, settled: true };
          }
          if (fate && fate.state !== 'pending' && fate.state !== 'unknown') {
            push({ tone: 'info', text: invitationFate(fate, t) ?? '' });
            return { entered: false, settled: true, fate };
          }
        }
        push({
          tone: 'error',
          text:
            // A denied response usually means the invitation was addressed to a
            // different account, which is worth saying plainly.
            code === 'PERMISSION_DENIED'
              ? t('teamInvitationIdentityError')
              : code === 'EXPIRED'
                ? t('teamInvitationLinkClosed')
                : code === 'SEATS_FULL'
                  ? t('teamInvitationNoSeat')
                  : teamErrorMessage(code, t)
        });
        return { entered: false, settled: false };
      } finally {
        if (mounted.current) setBusy(null);
      }
    },
    [client, enter, push, t]
  );

  return { busy, answer, enter, waits };
}
