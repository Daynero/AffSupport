import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { LinkedInvitation, TeamInvitationSummary } from '../../api/team';
import { teamApi } from '../../api/team';
import { askForAccountChoice } from '../../auth/account-choice';
import { useOptionalAuth } from '../../auth/AuthContext';
import { Alert, Button, ErrorState, LoadingState, Reveal } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { crossfadePart } from '../../lib/auto-crossfade';
import {
  invitationFate,
  useInvitationAnswer,
  type InvitationAnswerClient
} from './invitation-answer';

export interface InvitationListClient extends InvitationAnswerClient {
  /** `fresh`: not an answer kept from before. */
  listMyInvitations: (options?: { fresh?: boolean }) => Promise<TeamInvitationSummary[]>;
}

const defaultClient: InvitationListClient = teamApi;

function roleLabelKey(role: TeamInvitationSummary['initialRole']) {
  if (role === 'admin') return 'teamRoleAdmin' as const;
  if (role === 'editor') return 'teamRoleEditor' as const;
  return 'teamRoleViewer' as const;
}

/** `failed`: the question got no answer, which says nothing about the invitation. */
type LinkState = Omit<LinkedInvitation, 'state'> & { state: LinkedInvitation['state'] | 'failed' };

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
  showFailure = false,
  headingId
}: {
  client?: InvitationListClient;
  linkedInvitationId?: string | null;
  onAnswered?: () => void;
  /** Hide the whole block when there is nothing to answer (lobby). */
  hideWhenEmpty?: boolean;
  /** Where the person came to answer one: a read that failed is said, not hidden. */
  showFailure?: boolean;
  headingId: string;
}) {
  const { t } = useI18n();
  const auth = useOptionalAuth();
  const { busy, answer, enter, waits } = useInvitationAnswer(client);
  const [invitations, setInvitations] = useState<TeamInvitationSummary[]>([]);
  const [linked, setLinked] = useState<LinkState | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const [opening, setOpening] = useState(false);
  const section = useRef<HTMLElement>(null);
  /* Where the block will stand while there is nothing to draw yet. */
  const anchor = useRef<HTMLSpanElement>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const waiting = (fresh: boolean) => client.listMyInvitations({ fresh });
    const read = async () => {
      let all = await waiting(attempt > 0);
      const listed = () =>
        all.some(item => item.id === linkedInvitationId && item.state === 'pending');
      let link: LinkState | null = null;
      if (linkedInvitationId && !listed()) {
        try {
          link = (await client.readLinkedInvitation?.(linkedInvitationId)) ?? { state: 'unknown' };
          // Sent between the two reads: the list knows it by now.
          if (link.state === 'pending') {
            all = await waiting(true);
            link = listed() ? null : { state: 'failed' };
          }
        } catch {
          link = { state: 'failed' };
        }
        const past = all.find(item => item.id === linkedInvitationId && item.state === 'expired');
        if (past && (link?.state === 'unknown' || link?.state === 'failed'))
          link = { state: 'expired', teamId: past.teamId, teamName: past.teamName };
      }
      return { pending: all.filter(item => item.state === 'pending'), link };
    };
    void read().then(
      ({ pending, link }) => {
        if (!active) return;
        // Arriving above what is already read: the page dissolves into it rather than jumping down.
        if (pending.length > 0)
          crossfadePart(anchor.current?.closest<HTMLElement>('.page-container'));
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

  const readAgain = () => {
    setStatus('loading');
    setAttempt(value => value + 1);
  };

  const respond = async (invitation: TeamInvitationSummary, action: 'accept' | 'decline') => {
    const { settled, fate } = await answer(invitation, action);
    if (!settled || !mounted.current) return;
    // The row goes, or the whole card with it, and what stood below moves up: the page dissolves
    // into that instead of jumping to it.
    crossfadePart(section.current?.closest<HTMLElement>('.page-container') ?? section.current, {
      brief: true
    });
    setInvitations(current => current.filter(item => item.id !== invitation.id));
    if (fate && invitation.id === linkedInvitationId) setLinked(fate);
    onAnswered?.();
  };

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
    if (!linked) return null;
    if (linked.state === 'failed')
      return (
        <ErrorState
          message={t('teamInvitationLoadFailed')}
          retryLabel={t('retry')}
          onRetry={readAgain}
        />
      );
    // An old link beside a new invitation to the same space: there is nothing to ask for.
    const { teamId, state } = linked;
    if (
      (state === 'expired' || state === 'closed') &&
      teamId &&
      invitations.some(item => item.teamId === teamId)
    )
      return null;
    const wrongAccount = state === 'other_account' || state === 'unknown';
    return (
      <Alert
        color="neutral"
        variant="subtle"
        live="status"
        action={
          state === 'member' ? (
            <Button
              size="sm"
              variant="primary"
              loading={opening}
              onClick={() => {
                setOpening(true);
                void enter(teamId).finally(() => {
                  if (mounted.current) setOpening(false);
                });
              }}
            >
              {t('teamInvitationOpenSpace')}
            </Button>
          ) : wrongAccount && auth ? (
            <Button size="sm" variant="secondary" loading={leaving} onClick={changeAccount}>
              {t('teamInvitationChangeAccount')}
            </Button>
          ) : undefined
        }
      >
        {invitationFate({ ...linked, state }, t, auth?.user?.email ?? '')}
      </Alert>
    );
  };

  if (
    hideWhenEmpty &&
    !linkedInvitationId &&
    (status === 'loading' ||
      (status === 'failed' && !showFailure) ||
      (status === 'ready' && invitations.length === 0))
  )
    return <span ref={anchor} hidden />;

  return (
    <section ref={section} className="team-invitation-inbox" aria-labelledby={headingId}>
      <h3 id={headingId}>{t('teamInvitationInbox')}</h3>
      <Reveal
        className="team-invitation-rows"
        busy={status === 'loading'}
        placeholder={<LoadingState count={1} label={t('teamInvitationInbox')} />}
      >
        {status === 'failed' && (
          <ErrorState
            message={t('teamInvitationLoadFailed')}
            retryLabel={t('retry')}
            onRetry={readAgain}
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
                {waits.includes(invitation.id) && (
                  <span role="status">{t('teamSeatAwaitsPayment')}</span>
                )}
              </div>
              <div className="team-inline-actions">
                <Button
                  variant="primary"
                  loading={busy?.id === invitation.id && busy.action === 'accept'}
                  disabled={busy?.id === invitation.id}
                  onClick={() => void respond(invitation, 'accept')}
                >
                  {t(waits.includes(invitation.id) ? 'billingRetry' : 'teamInvitationAccept')}
                </Button>
                <Button
                  variant="ghost"
                  loading={busy?.id === invitation.id && busy.action === 'decline'}
                  disabled={busy?.id === invitation.id}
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
