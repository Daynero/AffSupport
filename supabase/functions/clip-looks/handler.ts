import '../_shared/deno-type-dependencies.ts';
// @deno-types="../../../packages/shared/dist/clip-looks.d.ts"
import {
  CLIP_LOOKS_ASK,
  CLIP_LOOKS_BATCH,
  CLIP_LOOKS_SCHEMA,
  CLIP_LOOKS_SYSTEM,
  CLIP_LOOKS_VERSION,
  CLIP_SORT_BATCH,
  CLIP_SORT_SCHEMA,
  CLIP_SORT_SYSTEM,
  CLIP_THEMES_MAX,
  CLIP_THEMES_MIN_CLIPS,
  CLIP_THEMES_SCHEMA,
  CLIP_THEMES_SYSTEM,
  clipLookLabel,
  clipLooksPrice,
  clipSortUserMessage,
  clipThemesUserMessage,
  parseClipLook,
  parseClipLooks,
  parseClipSort,
  parseClipThemes,
  type ClipLook,
  type ClipLooksRequest,
  type ClipThemeName
} from '../../../packages/shared/dist/clip-looks.js';
import { recordModelUsage } from '../_shared/ai-allowance.ts';
import { callUpperUsd } from '../_shared/ai-credits.ts';
import { requireBoughtSpace } from '../_shared/bought-space.ts';
import {
  callStructured,
  type ClaudeModel,
  type ClaudeRequest,
  type StructuredOutcome
} from '../_shared/claude.ts';
import { TeamFunctionError } from '../_shared/errors.ts';
import { runPaidStep, type PaidAnswer, type PaidStepDeps } from '../_shared/paid-step.ts';
import type { SpaceR2 } from '../_shared/r2-space.ts';

/**
 * The AI's eyes on the clips of the inserts (the contract is packages/shared/src/clip-looks.ts).
 *
 * `look` is a paid step: the hover sprites of up to nine clips are read from the space's bucket
 * and described in one call. A batch the model will not or cannot answer is asked again in
 * halves, so one clip costs its neighbours nothing; a clip refused alone is kept as refused and
 * is not paid for. A sprite that cannot be read is kept apart: it says nothing of the clip.
 * What nobody pressed for is limited by the database, whatever the page asks.
 * The clips of a team's inserts are within its tariff (100): the same question, counted against
 * the month of the team instead of anybody's чарунки.
 * `sort` is free: it names the themes of a folder and sorts into them what was looked at.
 */

export const CLIP_LOOKS_FEATURE = 'clip_looks' as const;
export const CLIP_LOOKS_MODEL: ClaudeModel = 'claude-haiku-5-5';
export const CLIP_LOOKS_MAX_TOKENS = 4_000;
/** Nine sprites are about 10 000 tokens; halving may send each picture four times over. */
export const CLIP_LOOKS_MAX_INPUT_TOKENS = 60_000;
export const CLIP_THEMES_MAX_TOKENS = 16_000;
export const CLIP_SORT_MAX_TOKENS = 4_000;
const SORT_PARALLEL = 6;
/** The themes are named from this many clips; those they do not fit get themes of their own. */
export const CLIP_THEMES_SAMPLE = 300;
/**
 * Naming 300 clips took 27 s when measured (2026-12-25). One that takes twice that or fails is tried
 * once more with fewer: the looks were paid for, and are of little use without the themes.
 */
export const CLIP_THEMES_SAMPLE_LESS = 100;
const NAME_TAKES_MS = 55_000;
const NAME_LESS_TAKES_MS = 35_000;
/** A function answers within 150 s: after this no more is asked, and the page calls again. */
const SORT_ASK_UNTIL_MS = 75_000;
const NAME_ASK_UNTIL_MS = 45_000;
/** One sorting call: with the time it may begin at, still within the function's. */
const SORT_TAKES_MS = 55_000;

const JOB_KEY = /^[A-Za-z0-9_-]{8,100}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const CONTENT_ID = /^[0-9a-f]{64}$/u;

type LookRequest = Extract<ClipLooksRequest, { op: 'look' }>;
/** `expectedPrice` and `priceVersion` are null from a client that predates чарунки. */
export type ClipLooksJob =
  | (Omit<LookRequest, 'expectedPrice' | 'priceVersion'> & {
      expectedPrice: number | null;
      priceVersion: string | null;
    })
  | Extract<ClipLooksRequest, { op: 'sort' }>;

export interface ClipLooksDeps extends PaidStepDeps {
  /** The space's bucket; null where it is not set up. */
  bucket: Pick<SpaceR2, 'rangeGet'> | null;
  /** The clock, for the time a call may take. */
  now?: () => number;
}

function invalid(): never {
  throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
}

function unavailable(): never {
  throw new TeamFunctionError('MODEL_UNAVAILABLE', { retryable: true });
}

export function parseClipLooksJob(body: unknown): ClipLooksJob {
  const raw = (body ?? {}) as Record<string, unknown>;
  const id = (value: unknown) =>
    typeof value === 'string' && UUID.test(value) ? value : invalid();
  const teamId = id(raw.teamId);
  const folderId = id(raw.folderId);
  if (raw.op === 'sort') return { op: 'sort', teamId, folderId };
  const { op, contentIds, jobKey } = raw;
  if (
    op !== 'look' ||
    !Array.isArray(contentIds) ||
    contentIds.length < 1 ||
    contentIds.length > CLIP_LOOKS_BATCH ||
    !contentIds.every(value => typeof value === 'string' && CONTENT_ID.test(value)) ||
    new Set(contentIds).size !== contentIds.length ||
    typeof jobKey !== 'string' ||
    !JOB_KEY.test(jobKey)
  )
    invalid();
  return {
    op,
    teamId,
    folderId,
    contentIds: contentIds as string[],
    // Without a clear yes it is not a press, and only the day's few are looked at.
    pressed: raw.pressed === true,
    ...(raw.inserts === true ? { inserts: true as const } : {}),
    jobKey,
    expectedPrice:
      typeof raw.expectedPrice === 'number' && Number.isInteger(raw.expectedPrice)
        ? raw.expectedPrice
        : null,
    priceVersion: typeof raw.priceVersion === 'string' ? raw.priceVersion : null
  };
}

/** A service function of the database; 42501 is the person's lack of the right. */
async function call(
  deps: PaidStepDeps,
  name: string,
  args: Record<string, unknown>
): Promise<unknown> {
  const { data, error } = await deps.serviceRpc(name, args);
  if (!error) return data;
  if (error.code === '42501')
    throw new TeamFunctionError('PERMISSION_DENIED', { retryable: false });
  if ((error.message ?? '').includes('AI_MONTH_EXHAUSTED'))
    throw new TeamFunctionError('AI_MONTH_EXHAUSTED', { retryable: false });
  console.error(`${name} failed`, error.code ?? 'unknown');
  return unavailable();
}

// ---------------------------------------------------------------- look

interface Sprite {
  contentId: string;
  mediaType: 'image/jpeg' | 'image/webp';
  data: string;
}

interface Looked {
  contentId: string;
  /** Null: the model would not say what is in it. */
  look: ClipLook | null;
  /** The model never saw the picture: the clip itself was not refused. */
  unread?: true;
}

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

/**
 * The sprites of the clips that can be looked at, and the clips that cannot: the picture is gone
 * from the bucket, or is of a kind the model does not take. `spriteOf` names the sprite of a clip.
 */
async function readSprites(
  data: unknown,
  bucket: Pick<SpaceR2, 'rangeGet'>,
  signal: AbortSignal
): Promise<{ sprites: Sprite[]; blind: string[]; spriteOf: ReadonlyMap<string, string> }> {
  const { clips = [] } = (data ?? {}) as {
    clips?: {
      contentId: string;
      spriteId: string;
      key: string;
      contentType: string;
      bytes: number;
    }[];
  };
  const read = await Promise.all(
    clips.map(async ({ contentId, key, contentType, bytes }): Promise<Sprite | string> => {
      const blind = contentId;
      if (contentType !== 'image/jpeg' && contentType !== 'image/webp') return blind;
      try {
        const get = () => bucket.rangeGet(key, 0, bytes - 1, signal);
        // An answer cut on its way reads like a wrong file: only the second one is believed.
        const picture = await get().catch(error => {
          if (error instanceof TeamFunctionError && error.code === 'INVALID_RESPONSE') return get();
          throw error;
        });
        return { contentId, mediaType: contentType, data: base64(picture) };
      } catch (error) {
        // Gone, or not the file that was recorded: asked again when there is another sprite.
        if (
          error instanceof TeamFunctionError &&
          (error.code === 'NOT_FOUND' || error.code === 'INVALID_RESPONSE')
        )
          return blind;
        throw error;
      }
    })
  );
  return {
    // In a fixed order: the same clips are then the same paid job.
    sprites: read
      .filter(found => typeof found !== 'string')
      .sort((a, b) => a.contentId.localeCompare(b.contentId)),
    blind: read.filter(found => typeof found === 'string'),
    spriteOf: new Map(clips.map(({ contentId, spriteId }) => [contentId, spriteId]))
  };
}

export function clipLooksCall(sprites: readonly Sprite[]): ClaudeRequest {
  return {
    model: CLIP_LOOKS_MODEL,
    effort: 'low',
    system: CLIP_LOOKS_SYSTEM,
    user: CLIP_LOOKS_ASK,
    schema: CLIP_LOOKS_SCHEMA as unknown as Record<string, unknown>,
    maxTokens: CLIP_LOOKS_MAX_TOKENS,
    images: sprites.map(({ mediaType, data }, index) => ({
      mediaType,
      data,
      label: clipLookLabel(index + 1)
    }))
  };
}

class ModelFailure extends Error {}

/** The request itself was not taken: a picture in it that cannot be read, or too much of it. */
const NOT_TAKEN = new Set([400, 413, 422]);

/**
 * The looks of a batch, halved until what is in the way is one clip. `untaken` are the clips the
 * model's door turned back even alone, and whether it said the picture is why.
 */
async function lookAt(
  sprites: readonly Sprite[],
  ask: (request: ClaudeRequest) => Promise<StructuredOutcome>,
  untaken: Map<string, boolean>
): Promise<Looked[]> {
  const outcome = await ask(clipLooksCall(sprites));
  if (outcome.ok) {
    try {
      const looks = parseClipLooks(outcome.value, sprites.length);
      return sprites.map(({ contentId }, index) => ({ contentId, look: looks[index]! }));
    } catch {
      // A clip is missing: asked again like any other answer that does not fit.
    }
  } else if (outcome.reason === 'unavailable') {
    if (!NOT_TAKEN.has(outcome.httpStatus ?? 0)) throw new ModelFailure();
    if (sprites.length === 1) untaken.set(sprites[0]!.contentId, outcome.picture === true);
  }
  if (sprites.length === 1) return [{ contentId: sprites[0]!.contentId, look: null }];
  const half = Math.ceil(sprites.length / 2);
  // Both are waited for, so every billed call is in the journal before the job ends.
  const halves = await Promise.allSettled(
    [sprites.slice(0, half), sprites.slice(half)].map(part => lookAt(part, ask, untaken))
  );
  return halves.flatMap(part => {
    if (part.status === 'rejected') throw part.reason;
    return part.value;
  });
}

/** Nothing is charged with this key: the step was refused, or the key was spent before. */
const UNPAID: ReadonlySet<string> = new Set([
  'KEY_REUSED',
  'PRICE_CHANGED',
  'INSUFFICIENT_CREDITS',
  'AI_MONTH_EXHAUSTED',
  'CLIENT_UPGRADE'
]);

async function subjectOf(teamId: string, contentIds: readonly string[]): Promise<string> {
  const made = JSON.stringify(['clip-looks/1', CLIP_LOOKS_VERSION, teamId, contentIds]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(made));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function look(job: Extract<ClipLooksJob, { op: 'look' }>, deps: ClipLooksDeps) {
  const { bucket } = deps;
  // Before anything is written or charged: a free account, no model or no bucket.
  await requireBoughtSpace(deps.callerRpc);
  if (!deps.client || !bucket) unavailable();
  const asked = {
    p_user: deps.userId,
    p_team: job.teamId,
    p_folder: job.folderId,
    p_contents: job.contentIds,
    p_job: job.jobKey,
    p_version: CLIP_LOOKS_VERSION
  };
  const batch = job.inserts
    ? await call(deps, 'service_crew_looks_batch', asked)
    : await call(deps, 'service_space_clip_looks_batch', { ...asked, p_pressed: job.pressed });
  /** Nothing was kept or paid: the clips are not held from others until the time runs out. */
  const release = () =>
    call(deps, 'service_space_clip_looks_release', {
      p_user: deps.userId,
      p_team: job.teamId,
      p_job: job.jobKey
    }).catch(() => undefined);
  const signal = deps.signal ?? new AbortController().signal;
  const { sprites, blind, spriteOf } = await readSprites(batch, bucket, signal).catch(
    async error => {
      await release();
      throw error;
    }
  );
  const keepBlind = (of: readonly string[]) =>
    call(deps, 'service_space_clip_looks_blind', {
      p_user: deps.userId,
      p_team: job.teamId,
      p_job: job.jobKey,
      p_sprites: of.map(contentId => spriteOf.get(contentId))
    });
  const save = async (looks: readonly Looked[]) => {
    const seen = looks.filter(entry => !entry.unread);
    const once = () =>
      call(deps, 'service_space_clip_looks_save', {
        p_team: job.teamId,
        p_version: CLIP_LOOKS_VERSION,
        p_looks: seen.map(({ contentId, look }) => ({ contentId, look }))
      });
    // Tried twice: the answer was paid for, and is found again only by the very same batch.
    if (seen.length) await once().catch(once);
    const unread = looks.filter(entry => entry.unread);
    if (unread.length) await keepBlind(unread.map(({ contentId }) => contentId));
  };
  // Kept at once: they would otherwise change the price of their batch every time.
  if (blind.length)
    await keepBlind(blind).catch(async error => {
      await release();
      throw error;
    });
  if (!sprites.length) return { looked: blind.length, price: 0, reused: false, credits: null };
  const contentIds = sprites.map(sprite => sprite.contentId);
  /** Every clip refused: kept, so they are not asked again, and not paid for. */
  let refused: Looked[] | null = null;
  const read = (value: unknown): { looks: Looked[] } => {
    const { looks } = (value ?? {}) as { looks?: Looked[] };
    if (!looks || looks.length !== contentIds.length) throw new Error('CLIP_LOOKS_REJECTED');
    const checked = contentIds.map(contentId => {
      const found = looks.find(entry => entry.contentId === contentId);
      if (!found) throw new Error('CLIP_LOOKS_REJECTED');
      if (found.look) return { contentId, look: parseClipLook(found.look) };
      return { contentId, look: null, ...(found.unread === true ? { unread: true as const } : {}) };
    });
    if (checked.every(entry => !entry.look)) {
      refused = checked;
      throw new Error('CLIP_LOOKS_REFUSED');
    }
    return { looks: checked };
  };
  const answer = async (
    ask: (request: ClaudeRequest) => Promise<StructuredOutcome>
  ): Promise<PaidAnswer> => {
    try {
      const untaken = new Map<string, boolean>();
      const looks = await lookAt(sprites, ask, untaken);
      // All of them turned back is a fault of the request or of the account, unless the
      // pictures are named. A clip turned back at the door is not one the model refused: the
      // account may have run dry between two calls.
      if (untaken.size === sprites.length && [...untaken.values()].includes(false))
        throw new ModelFailure();
      const told = looks.map(entry =>
        untaken.has(entry.contentId) ? { ...entry, unread: true as const } : entry
      );
      return { ok: true, value: { looks: told } };
    } catch (error) {
      if (error instanceof ModelFailure) return { ok: false, reason: 'unavailable' };
      throw error;
    }
  };

  if (job.inserts) {
    const taken = await call(deps, 'service_crew_looks_take', {
      p_user: deps.userId,
      p_team: job.teamId,
      p_contents: contentIds,
      p_job: job.jobKey,
      p_usd_upper: callUpperUsd(
        CLIP_LOOKS_MODEL,
        CLIP_LOOKS_MAX_INPUT_TOKENS,
        CLIP_LOOKS_MAX_TOKENS
      )
    }).catch(async error => {
      await release();
      throw error;
    });
    // The same press is being answered already: ask again in a moment.
    if (taken === 'running')
      throw new TeamFunctionError('IDEMPOTENCY_CONFLICT', { retryable: true });
    if (taken === 'included') {
      const settle = (kept: boolean) => {
        const once = () =>
          call(deps, 'service_crew_looks_settle', {
            p_user: deps.userId,
            p_team: job.teamId,
            p_job: job.jobKey,
            p_kept: kept
          });
        // What stays unsettled runs out by itself, so the looks that are kept are not lost to it.
        return once()
          .catch(once)
          .catch(() => undefined);
      };
      try {
        const { client } = deps;
        const outcome = await answer(request =>
          callStructured(client, request, {
            signal,
            ...(deps.now ? { now: deps.now } : {}),
            record: entry =>
              recordModelUsage(deps.serviceRpc, {
                feature: CLIP_LOOKS_FEATURE,
                userId: deps.userId,
                subjectId: null,
                entry,
                opKey: `crew_looks:${deps.userId}:${job.jobKey}`
              })
          })
        );
        if (!outcome.ok) unavailable();
        let looks: Looked[];
        try {
          ({ looks } = read(outcome.value));
        } catch {
          // Every one refused is kept as it is in a paid step; anything else does not fit.
          const kept = refused as Looked[] | null;
          if (!kept) throw new TeamFunctionError('MODEL_OUTPUT_REJECTED', { retryable: false });
          looks = kept;
        }
        await save(looks);
        await settle(looks.some(entry => entry.look));
        return { looked: blind.length + looks.length, price: 0, reused: false, credits: null };
      } catch (error) {
        await settle(false);
        await release();
        throw error;
      }
    }
    // `paid`: the month of the team is spent, and whoever pressed pays, once the button said so.
  }

  const price = clipLooksPrice(sprites.length);
  try {
    const { result, ...receipt } = await runPaidStep<{ looks: Looked[] }>(
      {
        feature: CLIP_LOOKS_FEATURE,
        jobKey: job.jobKey,
        price,
        expectedPrice: job.expectedPrice,
        priceVersion: job.priceVersion,
        request: clipLooksCall(sprites),
        answer,
        maxInputTokens: CLIP_LOOKS_MAX_INPUT_TOKENS,
        read,
        revive: read,
        // What the model would not or could not describe is not paid for.
        charged: ({ looks }) => clipLooksPrice(looks.filter(entry => entry.look).length),
        metered: {
          subject: await subjectOf(job.teamId, contentIds),
          units: 1,
          unitPrice: price
        }
      },
      deps
    );
    // A save that fails is retried with the same key: the kept answer is saved for free.
    await save(result.looks);
    return { looked: blind.length + result.looks.length, ...receipt };
  } catch (error) {
    const kept = refused as Looked[] | null;
    if (!kept) {
      // With a key that still runs, or an answer that is still owed, they stay held.
      if (
        error instanceof TeamFunctionError &&
        (error.details?.refunded === true || UNPAID.has(error.code))
      )
        await release();
      throw error;
    }
    await save(kept);
    if (!(error instanceof TeamFunctionError) || error.details?.refunded !== true) throw error;
    return { looked: blind.length + kept.length, price: 0, reused: false, credits: null };
  }
}

// ---------------------------------------------------------------- sort

interface Claim {
  state: 'claimed' | 'busy' | 'spent' | 'nothing';
  lease: string;
  folder: string;
  themes: ClipThemeName[];
  clips: { contentId: string; look: unknown; sorted: boolean }[];
}

interface Clip {
  contentId: string;
  look: ClipLook;
  sorted: boolean;
}

class LeaseLost extends Error {}

/** Some of the clips, taken evenly from all of them. */
function sampleOf(clips: readonly Clip[], size: number): readonly Clip[] {
  if (clips.length <= size) return clips;
  const step = clips.length / size;
  return Array.from({ length: size }, (_, at) => clips[Math.floor(at * step)]!);
}

async function sort(job: Extract<ClipLooksJob, { op: 'sort' }>, deps: ClipLooksDeps) {
  await requireBoughtSpace(deps.callerRpc);
  const { client } = deps;
  if (!client) unavailable();
  const claim = (await call(deps, 'service_space_clip_sort_begin', {
    p_user: deps.userId,
    p_team: job.teamId,
    p_folder: job.folderId
  })) as Claim;
  if (claim.state !== 'claimed') return { themes: 0, sorted: 0, state: claim.state };
  const now = deps.now ?? Date.now;
  const started = now();
  const timeLeft = (until: number) => now() - started < until;

  const signal = deps.signal ?? new AbortController().signal;
  const ask = async (
    request: Pick<ClaudeRequest, 'effort' | 'system' | 'user' | 'schema' | 'maxTokens'>,
    takes?: AbortSignal
  ): Promise<unknown> => {
    const outcome = await callStructured(
      client,
      { model: CLIP_LOOKS_MODEL, ...request },
      {
        signal: takes ? AbortSignal.any([signal, takes]) : signal,
        ...(deps.now ? { now: deps.now } : {}),
        record: entry =>
          recordModelUsage(deps.serviceRpc, {
            feature: CLIP_LOOKS_FEATURE,
            userId: deps.userId,
            subjectId: null,
            entry
          })
      }
    );
    if (!outcome.ok) throw new ModelFailure();
    return outcome.value;
  };

  const clips = claim.clips.flatMap((clip): Clip[] => {
    const seen = parseClipLook(clip.look);
    return seen ? [{ ...clip, look: seen }] : [];
  });
  const fresh = clips.filter(clip => !clip.sorted);
  const themes: ClipThemeName[] = [...claim.themes];
  let sorted = 0;
  /** Not everything was asked about in the time there is: the page calls again. */
  let more = false;

  /** Keeps what is known so far, so a call that is cut short loses only what was on its way. */
  const keep = async (
    named: readonly ClipThemeName[],
    placed: readonly (readonly [Clip, string | null])[],
    done = false
  ): Promise<number> => {
    const kept = await call(deps, 'service_space_clip_sort_save', {
      p_team: job.teamId,
      p_folder: job.folderId,
      p_lease: claim.lease,
      p_themes: named,
      p_clips: placed.map(([{ contentId }, theme]) => ({ contentId, theme })),
      p_done: done
    });
    // Somebody else sorts the folder by now, and what is there is theirs.
    if (kept === null) throw new LeaseLost();
    sorted += placed.length;
    return Array.isArray(kept) ? kept.length : themes.length;
  };

  /** How many themes were named, and whether some of the clips were not shown for it. */
  const name = async (of: readonly Clip[]) => {
    let shown = 0;
    const askFor = async (size: number, takes: number) => {
      shown = size;
      const answer = await ask(
        {
          effort: 'high',
          system: CLIP_THEMES_SYSTEM,
          user: clipThemesUserMessage({
            folder: claim.folder,
            themes,
            looks: sampleOf(of, size).map(clip => clip.look)
          }),
          schema: CLIP_THEMES_SCHEMA as unknown as Record<string, unknown>,
          maxTokens: CLIP_THEMES_MAX_TOKENS
        },
        AbortSignal.timeout(takes)
      );
      return parseClipThemes(answer, themes);
    };
    const named = await askFor(CLIP_THEMES_SAMPLE, NAME_TAKES_MS).catch(error => {
      if (signal.aborted || of.length <= CLIP_THEMES_SAMPLE_LESS) throw error;
      return askFor(CLIP_THEMES_SAMPLE_LESS, NAME_LESS_TAKES_MS);
    });
    themes.push(...named);
    if (named.length) await keep(named, []);
    return { named: named.length, some: of.length > shown };
  };

  /**
   * Sorts into the themes as they are now, each part kept as it comes; those that fit none are
   * handed back, not placed.
   */
  const sortInto = async (of: readonly Clip[]): Promise<Clip[]> => {
    const into = [...themes];
    const none: Clip[] = [];
    let next = 0;
    let failed = false;
    const worker = async () => {
      while (!failed && next < of.length) {
        if (!timeLeft(SORT_ASK_UNTIL_MS)) {
          more = true;
          return;
        }
        const part = of.slice(next, (next += CLIP_SORT_BATCH));
        try {
          const answer = await ask(
            {
              effort: 'low',
              system: CLIP_SORT_SYSTEM,
              user: clipSortUserMessage({ themes: into, looks: part.map(clip => clip.look) }),
              schema: CLIP_SORT_SCHEMA as unknown as Record<string, unknown>,
              maxTokens: CLIP_SORT_MAX_TOKENS
            },
            AbortSignal.timeout(SORT_TAKES_MS)
          );
          const placed: [Clip, string][] = [];
          parseClipSort(answer, part.length, into.length).forEach((theme, index) => {
            const clip = part[index]!;
            if (theme === null) none.push(clip);
            else placed.push([clip, into[theme]!.name]);
          });
          if (placed.length) await keep([], placed);
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    };
    const workers = await Promise.allSettled(Array.from({ length: SORT_PARALLEL }, worker));
    for (const done of workers) if (done.status === 'rejected') throw done.reason;
    return none;
  };

  let failed = false;
  /** In none of the themes, and not asked about again. */
  let loose: readonly Clip[] = [];
  try {
    if (!themes.length) {
      const some = clips.length >= CLIP_THEMES_MIN_CLIPS && (await name(clips)).some;
      const none = themes.length ? await sortInto(fresh) : fresh;
      // Themes named from some of the clips may miss what is in the others: they are asked again.
      if (themes.length && none.length && some) more = true;
      if (!more) loose = none;
    } else {
      let none = await sortInto(fresh);
      if (!more && none.length >= 2 && themes.length < CLIP_THEMES_MAX) {
        if (!timeLeft(NAME_ASK_UNTIL_MS)) more = true;
        else {
          const { named, some } = await name(none);
          if (named) none = await sortInto(none);
          // Each round names new themes or is the last one.
          if (named && some && none.length) more = true;
        }
      }
      if (!more) loose = none;
    }
  } catch (error) {
    if (error instanceof LeaseLost) return { themes: 0, sorted, state: 'busy' };
    if (!(error instanceof ModelFailure)) console.error('clip_looks sort failed');
    failed = true;
  }
  // The folder is free for the next try, whatever became of this one.
  let count = themes.length;
  try {
    count = await keep(
      [],
      loose.map(clip => [clip, null] as const),
      true
    );
  } catch (error) {
    if (!(error instanceof LeaseLost)) throw error;
    return { themes: 0, sorted, state: 'busy' };
  }
  if (failed) unavailable();
  return { themes: count, sorted, state: more ? 'more' : 'done' };
}

export function clipLooksJob(job: ClipLooksJob, deps: ClipLooksDeps): Promise<object> {
  return job.op === 'look' ? look(job, deps) : sort(job, deps);
}
