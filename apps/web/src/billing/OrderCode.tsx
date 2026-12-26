import { useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { CircleAlert, CircleCheck, X } from 'lucide-react';
import type { BillingRefusal } from '@video-compressor/shared';
import { analytics } from '../analytics/service';
import type { BillingClient, ReferralCheck } from '../api/billing';
import type { PromoErrorCode } from '../api/promo-redeem';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import { Button, Collapse, IconButton, Input } from '../components/ui/index';
import { useI18n, type TranslationKey } from '../i18n';
import {
  cleanReferralCode,
  clearPendingReferralCode,
  pendingFieldCode,
  pendingReferralCode,
  rememberReferralCode,
  takePromoFlash
} from '../lib/acquisition';
import { PROMO_FAILURE_COPY, PROMO_FAILURE_REASON } from '../lib/promo-copy';
import { useRedeemCode, type RedeemOutcome } from '../lib/use-redeem-code';
import { refusalKey } from './format';

/** What a code that was taken gives. */
export type OrderGift = Extract<ReferralCheck, { ok: true }>;

/** Why a code cannot be taken, and the closed word analytics knows it by. */
const REASONS: Partial<Record<BillingRefusal, string>> = {
  PROMO_NOT_FOUND: PROMO_FAILURE_REASON.PROMO_NOT_FOUND,
  PROMO_RATE_LIMITED: PROMO_FAILURE_REASON.PROMO_RATE_LIMITED,
  REFERRAL_SELF: PROMO_FAILURE_REASON.REFERRAL_SELF,
  REFERRAL_MUTUAL: PROMO_FAILURE_REASON.REFERRAL_MUTUAL,
  REFERRAL_ALREADY_BOUND: PROMO_FAILURE_REASON.REFERRAL_ALREADY_BOUND,
  REFERRAL_NOT_FIRST: 'referral-not-first'
};
/**
 * Not the program's to take, but not wrong either: a code with a plan in it, and any code until the
 * program is open. It is activated the way it was before the program.
 */
const ACTIVATED: BillingRefusal[] = ['CODE_IS_PLAN', 'REFERRAL_OFF'];
export const isCodeRefusal = (why: BillingRefusal) => why in REASONS || ACTIVATED.includes(why);

/** Refusals that say nothing about the code itself: it may be taken later. */
const LATER: (BillingRefusal | PromoErrorCode | 'FAILED')[] = [
  'PROMO_RATE_LIMITED',
  'CODE_AT_PAYMENT',
  'UNKNOWN',
  'FAILED'
];
/** Nobody has answered for the code yet: the next press sends it again. */
const UNANSWERED: TranslationKey[] = [refusalKey('UNKNOWN'), PROMO_FAILURE_COPY.FAILED];

export interface OrderCodeHandle {
  /**
   * The code this payment goes with. Null: without one — the field is empty, or the person has read
   * why their code is refused. False: the field or the new price has to be looked at first.
   */
  take: () => Promise<string | null | false>;
  /**
   * The payment was refused for the code: it is said here, with the code back in the field. True:
   * the code is bound without the payment, which goes on.
   */
  refuse: (why: BillingRefusal) => Promise<boolean>;
}

/** Said beside the field when the activation refuses. */
const activationWords = (why: string): TranslationKey =>
  why === 'PROMO_RATE_LIMITED'
    ? refusalKey(why)
    : // A friend's code, refused by the order already: the program is off, and nothing takes it.
      why === 'CODE_AT_PAYMENT'
      ? 'codeNotApplicable'
      : PROMO_FAILURE_COPY[why in PROMO_FAILURE_COPY ? (why as PromoErrorCode) : 'FAILED'];

/** What the sign-in left: its refusal with the code in the field, else the code of a link. */
function startingField(): { value: string; failure: TranslationKey | null } {
  const why = takePromoFlash('failed')?.failed;
  if (!why || why === 'CODE_AT_PAYMENT')
    return { value: pendingReferralCode() ?? '', failure: null };
  return { value: pendingFieldCode() ?? '', failure: activationWords(why) };
}

/** The code of whoever brought the payer (screen 5): it is taken with a plan's first payment. */
export function OrderCode({
  client,
  gift,
  gives,
  disabled,
  onGift,
  onPlan,
  ref
}: {
  client: Pick<BillingClient, 'checkCode'>;
  gift: OrderGift | null;
  /** What the code gives, in words. */
  gives: string;
  disabled: boolean;
  onGift: (gift: OrderGift | null) => void;
  /** A code turned a plan on: what this order is and costs is another now. */
  onPlan: () => void;
  ref?: Ref<OrderCodeHandle>;
}) {
  const { t } = useI18n();
  const redeem = useRedeemCode();
  const id = useId();
  const [start] = useState(startingField);
  const [value, setValue] = useState(start.value);
  const [failure, setFailure] = useState(start.failure);
  const [busy, setBusy] = useState(false);
  // What folds away keeps its words until it is gone.
  const said = useRef(failure);
  if (failure) said.current = failure;
  const given = useRef({ code: gift?.code ?? '', gives });
  if (gift) given.current = { code: gift.code, gives };

  /** Grows when the answer on its way is no longer about what is in the field. */
  const turn = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  const focus = useRef<'input' | '.billing-code-got button' | null>(null);
  useEffect(() => {
    if (!focus.current || disabled) return;
    box.current?.querySelector<HTMLElement>(focus.current)?.focus({ preventScroll: true });
    focus.current = null;
  });

  const forget = () => {
    turn.current += 1;
    setBusy(false);
    setFailure(null);
  };
  const backToField = () => {
    if (!gift) return;
    setValue(gift.code);
    onGift(null);
  };
  const refuse = (
    why: BillingRefusal | PromoErrorCode | 'FAILED',
    words = refusalKey(why as BillingRefusal),
    code = gift?.code ?? value
  ) => {
    forget();
    setFailure(words);
    focus.current = 'input';
    if (!LATER.includes(why) && pendingReferralCode() === cleanReferralCode(code))
      clearPendingReferralCode();
    backToField();
  };
  /** One activation at a time: the payment pressed meanwhile waits for its answer. */
  const activating = useRef<Promise<RedeemOutcome> | null>(null);
  const activate = async (code: string): Promise<RedeemOutcome> => {
    forget();
    backToField();
    setBusy(true);
    const mine = turn.current;
    const sent = redeem(code);
    activating.current = sent;
    const outcome = await sent;
    if (activating.current === sent) activating.current = null;
    if (outcome === 'plan') onPlan();
    if (mine !== turn.current) return outcome;
    if (typeof outcome === 'object')
      refuse(outcome.refused, activationWords(outcome.refused), code);
    else {
      forget();
      setValue('');
    }
    return outcome;
  };
  const answered = (why: BillingRefusal) =>
    analytics.track('promo_code_rejected', {
      action_identifier: REASONS[why] ?? PROMO_FAILURE_REASON.FAILED
    });

  const apply = async () => {
    if (busy || disabled) return;
    const code = cleanReferralCode(value);
    if (!code) {
      if (value.trim()) return refuse('PROMO_NOT_FOUND');
      return box.current?.querySelector('input')?.focus();
    }
    forget();
    setBusy(true);
    const mine = turn.current;
    const reply = await client
      .checkCode(code)
      .catch((): ReferralCheck => ({ ok: false, code: 'UNKNOWN' }));
    if (mine !== turn.current) return;
    if (!reply.ok) {
      if (ACTIVATED.includes(reply.code)) return void activate(code);
      answered(reply.code);
      return refuse(reply.code, undefined, code);
    }
    forget();
    // Another plan chosen on the way back starts with the same code.
    rememberReferralCode(reply.code);
    focus.current = '.billing-code-got button';
    onGift(reply);
  };

  useImperativeHandle(ref, () => ({
    take: async () => {
      if (activating.current) return (await activating.current) === 'bound' ? null : false;
      if (gift) return gift.code;
      if (!value.trim() || (failure && !UNANSWERED.includes(failure))) return null;
      const code = cleanReferralCode(value);
      if (!code) {
        refuse('PROMO_NOT_FOUND');
        return false;
      }
      // The payment itself asks about it now.
      forget();
      return code;
    },
    refuse: async why => {
      const code = cleanReferralCode(gift?.code ?? value);
      if (code && ACTIVATED.includes(why)) return (await activate(code)) === 'bound';
      answered(why);
      refuse(why);
      return false;
    }
  }));

  return (
    <div className="billing-code" ref={box}>
      <Collapse open={!gift}>
        <form
          className="billing-code-form"
          noValidate
          onSubmit={event => {
            event.preventDefault();
            void apply();
          }}
        >
          <label className="billing-quiet" htmlFor={`${id}code`}>
            {t('billingCode')}
          </label>
          <div className="billing-code-apply">
            <Input
              id={`${id}code`}
              size="lg"
              className="billing-code-input"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              value={value}
              disabled={disabled}
              invalid={failure !== null}
              aria-describedby={failure ? `${id}why` : undefined}
              onChange={event => {
                forget();
                setValue(event.target.value);
              }}
            />
            <Button
              type="submit"
              size="lg"
              color="neutral"
              variant="outline"
              loading={busy}
              disabled={disabled}
            >
              {t('promoCodeActivate')}
            </Button>
          </div>
          <Collapse open={failure !== null}>
            <p className="billing-code-why" id={`${id}why`} role="alert">
              <CircleAlert size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              {said.current && t(said.current)}
            </p>
          </Collapse>
        </form>
      </Collapse>
      <Collapse open={gift !== null}>
        <div className="billing-code-got" role="status">
          <CircleCheck size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          <span className="billing-code-gives">
            <strong>{given.current.code}</strong>
            {given.current.gives && <span className="billing-gain">{given.current.gives}</span>}
          </span>
          <IconButton
            label={t('billingCodeRemove')}
            title=""
            size="lg"
            variant="ghost"
            disabled={disabled}
            onClick={() => {
              forget();
              clearPendingReferralCode();
              setValue('');
              focus.current = 'input';
              onGift(null);
            }}
          >
            <X size={ICON_SIZE} strokeWidth={ICON_STROKE} />
          </IconButton>
        </div>
      </Collapse>
    </div>
  );
}
