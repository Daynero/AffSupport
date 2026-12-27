import { CalendarClock, Hourglass, TrendingUp, Wallet } from 'lucide-react';
import type { MyReferrals } from '../api/referrals';
import { counted } from '../billing/format';
import { Tween } from '../billing/Tween';
import { Button, Card } from '../components/ui/index';
import { useI18n } from '../i18n';
import { dayText, shortWallet, toCents, usd, usdExact } from './format';
import { icon, Meter, Pill, Swap } from './parts';

/** The parts of the money, in the order they stand on the bar. */
export type MoneyPart = 'have' | 'paid' | 'wait' | 'used';

/** What is on the account: the sum, the bar of where all of it is, and the one act — «Вивести». */
export function Hero({
  data,
  wallet,
  onWithdraw
}: {
  data: MyReferrals;
  /** The wallet of the request sent from this page; the server never sends one back. */
  wallet: string | null;
  onWithdraw: () => void;
}) {
  const { language, t } = useI18n();
  const { totals } = data;
  const format = (cents: number) => usd(language, cents);
  const request = data.openRequests.find(item => item.kind === 'usdt') ?? null;
  const have = toCents(request ? request.amountUsd : totals.available);
  const least = toCents(data.minPayoutUsd);
  const state = request
    ? 'open'
    : !data.payoutsEnabled
      ? 'closed'
      : have < least
        ? 'low'
        : data.nextPayoutOn
          ? 'next'
          : 'ready';

  const sum = <Tween className="referral-big" value={have} format={format} />;
  const available = (
    <span className="referral-inline referral-caption">
      <i className="referral-dot" data-part="have" />
      {t('referralAvailable')}
    </span>
  );
  const monthly = totals.monthly > 0 && (
    <span className="referral-inline referral-gain">
      {icon(TrendingUp)}
      {t('referralMonthly', { amount: format(toCents(totals.monthly)) })}
    </span>
  );
  const debt = totals.debt > 0 && (
    <p className="referral-debt">{t('referralDebt', { amount: format(toCents(totals.debt)) })}</p>
  );

  return (
    <Card as="section" className="referral-card referral-hero">
      <Swap id={state}>
        {request ? (
          <>
            <div className="referral-head">
              <span className="referral-caption">
                {t('referralRequest', { n: request.number })}
              </span>
              <Pill color="warning" leading={Hourglass}>
                {t('referralRequestWaits')}
              </Pill>
            </div>
            <div className="referral-amount">
              <div>
                {sum}
                <span className="referral-gain">
                  {t('referralYouGet', {
                    amount: format(toCents(request.amountUsd) - toCents(request.feeUsd))
                  })}
                </span>
              </div>
              {wallet && (
                <span className="referral-inline referral-muted">
                  {icon(Wallet)}
                  <span className="referral-mono referral-caption">{shortWallet(wallet)}</span>
                </span>
              )}
            </div>
            {debt}
            <Split data={data} />
          </>
        ) : state === 'low' ? (
          <>
            <div className="referral-head">
              {available}
              {monthly}
            </div>
            <div className="referral-amount">
              {sum}
              <span className="referral-strong">
                {t('referralMore', { amount: format(least - have) })}
              </span>
            </div>
            {debt}
            <ToMinimum have={have} least={least} />
          </>
        ) : (
          <>
            <div className="referral-head">
              {available}
              {state === 'next' && monthly}
            </div>
            <div className="referral-amount">
              <div>
                {sum}
                {state !== 'next' && monthly}
              </div>
              {state === 'ready' && (
                <Button size="lg" color="primary" onClick={onWithdraw}>
                  {t('referralWithdraw')}
                </Button>
              )}
              {state === 'next' && data.nextPayoutOn && (
                <Pill leading={CalendarClock}>
                  {t('referralNext', { date: dayText(language, data.nextPayoutOn) })}
                </Pill>
              )}
            </div>
            {debt}
            <Split data={data} />
          </>
        )}
      </Swap>
    </Card>
  );
}

function ToMinimum({ have, least, label }: { have: number; least: number; label?: string }) {
  const { language } = useI18n();
  return (
    <div className="referral-scale">
      <Meter color="success" value={least > 0 ? Math.min(1, have / least) : 0} />
      <div className="referral-head referral-caption" aria-hidden={label ? undefined : true}>
        <span>{usd(language, 0)}</span>
        <span>{label ?? usd(language, least)}</span>
      </div>
    </div>
  );
}

/** The account of somebody nobody has come to yet. */
export function EmptyHero({ data }: { data: MyReferrals }) {
  const { language, t } = useI18n();
  const least = toCents(data.minPayoutUsd);
  return (
    <Card as="section" className="referral-card referral-hero">
      <div className="referral-state">
        <span className="referral-inline referral-caption">
          <i className="referral-dot" data-part="have" />
          {t('referralAvailable')}
        </span>
        <span className="referral-big">{usd(language, 0)}</span>
        {data.payoutsEnabled && (
          <ToMinimum
            have={0}
            least={least}
            label={t('referralFrom', { amount: usd(language, least) })}
          />
        )}
      </div>
    </Card>
  );
}

function useParts(data: MyReferrals) {
  const { language, t } = useI18n();
  const { totals } = data;
  // Money in an open request is still on its way: it stands where it stood.
  const asked = data.openRequests.reduce((sum, item) => sum + toCents(item.amountUsd), 0);
  const parts: Array<{ part: MoneyPart; label: string; cents: number }> = [
    {
      part: 'have',
      label: asked > 0 ? t('referralRequestWaits') : t('referralAvailable'),
      cents: toCents(totals.available) + asked
    },
    { part: 'paid', label: t('referralPaidOut'), cents: toCents(totals.paid) },
    {
      part: 'wait',
      label: t('referralHold', { days: counted(language, 'day', data.holdDays) }),
      cents: toCents(totals.onHold)
    },
    { part: 'used', label: t('referralSpentInside'), cents: toCents(totals.spent) }
  ];
  return parts;
}

/** Everything earned, as one bar. A part moves and stretches; the bar itself never changes size. */
function Split({ data }: { data: MyReferrals }) {
  const { language } = useI18n();
  const parts = useParts(data);
  const whole = parts.reduce((sum, item) => sum + item.cents, 0);
  if (whole <= 0) return null;
  const words = (item: { label: string; cents: number }) =>
    `${item.label} ${usd(language, item.cents)}`;
  const shown = parts.filter(item => item.cents > 0);
  let before = 0;
  return (
    <div className="referral-split" role="img" aria-label={shown.map(words).join(', ')}>
      {parts.map(item => {
        const from = before;
        before += item.cents / whole;
        return (
          <i
            key={item.part}
            data-part={item.part}
            data-first={from === 0 || undefined}
            title={words(item)}
            style={{ '--from': from, '--share': item.cents / whole } as never}
          >
            <b />
          </i>
        );
      })}
    </div>
  );
}

/** Three sums under the bar. Pointing at one leaves its part of the bar bright. */
export function Tiles({ data }: { data: MyReferrals }) {
  const { language } = useI18n();
  const [, ...tiles] = useParts(data);
  const order = [tiles[1]!, tiles[0]!, tiles[2]!];
  return (
    <div className="referral-tiles">
      {order.map(({ part, label, cents }) => (
        <Card key={part} className="referral-tile" data-part={part}>
          <span className="referral-inline referral-caption">
            <i className="referral-dot" />
            {label}
          </span>
          <Tween
            className="referral-sum"
            value={cents}
            format={value => usdExact(language, value)}
          />
        </Card>
      ))}
    </div>
  );
}
