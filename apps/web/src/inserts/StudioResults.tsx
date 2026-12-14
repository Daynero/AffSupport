import { useEffect, useId, useRef, useState } from 'react';
import { Modal } from '../components/Modal';
import { Button, Input, Link, SegmentedControl } from '../components/ui';
import { useI18n } from '../i18n';
import { internalLink } from '../lib/navigation';
import { studioAttempt } from './diagnostics';
import { filterResults, resultStatus, type MovieRecord, type ResultFilter } from './draft';

type Props = {
  entries: readonly MovieRecord[];
  flow: string;
  linkFor: (entry: MovieRecord, open?: boolean) => string | undefined;
  close: () => void;
};

export function StudioResults({ entries, flow, linkFor, close }: Props) {
  const { t, language } = useI18n();
  const heading = useId();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<ResultFilter>('all');
  const matches = filterResults(entries, query, filter);
  const observed = useRef(false);
  useEffect(() => {
    if (observed.current) return;
    observed.current = true;
    studioAttempt('edit', flow)('results', 'success');
  }, [flow]);
  const options = [
    { value: 'all', label: t('studioResultAll') },
    { value: 'done', label: t('studioResultDone') },
    { value: 'failed', label: t('studioResultError') },
    { value: 'canceled', label: t('studioCanceled') },
    { value: 'unknown', label: t('studioResultUnknown') }
  ] as const;
  return (
    <Modal size="lg" labelledBy={heading} onClose={close} closeLabel={t('cancel')}>
      <h2 id={heading}>{t('studioResults')}</h2>
      <Input
        type="search"
        aria-label={t('studioResultSearch')}
        placeholder={t('studioResultSearch')}
        value={query}
        onChange={event => setQuery(event.target.value)}
      />
      <div className="overflow-x-auto">
        <SegmentedControl<ResultFilter>
          size="sm"
          label={t('studioResultStatus')}
          value={filter}
          options={options}
          onChange={setFilter}
        />
      </div>
      <span className="inserts-muted" role="status">
        {matches.length ? matches.length + ' / ' + entries.length : t('studioResultEmpty')}
      </span>
      {!matches.length && (
        <Button
          variant="ghost"
          onClick={() => {
            setQuery('');
            setFilter('all');
          }}
        >
          {t('studioResultClear')}
        </Button>
      )}
      <ul className="grid min-w-0 gap-4">
        {matches.map(entry => {
          const href = linkFor(entry),
            folder = linkFor(entry, false);
          const { result } = entry;
          return (
            <li className="grid min-w-0 gap-1" key={entry.id}>
              <span className="inserts-muted">
                {new Date(entry.started).toLocaleString(language)} ·{' '}
                {t('insertsVariationTab', { number: entry.index + 1 })} ·{' '}
                {t(entry.target === 'space' ? 'studioSpace' : 'studioLocal')}
              </span>
              {entry.sourceName && (
                <span className="truncate" title={entry.sourceName}>
                  {entry.sourceName}
                </span>
              )}
              {result.state === 'done' ? (
                href && folder ? (
                  <div className="inserts-pick">
                    <Link
                      href={href}
                      onClick={event => {
                        close();
                        internalLink(event, href);
                      }}
                    >
                      <span className="break-all">{result.name || t('studioPending')}</span>
                    </Link>
                    <Link
                      href={folder}
                      onClick={event => {
                        close();
                        internalLink(event, folder);
                      }}
                    >
                      {t('studioFolder')}
                    </Link>
                  </div>
                ) : (
                  <strong className="break-all">{result.name || t('studioPending')}</strong>
                )
              ) : (
                <strong>
                  {resultStatus(entry) === 'unknown'
                    ? t('studioUnknown')
                    : result.state === 'canceled'
                      ? t('studioCanceled')
                      : result.code === 'exists'
                        ? t('studioExists')
                        : result.code === 'destination'
                          ? t('studioCannotSave')
                          : t('studioFailed')}
                </strong>
              )}
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}
