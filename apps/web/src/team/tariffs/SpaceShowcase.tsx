import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, FolderOpen, ListChecks, RefreshCw, UserPlus, Wallet } from 'lucide-react';
import type { SpaceAccess, TariffContactChannel } from '@video-compressor/shared';
import { analytics } from '../../analytics/service';
import { Alert, Button, Card, Link, RadioGroup } from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { crossfadePart } from '../../lib/auto-crossfade';
import { useI18n, type TranslationKey } from '../../i18n';
import { useInvitationAnswer, type InvitationAnswerClient } from '../lobby/invitation-answer';
import { supportConfig } from '../../lib/support';
import { ContactAdminButton } from './ContactAdminButton';
import { PromoCodeRow } from './PromoCodeRow';
import { FIRST_PERIOD_BONUS_DAYS } from './offer';
import { planFromUsd, useBillingCatalog } from '../../lib/billing-open';
import { TARIFF_PLANS } from '../../lib/tariff-plans';

export interface SpaceShowcaseClient extends InvitationAnswerClient {
  joinWaitlist: (plan: string | null, channel: TariffContactChannel | null) => Promise<boolean>;
}

const FEATURES: ReadonlyArray<{ key: TranslationKey; icon: typeof FolderOpen }> = [
  { key: 'tariffShowcaseFeatureExplorer', icon: FolderOpen },
  { key: 'tariffShowcaseFeatureTasks', icon: ListChecks },
  { key: 'tariffShowcaseFeatureFinance', icon: Wallet },
  { key: 'tariffShowcaseFeatureUpdater', icon: RefreshCw }
];

export function SpaceShowcase({
  access,
  email: _email,
  client,
  onAnswered,
  onPlanGranted
}: {
  access: SpaceAccess;
  /** The signed-in address, used when the reply did not carry one. */
  email: string | null;
  client: SpaceShowcaseClient;
  /** An invitation left the list without a space opening: the caller re-reads access. */
  onAnswered?: () => void;
  /** A code turned a plan on: the caller re-reads access, and this screen gives way. */
  onPlanGranted?: () => void;
}) {
  const { t } = useI18n();
  const showcase = access.showcase;
  const plans = showcase?.plans ?? [];

  const [plan, setPlan] = useState<string>(
    () => plans.find(item => item.code === 'solo')?.code ?? 'solo'
  );
  /** Set while paying is open: the prices are then the ones a person pays by. */
  const catalog = useBillingCatalog();
  const { busy, answer, waits } = useInvitationAnswer(client);

  const viewed = useRef(false);
  useEffect(() => {
    if (viewed.current) return;
    viewed.current = true;
    analytics.track('space_showcase_viewed', { screen_identifier: 'space_showcase' });
  }, []);

  const isSolo = plan === 'solo';

  const message = t('tariffShowcaseMessage', {
    plan: t(isSolo ? TARIFF_PLANS.solo.nameKey : TARIFF_PLANS.lead.nameKey),
    price: isSolo
      ? t('tariffShowcaseSoloPrice', { price: TARIFF_PLANS.solo.priceMonthUsd })
      : t('tariffShowcaseTeamPrice', { price: TARIFF_PLANS.lead.priceMonthUsd }),
    days: FIRST_PERIOD_BONUS_DAYS
  });

  const contacted = (channel: TariffContactChannel) => {
    analytics.track('space_contact_clicked', {
      feature_identifier: plan ?? 'none',
      input_method: channel
    });
    // Record the chosen handoff; opening a channel does not prove delivery.
    void client.joinWaitlist(plan, channel).catch(() => undefined);
  };

  /** Gone from here at once; the access read that drops them for good is still on its way. */
  const [answered, setAnswered] = useState<readonly string[]>([]);
  const invitations = access.invitations.filter(item => !answered.includes(item.invitationId));
  const page = useRef<HTMLElement>(null);
  const respond = async (
    { invitationId, teamId }: SpaceAccess['invitations'][number],
    action: 'accept' | 'decline'
  ) => {
    const { entered, settled } = await answer({ id: invitationId, teamId }, action);
    if (!settled || entered) return;
    crossfadePart(page.current, { brief: true });
    setAnswered(ids => [...ids, invitationId]);
    onAnswered?.();
  };

  const planOptions = useMemo(
    () =>
      [
        { value: 'solo', solo: true },
        { value: plans.find(item => item.code !== 'solo')?.code ?? 'lead', solo: false }
      ].map(item => ({
        value: item.value,
        label: (
          <span className="tariff-plan-heading">
            <span>{t(item.solo ? TARIFF_PLANS.solo.nameKey : TARIFF_PLANS.lead.nameKey)}</span>
            <span className="tariff-plan-price">
              {!item.solo && <small>{t('tariffShowcaseFrom')} </small>}
              <strong>
                $
                {planFromUsd(catalog, item.solo ? 'solo' : 'lead') ??
                  TARIFF_PLANS[item.solo ? 'solo' : 'lead'].priceMonthUsd}
              </strong>{' '}
              <small>/ {t('tariffShowcaseMonth')}</small>
            </span>
            <span className="tariff-plan-indicator" aria-hidden="true">
              {plan === item.value && <Check size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
            </span>
          </span>
        ),
        description: (
          <span className="tariff-plan-details">
            <span>
              {t(item.solo ? 'tariffShowcaseSoloDescription' : 'tariffShowcaseTeamDescription')}
            </span>
            <span>{t(item.solo ? 'tariffShowcaseSoloSeats' : 'tariffShowcaseTeamSeats')}</span>
            {!item.solo && !catalog && (
              <span>
                {t('tariffShowcaseExtraSeat')}{' '}
                <strong>
                  +${TARIFF_PLANS.lead.extraSeatUsd} / {t('tariffShowcaseMonth')}.
                </strong>
              </span>
            )}
          </span>
        )
      })),
    [catalog, plans, plan, t]
  );

  return (
    <section
      ref={page}
      className="tariff-page tariff-showcase"
      aria-labelledby="tariff-showcase-title"
    >
      {invitations.length > 0 && (
        <div className="flex flex-col gap-3" aria-label={t('teamInvitationInbox')}>
          {invitations.map(invitation =>
            invitation.blocked ? (
              <Alert key={invitation.invitationId} color="neutral" title={invitation.teamName}>
                {t('tariffInvitationBlocked', { space: invitation.teamName })}
              </Alert>
            ) : (
              <Card
                key={invitation.invitationId}
                role="panel"
                className="tariff-invitation"
                icon={<UserPlus size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
                title={t('tariffInvitationTitle', { space: invitation.teamName })}
                aside={
                  <div className="team-inline-actions">
                    <Button
                      color="primary"
                      loading={busy?.id === invitation.invitationId && busy.action === 'accept'}
                      disabled={busy?.id === invitation.invitationId}
                      onClick={() => void respond(invitation, 'accept')}
                    >
                      {t(
                        waits.includes(invitation.invitationId)
                          ? 'billingRetry'
                          : 'teamInvitationAccept'
                      )}
                    </Button>
                    <Button
                      variant="ghost"
                      loading={busy?.id === invitation.invitationId && busy.action === 'decline'}
                      disabled={busy?.id === invitation.invitationId}
                      onClick={() => void respond(invitation, 'decline')}
                    >
                      {t('teamInvitationDecline')}
                    </Button>
                  </div>
                }
                description={
                  waits.includes(invitation.invitationId) ? (
                    <span role="status">{t('teamSeatAwaitsPayment')}</span>
                  ) : (
                    (invitation.inviterName ?? undefined)
                  )
                }
              />
            )
          )}
        </div>
      )}

      <Card role="surface" className="tariff-showcase-card">
        <div className="tariff-showcase-intro">
          <h1 id="tariff-showcase-title" className="tariff-showcase-title">
            {t('tariffShowcaseTitle')}
          </h1>
          <p className="tariff-showcase-lead">{t('tariffShowcaseLead').replace(' — ', ' —\n')}</p>
          <ul className="tariff-feature-list">
            {FEATURES.map(feature => (
              <li key={feature.key} className="tariff-feature">
                <span className="tariff-feature-icon" aria-hidden="true">
                  <feature.icon size={ICON_SIZE} strokeWidth={ICON_STROKE} />
                </span>
                <span>
                  <strong>{t(feature.key)}</strong>
                  <span className="tariff-feature-description">
                    {t(`${feature.key}Description` as TranslationKey)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
          {!catalog && (
            <p className="tariff-showcase-bonus">
              {t('tariffShowcaseBonus', { days: FIRST_PERIOD_BONUS_DAYS })}
            </p>
          )}
        </div>
        <div className="tariff-showcase-offer">
          <h2>{t('tariffShowcasePlans')}</h2>
          <RadioGroup
            variant="cards"
            label={t('tariffShowcasePlans')}
            value={plan}
            options={planOptions}
            onChange={setPlan}
            className="tariff-plan-choice"
          />
          <ContactAdminButton
            contact={{
              ...showcase?.contact,
              telegram: supportConfig.spaceAdminTelegram,
              email: showcase?.contact.email ?? null
            }}
            directTelegram
            message={message}
            subject={t('tariffMessageSubject')}
            onContact={contacted}
            buy={{ screen: 'plans', space: null, plan }}
            buyLabel="billingNext"
            icon={false}
            size="lg"
            className="tariff-showcase-contact"
          />
          <div className="tariff-showcase-aux">
            <p className="tariff-showcase-note">
              {!catalog && `${t('tariffShowcaseContactNote')} `}
              <Link href="/pricing" target="_blank" rel="noopener noreferrer">
                {t('tariffShowcaseAllPlans')}
              </Link>
            </p>
            {/* Always on screen: nobody has to guess there are codes. */}
            <PromoCodeRow onPlanGranted={onPlanGranted} defaultOpen />
          </div>
        </div>
      </Card>
    </section>
  );
}
