import { useCallback } from 'react';
import { analytics } from '../analytics/service';
import { useOptionalToasts } from '../components/toast';
import { useI18n, type TranslationKey } from '../i18n';

export type NotFoundKind = 'file' | 'folder' | 'task' | 'launch' | 'studio_project' | 'account';

const KEYS: Record<NotFoundKind, TranslationKey> = {
  file: 'teamNotFoundFile',
  folder: 'teamNotFoundFolder',
  task: 'teamNotFoundTask',
  launch: 'teamNotFoundLaunch',
  studio_project: 'teamNotFoundStudioProject',
  account: 'teamNotFoundAccount'
};

const MAX_SHOWN = 20;
const shown = new Set<string>();

/** One warning for a link to a thing that is gone; the same kind at the same address says it once. */
export function useNotFoundNotice(): (kind: NotFoundKind) => void {
  const toasts = useOptionalToasts();
  const { t } = useI18n();
  const push = toasts?.push;
  return useCallback(
    (kind: NotFoundKind) => {
      if (!push) return;
      const key = `${kind}|${window.location.pathname}${window.location.search}`;
      if (shown.has(key)) return;
      shown.add(key);
      if (shown.size > MAX_SHOWN) shown.delete(shown.values().next().value as string);
      push({ tone: 'warning', text: t(KEYS[kind]) });
      try {
        analytics.track('team_not_found', { source_kind: kind });
      } catch {
        /* Telemetry is never what tells the person. */
      }
    },
    [push, t]
  );
}

/** For tests: forget what was shown. */
export function resetNotFoundNotice(): void {
  shown.clear();
}
