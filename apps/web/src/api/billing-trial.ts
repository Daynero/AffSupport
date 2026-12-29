import { parseBillingOverview, type BillingOverview } from '@video-compressor/shared';
import { requireSupabaseClient, withFreshSession } from '../lib/supabase';
import { untypedTeamRpc } from './team';

/** What the head on the trial (101) says became of the payment, instead of a provider. */
export type BillingTrialAction = 'pay' | 'fail' | 'pending' | 'half' | 'refund';

export interface BillingTrialClient {
  /** True when the press was taken; the invoice itself is read as after any payment. */
  play: (invoice: string, action: BillingTrialAction) => Promise<boolean>;
  /** The plan as if these days had already gone by. */
  rewind: (days: 1 | 7) => Promise<BillingOverview>;
}

export const billingTrialApi: BillingTrialClient = {
  play: async (invoiceId, action) => {
    const { data, error } = await withFreshSession(() =>
      requireSupabaseClient().functions.invoke<{ ok?: unknown } | null>('billing', {
        body: { trial: { invoiceId, action } }
      })
    );
    if (error) throw error;
    return data?.ok === true;
  },
  rewind: async days =>
    parseBillingOverview(await untypedTeamRpc('billing_trial_rewind', { p_days: days }))
};
