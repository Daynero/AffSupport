import { useId, useRef, useState, type FormEvent } from 'react';
import { ChevronDown, Pencil, Plus, Users } from 'lucide-react';
import {
  ReferralRequestError,
  type MyReferrals,
  type ReferralPartner,
  type ReferralPublicCode,
  type ReferralPublicCodes,
  type referralsApi
} from '../api/referrals';
import { counted, numberText } from '../billing/format';
import {
  Button,
  Card,
  Collapse,
  FormField,
  IconButton,
  Input,
  Modal
} from '../components/ui/index';
import { useCellsVisible } from '../credits/useCellsVisible';
import { useI18n } from '../i18n';
import { inviteLink } from './format';
import { CopyButton, CopyIcon, ErrorLine, icon, Pill, Swap } from './parts';

function useTerms(data: MyReferrals): string {
  const { language, t } = useI18n();
  const share = t('referralPercent', { percent: data.percent });
  return `${share} · ${counted(language, 'month', data.months)}`;
}

/** The person's own code. `lead` is the empty cabinet, where the link is the one thing to do. */
export function OwnCode({
  data,
  origin,
  lead = false
}: {
  data: MyReferrals;
  origin: string;
  lead?: boolean;
}) {
  const { t } = useI18n();
  const terms = useTerms(data);
  return (
    <Card as="section" className="referral-card referral-codes">
      <div className="referral-line">
        <span className="referral-caption">{t('referralCodeLabel')}</span>
        <Pill color="success">{terms}</Pill>
      </div>
      <span className="referral-mono referral-code" data-lead={lead || undefined}>
        {data.code}
      </span>
      <CopyButton
        block
        main={lead}
        text={inviteLink(origin, data.code)}
        label={t('publicCopyLink')}
      />
    </Card>
  );
}

/** A partner's codes: the public one, those before it, and the personal one. */
export function PartnerCodes({
  data,
  partner,
  origin,
  save,
  onSaved
}: {
  data: MyReferrals;
  partner: ReferralPartner;
  origin: string;
  save: typeof referralsApi.setPublicCode;
  onSaved: (codes: ReferralPublicCodes) => void;
}) {
  const { language, t } = useI18n();
  const terms = useTerms(data);
  const cells = useCellsVisible();
  const [editing, setEditing] = useState(false);
  const { publicCode } = partner;
  const before = partner.publicCodes.filter(item => !item.current);

  return (
    <Card as="section" className="referral-card referral-codes">
      <div className="referral-block">
        <div className="referral-line">
          <span className="referral-caption">{t('referralPublicCode')}</span>
          <Pill color="success">{terms}</Pill>
        </div>
        <Swap id={publicCode ?? 'none'}>
          {publicCode ? (
            <div className="referral-line">
              <span
                className="referral-mono referral-code"
                data-long={publicCode.length > 18 ? 'very' : publicCode.length > 11 || undefined}
              >
                {publicCode}
              </span>
              <span className="referral-tools">
                <CopyIcon
                  text={inviteLink(origin, publicCode)}
                  label={t('referralCopyLinkOf', { code: publicCode })}
                />
                <IconButton
                  size="lg"
                  label={t('referralEditCode')}
                  title=""
                  className="referral-icon"
                  onClick={() => setEditing(true)}
                >
                  {icon(Pencil)}
                </IconButton>
              </span>
            </div>
          ) : (
            <Button
              block
              size="lg"
              color="neutral"
              variant="outline"
              leading={icon(Plus)}
              onClick={() => setEditing(true)}
            >
              {t('referralCreateCode')}
            </Button>
          )}
        </Swap>
        {cells && partner.cells > 0 && (
          <span className="referral-gain">
            {t('referralGift', { cells: counted(language, 'cell', partner.cells) })}
          </span>
        )}
        {before.length > 0 && <EarlierCodes codes={before} origin={origin} />}
      </div>
      <div className="referral-block">
        <span className="referral-caption">{t('referralPersonalCode')}</span>
        <div className="referral-line">
          <span className="referral-mono referral-code">{data.code}</span>
          <CopyIcon
            text={inviteLink(origin, data.code)}
            label={t('referralCopyLinkOf', { code: data.code })}
          />
        </div>
      </div>
      {editing && (
        <PublicCodeDialog
          partner={partner}
          save={save}
          onSaved={onSaved}
          onClose={() => setEditing(false)}
        />
      )}
    </Card>
  );
}

/** The codes shown before: folded, so twenty of them do not stretch the card. */
function EarlierCodes({ codes, origin }: { codes: ReferralPublicCode[]; origin: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const list = useId();
  return (
    <div className="referral-earlier">
      <button
        type="button"
        className="referral-fold"
        aria-expanded={open}
        aria-controls={list}
        onClick={() => setOpen(current => !current)}
      >
        <span>
          {t('referralAlsoWork')} <span className="referral-muted">{codes.length}</span>
        </span>
        {icon(ChevronDown)}
      </button>
      <Collapse open={open}>
        <ul id={list} className="referral-old-codes">
          {codes.map(item => (
            <li key={item.code} data-off={!item.active || undefined}>
              <span className="referral-mono">{item.code}</span>
              <CameBy people={item.people} />
              {item.active ? (
                <CopyIcon
                  text={inviteLink(origin, item.code)}
                  label={t('referralCopyLinkOf', { code: item.code })}
                />
              ) : (
                <span className="referral-caption">{t('referralCodeOff')}</span>
              )}
            </li>
          ))}
        </ul>
      </Collapse>
    </div>
  );
}

function CameBy({ people }: { people: number }) {
  const { language, t } = useI18n();
  const n = numberText(language, people);
  return (
    <span className="referral-inline referral-caption referral-came">
      <span className="sr-only">{t('referralCame', { n })}</span>
      <span className="referral-inline" aria-hidden="true">
        {icon(Users)}
        {n}
      </span>
    </span>
  );
}

/** What a public code may be; the server decides what is taken or reserved. */
const PUBLIC_CODE = /^[A-Z0-9АБВГҐДЕЄЖЗИІЇЙКЛМНОПРСТУФХЦЧШЩЬЮЯ]{4,24}$/;
const plain = (code: string) => code.replace(/\s+/g, '').toUpperCase();

/**
 * Changing the public code. Every code a partner has shown goes on working, and there are twenty
 * for good, so how many are left stands beside the field before anything is saved.
 */
function PublicCodeDialog({
  partner,
  save,
  onSaved,
  onClose
}: {
  partner: ReferralPartner;
  save: typeof referralsApi.setPublicCode;
  onSaved: (codes: ReferralPublicCodes) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [code, setCode] = useState(partner.publicCode ?? '');
  const [busy, setBusy] = useState<string | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const limit = partner.publicLimit;
  const left = Math.max(0, limit - partner.publicCodes.length);
  const before = partner.publicCodes.filter(item => !item.current);

  const words = (failure: unknown) => {
    switch (failure instanceof ReferralRequestError ? failure.code : null) {
      case 'PUBLIC_CODE_TAKEN':
        return t('referralErrTaken');
      case 'PUBLIC_CODE_RESERVED':
        return t('referralErrReserved');
      case 'PUBLIC_CODES_LIMIT':
        return t('referralErrLimit', { limit });
      case 'PUBLIC_CODE_OFF':
        return t('referralErrOff');
      case 'INVALID_INPUT':
        return t('referralErrFormat');
      default:
        return t('referralSaveFailed');
    }
  };

  const change = async (next: string) => {
    if (busy !== null) return;
    if (next === partner.publicCode) return onClose();
    if (!PUBLIC_CODE.test(next)) {
      setWrong(t('referralErrFormat'));
      field.current?.focus();
      return;
    }
    setBusy(next);
    setWrong(null);
    try {
      onSaved(await save(next));
      onClose();
    } catch (failure) {
      setWrong(words(failure));
      setBusy(null);
      setTimeout(() => field.current?.focus());
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void change(plain(code));
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      busy={busy !== null}
      labelledBy={id}
      initialFocus="input"
      closeOnEscape={busy === null}
      closeOnBackdrop={busy === null && plain(code) === (partner.publicCode ?? '')}
      className="referral-dialog"
    >
      <form className="referral-form" noValidate onSubmit={submit}>
        <div className="referral-head">
          <h2 id={id}>{t('referralPublicCode')}</h2>
          <Pill color={left > 3 ? 'neutral' : 'warning'}>
            {t('referralCodesLeft', { n: left, limit })}
          </Pill>
        </div>
        <div>
          <FormField label={t('referralCode')} htmlFor={`${id}-code`}>
            <Input
              ref={field}
              id={`${id}-code`}
              size="lg"
              className="referral-mono referral-upper"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              disabled={busy !== null}
              invalid={wrong !== null}
              aria-describedby={wrong ? `${id}-wrong` : undefined}
              value={code}
              onFocus={event => event.target.select()}
              onChange={event => {
                setCode(event.target.value);
                setWrong(null);
              }}
            />
          </FormField>
          <ErrorLine id={`${id}-wrong`}>{wrong}</ErrorLine>
        </div>
        {before.length > 0 && (
          <div className="referral-block">
            <span className="referral-caption" id={`${id}-before`}>
              {t('referralEarlierCodes')}
            </span>
            <ul className="referral-old-codes" aria-labelledby={`${id}-before`}>
              {before.map(item => (
                <li key={item.code} data-off={!item.active || undefined}>
                  {item.active ? (
                    <button
                      type="button"
                      className="referral-again"
                      disabled={busy !== null}
                      aria-label={t('referralUseCode', { code: item.code })}
                      onClick={() => void change(item.code)}
                    >
                      <span className="referral-mono">{item.code}</span>
                      <CameBy people={item.people} />
                    </button>
                  ) : (
                    <>
                      <span className="referral-mono">{item.code}</span>
                      <CameBy people={item.people} />
                      <span className="referral-caption">{t('referralCodeOff')}</span>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="referral-acts">
          <Button
            size="lg"
            color="neutral"
            variant="outline"
            disabled={busy !== null}
            onClick={onClose}
          >
            {t('cancel')}
          </Button>
          <Button size="lg" color="primary" type="submit" loading={busy !== null}>
            {t('referralSave')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
