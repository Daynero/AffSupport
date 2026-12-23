import {
  DEFAULT_UPDATE_POLICY,
  parseUpdatePolicy,
  type UpdatePolicy
} from '../updates/update-reminder';

type Answer = PromiseLike<{ data: unknown; error: unknown }>;

/**
 * 098: how insistent the update reminder is, as an administrator set it. A page that cannot
 * read it (no migration yet, no network) reminds by the defaults: the reminder matters most
 * exactly where something is out of date.
 */
export async function fetchUpdatePolicy(
  rpc: (name: 'app_update_policy') => Answer
): Promise<UpdatePolicy> {
  try {
    const { data, error } = await rpc('app_update_policy');
    return error ? DEFAULT_UPDATE_POLICY : parseUpdatePolicy(data);
  } catch {
    return DEFAULT_UPDATE_POLICY;
  }
}
