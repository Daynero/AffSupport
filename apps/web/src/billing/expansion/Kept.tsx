import { useEffect, useState, type ReactNode } from 'react';
import { Collapse } from '../../components/ui/index';

/**
 * A fold that keeps what it last showed while it closes: a card does not empty on its way out. Two
 * of them, one closing as the other opens, put one text in the place of another without a jump.
 */
export function Kept<T>({
  value,
  children
}: {
  /** Null closes it. */
  value: T | null;
  children: (value: T) => ReactNode;
}) {
  const [last, setLast] = useState(value);
  useEffect(() => {
    if (value !== null) setLast(value);
  }, [value]);
  const shown = value ?? last;
  return <Collapse open={value !== null}>{shown !== null && children(shown)}</Collapse>;
}
