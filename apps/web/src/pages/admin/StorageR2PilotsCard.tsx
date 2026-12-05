import { useCallback, useEffect, useId, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  EmptyState,
  FormField,
  Input,
  Table,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow
} from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { requireSupabaseClient } from '../../lib/supabase';

type Pilot = {
  user_id: string;
  email: string;
  /** Decimal text: PostgREST hands a bigint over without a double in between. */
  max_space_bytes: string;
  added_at: string;
  removed_at: string | null;
  /** 20261229400000: how many spaces on Soty storage they may own, and own now. Absent before it. */
  max_spaces?: number;
  owned_spaces?: number;
};

/** The limit is set in decimal gigabytes, as storage is sold (10^9 bytes). */
const GIGABYTE = 1_000_000_000;
/** The database refuses more than 10 TiB per space; 10 240 GB stays below it. */
const MAX_GIGABYTES = 10_240;
const DEFAULT_GIGABYTES = '100';
/** 20261229400000: spaces on Soty storage one person may own; the database allows 1 to 50. */
const MAX_SPACES = 50;
const DEFAULT_SPACES = '1';
/** PostgREST answers PGRST202 for a function that is not in its schema cache. */
const MISSING_FUNCTION = 'PGRST202';

type Problem = 'unknown' | 'limit' | 'spaces' | 'error' | 'load';

function gigabytes(bytes: string): number | null {
  if (!/^[0-9]{1,19}$/u.test(bytes)) return null;
  return Number(BigInt(bytes) / 1_000_000n) / 1000;
}

/**
 * Special limits on Soty storage (R2): everyone may own 1 space of 25 GB (20261229410000); a row
 * here overrides how many spaces a person may own and how large each may grow. Taking it away
 * never deletes the spaces a person already made; their limits go back to the usual ones.
 */
export function StorageR2PilotsCard() {
  const { t, language } = useI18n();
  const headingId = useId();
  const emailId = useId();
  const limitId = useId();
  const spacesId = useId();
  const [pilots, setPilots] = useState<Pilot[] | null>(null);
  const [email, setEmail] = useState('');
  const [limit, setLimit] = useState(DEFAULT_GIGABYTES);
  const [spaces, setSpaces] = useState(DEFAULT_SPACES);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const locale = language === 'uk' ? 'uk-UA' : 'en-US';

  const load = useCallback(async () => {
    const { data, error } = await requireSupabaseClient().rpc('admin_list_storage_r2_pilots');
    if (error) {
      // Before the release that adds the pilot reaches the database there is nobody to list.
      setPilots([]);
      if (error.code !== MISSING_FUNCTION) setProblem('load');
      return;
    }
    setPilots((data ?? []).filter(pilot => pilot.removed_at === null));
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const parsedLimit = /^[0-9]{1,5}$/u.test(limit.trim()) ? Number(limit.trim()) : null;
  const limitValid = parsedLimit !== null && parsedLimit >= 1 && parsedLimit <= MAX_GIGABYTES;
  const parsedSpaces = /^[0-9]{1,2}$/u.test(spaces.trim()) ? Number(spaces.trim()) : null;
  const spacesValid = parsedSpaces !== null && parsedSpaces >= 1 && parsedSpaces <= MAX_SPACES;

  const add = async () => {
    const value = email.trim();
    if (!value) return;
    if (!limitValid || parsedLimit === null) {
      setProblem('limit');
      return;
    }
    if (!spacesValid || parsedSpaces === null) {
      setProblem('spaces');
      return;
    }
    setBusy(true);
    setProblem(null);
    const { error } = await requireSupabaseClient().rpc('admin_add_storage_r2_pilot', {
      p_email: value,
      p_max_bytes: parsedLimit * GIGABYTE,
      p_max_spaces: parsedSpaces
    });
    setBusy(false);
    if (error) {
      setProblem(
        error.message.includes('STORAGE_R2_PILOT_UNKNOWN_EMAIL')
          ? 'unknown'
          : error.message.includes('INVALID_INPUT')
            ? 'limit'
            : 'error'
      );
      return;
    }
    setEmail('');
    await load();
  };

  const remove = async (userId: string) => {
    setBusy(true);
    setProblem(null);
    const { error } = await requireSupabaseClient().rpc('admin_remove_storage_r2_pilot', {
      p_user_id: userId
    });
    setBusy(false);
    if (error) setProblem('error');
    await load();
  };

  const problemText: Record<Problem, string> = {
    unknown: t('adminStorageR2PilotsUnknown'),
    limit: t('adminStorageR2PilotsBadLimit', { max: MAX_GIGABYTES.toLocaleString(locale) }),
    spaces: t('adminStorageR2PilotsBadSpaces', { max: MAX_SPACES }),
    error: t('adminStorageR2PilotsError'),
    load: t('adminStorageR2PilotsLoadError')
  };

  return (
    <Card className="admin-card storage-r2-pilots-card" aria-labelledby={headingId}>
      <div className="admin-card-heading">
        <div>
          <h3 id={headingId}>{t('adminStorageR2PilotsTitle')}</h3>
          <p>{t('adminStorageR2PilotsSubtitle')}</p>
        </div>
      </div>
      <form
        className="release-testers-form"
        onSubmit={event => {
          event.preventDefault();
          void add();
        }}
      >
        <FormField label={t('adminStorageR2PilotsEmail')} htmlFor={emailId}>
          <Input
            id={emailId}
            type="email"
            autoComplete="off"
            value={email}
            onChange={event => setEmail(event.target.value)}
          />
        </FormField>
        <FormField label={t('adminStorageR2PilotsLimit')} htmlFor={limitId}>
          <Input
            id={limitId}
            inputMode="numeric"
            autoComplete="off"
            value={limit}
            invalid={!limitValid}
            onChange={event => setLimit(event.target.value)}
          />
        </FormField>
        <FormField label={t('adminStorageR2PilotsSpaces')} htmlFor={spacesId}>
          <Input
            id={spacesId}
            inputMode="numeric"
            autoComplete="off"
            value={spaces}
            invalid={!spacesValid}
            onChange={event => setSpaces(event.target.value)}
          />
        </FormField>
        <Button
          type="submit"
          color="primary"
          loading={busy}
          disabled={!email.trim() || !limitValid || !spacesValid}
        >
          {t('adminStorageR2PilotsAdd')}
        </Button>
      </form>
      {problem && (
        <Alert color="error" live="alert">
          {problemText[problem]}
        </Alert>
      )}
      {pilots && pilots.length ? (
        <Table
          size="sm"
          className="admin-table"
          columns="minmax(0, 2fr) minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr) auto"
          aria-labelledby={headingId}
        >
          <TableHeader>
            <TableHeaderCell>{t('email')}</TableHeaderCell>
            <TableHeaderCell>{t('adminStorageR2PilotsLimitColumn')}</TableHeaderCell>
            <TableHeaderCell>{t('adminStorageR2PilotsSpaces')}</TableHeaderCell>
            <TableHeaderCell>{t('joined')}</TableHeaderCell>
            <TableHeaderCell>
              <span className="sr-only">{t('adminStorageR2PilotsRemove')}</span>
            </TableHeaderCell>
          </TableHeader>
          {pilots.map(pilot => {
            const size = gigabytes(pilot.max_space_bytes);
            return (
              <TableRow key={pilot.user_id}>
                <TableCell>{pilot.email}</TableCell>
                <TableCell>
                  {size === null
                    ? '—'
                    : t('adminStorageR2PilotsLimitValue', { size: size.toLocaleString(locale) })}
                </TableCell>
                <TableCell>
                  {pilot.max_spaces === undefined
                    ? '—'
                    : t('adminStorageR2PilotsSpacesValue', {
                        owned: pilot.owned_spaces ?? 0,
                        max: pilot.max_spaces
                      })}
                </TableCell>
                <TableCell>{new Date(pilot.added_at).toLocaleString(locale)}</TableCell>
                <TableCell>
                  <Button
                    size="sm"
                    color="neutral"
                    variant="ghost"
                    disabled={busy}
                    aria-label={`${t('adminStorageR2PilotsRemove')} ${pilot.email}`}
                    onClick={() => void remove(pilot.user_id)}
                  >
                    {t('adminStorageR2PilotsRemove')}
                  </Button>
                </TableCell>
              </TableRow>
            );
          })}
        </Table>
      ) : (
        pilots && (
          <EmptyState className="admin-empty" size="sm" title={t('adminStorageR2PilotsEmpty')} />
        )
      )}
    </Card>
  );
}
