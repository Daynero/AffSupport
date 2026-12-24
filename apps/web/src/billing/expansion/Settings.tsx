import { useState } from 'react';
import { Alert, Button, FormField, InputNumber, Modal, Switch } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { dayText, money, storageText } from '../format';
import { Row } from '../OrderScreen';
import type { ExpansionSettings } from './api';
import type { TeamExpansion } from './replies';
import { useExpansionWords } from './words';

/** The most a budget can be, in dollars; the server refuses more. */
const BUDGET_MAX = 100_000;

const settingsOf = (view: TeamExpansion): Omit<ExpansionSettings, 'enabled'> => ({
  budgetCents: view.budgetCents,
  seats: view.seats,
  storage: view.storage,
  shrink: view.shrink
});

/** How far the plan may grow by itself, and what one more of each costs. */
export function Settings({
  view,
  busy,
  trouble,
  onSave,
  onClose
}: {
  view: TeamExpansion;
  busy: boolean;
  /** Why the last attempt was not saved. */
  trouble: string | null;
  onSave: (settings: ExpansionSettings) => void;
  onClose: () => void;
}) {
  const { t, language } = useI18n();
  const w = useExpansionWords();
  const [revision, setRevision] = useState(view.revision);
  const [draft, setDraft] = useState(() => settingsOf(view));
  const [asked, setAsked] = useState(false);
  // Changed elsewhere meanwhile: what is saved from here starts from what is true now.
  if (revision !== view.revision) {
    setRevision(view.revision);
    setDraft(settingsOf(view));
  }
  const change = (next: Partial<typeof draft>) => setDraft(was => ({ ...was, ...next }));
  const month = view.monthCents;
  const error =
    draft.budgetCents === 0
      ? asked && w('budgetNeeded')
      : month !== null &&
        draft.budgetCents < month &&
        w('below', { sum: money(language, month - draft.budgetCents) });
  const prices: [string, number | null][] = [
    [w('oneBuyer'), view.next.buyerCents],
    [w('oneHelper'), view.next.helperCents],
    [w('oneStorage', { size: storageText(language, 10) }), view.next.storageCents]
  ];
  return (
    <Modal
      open
      title={w('title')}
      onClose={onClose}
      closeOnBackdrop={false}
      busy={busy}
      initialFocus=".expansion-budget input"
      footer={
        <>
          <Button variant="ghost" color="neutral" disabled={busy} onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button
            color="primary"
            loading={busy}
            disabled={busy}
            onClick={() => {
              setAsked(true);
              if (draft.budgetCents > 0) onSave({ ...draft, enabled: true });
            }}
          >
            {w(view.enabled ? 'save' : 'enable')}
          </Button>
        </>
      }
    >
      <div className="expansion-form">
        {trouble && (
          <Alert color="warning" live="alert">
            {trouble}
          </Alert>
        )}
        <FormField className="expansion-budget" label={w('budget')} error={error || undefined}>
          <InputNumber
            aria-label={w('budget')}
            min={0}
            max={BUDGET_MAX}
            value={draft.budgetCents > 0 ? draft.budgetCents / 100 : NaN}
            suffix="$"
            invalid={Boolean(error)}
            disabled={busy}
            onChange={sum =>
              change({ budgetCents: Number.isFinite(sum) ? Math.round(sum * 100) : 0 })
            }
          />
        </FormField>
        <Switch
          label={w('addSeats')}
          checked={draft.seats}
          disabled={busy}
          onChange={seats => change({ seats })}
        />
        {view.storageSold && (
          <Switch
            label={w('addStorage')}
            checked={draft.storage}
            disabled={busy}
            onChange={storage => change({ storage })}
          />
        )}
        <Switch
          label={w('shrink')}
          checked={draft.shrink}
          disabled={busy}
          onChange={shrink => change({ shrink })}
        />
        <dl className="billing-rows">
          {month !== null && (
            <Row name={w('now')}>{w('aMonth', { sum: money(language, month) })}</Row>
          )}
          {prices.map(
            ([name, cents]) =>
              cents !== null && (
                <Row key={name} name={name}>
                  +{money(language, cents)}
                </Row>
              )
          )}
          <Row name={w('payment')}>{w('paymentHow', { date: dayText(language, view.endsOn) })}</Row>
        </dl>
      </div>
    </Modal>
  );
}
