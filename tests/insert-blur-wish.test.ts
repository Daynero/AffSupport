// @vitest-environment jsdom
/** The words of a wish that ask for blur, and an app too old to blur. */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InsertPlacement, InsertsAnswer } from '@video-compressor/shared';
import { INITIAL_SETUP, type InsertsSetup } from '../apps/web/src/inserts/job';
import { blankDoc, composedDocs, exportFailure, planRequest } from '../apps/web/src/inserts/plan';
import { blankData, composeKey, parseProjectData } from '../apps/web/src/inserts/project';
import { appRendersAny, handOverRender, renderRunOf } from '../apps/web/src/inserts/render';
import { useFreeChanges, TYPING_SETTLE_MS } from '../apps/web/src/inserts/useFreeChanges';
import { useMontage } from '../apps/web/src/studio/montage/useMontage';
import type { ClipFacts, MontageDoc } from '../apps/web/src/studio/montage/types';

const mocks = vi.hoisted(() => ({ health: vi.fn(), hand: vi.fn(), grant: vi.fn() }));
vi.mock('../apps/web/src/api/client', () => ({
  request: (...args: unknown[]) => mocks.health(...args),
  requestBody: vi.fn(),
  startTeamAgentProcess: (...args: unknown[]) => mocks.hand(...args)
}));
vi.mock('../apps/web/src/api/team', () => ({
  TeamApiError: class extends Error {},
  invokeTeamFunction: vi.fn(),
  teamApi: { requestDownload: (...args: unknown[]) => mocks.grant(...args) }
}));

afterEach(() => {
  cleanup();
  mocks.health.mockReset();
  mocks.hand.mockReset();
  mocks.grant.mockReset();
  vi.useRealTimers();
});

const group = (id: string) => ({ id, path: [id], clips: 8, description: '', off: false });
const setup = (wish: string): InsertsSetup => ({
  ...INITIAL_SETUP,
  voice: { id: 'voice-1', name: 'Голос.mp4' },
  folders: [
    { id: 'root', name: 'Root', capped: false, groups: [group('Природа'), group('Місто')] }
  ],
  hook: { ...INITIAL_SETUP.hook, source: 'folder', folder: { id: 'H', name: 'Hooks' } },
  wish
});
const clips = (folder: string): ClipFacts[] =>
  Array.from({ length: 8 }, (_, i) => ({
    key: `${folder}-${i}`,
    contentId: null,
    name: folder,
    folder,
    durationMs: 9000,
    width: 1080,
    height: 1920
  }));
const answer: InsertsAnswer = {
  themes: [
    { startMs: 0, endMs: 30_000, folder: 'Природа', kind: 'theme' },
    { startMs: 30_000, endMs: 60_000, folder: 'Місто', kind: 'theme' }
  ],
  wish: [],
  without: []
};
const composed = (wish: string) =>
  composedDocs({
    scope: 'scope',
    setup: setup(wish),
    answer,
    at: 5,
    words: [],
    durationMs: 60_000,
    clips: [...clips('Природа'), ...clips('Місто')],
    hooks: clips('hook'),
    music: [],
    current: []
  })[0];

describe('the wish', () => {
  it('reaches the model without its words of blur', () => {
    const asked = (wish: string) =>
      planRequest({ setup: setup(wish), folders: [], clips: [], phrases: [], language: null }).wish;
    expect(asked('місто 70%. Розмий першу вставку')).toBe('місто 70%');
    expect(asked('розмий все')).toBe('');
  });

  it('blurs the inserts and the hook from the first laying', () => {
    const all = composed('розмий все на 40%');
    expect(all.placements.length).toBeGreaterThan(3);
    expect(all.placements.every(item => item.blur === 40)).toBe(true);
    expect(all.hook?.blur).toBe(40);
    const first = composed('розмий першу вставку');
    expect(first.placements.map(item => item.blur ?? 0)).toEqual(
      first.placements.map((_, at) => (at ? 0 : 50))
    );
    expect(first.hook?.blur).toBeUndefined();
    const folder = composed('місто з блюром');
    for (const item of folder.placements)
      expect(item.blur).toBe(item.folder === 'Місто' ? 50 : undefined);
    expect(folder.placements.some(item => item.blur)).toBe(true);
  });

  it('asks for no new montage when only its words of blur change', () => {
    expect(composeKey(setup('місто 70%. Розмий все'))).toBe(composeKey(setup('місто 70%')));
    expect(composeKey(setup('розмий все'))).toBe(composeKey(setup('')));
  });

  it.each([
    'адалт з блюром 90% місто без блюру',
    'адалт блюр 90% місто блюр 30%',
    'адалт розмитий блюром'
  ])('reads the key of «%s» the same however often it is read', wish => {
    const once = parseProjectData({
      ...blankData(setup(wish)),
      composed: composeKey(setup(wish))
    })!;
    expect(once.composed).toBe(composeKey(setup(wish)));
  });

  it('keeps a montage paid for with the whole text, and steadies stored blurs', () => {
    const recipe = setup('місто 70%. Розмий все');
    const old = JSON.parse(composeKey(setup('')));
    const doc = {
      ...blankDoc(),
      hook: { clipKey: 'h', durationMs: 3000, offsetMs: 0, blur: 250 },
      placements: [
        { ...placement(0), blur: 'x' },
        { ...placement(1), blur: 30 }
      ]
    };
    const data = parseProjectData({
      ...blankData(recipe),
      composed: JSON.stringify([old[0], old[1], 'місто 70%. Розмий все']),
      docs: [doc]
    })!;
    expect(data.composed).toBe(composeKey(recipe));
    expect(data.recipe.wish).toBe('місто 70%. Розмий все');
    expect(data.docs[0].hook?.blur).toBe(100);
    expect(data.docs[0].placements.map(item => item.blur)).toEqual([100, 30]);
  });
});

const placement = (slot: number): InsertPlacement => ({
  slotIndex: slot,
  startMs: 2000 + slot * 5000,
  endMs: 5000 + slot * 5000,
  folder: 'Природа',
  kind: 'theme',
  clipKey: `clip-${slot}`,
  clipOffsetMs: 0,
  loop: false,
  reused: false,
  zoom: 'combo'
});

describe('words of blur changed on a montage', () => {
  const laid = (): MontageDoc => ({
    ...blankDoc(),
    placements: [placement(0), { ...placement(1), blur: 80 }]
  });
  const harness = () =>
    renderHook(() => {
      const montage = useMontage({ docs: [laid(), laid()], blank: blankDoc(), composed: true });
      const free = useFreeChanges({
        montage,
        scope: 'scope',
        composition: null,
        untouched: null
      });
      return { montage, free };
    });
  const blurs = (docs: readonly MontageDoc[]) =>
    docs.map(doc => doc.placements.map(item => item.blur ?? 0));
  const type = (result: ReturnType<typeof harness>['result'], wishes: string[]) => {
    let before = setup(wishes[0]);
    for (const wish of wishes.slice(1)) {
      const after = setup(wish);
      act(() => result.current.free.recipeEdited(before, after));
      before = after;
    }
  };

  it('lays the blur on every variation as one step, past the half-typed words', () => {
    vi.useFakeTimers();
    const { result } = harness();
    type(result, ['', 'розмий', 'розмий пе', 'розмий першу']);
    // «Розмий» alone meant all of them for a moment: the hand-set 80 is not lost to that.
    expect(blurs(result.current.montage.docs)).toEqual([
      [50, 80],
      [50, 80]
    ]);
    act(() => void vi.advanceTimersByTime(TYPING_SETTLE_MS));
    act(() => result.current.montage.undo());
    expect(blurs(result.current.montage.docs)).toEqual([
      [0, 80],
      [0, 80]
    ]);
  });

  it('never uncovers what was hidden by hand', () => {
    const { result } = harness();
    type(result, ['', 'розмий усі на 50']);
    // The second had 80 of its own: 50 does not weaken it, 90 makes it stronger.
    expect(blurs(result.current.montage.docs)[0]).toEqual([50, 80]);
    type(result, ['розмий усі на 50', 'розмий усі на 60', 'місто']);
    expect(blurs(result.current.montage.docs)[0]).toEqual([0, 80]);
    type(result, ['місто', 'розмий усі на 90']);
    expect(blurs(result.current.montage.docs)[0]).toEqual([90, 90]);
  });

  it.each([
    [80, ['', 'розмий усі на 90', 'місто'], 80],
    [50, ['', 'розмий усі', 'місто'], 50],
    [30, ['', 'розмий усі', 'місто частіше'], 30],
    [80, ['', 'розмий усі на 90', 'розмий усі на 20'], 80]
  ])('a blur of %i set by hand outlives the words %j', (own, wishes, left) => {
    vi.useFakeTimers();
    const hook = { clipKey: 'h', durationMs: 1500, offsetMs: 0, blur: own };
    const doc = { ...blankDoc(), hook, placements: [{ ...placement(0), blur: own }] };
    const { result } = renderHook(() => {
      const montage = useMontage({ docs: [doc], blank: blankDoc(), composed: true });
      const free = useFreeChanges({ montage, scope: 's', composition: null, untouched: null });
      return { montage, free };
    });
    wishes.slice(1).forEach((wish, at) => {
      act(() => result.current.free.recipeEdited(setup(wishes[at]), setup(wish)));
      // Each is a step of its own: the person stopped typing between them.
      act(() => void vi.advanceTimersByTime(TYPING_SETTLE_MS));
    });
    expect(result.current.montage.docs[0].placements[0].blur).toBe(left);
    expect(result.current.montage.docs[0].hook?.blur).toBe(left);
  });

  it('takes off what the words no longer ask for, and leaves the rest alone', () => {
    const { result } = harness();
    type(result, ['розмий першу', 'місто']);
    expect(blurs(result.current.montage.docs)).toEqual([
      [0, 80],
      [0, 80]
    ]);
    type(result, ['місто', 'місто і природа']);
    expect(result.current.montage.docs[0].placements[1].blur).toBe(80);
  });
});

describe('another clip in the place of a hidden one', () => {
  const hidden = { clipKey: 'old', durationMs: 1500, offsetMs: 0, blur: 70 };

  it('is hidden too when the hook comes from another folder', () => {
    const doc = { ...blankDoc(), hook: hidden, placements: [placement(0)] };
    const { result } = renderHook(() => {
      const montage = useMontage({ docs: [doc], blank: blankDoc(), composed: true });
      const free = useFreeChanges({ montage, scope: 's', composition: null, untouched: null });
      return { montage, free };
    });
    const before = setup('');
    const after = {
      ...before,
      hook: { ...before.hook, folder: { id: 'H2', name: 'Інші хуки' } }
    };
    const none = { folderId: null, clips: [] };
    act(() => {
      result.current.free.known({
        totalMs: 60_000,
        words: null,
        facts: () => null,
        clips: [],
        read: [],
        hooks: { folderId: 'H2', clips: clips('hook') },
        music: none
      });
      result.current.free.recipeEdited(before, after);
    });
    const { hook } = result.current.montage.docs[0];
    expect(hook?.clipKey).toMatch(/^hook-/);
    expect(hook?.blur).toBe(70);
  });

  it('is hidden too in a montage made anew', () => {
    const was = { ...blankDoc(), hook: hidden, placements: [{ ...placement(0), blur: 60 }] };
    const [made] = composedDocs({
      scope: 'scope',
      setup: setup(''),
      answer,
      at: 5,
      words: [],
      durationMs: 60_000,
      clips: [...clips('Природа'), ...clips('Місто')],
      hooks: clips('hook'),
      music: [],
      current: [was]
    });
    expect(made.hook?.blur).toBe(70);
    expect(made.placements.length).toBeGreaterThan(3);
    expect(made.placements.every(item => item.blur === 60)).toBe(true);
  });
});

describe('an app that cannot blur', () => {
  it('still renders the variations without a blur, and says why it does not render the others', () => {
    const plain = { ...blankDoc(), placements: [placement(0)] };
    const blurred = { ...blankDoc(), placements: [{ ...placement(0), blur: 40 }] };
    const off = { ...blurred, tracks: { ...blurred.tracks, insertsHidden: true } };
    const old = { inserts: 2 };
    expect(appRendersAny([blurred, plain], old)).toBe(true);
    expect(appRendersAny([off], old)).toBe(true);
    expect(appRendersAny([blurred, blurred], old)).toBe(false);
    expect(appRendersAny([blurred], { ...old, insertBlur: 1 })).toBe(true);
    expect(exportFailure(new Error('AGENT_UPDATE_REQUIRED'), key => key)).toBe(
      'insertsAgentUpdate'
    );
  });

  const run = (blur?: number) => ({ placements: [{ ...placement(0), blur }], hook: null }) as never;
  const started = { operationId: 'op', sourceGrant: 's', finalizeGrant: 'f' } as never;
  const app = (contracts: Record<string, number>) =>
    mocks.health.mockResolvedValue({ toolContracts: contracts });

  it('is not handed a run that blurs', async () => {
    app({ inserts: 2 });
    await expect(handOverRender(started, run(40))).rejects.toThrow('AGENT_UPDATE_REQUIRED');
    expect(mocks.hand).not.toHaveBeenCalled();
    app({ inserts: 2, insertBlur: 1 });
    await handOverRender(started, run(40));
    expect(mocks.hand).toHaveBeenCalledTimes(1);
  });

  it('renders a run without blur as before', async () => {
    await handOverRender(started, run());
    expect(mocks.hand).toHaveBeenCalledTimes(1);
    expect(mocks.health).not.toHaveBeenCalled();
  });

  it('is refused before anything is asked of the space, unless the lane is hidden', async () => {
    app({ inserts: 2 });
    const doc = (hidden: boolean): MontageDoc => ({
      ...blankDoc('none'),
      hook: { clipKey: 'h', durationMs: 3000, offsetMs: 0, blur: 50 },
      tracks: { ...blankDoc().tracks, insertsHidden: hidden }
    });
    const render = (hidden: boolean) =>
      renderRunOf({
        teamId: 'space',
        doc: doc(hidden),
        analysis: null,
        reinsert: { fps: 30, captions: null },
        facts: () => null,
        signal: new AbortController().signal
      });
    await expect(render(false)).rejects.toThrow('AGENT_UPDATE_REQUIRED');
    expect(mocks.grant).not.toHaveBeenCalled();
    mocks.health.mockClear();
    await render(true).catch(() => undefined);
    expect(mocks.health).not.toHaveBeenCalled();
  });
});
