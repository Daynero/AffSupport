import {
  SPACE_STORAGE_LIMITS,
  normalizePartEtag,
  spaceContentId,
  spaceMd5HexToBase64,
  spacePartBytes,
  spacePartCount,
  spacePartRange
} from '@video-compressor/shared';
import type {
  SpaceAdmitResult,
  SpaceDerivativeVariant,
  SpaceIngress,
  SpaceMaterialSnapshot,
  SpacePartUrl
} from '@video-compressor/shared';
import { rememberSpaceMaterials, spaceStorageApi } from '../../api/space-storage';
import { TeamApiError } from '../../api/team';
import { isPause, overPause } from '../../api/over-pause';
import { relaySpacePart, spacePartRelayReady } from '../../api/client';
import {
  privateCacheActor,
  privateCacheActorEpoch,
  registerPrivateCache
} from '../private-cache-scope';
import {
  defaultSpacePartHasher,
  readSpaceRange,
  spaceCanceled,
  type SpacePartHasher,
  type SpaceUploadSource
} from './spaceHash';
import {
  indexedDbSpaceUploadJournal,
  spaceUploadJournalKey,
  type SpaceUploadJournal,
  type SpaceUploadJournalEntry
} from './spaceUploadJournal';
import { makeSpaceDerivatives, type SpaceDerivativeMaker } from './spaceDerivatives';

export type { SpaceUploadSource } from './spaceHash';

/**
 * 057 T045: one file into an R2 space, straight to R2 (research R3, FR-039).
 *
 * 1. Every part's MD5 is made in a Web Worker and the content id derived from them, so the
 *    server can answer «already there» before a byte moves.
 * 2. Admit. A session names the parts (their size follows from the file's size alone, as on the
 *    server) and the derivatives the server wants of this file.
 * 3. Up to eight parts at a time go to R2 on URLs signed with their `Content-MD5`; R2 refuses a
 *    damaged one. Each acknowledged part is journaled in IndexedDB: a lost network waits for it
 *    to come back, and a reload (or the same file chosen again) resumes with the missing parts.
 * 4. Meanwhile the browser makes the file's pictures from the local file (T047) and stages them
 *    as part of the same commit. A picture that fails never fails the upload.
 * 5. Complete with the ETags R2 returned; the server recomputes the content id from R2's own list.
 *
 * Cancel closes the multipart. A refusal that cannot change (the content does not match, the
 * session is over) forgets the journal; anything else keeps it for the next attempt.
 *
 * When the browser cannot reach R2 at all (a VPN, a blocker, Safari) and this computer's Soty is
 * here, the parts go through Soty instead — once, for the rest of the upload (`PartRoute`).
 */

const PART_URL_MARGIN_MS = 30_000;
/** Waits between attempts of one part while the network is away (then it waits for `online`). */
const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];
/**
 * Network failures of one part, with R2 never having answered this upload, after which the parts
 * move to this computer's Soty: the first attempt and the one a second later. What cuts a
 * browser off R2 — a VPN, a blocker, Safari, a refused origin — fails at once and every time,
 * so a second failure a second apart already says it, and switching then costs ~1.5 s instead
 * of the minute the whole ladder takes. A network that is merely away is waited for (`online`)
 * before each try, and a link that drops mid-upload has had answers, so neither switches here:
 * they take the whole ladder, and only at its end ask Soty.
 */
const QUICK_SWITCH_AFTER_FAILURES = 1;

export interface SpaceUploadInput {
  teamId: string;
  /** Null for the space root. */
  parentMaterialId: string | null;
  name: string;
  contentType: string;
  source: SpaceUploadSource;
  idempotencyKey: string;
  ingress?: SpaceIngress;
  onProgress?: (sentBytes: number, totalBytes: number) => void;
  /** The server went away and is asked again; false once it answered, or was given up on. */
  onWaiting?: (waiting: boolean) => void;
  signal?: AbortSignal;
}

export interface SpaceUploadResult {
  materialId: string;
  /** The same content was already there: nothing was sent. */
  reused: boolean;
  material: SpaceMaterialSnapshot | null;
}

export interface SpaceUploadDeps {
  api: Pick<
    typeof spaceStorageApi,
    'admitUpload' | 'partUrls' | 'completeUpload' | 'abortUpload' | 'declareDerivatives'
  >;
  hash: SpacePartHasher;
  journal: SpaceUploadJournal;
  fetch: typeof fetch;
  derivatives: SpaceDerivativeMaker | null;
  parallelParts: number;
  /** Resolves when the network is back (or at once when it never left). */
  online: (signal?: AbortSignal) => Promise<void>;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Waits before the server is asked again after a lost link (`OVER_PAUSE_STEPS_MS`). */
  pauses?: readonly number[];
  actor: () => string | null;
  /** This computer's Soty, for the parts the browser cannot get to R2; null where none is. */
  agent: SpacePartAgent | null;
}

/** What the upload needs of the local Soty to send a part for it (`api/client`). */
export interface SpacePartAgent {
  /** Soty is here, paired, and carries parts. Never throws. */
  ready: () => Promise<boolean>;
  /** R2's answer to the part Soty sent, or null when R2 never answered Soty either. */
  put: (input: {
    url: string;
    contentMd5: string;
    body: Blob;
    signal?: AbortSignal;
  }) => Promise<{ status: number; etag: string | null } | null>;
}

function waitOnline(signal?: AbortSignal): Promise<void> {
  if (typeof navigator === 'undefined' || navigator.onLine !== false) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const done = () => {
      window.removeEventListener('online', onOnline);
      signal?.removeEventListener('abort', onAbort);
    };
    const onOnline = () => {
      done();
      resolve();
    };
    const onAbort = () => {
      done();
      reject(spaceCanceled(signal));
    };
    window.addEventListener('online', onOnline);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(spaceCanceled(signal));
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(spaceCanceled(signal));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

let sharedJournal: SpaceUploadJournal | null = null;
const journalOf = () => (sharedJournal ??= indexedDbSpaceUploadJournal());

/* Another account must never resume this one's upload: a change of account forgets them all. */
let journalActorEpoch = privateCacheActorEpoch();
registerPrivateCache(() => {
  if (privateCacheActorEpoch() === journalActorEpoch) return;
  journalActorEpoch = privateCacheActorEpoch();
  void journalOf().clear();
});

export function defaultSpaceUploadDeps(): SpaceUploadDeps {
  return {
    api: spaceStorageApi,
    hash: defaultSpacePartHasher,
    journal: journalOf(),
    fetch: (input, init) => fetch(input, init),
    derivatives: makeSpaceDerivatives,
    parallelParts: SPACE_STORAGE_LIMITS.browserParallelParts,
    online: waitOnline,
    sleep,
    actor: privateCacheActor,
    agent: { ready: spacePartRelayReady, put: relaySpacePart }
  };
}

class RestartFresh extends Error {}

/**
 * Asks the server through a short pause of it, such as its functions being restarted (2027-01-02:
 * a 502 in the middle of a hundred clips dropped every file it met). Each request may be asked
 * twice: the admit and the complete are known by the upload, a part's URL is only signed again.
 */
function patiently(input: SpaceUploadInput, deps: SpaceUploadDeps) {
  let away = 0;
  return async <T>(ask: () => Promise<T>): Promise<T> => {
    let waits = false;
    try {
      return await overPause(ask, {
        signal: input.signal,
        steps: deps.pauses,
        pause: error => {
          if (!isPause(error)) return false;
          if (!waits && ++away === 1) input.onWaiting?.(true);
          waits = true;
          return true;
        }
      });
    } finally {
      if (waits && --away === 0) input.onWaiting?.(false);
    }
  };
}

/**
 * The browser never got an answer from R2 for a part: every attempt failed before a response
 * (offline, a VPN or antivirus cutting the connection, or CORS refusing this page's origin).
 * That is not «storage is not answering» — the same storage answered the site at that moment —
 * so it carries its own code and sentence. Thrown only when this computer's Soty could not take
 * the parts over either (not here, not paired, too old, or cut off R2 itself); the sentence says
 * what to do — turn the VPN or blocker off, or start Soty. Retryable: when R2 already holds parts
 * the journal is kept for the next attempt, and when it holds none the session is closed.
 *
 * 2026-12-07, prod 1.8.1: the Soty window (`http://127.0.0.1:43120`) was not among the bucket's
 * CORS origins, every PUT failed this way, and a Windows user read «Сховище Soty зараз не
 * відповідає» for each video while the site uploaded fine.
 */
export class SpaceStorageUnreachable extends Error {
  readonly code = 'STORAGE_UNREACHABLE';
  readonly retryable = true;
  constructor() {
    super('STORAGE_UNREACHABLE');
    this.name = 'SpaceStorageUnreachable';
  }
}

/**
 * How this upload's parts reach R2, one for all of them (2026-12-07). The browser first. When it
 * cannot reach R2 at all and this computer's Soty is here, every part still to send goes through
 * Soty — the bytes to the same URLs the server signed for this member's session, which the
 * browser then completes as always. The switch happens once; nothing goes back.
 */
interface PartRoute {
  via: 'browser' | 'agent';
  /** R2 answered this attempt at least once, whatever the status: the way to it works. */
  answered: boolean;
  /** The one «is Soty here» in flight, shared by the parts that failed together. */
  asking: Promise<boolean> | null;
}

/** Moves the upload onto Soty if it is here; true when the parts now go through it. */
function switchToAgent(route: PartRoute, deps: SpaceUploadDeps): Promise<boolean> {
  if (route.via === 'agent') return Promise.resolve(true);
  const agent = deps.agent;
  if (!agent) return Promise.resolve(false);
  route.asking ??= agent.ready().then(
    ready => {
      route.asking = null;
      if (ready) route.via = 'agent';
      return ready;
    },
    () => {
      route.asking = null;
      return false;
    }
  );
  return route.asking;
}

/** Aborted when the caller's signal is (`AbortSignal.any`, which an older Safari lacks). */
function eitherSignal(signal: AbortSignal, halt: AbortController): AbortSignal {
  if (signal.aborted) halt.abort(signal.reason);
  else signal.addEventListener('abort', () => halt.abort(signal.reason), { once: true });
  return halt.signal;
}

/** A file says when it last changed; with its name and size that is what the journal keys on. */
function lastModifiedOf(source: SpaceUploadSource): number | null {
  const value = (source as { lastModified?: unknown }).lastModified;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export async function uploadFileToSpace(
  input: SpaceUploadInput,
  overrides: Partial<SpaceUploadDeps> = {}
): Promise<SpaceUploadResult> {
  const deps = { ...defaultSpaceUploadDeps(), ...overrides };
  const { source, signal } = input;
  const total = source.size;
  if (!Number.isSafeInteger(total) || total < 0) throw new TeamApiError('INVALID_INPUT', false);
  if (total > SPACE_STORAGE_LIMITS.maxObjectBytes)
    throw new TeamApiError('STORAGE_OBJECT_TOO_LARGE', false);
  if (signal?.aborted) throw spaceCanceled(signal);
  const actor = deps.actor();
  const key = actor
    ? spaceUploadJournalKey({
        actorId: actor,
        teamId: input.teamId,
        parentMaterialId: input.parentMaterialId,
        name: input.name,
        size: total,
        lastModified: lastModifiedOf(source)
      })
    : null;
  try {
    return await attempt(input, deps, key, true);
  } catch (failure) {
    if (!(failure instanceof RestartFresh)) throw failure;
    // The journal's hashes no longer match the file (it changed under the same name, size and
    // time): read it again, under a new session.
    return attempt({ ...input, idempotencyKey: crypto.randomUUID() }, deps, key, false);
  }
}

async function attempt(
  input: SpaceUploadInput,
  deps: SpaceUploadDeps,
  key: string | null,
  mayResume: boolean
): Promise<SpaceUploadResult> {
  const { teamId, source, signal } = input;
  const total = source.size;
  const count = spacePartCount(total);
  const patient = patiently(input, deps);
  const saved = key && mayResume ? await deps.journal.get(key) : null;
  const resumed = saved?.teamId === teamId && saved.md5s.length === count ? saved : null;

  const md5s =
    resumed?.md5s ??
    (await deps.hash(source, {
      ...(signal ? { signal } : {}),
      onProgress: () => undefined
    }));
  if (md5s.length !== count) throw new TeamApiError('INVALID_INPUT', false);
  const identity = await spaceContentId(total, md5s);
  if (!identity.ok) throw new TeamApiError('INVALID_INPUT', false);
  const entry: SpaceUploadJournalEntry = {
    key: key ?? '',
    teamId,
    idempotencyKey: resumed?.idempotencyKey ?? input.idempotencyKey,
    md5s,
    contentId: identity.contentId,
    uploadId: resumed?.uploadId ?? null,
    expiresAt: resumed?.expiresAt ?? null,
    etags: resumed && resumed.contentId === identity.contentId ? { ...resumed.etags } : {},
    updatedAt: Date.now()
  };
  const remember = () => (key ? deps.journal.put({ ...entry, updatedAt: Date.now() }) : undefined);
  const forget = () => (key ? deps.journal.delete(key) : undefined);
  await remember();

  const admitted: SpaceAdmitResult = await patient(() =>
    deps.api.admitUpload(
      {
        teamId,
        parentMaterialId: input.parentMaterialId,
        name: input.name,
        contentType: input.contentType,
        bytes: total,
        contentId: identity.contentId,
        ingress: input.ingress ?? 'explorer',
        idempotencyKey: entry.idempotencyKey
      },
      signal
    )
  );
  if (admitted.kind === 'exists') {
    await forget();
    input.onProgress?.(total, total);
    return { materialId: admitted.materialId, reused: true, material: null };
  }
  const uploadId = admitted.uploadId;
  if (admitted.partCount !== count || admitted.partBytes !== spacePartBytes(total)) {
    await deps.api.abortUpload(teamId, uploadId).catch(() => undefined);
    await forget();
    throw new TeamApiError('INVALID_RESPONSE', false);
  }
  if (entry.uploadId !== uploadId) entry.etags = {};
  entry.uploadId = uploadId;
  entry.expiresAt = admitted.expiresAt;
  await remember();

  // The pictures are made from the local file while its parts go; a failure costs only them.
  const pictures =
    deps.derivatives && admitted.derivativeSlots.length > 0 && source instanceof Blob
      ? stagePictures(
          teamId,
          uploadId,
          source,
          input.contentType,
          admitted.derivativeSlots,
          deps,
          patient,
          signal
        )
      : Promise.resolve();

  let completing = false;
  const route: PartRoute = { via: 'browser', answered: false, asking: null };
  try {
    let sent = Object.keys(entry.etags).reduce(
      (sum, part) => sum + spacePartRange(total, Number(part)).bytes,
      0
    );
    input.onProgress?.(sent, total);
    const missing = Array.from({ length: count }, (_, index) => index + 1).filter(
      part => !entry.etags[part]
    );
    for (let first = 0; first < missing.length; first += SPACE_STORAGE_LIMITS.partUrlBatch) {
      const numbers = missing.slice(first, first + SPACE_STORAGE_LIMITS.partUrlBatch);
      const signed = new Map(
        (
          await patient(() =>
            deps.api.partUrls(
              teamId,
              uploadId,
              numbers.map(partNumber => ({ partNumber, md5: md5s[partNumber - 1]! })),
              signal
            )
          )
        ).map(part => [part.partNumber, part])
      );
      const queue = [...numbers];
      // The first part that fails stops its siblings: none of them keeps sending (or retrying)
      // after this attempt has given up, and the journal holds exactly what R2 acknowledged.
      const halt = new AbortController();
      const partSignal = signal ? eitherSignal(signal, halt) : halt.signal;
      let firstFailure: { error: unknown } | null = null;
      const worker = async () => {
        try {
          await sendParts();
        } catch (error) {
          firstFailure ??= { error };
          halt.abort(new Error('HALTED'));
        }
      };
      const sendParts = async () => {
        for (
          let partNumber = queue.shift();
          partNumber !== undefined && !halt.signal.aborted;
          partNumber = queue.shift()
        ) {
          const md5 = md5s[partNumber - 1]!;
          const range = spacePartRange(total, partNumber);
          const resign = async (): Promise<SpacePartUrl> => {
            const [again] = await patient(() =>
              deps.api.partUrls(teamId, uploadId, [{ partNumber, md5 }], signal)
            );
            if (!again || again.partNumber !== partNumber)
              throw new TeamApiError('INVALID_RESPONSE', false);
            signed.set(partNumber, again);
            return again;
          };
          let url = signed.get(partNumber) ?? (await resign());
          if (Date.parse(url.expiresAt) - PART_URL_MARGIN_MS < Date.now()) url = await resign();
          const etag = await putPart(
            {
              url: url.url,
              md5,
              body: () => readSpaceRange(source, range.start, range.end + 1, signal),
              resign: async () => (await resign()).url,
              resumed: resumed !== null,
              signal: partSignal
            },
            route,
            deps
          );
          entry.etags[partNumber] = etag;
          await remember();
          sent += range.bytes;
          input.onProgress?.(sent, total);
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(deps.parallelParts, numbers.length) }, worker)
      );
      if (firstFailure) throw (firstFailure as { error: unknown }).error;
    }
    await pictures;
    if (signal?.aborted) throw spaceCanceled(signal);
    completing = true;
    const material = await completeWithRetry(
      deps,
      patient,
      teamId,
      uploadId,
      Array.from({ length: count }, (_, index) => ({
        partNumber: index + 1,
        etag: entry.etags[index + 1]!
      }))
    );
    await forget();
    rememberSpaceMaterials(teamId, [material]);
    return { materialId: material.id, reused: false, material };
  } catch (failure) {
    await pictures.catch(() => undefined);
    if (failure instanceof RestartFresh) {
      await deps.api.abortUpload(teamId, uploadId).catch(() => undefined);
      await forget();
      throw failure;
    }
    if (signal?.aborted) {
      // Cancel: the multipart is closed and nothing is kept to resume.
      await deps.api.abortUpload(teamId, uploadId).catch(() => undefined);
      await forget();
      throw spaceCanceled(signal);
    }
    if (failure instanceof SpaceStorageUnreachable && Object.keys(entry.etags).length === 0) {
      // R2 holds nothing of this upload: the session is closed, not left open for nobody.
      await deps.api.abortUpload(teamId, uploadId).catch(() => undefined);
      await forget();
      throw failure;
    }
    const final =
      failure instanceof TeamApiError &&
      !failure.retryable &&
      failure.code !== 'TEAM_TRANSPORT_UNAVAILABLE';
    // A complete whose answer was lost may have committed; the session settles on its own and
    // the journal lets the next attempt ask again. A final refusal ends the upload for good.
    if (final && !completing) {
      await deps.api.abortUpload(teamId, uploadId).catch(() => undefined);
      await forget();
    } else if (final) {
      await forget();
    }
    throw failure;
  }
}

/** Makes, declares and stages the pictures the server asked for. Never throws. */
async function stagePictures(
  teamId: string,
  uploadId: string,
  file: Blob,
  contentType: string,
  slots: readonly SpaceDerivativeVariant[],
  deps: SpaceUploadDeps,
  patient: ReturnType<typeof patiently>,
  signal?: AbortSignal
): Promise<void> {
  try {
    const made = await deps.derivatives!(file, {
      contentType,
      slots,
      ...(signal ? { signal } : {})
    });
    const urls = await patient(() =>
      deps.api.declareDerivatives(
        teamId,
        uploadId,
        {
          derivatives: made.derivatives.map(({ blob: _blob, ...declared }) => declared),
          media: made.media,
          unsupported: made.unsupported
        },
        signal
      )
    );
    await Promise.all(
      urls.map(async target => {
        const picture = made.derivatives.find(item => item.variant === target.variant);
        if (!picture) return;
        const response = await deps.fetch(target.url, {
          method: 'PUT',
          headers: { 'Content-MD5': target.contentMd5, 'Content-Type': target.contentType },
          body: picture.blob,
          cache: 'no-store',
          credentials: 'omit',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
          ...(signal ? { signal } : {})
        });
        // A refused picture is simply not there at complete; the server then asks an agent.
        await response.body?.cancel().catch(() => undefined);
      })
    );
  } catch {
    // The file goes up without its pictures; the commit opens an agent job for them.
  }
}

/**
 * One part to its signed URL. A URL R2 refused (400/403: expired, or signed wrong) is re-signed
 * once; a second refusal of a part whose MD5 came from the journal means the file changed since,
 * and the upload starts again. A network failure waits and tries again, the network first; one
 * the browser cannot get past moves the upload onto this computer's Soty (`PartRoute`), and only
 * when Soty is not here either, or cannot reach R2 itself, is it STORAGE_UNREACHABLE.
 */
async function putPart(
  input: {
    url: string;
    md5: string;
    body: () => Promise<Blob>;
    signal?: AbortSignal;
    resign: () => Promise<string>;
    resumed: boolean;
  },
  route: PartRoute,
  deps: SpaceUploadDeps
): Promise<string> {
  const contentMd5 = spaceMd5HexToBase64(input.md5);
  if (!contentMd5) throw new TeamApiError('INVALID_INPUT', false);
  let url = input.url;
  let resigned = false;
  let via = route.via;
  for (let failures = 0; ;) {
    // Another part moved the upload onto Soty: this one follows, with the whole ladder again.
    if (via !== route.via) {
      via = route.via;
      failures = 0;
    }
    let answer: { status: number; etag: string | null } | null;
    try {
      answer =
        via === 'agent' && deps.agent
          ? await deps.agent.put({
              url,
              contentMd5,
              body: await input.body(),
              ...(input.signal ? { signal: input.signal } : {})
            })
          : await browserPut(url, contentMd5, await input.body(), deps, input.signal);
    } catch {
      if (input.signal?.aborted) throw spaceCanceled(input.signal);
      answer = null;
    }
    if (answer === null) {
      // Nothing came back from R2: the network, or a VPN or blocker between it and this side.
      // Another part has meanwhile moved the upload onto Soty: follow it at once.
      if (via !== route.via) continue;
      const delay = RETRY_DELAYS_MS[failures];
      const cutOff = !route.answered && failures >= QUICK_SWITCH_AFTER_FAILURES;
      if (
        via === 'browser' &&
        (cutOff || delay === undefined) &&
        (await switchToAgent(route, deps))
      )
        continue;
      if (delay === undefined) throw new SpaceStorageUnreachable();
      failures += 1;
      await deps.online(input.signal);
      await deps.sleep(delay, input.signal);
      continue;
    }
    route.answered = true;
    const { status } = answer;
    if (status >= 200 && status < 300) {
      // R2 checked the bytes against Content-MD5, so its ETag is that MD5. A missing header
      // (not exposed to the page) is read as that; a different one is not trusted.
      const etag = answer.etag === null ? input.md5 : normalizePartEtag(answer.etag);
      if (etag !== input.md5) throw new TeamApiError('CHECKSUM_MISMATCH', false);
      return etag;
    }
    if (status === 400 || status === 403) {
      if (!resigned) {
        resigned = true;
        url = await input.resign();
        continue;
      }
      if (input.resumed) throw new RestartFresh();
      throw new TeamApiError('STORAGE_UNAVAILABLE', false);
    }
    if (status >= 500 || status === 429 || status === 408) {
      const delay = RETRY_DELAYS_MS[failures];
      if (delay === undefined) throw new TeamApiError('STORAGE_UNAVAILABLE', true);
      failures += 1;
      await deps.sleep(delay, input.signal);
      continue;
    }
    throw new TeamApiError('STORAGE_UNAVAILABLE', false);
  }
}

/** The part from this page straight to R2: R2's status and ETag, or a throw when none came. */
async function browserPut(
  url: string,
  contentMd5: string,
  body: Blob,
  deps: SpaceUploadDeps,
  signal?: AbortSignal
): Promise<{ status: number; etag: string | null }> {
  const response = await deps.fetch(url, {
    method: 'PUT',
    headers: { 'Content-MD5': contentMd5 },
    body,
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    ...(signal ? { signal } : {})
  });
  const answer = { status: response.status, etag: response.headers.get('ETag') };
  await response.body?.cancel().catch(() => undefined);
  return answer;
}

/** Complete is idempotent on the server, so a lost answer is asked again, a few times. */
async function completeWithRetry(
  deps: SpaceUploadDeps,
  patient: ReturnType<typeof patiently>,
  teamId: string,
  uploadId: string,
  parts: { partNumber: number; etag: string }[]
): Promise<SpaceMaterialSnapshot> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await patient(() => deps.api.completeUpload(teamId, uploadId, parts));
    } catch (failure) {
      // A lost link has been waited out already.
      const retry = failure instanceof TeamApiError && failure.code === 'STORAGE_UNAVAILABLE';
      if (!retry || attempt >= 3) throw failure;
    }
  }
}
