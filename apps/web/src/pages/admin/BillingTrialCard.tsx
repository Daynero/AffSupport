import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import type { AdminTariffRow } from '@video-compressor/shared';
import {
  billingTrialAdminApi,
  type BillingTrialAdminClient,
  type BillingTrials,
  type TrialPerson
} from '../../api/billing-trial-admin';
import type { CrewAmount } from '../../api/crew-shares';
import { counted, planTitle } from '../../billing/format';
import {
  Alert,
  Button,
  Card,
  FormField,
  Input,
  Switch,
  Table,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow
} from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { teamErrorMessageFor } from '../../team/errors';
import { formatTariffShortDay } from '../../team/tariffs/format';

/** The server counts at most this many spaces at once. */
const MOST_SPACES = 200;

/**
 * Who goes through paying without money (101), and the switch over all of them. Next to a person
 * with a plan stands what that plan has to hold for every space that has a tariff now.
 */
export function BillingTrialCard({
  tariffs,
  client = billingTrialAdminApi
}: {
  tariffs: AdminTariffRow[];
  client?: BillingTrialAdminClient;
}) {
  const { t, language } = useI18n();
  const headingId = useId();
  const emailId = useId();
  const [trials, setTrials] = useState<BillingTrials | null>(null);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    client.read().then(
      reply => active && setTrials(reply),
      () => undefined
    );
    return () => {
      active = false;
    };
  }, [client]);

  const change = async (act: () => Promise<BillingTrials | null>) => {
    setBusy(true);
    setProblem(null);
    try {
      const reply = await act();
      if (reply) setTrials(reply);
      return reply !== null;
    } catch (error) {
      setProblem(teamErrorMessageFor(error, t));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const add = async () => {
    const address = email.trim();
    const added = await change(async () => {
      const known = tariffs.find(row => row.ownerEmail.toLowerCase() === address.toLowerCase());
      const id = known?.ownerId ?? (await client.find(address));
      if (id) return client.setPerson(id, true);
      setProblem(t('adminReleaseTestersUnknown'));
      return null;
    });
    if (added) setEmail('');
  };

  const paid = useMemo(
    () => [
      ...new Set(
        tariffs.flatMap(row =>
          row.teamId && !row.revokedAt && (row.state === 'active' || row.state === 'grace')
            ? [row.teamId]
            : []
        )
      )
    ],
    [tariffs]
  );
  // A server without the trial has no card.
  if (!trials) return null;
  return (
    <Card className="admin-card" aria-labelledby={headingId}>
      <div className="admin-card-heading">
        <h3 id={headingId}>{t('adminTrialTitle')}</h3>
        <Switch
          checked={trials.enabled}
          disabled={busy}
          aria-label={t('adminTrialTitle')}
          onChange={on => void change(() => client.setEnabled(on))}
        />
      </div>
      <form
        className="release-testers-form"
        onSubmit={event => {
          event.preventDefault();
          void add();
        }}
      >
        <FormField label={t('adminReleaseTestersEmail')} htmlFor={emailId}>
          <Input
            id={emailId}
            type="email"
            autoComplete="off"
            value={email}
            onChange={event => setEmail(event.target.value)}
          />
        </FormField>
        <Button type="submit" color="primary" loading={busy} disabled={!email.trim()}>
          {t('adminReleaseTestersAdd')}
        </Button>
      </form>
      {problem && (
        <Alert color="error" live="alert">
          {problem}
        </Alert>
      )}
      {trials.people.length > 0 && (
        <Table
          size="sm"
          className="admin-table"
          // Floors, so a phone scrolls the table in its frame instead of cutting «Порахувати».
          columns="minmax(180px, 2fr) minmax(180px, 2fr) minmax(max-content, 2fr) auto"
          aria-labelledby={headingId}
        >
          <TableHeader>
            <TableHeaderCell>{t('email')}</TableHeaderCell>
            <TableHeaderCell>{t('billingPlan')}</TableHeaderCell>
            <TableHeaderCell>{t('adminTrialNeeds')}</TableHeaderCell>
            <TableHeaderCell>
              <span className="sr-only">{t('adminReleaseTestersRemove')}</span>
            </TableHeaderCell>
          </TableHeader>
          {trials.people.map(person => (
            <TableRow key={person.userId}>
              <TableCell>{person.email}</TableCell>
              <TableCell>
                {person.planCode && person.endsOn
                  ? [
                      person.spaceName,
                      t('billingPlanUntil', {
                        plan: planTitle(language, person.planCode),
                        date: formatTariffShortDay(person.endsOn, language)
                      })
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  : '—'}
              </TableCell>
              <TableCell>
                <Needs person={person} tariffs={tariffs} paid={paid} client={client} />
              </TableCell>
              <TableCell>
                <Button
                  size="sm"
                  color="neutral"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void change(() => client.setPerson(person.userId, false))}
                >
                  {t('adminReleaseTestersRemove')}
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </Table>
      )}
    </Card>
  );
}

function Needs({
  person,
  tariffs,
  paid,
  client
}: {
  person: TrialPerson;
  tariffs: AdminTariffRow[];
  paid: string[];
  client: BillingTrialAdminClient;
}) {
  const { t, language } = useI18n();
  const [needs, setNeeds] = useState<CrewAmount | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // Before the first «payment» the plan will be on the space they have.
  const home = person.teamId ?? tariffs.find(row => row.ownerId === person.userId)?.teamId ?? null;
  const count = useCallback(async () => {
    if (!home) return;
    setBusy(true);
    setFailed(false);
    try {
      setNeeds(await client.needs(home, paid.filter(id => id !== home).slice(0, MOST_SPACES)));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }, [client, home, paid]);
  if (!home) return <>—</>;
  if (needs)
    return (
      <span className="numeric">
        {[
          t('billingGb', { n: needs.gb }),
          counted(language, 'buyer', needs.buyers),
          counted(language, 'helper', needs.helpers)
        ].join(' · ')}
      </span>
    );
  return (
    <Button size="sm" color="neutral" variant="outline" loading={busy} onClick={() => void count()}>
      {t(failed ? 'retry' : 'adminTrialCount')}
    </Button>
  );
}
