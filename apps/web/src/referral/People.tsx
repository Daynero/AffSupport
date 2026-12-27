import { useRef, useState } from 'react';
import { ExternalLink, Plus, Undo2, User, UserPlus, Users } from 'lucide-react';
import { billingMonthCents } from '@video-compressor/shared';
import type { MyReferrals, ReferralPerson } from '../api/referrals';
import { counted, planTitle } from '../billing/format';
import { Button, Card } from '../components/ui/index';
import { useI18n } from '../i18n';
import { useBillingCatalog } from '../lib/billing-open';
import { dayText, inviteLink, mainCode, shortHash, toCents, usd, usdExact } from './format';
import { CopyButton, CopyIcon, icon, MakeRoom, Pill } from './parts';

/** People on the page before «Показати всі»; with «Запросити» they fill four rows. */
const SHOWN = 11;

const initial = (name: string) => [...name.trim()][0]?.toUpperCase() ?? '';

export function People({ data, origin }: { data: MyReferrals; origin: string }) {
  const { t } = useI18n();
  const list = useRef<HTMLUListElement>(null);
  const [all, setAll] = useState(false);
  const people = all ? data.people : data.people.slice(0, SHOWN);
  return (
    <section className="referral-section" aria-labelledby="referral-people">
      <h2 id="referral-people">
        {t('referralPeople')} <span className="referral-muted">{data.people.length}</span>
      </h2>
      <MakeRoom of={people.length} inside={list} />
      <ul className="referral-people" ref={list}>
        {people.map((person, place) => (
          <PersonCard key={person.n} person={person} late={place >= SHOWN} />
        ))}
        <li className="referral-invite">
          <CopyButton
            block
            leading={Plus}
            text={inviteLink(origin, mainCode(data))}
            label={t('referralInvite')}
            done={t('publicLinkCopied')}
          />
        </li>
      </ul>
      {data.people.length > people.length && (
        <Button
          size="lg"
          color="neutral"
          variant="ghost"
          className="referral-all"
          onClick={() => setAll(true)}
        >
          {t('referralShowAll', { n: data.people.length })}
        </Button>
      )}
    </section>
  );
}

function PersonCard({ person, late }: { person: ReferralPerson; late: boolean }) {
  const { language, t } = useI18n();
  const { name, plan, year } = person;
  const title = plan ? planTitle(language, plan) : t('referralNoPlan');
  return (
    <Card as="li" className="referral-person" data-fresh={late || undefined}>
      <div className="referral-who">
        <span className="referral-avatar" data-none={!plan || undefined} aria-hidden="true">
          {!plan ? icon(UserPlus) : name ? initial(name) : icon(User)}
        </span>
        <div>
          <b>{name ?? t('referralMember', { n: person.n })}</b>
          <span className="referral-caption">
            {year ? t('referralByYear', { plan: title }) : title}
          </span>
        </div>
      </div>
      {(person.monthly > 0 || year) && (
        <div className="referral-value">
          {person.monthly > 0 && (
            <span className="referral-sum referral-gain">
              {usd(language, toCents(person.monthly))}
              <small>{t('referralPerMonth')}</small>
            </span>
          )}
          {year && year.total > 0 && (
            <div className="referral-year">
              <span className="referral-caption">
                {t('referralYear', { done: year.done, total: year.total })}
              </span>
              <div
                className="referral-pips"
                aria-hidden="true"
                style={{ '--pips': year.total } as never}
              >
                {Array.from({ length: year.total }, (_, month) => (
                  <i key={month} data-on={month < year.done || undefined} />
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

/** The transfers made, and the accruals a refund took back. */
export function Payouts({ data }: { data: MyReferrals }) {
  const { language, t } = useI18n();
  const { payouts, removed } = data;
  if (payouts.length === 0 && removed.length === 0) return null;
  return (
    <div className="referral-pair" data-one={!payouts.length || !removed.length || undefined}>
      {payouts.length > 0 && (
        <section className="referral-section" aria-labelledby="referral-payouts">
          <h2 id="referral-payouts">{t('referralPayouts')}</h2>
          <Card as="div" className="referral-list">
            {payouts.map(payout => (
              <div key={payout.number} className="referral-payout">
                <span className="referral-muted">{dayText(language, payout.on)}</span>
                <span className="referral-sum">
                  {usdExact(language, toCents(payout.amountUsd))}
                </span>
                {payout.status === 'done' ? (
                  <span className="referral-gain">
                    {t('referralSent', { amount: usdExact(language, toCents(payout.sentUsd)) })}
                  </span>
                ) : (
                  <span className="referral-muted">{t('referralReturned')}</span>
                )}
                {payout.txHash && <Transfer hash={payout.txHash} />}
              </div>
            ))}
          </Card>
        </section>
      )}
      {removed.length > 0 && (
        <section className="referral-section" aria-labelledby="referral-removed">
          <h2 id="referral-removed">{t('referralRemoved')}</h2>
          <Card as="div" className="referral-list">
            {removed.map((item, place) => (
              <div key={`${item.n}-${item.on}-${place}`} className="referral-removed">
                <div className="referral-who">
                  <span className="referral-avatar" data-none aria-hidden="true">
                    {icon(Undo2)}
                  </span>
                  <div>
                    <b>{item.name ?? t('referralMember', { n: item.n })}</b>
                    <span className="referral-caption">{t('referralRefunded')}</span>
                  </div>
                </div>
                <span className="referral-sum referral-loss">
                  {usd(language, -Math.abs(toCents(item.amountUsd)))}
                </span>
              </div>
            ))}
          </Card>
        </section>
      )}
    </div>
  );
}

function Transfer({ hash }: { hash: string }) {
  const { t } = useI18n();
  return (
    <span className="referral-hash">
      <span className="referral-mono referral-caption">{shortHash(hash)}</span>
      <CopyIcon text={hash} label={t('referralCopyHash')} />
      <a
        className="referral-scan"
        href={`https://tronscan.org/#/transaction/${encodeURIComponent(hash)}`}
        target="_blank"
        rel="noreferrer"
        aria-label={t('referralOpenHash')}
      >
        {icon(ExternalLink)}
      </a>
    </span>
  );
}

/** What one person would bring: the smallest plan, and a team of ten. */
const EXAMPLES = [
  { plan: 'solo', buyers: 1, face: User },
  { plan: 'lead', buyers: 10, face: Users }
] as const;

export function OneInvite({ data }: { data: MyReferrals }) {
  const { language, t } = useI18n();
  const catalog = useBillingCatalog();
  const examples = EXAMPLES.flatMap(({ plan, buyers, face }) => {
    const cents =
      catalog && billingMonthCents(catalog, { planCode: plan, buyers, helpers: 0, storageGb: 0 });
    return cents ? [{ plan, buyers, face, cents: Math.round((cents * data.percent) / 100) }] : [];
  });
  return (
    <>
      {examples.length > 0 && (
        <section className="referral-section" aria-labelledby="referral-one">
          <h2 id="referral-one">{t('referralOneInvite')}</h2>
          <div className="referral-examples">
            {examples.map(({ plan, buyers, face, cents }) => (
              <Card key={plan} className="referral-card referral-example">
                <div className="referral-who">
                  <span className="referral-avatar" aria-hidden="true">
                    {icon(face)}
                  </span>
                  <div>
                    <b>{planTitle(language, plan)}</b>
                    <span className="referral-caption">{counted(language, 'buyer', buyers)}</span>
                  </div>
                </div>
                <div className="referral-head">
                  <span className="referral-mid referral-gain">
                    {usd(language, cents)}
                    <small>{t('referralPerMonth')}</small>
                  </span>
                  <Pill color="success">
                    {t('referralForMonths', {
                      amount: usd(language, cents * data.months),
                      months: counted(language, 'month', data.months)
                    })}
                  </Pill>
                </div>
              </Card>
            ))}
          </div>
        </section>
      )}
      <section className="referral-section" aria-labelledby="referral-people">
        <h2 id="referral-people">
          {t('referralPeople')} <span className="referral-muted">0</span>
        </h2>
        <p className="referral-nobody">{t('referralNobody')}</p>
      </section>
    </>
  );
}
