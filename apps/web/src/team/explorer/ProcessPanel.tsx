import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { Button, Collapse, IconButton, Progress } from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useI18n } from '../../i18n';

/**
 * One place where long local work reports itself.
 *
 * Transcription, compression and a re-stitched download are different jobs with the same
 * shape: a name, a file, a bar, and a way out. They had drifted into separate treatments, and
 * the one that existed sat on top of the file details on a small screen — so watching the
 * progress meant losing the thing being worked on.
 *
 * Two decisions carry the design:
 *
 * - **It collapses to a strip.** Collapsed it keeps the process name and progress.
 *   Receipt-backed surfaces may additionally supply a hide action; hiding the surface
 *   must not cancel, retry or acknowledge the underlying operation.
 * - **The step is named, not only counted.** "Transferring", "recognising", "saving" answer
 *   "is it stuck?" in a way a percentage never does, which is the question a bar that moves
 *   slowly always provokes.
 */
export interface ProcessPanelAction {
  label: string;
  run: () => void;
  /** The one that abandons the work; rendered apart from the rest. */
  destructive?: boolean;
}

export function ProcessPanel({
  title,
  detail,
  phase,
  progress,
  active,
  aside,
  actions,
  onDismiss,
  dismissLabel,
  children
}: {
  /** The process, in one or two words. Shown collapsed as well. */
  title: string;
  /** What it is working on right now — a file name, or a count. */
  detail?: string | null;
  /** The step it is on, in words. */
  phase?: string | null;
  progress: number;
  /** False while held, so the bar stops animating and says so. */
  active: boolean;
  /** The way out of what `phase` says, beside it. */
  aside?: ReactNode;
  actions: ProcessPanelAction[];
  onDismiss?: () => void;
  dismissLabel?: string;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const [collapsed, setCollapsed] = useState(false);

  // Folding away needs the words it folds: the last ones stay until it has closed.
  const said = useRef<{ phase?: string | null; aside?: ReactNode }>({});
  if (phase) said.current = { phase, aside };

  // A new process opens the panel again: a strip left over from the last one would hide the
  // start of this one.
  useEffect(() => setCollapsed(false), [title]);

  return (
    <aside
      className={`team-process-panel ${collapsed ? 'is-collapsed' : ''}`.trim()}
      aria-live="polite"
    >
      <div className="team-process-panel-head">
        <strong className="team-process-panel-title">{title}</strong>
        <IconButton
          className="team-process-panel-toggle"
          size="sm"
          label={t(collapsed ? 'teamProcessExpand' : 'teamProcessCollapse')}
          aria-expanded={!collapsed}
          onClick={() => setCollapsed(current => !current)}
        >
          {collapsed ? (
            <ChevronUp size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          ) : (
            <ChevronDown size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          )}
        </IconButton>
        {onDismiss && (
          <IconButton size="sm" label={dismissLabel ?? t('teamOperationClose')} onClick={onDismiss}>
            <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
        )}
      </div>

      {/* Kept mounted while collapsed so the bar is the one thing a strip still
          shows. Held work goes grey: a honey bar that is not moving reads as
          stuck, and this one is waiting on purpose. */}
      <Progress value={progress} label={title} size="sm" color={active ? 'primary' : 'neutral'} />

      {!collapsed && (
        <>
          {/* One block: a folded step must not leave the panel's gap behind. */}
          <div className="team-process-panel-now">
            {detail && <p className="team-process-panel-detail">{detail}</p>}
            <Collapse open={Boolean(phase)}>
              <div className="team-process-panel-step">
                <p className="team-process-panel-phase">{said.current.phase}</p>
                {said.current.aside}
              </div>
            </Collapse>
          </div>
          {children}
          <div className="team-process-panel-actions">
            {actions
              .filter(action => !action.destructive)
              .map(action => (
                <Button key={action.label} color="neutral" variant="ghost" onClick={action.run}>
                  {action.label}
                </Button>
              ))}
            {/* The one that abandons the work says so in its colour as well. */}
            {actions
              .filter(action => action.destructive)
              .map(action => (
                <Button
                  key={action.label}
                  color="error"
                  variant="ghost"
                  className="team-process-panel-stop"
                  onClick={action.run}
                >
                  {action.label}
                </Button>
              ))}
          </div>
        </>
      )}
    </aside>
  );
}
