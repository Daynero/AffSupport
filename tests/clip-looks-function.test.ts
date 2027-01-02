import { describe, expect, it } from 'vitest';
import {
  clipLooksJob,
  parseClipLooksJob,
  type ClipLooksDeps
} from '../supabase/functions/clip-looks/handler';
import {
  ClaudeTransportError,
  type ClaudeClient,
  type ClaudeRequest
} from '../supabase/functions/_shared/claude';
import { TeamFunctionError } from '../supabase/functions/_shared/errors';

const TEAM = '64900000-0000-4000-8000-000000000001';
const USER = '64900000-0000-4000-8000-000000000002';
const FOLDER = '64900000-0000-4000-8000-000000000003';
const content = (n: number) => String(n).padStart(64, '0');

type Reply = { value?: unknown; stop?: string } | Error;

/** A model that answers each request as `reply` says. */
function model(reply: (request: ClaudeRequest) => Reply) {
  const calls: ClaudeRequest[] = [];
  const client: ClaudeClient = {
    create: async request => {
      calls.push(request);
      const answer = reply(request);
      if (answer instanceof Error) throw answer;
      return {
        stopReason: answer.stop ?? 'end_turn',
        text: answer.value === undefined ? null : JSON.stringify(answer.value),
        usage: { input: 900, output: 120, cacheRead: 0, cacheWrite: 0 }
      };
    }
  };
  return { client, calls };
}

/** The pictures of a look request are the content ids they stand for. */
const pictures = (request: ClaudeRequest) =>
  (request.images ?? []).map(image => Number(atob(image.data)));

const described = (request: ClaudeRequest) => ({
  value: {
    clips: pictures(request).map((clip, index) => ({
      n: index + 1,
      shows: `clip ${clip}`,
      action: '',
      subject: 'thing',
      tags: ['a'],
      text: '',
      sure: 1
    }))
  }
});

interface World {
  /** Clips the database still wants looked at. */
  waiting?: number[];
  claim?: object;
  /** How many saves fail before one is kept. */
  saveFails?: number;
  leaseLost?: boolean;
  bought?: boolean;
  /** What the month of the team says of a batch of its inserts. */
  taken?: 'included' | 'paid' | 'running';
}

function world(options: World, client: ClaudeClient | null) {
  const calls: [string, Record<string, unknown>][] = [];
  const jobs = new Map<string, { state: string; result?: unknown }>();
  let balance = 100;
  let debit = 0;
  const serviceRpc = async (name: string, args: Record<string, unknown>) => {
    calls.push([name, args]);
    const key = String(args.p_op_key);
    let data: unknown = null;
    if (name === 'service_crew_looks_take') data = options.taken;
    if (name === 'service_space_clip_looks_batch' || name === 'service_crew_looks_batch')
      data = {
        clips: (options.waiting ?? []).map(n => ({
          contentId: content(n),
          spriteId: `sprite-${n}`,
          key: String(n),
          contentType: 'image/webp',
          bytes: String(n).length
        }))
      };
    if (name === 'service_space_clip_looks_save' && options.saveFails) {
      options.saveFails -= 1;
      return { data: null, error: { code: '08000' } };
    }
    if (name === 'service_space_clip_sort_begin') data = options.claim;
    if (name === 'service_space_clip_sort_save') data = options.leaseLost ? null : [];
    if (name === 'service_ai_job_claim_units') {
      const job = jobs.get(key);
      data = job
        ? { state: job.state, result: job.result }
        : { state: 'claimed', price: args.p_full_price };
      if (!job) jobs.set(key, { state: 'running' });
    }
    if (name === 'service_ai_credit_debit') {
      debit = Number(args.p_amount);
      balance -= debit;
      data = { replayed: false, credits: { available: balance } };
    }
    if (name === 'service_ai_job_finish') jobs.set(key, { state: 'done', result: args.p_result });
    if (name === 'service_ai_job_finish_part') {
      balance += debit - Number(args.p_charge);
      jobs.set(key, { state: 'done', result: args.p_result });
      data = { available: balance };
    }
    if (name === 'service_ai_job_fail') {
      balance += debit;
      jobs.set(key, { state: 'spent' });
    }
    return { data, error: null };
  };
  const deps: ClipLooksDeps = {
    userId: USER,
    callerRpc: async () => ({
      data: {
        mode: 'workspace',
        canCreate: options.bought ?? true,
        teams: [],
        pendingTariff: null
      },
      error: null
    }),
    serviceRpc,
    client,
    bucket: {
      rangeGet: async (key, start, end) => new TextEncoder().encode(key).subarray(start, end + 1)
    }
  };
  const sent = (name: string) =>
    calls.filter(([called]) => called === name).map(([, args]) => args);
  return { deps, calls, sent, balance: () => balance };
}

const lookBody = (clips: number[]) => ({
  op: 'look',
  teamId: TEAM,
  folderId: FOLDER,
  contentIds: clips.map(content),
  pressed: true,
  jobKey: 'look-0000001',
  expectedPrice: Math.ceil(clips.length / 3),
  priceVersion: 'v1'
});
const look = (clips: number[], deps: ClipLooksDeps) =>
  clipLooksJob(parseClipLooksJob(lookBody(clips)), deps);
const blind = (w: ReturnType<typeof world>) =>
  w.sent('service_space_clip_looks_blind').flatMap(args => args.p_sprites);
const saved = (w: ReturnType<typeof world>) =>
  (
    w.sent('service_space_clip_looks_save')[0]!.p_looks as {
      contentId: string;
      look: { shows: string } | null;
    }[]
  ).map(entry => entry.look?.shows ?? null);

describe('clip-looks: look', () => {
  it('refuses a bad body', () => {
    for (const bad of [
      { teamId: 'x' },
      { contentIds: [] },
      { contentIds: [content(1), content(1)] },
      { contentIds: Array.from({ length: 10 }, (_, n) => content(n)) },
      { jobKey: 'short' },
      { op: 'other' }
    ])
      expect(() => parseClipLooksJob({ ...lookBody([1]), ...bad })).toThrow('INVALID_INPUT');
  });

  it('reads the sprites, asks once, charges a чарунка per three clips and saves', async () => {
    const { client, calls } = model(described);
    const w = world({ waiting: [4, 2, 1, 3] }, client);
    await expect(look([1, 2, 3, 4], w.deps)).resolves.toMatchObject({ looked: 4, price: 2 });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ model: 'claude-haiku-5-5', effort: 'low' });
    expect(calls[0]!.images![0]).toMatchObject({ mediaType: 'image/webp', label: 'Clip 1' });
    expect(pictures(calls[0]!)).toEqual([1, 2, 3, 4]);
    expect(saved(w)).toEqual(['clip 1', 'clip 2', 'clip 3', 'clip 4']);
    expect(w.balance()).toBe(98);
    expect(w.sent('service_ai_usage_record_v2')).toHaveLength(1);
  });

  it('charges nothing when no clip is waiting', async () => {
    const { client, calls } = model(described);
    const w = world({ waiting: [] }, client);
    await expect(look([1], w.deps)).resolves.toEqual({
      looked: 0,
      price: 0,
      reused: false,
      credits: null
    });
    expect(calls).toHaveLength(0);
    expect(w.sent('service_ai_job_claim_units')).toHaveLength(0);
  });

  it('says nothing of a clip whose picture is gone, and does not charge for it', async () => {
    const { client, calls } = model(described);
    const w = world({ waiting: [1, 2, 3, 4] }, client);
    const { rangeGet } = w.deps.bucket!;
    w.deps.bucket = {
      rangeGet: async (key, ...rest) => {
        if (key === '2') throw new TeamFunctionError('NOT_FOUND', { retryable: false });
        return rangeGet(key, ...rest);
      }
    };
    // Three are left, which cost less than the page counted.
    await expect(look([1, 2, 3, 4], w.deps)).resolves.toMatchObject({ looked: 4, price: 1 });
    // Another sprite of the clip is looked at: the clip was not refused.
    expect(blind(w)).toEqual(['sprite-2']);
    expect(saved(w)).toEqual(['clip 1', 'clip 3', 'clip 4']);
    expect(pictures(calls[0]!)).toEqual([1, 3, 4]);
    expect(w.balance()).toBe(99);
  });

  it('writes and charges nothing without a model, a bucket or a bought space', async () => {
    const { client } = model(described);
    const cases = [
      [world({ waiting: [1] }, null), 'MODEL_UNAVAILABLE'],
      [world({ waiting: [1] }, client), 'MODEL_UNAVAILABLE'],
      [world({ waiting: [1], bought: false }, client), 'PERMISSION_DENIED']
    ] as const;
    cases[1][0].deps.bucket = null;
    for (const [w, code] of cases) {
      await expect(look([1], w.deps)).rejects.toMatchObject({ code });
      expect(w.calls).toHaveLength(0);
    }
  });

  it('halves a batch until the refused clip stands alone', async () => {
    const { client, calls } = model(request =>
      pictures(request).includes(3) ? { stop: 'refusal' } : described(request)
    );
    const w = world({ waiting: [1, 2, 3, 4] }, client);
    // Three were described: that is one чарунка, not the two the four would cost.
    await expect(look([1, 2, 3, 4], w.deps)).resolves.toMatchObject({
      looked: 4,
      price: 1,
      credits: { available: 99 }
    });
    expect(w.balance()).toBe(99);
    expect(saved(w)).toEqual(['clip 1', 'clip 2', null, 'clip 4']);
    expect(calls).toHaveLength(5);
    // The same key again: the kept answer, nothing charged and nothing given back.
    await expect(look([1, 2, 3, 4], w.deps)).resolves.toMatchObject({ price: 0, reused: true });
    expect(w.balance()).toBe(99);
    expect(w.sent('service_ai_job_finish_part')).toHaveLength(1);
    expect(w.sent('service_ai_usage_record_v2')).toHaveLength(5);
  });

  it('charges for one clip when eight of nine are refused', async () => {
    const nine = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    const { client } = model(request =>
      pictures(request).some(clip => clip !== 5) ? { stop: 'refusal' } : described(request)
    );
    const w = world({ waiting: nine }, client);
    await expect(look(nine, w.deps)).resolves.toMatchObject({ looked: 9, price: 1 });
    expect(w.balance()).toBe(99);
  });

  it('tells the database whether it was pressed for, and takes nothing else for a press', async () => {
    const { client } = model(described);
    for (const [pressed, told] of [
      [true, true],
      [false, false],
      [undefined, false],
      ['yes', false]
    ]) {
      const w = world({ waiting: [1] }, client);
      await clipLooksJob(parseClipLooksJob({ ...lookBody([1]), pressed }), w.deps);
      expect(w.sent('service_space_clip_looks_batch')[0]).toMatchObject({ p_pressed: told });
    }
  });

  it('asks again in halves when a clip is missing or the answer is cut', async () => {
    for (const bad of [{ value: { clips: [] } }, { value: {}, stop: 'max_tokens' }]) {
      const { client, calls } = model(request =>
        pictures(request).length > 1 ? bad : described(request)
      );
      const w = world({ waiting: [1, 2] }, client);
      await look([1, 2], w.deps);
      expect(saved(w)).toEqual(['clip 1', 'clip 2']);
      expect(calls).toHaveLength(3);
    }
  });

  it('keeps clips as refused and gives the money back when all are refused', async () => {
    const { client } = model(() => ({ stop: 'refusal' }));
    const w = world({ waiting: [1, 2] }, client);
    await expect(look([1, 2], w.deps)).resolves.toMatchObject({ looked: 2, price: 0 });
    expect(saved(w)).toEqual([null, null]);
    expect(w.balance()).toBe(100);
  });

  it('gives the money back and saves nothing when the model is away', async () => {
    const { client } = model(request =>
      pictures(request).length > 1 ? { stop: 'refusal' } : new Error('network')
    );
    const w = world({ waiting: [1, 2] }, client);
    await expect(look([1, 2], w.deps)).rejects.toMatchObject({
      code: 'MODEL_UNAVAILABLE',
      details: { refunded: true }
    });
    expect(w.sent('service_space_clip_looks_save')).toHaveLength(0);
    expect(w.balance()).toBe(100);
  });

  it('passes by one picture the model cannot take, but not a request it cannot', async () => {
    const turned = new ClaudeTransportError(400);
    const one = model(request => (pictures(request).includes(3) ? turned : described(request)));
    const w = world({ waiting: [1, 2, 3, 4] }, one.client);
    await look([1, 2, 3, 4], w.deps);
    expect(saved(w)).toEqual(['clip 1', 'clip 2', 'clip 4']);
    // It was turned back at the door, not refused: asked about again another day.
    expect(blind(w)).toEqual(['sprite-3']);

    const all = world({ waiting: [1, 2] }, model(() => turned).client);
    await expect(look([1, 2], all.deps)).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    expect(all.sent('service_space_clip_looks_save')).toHaveLength(0);
    expect(all.sent('service_space_clip_looks_release')).toHaveLength(1);
    expect(all.balance()).toBe(100);
  });

  it('does not refuse clips whose pictures the model could not read', async () => {
    const picture = new ClaudeTransportError(400, undefined, true);
    const w = world({ waiting: [1, 2] }, model(() => picture).client);
    await expect(look([1, 2], w.deps)).resolves.toMatchObject({ looked: 2, price: 0 });
    expect(blind(w)).toEqual(['sprite-1', 'sprite-2']);
    expect(w.sent('service_space_clip_looks_save')).toHaveLength(0);
    expect(w.balance()).toBe(100);

    // Any other reason, a spending limit for one, says nothing of the clip.
    const alone = world({ waiting: [1] }, model(() => new ClaudeTransportError(400)).client);
    await expect(look([1], alone.deps)).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    expect(alone.sent('service_space_clip_looks_save')).toHaveLength(0);
    expect(alone.balance()).toBe(100);
  });

  it('does not hold the clips of a key that was spent', async () => {
    let away = true;
    const { client } = model(request =>
      away ? new ClaudeTransportError(500) : described(request)
    );
    const w = world({ waiting: [1, 2] }, client);
    await expect(look([1, 2], w.deps)).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    away = false;
    await expect(look([1, 2], w.deps)).rejects.toMatchObject({ code: 'KEY_REUSED' });
    expect(w.sent('service_space_clip_looks_release')).toHaveLength(2);
  });

  it('reads a picture again when it came cut', async () => {
    const { client } = model(described);
    const w = world({ waiting: [1] }, client);
    const { rangeGet } = w.deps.bucket!;
    let reads = 0;
    w.deps.bucket = {
      rangeGet: async (...args) => {
        reads += 1;
        if (reads === 1) throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
        return rangeGet(...args);
      }
    };
    await expect(look([1], w.deps)).resolves.toMatchObject({ looked: 1, price: 1 });
    expect(saved(w)).toEqual(['clip 1']);
  });

  it('saves the kept answer for free when the first save failed', async () => {
    const { client, calls } = model(described);
    // One failure is made good at once; after two the page asks again.
    const w = world({ waiting: [1], saveFails: 2 }, client);
    await expect(look([1], w.deps)).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    await expect(look([1], w.deps)).resolves.toMatchObject({ looked: 1, price: 0, reused: true });
    expect(calls).toHaveLength(1);
    expect(w.balance()).toBe(99);
  });
});

const seen = (n: number, sorted = false) => ({
  contentId: content(n),
  sorted,
  look: { shows: `clip ${n}`, action: '', subject: 's', tags: [], text: '', sure: 1 }
});
const claim = (themes: string[], clips: ReturnType<typeof seen>[]) => ({
  state: 'claimed',
  lease: 'lease-1',
  folder: 'Ліки',
  themes: themes.map(name => ({ id: name, name, family: name, about: '' })),
  clips
});
const naming = (...names: string[]) => ({
  value: { families: [{ family: 'F', themes: names.map(name => ({ name, about: '' })) }] }
});
/** Sorting: the theme of a clip is what `of` says for its number. */
const sorting = (request: ClaudeRequest, of: (clip: number) => number) => ({
  value: {
    clips: [...request.user.matchAll(/^(\d+): clip (\d+)/gmu)].map(([, n, clip]) => ({
      n: Number(n),
      theme: of(Number(clip))
    }))
  }
});
const sort = (deps: ClipLooksDeps) =>
  clipLooksJob(parseClipLooksJob({ op: 'sort', teamId: TEAM, folderId: FOLDER }), deps);
const placed = (w: ReturnType<typeof world>) => {
  const saves = w.sent('service_space_clip_sort_save');
  // Kept part by part under one lease; only the last one lets the folder go.
  expect(saves.map(args => args.p_done)).toEqual(saves.map((_, at) => at === saves.length - 1));
  expect(new Set(saves.map(args => args.p_lease))).toEqual(new Set(['lease-1']));
  return {
    themes: saves.flatMap(args => (args.p_themes as { name: string }[]).map(({ name }) => name)),
    clips: Object.fromEntries(
      saves
        .flatMap(args => args.p_clips as { contentId: string; theme: string | null }[])
        .map(row => [Number(row.contentId), row.theme])
    )
  };
};
const isNaming = (request: ClaudeRequest) => request.effort === 'high';

describe('clip-looks: the inserts of a team', () => {
  const press = (clips: number[], deps: ClipLooksDeps, expectedPrice = 0) =>
    clipLooksJob(parseClipLooksJob({ ...lookBody(clips), inserts: true, expectedPrice }), deps);
  const settled = (w: ReturnType<typeof world>) =>
    w.sent('service_crew_looks_settle').map(args => args.p_kept);

  it('are looked at within the tariff: the cost is written down, no чарунка is taken', async () => {
    const { client, calls } = model(described);
    const w = world({ waiting: [2, 1], taken: 'included' }, client);
    await expect(press([1, 2], w.deps)).resolves.toEqual({
      looked: 2,
      price: 0,
      reused: false,
      credits: null
    });
    expect(calls).toHaveLength(1);
    expect(saved(w)).toEqual(['clip 1', 'clip 2']);
    expect(settled(w)).toEqual([true]);
    const [take] = w.sent('service_crew_looks_take');
    expect(take!.p_contents).toEqual([content(1), content(2)]);
    expect(Number(take!.p_usd_upper)).toBeGreaterThan(0);
    const [spent] = w.sent('service_ai_usage_record_v2');
    expect(spent).toMatchObject({ p_feature: 'clip_looks', p_user: USER });
    expect(Number(spent!.p_cost_micro_usd)).toBeGreaterThan(0);
    expect(w.balance()).toBe(100);
    expect(w.calls.filter(([name]) => /credit|ai_job/u.test(name))).toEqual([]);
    expect(w.sent('service_space_clip_looks_batch')).toHaveLength(0);
  });

  it('are paid for past the month of the team, once the button has said the price', async () => {
    const { client, calls } = model(described);
    const w = world({ waiting: [1, 2, 3, 4], taken: 'paid' }, client);
    await expect(press([1, 2, 3, 4], w.deps, 2)).resolves.toMatchObject({ price: 2 });
    expect(calls).toHaveLength(1);
    expect(w.balance()).toBe(98);
    expect(settled(w)).toEqual([]);
  });

  it('are one job for a press that is sent twice', async () => {
    const { client, calls } = model(described);
    const w = world({ waiting: [1], taken: 'running' }, client);
    await expect(press([1], w.deps)).rejects.toMatchObject({
      code: 'IDEMPOTENCY_CONFLICT',
      retryable: true
    });
    expect(calls).toHaveLength(0);
    // The clips are held by the very same job: letting them go would be the other's loss.
    expect(w.sent('service_space_clip_looks_release')).toHaveLength(0);
  });

  it('asked again after a lost answer are not looked at, counted or paid for again', async () => {
    for (const [taken, price] of [
      ['included', 0],
      ['paid', 2]
    ] as const) {
      const { client, calls } = model(described);
      const options: World = { waiting: [1, 2, 3, 4], taken };
      const w = world(options, client);
      await expect(press([1, 2, 3, 4], w.deps, price)).resolves.toMatchObject({ looked: 4, price });
      // The looks are kept by now, so the database has nothing left to hand out.
      options.waiting = [];
      await expect(press([1, 2, 3, 4], w.deps, price)).resolves.toMatchObject({ price: 0 });
      // And where it still hands them out, the key of a paid job speaks for it.
      if (taken === 'paid') {
        options.waiting = [1, 2, 3, 4];
        await expect(press([1, 2, 3, 4], w.deps, price)).resolves.toMatchObject({ price: 0 });
      }
      expect(calls).toHaveLength(1);
      expect(w.balance()).toBe(100 - price);
      expect(w.sent('service_crew_looks_take')).toHaveLength(taken === 'paid' ? 2 : 1);
    }
  });

  it('are not counted when the model is away, or the looks are not kept', async () => {
    const away = world({ waiting: [1], taken: 'included' }, model(() => new Error('down')).client);
    await expect(press([1], away.deps)).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    const lost = world({ waiting: [1], taken: 'included', saveFails: 2 }, model(described).client);
    await expect(press([1], lost.deps)).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    for (const w of [away, lost]) {
      expect(settled(w)).toEqual([false]);
      expect(w.sent('service_space_clip_looks_release')).toHaveLength(1);
      expect(w.balance()).toBe(100);
    }
  });

  it('keeps what was refused, and does not count it', async () => {
    const { client } = model(() => ({ stop: 'refusal' }));
    const w = world({ waiting: [1], taken: 'included' }, client);
    await expect(press([1], w.deps)).resolves.toMatchObject({ looked: 1, price: 0 });
    expect(saved(w)).toEqual([null]);
    expect(settled(w)).toEqual([false]);
  });
});

describe('clip-looks: sort', () => {
  it('names the themes of a new folder, then sorts into them', async () => {
    const clips = Array.from({ length: 40 }, (_, n) => seen(n + 1));
    const { client, calls } = model(request =>
      isNaming(request) ? naming('A', 'B') : sorting(request, clip => (clip === 40 ? -1 : clip % 2))
    );
    const w = world({ claim: claim([], clips) }, client);
    await expect(sort(w.deps)).resolves.toMatchObject({ sorted: 40, state: 'done' });
    expect(calls.map(call => call.effort)).toEqual(['high', 'low', 'low']);
    expect(placed(w).themes).toEqual(['A', 'B']);
    expect(placed(w).clips).toMatchObject({ 1: 'B', 2: 'A', 40: null });
    expect(w.sent('service_ai_usage_record_v2')).toHaveLength(3);
    expect(w.sent('service_ai_credit_debit')).toHaveLength(0);
  });

  it('names the themes from fewer clips when the first try fails', async () => {
    const clips = Array.from({ length: 320 }, (_, n) => seen(n + 1));
    const of = (request: ClaudeRequest) => request.user.match(/clip \d+/gu)!.length;
    const { client, calls } = model(request => {
      if (!isNaming(request)) return sorting(request, () => 0);
      return of(request) > 100 ? new Error('timeout') : naming('A', 'B');
    });
    const w = world({ claim: claim([], clips) }, client);
    await expect(sort(w.deps)).resolves.toMatchObject({ sorted: 320, state: 'done' });
    expect(calls.filter(isNaming).map(of)).toEqual([300, 100]);
    expect(placed(w).themes).toEqual(['A', 'B']);
    expect(w.sent('service_ai_credit_debit')).toHaveLength(0);
  });

  it('does not leave out what the fewer clips did not show', async () => {
    const clips = Array.from({ length: 200 }, (_, n) => seen(n + 1));
    const { client } = model(request => {
      if (!isNaming(request)) return sorting(request, clip => (clip === 2 ? -1 : 0));
      return request.user.match(/clip \d+/gu)!.length > 100 ? new Error('timeout') : naming('A');
    });
    const w = world({ claim: claim([], clips) }, client);
    await expect(sort(w.deps)).resolves.toMatchObject({ sorted: 199, state: 'more' });
    expect(placed(w).clips[2]).toBeUndefined();
  });

  it('asks nothing of a folder with too few clips', async () => {
    const { client, calls } = model(() => new Error('not asked'));
    const w = world({ claim: claim([], [seen(1), seen(2)]) }, client);
    await sort(w.deps);
    expect(calls).toHaveLength(0);
    expect(placed(w)).toEqual({ themes: [], clips: { 1: null, 2: null } });
  });

  it('names new themes only for new clips that fit none, and sorts those again', async () => {
    let sorts = 0;
    const { client, calls } = model(request => {
      if (isNaming(request)) return naming('a', 'B');
      sorts += 1;
      return sorting(request, clip => (clip === 2 ? 0 : sorts === 1 ? -1 : clip === 3 ? 1 : -1));
    });
    const w = world({ claim: claim(['A'], [seen(1, true), seen(2), seen(3), seen(4)]) }, client);
    await sort(w.deps);
    expect(calls[1]!.user).not.toContain('clip 2');
    expect(placed(w)).toEqual({ themes: ['B'], clips: { 2: 'A', 3: 'B', 4: null } });
  });

  it('leaves a single misfit without a theme', async () => {
    const { client, calls } = model(request => sorting(request, () => -1));
    const w = world({ claim: claim(['A'], [seen(1)]) }, client);
    await sort(w.deps);
    expect(calls).toHaveLength(1);
    expect(placed(w).clips).toEqual({ 1: null });
  });

  it('keeps what was sorted when the model fails midway', async () => {
    const clips = Array.from({ length: 31 }, (_, n) => seen(n + 1));
    const { client } = model(request =>
      request.user.includes('clip 31') ? new Error('network') : sorting(request, () => 0)
    );
    const w = world({ claim: claim(['A'], clips) }, client);
    await expect(sort(w.deps)).rejects.toMatchObject({
      code: 'MODEL_UNAVAILABLE',
      retryable: true
    });
    expect(Object.keys(placed(w).clips)).toHaveLength(30);
  });

  it('stops asking in time, keeps what it has and says there is more', async () => {
    const clips = Array.from({ length: 300 }, (_, n) => seen(n + 1));
    let clock = 0;
    const { client } = model(request => {
      clock += 20_000;
      return sorting(request, () => 0);
    });
    const w = world({ claim: claim(['A'], clips) }, client);
    w.deps.now = () => clock;
    const answer = (await sort(w.deps)) as { state: string; sorted: number };
    expect(answer.state).toBe('more');
    expect(answer.sorted).toBeGreaterThan(0);
    expect(answer.sorted).toBeLessThan(300);
    expect(Object.keys(placed(w).clips)).toHaveLength(answer.sorted);
  });

  it('writes nothing more when somebody else took the folder over', async () => {
    const { client } = model(request => sorting(request, () => 0));
    const w = world({ claim: claim(['A'], [seen(1)]), leaseLost: true }, client);
    await expect(sort(w.deps)).resolves.toMatchObject({ sorted: 0, state: 'busy' });
    expect(w.sent('service_space_clip_sort_save')).toHaveLength(1);
  });

  it('answers a folder that is busy without asking', async () => {
    const { client, calls } = model(() => new Error('not asked'));
    const w = world({ claim: { state: 'busy' } }, client);
    await expect(sort(w.deps)).resolves.toEqual({ themes: 0, sorted: 0, state: 'busy' });
    expect(calls).toHaveLength(0);
    expect(w.sent('service_space_clip_sort_save')).toHaveLength(0);
  });
});
