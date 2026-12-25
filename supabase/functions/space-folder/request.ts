/**
 * What a request to `space-folder` may look like, and what the routes get to work with. Everything here
 * happens before the database is asked: a broken field is a 400 that names it.
 */
import type { SpaceR2 } from '../_shared/r2-space.ts';
import { parseJsonBody } from '../_shared/validation.ts';
import type { SpaceReadGrantConfig } from '../space-storage/read.ts';
import { refusal, UNAUTHORIZED, type Reply } from './answers.ts';

export const HOST_HASH_HEADER = 'x-soty-host-hash';

/** The part of the bucket a folder uses. */
export type SpaceFolderBucket = Pick<
  SpaceR2,
  'createMultipart' | 'signPart' | 'listParts' | 'completeMultipart' | 'abortMultipart' | 'head'
>;

export interface SpaceFolderDeps {
  rpc: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  /** The person of the session in this request; null when there is none. */
  person: (request: Request) => Promise<string | null>;
  /** The CORS headers for the page that asks; null when it is not a page of Soty. */
  cors: (request: Request) => Record<string, string> | null;
  pause: (ms: number) => Promise<unknown>;
  log: (entry: Record<string, unknown>) => void;
  /** The bucket of the spaces; null where none is configured. */
  bucket: () => SpaceFolderBucket | null;
  /** What signs the address of a file; null where none is configured. */
  grants: () => Promise<SpaceReadGrantConfig | null>;
}

export type Route = (request: Request, url: URL, deps: SpaceFolderDeps) => Promise<Reply>;

/** The database did not answer. Its message can hold what must not be logged, so only the code is kept. */
export class SpaceFolderDatabaseError extends Error {
  constructor(readonly code: string | undefined) {
    super('SPACE_FOLDER_DATABASE');
    this.name = 'SpaceFolderDatabaseError';
  }
}

/** A request that is refused before the database is asked. */
export class Refused extends Error {
  constructor(readonly reply: Reply) {
    super('REFUSED');
  }
}
export const badField = (field: string) => new Refused(refusal(400, 'BAD_FIELD', { field }));

export const TOKEN = /^[\w-]{43,128}$/u;
export const HASH = /^[0-9a-f]{64}$/u;
export const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
export const INSTALLATION = /^[\w.:-]{8,128}$/u;
export const OP = INSTALLATION;
/** What a database can keep at all: no control characters, no half of a pair. The rest it judges itself. */
const NAME = /^[^\p{Cc}\p{Cs}/]{1,4096}$/u;

export function text(value: unknown, form: RegExp, field: string): string {
  if (typeof value !== 'string' || !form.test(value)) throw badField(field);
  return value;
}
export function count(value: unknown, field: string, most = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > most)
    throw badField(field);
  return value;
}
export function flag(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw badField(field);
  return value;
}
/** The clock on the wall of the person, `2026-12-24T15:04:05`: it has no zone, and none is wanted. */
export function localTime(value: unknown, field: string): string {
  const time = text(value, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/u, field);
  const read = new Date(`${time}Z`);
  // The thirtieth of February would become the second of March.
  if (Number.isNaN(read.getTime()) || !read.toISOString().startsWith(time)) throw badField(field);
  return time;
}
export function newName(value: unknown): string {
  if (typeof value !== 'string' || !NAME.test(value)) throw new Refused(refusal(400, 'BAD_NAME'));
  return value;
}
/** The key of an intent. Without one a lost answer would end in a second change. */
export function intent(value: unknown): string {
  if (typeof value !== 'string' || !OP.test(value)) throw new Refused(refusal(400, 'OP_REQUIRED'));
  return value;
}
/** A field that may be left out. */
export const optional = <T>(value: unknown, read: (value: unknown) => T): T | null =>
  value === undefined || value === null ? null : read(value);

/** A number of the journal in a query: digits only, because `Number` reads '' and '1e3' too. */
export function digits(value: string | null, field: string): number {
  if (value === null || !/^\d{1,16}$/u.test(value)) throw badField(field);
  return count(Number(value), field);
}

export async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function jsonBody(
  request: Request,
  maximumBytes?: number
): Promise<Record<string, unknown>> {
  const body = await parseJsonBody(request, maximumBytes);
  if (!body.ok) throw new Refused(refusal(400, 'BAD_JSON'));
  return body.value;
}

export const hostHash = (request: Request) =>
  text(request.headers.get(HOST_HASH_HEADER), HASH, HOST_HASH_HEADER);

/** The two halves of a pass, as the database wants them. */
export async function pass(request: Request) {
  const token = /^Bearer (\S+)$/u.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!token || !TOKEN.test(token)) throw new Refused(UNAUTHORIZED);
  return { p_token_hash: await sha256(token), p_host_hash: hostHash(request) };
}
