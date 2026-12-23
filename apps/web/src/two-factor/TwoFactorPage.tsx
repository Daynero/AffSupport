/**
 * 2FA Wallet (feature 016).
 *
 * A table of accounts: a name, and one button that turns the stored key into
 * the six digits already sitting on the clipboard.
 *
 * It takes no new keys. A code for a key is read on the home page, where nothing
 * is stored (`QuickCodeStrip`); this page keeps what people saved before that, in
 * full working order, and lets them take it away as a file.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown, Download, Shield, Trash2 } from 'lucide-react';
import { analytics } from '../analytics/service';
import { Button, Checkbox, SearchField } from '../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import { ToastProvider, useToasts } from '../components/toast';
import { useI18n, type TranslationKey } from '../i18n';
import { navigateTo, usePageEntrance } from '../lib/navigation';
import { currentBrowserPlatform } from '../lib/platform';
import { measureClockSkew } from './clock-skew';
import { Countdown } from './Countdown';
import { forgetSavedKeysAnswer } from './saved-keys';
import { saveKeysAsFile } from './save-keys';
import { useIdle, useTotpStep } from './totp-clock';
import { TwoFactorProvider, useTwoFactor } from './TwoFactorContext';
import { TwoFactorEditRow, TwoFactorRow } from './TwoFactorRow';
import { Alert, DropdownMenu, EmptyState, ErrorState } from '../components/ui/index';
import { LabeledSkeleton } from '../components/LabeledSkeleton';

type SortOrder = 'az' | 'za' | 'newest' | 'oldest';

/**
 * How long a wallet may sit untouched before its codes blur. Long enough not to
 * interrupt anybody mid-task, short enough that a screen left on a desk is not
 * a list of live codes.
 */
const IDLE_BLUR_MS = 120_000;

const SORT_LABELS: Record<SortOrder, TranslationKey> = {
  az: 'twoFactorSortAz',
  za: 'twoFactorSortZa',
  newest: 'twoFactorSortNewest',
  oldest: 'twoFactorSortOldest'
};

export default function TwoFactorPage() {
  return (
    <ToastProvider>
      <TwoFactorProvider>
        <TwoFactorWallet />
      </TwoFactorProvider>
    </ToastProvider>
  );
}

function TwoFactorWallet() {
  const { t } = useI18n();
  const { push } = useToasts();
  const entering = usePageEntrance();
  const { entries, status, errorCode, edit, remove } = useTwoFactor();
  // One step counter for every code on the page, and one idle watch for all of
  // them — see totp-clock.ts for why neither belongs to a row.
  const step = useTotpStep();
  const idle = useIdle(IDLE_BLUR_MS);

  const [query, setQuery] = useState('');
  const [order, setOrder] = useState<SortOrder>('az');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [clockOffBy, setClockOffBy] = useState<number | null>(null);
  // The inventory's search field keeps its input to itself; the shortcut finds it by id.
  const searchId = useId();

  useEffect(() => {
    document.title = 'Soty — 2FA Wallet';
    analytics.track('tool_opened', { tool_identifier: 'two-factor' });
  }, []);

  // Asked once, when the tool opens: a clock does not drift within a session,
  // and a warning that appeared mid-use would startle more than it helps.
  useEffect(() => {
    const controller = new AbortController();
    void measureClockSkew(controller.signal).then(skew => {
      if (skew?.warn) setClockOffBy(Math.round(Math.abs(skew.offsetMs) / 1000));
    });
    return () => controller.abort();
  }, []);

  // ⌘K / Ctrl+K reaches the search field from anywhere on the page.
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'k') return;
      if (!(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      const field = document.getElementById(searchId) as HTMLInputElement | null;
      field?.focus();
      field?.select();
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [searchId]);

  /**
   * Both halves of the search: by name, and by the key itself — paste a
   * fragment of a key to find out which account it belongs to. It runs over the
   * list already in memory, so it answers as fast as typing.
   */
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matched =
      needle === ''
        ? entries
        : entries.filter(
            item =>
              item.name.toLowerCase().includes(needle) || item.seed.toLowerCase().includes(needle)
          );
    const sorted = [...matched];
    if (order === 'az') sorted.sort((a, b) => a.name.localeCompare(b.name));
    if (order === 'za') sorted.sort((a, b) => b.name.localeCompare(a.name));
    if (order === 'newest') sorted.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    if (order === 'oldest') sorted.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return sorted;
  }, [entries, query, order]);

  const selectOne = useCallback((id: string, on: boolean) => {
    setSelected(current => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const allVisibleSelected = visible.length > 0 && visible.every(item => selected.has(item.id));

  const removeSelected = async () => {
    const doomed = visible.filter(item => selected.has(item.id));
    let failed = 0;
    for (const item of doomed) {
      if (await remove(item.id)) failed += 1;
    }
    setSelected(new Set());
    if (failed > 0) push({ tone: 'error', text: t('twoFactorDeleteFailed') });
  };

  // Nothing is saved here any more, so an empty page is nobody's destination.
  const nothingLeft = status === 'ready' && entries.length === 0;
  useEffect(() => {
    if (!nothingLeft) return;
    forgetSavedKeysAnswer();
    navigateTo('/', true);
  }, [nothingLeft]);

  const shortcutHint = currentBrowserPlatform() === 'macos' ? '⌘K' : 'Ctrl K';

  return (
    <main
      className={['tfa-page', entering ? 'page-enter' : '', idle ? 'is-idle' : '']
        .filter(Boolean)
        .join(' ')}
    >
      <header className="tfa-header">
        <div className="tfa-brand">
          <span className="tfa-brand-mark" aria-hidden="true">
            <Shield size={18} strokeWidth={ICON_STROKE} />
          </span>
          <span className="tfa-brand-name">2FA Wallet</span>
        </div>

        <div className="tfa-search">
          <SearchField
            id={searchId}
            value={query}
            aria-label={t('twoFactorSearchLabel')}
            placeholder={t('twoFactorSearchPlaceholder')}
            clearLabel={t('twoFactorSearchClear')}
            onChange={setQuery}
          />
          {/* The shortcut's hint, until the field's own clear button takes the place. */}
          {query === '' && <kbd aria-hidden="true">{shortcutHint}</kbd>}
        </div>

        <div className="tfa-header-actions">
          <SortMenu order={order} onChange={setOrder} />

          {entries.length > 0 && (
            <Button
              color="neutral"
              variant="outline"
              leading={<Download size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
              onClick={() => saveKeysAsFile(entries)}
            >
              {t('twoFactorTakeAway')}
            </Button>
          )}
        </div>
      </header>

      {/* A clock that has drifted makes every code here wrong; that is a
          warning, and it reads as one. */}
      {clockOffBy !== null && (
        <Alert className="tfa-clock-warning" color="warning" variant="soft">
          {t('twoFactorClockOff', { seconds: clockOffBy })}
        </Alert>
      )}

      <Alert color="info" variant="soft">
        {t('twoFactorClosing')}
      </Alert>

      <div className="tfa-table-frame">
        <table className="tfa-table">
          <caption className="visually-hidden">{t('twoFactorListLabel')}</caption>
          <thead>
            <tr>
              <th scope="col" className="tfa-cell-check">
                <Checkbox
                  size="sm"
                  className="tfa-check"
                  checked={allVisibleSelected}
                  aria-label={t('twoFactorSelectAll')}
                  onChange={checked =>
                    setSelected(checked ? new Set(visible.map(item => item.id)) : new Set())
                  }
                />
              </th>
              <th scope="col" className="tfa-cell-name">
                {selected.size > 0 ? (
                  <Button
                    color="error"
                    variant="outline"
                    size="xs"
                    className="tfa-bulk-delete"
                    leading={<Trash2 size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                    onClick={() => void removeSelected()}
                  >
                    {t('twoFactorDeleteSelected', { count: selected.size })}
                  </Button>
                ) : (
                  t('twoFactorColumnAccount')
                )}
              </th>
              {/* The countdown sits directly over the column of digits it
                  governs, which is the only placement that needs no explaining. */}
              <th scope="col" className="tfa-cell-code">
                {entries.length > 0 && <Countdown step={step} />}
              </th>
              <th scope="col" className="tfa-cell-actions">
                <span className="visually-hidden">{t('twoFactorColumnActions')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {visible.map(entry =>
              editingId === entry.id ? (
                <TwoFactorEditRow
                  key={entry.id}
                  initialName={entry.name}
                  onCancel={() => setEditingId(null)}
                  onSave={async name => {
                    const failure = await edit(entry.id, name, null);
                    if (failure) return failure;
                    setEditingId(null);
                    return null;
                  }}
                />
              ) : (
                <TwoFactorRow
                  key={entry.id}
                  entry={entry}
                  step={step}
                  selected={selected.has(entry.id)}
                  onSelectedChange={on => selectOne(entry.id, on)}
                  onEdit={() => setEditingId(entry.id)}
                  onDelete={() => remove(entry.id)}
                />
              )
            )}
          </tbody>
        </table>

        {status === 'loading' && <LabeledSkeleton label="twoFactorLoading" rows={3} />}
        {status === 'failed' && (
          <ErrorState
            className="tfa-notice tfa-notice-error"
            message={
              errorCode === 'NOT_AUTHENTICATED'
                ? t('twoFactorLoadFailedSignedOut')
                : t('twoFactorLoadFailed')
            }
          />
        )}
        {/* Distinct from the empty notebook on purpose: "you have nothing" and
            "you have things, none of them this" are different situations, and
            only one is solved by adding a key. */}
        {status === 'ready' && entries.length > 0 && visible.length === 0 && (
          <EmptyState
            className="tfa-notice"
            title={t('twoFactorNoMatches', { query: query.trim() })}
            description={t('twoFactorNoMatchesBody')}
            action={
              <Button type="button" variant="ghost" onClick={() => setQuery('')}>
                {t('twoFactorSearchClear')}
              </Button>
            }
          />
        )}
      </div>
    </main>
  );
}

function SortMenu({ order, onChange }: { order: SortOrder; onChange: (order: SortOrder) => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);

  return (
    <div className="tfa-menu-anchor" ref={anchor}>
      <Button
        color="neutral"
        variant="outline"
        className="tfa-sort"
        aria-haspopup="menu"
        aria-expanded={open}
        trailing={<ChevronDown size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />}
        onClick={() => setOpen(value => !value)}
      >
        {t('twoFactorSort', { order: t(SORT_LABELS[order]) })}
      </Button>
      <DropdownMenu
        open={open}
        onClose={() => setOpen(false)}
        anchor={anchor}
        placement="bottom-start"
        label={t('twoFactorSort', { order: t(SORT_LABELS[order]) })}
        className="tfa-menu"
        items={(Object.keys(SORT_LABELS) as SortOrder[]).map(value => ({
          id: value,
          label: t(SORT_LABELS[value]),
          checked: order === value,
          onSelect: () => onChange(value)
        }))}
      />
    </div>
  );
}
