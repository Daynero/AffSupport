import { useId, useRef, useState } from 'react';
import { Check, ChevronRight, Minus, Plus } from 'lucide-react';
import {
  AdminReferralError,
  type AdminReferralPartner,
  type AdminReferralsClient,
  type ReferralPublicCode
} from '../../api/referrals';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import {
  Alert,
  Badge,
  Button,
  Card,
  Collapse,
  IconButton,
  Input,
  Switch
} from '../../components/ui/index';
import { useI18n, type TranslationKey } from '../../i18n';
import { cleanReferralCode } from '../../lib/acquisition';
import { toCents, usdExact } from '../../referral/format';
import { Person, plainNumber, TwoFaces, useSaid, WhyField } from './referralParts';

/**
 * One partner (mockup, screen 6): the rate, how many codes for students they may make in 30 days,
 * the public codes, and what all of it brought. Without a partner it is the form that makes one.
 */

const RATE = { min: 15, max: 50, step: 1 } as const;
const LIMIT = { min: 5, max: 200, step: 5 } as const;
const NEW_PARTNER = { percent: 20, months: 12, studentLimit: 30 } as const;

function Stepper({
  label,
  value,
  text,
  min,
  max,
  step,
  onChange
}: {
  label: string;
  value: number;
  text: string;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}) {
  const { t } = useI18n();
  // From a value between the steps the first press lands on the nearest one.
  const move = (up: boolean) =>
    onChange(
      Math.min(
        max,
        Math.max(
          min,
          up ? (Math.floor(value / step) + 1) * step : (Math.ceil(value / step) - 1) * step
        )
      )
    );
  return (
    <div className="admin-referral-line">
      <span>{label}</span>
      <div className="admin-referral-step" role="group" aria-label={label}>
        <IconButton
          size="lg"
          variant="outline"
          title=""
          label={t('adminPartnerLess')}
          disabled={value <= min}
          onClick={() => move(false)}
        >
          <Minus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
        <output>{text}</output>
        <IconButton
          size="lg"
          variant="outline"
          title=""
          label={t('adminPartnerMore')}
          disabled={value >= max}
          onClick={() => move(true)}
        >
          <Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      </div>
    </div>
  );
}

function PublicCodes({
  client,
  codes,
  onCodes
}: {
  client: Pick<AdminReferralsClient, 'setPublicCodeActive'>;
  codes: ReferralPublicCode[];
  onCodes: (codes: ReferralPublicCode[]) => void;
}) {
  const { t } = useI18n();
  // The switch answers the press; the server's list takes over when it comes.
  const [turning, setTurning] = useState<{ code: string; active: boolean } | null>(null);
  const [failed, setFailed] = useState(false);

  const turn = async (code: string, active: boolean) => {
    setTurning({ code, active });
    setFailed(false);
    try {
      onCodes(await client.setPublicCodeActive(code, active));
    } catch {
      setFailed(true);
    } finally {
      setTurning(null);
    }
  };

  return (
    <>
      <ul className="admin-referral-codes" aria-label={t('adminPartnerCodes')}>
        {codes.map(row => {
          const active = turning?.code === row.code ? turning.active : row.active;
          return (
            <li key={row.code} className={active ? undefined : 'is-off'}>
              <span className="admin-referral-code">
                <strong className="admin-referral-mono">{row.code}</strong>
                <span className="admin-referral-quiet">
                  {t('adminPartnerPeople', { n: row.people })}
                </span>
              </span>
              {row.current && codes.length > 1 && (
                <Badge size="xs">{t('adminPartnerCodeCurrent')}</Badge>
              )}
              <Switch
                aria-label={t('adminPartnerCodeWorks', { code: row.code })}
                checked={active}
                disabled={turning !== null}
                onChange={next => void turn(row.code, next)}
              />
            </li>
          );
        })}
      </ul>
      <Collapse open={failed}>
        <Alert color="error" live="alert">
          {t('adminReferralFailed')}
        </Alert>
      </Collapse>
    </>
  );
}

/** What the partner earned, whole and by whether the hold is over, and how far the codes went. */
function PartnerMoney({
  partner,
  money
}: {
  partner: AdminReferralPartner;
  money: { pending: number; confirmed: number } | null;
}) {
  const { t, language } = useI18n();
  const parts = [
    { key: 'confirmed', label: t('adminPartnerConfirmed'), value: toCents(money?.confirmed ?? 0) },
    { key: 'pending', label: t('adminPartnerPending'), value: toCents(money?.pending ?? 0) }
  ];
  const steps = [
    { key: 'issued', label: t('adminPartnerIssued'), value: partner.issued30 },
    { key: 'activated', label: t('adminPartnerActivated'), value: partner.activated },
    { key: 'paying', label: t('adminPartnerPaying'), value: partner.paying }
  ];
  const most = Math.max(1, ...steps.map(step => step.value));
  return (
    <Card className="admin-card">
      <div className="admin-referral-sum">
        <span className="admin-referral-quiet">{t('adminPartnerAccrued')}</span>
        <span className="admin-referral-big">
          {usdExact(language, toCents(partner.accruedUsd))}
        </span>
      </div>
      {money && (
        <>
          <div className="admin-referral-split" aria-hidden="true">
            {parts.map(part => (
              <i key={part.key} className={`is-${part.key}`} style={{ flexGrow: part.value }} />
            ))}
          </div>
          <dl className="admin-referral-legend">
            {parts.map(part => (
              <div key={part.key} className={`is-${part.key}`}>
                <dt>{part.label}</dt>
                <dd>{usdExact(language, part.value)}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
      <ol className="admin-referral-flow">
        {steps.map((step, index) => (
          <li key={step.key} className={`is-${step.key}`}>
            {index > 0 && (
              <ChevronRight size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            )}
            <div>
              <span className="admin-referral-count">
                <strong>{step.value}</strong>
                <span className="admin-referral-quiet">{step.label}</span>
              </span>
              <span className="admin-referral-meter" aria-hidden="true">
                <i style={{ transform: `scaleX(${step.value / most})` }} />
              </span>
            </div>
          </li>
        ))}
      </ol>
    </Card>
  );
}

type Problem = { at: 'email' | 'code' | 'partner'; key: TranslationKey };
const PROBLEMS: Partial<Record<string, Problem>> = {
  NOT_FOUND: { at: 'email', key: 'adminPartnerNoAccount' },
  PUBLIC_CODE_TAKEN: { at: 'code', key: 'adminPartnerCodeTaken' },
  PUBLIC_CODE_RESERVED: { at: 'code', key: 'adminPartnerCodeReserved' },
  PUBLIC_CODES_LIMIT: { at: 'code', key: 'adminPartnerCodesLimit' },
  PUBLIC_CODE_OFF: { at: 'code', key: 'adminPartnerCodeOff' }
};

export function ReferralPartnerView({
  client,
  partner,
  money,
  onSaved,
  onCodes
}: {
  client: Pick<AdminReferralsClient, 'setPartner' | 'setPublicCodeActive'>;
  /** Null: a new one, named by their address. */
  partner: AdminReferralPartner | null;
  money: { pending: number; confirmed: number } | null;
  /** Kept on the server. Resolves when the list is read again. */
  onSaved: (userId: string | null) => Promise<void>;
  onCodes: (codes: ReferralPublicCode[]) => void;
}) {
  const { t, language } = useI18n();
  const id = useId();
  const [email, setEmail] = useState('');
  const [active, setActive] = useState(partner?.active ?? true);
  const [percent, setPercent] = useState<number>(partner?.percent ?? NEW_PARTNER.percent);
  const [limit, setLimit] = useState<number>(partner?.studentLimit ?? NEW_PARTNER.studentLimit);
  // Null while it is not touched: the field shows the code in force, whichever it is now.
  const [typed, setTyped] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, say] = useSaid();
  const emailField = useRef<HTMLInputElement>(null);
  const codeField = useRef<HTMLInputElement>(null);

  const refuse = (next: Problem) => {
    setProblem(next);
    if (next.at === 'email') emailField.current?.focus();
    if (next.at === 'code') codeField.current?.focus();
  };

  const save = async () => {
    if (busy) return;
    const address = partner?.email ?? email.trim();
    if (!address) return refuse({ at: 'email', key: 'adminPartnerNoAccount' });
    const wanted = active && typed?.trim() ? cleanReferralCode(typed) : null;
    if (active && typed?.trim() && !wanted)
      return refuse({ at: 'code', key: 'adminPartnerCodeShape' });
    setProblem(null);
    setBusy(true);
    try {
      const userId = await client.setPartner({
        email: address,
        active,
        percent,
        months: partner?.months ?? NEW_PARTNER.months,
        publicCode: wanted === partner?.publicCode ? null : wanted,
        studentLimit: limit
      });
      await onSaved(userId);
      setTyped(null);
      say();
    } catch (error) {
      const known = error instanceof AdminReferralError ? PROBLEMS[error.code] : undefined;
      refuse(
        known && !(known.at === 'email' && partner)
          ? known
          : { at: 'partner', key: 'adminReferralFailed' }
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={partner ? 'admin-referral-pair' : 'admin-referral-pair is-new'}>
      <Card className="admin-card">
        <form
          className="admin-referral-form"
          noValidate
          onSubmit={event => {
            event.preventDefault();
            void save();
          }}
        >
          {partner ? (
            <Person name={partner.name} email={partner.email} />
          ) : (
            <WhyField
              id={`${id}email`}
              label={t('adminPartnerEmail')}
              why={problem?.at === 'email' ? t(problem.key) : null}
            >
              <Input
                ref={emailField}
                id={`${id}email`}
                size="lg"
                type="email"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                value={email}
                invalid={problem?.at === 'email'}
                aria-describedby={problem?.at === 'email' ? `${id}email-why` : undefined}
                onChange={event => {
                  setEmail(event.target.value);
                  if (problem?.at === 'email') setProblem(null);
                }}
              />
            </WhyField>
          )}
          {partner && (
            <div className="admin-referral-line">
              <strong>{t('adminPartner')}</strong>
              <Switch aria-label={t('adminPartner')} checked={active} onChange={setActive} />
            </div>
          )}
          <Collapse open={active}>
            <div className="admin-referral-form">
              <Stepper
                {...RATE}
                label={t('adminPartnerRate')}
                value={percent}
                text={t('adminPartnerPercent', { n: plainNumber(language, percent) })}
                onChange={setPercent}
              />
              <Stepper
                {...LIMIT}
                label={t('adminPartnerLimit')}
                value={limit}
                text={String(limit)}
                onChange={setLimit}
              />
              <WhyField
                id={`${id}code`}
                label={t('adminPartnerCode')}
                why={problem?.at === 'code' ? t(problem.key) : null}
              >
                <Input
                  ref={codeField}
                  id={`${id}code`}
                  size="lg"
                  className="admin-referral-mono-field is-upper"
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  value={typed ?? partner?.publicCode ?? ''}
                  invalid={problem?.at === 'code'}
                  aria-describedby={problem?.at === 'code' ? `${id}code-why` : undefined}
                  onChange={event => {
                    setTyped(event.target.value);
                    if (problem?.at === 'code') setProblem(null);
                  }}
                />
              </WhyField>
              {partner && partner.publicCodes.length > 0 && (
                <PublicCodes client={client} codes={partner.publicCodes} onCodes={onCodes} />
              )}
            </div>
          </Collapse>
          {problem?.at === 'partner' && (
            <Alert color="error" live="alert">
              {t(problem.key)}
            </Alert>
          )}
          <Button type="submit" size="lg" color="primary" block loading={busy}>
            <TwoFaces
              turned={saved}
              first={t('adminReferralSave')}
              second={
                <>
                  <Check size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  {t('adminReferralSaved')}
                </>
              }
            />
          </Button>
        </form>
      </Card>
      {partner && <PartnerMoney partner={partner} money={money} />}
    </div>
  );
}
