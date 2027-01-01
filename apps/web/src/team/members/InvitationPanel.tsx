import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Copy, Info, UserPlus } from 'lucide-react';
import {
  PRODUCTION_SITE_ORIGIN,
  type TeamBaseRole,
  type TeamTariff
} from '@video-compressor/shared';
import { TeamApiError, type TeamInvitationSummary, type TeamMemberSummary } from '../../api/team';
import { useI18n, type TranslationKey } from '../../i18n';
import { useToasts } from '../../components/toast';
import { useOptionalAuth } from '../../auth/AuthContext';
import { teamErrorMessageFor } from '../errors';
import { prefersReducedMotion } from '../../lib/navigation';
import { useOptionalTeam } from '../TeamContext';
import { ContactAdminButton } from '../tariffs/ContactAdminButton';
import { copyText } from '../tariffs/contactLinks';
import { planName, pluralForm } from '../tariffs/format';
import { useOptionalSpaceAccess } from '../tariffs/useSpaceAccess';
import {
  Alert,
  Button,
  Collapse,
  FormField,
  Input,
  Select,
  Tooltip,
  IconButton,
  Popover,
  PermissionState
} from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Modal } from '../../components/Modal';
import { isR2Space } from '../../api/space-storage';
import { SettingsSection } from '../workspace/SettingsSection';
import type { HelperPick } from '../pool/HelperField';
import { HelperField, MoreShare } from '../pool/LazyPool';
import { MemberRowMenu } from './MemberList';
import { seatItem, type SeatControls } from './seats';
import { configuredSiteUrl, siteChannel } from '../../lib/config';
import { roleWithinReach, withinReach } from './authority';
import { baseRoleOf, ROLE_LABEL, SPACE_ROLES, type SpaceRole } from './roles';
import type { SpaceDuties } from '../../api/team-inserts';

export interface InvitationPanelClient {
  listInvitations: (teamId: string) => Promise<TeamInvitationSummary[]>;
  createInvitation: (input: {
    teamId: string;
    email: string;
    initialRole?: TeamBaseRole;
    helperOf?: string;
    duty?: 'content';
  }) => Promise<
    Pick<TeamInvitationSummary, 'id' | 'targetEmail' | 'state' | 'deliveryState' | 'expiresAt'> &
      Partial<TeamInvitationSummary>
  >;
  directAddMember?: (input: {
    teamId: string;
    email: string;
    initialRole?: TeamBaseRole;
  }) => Promise<TeamMemberSummary>;
  resendInvitation?: (invitationId: string) => Promise<TeamInvitationSummary>;
  revokeInvitation?: (invitationId: string) => Promise<void>;
  /** 034 — the space's seats; absent (or failing) means no counter, as before tariffs. */
  getTeamTariff?: (teamId: string) => Promise<TeamTariff>;
}

/** States in which seats are a limit people see; the old rule and internal spaces have none. */
const SEATED_STATES = new Set<TeamTariff['state']>(['active', 'expiring', 'grace']);

const NOBODY: readonly TeamMemberSummary[] = [];
const ROLE_SUMMARY = {
  admin: 'teamInviteAdminSummary',
  content: 'teamInviteContentSummary',
  editor: 'teamInviteEditorSummary',
  viewer: 'teamInviteViewerSummary'
} as const satisfies Partial<Record<SpaceRole, TranslationKey>>;
const ROLE_DESCRIPTION = {
  admin: 'teamRoleAdminDescription',
  content: 'teamRoleContentDescription',
  editor: 'teamRoleEditorDescription',
  viewer: 'teamRoleViewerDescription'
} as const satisfies Partial<Record<SpaceRole, TranslationKey>>;

/**
 * The role the last invitation from this browser used, for this space (024). The one invited is
 * usually the same kind of person as the last — a designer, then another designer — and the
 * picker used to reset to Viewer, which a designer cannot work with. Editor when nothing is kept.
 */
const roleKey = (teamId: string) => `soty.inviteRole.${teamId}`;
function rememberedRole(teamId: string): SpaceRole {
  try {
    const kept = localStorage.getItem(roleKey(teamId));
    return SPACE_ROLES.includes(kept as SpaceRole) ? (kept as SpaceRole) : 'editor';
  } catch {
    return 'editor';
  }
}
function rememberRole(teamId: string, role: SpaceRole) {
  try {
    localStorage.setItem(roleKey(teamId), role);
  } catch {
    // A private window keeps nothing; the next invitation starts at Editor.
  }
}

function normalizedInvitation(
  value: Awaited<ReturnType<InvitationPanelClient['createInvitation']>>,
  role: TeamBaseRole
): TeamInvitationSummary {
  return {
    initialRole: role,
    deliveryErrorCode: null,
    ...value
  };
}

/** From `next` it leads to the main site, on the same data: `next` lets in only its testers. */
function invitationLink(invitationId: string): string {
  const site = siteChannel() === 'next' ? PRODUCTION_SITE_ORIGIN : configuredSiteUrl();
  const url = new URL('/account', site);
  url.searchParams.set('invitation', invitationId);
  return url.toString();
}

export function InvitationPanel({
  teamId,
  client,
  canManage,
  directAddMode = 'disabled',
  revision = 0,
  seats = null,
  members = NOBODY,
  duties = null,
  onChanged
}: {
  teamId: string;
  client: InvitationPanelClient;
  canManage: boolean;
  directAddMode?: 'disabled' | 'testing';
  revision?: number;
  /** Buyers' and helpers' seats (099); null where the plan has one kind. */
  seats?: SeatControls | null;
  /** Who is in the space: names for the choice of whose helper is invited. */
  members?: readonly TeamMemberSummary[];
  /** Whose invitation is a content manager's (100). */
  duties?: SpaceDuties | null;
  onChanged?: () => void;
}) {
  const { t, language } = useI18n();
  const { push } = useToasts();
  const [confirmingRevoke, setConfirmingRevoke] = useState<string | null>(null);
  const revokeTitleId = useId();
  const [email, setEmail] = useState('');
  const [chosenRole, setRole] = useState<SpaceRole>(() => rememberedRole(teamId));
  const emailId = useId();
  const roleId = useId();
  const roleHelpAnchor = useRef<HTMLButtonElement>(null);
  const [roleHelpOpen, setRoleHelpOpen] = useState(false);
  const submitPending = useRef(false);
  const [invitations, setInvitations] = useState<TeamInvitationSummary[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  /** Kept while it folds away, so there is something to fold. */
  const [inviteLink, setInviteLink] = useState<{ id: string; email: string; url: string } | null>(
    null
  );
  const [linkOpen, setLinkOpen] = useState(false);
  const showLink = (link: { id: string; email: string; url: string }) => {
    setInviteLink(link);
    setLinkOpen(true);
    setLinkCopied(false);
  };
  /*
   * The link is what the person came for, and at 1440×800 it lands under the form, below the
   * fold: the press seemed to do nothing. It is brought into view as it appears.
   */
  const linkPanel = useRef<HTMLDivElement>(null);
  const revealLink = useCallback(() => {
    linkPanel.current?.scrollIntoView?.({
      block: 'nearest',
      behavior: prefersReducedMotion() ? 'auto' : 'smooth'
    });
  }, []);
  useEffect(() => {
    if (linkOpen) revealLink();
  }, [inviteLink, linkOpen, revealLink]);
  const [linkCopied, setLinkCopied] = useState(false);
  const directAdd = directAddMode === 'testing';
  const linkOnly = import.meta.env.VITE_APP_ENVIRONMENT === 'beta';
  const listId = useId();

  /* 034 — seats (US4.1–4.2). Read from the server, never counted here. */
  const auth = useOptionalAuth();
  const team = useOptionalTeam();
  const spaceAccess = useOptionalSpaceAccess();
  /* Nobody invites above themselves; a role kept from before falls back to the highest left. */
  const authority = team?.teams.find(item => item.id === teamId);
  const inviteRoles = SPACE_ROLES.filter(
    value =>
      withinReach(authority, baseRoleOf(value)) &&
      // Only a new invitation carries the duty, and only a space on Soty's storage has inserts.
      (value !== 'content' || (!directAdd && isR2Space(teamId)))
  );
  /* The duty is not offered everywhere: without it the person is still the editor they were to be. */
  const kept = inviteRoles.includes(chosenRole) ? chosenRole : baseRoleOf(chosenRole);
  const role = inviteRoles.includes(kept) ? kept : (inviteRoles[0] ?? 'viewer');
  const [helper, setHelper] = useState<HelperPick | null>(null);
  const [noPlace, setNoPlace] = useState(false);
  /* Lost while the form is on screen: it stays, with what was typed, and only cannot be sent. */
  const [couldManage, setCouldManage] = useState(canManage);
  if (canManage && !couldManage) setCouldManage(true);
  const lost = couldManage && !canManage;
  const [tariffSnapshot, setTariffSnapshot] = useState<{
    teamId: string;
    client: InvitationPanelClient;
    value: TeamTariff;
  } | null>(null);
  const tariff =
    tariffSnapshot?.teamId === teamId && tariffSnapshot.client === client
      ? tariffSnapshot.value
      : null;
  const tariffRead = useRef(0);
  const loadTariff = useCallback(() => {
    const read = ++tariffRead.current;
    if (!client.getTeamTariff) {
      setTariffSnapshot(null);
      return;
    }
    void client
      .getTeamTariff(teamId)
      .then(value => {
        if (read === tariffRead.current) setTariffSnapshot({ teamId, client, value });
      })
      .catch(() => {
        if (read === tariffRead.current) setTariffSnapshot(null);
      });
  }, [client, teamId]);
  useEffect(() => {
    loadTariff();
    // Remote revisions and local mutations can overlap. An older reply or
    // failure must not undo the newest authoritative seat count.
    return () => {
      tariffRead.current++;
    };
  }, [loadTariff, revision]);
  const seated = tariff !== null && SEATED_STATES.has(tariff.state) && tariff.seatsTotal > 0;
  const seatsFull = seated && tariff.seatsUsed >= tariff.seatsTotal;
  const soloPlan = seated && !tariff.canInvite;
  const spaceName =
    team?.teams.find(item => item.id === teamId)?.name ?? team?.activeTeam?.name ?? '';
  const myEmail = spaceAccess?.access?.showcase?.email || auth?.user?.email || '';
  const contact = spaceAccess?.access?.showcase?.contact;
  /* Who gives one more place to somebody who does not pay for it: the head of the team the space lives
     on, or the owner of the space they help with. */
  const head =
    tariff?.onTeam?.head ||
    (tariff && !tariff.isOwner
      ? spaceAccess?.access?.teams.find(team => team.teamId === teamId)?.ownerName
      : null);
  const askHead = async (name: string) => {
    const copied = await copyText(t('tariffMessageSeat', { space: spaceName, email: myEmail }));
    push(
      copied
        ? { tone: 'success', text: t('tariffSeatsAskHeadCopied', { head: name }) }
        : { tone: 'error', text: t('tariffContactCopyFailed') }
    );
  };
  /* An invitation to a higher role is not theirs to withdraw, as such a member is not to remove. */
  const revocable = (item: TeamInvitationSummary) =>
    item.state === 'pending' &&
    Boolean(client.revokeInvitation) &&
    roleWithinReach(authority, item.initialRole);
  const pendingIds = invitations.filter(revocable).map(item => item.id);

  useEffect(() => {
    let active = true;
    // Who was invited is not theirs to read any more.
    if (lost) {
      setInvitations([]);
      setLinkOpen(false);
      setConfirmingRevoke(null);
      return;
    }
    void client
      .listInvitations(teamId)
      .then(value => {
        if (active) setInvitations(value);
      })
      .catch(() => {
        if (active) setError(t('teamLoadFailed'));
      });
    return () => {
      active = false;
    };
  }, [client, lost, revision, t, teamId]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitPending.current || !canManage) return;
    const normalizedEmail = email.trim().toLocaleLowerCase('en-US');
    if (!normalizedEmail.includes('@') || normalizedEmail.length > 320) return;
    submitPending.current = true;
    setSubmitting(true);
    setError(null);
    setNoPlace(false);
    setSuccess(null);
    setLinkOpen(false);
    try {
      if (directAdd) {
        if (!client.directAddMember) {
          throw new TeamApiError('WRONG_STATE', false);
        }
        rememberRole(teamId, role);
        await client.directAddMember({
          teamId,
          email: normalizedEmail,
          initialRole: baseRoleOf(role)
        });
        setSuccess(t('teamDirectAddSucceeded'));
      } else {
        rememberRole(teamId, role);
        const created = normalizedInvitation(
          await client.createInvitation({
            teamId,
            email: normalizedEmail,
            initialRole: baseRoleOf(role),
            ...(role === 'content' ? { duty: 'content' as const } : {}),
            ...(helper?.helperOf ? { helperOf: helper.helperOf } : {})
          }),
          baseRoleOf(role)
        );
        setInvitations(current => [created, ...current.filter(item => item.id !== created.id)]);
        // An environment that does not deliver invitation mail hands the link
        // back instead. Showing it is the difference between "delivery failed"
        // being a dead end and the invitation flow staying walkable.
        if (created.inviteUrl)
          showLink({ id: created.id, email: created.targetEmail, url: created.inviteUrl });
      }
      setEmail('');
      loadTariff();
      onChanged?.();
    } catch (caught) {
      if (directAdd && caught instanceof TeamApiError) {
        if (caught.code === 'NOT_FOUND') setError(t('teamDirectAddNotFound'));
        else if (caught.code === 'ALREADY_MEMBER') setError(t('teamDirectAddAlreadyMember'));
        else if (caught.code === 'TEAM_MEMBER_LIMIT') setError(t('teamDirectAddLimit'));
        else if (caught.code === 'WRONG_STATE') setError(t('teamDirectAddDisabled'));
        else setError(t('teamDirectAddFailed'));
      } else if (caught instanceof TeamApiError) {
        // The server already distinguishes why an invitation was refused. Saying
        // "Delivery failed" for all of them is doubly wrong: it names the wrong
        // cause, and no delivery was even attempted.
        if (caught.code === 'SEATS_FULL') {
          setError(t('tariffErrorSeatsFull'));
          loadTariff();
        } else if (caught.code === 'HELPER_SEATS_FULL') {
          setError(helper?.full ?? t('teamPoolSeatsFull'));
          setNoPlace(true);
          helper?.reload();
        } else if (caught.code === 'ALREADY_INVITED') setError(t('teamInviteAlreadyInvited'));
        else if (caught.code === 'ALREADY_MEMBER') setError(t('teamInviteAlreadyMember'));
        else if (caught.code === 'TEAM_MEMBER_LIMIT') setError(t('teamInviteLimit'));
        else if (caught.code === 'PERMISSION_DENIED' || caught.code === 'NOT_A_MEMBER')
          setError(t('teamInviteNotAllowed'));
        else setError(t('teamInviteCreateFailed'));
      } else {
        setError(directAdd ? t('teamDirectAddFailed') : t('teamInviteCreateFailed'));
      }
    } finally {
      submitPending.current = false;
      setSubmitting(false);
    }
  };

  // Both of these used to be unguarded awaits behind `void`: a rejection became
  // an unhandled promise and the row simply never changed (finding S3).
  const resend = async (invitationId: string) => {
    if (!client.resendInvitation) return;
    try {
      const updated = await client.resendInvitation(invitationId);
      setInvitations(current => current.map(item => (item.id === invitationId ? updated : item)));
      // Where mail is not delivered the link comes back; show it, as a new invitation does.
      if (updated.inviteUrl) {
        showLink({ id: updated.id, email: updated.targetEmail, url: updated.inviteUrl });
      }
      push({ tone: 'success', text: t('teamToastInvitationResent') });
      onChanged?.();
    } catch (cause) {
      push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
    }
  };

  /* The link needs no secret: the server lets in only the address it was sent to, once signed in
     and confirmed. So it can be handed over again at any time, and sending again ends no link. */
  const copyLink = async ({ id, targetEmail }: TeamInvitationSummary) => {
    const link = invitationLink(id);
    try {
      await navigator.clipboard.writeText(link);
      push({ tone: 'success', text: t('teamInvitationLinkCopied') });
    } catch {
      // No clipboard here: the link itself is shown, to be taken by hand.
      showLink({ id, email: targetEmail, url: link });
    }
  };

  const revoke = async (invitationId: string) => {
    if (!client.revokeInvitation) return;
    try {
      await client.revokeInvitation(invitationId);
      setInvitations(current =>
        current.map(item => (item.id === invitationId ? { ...item, state: 'revoked' } : item))
      );
      if (inviteLink?.id === invitationId) setLinkOpen(false);
      push({ tone: 'success', text: t('teamToastInvitationRevoked') });
      loadTariff();
      onChanged?.();
    } catch (cause) {
      push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
    }
  };

  return (
    <SettingsSection
      icon={UserPlus}
      titleId="team-invitations-title"
      title={directAdd ? t('teamDirectAddTitle') : t('teamInviteTitle')}
      className="team-invitations"
    >
      {directAdd && canManage && <p className="team-test-mode-note">{t('teamDirectAddNote')}</p>}
      {!lost && seated && tariff && (
        <p className="tariff-seat-counter text-caption text-ink-muted">
          <span>
            {seats
              ? t('teamSeatsCounter', {
                  buyers: `${seats.seats.buyers.used}/${seats.seats.buyers.total}`,
                  helpers: `${seats.seats.helpers.used}/${seats.seats.helpers.total}`
                })
              : t('tariffSeatsCounter', { used: tariff.seatsUsed, total: tariff.seatsTotal })}
            {tariff.pendingInvites > 0 &&
              ` · ${t(
                pluralForm(language, tariff.pendingInvites, {
                  one: 'tariffSeatsPendingOne',
                  few: 'tariffSeatsPendingFew',
                  many: 'tariffSeatsPendingMany'
                }),
                { count: tariff.pendingInvites }
              )}`}
          </span>
          <Tooltip label={t('tariffSeatsHint')}>
            <Info
              size={ICON_SIZE - 4}
              strokeWidth={ICON_STROKE}
              aria-label={t('tariffSeatsHint')}
            />
          </Tooltip>
        </p>
      )}
      {canManage && seated && tariff && (soloPlan || seatsFull) && (
        <Alert
          color="neutral"
          variant="subtle"
          className="tariff-seats-full"
          action={
            <div className="flex flex-wrap gap-2">
              {!soloPlan && pendingIds.length > 0 && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    if (pendingIds.length === 1) setConfirmingRevoke(pendingIds[0]!);
                    else document.getElementById(listId)?.scrollIntoView({ block: 'nearest' });
                  }}
                >
                  {t('teamInvitationRevoke')}
                </Button>
              )}
              {head && !soloPlan ? (
                /* The places are the team's: its head gives one more, and Soty knows only their name. */
                <Button
                  size="sm"
                  variant="outline"
                  color="neutral"
                  leading={<Copy size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
                  onClick={() => void askHead(head)}
                >
                  {t('tariffSeatsAskHead')}
                </Button>
              ) : (
                <ContactAdminButton
                  contact={contact}
                  size="sm"
                  color="neutral"
                  variant="outline"
                  icon={false}
                  label={soloPlan ? undefined : t('tariffSeatsAsk')}
                  buy={
                    tariff.isOwner ? { screen: soloPlan ? 'plans' : 'home', space: teamId } : null
                  }
                  buyLabel={soloPlan ? 'billingChangePlan' : 'billingAddMore'}
                  subject={t('tariffMessageSubject')}
                  message={
                    soloPlan
                      ? t('tariffMessageTogether', { space: spaceName, email: myEmail })
                      : t('tariffMessageSeat', { space: spaceName, email: myEmail })
                  }
                />
              )}
            </div>
          }
        >
          {soloPlan
            ? t('tariffInviteSolo', { plan: planName(tariff, language) })
            : t('tariffSeatsFull', { total: tariff.seatsTotal })}
        </Alert>
      )}
      {(lost || (canManage && inviteRoles.length > 0 && !(seated && (soloPlan || seatsFull)))) && (
        <form className="team-invite-form" onSubmit={event => void submit(event)}>
          <FormField
            label={directAdd ? t('teamDirectAddEmail') : t('teamInviteEmail')}
            htmlFor={emailId}
          >
            <Input
              id={emailId}
              type="email"
              required
              disabled={submitting}
              value={email}
              maxLength={320}
              onChange={event => setEmail(event.target.value)}
            />
          </FormField>
          <FormField label={<span id={roleId}>{t('teamInviteRole')}</span>}>
            <Select
              aria-labelledby={roleId}
              value={lost ? chosenRole : role}
              disabled={submitting || lost}
              options={(lost ? [chosenRole] : inviteRoles).map(value => ({
                value,
                label: t(ROLE_LABEL[value])
              }))}
              onChange={next => setRole(next as SpaceRole)}
            />
          </FormField>
          {seats && !directAdd && isR2Space(teamId) && (
            <HelperField
              teamId={teamId}
              me={auth?.user?.id ?? null}
              role={baseRoleOf(role)}
              seats={canManage ? seats : null}
              members={members}
              disabled={submitting || lost}
              onPick={setHelper}
            />
          )}
          {/* What the chosen role may do, said where it is chosen (024). */}
          <div className="team-invite-role-hint team-invite-role-summary">
            <span>{t(ROLE_SUMMARY[role])}</span>
            <IconButton
              ref={roleHelpAnchor}
              type="button"
              size="sm"
              variant="ghost"
              label={t('teamInviteRoleDetails')}
              title=""
              aria-expanded={roleHelpOpen}
              aria-haspopup="dialog"
              onClick={() => setRoleHelpOpen(value => !value)}
            >
              <Info size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </IconButton>
            <Popover
              open={roleHelpOpen}
              onClose={() => setRoleHelpOpen(false)}
              anchor={roleHelpAnchor}
              label={t('teamInviteRoleDetails')}
              className="team-member-permission-help"
            >
              <p>{t(ROLE_DESCRIPTION[role])}</p>
            </Popover>
          </div>
          <Button
            type="submit"
            variant="primary"
            loading={submitting}
            disabled={lost || !email.trim()}
          >
            {directAdd
              ? t('teamDirectAddSubmit')
              : linkOnly
                ? t('teamInvitationCreateLink')
                : t('teamInviteSend')}
          </Button>
        </form>
      )}
      <Collapse open={lost}>
        <PermissionState message={t('teamInviteNoRight')} />
      </Collapse>
      {error && (
        <div className="team-inline-error" role="alert">
          <span>{error}</span>
          {noPlace && helper?.place && <MoreShare teamId={teamId} seat />}
        </div>
      )}
      {success && (
        <p className="team-inline-success" role="status">
          {success}
        </p>
      )}
      <div
        className="team-invitation-link-fold"
        onTransitionEnd={event => {
          if (linkOpen && (event.target as Element).parentElement === event.currentTarget)
            revealLink();
        }}
      >
        <Collapse open={linkOpen}>
          {inviteLink && (
            <div ref={linkPanel} className="team-invitation-link" role="status">
              <strong>{t('teamInvitationLinkTitle')}</strong>
              <span className="team-invitation-link-email">{inviteLink.email}</span>
              <Input
                type="text"
                readOnly
                value={inviteLink.url}
                aria-label={t('teamInvitationLinkTitle')}
                onFocus={event => event.currentTarget.select()}
              />
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  void navigator.clipboard?.writeText(inviteLink.url).then(
                    () => setLinkCopied(true),
                    () => setLinkCopied(false)
                  );
                }}
              >
                {linkCopied ? t('teamInvitationLinkCopied') : t('teamInvitationLinkCopy')}
              </Button>
            </div>
          )}
        </Collapse>
      </div>
      <ul className="team-invitation-list" id={listId}>
        {invitations.map(invitation => {
          /* Where no mail is ever sent (beta), an invitation not mailed is not a failure. */
          const delivery =
            linkOnly && invitation.deliveryState === 'failed'
              ? 'pending'
              : invitation.deliveryState;
          const resendable =
            !linkOnly &&
            Boolean(client.resendInvitation) &&
            withinReach(authority, invitation.initialRole);
          return (
            <li key={invitation.id}>
              {/* Email, its state in one word, and one menu (024, benchmarked on
                Linear's member invitations): the row used to carry a coloured
                badge and two bordered buttons, and the second wrapped onto a line
                of its own. A revoked, accepted or expired invitation says so and
                offers nothing (FR-063). */}
              <span className="team-invitation-email">{invitation.targetEmail}</span>
              <span
                className={`team-delivery-state is-${
                  invitation.state === 'pending' ? delivery : invitation.state
                } ui-color-${
                  invitation.state !== 'pending'
                    ? 'neutral'
                    : delivery === 'sent'
                      ? 'success'
                      : delivery === 'failed'
                        ? 'error'
                        : 'neutral'
                }`}
              >
                {invitation.state === 'revoked'
                  ? t('teamInvitationRevoked')
                  : invitation.state === 'declined'
                    ? t('teamInvitationDeclined')
                    : invitation.state === 'accepted'
                      ? t('teamInvitationAccepted')
                      : invitation.state === 'expired'
                        ? t('teamInvitationExpired')
                        : delivery === 'sent'
                          ? t('teamInvitationSent')
                          : delivery === 'failed'
                            ? t('teamInvitationFailed')
                            : t('teamInvitationPending')}
                {invitation.state === 'pending' &&
                  duties?.invitations.includes(invitation.id) &&
                  ` · ${t(ROLE_LABEL.content)}`}
                {invitation.state === 'pending' &&
                  seats?.seats.invitations[invitation.id] === 'helper' &&
                  ` · ${t('tariffPlanNameStudent')}`}
              </span>
              {/* A failed delivery shows its fix on the row (024), not behind "…". */}
              {canManage &&
                invitation.state === 'pending' &&
                delivery === 'failed' &&
                resendable && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={`${t('teamInvitationResend')}: ${invitation.targetEmail}`}
                    onClick={() => void resend(invitation.id)}
                  >
                    {t('teamInvitationResendShort')}
                  </Button>
                )}
              {canManage && invitation.state === 'pending' && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`${t('teamInvitationLinkCopy')}: ${invitation.targetEmail}`}
                  onClick={() => void copyLink(invitation)}
                >
                  {t('teamInvitationLinkCopy')}
                </Button>
              )}
              {canManage &&
                invitation.state === 'pending' &&
                (resendable || revocable(invitation)) && (
                  <MemberRowMenu
                    label={t('teamInvitationActionsFor', { email: invitation.targetEmail })}
                    items={[
                      ...(seats && invitation.initialRole !== 'admin'
                        ? [
                            seatItem(
                              seats,
                              seats.seats.invitations[invitation.id] ?? 'buyer',
                              { invitation: invitation.id },
                              t
                            )
                          ]
                        : []),
                      ...(resendable
                        ? [
                            {
                              id: 'resend',
                              label: t('teamInvitationResend'),
                              onSelect: () => void resend(invitation.id)
                            }
                          ]
                        : []),
                      ...(revocable(invitation)
                        ? [
                            {
                              id: 'revoke',
                              label: t('teamInvitationRevoke'),
                              destructive: true,
                              onSelect: () => setConfirmingRevoke(invitation.id)
                            }
                          ]
                        : [])
                    ]}
                  />
                )}
            </li>
          );
        })}
      </ul>
      {confirmingRevoke && (
        <Modal labelledBy={revokeTitleId} size="sm" onClose={() => setConfirmingRevoke(null)}>
          {/* Names who, then the consequence: "Revoke the invitation?" over a
              list of several left the reader to remember which row they
              pressed (024). */}
          <h3 id={revokeTitleId}>
            {t('teamInvitationRevokeConfirmTitle', {
              email:
                invitations.find(invitation => invitation.id === confirmingRevoke)?.targetEmail ??
                ''
            })}
          </h3>
          <p>{t('teamInvitationRevokeConfirmBody')}</p>
          <div className="team-dialog-actions">
            <Button
              type="button"
              variant="danger"
              onClick={() => {
                const id = confirmingRevoke;
                setConfirmingRevoke(null);
                void revoke(id);
              }}
            >
              {t('teamInvitationRevoke')}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setConfirmingRevoke(null)}>
              {t('teamCancel')}
            </Button>
          </div>
        </Modal>
      )}
    </SettingsSection>
  );
}
