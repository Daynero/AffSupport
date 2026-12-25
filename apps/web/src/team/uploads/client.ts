import { requireSupabaseClient } from '../../lib/supabase';
import { analytics } from '../../analytics/service';
import type { TranslationKey } from '../../i18n';

export type Choice = { id: string; name: string };
export type Options = { catalogs: Choice[]; socials: (Choice & { connected: boolean })[] };
export type Receipt = {
  stage: 'new' | 'linked' | 'ready' | 'catalog' | 'feed' | 'rejected' | 'unknown';
  catalog?: string;
  count?: number;
  reason?: string;
  /** Meta's own message for a refused write, shown as Meta wrote it. */
  detail?: string;
};
type Action = 'options' | 'link' | 'connect' | 'disconnect' | 'businesses' | 'create' | 'status';
const errors = {
  token: 'uploadsBadToken',
  permissions: 'uploadsPermissions',
  rejected: 'uploadsRejected',
  unknown: 'uploadsUnknown',
  unavailable: 'uploadsUnavailable',
  forbidden: 'uploadsForbidden',
  invalid: 'uploadsInvalid',
  notReady: 'uploadsNotReady',
  expired: 'uploadsExpired'
} as const satisfies Record<string, TranslationKey>;
function safeCode(value: unknown) {
  return typeof value === 'string' && Object.hasOwn(errors, value)
    ? (value as keyof typeof errors)
    : 'unavailable';
}
export function errorLabel(value: unknown) {
  return errors[safeCode(value)];
}
export async function available(team: string) {
  const { data, error } = await requireSupabaseClient().functions.invoke('meta-uploads', {
    body: { team, action: 'enabled' }
  });
  return !error && data?.enabled === true;
}

export async function request<T>(
  team: string,
  action: Action,
  params: Record<string, string>,
  parent?: string
): Promise<T> {
  const flow = crypto.randomUUID();
  const base = {
    flow_id: flow,
    attempt_id: flow,
    flow_step: 'meta_' + action,
    ...(parent ? { parent_flow_id: parent } : {})
  };
  let result = 'response';
  let cause: keyof typeof errors | undefined;
  try {
    analytics.track('operation_started', base);
  } catch {
    /* optional */
  }
  try {
    const { data, error } = await requireSupabaseClient().functions.invoke('meta-uploads', {
      body: { team, action, ...params }
    });
    if (error || !data || data.error) {
      cause = safeCode(data?.error);
      throw new Error(cause);
    }
    if (['rejected', 'unknown', 'catalog', 'feed'].includes(data.stage))
      cause = safeCode(data.reason ?? (data.stage === 'rejected' ? 'rejected' : 'unknown'));
    if (['new', 'linked', 'ready', 'catalog', 'feed', 'rejected', 'unknown'].includes(data.stage)) {
      result = data.stage === 'rejected' && data.catalog ? 'partial' : data.stage;
    }
    return data as T;
  } catch (error) {
    cause ??= 'unavailable';
    throw error;
  } finally {
    try {
      analytics.track(cause ? 'operation_failed' : 'operation_completed', {
        ...base,
        action_identifier: result,
        outcome: cause ? 'failure' : 'success',
        ...(cause ? { error_code: 'META_' + cause.toUpperCase() } : {})
      });
    } catch {
      /* optional */
    }
  }
}

/**
 * The page behind a connection link: no session, the link's code is the only
 * authority. Never tracked: the flow carries a code and a token.
 */
export async function linkRequest<T>(body: Record<string, string>): Promise<T> {
  const { data, error } = await requireSupabaseClient().functions.invoke('meta-uploads', {
    body
  });
  if (error || !data || data.error) throw new Error(safeCode(data?.error));
  return data as T;
}

/** Meta lets a plain-http redirect through only for localhost. */
export function connectOrigin(origin = location.origin) {
  return origin.replace(/^http:\/\/127\.0\.0\.1(?=[:/]|$)/, 'http://localhost');
}
