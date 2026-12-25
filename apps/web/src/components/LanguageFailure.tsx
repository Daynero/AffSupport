import { useEffect, useState } from 'react';
import { LANGUAGE_FAILED_EVENT, useI18n } from '../i18n';
import { ToastProvider, useToasts } from './toast';

/**
 * Says that the chosen language has not arrived. It stands beside the switch and brings a toast
 * region of its own: the sign-in and the public pages have none.
 */
export function LanguageFailure() {
  const [failures, setFailures] = useState(0);
  useEffect(() => {
    const failed = () => setFailures(count => count + 1);
    window.addEventListener(LANGUAGE_FAILED_EVENT, failed);
    return () => window.removeEventListener(LANGUAGE_FAILED_EVENT, failed);
  }, []);
  if (!failures) return null;
  return (
    <ToastProvider>
      <Say key={failures} />
    </ToastProvider>
  );
}

function Say() {
  const { push, dismiss } = useToasts();
  const { t } = useI18n();
  const [text] = useState(() => t('languageLoadFailed'));
  useEffect(() => {
    let id = 0;
    const timer = window.setTimeout(() => (id = push({ tone: 'error', text })));
    return () => {
      window.clearTimeout(timer);
      dismiss(id);
    };
  }, [push, dismiss, text]);
  return null;
}
