/**
 * The bytes of a file: up to R2 by parts, and down from the worker of the files.
 *
 * No byte passes through here. A computer PUTs every part straight to R2, at an address signed together
 * with the MD5 of the part, so a damaged part is refused there. The parts gather under the final key of
 * the content, and nothing is visible at that key until `/uploads/complete` has read from R2 what really
 * came and found that it is what was declared.
 *
 * R2 and the database cannot change in one step, so each step here may be the last one that happened:
 *   - nothing of an upload is remembered here: every request asks the database and then R2;
 *   - R2 no longer knows the parts: either they are a whole object already, and only the row is missing, or
 *     its bucket has thrown them away. Then this upload is over, with its room free, and the program hears
 *     UPLOAD_EXPIRED; asked by `/uploads` it starts from its first part instead;
 *   - a new upload in R2 counts only when the database has taken it; the other one is aborted.
 */
import type { SpaceListedPart } from '../_shared/r2-space.ts';
// @deno-types="../../../packages/shared/dist/team/material-category.d.ts"
import { classifyMaterial } from '../../../packages/shared/dist/team/material-category.js';
// @deno-types="../../../packages/shared/dist/team/space-read-grant.d.ts"
import { signSpaceReadGrant } from '../../../packages/shared/dist/team/space-read-grant.js';
// @deno-types="../../../packages/shared/dist/team/space-storage.d.ts"
import {
  SPACE_STORAGE_LIMITS,
  spaceFilesUrl,
  spacePartRange
} from '../../../packages/shared/dist/team/space-storage.js';
import { TeamFunctionError } from '../_shared/errors.ts';
import { isRecord } from '../_shared/validation.ts';
import { verifyListedParts } from '../space-storage/uploads.ts';
import { NO_STORAGE, replyTo, type Reply } from './answers.ts';
import {
  badField,
  count,
  flag,
  HASH,
  intent,
  jsonBody,
  localTime,
  newName,
  optional,
  pass,
  Refused,
  SpaceFolderDatabaseError,
  text,
  UUID,
  type Route,
  type SpaceFolderBucket,
  type SpaceFolderDeps
} from './request.ts';

const MD5 = /^[0-9a-f]{32}$/u;

/** An upload as the database has it: `space_upload_session`. */
interface Session {
  id: string;
  key: string;
  r2Upload: string | null;
  bytes: number;
  contentId: string;
  partBytes: number;
  partCount: number;
  name: string;
  contentType: string;
  expiresAt: string;
}

function readSession(answer: Record<string, unknown>): Session {
  const { uploadId, objectKey, r2UploadId, declaredContentId, partBytes, partCount } = answer;
  const { name, contentType, expiresAt } = answer;
  const bytes = Number(answer.declaredBytes);
  if (
    typeof uploadId !== 'string' ||
    typeof objectKey !== 'string' ||
    (r2UploadId !== null && typeof r2UploadId !== 'string') ||
    typeof declaredContentId !== 'string' ||
    typeof partBytes !== 'number' ||
    typeof partCount !== 'number' ||
    typeof name !== 'string' ||
    typeof contentType !== 'string' ||
    typeof expiresAt !== 'string' ||
    !Number.isSafeInteger(bytes)
  )
    throw new TeamFunctionError('INVALID_RESPONSE');
  return {
    id: uploadId,
    key: objectKey,
    r2Upload: r2UploadId,
    bytes,
    contentId: declaredContentId,
    partBytes,
    partCount,
    name,
    contentType,
    expiresAt
  };
}

/** One request of a program about one upload. */
interface Work {
  deps: SpaceFolderDeps;
  bucket: SpaceFolderBucket;
  signal: AbortSignal;
  pass: { p_token_hash: string; p_host_hash: string };
}

function work(request: Request, deps: SpaceFolderDeps, args: Work['pass']): Work {
  const bucket = deps.bucket();
  // Before the database keeps room for bytes that have nowhere to go.
  if (!bucket) throw new Refused(NO_STORAGE);
  return { deps, bucket, signal: request.signal, pass: args };
}

const missing = (have: number[]) => replyTo({ kind: 'refused', reason: 'PARTS_MISSING', have });
const numbers = (parts: readonly SpaceListedPart[]) => parts.map(part => part.partNumber);
const every = ({ partCount }: Session) =>
  Array.from({ length: partCount }, (_, index) => index + 1);

/** What tidies up may fail: the parts die in R2 by themselves, and the sweeper settles the room. */
async function tidy({ deps }: Work, action: () => Promise<unknown>) {
  try {
    await action();
  } catch (error) {
    const known = error instanceof TeamFunctionError || error instanceof SpaceFolderDatabaseError;
    deps.log({ tidy: 'upload', code: known ? error.code : undefined });
  }
}

/** R2 lets go of the parts, and only then the room they took is free. */
const release = (at: Work, session: Session) =>
  tidy(at, async () => {
    if (session.r2Upload) await at.bucket.abortMultipart(session.key, session.r2Upload, at.signal);
    await at.deps.rpc('service_settle_space_uncertain_upload', {
      p_upload: session.id,
      p_closed: true
    });
  });

type Standing = { session: Session } | { reply: Reply };

/**
 * An upload that is over leaves its room before the program hears about it: it comes back at once with a
 * new `op`, and must not find the space full of its own file.
 */
async function standing(at: Work, answer: unknown): Promise<Standing> {
  if (isRecord(answer) && answer.kind === 'session') return { session: readSession(answer) };
  if (!isRecord(answer) || answer.kind !== 'close') return { reply: replyTo(answer) };
  await release(at, readSession(answer));
  return { reply: replyTo({ kind: 'refused', reason: answer.reason }) };
}

const ask = async (at: Work, id: string, args: Record<string, unknown> = {}) =>
  standing(
    at,
    await at.deps.rpc('service_space_folder_upload_session', { ...at.pass, p_id: id, ...args })
  );

/** The upload starts from its first part, in place of what R2 had or no longer has. */
async function restart(at: Work, session: Session): Promise<Standing> {
  const opened = await at.bucket.createMultipart(session.key, session.contentType, at.signal);
  let counts: string | null = null;
  try {
    const now = await ask(at, session.id, { p_r2_upload: opened, p_r2_before: session.r2Upload });
    if ('session' in now) counts = now.session.r2Upload;
    return now;
  } finally {
    for (const other of new Set([opened, session.r2Upload]))
      if (other && other !== counts)
        await tidy(at, () => at.bucket.abortMultipart(session.key, other, at.signal));
  }
}

/** The whole object is there: only a verified upload ever ends under the key of its content. */
const isWhole = async (at: Work, session: Session) =>
  (await at.bucket.head(session.key, at.signal))?.bytes === session.bytes;

/** R2 has thrown this upload away. The program begins a new one, unless somebody has already done so here. */
const giveUp = (at: Work, session: Session) => ask(at, session.id, { p_lost: session.r2Upload });

/**
 * The parts R2 has; `whole` when they are one object already, `none` when R2 was never asked for an upload
 * and `lost` when it no longer knows the one it had.
 */
async function held(
  at: Work,
  session: Session
): Promise<SpaceListedPart[] | 'whole' | 'none' | 'lost'> {
  if (!session.r2Upload) return 'none';
  try {
    return await at.bucket.listParts(session.key, session.r2Upload, at.signal);
  } catch (error) {
    if (!(error instanceof TeamFunctionError) || error.code !== 'NOT_FOUND') throw error;
    return (await isWhole(at, session)) ? 'whole' : 'lost';
  }
}

/** Without a part of another size than its place has: it is to be sent again. */
const sound = (session: Session, parts: readonly SpaceListedPart[]) =>
  parts.filter(
    ({ partNumber, bytes }) =>
      partNumber <= session.partCount && bytes === spacePartRange(session.bytes, partNumber).bytes
  );

/** Where the upload stands in R2, and the database knows it too: a new part gives it another day. */
async function progress(
  at: Work,
  session: Session,
  whenLost: typeof restart
): Promise<{ session: Session; have: number[] } | { reply: Reply }> {
  const parts = await held(at, session);
  if (parts === 'whole') return { session, have: every(session) };
  const have = typeof parts === 'string' ? [] : numbers(sound(session, parts));
  const now =
    typeof parts === 'string'
      ? await (parts === 'none' ? restart : whenLost)(at, session)
      : await ask(at, session.id, { p_have: have.length });
  if ('reply' in now) return now;
  // Somebody else has started it over between the two questions, so these parts are of the old one.
  return { session: now.session, have: now.session.r2Upload === session.r2Upload ? have : [] };
}

export const startUpload: Route = async (request, _url, deps) => {
  const args = await pass(request);
  const body = await jsonBody(request);
  const name = newName(body.name);
  const contentType = mediaType(body.contentType);
  const asked = {
    ...args,
    p_op: intent(body.op),
    p_parent: text(body.parent, UUID, 'parent'),
    p_name: name,
    p_bytes: count(body.size, 'size'),
    p_content_v: text(body.contentId, HASH, 'contentId'),
    p_content_type: contentType,
    p_saved_at: localTime(body.savedAt, 'savedAt'),
    p_file: fileOf(name, contentType),
    p_item: optional(body.itemId, value => text(value, UUID, 'itemId')),
    p_base_v: optional(body.baseContentV, value => text(value, HASH, 'baseContentV')),
    p_may_exist: optional(body.mayAlreadyExist, value => flag(value, 'mayAlreadyExist')) ?? false
  };
  const at = work(request, deps, args);
  const first = await standing(at, await deps.rpc('service_space_folder_upload', asked));
  if ('reply' in first) return first.reply;
  const now = await progress(at, first.session, restart);
  if ('reply' in now) return now.reply;
  const { id, partBytes, partCount, expiresAt } = now.session;
  return { status: 200, body: { id, partSize: partBytes, partCount, have: now.have, expiresAt } };
};

export const signParts: Route = async (request, _url, deps) => {
  const args = await pass(request);
  const body = await jsonBody(request);
  const id = text(body.id, UUID, 'id');
  const { parts } = body;
  if (!Array.isArray(parts) || !parts.length || parts.length > SPACE_STORAGE_LIMITS.partUrlBatch)
    throw badField('parts');
  const wanted = parts.map((part: unknown) => {
    if (!isRecord(part)) throw badField('parts');
    return { n: count(part.n, 'parts'), md5: text(part.md5, MD5, 'md5') };
  });
  const at = work(request, deps, args);
  const first = await ask(at, id);
  if ('reply' in first) return first.reply;
  if (wanted.some(({ n }) => n < 1 || n > first.session.partCount)) throw badField('parts');
  const now = await progress(at, first.session, giveUp);
  if ('reply' in now) return now.reply;
  const { key, r2Upload, partCount, expiresAt } = now.session;
  const { have } = now;
  // All of it is there. An address to send it once more would lead nowhere.
  if (have.length === partCount || !r2Upload)
    return { status: 200, body: { parts: [], have, expiresAt } };
  const signed = await Promise.all(
    wanted.map(async ({ n, md5 }) => ({
      n,
      url: (await at.bucket.signPart(key, r2Upload, n, md5)).url
    }))
  );
  return { status: 200, body: { parts: signed, have, expiresAt } };
};

export const completeUpload: Route = async (request, _url, deps) => {
  const args = await pass(request);
  const body = await jsonBody(request);
  const id = text(body.id, UUID, 'id');
  const parent = optional(body.parent, value => text(value, UUID, 'parent'));
  const at = work(request, deps, args);
  const finish = async (session: Session | null, md5: string | null = null) => {
    const answer = await deps.rpc('service_space_folder_upload_finish', {
      ...args,
      p_id: id,
      p_file: session ? fileOf(session.name, session.contentType) : {},
      p_parent: parent,
      p_md5: md5
    });
    const end = await standing(at, answer);
    if ('session' in end) throw new TeamFunctionError('INVALID_RESPONSE');
    return end.reply;
  };

  const first = await ask(at, id);
  if ('reply' in first)
    // Done before, and the answer was lost: here it is again.
    return first.reply.body.error === 'UPLOAD_DONE' ? finish(null) : first.reply;
  const { session } = first;
  /** `reply` when the same upload goes on, from its first part. */
  const fromTheFirst = async (how: typeof restart, reply: Reply) => {
    const now = await how(at, session);
    return 'reply' in now ? now.reply : reply;
  };

  const parts = await held(at, session);
  if (parts === 'whole') return finish(session);
  if (parts === 'lost') return fromTheFirst(giveUp, missing([]));
  if (parts === 'none' || !session.r2Upload) return fromTheFirst(restart, missing([]));
  const have = numbers(sound(session, parts));
  if (have.length < session.partCount) {
    const now = await ask(at, id, { p_have: have.length });
    return 'reply' in now ? now.reply : missing(have);
  }
  const verified = await verifyListedParts(
    {
      partCount: session.partCount,
      declaredBytes: BigInt(session.bytes),
      declaredContentId: session.contentId
    },
    parts
  );
  // The parts are not the file that was declared, and nobody can say which of them is wrong.
  if (!verified.ok) return fromTheFirst(restart, replyTo({ kind: 'refused', reason: 'CHECKSUM' }));
  try {
    await at.bucket.completeMultipart(session.key, session.r2Upload, verified.parts, at.signal);
  } catch (error) {
    if (!(error instanceof TeamFunctionError) || error.code !== 'NOT_FOUND') throw error;
    // The same request on another connection was faster, or the parts are gone.
    if (!(await isWhole(at, session))) return fromTheFirst(giveUp, missing([]));
  }
  // Of several parts R2 knows no MD5 of the whole file.
  return finish(session, verified.parts.length === 1 ? verified.parts[0]!.etag : null);
};

export const abortUpload: Route = async (request, _url, deps) => {
  const args = await pass(request);
  const id = text((await jsonBody(request)).id, UUID, 'id');
  const at = work(request, deps, args);
  const answer = await deps.rpc('service_space_folder_upload_drop', { ...args, p_id: id });
  if (!isRecord(answer) || answer.kind !== 'close') return replyTo(answer);
  await release(at, readSession(answer));
  return { status: 200, body: {} };
};

/** The address leads to the worker of the files, which answers `Range`; it is for this person only. */
export const download: Route = async (request, _url, deps) => {
  const args = await pass(request);
  const body = await jsonBody(request);
  const asked = {
    ...args,
    p_id: text(body.id, UUID, 'id'),
    p_content_v: optional(body.contentV, value => text(value, HASH, 'contentV'))
  };
  const answer = await deps.rpc('service_space_folder_download', asked);
  const reply = replyTo(answer);
  if (reply.status !== 200) return reply;
  const { item, grant } = reply.body;
  if (
    !isRecord(item) ||
    typeof item.contentV !== 'string' ||
    !isRecord(grant) ||
    typeof grant.team !== 'string' ||
    typeof grant.person !== 'string' ||
    typeof grant.accessEpoch !== 'string'
  )
    throw new TeamFunctionError('INVALID_RESPONSE');
  const config = await deps.grants();
  if (!config) return NO_STORAGE;
  const issuedAt = Math.floor(Date.now() / 1000);
  const expiresAt = issuedAt + SPACE_STORAGE_LIMITS.readGrantTtlSeconds;
  const signed = await signSpaceReadGrant(
    {
      environment: config.environment,
      keyVersion: config.keyVersion,
      teamId: grant.team,
      userId: grant.person,
      accessEpoch: BigInt(grant.accessEpoch),
      issuedAt,
      expiresAt
    },
    config.key
  );
  const url = spaceFilesUrl({
    filesOrigin: config.filesOrigin,
    teamId: grant.team,
    contentId: item.contentV,
    grant: signed
  });
  return { status: 200, body: { item, url, expiresAt: new Date(expiresAt * 1000).toISOString() } };
};

/** What the computer calls the type, when it is one; it decides nothing but the category. */
function mediaType(value: unknown): string {
  const type = typeof value === 'string' ? value.split(';', 1)[0]!.trim().toLowerCase() : '';
  return /^[a-z0-9][a-z0-9.+-]{0,63}\/[a-z0-9][a-z0-9.+-]{0,127}$/u.test(type)
    ? type
    : 'application/octet-stream';
}

/** The kind of a file for its row in the space, the same one the web would find. */
function fileOf(name: string, contentType: string) {
  const { category, source, normalizedExtension } = classifyMaterial({
    kind: 'file',
    mimeType: contentType,
    fileExtension: /\.([^./]{1,32})$/u.exec(name)?.[1] ?? null
  });
  return {
    category,
    classificationSource: source === 'inspected_landing' ? 'fallback' : source,
    fileExtension: normalizedExtension
  };
}
