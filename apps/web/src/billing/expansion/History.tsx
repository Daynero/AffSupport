import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Button, Card, Collapse } from '../../components/ui/index';
import { useI18n, type Language } from '../../i18n';
import { formatTariffMoment } from '../../team/tariffs/format';
import { money, storageText } from '../format';
import type { ExpansionEntry } from './replies';
import { useExpansionWords, type ExpansionWord, type Words } from './words';

/** How a need fared, by what the server wrote down. */
const OUTCOMES: Record<string, ExpansionWord> = {
  'reserved/budget': 'logReserved',
  'refused/over_budget': 'logOver',
  'refused/plan_limit': 'logPlanLimit',
  'refused/group_limit': 'logGroupLimit',
  'used/uploading': 'logUsed',
  'canceled/unused': 'logUnused',
  'canceled/gone': 'logGone',
  'canceled/off': 'logGone',
  'canceled/limit': 'logGone',
  'granted/paid': 'logPaid',
  'granted/free': 'logFree',
  'allowed/budget': 'logAllowed',
  'due/came': 'logDue'
};
/** What happened to the space as a whole: its own line, with nothing to add to it. */
const EVENTS: Record<string, ExpansionWord> = {
  'plan/grown': 'logGrown',
  'plan/reduced': 'logReduced',
  'group/joined': 'logJoined',
  'group/left': 'logLeft',
  'limit/off': 'logNoLimit',
  'settings/off': 'logOff'
};

function whatHappened(entry: ExpansionEntry, language: Language, w: Words): string | null {
  const event = `${entry.kind}/${entry.outcome}`;
  if (event === 'limit/on')
    return entry.amount === null
      ? null
      : entry.amount === 0
        ? w('logStopped')
        : w('logLimit', { size: storageText(language, entry.amount) });
  // The two sums of a settings line are budgets.
  if (event === 'settings/on')
    return entry.afterCents === null
      ? null
      : w('logOn', { sum: money(language, entry.afterCents) });
  if (EVENTS[event]) return w(EVENTS[event]);
  if (!OUTCOMES[event]) return null;
  if (entry.resource === 'storage') return w('logUpload');
  return entry.seatKind && w(entry.seatKind === 'helper' ? 'logSeatHelper' : 'logSeatBuyer');
}

const FIRST = 5;

/** The last things that happened, newest first. A line this page has no words for is not shown. */
export function History({ log }: { log: ExpansionEntry[] }) {
  const { language } = useI18n();
  const w = useExpansionWords();
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const lines = log.flatMap(entry => {
    const what = whatHappened(entry, language, w);
    return what === null ? [] : [{ entry, what }];
  });
  if (lines.length === 0) return null;
  return (
    <Card as="section" className={`expansion-history${open ? ' is-open' : ''}`}>
      <button
        type="button"
        aria-expanded={open}
        data-crossfade="off"
        onClick={() => setOpen(!open)}
      >
        <span>{w('log')}</span>
        <span className="expansion-chevron" aria-hidden="true">
          <ChevronDown size={ICON_SIZE} strokeWidth={ICON_STROKE} />
        </span>
      </button>
      <Collapse open={open}>
        <ul>
          {(all ? lines : lines.slice(0, FIRST)).map(({ entry, what }) => {
            const outcome = OUTCOMES[`${entry.kind}/${entry.outcome}`];
            const { beforeCents: before, afterCents: after } = entry;
            return (
              <li key={entry.id}>
                <span>
                  {what}{' '}
                  <span className="billing-quiet">
                    ·{' '}
                    {[
                      outcome ? w(outcome) : '',
                      entry.who ?? '',
                      formatTariffMoment(entry.at, language)
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
                {entry.kind !== 'settings' &&
                  before !== null &&
                  after !== null &&
                  before !== after && (
                    <span className="expansion-size">
                      {money(language, before)} → {money(language, after)}
                    </span>
                  )}
              </li>
            );
          })}
        </ul>
        {!all && lines.length > FIRST && (
          <Button variant="ghost" color="neutral" onClick={() => setAll(true)}>
            {w('logMore')}
          </Button>
        )}
      </Collapse>
    </Card>
  );
}
