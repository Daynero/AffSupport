import { useCallback, useEffect, useRef, useState } from 'react';
import { Power } from 'lucide-react';
import { parseLoginItemState, type LoginItemState } from '@video-compressor/shared';
import { useAgent } from '../AgentContext';
import { fetchLoginItemState, setLoginItemEnabled } from '../api/client';
import { ICON_STROKE } from './icons';
import { Switch } from './ui/index';
import { useI18n, type TranslationKey } from '../i18n';

/**
 * «Запускати Soty під час входу» — one row in «На цьому комп'ютері».
 *
 * The switch stands where the system says it stands: the local app reads it from the
 * native host, which owns the Run value on Windows and the login item on macOS. A person who
 * turned Soty off in Task Manager or System Settings sees it off here, with where to turn it
 * back on — this page cannot overrule that, and does not pretend to.
 *
 * Drawn only for a local app that advertises `login-item-v1`; an older one shows nothing.
 */
export default function StartAtSignIn() {
  const { capabilities, connection } = useAgent();
  const supported = connection === 'connected' && capabilities.includes('login-item-v1');
  const { t } = useI18n();
  const [state, setState] = useState<LoginItemState | null>(null);
  const [saving, setSaving] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refresh = useCallback(() => {
    const controller = new AbortController();
    fetchLoginItemState(controller.signal)
      .then(parseLoginItemState)
      .then(next => {
        if (mounted.current && next) setState(next);
      })
      .catch(() => {
        // Nothing true to show; the row keeps its last answer or stays hidden.
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!supported) return undefined;
    const cancel = refresh();
    // A person may change it in Task Manager or System Settings and come back to this tab.
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancel();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [supported, refresh]);

  if (!supported || !state || !state.supported) return null;

  const change = (enabled: boolean) => {
    setSaving(enabled);
    setFailed(false);
    setLoginItemEnabled(enabled)
      .then(parseLoginItemState)
      .then(next => {
        if (!mounted.current) return;
        if (next) setState(next);
        // Applied, but the system kept it otherwise (blocked or refused): said below.
        if (next && !next.pending && next.enabled !== enabled && next.status === 'error')
          setFailed(true);
      })
      .catch(() => {
        if (mounted.current) setFailed(true);
      })
      .finally(() => {
        if (mounted.current) setSaving(null);
      });
  };

  const checked = saving ?? state.enabled;
  const note = noteFor(state, failed);

  return (
    <>
      {/* The same row as «Відеопідказки» and «Святкове оформлення»: the word and its mark on
          the left, the switch on the right. A line under it only when the system disagrees. */}
      <div className="account-preference">
        <span className="account-preference-label" id="account-login-item-label">
          <Power size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
          {t('accountStartAtSignIn')}
        </span>
        <Switch
          size="sm"
          aria-labelledby="account-login-item-label"
          aria-describedby={note ? 'account-login-item-note' : undefined}
          checked={checked}
          disabled={saving !== null || state.status === 'blocked'}
          onChange={change}
        />
      </div>
      {note && (
        <p
          className="account-muted"
          id="account-login-item-note"
          role={failed ? 'alert' : undefined}
        >
          {t(note)}
        </p>
      )}
    </>
  );
}

function noteFor(state: LoginItemState, failed: boolean): TranslationKey | null {
  if (failed || state.status === 'error') return 'accountStartAtSignInFailed';
  if (state.status !== 'blocked') return null;
  return state.detail === 'task-manager'
    ? 'accountStartAtSignInBlockedWindows'
    : 'accountStartAtSignInBlockedMac';
}
