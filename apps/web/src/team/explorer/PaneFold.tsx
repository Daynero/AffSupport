import { useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { Button } from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';

/**
 * One thing a file has — its note, its league, its transcript — as a line of the card: what it is
 * and, in short, what is in it. The whole of it opens under the line. Kept open while the card
 * goes from file to file, so a row of files is read by the same thing.
 */
export function PaneFold({
  icon,
  title,
  summary,
  folds = true,
  startsOpen = false,
  children
}: {
  icon?: ReactNode;
  title: string;
  /** What is in it, in a few words; it gives way before the title does. */
  summary?: ReactNode;
  /** Without it there is no line: what is inside is short enough to stand by itself. */
  folds?: boolean;
  /** Open until the person says otherwise: something inside waits for them. */
  startsOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState<boolean | null>(null);
  const shown = !folds || (open ?? startsOpen);
  return (
    <div className="team-explorer-pane-fold">
      {folds && (
        <Button
          size="sm"
          variant="ghost"
          color="neutral"
          className="team-explorer-pane-fold-line"
          aria-expanded={shown}
          leading={icon}
          trailing={<ChevronDown size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
          onClick={() => setOpen(shown ? (startsOpen ? false : null) : true)}
        >
          <span className="team-explorer-pane-fold-title">{title}</span>
          {summary && <span className="team-explorer-pane-fold-summary">{summary}</span>}
        </Button>
      )}
      {shown && <div className="team-explorer-pane-fold-body">{children}</div>}
    </div>
  );
}

/** The room of a line whose file is still being asked about, so the lines under it stay put. */
export function PaneFoldWait({ className = '' }: { className?: string }) {
  return <div className={`team-explorer-pane-fold-wait ${className}`} aria-hidden="true" />;
}
