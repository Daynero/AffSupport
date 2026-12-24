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
import { requireBoughtSpace } from '../_shared/bought-space.ts';
import {
  callStructured,
  type ClaudeModel,
  type ClaudeRequest,
  type StructuredOutcome
} from '../_shared/claude.ts';
import { TeamFunctionError } from '../_shared/errors.ts';
import { runPaidStep, type PaidStepDeps } from '../_shared/paid-step.ts';
import type { SpaceR2 } from '../_shared/r2-space.ts';

/**
 * The AI's eyes on the clips of the inserts (the contract is packages/shared/src/clip-looks.ts).
 *
 * `look` is a paid step: the hover sprites of up to nine clips are read from the space's bucket
 * and described in one call. A batch the model will not or cannot answer is asked again in
 * halves, so one clip costs its neighbours nothing; a clip refused alone is kept as refused.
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
}

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

/**
 * The sprites of the clips that can be looked at, and the clips that cannot: the picture is gone
 * from the bucket, or is of a kind the model does not take.
 */
async function readSprites(
  data: unknown,
  bucket: Pick<SpaceR2, 'rangeGet'>,
  signal: AbortSignal
): Promise<{ sprites: Sprite[]; blind: Looked[] }> {
  const { clips } = (data ?? {}) as {
    clips?: { contentId: string; key: string; contentType: string; bytes: number }[];
  };
  const read = await Promise.all(
    (clips ?? []).map(async ({ contentId, key, contentType, bytes }): Promise<Sprite | Looked> => {
      const blind = { contentId, look: null };
      if (contentType !== 'image/jpeg' && contentType !== 'image/webp') return blind;
      try {
        const picture = await bucket.rangeGet(key, 0, bytes - 1, signal);
        return { contentId, mediaType: contentType, data: base64(picture) };
      } catch (error) {
        if (error instanceof TeamFunctionError && error.code === 'NOT_FOUND') return blind;
        throw error;
      }
    })
  );
  return {
    // In a fixed order: the same clips are then the same paid job.
    sprites: read
      .filter(found => 'data' in found)
      .sort((a, b) => a.contentId.localeCompare(b.contentId)),
    blind: read.filter(found => 'look' in found)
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

/** The looks of a batch, halved until what is in the way is one clip. */
async function lookAt(
  sprites: readonly Sprite[],
  ask: (request: ClaudeRequest) => Promise<StructuredOutcome>
): Promise<Looked[]> {
  const outcome = await ask(clipLooksCall(sprites));
  if (outcome.ok) {
    try {
      const looks = parseClipLooks(outcome.value, sprites.length);
      return sprites.map(({ contentId }, index) => ({ contentId, look: looks[index]! }));
    } catch {
      // A clip is missing: asked again like any other answer that does not fit.
    }
  } else if (outcome.reason === 'unavailable') throw new ModelFailure();
  if (sprites.length === 1) return [{ contentId: sprites[0]!.contentId, look: null }];
  const half = Math.ceil(sprites.length / 2);
  // Both are waited for, so every billed call is in the journal before the job ends.
  const halves = await Promise.allSettled(
    [sprites.slice(0, half), sprites.slice(half)].map(part => lookAt(part, ask))
  );
  return halves.flatMap(part => {
    if (part.status === 'rejected') throw part.reason;
    return part.value;
  });
}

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
  const batch = await call(deps, 'service_space_clip_looks_batch', {
    p_user: deps.userId,
    p_team: job.teamId,
    p_folder: job.folderId,
    p_contents: job.contentIds
  });
  const signal = deps.signal ?? new AbortController().signal;
  const { sprites, blind } = await readSprites(batch, bucket, signal);
  const save = (looks: readonly Looked[]) =>
    call(deps, 'service_space_clip_looks_save', {
      p_team: job.teamId,
      p_version: CLIP_LOOKS_VERSION,
      p_looks: looks
    });
  // Kept as refused: they would otherwise change the price of their batch every time.
  if (blind.length) await save(blind);
  if (!sprites.length) return { looked: 0, price: 0, reused: false, credits: null };
  const contentIds = sprites.map(sprite => sprite.contentId);
  /** Every clip refused: kept, so they are not asked again, and not paid for. */
  let refused: Looked[] | null = null;
  const read = (value: unknown): { looks: Looked[] } => {
    const { looks } = (value ?? {}) as { looks?: Looked[] };
    if (!looks || looks.length !== contentIds.length) throw new Error('CLIP_LOOKS_REJECTED');
    const checked = contentIds.map(contentId => {
      const found = looks.find(entry => entry.contentId === contentId);
      if (!found) throw new Error('CLIP_LOOKS_REJECTED');
      return { contentId, look: found.look ? parseClipLook(found.look) : null };
    });
    if (checked.every(entry => !entry.look)) {
      refused = checked;
      throw new Error('CLIP_LOOKS_REFUSED');
    }
    return { looks: checked };
  };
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
        answer: async ask => {
          try {
            return { ok: true, value: { looks: await lookAt(sprites, ask) } };
          } catch (error) {
            if (error instanceof ModelFailure) return { ok: false, reason: 'unavailable' };
            throw error;
          }
        },
        maxInputTokens: CLIP_LOOKS_MAX_INPUT_TOKENS,
        read,
        revive: read,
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
    return { looked: result.looks.length, ...receipt };
  } catch (error) {
    const kept = refused as Looked[] | null;
    if (!kept) throw error;
    await save(kept);
    if (!(error instanceof TeamFunctionError) || error.details?.refunded !== true) throw error;
    return { looked: kept.length, price: 0, reused: false, credits: null };
  }
}

// ---------------------------------------------------------------- sort

interface Claim {
  state: 'claimed' | 'busy' | 'spent' | 'nothing';
  folder: string;
  themes: ClipThemeName[];
  clips: { contentId: string; look: unknown; sorted: boolean }[];
}

interface Clip {
  contentId: string;
  look: ClipLook;
  sorted: boolean;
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

  const signal = deps.signal ?? new AbortController().signal;
  const ask = async (
    request: Pick<ClaudeRequest, 'effort' | 'system' | 'user' | 'schema' | 'maxTokens'>
  ): Promise<unknown> => {
    const outcome = await callStructured(
      client,
      { model: CLIP_LOOKS_MODEL, ...request },
      {
        signal,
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
  const added: ClipThemeName[] = [];
  const placed = new Map<string, string | null>();

  const name = async (of: readonly Clip[]) => {
    const answer = await ask({
      effort: 'high',
      system: CLIP_THEMES_SYSTEM,
      user: clipThemesUserMessage({
        folder: claim.folder,
        themes,
        looks: of.map(clip => clip.look)
      }),
      schema: CLIP_THEMES_SCHEMA as unknown as Record<string, unknown>,
      maxTokens: CLIP_THEMES_MAX_TOKENS
    });
    const named = parseClipThemes(answer, themes);
    themes.push(...named);
    added.push(...named);
    return named.length;
  };

  /** Sorts into the themes as they are now; those that fit none are handed back, not placed. */
  const sortInto = async (of: readonly Clip[]): Promise<Clip[]> => {
    const into = [...themes];
    const none: Clip[] = [];
    let next = 0;
    let failed = false;
    const worker = async () => {
      while (!failed && next < of.length) {
        const part = of.slice(next, (next += CLIP_SORT_BATCH));
        try {
          const answer = await ask({
            effort: 'low',
            system: CLIP_SORT_SYSTEM,
            user: clipSortUserMessage({ themes: into, looks: part.map(clip => clip.look) }),
            schema: CLIP_SORT_SCHEMA as unknown as Record<string, unknown>,
            maxTokens: CLIP_SORT_MAX_TOKENS
          });
          parseClipSort(answer, part.length, into.length).forEach((theme, index) => {
            const clip = part[index]!;
            if (theme === null) none.push(clip);
            else placed.set(clip.contentId, into[theme]!.name);
          });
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
  const leave = (of: readonly Clip[]) => {
    for (const clip of of) placed.set(clip.contentId, null);
  };

  let failed = false;
  try {
    if (!themes.length) {
      if (clips.length >= CLIP_THEMES_MIN_CLIPS) await name(clips);
      leave(themes.length ? await sortInto(fresh) : fresh);
    } else {
      let none = await sortInto(fresh);
      if (none.length >= 2 && themes.length < CLIP_THEMES_MAX && (await name(none)))
        none = await sortInto(none);
      leave(none);
    }
  } catch (error) {
    if (!(error instanceof ModelFailure)) console.error('clip_looks sort failed');
    failed = true;
  }
  // What was sorted is kept even after a failure, and the folder is free for the next try.
  const saved = await call(deps, 'service_space_clip_sort_save', {
    p_team: job.teamId,
    p_folder: job.folderId,
    p_themes: added,
    p_clips: [...placed].map(([contentId, theme]) => ({ contentId, theme })),
    p_done: true
  });
  if (failed) unavailable();
  return { themes: Array.isArray(saved) ? saved.length : themes.length, sorted: placed.size };
}

export function clipLooksJob(job: ClipLooksJob, deps: ClipLooksDeps): Promise<object> {
  return job.op === 'look' ? look(job, deps) : sort(job, deps);
}
