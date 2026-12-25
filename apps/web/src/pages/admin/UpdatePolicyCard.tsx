import { useEffect, useId, useState } from 'react';
import { Alert, Button, Card, FormField, Input, InputNumber } from '../../components/ui/index';
import { requireSupabaseClient } from '../../lib/supabase';
import { parseUpdatePolicy, type UpdatePolicy } from '../../updates/update-reminder';
import { useUpdateWords } from '../../updates/update-words';

/** 098: whom Soty reminds of an update every day — the two numbers behind the daily window. */
export function UpdatePolicyCard() {
  const { t } = useUpdateWords();
  const headingId = useId();
  const belowId = useId();
  const daysId = useId();
  const [saved, setSaved] = useState<UpdatePolicy | null>(null);
  const [below, setBelow] = useState('');
  const [days, setDays] = useState(0);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<'load' | 'save' | null>(null);

  useEffect(() => {
    let live = true;
    void requireSupabaseClient()
      .rpc('app_update_policy')
      .then(({ data, error }) => {
        if (!live) return;
        // Saving over a rule nobody has read would replace it unseen: the form stays closed.
        if (error) {
          setProblem('load');
          return;
        }
        const policy = parseUpdatePolicy(data);
        setSaved(policy);
        setBelow(policy.remindBelow ?? '');
        setDays(policy.remindAfterDays);
      });
    return () => {
      live = false;
    };
  }, []);

  const typed = below.trim();
  const next = parseUpdatePolicy({ remindBelow: typed, remindAfterDays: days });
  const invalid = typed !== '' && next.remindBelow === null;
  const same =
    saved !== null &&
    next.remindBelow === saved.remindBelow &&
    next.remindAfterDays === saved.remindAfterDays;

  // An emptied number is not «never»: that is said by 0.
  const ready = !invalid && !same && !Number.isNaN(days);

  const save = async () => {
    setBusy(true);
    setProblem(null);
    const { error } = await requireSupabaseClient().rpc('admin_set_app_update_policy', {
      p_remind_below: typed,
      p_remind_after_days: next.remindAfterDays
    });
    setBusy(false);
    if (error) setProblem('save');
    else setSaved(next);
  };

  return (
    <Card className="admin-card" aria-labelledby={headingId}>
      <div className="admin-card-heading">
        <h3 id={headingId}>{t('adminUpdatePolicyTitle')}</h3>
      </div>
      {saved && (
        <form
          className="release-testers-form update-policy-form"
          onSubmit={event => {
            event.preventDefault();
            if (ready) void save();
          }}
        >
          <FormField
            label={t('adminUpdatePolicyBelow')}
            htmlFor={belowId}
            error={invalid ? t('adminUpdatePolicyExample') : undefined}
          >
            <Input
              id={belowId}
              autoComplete="off"
              value={below}
              placeholder={t('adminUpdatePolicyNobody')}
              invalid={invalid}
              onChange={event => setBelow(event.target.value)}
            />
          </FormField>
          <FormField label={t('adminUpdatePolicyDays')} htmlFor={daysId}>
            <InputNumber id={daysId} value={days} min={0} max={365} onChange={setDays} />
          </FormField>
          <Button type="submit" color="primary" loading={busy} disabled={!ready}>
            {t('adminUpdatePolicySave')}
          </Button>
        </form>
      )}
      {problem && (
        <Alert color="error" live="alert">
          {t(problem === 'load' ? 'adminUpdatePolicyLoadError' : 'adminUpdatePolicyError')}
        </Alert>
      )}
    </Card>
  );
}
