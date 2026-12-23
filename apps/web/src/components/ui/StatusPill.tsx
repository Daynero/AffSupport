import { useLayoutEffect, useRef, type ReactNode, type Ref } from 'react';
import { LoaderCircle } from 'lucide-react';
import { BeforeChange } from '../../lib/before-change';
import { morphPills, rememberPills } from '../../lib/pill-morph';
import { ICON_SIZE, ICON_STROKE } from '../icons';
import { Button, type ButtonProps } from './Button';

/**
 * How loudly a pill speaks. `calm` is a fact at rest and carries no colour of its own: only its
 * mark may. `attention` waits for the person, `action` is one press from done, `error` went wrong.
 */
export type PillTone = 'calm' | 'attention' | 'action' | 'error';

export interface StatusPillProps extends Pick<
  ButtonProps,
  'aria-haspopup' | 'aria-expanded' | 'aria-controls' | 'className' | 'trailing'
> {
  tone?: PillTone;
  /** The mark before the words. `id` is its identity: another id is another mark. */
  mark: { id: string; node: ReactNode };
  /** What the pill says. Left out, it is only its mark. */
  children?: string;
  /** The whole fact, for a screen reader and the tooltip. */
  label: string;
  /** The tooltip, where it says more than `label`. */
  hint?: string;
  /** Drawn on the plate, behind the words and inside its outline. */
  underlay?: ReactNode;
  /** The words leave on a narrow bar: from which width down. */
  folds?: 'md' | 'lg';
  /** A fact with nothing behind it: looks the same, answers no press. */
  onClick?: () => void;
  ref?: Ref<HTMLButtonElement>;
  [data: `data-${string}`]: string | undefined;
}

/** The mark of a state at rest: the one dot, whose colour alone changes. */
export const pillDot = (light: 'on' | 'off' | 'wait'): StatusPillProps['mark'] => ({
  id: 'dot',
  node: <i className="ui-pill-dot" data-light={light} aria-hidden="true" />
});
/** The mark of work whose end is not known. */
export const pillSpinner: StatusPillProps['mark'] = {
  id: 'spin',
  node: (
    <LoaderCircle
      size={ICON_SIZE}
      strokeWidth={ICON_STROKE}
      className="ui-pill-spin"
      aria-hidden="true"
    />
  )
};

export interface PillPiece {
  /** Null for the space between two words. */
  key: string | null;
  text: string;
}

/**
 * The words cut into parts that keep their identity from one face to the next: a word is itself,
 * a digit is itself in its place counted from the right, so 99 → 100 rolls and «Soty» stays.
 */
export function pillPieces(text: string): PillPiece[] {
  const seen = new Map<string, number>();
  return text.split(/(\s+)/).flatMap((part): PillPiece[] => {
    if (!part) return [];
    if (!part.trim()) return [{ key: null, text: part }];
    if (/^\d/.test(part))
      return [...part].map((char, index) => ({
        key: `${part.includes('.') ? 'v' : 'n'}${part.length - index}:${char}`,
        text: char
      }));
    const nth = seen.get(part) ?? 0;
    seen.set(part, nth + 1);
    return [{ key: `${part}:${nth}`, text: part }];
  });
}

/**
 * The header's one control: a mark, a few words, one height, one shape (docs/DESIGN.md).
 *
 * It never swaps for another element when what it says changes: the same plate flows into the
 * new width, tone and words (`lib/pill-morph.ts`), and so do its neighbours in the nearest
 * `[data-pill-row]`.
 */
export function StatusPill({
  tone = 'calm',
  mark,
  children,
  label,
  hint = label,
  underlay,
  folds,
  className,
  onClick,
  ref,
  ...props
}: StatusPillProps) {
  const anchor = useRef<HTMLSpanElement>(null);
  const face = `${mark.id}|${children ?? ''}`;
  const row = () => anchor.current?.closest('[data-pill-row]');
  useLayoutEffect(() => morphPills(row()), [face]);
  // A fact with nothing behind it keeps its hint and the keyboard's place, which `disabled`
  // takes away; React Aria carries no `aria-disabled` of ours to the element.
  const still = !onClick;
  useLayoutEffect(() => {
    const pill = anchor.current?.closest('[data-pill]');
    if (still) pill?.setAttribute('aria-disabled', 'true');
    else pill?.removeAttribute('aria-disabled');
  }, [still]);
  return (
    <>
      <BeforeChange of={face} run={() => rememberPills(row())} />
      <Button
        {...props}
        ref={ref}
        color="neutral"
        variant="ghost"
        className={className ? `ui-pill ${className}` : 'ui-pill'}
        data-pill=""
        data-tone={tone}
        data-folds={folds}
        data-still={still ? '' : undefined}
        aria-label={label}
        title={hint}
        onClick={onClick}
        leading={
          <>
            <span ref={anchor} className="ui-pill-plate" data-pill-plate="">
              {underlay}
            </span>
            <span className="ui-pill-mark" data-piece={`mark:${mark.id}`}>
              {mark.node}
            </span>
          </>
        }
      >
        {children &&
          pillPieces(children).map(({ key, text }, index) =>
            key === null ? (
              text
            ) : (
              <span key={`${index}:${key}`} className="ui-pill-piece" data-piece={key}>
                {text}
              </span>
            )
          )}
      </Button>
    </>
  );
}
