import { useEffect, useRef, useState } from 'react';
import { prefersReducedMotion } from '../lib/navigation';

const DURATION_MS = 340;

/**
 * A number that runs to its new value instead of jumping. Whole at both ends: what is shown at
 * rest is the value itself. A screen reader hears the final one only.
 */
export function Tween({
  value,
  format,
  className
}: {
  value: number;
  format: (value: number) => string;
  className?: string;
}) {
  const [shown, setShown] = useState(value);
  const at = useRef(value);
  useEffect(() => {
    const from = at.current;
    if (from === value) return;
    if (prefersReducedMotion() || typeof requestAnimationFrame !== 'function') {
      at.current = value;
      setShown(value);
      return;
    }
    const start = performance.now();
    let frame = 0;
    // One clock at both ends: a frame's own stamp may count from another zero.
    const step = () => {
      const part = Math.min(1, Math.max(0, (performance.now() - start) / DURATION_MS));
      at.current = part === 1 ? value : Math.round(from + (value - from) * (1 - (1 - part) ** 3));
      setShown(at.current);
      if (part < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return (
    <span className={className}>
      <span aria-hidden="true">{format(shown)}</span>
      <span className="sr-only">{format(value)}</span>
    </span>
  );
}
