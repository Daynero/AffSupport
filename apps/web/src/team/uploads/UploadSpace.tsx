import { useEffect, useRef, useState } from 'react';
import { Button, FormField, Input, Select } from '../../components/ui';
import { useI18n, type TranslationKey } from '../../i18n';
import {
  connectOrigin,
  request,
  errorLabel,
  type Choice,
  type Options,
  type Receipt
} from './client';
import { META_CONNECT_PATH } from './connect-fragment';

export function UploadSpace({ teamId }: { teamId: string }) {
  const { t } = useI18n();
  const [options, setOptions] = useState<Options>();
  const [material, setMaterial] = useState('');
  const [social, setSocial] = useState('');
  const [business, setBusiness] = useState('');
  const [businesses, setBusinesses] = useState<Choice[]>([]);
  const [receipt, setReceipt] = useState<Receipt>();
  const [error, setError] = useState<TranslationKey>();
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState('');
  const [copied, setCopied] = useState(false);
  const parent = useRef(crypto.randomUUID());
  const connected = options?.socials.find(s => s.id === social)?.connected;
  const selection = { social, material, business };

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    try {
      await work();
    } catch (e) {
      setError(errorLabel(e instanceof Error ? e.message : null));
    } finally {
      setBusy(false);
    }
  }
  function load() {
    setOptions(undefined);
    setMaterial('');
    setSocial('');
    setBusiness('');
    setBusinesses([]);
    setReceipt(undefined);
    void run(async () => setOptions(await request<Options>(teamId, 'options', {})));
  }
  useEffect(() => {
    load();
  }, []);
  /*
   * A social connects in its own browser. Coming back to this tab is the
   * moment it may have appeared, so the list is read again, keeping choices.
   */
  useEffect(() => {
    function refresh() {
      if (document.visibilityState !== 'visible') return;
      void request<Options>(teamId, 'options', {}).then(
        next => setOptions(next),
        () => undefined
      );
    }
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [teamId]);
  function makeLink() {
    setCopied(false);
    void run(async () => {
      const { code } = await request<{ code: string }>(teamId, 'link', {}, parent.current);
      const next = connectOrigin() + META_CONNECT_PATH + '#' + code;
      setLink(next);
      await copy(next);
    });
  }
  async function copy(value = link) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  function chooseSocial(id: string) {
    parent.current = crypto.randomUUID();
    setSocial(id);
    setBusiness('');
    setBusinesses([]);
    setReceipt(undefined);
    setError(undefined);
    if (options?.socials.find(s => s.id === id)?.connected)
      void run(async () => {
        setBusinesses(
          (
            await request<{ businesses: Choice[] }>(
              teamId,
              'businesses',
              { social: id },
              parent.current
            )
          ).businesses
        );
      });
  }
  function disconnect() {
    void run(async () => {
      await request(teamId, 'disconnect', { social }, parent.current);
      setSocial('');
      setBusinesses([]);
      setBusiness('');
      setReceipt(undefined);
      setOptions(
        old =>
          old && {
            ...old,
            socials: old.socials.map(s => (s.id === social ? { ...s, connected: false } : s))
          }
      );
    });
  }
  function submit(action: 'status' | 'create', values = selection) {
    void run(async () => {
      setReceipt(undefined);
      setReceipt(await request<Receipt>(teamId, action, values, parent.current));
    });
  }
  function choose(nextMaterial: string, nextBusiness: string) {
    setMaterial(nextMaterial);
    setBusiness(nextBusiness);
    setReceipt(undefined);
    setError(undefined);
    if (nextMaterial && nextBusiness)
      submit('status', { social, material: nextMaterial, business: nextBusiness });
  }
  function picker(
    label: TranslationKey,
    rows: Choice[],
    value: string,
    onChange: (value: string) => void,
    empty: TranslationKey
  ) {
    return (
      <FormField label={t(label)}>
        <Select
          aria-label={t(label)}
          placeholder={t(rows.length ? 'uploadsPick' : empty)}
          disabled={busy || !rows.length}
          value={value}
          options={rows.map(row => ({
            value: row.id,
            label: label === 'uploadsBusiness' ? row.name + ' · ' + row.id : row.name
          }))}
          onChange={onChange}
        />
      </FormField>
    );
  }
  const mayCreate = receipt?.stage === 'new' || receipt?.stage === 'rejected';
  return (
    <section className="mx-auto flex w-full max-w-lg flex-col gap-4 p-5" aria-busy={busy}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-semibold">{t('uploadsHeading')}</h2>
        <Button size="sm" variant="ghost" disabled={busy} onClick={load}>
          {t('uploadsRefresh')}
        </Button>
      </div>
      {options && (
        <>
          {picker(
            'uploadsSocial',
            options.socials.filter(s => s.connected),
            social,
            chooseSocial,
            'uploadsNoSocial'
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" disabled={busy} onClick={makeLink}>
              {t('uploadsLink')}
            </Button>
            {social && connected && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={disconnect}>
                {t('uploadsDisconnect')}
              </Button>
            )}
          </div>
          {link && (
            <Input
              readOnly
              value={link}
              aria-label={t('uploadsLink')}
              onFocus={event => event.currentTarget.select()}
              trailing={
                <Button size="sm" variant="ghost" onClick={() => void copy()}>
                  {t(copied ? 'uploadsCopied' : 'uploadsCopy')}
                </Button>
              }
            />
          )}
          {connected &&
            picker(
              'uploadsBusiness',
              businesses,
              business,
              v => choose(material, v),
              'uploadsNoBusiness'
            )}
          {picker(
            'uploadsCatalog',
            options.catalogs,
            material,
            v => choose(v, business),
            'uploadsNoCatalog'
          )}
          <Button
            variant="primary"
            disabled={!business || !material || !connected}
            loading={busy}
            onClick={() => submit(mayCreate ? 'create' : 'status')}
          >
            {t(
              !business || !material
                ? 'uploadsCreate'
                : mayCreate
                  ? receipt?.catalog
                    ? 'uploadsContinue'
                    : 'uploadsCreate'
                  : 'uploadsCheck'
            )}
          </Button>
        </>
      )}
      {error && <p role="alert">{t(error)}</p>}
      <div role="status" className="flex flex-col gap-2 text-label">
        {busy && t('loading')}
        {receipt?.stage === 'ready' && t('uploadsReady', { count: receipt.count ?? 0 })}
        {receipt?.stage === 'linked' && t('uploadsLinked')}
        {receipt?.stage === 'rejected' && (
          <>
            {receipt.catalog && <p>{t('uploadsPartial')}</p>}
            {t(errorLabel(receipt.reason ?? 'rejected'))}
            {receipt.detail && <p>{receipt.detail}</p>}
          </>
        )}
        {receipt && ['unknown', 'feed', 'catalog'].includes(receipt.stage) && t('uploadsUnknown')}
        {receipt?.catalog && (
          <a
            className="underline"
            href={
              'https://business.facebook.com/commerce/catalogs/' +
              receipt.catalog +
              '/products?business_id=' +
              business
            }
            target="_blank"
            rel="noreferrer"
          >
            {t('uploadsManager')} · {receipt.catalog}
          </a>
        )}
      </div>
    </section>
  );
}
