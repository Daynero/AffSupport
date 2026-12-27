import { useEffect, useState } from 'react';
import { analytics } from '../analytics/service';
import { useOptionalAuth } from '../auth/AuthContext';
import { Alert, Switch } from '../components/ui';
import { useI18n } from '../i18n';
import { setKnowledgeGuidesEnabled } from './knowledge-marks';
import { ensureKnowledgeLoaded, useKnowledgeSnapshot } from './knowledge-store';

/**
 * 094 — «Відеопідказки», on or off for the account (every computer). Off, no pin is drawn
 * anywhere; the atlas stays where it is. The page needs the answer now, so it reads the
 * state at once if the idle read has not happened yet — still the one read of the session.
 */
export function KnowledgeGuidesSwitch({
  className,
  'aria-labelledby': labelledBy
}: {
  className?: string;
  /** A row that says the name itself (the account page): the switch carries no label of its own. */
  'aria-labelledby'?: string;
}) {
  const { t } = useI18n();
  const auth = useOptionalAuth();
  const snapshot = useKnowledgeSnapshot();
  const [failed, setFailed] = useState(false);
  const userId = auth?.user?.id ?? null;

  useEffect(() => {
    if (userId) ensureKnowledgeLoaded(userId, { immediate: true });
  }, [userId]);

  return (
    <>
      <Switch
        className={className}
        size="sm"
        checked={snapshot.enabled}
        disabled={snapshot.status !== 'ready'}
        {...(labelledBy
          ? { 'aria-labelledby': labelledBy }
          : { label: t('knowledgeGuidesSwitch') })}
        aria-describedby={failed ? 'knowledge-guides-failed' : undefined}
        onChange={next => {
          setFailed(false);
          analytics.track('knowledge_guides_toggled', { success: next });
          setKnowledgeGuidesEnabled(next).catch(() => setFailed(true));
        }}
      />
      {failed && (
        <Alert color="error" live="alert" id="knowledge-guides-failed">
          {t('knowledgeGuidesSaveFailed')}
        </Alert>
      )}
    </>
  );
}
