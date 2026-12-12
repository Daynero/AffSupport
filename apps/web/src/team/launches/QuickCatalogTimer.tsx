import { Timer } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useI18n } from '../../i18n';

/** «2:08», or «1:02:08» past an hour. */
export function formatBatchDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, '0');
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}`
    : `${minutes}:${seconds}`;
}

/** How long a finished batch took; null while it works or when the server does not say. */
export function batchDurationMs(
  createdAt: string | undefined,
  finishedAt: string | null | undefined
): number | null {
  if (!createdAt || !finishedAt) return null;
  const ms = Date.parse(finishedAt) - Date.parse(createdAt);
  return Number.isFinite(ms) ? Math.max(0, ms) : null;
}

/**
 * How long a quick catalog batch has been making, counting up while it works, then how long it
 * took (owner, 2026-12-05: «щоб всім було видно за скільки створюються»). Both come from the
 * server's clock, so everyone who opens the batch sees the same numbers.
 */
export function QuickCatalogTimer({
  createdAt,
  finishedAt
}: {
  createdAt: string | undefined;
  finishedAt: string | null | undefined;
}) {
  const { t } = useI18n();
  const done = batchDurationMs(createdAt, finishedAt);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!createdAt || done !== null) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [createdAt, done]);
  if (!createdAt) return null;
  const started = Date.parse(createdAt);
  if (!Number.isFinite(started)) return null;
  return (
    <span className="quick-catalog-timer" role="timer" aria-live="off">
      <Timer size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      {done !== null
        ? t('quickCatalogTimerDone', { time: formatBatchDuration(done) })
        : formatBatchDuration(now - started)}
    </span>
  );
}
