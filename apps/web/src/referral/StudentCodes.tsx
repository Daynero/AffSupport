import { useRef, useState } from 'react';
import { Check, ChevronRight, Clock, Plus, Ticket, type LucideIcon } from 'lucide-react';
import {
  ReferralRequestError,
  type ReferralPartner,
  type ReferralStudentCode,
  type referralsApi
} from '../api/referrals';
import { Tween } from '../billing/Tween';
import { Button, Card, InputNumber } from '../components/ui/index';
import { useI18n } from '../i18n';
import { dayText } from './format';
import { CopyButton, CopyIcon, ErrorLine, icon, MakeRoom, Meter, Pill } from './parts';

/** Tiles on the page before «Показати всі». */
const SHOWN = 12;

const count = (value: number) => String(value);
const part = (some: number, all: number) => (all > 0 ? Math.min(1, some / all) : 0);

/** A partner's codes for students: how many are left this month, what became of them, each one. */
export function StudentCodes({
  partner,
  create,
  onCreated,
  onChanged
}: {
  partner: ReferralPartner;
  create: typeof referralsApi.createStudentCodes;
  onCreated: (codes: string[], validUntil: string) => void;
  onChanged: () => Promise<void>;
}) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  const left = Math.max(0, partner.studentLimit - partner.issued30);
  const [asked, setAsked] = useState(left);
  const many = Math.min(Math.max(1, asked), Math.max(1, left));
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [shown, setShown] = useState(SHOWN);
  /** Tiles that have just come, and the place of each in the cascade. */
  const [fresh, setFresh] = useState<ReadonlyMap<string, number>>(new Map());
  const cascade = (codes: string[]) => setFresh(new Map(codes.map((code, place) => [code, place])));

  const { codes } = partner;
  const free = codes.filter(item => item.state === 'free').map(item => item.code);
  const visible = codes.slice(0, shown);

  const make = async () => {
    setBusy(true);
    setRefused(null);
    try {
      const made = await create(many);
      cascade(made.codes);
      setShown(current => current + made.codes.length);
      setAsked(left - made.codes.length);
      onCreated(made.codes, made.validUntil);
    } catch (failure) {
      const limit =
        failure instanceof ReferralRequestError && failure.code === 'STUDENT_CODES_LIMIT';
      if (limit) await onChanged();
      setRefused(t(limit ? 'referralErrStudents' : 'referralCreateFailed'));
    }
    setBusy(false);
  };

  return (
    <section className="referral-section" aria-labelledby="referral-students">
      <h2 id="referral-students">{t('referralStudents')}</h2>
      <Card className="referral-card referral-students">
        <MakeRoom of={visible.length} inside={box} />
        <div ref={box}>
          <div className="referral-head">
            <div className="referral-limit">
              <span>
                <Tween className="referral-strong" value={partner.issued30} format={count} />{' '}
                <span className="referral-muted">
                  {t('referralStudentsOf', { limit: partner.studentLimit })}
                </span>
              </span>
              <Meter value={part(partner.issued30, partner.studentLimit)} />
            </div>
            <div className="referral-make">
              {left > 0 ? (
                <>
                  <InputNumber
                    steppers
                    className="referral-count"
                    aria-label={t('referralHowMany')}
                    stepDownLabel={t('referralLess')}
                    stepUpLabel={t('referralMoreOf')}
                    min={1}
                    max={left}
                    value={many}
                    disabled={busy}
                    onChange={value => setAsked(Number.isFinite(value) ? value : 1)}
                  />
                  <Button
                    size="lg"
                    color="neutral"
                    variant="outline"
                    leading={icon(Plus)}
                    loading={busy}
                    onClick={() => void make()}
                  >
                    {t('referralCreate')}
                  </Button>
                </>
              ) : (
                <Pill color="warning">
                  {t('referralYear', { done: partner.issued30, total: partner.studentLimit })}
                </Pill>
              )}
              {free.length > 0 && (
                <CopyButton
                  className="referral-copy-free"
                  text={free.join('\n')}
                  label={t('referralCopyFree')}
                />
              )}
            </div>
          </div>
          <ErrorLine>{refused}</ErrorLine>
        </div>
        <div className="referral-flow">
          <Step
            value={partner.issued}
            label={t('referralIssued')}
            share={part(partner.issued, 1)}
          />
          {icon(ChevronRight)}
          <Step
            value={partner.activated}
            label={t('referralActivated')}
            share={part(partner.activated, partner.issued)}
          />
          {icon(ChevronRight)}
          <Step
            pays
            value={partner.paying}
            label={t('referralPaying')}
            share={part(partner.paying, partner.issued)}
          />
        </div>
        {visible.length > 0 && (
          <ul className="referral-code-tiles">
            {visible.map(item => (
              <Tile key={item.code} item={item} place={fresh.get(item.code)} />
            ))}
          </ul>
        )}
        {codes.length > visible.length && (
          <Button
            size="lg"
            color="neutral"
            variant="ghost"
            className="referral-all"
            onClick={() => {
              cascade(codes.slice(shown).map(item => item.code));
              setShown(codes.length);
            }}
          >
            {t('referralShowAll', { n: codes.length })}
          </Button>
        )}
      </Card>
    </section>
  );
}

function Step({
  value,
  label,
  share,
  pays = false
}: {
  value: number;
  label: string;
  share: number;
  pays?: boolean;
}) {
  return (
    <div>
      <span className="referral-step">
        <Tween className="referral-mid" value={value} format={count} />{' '}
        <span className="referral-caption">{label}</span>
      </span>
      <Meter value={share} color={pays ? 'success' : 'primary'} />
    </div>
  );
}

const STATES: Record<ReferralStudentCode['state'], LucideIcon> = {
  free: Ticket,
  used: Check,
  expired: Clock
};
/** The last tiles of a big batch land together. */
const LAST_PLACE = 24;

function Tile({ item, place }: { item: ReferralStudentCode; place: number | undefined }) {
  const { language, t } = useI18n();
  const words =
    item.state === 'free'
      ? t('referralFreeUntil', { date: dayText(language, item.validUntil) })
      : item.state === 'used'
        ? t('referralUsedOn', { date: dayText(language, item.usedOn ?? '') })
        : t('referralExpired');
  return (
    <li
      className="referral-code-tile"
      data-state={item.state}
      data-fresh={place !== undefined || undefined}
      style={
        place === undefined ? undefined : ({ '--stagger-i': Math.min(place, LAST_PLACE) } as never)
      }
    >
      <div>
        <span className="referral-mono">{item.code}</span>
        <span className="referral-caption referral-tile-state">
          {icon(STATES[item.state])}
          {words}
        </span>
      </div>
      {item.state === 'free' && (
        <CopyIcon text={item.code} label={t('referralCopyCode', { code: item.code })} />
      )}
    </li>
  );
}
