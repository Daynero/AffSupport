import {
  AlertTriangle,
  Broom,
  Check,
  CircleAlert,
  CircleCheck,
  Files,
  Loader,
  Trash2,
  type LucideIcon
} from 'lucide-react';
import { useRef, type ReactNode } from 'react';
import { useI18n } from '../i18n';
import { MoveAside } from '../tools/FileList';
import { Button, Checkbox, IconButton, Progress, useCompactToolbar } from './ui/index';
import '../styles/tool-bench.lazy.css';

export interface BatchAction {
  label: string;
  icon: ReactNode;
  run: () => void;
  disabled?: boolean;
  loading?: boolean;
}

export interface BatchBarProps {
  /** What the bar is about, for a screen reader. */
  label: string;
  connected: boolean;
  /** Every row that can be picked, and the picked ones. */
  ids: readonly string[];
  selected: ReadonlySet<string>;
  onSelected: (next: Set<string>) => void;
  /** «8 файлів»: the total with its word, in the tool's own noun. */
  total: { count: number; phrase: string };
  counts: { active: number; completed: number; failed: number };
  /** The one yellow button: whatever the queue needs next. */
  primary: BatchAction | null;
  secondary?: BatchAction | null;
  /** Given while there is something to stop. */
  stop?: BatchAction | null;
  extra?: ReactNode;
  remove: { disabled: boolean; run: () => void };
  clear: { label?: string; disabled: boolean; run: () => void };
  /** While something runs: how much of this run is over, not of the whole list; null when unknown. */
  progress?: { value: number | null; paused: boolean; done: number; total: number } | null;
  /** «175 МБ → 52 МБ» and the share saved, where the tool makes files smaller. */
  saved?: { sizes: string; percent: number } | null;
}

/** The word folds away on a narrow bar; the icon stays, so a count is never a bare digit. */
function Count({
  icon: Icon,
  tone,
  count,
  phrase
}: {
  icon: LucideIcon;
  tone?: string;
  count: number;
  phrase: string;
}) {
  return (
    <span className={`batch-chip ${tone ?? ''}`.trim()} title={phrase}>
      <span className="chip-icon">
        <Icon size={12} strokeWidth={2} aria-hidden="true" />
      </span>
      <b>{count}</b>
      <span className="chip-word"> {phrase.replace(String(count), '').trim()}</span>
    </span>
  );
}

function Act({
  action,
  color,
  variant
}: {
  action: BatchAction;
  color: 'primary' | 'neutral' | 'error';
  variant: 'solid' | 'outline' | 'soft';
}) {
  return (
    <Button
      className={color === 'primary' ? 'batch-primary' : undefined}
      color={color}
      variant={variant}
      disabled={action.disabled}
      loading={action.loading}
      title={action.label}
      aria-label={action.label}
      onClick={action.run}
    >
      {action.icon}
      <span className="action-label">{action.label}</span>
    </Button>
  );
}

/**
 * The queue in one line, the same in every tool: what is picked, how it stands, the one thing
 * to do next — and under it the progress of the run or what it came to.
 *
 * Not a live region: a summary re-read on every tick would talk over everything else.
 */
export function BatchBar({
  label,
  connected,
  ids,
  selected,
  onSelected,
  total,
  counts,
  primary,
  secondary,
  stop,
  extra,
  remove,
  clear,
  progress,
  saved
}: BatchBarProps) {
  const { t } = useI18n();
  const { ref, compactActions, compactChips } = useCompactToolbar();
  const all = ids.length > 0 && ids.every(id => selected.has(id));
  const settled = counts.completed + counts.failed;
  const bar = useRef<HTMLElement>(null);
  return (
    <section ref={bar} className="batch-toolbar" aria-label={label}>
      <MoveAside
        of={`${Object.values(counts).map(Math.sign).join('')}${progress ? 'run' : ''}${primary?.label ?? ''}`}
        inside={bar}
      />
      <div
        ref={ref}
        className={`batch-toolbar-row ${compactActions ? 'is-compact' : ''} ${
          compactChips ? 'is-compact-chips' : ''
        }`.trim()}
      >
        <div className="selection-actions">
          <Checkbox
            className="select-all-box"
            checked={all}
            indeterminate={!all && selected.size > 0}
            disabled={!connected || ids.length === 0}
            onChange={next => onSelected(next ? new Set(ids) : new Set())}
            label={<strong>{t('selectAll')}</strong>}
          />
        </div>
        <div className="batch-chips">
          <Count icon={Files} count={total.count} phrase={total.phrase} />
          {counts.active > 0 && (
            <Count
              icon={Loader}
              tone="is-processing"
              count={counts.active}
              phrase={t('batchActive', { count: counts.active })}
            />
          )}
          {counts.completed > 0 && (
            <Count
              icon={Check}
              tone="is-done"
              count={counts.completed}
              phrase={t('batchReady', { count: counts.completed })}
            />
          )}
          {counts.failed > 0 && (
            <Count
              icon={AlertTriangle}
              tone="is-failed"
              count={counts.failed}
              phrase={t('batchFailed', { count: counts.failed })}
            />
          )}
        </div>
        <div className="primary-actions">
          {extra}
          {secondary && <Act action={secondary} color="neutral" variant="outline" />}
          {primary && <Act action={primary} color="primary" variant="solid" />}
          {stop && <Act action={stop} color="error" variant="soft" />}
          <IconButton
            color="error"
            label={t('removeSelected')}
            disabled={!connected || remove.disabled}
            onClick={remove.run}
          >
            <Trash2 size={18} strokeWidth={1.75} aria-hidden="true" />
          </IconButton>
          <IconButton
            label={clear.label ?? t('clearFinished')}
            disabled={!connected || clear.disabled}
            onClick={clear.run}
          >
            <Broom size={18} strokeWidth={1.75} aria-hidden="true" />
          </IconButton>
        </div>
      </div>
      {progress ? (
        <div key="run" className="batch-run">
          <span>{t('batchOf', { done: progress.done, total: progress.total })}</span>
          <Progress
            value={progress.value ?? undefined}
            label={t('overallProgress')}
            color={progress.paused || !connected ? 'neutral' : 'primary'}
          />
          <span>
            {progress.paused
              ? t('jobPaused')
              : progress.value !== null && `${Math.round(progress.value)} %`}
          </span>
        </div>
      ) : settled > 0 && counts.active === 0 ? (
        <div
          key="outcome"
          className={`batch-outcome ${counts.failed > 0 ? 'is-failed' : ''}`.trim()}
        >
          {counts.failed > 0 ? (
            <CircleAlert aria-hidden="true" />
          ) : (
            <CircleCheck aria-hidden="true" />
          )}
          <span>{t('batchDone', { done: counts.completed, total: total.count })}</span>
          {saved && counts.completed > 0 && (
            <>
              <span className="batch-outcome-note">{saved.sizes}</span>
              {saved.percent > 0 && <em>{t('batchSaved', { percent: saved.percent })}</em>}
            </>
          )}
          {counts.failed > 0 && (
            <span className="batch-outcome-note">{t('batchFailed', { count: counts.failed })}</span>
          )}
        </div>
      ) : null}
    </section>
  );
}
