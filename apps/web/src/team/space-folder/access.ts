import { FunctionsHttpError } from '@supabase/supabase-js';
import { requireSupabaseClient, withFreshSession } from '../../lib/supabase';

/**
 * What the server says of «Відкрити як папку» for this person in this space. Only it knows the
 * right, the plan, where the files of the space live and whether the feature is on at all, so the
 * page asks and decides nothing by itself.
 *
 * `blocked` is a right that is there and a plan that has run out: a folder that is already on this
 * Mac stays, and a new one is not offered.
 */
export const SPACE_FOLDER_ACCESS = ['available', 'blocked', 'off', 'no_right'] as const;
export type SpaceFolderAccess = (typeof SPACE_FOLDER_ACCESS)[number];

/** A refusal of the server by its own code. `null`: there was no answer at all. */
export class SpaceFolderServerError extends Error {
  constructor(
    readonly code: string,
    readonly status: number | null
  ) {
    super(code);
  }
}

async function refusalOf(error: unknown): Promise<SpaceFolderServerError> {
  const response = error instanceof FunctionsHttpError ? (error.context as unknown) : null;
  if (!(response instanceof Response)) return new SpaceFolderServerError('NO_ANSWER', null);
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => null);
  const code = (body as { error?: unknown } | null)?.error;
  return new SpaceFolderServerError(
    typeof code === 'string' ? code : `HTTP_${response.status}`,
    response.status
  );
}

/** One of the requests a page makes in the session of the person. */
export async function callSpaceFolder(
  path: 'available' | 'mount' | 'sign-out',
  body: Readonly<Record<string, unknown>>
): Promise<unknown> {
  const invoke = async (token?: string) => {
    const { data, error } = await requireSupabaseClient().functions.invoke<unknown>(
      `space-folder/${path}`,
      { body, ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}) }
    );
    return { data, error: error ? await refusalOf(error) : null };
  };
  const { data, error } = await withFreshSession(() => invoke(), { retryWithToken: invoke });
  if (error) throw error;
  return data;
}

export async function askSpaceFolder(team: string): Promise<SpaceFolderAccess> {
  const answer = (await callSpaceFolder('available', { team })) as { folder?: unknown } | null;
  const known = SPACE_FOLDER_ACCESS.find(value => value === answer?.folder);
  // An answer of another version is not a yes.
  if (!known) throw new SpaceFolderServerError('INVALID_RESPONSE', null);
  return known;
}
