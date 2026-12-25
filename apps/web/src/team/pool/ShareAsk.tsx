import '../../styles/space-share.lazy.css';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { X } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useOptionalToasts } from '../../components/toast';
import { Button, IconButton } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { teamErrorMessageFor } from '../errors';
import type { useTeamPool } from './useTeamPool';

export type TeamPoolAct = ReturnType<typeof useTeamPool>['act'];

/** What one press asks for on top of the share, GB. */
const STEPS = [10, 20, 50] as const;

type Step = 'ask' | 'pick' | 'asked';

/**
 * «Попросити ще», how much, «Попрошено 20 ГБ»: three steps in one place, crossing into each other.
 * What is asked is the server's word (`wants`); a press shows at once and goes back on a refusal.
 */
export function ShareAsk({
  teamId,
  wants: asked,
  act,
  gb,
  seat = false,
  primary = false,
  size = 'sm',
  className
}: {
  teamId: string;
  wants: number;
  act: TeamPoolAct;
  /** The shortage already counted: one press asks for exactly this. */
  gb?: number;
  /** A helper's place is asked for, one at a time, not gigabytes. */
  seat?: boolean;
  /** The one thing left to do here. */
  primary?: boolean;
  size?: 'sm' | 'md';
  className?: string;
}) {
  const { t } = useI18n();
  const toasts = useOptionalToasts();
  const [picking, setPicking] = useState(false);
  const [pending, setPending] = useState<number | null>(null);
  const turn = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  const follow = useRef(false);

  const wants = pending ?? asked;
  const exactly = seat ? 1 : gb;
  // Asked for less than is needed now: the larger number can still be asked for.
  const step: Step = wants > 0 && wants >= (exactly ?? 0) ? 'asked' : picking ? 'pick' : 'ask';
  // The words stay while their step fades away.
  const [told, setTold] = useState(wants);
  if (wants > 0 && wants !== told) setTold(wants);

  // The pressed button has just left: the keyboard goes on from what took its place.
  useEffect(() => {
    if (!follow.current) return;
    follow.current = false;
    root.current?.querySelector<HTMLElement>(`[data-step='${step}'] button`)?.focus();
  }, [step]);

  const go = (next: () => void) => {
    follow.current = true;
    next();
  };
  const ask = async (amount: number) => {
    const mine = ++turn.current;
    setPicking(false);
    setPending(amount);
    try {
      await act(api => api.ask(teamId, seat ? 'seats' : 'storage', amount));
    } catch (cause) {
      toasts?.push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
    } finally {
      if (mine === turn.current) setPending(null);
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || step !== 'pick') return;
    // Closes the choice, not the window around it.
    event.stopPropagation();
    go(() => setPicking(false));
  };
  const shown = (of: Step) => ({
    'data-step': of,
    className: `share-ask-step${step === of ? ' is-on' : ''}`,
    inert: step !== of
  });

  return (
    <div
      ref={root}
      className={`share-ask${className ? ` ${className}` : ''}`}
      onKeyDown={onKeyDown}
    >
      <div {...shown('ask')}>
        <Button
          size={size}
          variant={primary ? 'primary' : 'secondary'}
          onClick={() => go(() => (exactly ? void ask(exactly) : setPicking(true)))}
        >
          {seat ? t('shareAskSeat') : gb ? t('shareAskGb', { count: gb }) : t('shareAsk')}
        </Button>
      </div>
      {!exactly && (
        <div {...shown('pick')} role="group" aria-label={t('shareAskPick')}>
          {STEPS.map(amount => (
            <Button
              key={amount}
              size={size}
              variant="secondary"
              onClick={() => go(() => void ask(amount))}
            >
              {t('shareAskAdd', { count: amount })}
            </Button>
          ))}
          <IconButton
            size={size}
            label={t('teamClose')}
            onClick={() => go(() => setPicking(false))}
          >
            <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
        </div>
      )}
      <div {...shown('asked')}>
        <span className="share-ask-told" role="status">
          {told > 0 && (seat ? t('shareAskedSeat') : t('shareAsked', { count: told }))}
        </span>
        <Button size={size} variant="secondary" onClick={() => go(() => void ask(0))}>
          {t('cancel')}
        </Button>
      </div>
    </div>
  );
}
