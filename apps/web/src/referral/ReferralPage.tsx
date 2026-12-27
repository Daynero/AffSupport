import '../styles/referral.lazy.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import { referralsApi, type MyReferrals, type ReferralPartner } from '../api/referrals';
import { ToastProvider } from '../components/toast';
import { Alert, Button, Skeleton } from '../components/ui/index';
import { useI18n } from '../i18n';
import { OwnCode, PartnerCodes } from './Codes';
import { EmptyHero, Hero, Tiles } from './Hero';
import { OneInvite, Payouts, People } from './People';
import { StudentCodes } from './StudentCodes';
import { WithdrawDialog } from './WithdrawDialog';

export type ReferralClient = Pick<
  typeof referralsApi,
  'mine' | 'requestPayout' | 'createStudentCodes' | 'setPublicCode'
>;

/** Nobody has come by the code and nothing was ever earned. */
const isEmpty = (data: MyReferrals) =>
  data.partner === null &&
  data.people.length === 0 &&
  data.payouts.length === 0 &&
  data.openRequests.length === 0 &&
  data.totals.accrued === 0 &&
  data.totals.debt === 0;

/**
 * «Реферальна програма»: what a person has earned by bringing others, their code and the people
 * who came by it; a partner's public and student codes. The server counts every number, and a
 * withdrawal is a request that an administrator sends by hand.
 */
export default function ReferralPage({
  client = referralsApi,
  origin = window.location.origin
}: {
  client?: ReferralClient;
  origin?: string;
}) {
  const { t } = useI18n();
  const [data, setData] = useState<MyReferrals | null>(null);
  const [failed, setFailed] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  /** The wallet of the request sent from here. It lives as long as the page and goes nowhere else. */
  const [wallet, setWallet] = useState<string | null>(null);

  // Only the latest answer counts, and one that began before a change here is of the old state.
  const turn = useRef(0);
  const load = useCallback(async () => {
    const mine = ++turn.current;
    setFailed(false);
    try {
      const answer = await client.mine();
      if (mine !== turn.current) return;
      if (answer) setData(answer);
      else setFailed(true);
    } catch {
      if (mine === turn.current) setFailed(true);
    }
  }, [client]);
  useEffect(() => {
    void load();
    const look = () => void (document.visibilityState !== 'hidden' && load());
    document.addEventListener('visibilitychange', look);
    return () => {
      turn.current += 1;
      document.removeEventListener('visibilitychange', look);
    };
  }, [load]);
  useEffect(() => {
    document.title = `${t('referralTitle')} — Soty`;
  }, [t]);

  const changePartner = (change: (partner: ReferralPartner) => ReferralPartner) => {
    turn.current += 1;
    setData(current =>
      current?.partner ? { ...current, partner: change(current.partner) } : current
    );
  };

  return (
    <ToastProvider>
      <main className="page-container referral-page">
        <h1>{t('referralTitle')}</h1>
        {data ? (
          isEmpty(data) ? (
            <>
              <div className="referral-top">
                <OwnCode lead data={data} origin={origin} />
                <EmptyHero data={data} />
              </div>
              <OneInvite data={data} />
            </>
          ) : (
            <>
              <div className="referral-money">
                <div className="referral-top" data-wide="first">
                  <Hero data={data} wallet={wallet} onWithdraw={() => setWithdrawing(true)} />
                  {data.partner ? (
                    <PartnerCodes
                      data={data}
                      partner={data.partner}
                      origin={origin}
                      save={client.setPublicCode}
                      onSaved={codes => changePartner(partner => ({ ...partner, ...codes }))}
                    />
                  ) : (
                    <OwnCode data={data} origin={origin} />
                  )}
                </div>
                <Tiles data={data} />
              </div>
              {data.partner && (
                <StudentCodes
                  partner={data.partner}
                  create={client.createStudentCodes}
                  onChanged={load}
                  onCreated={(codes, validUntil) =>
                    changePartner(partner => ({
                      ...partner,
                      issued30: partner.issued30 + codes.length,
                      issued: partner.issued + codes.length,
                      codes: [
                        ...codes.map(code => ({
                          code,
                          validUntil,
                          usedOn: null,
                          state: 'free' as const
                        })),
                        ...partner.codes
                      ]
                    }))
                  }
                />
              )}
              <People data={data} origin={origin} />
              <Payouts data={data} />
            </>
          )
        ) : failed ? (
          <Alert
            color="error"
            live="alert"
            action={
              <Button size="sm" variant="outline" onClick={() => void load()}>
                {t('billingRetry')}
              </Button>
            }
          >
            {t('billingUnreachable')}
          </Alert>
        ) : (
          <Skeleton shape="block" count={3} label={t('loading')} />
        )}
        {withdrawing && data && (
          <WithdrawDialog
            data={data}
            send={client.requestPayout}
            onChanged={load}
            onSent={sent => {
              setWallet(sent);
              void load();
            }}
            onClose={() => setWithdrawing(false)}
          />
        )}
      </main>
    </ToastProvider>
  );
}
