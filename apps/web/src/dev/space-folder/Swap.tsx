import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

/**
 * One small thing that turns into another in the same place: a cloud into a tick, a status into
 * the next status. The old one fades over the new one, and nothing around them moves.
 */
export function Swap({
  value,
  children,
  className = ''
}: {
  /** Names what is shown: the same name is the same thing, whatever its numbers. */
  value: string;
  children: ReactNode;
  className?: string;
}) {
  const last = useRef({ value, node: children });
  const [gone, setGone] = useState<{ value: string; node: ReactNode } | null>(null);
  useLayoutEffect(() => {
    if (last.current.value !== value) setGone(last.current);
    last.current = { value, node: children };
  });
  return (
    <span className={`sf-swap ${className}`}>
      {gone && gone.value !== value && (
        <span
          key={`${gone.value} left`}
          className="sf-swap-out"
          aria-hidden="true"
          onAnimationEnd={event => {
            if (event.target === event.currentTarget) setGone(null);
          }}
        >
          {gone.node}
        </span>
      )}
      <span key={value} className="sf-swap-in">
        {children}
      </span>
    </span>
  );
}
