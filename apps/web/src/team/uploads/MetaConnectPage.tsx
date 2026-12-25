import { useEffect, useRef, useState } from 'react';
import { Button, Empty } from '../../components/ui/index';
import { SotyMark } from '../../components/SotyLogo';
import { useI18n, type TranslationKey } from '../../i18n';
import { errorLabel, linkRequest } from './client';
import { META_CONNECT_PATH, metaConnectArrival } from './connect-fragment';

const STORE = 'soty.meta-connect.v1';
type Pending = { code: string; nonce: string };
type View =
  | { kind: 'loading' }
  | { kind: 'ready'; url: string }
  | { kind: 'done'; name: string }
  | { kind: 'error'; message: TranslationKey; retry: boolean };

function readPending(): Pending | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(STORE) ?? 'null') as Pending | null;
    return value && typeof value.code === 'string' && typeof value.nonce === 'string'
      ? value
      : null;
  } catch {
    return null;
  }
}

/**
 * Opened in the social's own browser profile. One button to Facebook Login for
 * Business; on the way back the token goes straight to Soty and the page shows
 * which social it became.
 */
export function MetaConnectPage() {
  const { t } = useI18n();
  const [view, setView] = useState<View>({ kind: 'loading' });
  const started = useRef(false);

  async function begin(code: string) {
    setView({ kind: 'loading' });
    try {
      const login = await linkRequest<{ app: string; config: string }>({ action: 'begin', code });
      const nonce = crypto.randomUUID();
      sessionStorage.setItem(STORE, JSON.stringify({ code, nonce }));
      const url = new URL('https://www.facebook.com/v26.0/dialog/oauth');
      url.search = new URLSearchParams({
        client_id: login.app,
        config_id: login.config,
        redirect_uri: location.origin + META_CONNECT_PATH,
        response_type: 'token',
        override_default_response_type: 'true',
        state: nonce
      }).toString();
      setView({ kind: 'ready', url: url.toString() });
    } catch (error) {
      setView({
        kind: 'error',
        message: errorLabel(error instanceof Error ? error.message : null),
        retry: false
      });
    }
  }

  async function redeem(token: string, state: string) {
    const pending = readPending();
    sessionStorage.removeItem(STORE);
    if (!pending || pending.nonce !== state) {
      setView({ kind: 'error', message: 'uploadsExpired', retry: false });
      return;
    }
    try {
      const { name } = await linkRequest<{ name: string }>({
        action: 'redeem',
        code: pending.code,
        token
      });
      setView({ kind: 'done', name });
    } catch (error) {
      sessionStorage.setItem(STORE, JSON.stringify({ code: pending.code, nonce: '' }));
      setView({
        kind: 'error',
        message: errorLabel(error instanceof Error ? error.message : null),
        retry: true
      });
    }
  }

  useEffect(() => {
    document.title = `${t('uploadsConnectTitle')} — Soty`;
    if (started.current) return;
    started.current = true;
    const arrival = metaConnectArrival();
    if (arrival.kind === 'link') void begin(arrival.code);
    else if (arrival.kind === 'token') void redeem(arrival.token, arrival.state);
    else {
      const pending = readPending();
      if (arrival.kind === 'cancelled' && pending)
        setView({ kind: 'error', message: 'uploadsLoginCancelled', retry: true });
      else if (pending) void begin(pending.code);
      else setView({ kind: 'error', message: 'uploadsExpired', retry: false });
    }
  }, []);

  function retry() {
    const pending = readPending();
    if (pending) void begin(pending.code);
    else setView({ kind: 'error', message: 'uploadsExpired', retry: false });
  }

  return (
    <main className="auth-state-screen" aria-live="polite" aria-busy={view.kind === 'loading'}>
      <Empty
        size="lg"
        icon={<SotyMark size={42} />}
        title={
          view.kind === 'done'
            ? t('uploadsConnected', { name: view.name })
            : t('uploadsConnectTitle')
        }
        description={
          view.kind === 'error' ? t(view.message) : view.kind === 'loading' ? t('loading') : null
        }
        action={
          view.kind === 'ready' ? (
            <Button variant="primary" onClick={() => location.assign(view.url)}>
              {t('uploadsContinueFacebook')}
            </Button>
          ) : view.kind === 'error' && view.retry ? (
            <Button variant="secondary" onClick={retry}>
              {t('uploadsRetry')}
            </Button>
          ) : null
        }
      />
    </main>
  );
}
