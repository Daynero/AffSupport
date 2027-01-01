import { useState, type ReactNode } from 'react';
import { BellRing, FolderOpen, PauseCircle } from 'lucide-react';
import type {
  AdminContact,
  SpaceAccessTeam,
  SpaceOwnerNudgeResult
} from '@video-compressor/shared';
import { useToasts } from '../../components/toast';
import { Button, Card } from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useI18n } from '../../i18n';
import { teamErrorMessageFor } from '../errors';
import { ContactAdminButton } from './ContactAdminButton';
import { formatTariffDay, formatTariffMoment, planName } from './format';

/**
 * A paused space (034, US6.2).
 *
 * Never "you were removed": the membership is intact, the files are on the
 * owner's Drive, and the same address opens the same space the moment the plan
 * is renewed — this screen is drawn *at* that address and replaced by the space
 * when the next poll says so.
 *
 * The owner can do something about it — write to the administrator. A member
 * cannot, so the one thing they are offered is to remind the owner, at most
 * once a day (the server keeps the count, and says when the next one is
 * allowed).
 *
 * A space with no plan at all is a different story: nothing ended here, its plan opens another
 * space. Its owner is told that, and opens this one if a plan of theirs waits.
 *
 * Either way its owner may take the files out (`team.exit`): the card says so and carries them. Not of a
 * space Soty closed on purpose: no plan is offered there, only the support to write to.
 */

export interface SpaceBlockedClient {
  requestOwnerNudge: (teamId: string) => Promise<SpaceOwnerNudgeResult>;
}

export function SpaceBlocked({
  team,
  contact,
  email,
  onOpen,
  exit,
  onFiles,
  client
}: {
  team: SpaceAccessTeam;
  contact: AdminContact | null | undefined;
  email: string;
  /** Opens the space with a plan of its owner's that waits; false when it stayed closed. */
  onOpen?: () => Promise<boolean>;
  /** What its owner may still do with the files, drawn in the card. */
  exit?: ReactNode;
  /** Goes to the address where they are, when several closed spaces stand on one page. */
  onFiles?: () => void;
  client: SpaceBlockedClient;
}) {
  const { t, language } = useI18n();
  const { push } = useToasts();
  const owner = team.role === 'owner' || team.tariff.isOwner;
  const noPlan = owner && team.tariff.state === 'none';
  const canOpen = noPlan && onOpen !== undefined;
  const onPurpose = owner && team.exit === false && !canOpen;
  const [opening, setOpening] = useState(false);
  const [nudging, setNudging] = useState(false);
  const [nudge, setNudge] = useState<SpaceOwnerNudgeResult | null>(null);
  const plan = planName(team.tariff, language);
  const ended = formatTariffDay(team.tariff.endsOn, language, team.tariff.tariffToday);

  const openSpace = async () => {
    setOpening(true);
    try {
      if (!(await onOpen?.())) push({ tone: 'error', text: t('tariffNoPlanStayedClosed') });
    } catch (cause) {
      push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
    } finally {
      setOpening(false);
    }
  };

  const remind = async () => {
    setNudging(true);
    try {
      setNudge(await client.requestOwnerNudge(team.teamId));
    } catch (cause) {
      push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
    } finally {
      setNudging(false);
    }
  };

  const nudgeNote = nudge
    ? nudge.sent
      ? t('tariffNudgeSent')
      : nudge.nextAllowedAt
        ? t('tariffNudgeLater', { date: formatTariffMoment(nudge.nextAllowedAt, language) })
        : t('tariffNudgeAlready')
    : null;

  return (
    <section
      className="tariff-page tariff-blocked"
      aria-labelledby={`tariff-blocked-${team.teamId}`}
    >
      <Card
        role="panel"
        className="tariff-blocked-card"
        icon={<PauseCircle size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
        titleId={`tariff-blocked-${team.teamId}`}
        title={
          noPlan && !onPurpose
            ? t('tariffNoPlanTitle', { space: team.name })
            : t('tariffBlockedTitle', { space: team.name })
        }
      >
        <p className="prose">
          {onPurpose
            ? t('closedSpaceOnPurpose')
            : noPlan
              ? t(canOpen ? 'tariffNoPlanWaitingBody' : 'tariffNoPlanBody')
              : owner
                ? ended
                  ? t('tariffBlockedOwnerBody', { date: ended })
                  : t('tariffBlockedOwnerBodyNoDate')
                : team.ownerName
                  ? t('tariffBlockedMemberBody', { owner: team.ownerName })
                  : t('tariffBlockedMemberBodyNoOwner')}
        </p>
        {owner && team.exit && <p className="prose">{t('closedSpaceCan')}</p>}
        <div className="flex flex-wrap items-center gap-2">
          {canOpen && (
            <Button color="primary" loading={opening} onClick={() => void openSpace()}>
              {t('tariffNoPlanOpen')}
            </Button>
          )}
          {onPurpose ? (
            <ContactAdminButton
              contact={contact}
              label={t('technicalSupport')}
              message={`${t('tariffBlockedTitle', { space: team.name })}. ${email}`}
              subject={t('technicalSupportSubject')}
            />
          ) : owner ? (
            <>
              <ContactAdminButton
                variant={canOpen ? 'outline' : 'solid'}
                contact={contact}
                buy={{ screen: 'home', space: team.teamId }}
                buyLabel="billingExtend"
                message={
                  plan
                    ? t('tariffMessageRenew', { plan, email })
                    : t('tariffMessageWantSpace', { email })
                }
                subject={t('tariffMessageSubject')}
              />
              {onFiles && (
                <Button
                  variant="ghost"
                  color="neutral"
                  leading={<FolderOpen size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
                  onClick={onFiles}
                >
                  {t('teamMaterials')}
                </Button>
              )}
            </>
          ) : (
            <Button
              color="primary"
              loading={nudging}
              disabled={nudge !== null}
              leading={<BellRing size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
              onClick={() => void remind()}
            >
              {t('tariffBlockedNudge')}
            </Button>
          )}
        </div>
        {nudgeNote && (
          <p className="text-caption text-ink-muted" role="status">
            {nudgeNote}
          </p>
        )}
        {exit}
      </Card>
    </section>
  );
}
