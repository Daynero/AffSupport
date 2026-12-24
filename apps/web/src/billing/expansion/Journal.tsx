import { useState } from 'react';
import { Button, Card } from '../../components/ui/index';
import { useI18n, type Language } from '../../i18n';
import { formatTariffMoment } from '../../team/tariffs/format';
import { addedText, money, storageText } from '../format';
import { Row } from '../OrderScreen';
import type { ExpansionEntry } from './replies';
import { useExpansionWords, type ExpansionWord } from './words';

type Words = ReturnType<typeof useExpansionWords>;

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
      : w('logLimit', { size: storageText(language, entry.amount) });
  if (event === 'settings/on') {
    // The two sums of a settings line are budgets.
    const { beforeCents: before, afterCents: after } = entry;
    return before !== null && after !== null && before !== after
      ? w('logBudget', { before: money(language, before), after: money(language, after) })
      : w('logOn');
  }
  if (EVENTS[event]) return w(EVENTS[event]);
  if (!OUTCOMES[event]) return null;
  if (entry.resource === 'storage') return w('logUpload');
  return entry.seatKind
    ? addedText(language, {
        buyers: entry.seatKind === 'buyer' ? 1 : 0,
        helpers: entry.seatKind === 'helper' ? 1 : 0,
        storageGb: 0
      })
    : null;
}

/** The last things that happened, newest first. A line this page has no words for is not shown. */
export function Journal({ log }: { log: ExpansionEntry[] }) {
  const { language } = useI18n();
  const w = useExpansionWords();
  const [shown, setShown] = useState(5);
  const lines = log.flatMap(entry => {
    const what = whatHappened(entry, language, w);
    return what === null ? [] : [{ entry, what }];
  });
  if (lines.length === 0) return null;
  return (
    <Card as="section">
      <h2 className="billing-subtitle">{w('log')}</h2>
      <dl className="billing-rows">
        {lines.slice(0, shown).map(({ entry, what }) => {
          const outcome = OUTCOMES[`${entry.kind}/${entry.outcome}`];
          const { beforeCents: before, afterCents: after } = entry;
          return (
            <Row
              key={entry.id}
              strong
              name={
                <>
                  {what}
                  <span className="billing-quiet billing-under">
                    {[
                      formatTariffMoment(entry.at, language),
                      outcome ? w(outcome) : '',
                      entry.who ?? ''
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </>
              }
            >
              {entry.kind !== 'settings' &&
                before !== null &&
                after !== null &&
                before !== after && (
                  <span className="expansion-aside">
                    {money(language, before)} → {money(language, after)}
                  </span>
                )}
            </Row>
          );
        })}
      </dl>
      {lines.length > shown && (
        <Button
          className="expansion-more"
          variant="ghost"
          color="neutral"
          size="sm"
          onClick={() => setShown(lines.length)}
        >
          {w('more')}
        </Button>
      )}
    </Card>
  );
}
