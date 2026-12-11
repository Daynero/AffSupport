import { useCallback, useEffect, useId, useMemo, useState, type KeyboardEvent } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  FormField,
  Input,
  Progress,
  Table,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow
} from '../../components/ui/index';
import type { UiColor } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { requireSupabaseClient } from '../../lib/supabase';

/**
 * One person in the list: everyone with a special limit or a space on Soty storage
 * (20261231900000). Byte counts are decimal text: PostgREST hands a bigint over without a double
 * in between.
 */
type Person = {
  user_id: string;
  email: string;
  /** A row of storage_r2_pilots: their own limit. Absent, the usual one (1 × 25 GB). */
  pilot: boolean;
  max_space_bytes: string;
  /** Absent on a database before 20261229400000. */
  max_spaces: number | null;
  owned_spaces: number | null;
  /** The ledger's bytes over their active spaces, and of the largest; null before 20261231900000. */
  used_bytes: string | null;
  largest_space_bytes: string | null;
  registered_at: string | null;
};

/** What the released web's list answers (admin_list_storage_r2_pilots). */
type LegacyPilot = {
  user_id: string;
  email: string;
  max_space_bytes: string;
  added_at: string;
  removed_at: string | null;
  max_spaces?: number;
  owned_spaces?: number;
};

type SortKey = 'email' | 'limit' | 'used' | 'fill' | 'spaces' | 'registered';
type Sort = { key: SortKey; direction: 'ascending' | 'descending' };
type Draft = { userId: string; limit: string; spaces: string };

/** The limit is set in decimal gigabytes, as storage is sold (10^9 bytes). */
const GIGABYTE = 1_000_000_000;
/**
 * Cloudflare R2 Standard storage: $0.015 per GB-month (developers.cloudflare.com/r2/pricing,
 * owner 2026-12-09). Storage only — operations and the free tier are left out, so the card's
 * figure is an estimate.
 */
const R2_USD_PER_GB_MONTH = 0.015;
/** The database refuses more than 10 TiB per space; 10 240 GB stays below it. */
const MAX_GIGABYTES = 10_240;
const DEFAULT_GIGABYTES = '100';
/** 20261229400000: spaces on Soty storage one person may own; the database allows 1 to 50. */
const MAX_SPACES = 50;
const DEFAULT_SPACES = '1';
/** PostgREST answers PGRST202 for a function that is not in its schema cache. */
const MISSING_FUNCTION = 'PGRST202';
const DEFAULT_SORT: Sort = { key: 'used', direction: 'descending' };
/** A column's first press: words from the start, amounts and dates from the largest. */
const FIRST_DIRECTION: Record<SortKey, Sort['direction']> = {
  email: 'ascending',
  limit: 'descending',
  used: 'descending',
  fill: 'descending',
  spaces: 'descending',
  registered: 'descending'
};

type Problem = 'unknown' | 'limit' | 'spaces' | 'error' | 'load';

function bytesOf(text: string | null): number | null {
  if (text === null || !/^[0-9]{1,19}$/u.test(text)) return null;
  return Number(text);
}

function parseLimit(text: string): number | null {
  const value = /^[0-9]{1,5}$/u.test(text.trim()) ? Number(text.trim()) : null;
  return value !== null && value >= 1 && value <= MAX_GIGABYTES ? value : null;
}

function parseSpaces(text: string): number | null {
  const value = /^[0-9]{1,2}$/u.test(text.trim()) ? Number(text.trim()) : null;
  return value !== null && value >= 1 && value <= MAX_SPACES ? value : null;
}

/** The fullest space against the per-space limit, 0…1; null when usage is not known. */
function fillOf(person: Person): number | null {
  const largest = bytesOf(person.largest_space_bytes);
  const limit = bytesOf(person.max_space_bytes);
  if (largest === null || !limit) return null;
  return largest / limit;
}

/** Green, amber, red: the brand's honey is the warning's hue, so the usual fill is not it. */
function fillColor(share: number): UiColor {
  if (share >= 0.95) return 'error';
  if (share >= 0.8) return 'warning';
  return 'success';
}

function sortValue(person: Person, key: SortKey): number | string | null {
  switch (key) {
    case 'email':
      return person.email.toLowerCase();
    case 'limit':
      return bytesOf(person.max_space_bytes);
    case 'used':
      return bytesOf(person.used_bytes);
    case 'fill':
      return fillOf(person);
    case 'spaces':
      return person.owned_spaces;
    case 'registered':
      return person.registered_at ? Date.parse(person.registered_at) : null;
  }
}

function sorted(people: readonly Person[], sort: Sort): Person[] {
  const sign = sort.direction === 'ascending' ? 1 : -1;
  return [...people].sort((a, b) => {
    const left = sortValue(a, sort.key);
    const right = sortValue(b, sort.key);
    // What is not known goes last in either direction.
    if (left === null || right === null) {
      if (left !== right) return left === null ? 1 : -1;
    } else if (left !== right) {
      return (left < right ? -1 : 1) * sign;
    }
    return a.email.localeCompare(b.email);
  });
}

/**
 * What everyone's storage holds and what every limit would hold if filled, in bytes; null when
 * the database does not say usage yet.
 */
function storageTotals(
  people: readonly Person[]
): { usedBytes: number; capacityBytes: number } | null {
  let usedBytes = 0;
  let capacityBytes = 0;
  for (const person of people) {
    const used = bytesOf(person.used_bytes);
    const size = bytesOf(person.max_space_bytes);
    if (used === null) return null;
    usedBytes += used;
    capacityBytes += (size ?? 0) * (person.max_spaces ?? 1);
  }
  return { usedBytes, capacityBytes };
}

/** Dollars a month for this many bytes on R2, rounded to the cent. */
function monthlyUsd(bytes: number): number {
  return Math.round((bytes / GIGABYTE) * R2_USD_PER_GB_MONTH * 100) / 100;
}

function fromLegacy(pilot: LegacyPilot): Person {
  return {
    user_id: pilot.user_id,
    email: pilot.email,
    pilot: true,
    max_space_bytes: pilot.max_space_bytes,
    max_spaces: pilot.max_spaces ?? null,
    owned_spaces: pilot.owned_spaces ?? null,
    used_bytes: null,
    largest_space_bytes: null,
    registered_at: null
  };
}

/**
 * Limits on Soty storage (R2): everyone may own 1 space of 25 GB (20261229410000); a row of
 * storage_r2_pilots overrides how many spaces a person may own and how large each may grow. The
 * card lists everyone who has either, with what their spaces hold and what that costs, and changes
 * a limit in its row. Taking an override away never deletes the spaces a person already made.
 */
export function StorageR2PilotsCard() {
  const { t, language } = useI18n();
  const headingId = useId();
  const emailId = useId();
  const limitId = useId();
  const spacesId = useId();
  const [people, setPeople] = useState<Person[] | null>(null);
  const [email, setEmail] = useState('');
  const [limit, setLimit] = useState(DEFAULT_GIGABYTES);
  const [spaces, setSpaces] = useState(DEFAULT_SPACES);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [sort, setSort] = useState<Sort>(DEFAULT_SORT);
  const [draft, setDraft] = useState<Draft | null>(null);
  const locale = language === 'uk' ? 'uk-UA' : 'en-US';

  const load = useCallback(async () => {
    const client = requireSupabaseClient();
    const current = await client.rpc('admin_list_storage_r2_pilots_v2');
    if (!current.error) {
      setPeople((current.data ?? []) as Person[]);
      return;
    }
    // A database before 20261231900000: the pilots alone, without usage.
    const legacy = await client.rpc('admin_list_storage_r2_pilots');
    if (legacy.error) {
      // Before the release that adds the pilot reaches the database there is nobody to list.
      setPeople([]);
      if (legacy.error.code !== MISSING_FUNCTION) setProblem('load');
      return;
    }
    setPeople(
      ((legacy.data ?? []) as LegacyPilot[])
        .filter(pilot => pilot.removed_at === null)
        .map(fromLegacy)
    );
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const rows = useMemo(() => (people ? sorted(people, sort) : null), [people, sort]);
  const totals = useMemo(() => (people?.length ? storageTotals(people) : null), [people]);

  const parsedLimit = parseLimit(limit);
  const parsedSpaces = parseSpaces(spaces);

  const failed = (message: string): Problem =>
    message.includes('STORAGE_R2_PILOT_UNKNOWN_EMAIL')
      ? 'unknown'
      : message.includes('INVALID_INPUT')
        ? 'limit'
        : 'error';

  const add = async () => {
    const value = email.trim();
    if (!value) return;
    if (parsedLimit === null) {
      setProblem('limit');
      return;
    }
    if (parsedSpaces === null) {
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
      setProblem(failed(error.message));
      return;
    }
    setEmail('');
    await load();
  };

  const edit = (person: Person) => {
    const size = bytesOf(person.max_space_bytes);
    setProblem(null);
    setDraft({
      userId: person.user_id,
      limit: size === null ? DEFAULT_GIGABYTES : String(Math.round(size / GIGABYTE)),
      spaces: String(person.max_spaces ?? 1)
    });
  };

  const save = async (person: Person) => {
    if (!draft) return;
    const gigabytes = parseLimit(draft.limit);
    const count = parseSpaces(draft.spaces);
    if (gigabytes === null) {
      setProblem('limit');
      return;
    }
    if (count === null) {
      setProblem('spaces');
      return;
    }
    setBusy(true);
    setProblem(null);
    const client = requireSupabaseClient();
    let { error } = await client.rpc('admin_set_storage_r2_pilot', {
      p_user_id: person.user_id,
      p_max_bytes: gigabytes * GIGABYTE,
      p_max_spaces: count
    });
    // A database before 20261231900000 changes a limit by the person's email.
    if (error?.code === MISSING_FUNCTION)
      ({ error } = await client.rpc('admin_add_storage_r2_pilot', {
        p_email: person.email,
        p_max_bytes: gigabytes * GIGABYTE,
        p_max_spaces: count
      }));
    setBusy(false);
    if (error) {
      setProblem(failed(error.message));
      return;
    }
    setDraft(null);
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

  const sortBy = (key: SortKey) =>
    setSort(current =>
      current.key === key
        ? { key, direction: current.direction === 'ascending' ? 'descending' : 'ascending' }
        : { key, direction: FIRST_DIRECTION[key] }
    );
  const header = (key: SortKey, label: string) => (
    <TableHeaderCell sort={sort.key === key ? sort.direction : 'none'} onSort={() => sortBy(key)}>
      {label}
    </TableHeaderCell>
  );

  const size = (bytes: number) =>
    t('adminStorageR2PilotsLimitValue', {
      size: (bytes / GIGABYTE).toLocaleString(locale, { maximumFractionDigits: 1 })
    });
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 });
  const usd = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });

  const problemText: Record<Problem, string> = {
    unknown: t('adminStorageR2PilotsUnknown'),
    limit: t('adminStorageR2PilotsBadLimit', { max: MAX_GIGABYTES.toLocaleString(locale) }),
    spaces: t('adminStorageR2PilotsBadSpaces', { max: MAX_SPACES }),
    error: t('adminStorageR2PilotsError'),
    load: t('adminStorageR2PilotsLoadError')
  };

  const draftKeys = (person: Person) => (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void save(person);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setDraft(null);
    }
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
            invalid={parsedLimit === null}
            onChange={event => setLimit(event.target.value)}
          />
        </FormField>
        <FormField label={t('adminStorageR2PilotsSpaces')} htmlFor={spacesId}>
          <Input
            id={spacesId}
            inputMode="numeric"
            autoComplete="off"
            value={spaces}
            invalid={parsedSpaces === null}
            onChange={event => setSpaces(event.target.value)}
          />
        </FormField>
        <Button
          type="submit"
          color="primary"
          loading={busy}
          disabled={!email.trim() || parsedLimit === null || parsedSpaces === null}
        >
          {t('adminStorageR2PilotsAdd')}
        </Button>
      </form>
      {problem && (
        <Alert color="error" live="alert">
          {problemText[problem]}
        </Alert>
      )}
      {totals && (
        <dl className="admin-pool-counts storage-r2-pilots-totals">
          <div>
            <dt>{t('adminStorageR2PilotsUsed')}</dt>
            <dd>{size(totals.usedBytes)}</dd>
          </div>
          <div>
            <dt>{t('adminStorageR2PilotsMonthly')}</dt>
            <dd>{usd.format(monthlyUsd(totals.usedBytes))}</dd>
          </div>
          <div>
            <dt>{t('adminStorageR2PilotsIfFull')}</dt>
            <dd>
              {usd.format(monthlyUsd(totals.capacityBytes))}
              <small>{size(totals.capacityBytes)}</small>
            </dd>
          </div>
        </dl>
      )}
      {rows && rows.length ? (
        <Table
          size="sm"
          className="admin-table storage-r2-pilots-table"
          columns="minmax(max-content, 2fr) minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.4fr) minmax(0, 1fr) minmax(0, 1fr) auto"
          aria-labelledby={headingId}
        >
          <TableHeader>
            {header('email', t('email'))}
            {header('limit', t('adminStorageR2PilotsLimitColumn'))}
            {header('used', t('adminStorageR2PilotsUsed'))}
            {header('fill', t('adminStorageR2PilotsFill'))}
            {header('spaces', t('adminStorageR2PilotsSpaces'))}
            {header('registered', t('joined'))}
            <TableHeaderCell>
              <span className="sr-only">{t('adminStorageR2PilotsEdit')}</span>
            </TableHeaderCell>
          </TableHeader>
          {rows.map(person => {
            const limitBytes = bytesOf(person.max_space_bytes);
            const used = bytesOf(person.used_bytes);
            const largest = bytesOf(person.largest_space_bytes);
            const fill = fillOf(person);
            const editing = draft?.userId === person.user_id ? draft : null;
            return (
              <TableRow key={person.user_id} busy={busy && editing !== null}>
                <TableCell>
                  <span className="storage-r2-pilots-email">
                    <span>{person.email}</span>
                    {!person.pilot && (
                      <Badge size="xs" color="neutral" variant="soft">
                        {t('adminStorageR2PilotsUsual')}
                      </Badge>
                    )}
                  </span>
                </TableCell>
                <TableCell>
                  {editing ? (
                    <Input
                      size="sm"
                      width="narrow"
                      inputMode="numeric"
                      autoComplete="off"
                      autoFocus
                      aria-label={`${t('adminStorageR2PilotsLimit')} ${person.email}`}
                      suffix={t('adminStorageR2PilotsGigabytes')}
                      value={editing.limit}
                      invalid={parseLimit(editing.limit) === null}
                      onChange={event => setDraft({ ...editing, limit: event.target.value })}
                      onKeyDown={draftKeys(person)}
                    />
                  ) : limitBytes === null ? (
                    '—'
                  ) : (
                    size(limitBytes)
                  )}
                </TableCell>
                <TableCell>
                  {used === null ? (
                    '—'
                  ) : (
                    <span className="storage-r2-pilots-used">
                      <span>{size(used)}</span>
                      {(person.owned_spaces ?? 0) > 1 && largest !== null && (
                        <small>{t('adminStorageR2PilotsLargest', { size: size(largest) })}</small>
                      )}
                    </span>
                  )}
                </TableCell>
                <TableCell>
                  {fill === null || largest === null || limitBytes === null ? (
                    '—'
                  ) : (
                    <span className="storage-r2-pilots-fill">
                      <Progress
                        size="xs"
                        value={fill * 100}
                        color={fillColor(fill)}
                        label={`${t('adminStorageR2PilotsFill')} ${person.email}`}
                        valueText={t('adminStorageR2PilotsFillValue', {
                          used: size(largest),
                          limit: size(limitBytes)
                        })}
                      />
                      <span>{percent.format(fill)}</span>
                    </span>
                  )}
                </TableCell>
                <TableCell>
                  {editing ? (
                    <Input
                      size="sm"
                      width="narrow"
                      inputMode="numeric"
                      autoComplete="off"
                      aria-label={`${t('adminStorageR2PilotsSpaces')} ${person.email}`}
                      value={editing.spaces}
                      invalid={parseSpaces(editing.spaces) === null}
                      onChange={event => setDraft({ ...editing, spaces: event.target.value })}
                      onKeyDown={draftKeys(person)}
                    />
                  ) : person.max_spaces === null ? (
                    '—'
                  ) : (
                    t('adminStorageR2PilotsSpacesValue', {
                      owned: person.owned_spaces ?? 0,
                      max: person.max_spaces
                    })
                  )}
                </TableCell>
                <TableCell>
                  {person.registered_at
                    ? new Date(person.registered_at).toLocaleDateString(locale)
                    : '—'}
                </TableCell>
                <TableCell>
                  <span className="storage-r2-pilots-actions">
                    {editing ? (
                      <>
                        <Button
                          size="sm"
                          color="primary"
                          loading={busy}
                          disabled={
                            parseLimit(editing.limit) === null ||
                            parseSpaces(editing.spaces) === null
                          }
                          aria-label={`${t('adminStorageR2PilotsSave')} ${person.email}`}
                          onClick={() => void save(person)}
                        >
                          {t('adminStorageR2PilotsSave')}
                        </Button>
                        <Button
                          size="sm"
                          color="neutral"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => setDraft(null)}
                        >
                          {t('adminStorageR2PilotsCancel')}
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          size="sm"
                          color="neutral"
                          variant="ghost"
                          disabled={busy}
                          aria-label={`${t('adminStorageR2PilotsEdit')} ${person.email}`}
                          onClick={() => edit(person)}
                        >
                          {t('adminStorageR2PilotsEdit')}
                        </Button>
                        {person.pilot && (
                          <Button
                            size="sm"
                            color="neutral"
                            variant="ghost"
                            disabled={busy}
                            aria-label={`${t('adminStorageR2PilotsRemove')} ${person.email}`}
                            onClick={() => void remove(person.user_id)}
                          >
                            {t('adminStorageR2PilotsRemove')}
                          </Button>
                        )}
                      </>
                    )}
                  </span>
                </TableCell>
              </TableRow>
            );
          })}
        </Table>
      ) : (
        rows && (
          <EmptyState className="admin-empty" size="sm" title={t('adminStorageR2PilotsEmpty')} />
        )
      )}
    </Card>
  );
}
