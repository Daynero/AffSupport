import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject
} from 'react';
import { Check, CircleAlert, Copy, type LucideIcon } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import { useToasts } from '../components/toast';
import { Button, Chip, Collapse, IconButton, Progress } from '../components/ui/index';
import type { UiColor } from '../components/ui/types';
import { useI18n } from '../i18n';
import { leaveCopy } from '../lib/auto-crossfade';
import { BeforeChange } from '../lib/before-change';
import { milliseconds, moveFromPlaces, rememberPlaces, still, token } from '../lib/layout-move';

export const icon = (Icon: LucideIcon) => (
  <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
);

export function Pill({
  color = 'neutral',
  leading,
  children
}: {
  color?: Extract<UiColor, 'neutral' | 'success' | 'warning' | 'error'>;
  leading?: LucideIcon;
  children: ReactNode;
}) {
  return (
    <Chip color={color} className="referral-pill" leading={leading && icon(leading)}>
      {children}
    </Chip>
  );
}

/** A share of something, 0–1. Whatever it stands beside says the numbers. */
export function Meter({
  value,
  color = 'primary'
}: {
  value: number;
  color?: Extract<UiColor, 'primary' | 'success' | 'warning'>;
}) {
  return <Progress className="referral-meter" decorative color={color} value={value * 100} />;
}

/** Two labels in one place: the first dissolves, the second comes up. */
export function Two({ on, first, second }: { on: boolean; first: ReactNode; second: ReactNode }) {
  return (
    <span className="referral-two" data-on={on || undefined}>
      <span>{first}</span>
      <span aria-hidden="true">{second}</span>
    </span>
  );
}

const COPIED_MS = 1_800;

function useCopy(text: string) {
  const { t } = useI18n();
  const { push } = useToasts();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      push({ tone: 'error', text: t('referralCopyFailed') });
      return;
    }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), COPIED_MS);
  };
  return { copied, copy };
}

export function CopyButton({
  text,
  label,
  done,
  leading = Copy,
  main = false,
  block = false,
  className
}: {
  text: string;
  label: string;
  /** What stands in the label's place once it is copied. */
  done?: string;
  leading?: LucideIcon;
  main?: boolean;
  block?: boolean;
  className?: string;
}) {
  const { t } = useI18n();
  const { copied, copy } = useCopy(text);
  const said = done ?? t('referralCopied');
  return (
    <>
      <Button
        size="lg"
        color={main ? 'primary' : 'neutral'}
        variant={main ? 'solid' : 'outline'}
        block={block}
        className={className}
        onClick={() => void copy()}
      >
        <Two
          on={copied}
          first={
            <>
              {icon(leading)}
              {label}
            </>
          }
          second={
            <>
              {icon(Check)}
              {said}
            </>
          }
        />
      </Button>
      <span className="sr-only" role="status">
        {copied ? said : ''}
      </span>
    </>
  );
}

export function CopyIcon({ text, label }: { text: string; label: string }) {
  const { t } = useI18n();
  const { copied, copy } = useCopy(text);
  return (
    <>
      <IconButton
        size="lg"
        label={label}
        title=""
        color={copied ? 'success' : 'neutral'}
        className="referral-icon"
        onClick={() => void copy()}
      >
        <Two on={copied} first={icon(Copy)} second={icon(Check)} />
      </IconButton>
      <span className="sr-only" role="status">
        {copied ? t('referralCopied') : ''}
      </span>
    </>
  );
}

/** Opens under what it is about; the words stay while it folds away. */
export function ErrorLine({ id, children }: { id?: string; children: string | null }) {
  const [said, setSaid] = useState(children);
  if (children !== null && children !== said) setSaid(children);
  return (
    <Collapse open={children !== null}>
      <p className="referral-error" id={id} role="alert">
        {icon(CircleAlert)}
        {children ?? said}
      </p>
    </Collapse>
  );
}

/** A box that shows one state at a time: the old one dissolves and the box takes its new height. */
export function Swap({ id, children }: { id: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const was = useRef<number | null>(null);
  const hold = () => {
    const shown = box.current?.querySelector<HTMLElement>(':scope > [data-state]');
    was.current = box.current?.getBoundingClientRect().height ?? null;
    leaveCopy(shown, 'referral-leaving');
  };
  useLayoutEffect(() => {
    const node = box.current;
    const from = was.current;
    was.current = null;
    if (!node || from === null || still()) return;
    const timing = {
      duration: milliseconds(token('--motion-slow'), 300),
      easing: token('--ease-tab') || 'ease-out'
    };
    node.querySelector<HTMLElement>(`:scope > [data-state='${id}']`)?.animate(
      [
        { opacity: 0, transform: 'translateY(6px)' },
        { opacity: 1, transform: 'none' }
      ],
      timing
    );
    const to = node.getBoundingClientRect().height;
    if (Math.abs(to - from) > 1)
      node.animate(
        [
          { height: `${from}px`, overflow: 'clip' },
          { height: `${to}px`, overflow: 'clip' }
        ],
        timing
      );
  }, [id]);
  return (
    <div className="referral-swap" ref={box}>
      <BeforeChange of={id} run={hold} />
      <div className="referral-state" data-state={id} key={id}>
        {children}
      </div>
    </div>
  );
}

const MOVERS =
  '.referral-page > section, .referral-page > div, .referral-code-tile, .referral-person, .referral-invite';

/** When a list gets longer, what it pushes away travels to its new place. */
export function MakeRoom({ of, inside }: { of: unknown; inside: RefObject<HTMLElement | null> }) {
  useLayoutEffect(() => {
    moveFromPlaces(pageOf(inside));
  }, [of, inside]);
  return <BeforeChange of={of} run={() => rememberPlaces(pageOf(inside), MOVERS)} />;
}

const pageOf = (inside: RefObject<HTMLElement | null>) =>
  inside.current?.closest<HTMLElement>('.referral-page');
