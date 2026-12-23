import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { LinkedInvitation, TeamContextSnapshot, TeamInvitationSummary } from '../../api/team';
import { teamApi, TeamApiError } from '../../api/team';
import { askForAccountChoice } from '../../auth/account-choice';
import { useOptionalAuth } from '../../auth/AuthContext';
import { Alert, Button, ErrorState, LoadingState, Reveal } from '../../components/ui/index';
import { useToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import { teamErrorMessage } from '../errors';
import { useEnterJoinedSpace } from './enter-space';

export interface InvitationListClient {
  listMyInvitations: () => Promise<TeamInvitationSummary[]>;
  acceptInvitation: (invitationId: string) => Promise<unknown>;
  declineInvitation: (invitationId: string) => Promise<unknown>;
  /** What an opened link means to this person, when it is not waiting in the list. */
  readLinkedInvitation?: (invitationId: string) => Promise<LinkedInvitation>;
  listTeams?: () => Promise<TeamContextSnapshot[]>;
}

const defaultClient: InvitationListClient = teamApi;

function roleLabelKey(role: TeamInvitationSummary['initialRole']) {
  if (role === 'admin') return 'teamRoleAdmin' as const;
  if (role === 'editor') return 'teamRoleEditor' as const;
  return 'teamRoleViewer' as const;
}

/** An older server cannot say which it is; the page then says what it does know. */
type LinkState = LinkedInvitation | { state: 'unknown' };

/**
 * The invitations waiting for an answer, wherever they need to be shown.
 *
 * Invitations used to live only on the account page, which is not where anyone
 * looks for a space they have been invited to — so they went unanswered
 * (finding I1). This is rendered at the top of the lobby *and* reused on the
 * account page, so there is one implementation of accept/decline rather than
 * two that can drift.
 *
 * The answer never carries the token of the link: the server knows the person by their
 * confirmed address, and a token from a letter that was sent again would only refuse them.
 */
export function InvitationList({
  client = defaultClient,
  /** Invitation opened from a link: it is accounted for even when it is not waiting. */
  linkedInvitationId = null,
  onAnswered,
  hideWhenEmpty = false,
  headingId
}: {
  client?: InvitationListClient;
  linkedInvitationId?: string | null;
  onAnswered?: () => void;
  /** Hide the whole block when there is nothing to answer (lobby). */
  hideWhenEmpty?: boolean;
  headingId: string;
}) {
  const { t } = useI18n();
  const { push } = useToasts();
  const auth = useOptionalAuth();
  const enter = useEnterJoinedSpace(client.listTeams);
  const [invitations, setInvitations] = useState<TeamInvitationSummary[]>([]);
  const [linked, setLinked] = useState<LinkState | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const read = async () => {
      const all = await client.listMyInvitations();
      const pending = all.filter(invitation => invitation.state === 'pending');
      let link: LinkState | null = null;
      if (linkedInvitationId && !pending.some(item => item.id === linkedInvitationId)) {
        const expired = all.some(
          item => item.id === linkedInvitationId && item.state === 'expired'
        );
        link = await (client.readLinkedInvitation?.(linkedInvitationId) ?? Promise.reject()).catch(
          (): LinkState => ({ state: expired ? 'expired' : 'unknown' })
        );
      }
      return { pending, link };
    };
    void read().then(
      ({ pending, link }) => {
        if (!active) return;
        setInvitations(pending);
        setLinked(link);
        setStatus('ready');
      },
      () => {
        if (active) setStatus('failed');
      }
    );
    return () => {
      active = false;
    };
  }, [attempt, client, linkedInvitationId]);

  const respond = useCallback(
    async (invitation: TeamInvitationSummary, action: 'accept' | 'decline') => {
      setBusyId(invitation.id);
      const answered = () => {
        setInvitations(current => current.filter(item => item.id !== invitation.id));
        onAnswered?.();
      };
      try {
        if (action === 'accept') {
          await client.acceptInvitation(invitation.id);
          push({ tone: 'success', text: t('teamToastInvitationAccepted') });
          // The row stays, busy, until the space is there to go into.
          await enter(invitation.teamId);
        } else {
          await client.declineInvitation(invitation.id);
          push({ tone: 'info', text: t('teamToastInvitationDeclined') });
        }
        answered();
      } catch (cause) {
        const code = cause instanceof TeamApiError ? cause.code : null;
        if (action === 'accept' && code === 'ALREADY_MEMBER') {
          await enter(invitation.teamId);
          answered();
          return;
        }
        push({
          tone: 'error',
          // A denied response usually means the invitation was addressed to a
          // different account, which is worth saying plainly.
          text:
            code === 'PERMISSION_DENIED'
              ? t('teamInvitationIdentityError')
              : code === 'EXPIRED'
                ? t('teamInvitationLinkExpired')
                : teamErrorMessage(code, t)
        });
      } finally {
        if (mounted.current) setBusyId(null);
      }
    },
    [client, enter, onAnswered, push, t]
  );

  const changeAccount = () => {
    if (!auth) return;
    setLeaving(true);
    askForAccountChoice();
    // The address keeps the invitation, so the sign-in comes back to it.
    void auth.signOut().finally(() => {
      if (mounted.current) setLeaving(false);
    });
  };

  const linkNotice = (): ReactNode => {
    if (!linked || linked.state === 'pending') return null;
    if (linked.state === 'member') {
      const { teamId, teamName } = linked;
      return (
        <Alert
          color="neutral"
          variant="subtle"
          live="status"
          action={
            <Button size="sm" variant="primary" onClick={() => void enter(teamId)}>
              {t('teamInvitationOpenSpace')}
            </Button>
          }
        >
          {t('teamInvitationAlreadyIn', { space: teamName ?? t('teamInvitationUnknownSpace') })}
        </Alert>
      );
    }
    const wrongAccount = linked.state === 'other_account' || linked.state === 'unknown';
    return (
      <Alert
        color="neutral"
        variant="subtle"
        live="status"
        action={
          wrongAccount && auth ? (
            <Button size="sm" variant="secondary" loading={leaving} onClick={changeAccount}>
              {t('teamInvitationChangeAccount')}
            </Button>
          ) : undefined
        }
      >
        {linked.state === 'expired'
          ? t('teamInvitationLinkExpired')
          : linked.state === 'closed'
            ? t('teamInvitationLinkClosed')
            : t(
                linked.state === 'other_account'
                  ? 'teamInvitationOtherAccount'
                  : 'teamInvitationLinkUnknown',
                { email: auth?.user?.email ?? '' }
              )}
      </Alert>
    );
  };

  if (hideWhenEmpty && !linkedInvitationId && (status !== 'ready' || invitations.length === 0))
    return null;

  return (
    <section className="team-invitation-inbox" aria-labelledby={headingId}>
      <h3 id={headingId}>{t('teamInvitationInbox')}</h3>
      <Reveal
        busy={status === 'loading'}
        placeholder={<LoadingState count={1} label={t('teamInvitationInbox')} />}
      >
        {status === 'failed' && (
          <ErrorState
            message={t('teamInvitationLoadFailed')}
            retryLabel={t('retry')}
            onRetry={() => {
              setStatus('loading');
              setAttempt(value => value + 1);
            }}
          />
        )}
        {status === 'ready' && linkNotice()}
        {status === 'ready' && !linked && invitations.length === 0 && (
          <p>{t('teamInvitationEmpty')}</p>
        )}
        <ul>
          {invitations.map(invitation => (
            <li key={invitation.id}>
              <div className="team-invitation-identity">
                <strong>{invitation.teamName ?? t('teamInvitationUnknownSpace')}</strong>
                <span>
                  {t('teamInvitationFromAs', {
                    inviter: invitation.inviterName ?? t('teamInvitationUnknownInviter'),
                    role: t(roleLabelKey(invitation.initialRole))
                  })}
                </span>
              </div>
              <div className="team-inline-actions">
                <Button
                  variant="primary"
                  loading={busyId === invitation.id}
                  onClick={() => void respond(invitation, 'accept')}
                >
                  {t('teamInvitationAccept')}
                </Button>
                <Button
                  variant="ghost"
                  disabled={busyId === invitation.id}
                  onClick={() => void respond(invitation, 'decline')}
                >
                  {t('teamInvitationDecline')}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </Reveal>
    </section>
  );
}
