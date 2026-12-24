import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Collapse } from '../../components/ui/index';

/** Longer than the fold of `Collapse` takes, so what is folding is never cut off. */
const FOLDED_MS = 300;

/**
 * A message that comes and goes without a jump: it unfolds in its place, and while it folds away
 * it still says what it said, though its reason is gone already.
 */
export function CatalogFold({
  open,
  className,
  children
}: {
  open: boolean;
  className?: string;
  children: ReactNode;
}) {
  const said = useRef<ReactNode>(null);
  if (open) said.current = children;
  const [folded, setFolded] = useState(!open);
  useEffect(() => {
    if (open) return setFolded(false);
    const timer = window.setTimeout(() => setFolded(true), FOLDED_MS);
    return () => window.clearTimeout(timer);
  }, [open]);
  return (
    <Collapse open={open} className={className}>
      {open || !folded ? said.current : null}
    </Collapse>
  );
}
