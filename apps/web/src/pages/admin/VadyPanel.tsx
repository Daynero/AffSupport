/**
 * «Вади» — what the detector found broken, and what the owner says to do with it. The same three
 * buttons as under the Telegram message; `?vady=<id>` (the message's «Звіт») opens one finding.
 */
import { useCallback, useEffect, useId, useRef, useState, type MouseEvent } from 'react';
import { X } from 'lucide-react';
import {
  vadyApi,
  VadyError,
  VADY_OWNER_STATUSES,
  VADY_STATUSES,
  type VadyConnectLink,
  type VadyFinding,
  type VadyFindingDetail,
  type VadyState,
  type VadyStatus
} from '../../api/vady';
import {
  Alert,
  Badge,
  Button,
  Card,
  Drawer,
  EmptyState,
  ErrorState,
  IconButton,
  Link,
  LoadingState,
  Select
} from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useI18n, type Language, type Translate, type TranslationKey } from '../../i18n';
import { navigateTo } from '../../lib/navigation';
import {
  eventText,
  localeOf,
  matchesFilter,
  scaleText,
  SEVERITY_KEY,
  shortDate,
  shortTime,
  STATUS_COLOR,
  STATUS_KEY,
  type VadyFilter
} from './vadyModel';
import { VadyReport } from './VadyReport';

/** How often the screen asks whether the bot has been started, while its link is shown. */
export const CONNECT_POLL_MS = 4_000;
/**
 * A page opened cold, straight on a link from Telegram, asks before its session is settled: the
 * first read can be refused for that and nothing else. One more try after this long, as the admin
 * page's own reads do, before the screen says it failed.
 */
export const READ_RETRY_MS = 1_500;

async function readOnce<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch {
    await new Promise(resolve => window.setTimeout(resolve, READ_RETRY_MS));
    return read();
  }
}

const ACTION_KEY: Record<(typeof VADY_OWNER_STATUSES)[number], TranslationKey> = {
  approved: 'vadyActionFix',
  later: 'vadyActionLater',
  ignored: 'vadyActionIgnore'
};

const ERROR_KEY: Record<string, TranslationKey> = {
  AUTH_REQUIRED: 'vadyErrorAuth',
  PERMISSION_DENIED: 'vadyErrorPermission',
  VADY_TELEGRAM_NOT_CONFIGURED: 'vadyErrorNotConfigured',
  VADY_TELEGRAM_UNAVAILABLE: 'vadyErrorUnavailable'
};

const errorKey = (error: unknown): TranslationKey =>
  (error instanceof VadyError ? ERROR_KEY[error.code] : undefined) ?? 'vadyError';

const linkedId = () => new URLSearchParams(window.location.search).get('vady') || null;

export function VadyPanel() {
  const { t, language } = useI18n();
  const ids = { state: useId(), list: useId() };
  const [findings, setFindings] = useState<VadyFinding[] | null>(null);
  const [state, setState] = useState<VadyState | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [problem, setProblem] = useState<TranslationKey | null>(null);
  const [filter, setFilter] = useState<VadyFilter>('open');
  // A row whose status was just changed stays in sight, so the press can be taken back. It is not
  // a different meaning of «open»: the next time the list is read (returning to the tab, «Retry»,
  // another filter) the row goes where its status puts it.
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  const [changing, setChanging] = useState<{ id: string; status: VadyStatus } | null>(null);
  const [selected, setSelected] = useState<string | null>(linkedId);
  /** Undefined while it is on its way; null when there is no such finding. */
  const [detail, setDetail] = useState<VadyFindingDetail | null | undefined>(undefined);
  const [detailFailed, setDetailFailed] = useState(false);
  const wanted = useRef(selected);
  wanted.current = selected;

  const load = useCallback(async () => {
    try {
      const [nextFindings, nextState] = await readOnce(() =>
        Promise.all([vadyApi.findings(), vadyApi.state()])
      );
      setFindings(nextFindings);
      setState(nextState);
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  }, []);

  const loadDetail = useCallback(async (id: string) => {
    try {
      const next = await readOnce(() => vadyApi.finding(id));
      if (wanted.current !== id) return;
      setDetail(next);
      setDetailFailed(false);
    } catch {
      if (wanted.current === id) setDetailFailed(true);
    }
  }, []);

  useEffect(() => {
    setDetail(undefined);
    setDetailFailed(false);
    if (selected) void loadDetail(selected);
  }, [selected, loadDetail]);

  // The owner also answers from Telegram: what is on screen is read again on return.
  useEffect(() => {
    void load();
    const again = () => {
      setKept(new Set());
      void load();
      if (wanted.current) void loadDetail(wanted.current);
    };
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, [load, loadDetail]);

  const open = (id: string | null) => {
    setSelected(id);
    setProblem(null);
    // Another finding's report is never shown under this one while it is on its way.
    if (id) setDetail(undefined);
    navigateTo(id ? `/admin?vady=${encodeURIComponent(id)}` : '/admin?vady', true, false);
  };

  const setStatus = async (id: string, status: VadyStatus) => {
    setChanging({ id, status });
    setProblem(null);
    try {
      await vadyApi.setStatus(id, status);
      setKept(previous => new Set(previous).add(id));
      await load();
      if (wanted.current === id) await loadDetail(id);
    } catch (error) {
      setProblem(errorKey(error));
    } finally {
      setChanging(null);
    }
  };

  const shown = findings?.filter(finding => matchesFilter(finding, filter) || kept.has(finding.id));

  const actions = (finding: VadyFinding) => (
    <div className="vady-actions" role="group" aria-label={t('vadyStatusLabel')}>
      {VADY_OWNER_STATUSES.map(status => {
        const pressed = finding.status === status;
        const busy = changing?.id === finding.id;
        return (
          <Button
            key={status}
            size="sm"
            color={pressed ? 'secondary' : 'neutral'}
            variant={pressed ? 'soft' : 'outline'}
            aria-pressed={pressed}
            loading={busy && changing.status === status}
            disabled={changing !== null}
            onClick={() => void setStatus(finding.id, status)}
          >
            {t(ACTION_KEY[status])}
          </Button>
        );
      })}
    </div>
  );

  const facts = (finding: VadyFinding) => (
    <p className="vady-facts">
      <Badge size="xs" color={STATUS_COLOR[finding.status]}>
        {t(STATUS_KEY[finding.status])}
      </Badge>
      <span>{scaleText(finding, language, t)}</span>
      <span>{t('vadySince', { date: shortDate(finding.firstSeenAt, language) })}</span>
      {finding.reopenedCount > 0 && <span>{t('vadyReopened')}</span>}
      {finding.clearedAt && (
        <span>{t('vadyClearedAt', { date: shortDate(finding.clearedAt, language) })}</span>
      )}
    </p>
  );

  const severity = (finding: VadyFinding) => (
    <span
      className={`vady-severity vady-severity--${finding.severity}`}
      role="img"
      aria-label={t(SEVERITY_KEY[finding.severity])}
      title={t(SEVERITY_KEY[finding.severity])}
    />
  );

  if (!findings || !state)
    return loadFailed ? (
      <ErrorState
        message={t('vadyLoadError')}
        retryLabel={t('retry')}
        onRetry={() => {
          setKept(new Set());
          void load();
        }}
      />
    ) : (
      <LoadingState label={t('loading')} />
    );

  return (
    <div className="vady">
      {loadFailed && (
        <ErrorState
          message={t('vadyLoadError')}
          retryLabel={t('retry')}
          onRetry={() => void load()}
        />
      )}
      {problem && !selected && (
        <Alert color="error" live="alert">
          {t(problem)}
        </Alert>
      )}

      <VadyStateCard headingId={ids.state} state={state} language={language} t={t} reload={load} />

      <Card className="admin-card" aria-labelledby={ids.list}>
        <div className="admin-card-heading">
          <h3 id={ids.list}>{t('adminTabVady')}</h3>
          <Select
            size="sm"
            className="vady-filter"
            aria-label={t('vadyFilterLabel')}
            value={filter}
            options={[
              { value: 'open', label: t('vadyFilterOpen') },
              ...VADY_STATUSES.map(status => ({ value: status, label: t(STATUS_KEY[status]) })),
              { value: 'all', label: t('vadyFilterAll') }
            ]}
            onChange={value => {
              setFilter(value as VadyFilter);
              setKept(new Set());
            }}
          />
        </div>
        {shown?.length ? (
          <ul className="vady-list">
            {shown.map(finding => (
              <li key={finding.id} className="vady-row">
                <div className="vady-row-main">
                  {severity(finding)}
                  <div className="vady-row-text">
                    <Link
                      href={`/admin?vady=${finding.id}`}
                      className="vady-title"
                      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
                        // A new tab stays a new tab.
                        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
                        event.preventDefault();
                        open(finding.id);
                      }}
                    >
                      {finding.ownerLine ?? finding.classTitle}
                    </Link>
                    {facts(finding)}
                  </div>
                </div>
                {actions(finding)}
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            className="admin-empty"
            size="sm"
            title={t(findings.length ? 'vadyEmptyFiltered' : 'vadyEmpty')}
          />
        )}
      </Card>

      <Drawer
        side="right"
        size="lg"
        className="vady-drawer"
        open={selected !== null}
        onClose={() => open(null)}
        title={detail ? (detail.ownerLine ?? detail.classTitle) : t('adminTabVady')}
        // In the title's row, where a phone sees it without scrolling past the report.
        headerAction={
          <IconButton label={t('teamClose')} title="" onClick={() => open(null)}>
            <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
        }
      >
        {detail === undefined ? (
          detailFailed ? (
            <ErrorState
              message={t('vadyLoadError')}
              retryLabel={t('retry')}
              onRetry={() => selected && void loadDetail(selected)}
            />
          ) : (
            <LoadingState label={t('loading')} />
          )
        ) : detail === null ? (
          <EmptyState size="sm" title={t('vadyNotFound')} />
        ) : (
          <div className="vady-detail">
            {problem && (
              <Alert color="error" live="alert">
                {t(problem)}
              </Alert>
            )}
            <div className="vady-detail-head">
              {severity(detail)}
              {facts(detail)}
            </div>
            {actions(detail)}
            <VadyDetailSections detail={detail} language={language} t={t} />
          </div>
        )}
      </Drawer>
    </div>
  );
}

function VadyDetailSections({
  detail,
  language,
  t
}: {
  detail: VadyFindingDetail;
  language: Language;
  t: Translate;
}) {
  const spaces = new Map<string, { name: string; open: number }>();
  for (const subject of detail.subjects) {
    const key = subject.teamId ?? '';
    const space = spaces.get(key) ?? {
      name: subject.spaceName ?? (subject.teamId?.slice(0, 8) || t('vadyNoSpace')),
      open: 0
    };
    if (!subject.clearedAt) space.open += 1;
    spaces.set(key, space);
  }
  const journal = detail.events.flatMap(event => {
    const line = eventText(event, t);
    return line ? [{ at: event.at, line }] : [];
  });
  return (
    <>
      <section aria-label={t('vadyReport')}>
        <h4>{t('vadyReport')}</h4>
        {detail.reportMd ? (
          <VadyReport source={detail.reportMd} />
        ) : (
          <p className="vady-muted">{t('vadyNoReport')}</p>
        )}
      </section>
      {spaces.size > 0 && (
        <section aria-label={t('vadySpaces')}>
          <h4>{t('vadySpaces')}</h4>
          <ul className="vady-lines">
            {[...spaces].map(([key, space]) => (
              <li key={key}>
                <span>{space.name}</span>
                <span className="vady-muted">{space.open || t('vadyGone')}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {journal.length > 0 && (
        <section aria-label={t('vadyJournal')}>
          <h4>{t('vadyJournal')}</h4>
          <ul className="vady-lines">
            {journal.map((entry, index) => (
              <li key={`${entry.at}-${index}`}>
                <span>{entry.line}</span>
                <time className="vady-muted" dateTime={entry.at}>
                  {shortDate(entry.at, language)}
                </time>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** Telegram, the detector's last pass and what Claude cost this month. */
function VadyStateCard({
  headingId,
  state,
  language,
  t,
  reload
}: {
  headingId: string;
  state: VadyState;
  language: Language;
  t: Translate;
  reload: () => Promise<void>;
}) {
  const [link, setLink] = useState<VadyConnectLink | null>(null);
  const [busy, setBusy] = useState<'connect' | 'test' | null>(null);
  const [sent, setSent] = useState(false);
  const [problem, setProblem] = useState<TranslationKey | null>(null);
  const connected = state.telegramConnected;

  // The chat is bound from the phone, so the screen has to ask.
  useEffect(() => {
    if (!link) return;
    if (connected) {
      setLink(null);
      return;
    }
    const poll = window.setInterval(() => {
      if (Date.parse(link.expiresAt) <= Date.now()) setLink(null);
      else void reload();
    }, CONNECT_POLL_MS);
    return () => window.clearInterval(poll);
  }, [link, connected, reload]);

  const connect = async () => {
    setBusy('connect');
    setProblem(null);
    try {
      setLink(await vadyApi.connect());
    } catch (error) {
      setProblem(errorKey(error));
    }
    setBusy(null);
  };

  const test = async () => {
    setBusy('test');
    setProblem(null);
    setSent(false);
    try {
      if (await vadyApi.sendTest()) setSent(true);
      else {
        setProblem('vadyNotLinked');
        await reload();
      }
    } catch (error) {
      setProblem(errorKey(error));
    }
    setBusy(null);
  };

  const money = new Intl.NumberFormat(localeOf(language), {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 2
  });
  const run = state.lastRun;

  return (
    <Card className="admin-card" aria-labelledby={headingId}>
      <div className="admin-card-heading">
        <h3 id={headingId}>Telegram</h3>
        <div className="vady-telegram">
          {connected ? (
            <>
              <Badge color="success">{t('vadyConnected')}</Badge>
              <Button
                size="sm"
                color="neutral"
                variant="outline"
                loading={busy === 'test'}
                onClick={() => void test()}
              >
                {t('vadySendTest')}
              </Button>
              {sent && (
                <span className="vady-muted" role="status">
                  {t('vadyTestSent')}
                </span>
              )}
            </>
          ) : (
            <Button color="primary" loading={busy === 'connect'} onClick={() => void connect()}>
              {t('vadyConnect')}
            </Button>
          )}
        </div>
      </div>
      {link && !connected && (
        <p className="vady-link">
          <Link href={link.url} target="_blank" rel="noreferrer">
            {link.url}
          </Link>
          <span className="vady-muted">
            {t('vadyLinkUntil', { time: shortTime(link.expiresAt, language) })}
          </span>
        </p>
      )}
      {problem && (
        <Alert color="error" live="alert">
          {t(problem)}
        </Alert>
      )}
      <dl className="vady-run">
        <div>
          <dt>{t('vadyLastRun')}</dt>
          <dd>
            {run
              ? `${shortDate(run.at, language)} · ${t('vadyChecks', {
                  ok: run.checksOk,
                  total: run.checksOk + run.checksFailed
                })}`
              : t('vadyNeverRun')}
            {run && run.checksFailed > 0 && (
              <Badge size="xs" color="error">
                {t('vadyChecksFailed', { count: run.checksFailed })}
              </Badge>
            )}
          </dd>
        </div>
        <div>
          <dt>{t('vadySpent')}</dt>
          <dd>
            {t('vadySpentValue', {
              spent: money.format(state.budget.spentUsd),
              cap: money.format(state.budget.capUsd)
            })}
            {state.budget.exhausted && (
              <Badge size="xs" color="error">
                {t('vadyBudgetOut')}
              </Badge>
            )}
          </dd>
        </div>
      </dl>
    </Card>
  );
}
