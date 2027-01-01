import { useEffect, useState } from 'react';
import { BadgeCheck } from 'lucide-react';
import type { TeamTariff } from '@video-compressor/shared';
import { useOptionalAuth } from '../../auth/AuthContext';
import { counted } from '../../billing/counted';
import { Badge } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { isR2Space } from '../../api/space-storage';
import { SpaceStorageSection } from '../storage/SpaceStorageSection';
import { SettingsSection } from '../workspace/SettingsSection';
import { ContactAdminButton } from './ContactAdminButton';
import { formatTariffDay, planName } from './format';
import { useOptionalSpaceAccess } from './useSpaceAccess';

/**
 * «Тариф» in the space's settings (034, US4.3), for the owner.
 *
 * Three facts and one way to change them: the plan and the last day it runs,
 * the seats counted with the owner, and a line to the administrator. Only for
 * a space that is on a running plan — one the old rule or an administrator
 * holds open has nothing here to say (US2), so the section is not drawn.
 * On a team (101) the plan is its head's: the owner reads whose, and that the
 * days of their own wait. There is nothing to ask the administrator for. Nor is there while the
 * plan waits for another space of theirs that is on a team: its last day would be another tomorrow.
 */
export function SpaceTariffSection(props: {
  teamId: string;
  spaceName: string;
  client: { getTeamTariff?: (teamId: string) => Promise<TeamTariff> };
}) {
  // 057 (US9.1): an R2 space's storage is drawn beside its tariff — its capacity is the plan's.
  return (
    <>
      {isR2Space(props.teamId) && <SpaceStorageSection teamId={props.teamId} />}
      <TariffSection {...props} />
    </>
  );
}

function TariffSection({
  teamId,
  spaceName,
  client
}: {
  teamId: string;
  spaceName: string;
  client: { getTeamTariff?: (teamId: string) => Promise<TeamTariff> };
}) {
  const { t, language } = useI18n();
  const auth = useOptionalAuth();
  const spaceAccess = useOptionalSpaceAccess();
  const [tariff, setTariff] = useState<TeamTariff | null>(null);

  useEffect(() => {
    if (!client.getTeamTariff) return;
    let active = true;
    void client
      .getTeamTariff(teamId)
      .then(value => {
        if (active) setTariff(value);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [client, teamId]);

  if (
    !tariff ||
    !tariff.planCode ||
    !(tariff.state === 'active' || tariff.state === 'expiring' || tariff.state === 'grace')
  ) {
    return null;
  }

  const plan = planName(tariff, language);
  const { onTeam, waitsFor } = tariff;
  const ownDays = onTeam?.ownDaysLeft ?? 0;
  const email = spaceAccess?.access?.showcase?.email || auth?.user?.email || '';

  return (
    <SettingsSection
      icon={BadgeCheck}
      titleId="team-tariff-title"
      title={t('tariffSettingsTitle')}
      aside={
        tariff.state === 'grace' ? (
          <Badge color="error" variant="soft">
            {t('tariffStateGrace')}
          </Badge>
        ) : tariff.state === 'expiring' ? (
          <Badge color="warning" variant="soft">
            {t('tariffStateExpiring')}
          </Badge>
        ) : undefined
      }
      className="tariff-settings"
    >
      <div className="flex flex-col gap-2">
        <p>
          {tariff.endsOn && !waitsFor
            ? t('tariffSettingsPlanUntil', {
                plan,
                date: formatTariffDay(tariff.endsOn, language, tariff.tariffToday)
              })
            : [plan, onTeam?.head].filter(Boolean).join(' · ')}
        </p>
        <p className="text-ink-muted">
          {t('tariffSettingsSeats', { used: tariff.seatsUsed, total: tariff.seatsTotal })}
        </p>
        {waitsFor && (
          <p className="text-ink-muted">{t('tariffSettingsWaits', { name: waitsFor })}</p>
        )}
        {/* Days that wait for the team are said where it is left, not here. */}
        {onTeam && !onTeam.stands && ownDays > 0 && (
          <p className="text-ink-muted">
            {t('tariffSettingsOwn', { days: counted(language, 'day', ownDays) })}
          </p>
        )}
        {!onTeam && !waitsFor && (
          <div>
            <ContactAdminButton
              contact={spaceAccess?.access?.showcase?.contact}
              variant="link"
              color="secondary"
              size="sm"
              icon={false}
              label={t('tariffSettingsContact')}
              buy={tariff.isOwner ? { screen: 'home', space: teamId } : null}
              subject={t('tariffMessageSubject')}
              message={t('tariffMessageRenewOrSeats', { plan, space: spaceName, email })}
            />
          </div>
        )}
      </div>
    </SettingsSection>
  );
}
