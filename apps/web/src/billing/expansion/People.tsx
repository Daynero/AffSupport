import { useState, type FormEvent } from 'react';
import { Accordion, Button, Card, InputNumber, Select } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { counted } from '../format';
import { Row } from '../OrderScreen';
import type { ExpansionGroup, ExpansionPeople, ExpansionPerson } from './replies';
import { changeText, sizeText, useExpansionWords } from './words';

/** The most a limit can be, in gigabytes; the server refuses more. */
const LIMIT_MAX = 100_000;

/** Who takes how much: every buyer with their helpers, and what belongs to nobody. */
export function People({
  people,
  busy,
  onLimit,
  onGroup
}: {
  people: ExpansionPeople;
  busy: boolean;
  onLimit: (buyer: string, gb: number | null) => void;
  onGroup: (helper: string, buyer: string | null) => void;
}) {
  const { language } = useI18n();
  const w = useExpansionWords();
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const nameOf = (person: ExpansionPerson) => person.name ?? w('noName');
  const buyers = people.groups
    .filter(group => group.buyer && group.member)
    .map(group => ({ value: group.id, label: nameOf(group) }));

  const chooser = (person: ExpansionPerson, group: string) => (
    <Select
      className="expansion-pick"
      size="sm"
      aria-label={w('groupOf', { name: nameOf(person) })}
      placeholder={w('noGroup')}
      options={buyers}
      value={group}
      disabled={busy}
      onChange={next => next !== group && onGroup(person.id, next || null)}
    />
  );

  return (
    <Card as="section">
      <div className="billing-head">
        <h2 className="billing-subtitle">{w('people')}</h2>
        <span className="billing-quiet">
          {w('period', { days: counted(language, 'day', people.days) })}
        </span>
      </div>
      <Accordion
        openIds={open}
        onToggle={id =>
          setOpen(was => {
            const next = new Set(was);
            if (!next.delete(id)) next.add(id);
            return next;
          })
        }
        items={people.groups.map(group => ({
          id: group.id,
          title: (
            <>
              {nameOf(group)}
              {!group.member && <span className="billing-quiet"> · {w('gone')}</span>}
            </>
          ),
          aside: (
            <span className="expansion-aside">
              {[sizeText(language, group.bytes), changeText(language, group.changeBytes)]
                .filter(Boolean)
                .join(' · ')}
            </span>
          ),
          content: (
            <dl className="billing-rows expansion-group">
              <Row name={w('own')}>{sizeText(language, group.ownBytes)}</Row>
              {group.helpers.map(helper => (
                <Row
                  key={helper.id}
                  name={
                    <>
                      {nameOf(helper)}
                      <small>
                        {w(helper.member ? 'helper' : 'gone')} · {sizeText(language, helper.bytes)}
                      </small>
                    </>
                  }
                >
                  {helper.member && chooser(helper, group.id)}
                </Row>
              ))}
              {group.member &&
                (group.buyer ? (
                  <Row name={w('limit')}>
                    <Limit group={group} name={nameOf(group)} busy={busy} onSave={onLimit} />
                  </Row>
                ) : (
                  buyers.length > 0 && <Row name={w('group')}>{chooser(group, '')}</Row>
                ))}
            </dl>
          )
        }))}
      />
      {people.sharedBytes > 0 && (
        <dl className="billing-rows">
          <Row name={w('shared')}>{sizeText(language, people.sharedBytes)}</Row>
        </dl>
      )}
    </Card>
  );
}

/** A buyer's limit together with their helpers; an empty field is no limit. */
function Limit({
  group,
  name,
  busy,
  onSave
}: {
  group: ExpansionGroup;
  name: string;
  busy: boolean;
  onSave: (buyer: string, gb: number | null) => void;
}) {
  const w = useExpansionWords();
  const [known, setKnown] = useState(group.limitGb);
  const [gb, setGb] = useState(group.limitGb ?? NaN);
  // Saved here or on another tab: the field shows what is true now.
  if (known !== group.limitGb) {
    setKnown(group.limitGb);
    setGb(group.limitGb ?? NaN);
  }
  const save = (event: FormEvent) => {
    event.preventDefault();
    const next = Number.isFinite(gb) ? gb : null;
    if (next !== group.limitGb) onSave(group.id, next);
  };
  return (
    <form className="expansion-limit" onSubmit={save}>
      <InputNumber
        aria-label={w('limitOf', { name })}
        size="sm"
        min={1}
        max={LIMIT_MAX}
        step={1}
        value={gb}
        placeholder={w('noLimit')}
        suffix={w('gb')}
        disabled={busy}
        onChange={setGb}
      />
      <Button type="submit" size="sm" variant="ghost" color="neutral" disabled={busy}>
        {w('save')}
      </Button>
    </form>
  );
}
