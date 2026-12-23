import { useLayoutEffect, useRef, type ReactNode } from 'react';

const ARRIVE = 300;

/**
 * What was fetched late fades into the place kept for it. Animated from here and not by a style
 * rule: the stages copy their picture when it leaves, and a copy would play the rule again.
 */
export function Arrive({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (typeof box.current?.animate === 'function')
      box.current.animate([{ opacity: 0 }, { opacity: 1 }], ARRIVE);
  }, []);
  return (
    <div ref={box} className="home-arrive">
      {children}
    </div>
  );
}

/** A demo that would not load leaves its stage empty; the page around it still works. */
export const orNothing = () => ({ default: (): ReactNode => null });
