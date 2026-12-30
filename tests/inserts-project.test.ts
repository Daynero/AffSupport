// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InsertPlacement, InsertsAnswer } from '@video-compressor/shared';
import { adoptOldDraft } from '../apps/web/src/inserts/adopt';
import type { DraftPlan, StudioDraft } from '../apps/web/src/inserts/draft';
import { INITIAL_SETUP, type InsertsSetup } from '../apps/web/src/inserts/job';
import { blankDoc, composedDocs, otherClips } from '../apps/web/src/inserts/plan';
import {
  blankData,
  composeKey,
  copyProjectData,
  insertsBlueprint,
  parseProjectData
} from '../apps/web/src/inserts/project';
import type { ClipFacts, MontageDoc } from '../apps/web/src/studio/montage/types';
import { neverBack, overallPercent, renderShare } from '../apps/web/src/studio/export/progress';
import { projectStore } from '../apps/web/src/studio/project/store';
import type { ProjectStore } from '../apps/web/src/studio/project/types';
import { MemoryStudioDatabase, replaceStudioDatabase } from '../apps/web/src/studio/store/db';

let restore = () => {};
beforeEach(() => {
  restore = replaceStudioDatabase(new MemoryStudioDatabase());
  localStorage.clear();
});
afterEach(() => restore());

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

const plan = (): DraftPlan => ({
  placements: [placement(0), placement(1)],
  hook: { clipKey: 'hook-1', offsetMs: 500 },
  music: { clipKey: 'song-1', offsetMs: 0 }
});

const answer: InsertsAnswer = {
  themes: [{ startMs: 0, endMs: 9000, folder: 'Природа', kind: 'theme' }],
  wish: [{ folder: 'Природа', share: 1 }],
  without: [{ folder: 'Місто', startMs: 0, endMs: 5000 }]
};

const group = (id: string, description = '', off = false) => ({
  id,
  path: ['Природа', id],
  clips: 10,
  description,
  off
});

const setup = (patch: Partial<InsertsSetup> = {}): InsertsSetup => ({
  ...INITIAL_SETUP,
  voice: { id: 'voice-1', name: 'Місто.mp4' },
  folders: [{ id: 'root', name: 'Природа', capped: false, groups: [group('a'), group('b')] }],
  hook: {
    ...INITIAL_SETUP.hook,
    source: 'folder',
    folder: { id: 'hooks', name: 'Хуки' },
    text: 'Дивись'
  },
  ...patch
});

describe('composeKey', () => {
  it('moves with what is paid for', () => {
    const base = composeKey(setup());
    expect(composeKey(setup({ voice: { id: 'voice-2', name: 'x.mp4' } }))).not.toBe(base);
    expect(composeKey(setup({ wish: 'більше міста' }))).not.toBe(base);
    const described = setup();
    described.folders[0].groups![0].description = 'жінки 40+';
    expect(composeKey(described)).not.toBe(base);
    const left = setup();
    left.folders[0].groups![1].off = true;
    expect(composeKey(left)).not.toBe(base);
  });

  it('does not move with what is free', () => {
    const base = composeKey(setup());
    expect(composeKey(setup({ zoom: 'none' }))).toBe(base);
    // A variation more is paid for by itself, and one fewer is only not shown.
    expect(composeKey(setup({ variations: 3 }))).toBe(base);
    expect(composeKey(setup({ timing: { mode: 'full', everySeconds: 4, leadInSeconds: 0 } }))).toBe(
      base
    );
    expect(composeKey(setup({ music: { id: 'songs', name: 'Музика' } }))).toBe(base);
    expect(composeKey(setup({ rememberAcrossJobs: false }))).toBe(base);
    expect(composeKey(setup({ destination: { id: 'out', name: 'Готові' } }))).toBe(base);
    expect(composeKey(setup({ hook: { ...setup().hook, text: 'Інше', durationSeconds: 5 } }))).toBe(
      base
    );
    expect(composeKey(setup({ wish: '  ' }))).toBe(composeKey(setup({ wish: '' })));
  });

  it('does not move with an empty folder, a folder switched off, or the order of the folders', () => {
    const base = composeKey(setup());
    const emptied = setup();
    emptied.folders.push({ id: 'blank', name: 'Порожня', capped: false, groups: [] });
    expect(composeKey(emptied)).toBe(base);
    const off = setup();
    off.folders[0].groups!.push(group('c', 'щось', true));
    expect(composeKey(off)).toBe(base);
    const swapped = setup();
    swapped.folders[0].groups!.reverse();
    expect(composeKey(swapped)).toBe(base);
  });
});

describe('parseProjectData', () => {
  it('reads what a montage was composed from when the number of variations was a part of it', () => {
    const now = composeKey(setup());
    const before = JSON.stringify([...JSON.parse(now), 2]);
    expect(parseProjectData({ ...blankData(), composed: before })?.composed).toBe(now);
    expect(parseProjectData({ ...blankData(), composed: 'reinsert:filled' })?.composed).toBe(
      'reinsert:filled'
    );
  });

  it('takes what it wrote, and gives the same back through JSON', () => {
    const docs = [{ ...blankDoc(), placements: [placement(0)] }];
    const data = { ...blankData(setup()), composed: 'key', answer, docs };
    expect(parseProjectData(JSON.parse(JSON.stringify(data)))).toEqual(data);
  });

  it('keeps every rhythm as it was asked for, and an old one in its old form', () => {
    const base = { everySeconds: 6, leadInSeconds: 3 };
    for (const timing of [
      { mode: 'fixed' as const, ...base },
      { mode: 'fixed' as const, ...base, everySeconds: 3, untilSeconds: 6 },
      { mode: 'auto' as const, ...base },
      { mode: 'auto' as const, ...base, apartSeconds: 8 }
    ]) {
      const kept = parseProjectData(JSON.parse(JSON.stringify(blankData(setup({ timing })))));
      expect(kept?.recipe.timing).toEqual(timing);
    }
  });

  it('asks for what was paid for again rather than lay inserts from a damaged answer', () => {
    const themes = [{ startMs: 0, endMs: 9000, folder: 'Природа', kind: 'other' }];
    for (const bad of [undefined, 7, {}, { ...answer, wish: null }, { ...answer, themes }])
      expect(parseProjectData({ ...blankData(), answer: bad })).toMatchObject({ answer: null });
  });

  it('brings a recipe made before the rules inside them', () => {
    const data = blankData(setup());
    const recipe = {
      ...data.recipe,
      timing: { mode: 'random', everySeconds: 1, randomDurationSeconds: [2, 5], leadInSeconds: 0 },
      hook: { ...data.recipe.hook, durationSeconds: 1 }
    };
    expect(parseProjectData({ ...data, recipe })?.recipe).toMatchObject({
      timing: { mode: 'fixed', everySeconds: 4, leadInSeconds: 0 },
      hook: { durationSeconds: 3, folder: { id: 'hooks', name: 'Хуки' } }
    });
  });

  it('refuses a shape it does not know instead of throwing', () => {
    for (const bad of [
      null,
      undefined,
      7,
      'x',
      [],
      {},
      { version: 1 },
      { ...blankData(), version: 3 },
      { ...blankData(), recipe: null },
      { ...blankData(), recipe: { folders: 'x' } },
      { ...blankData(), docs: [{ placements: 'x' }] },
      { ...blankData(), docs: [{ ...blankDoc(), tracks: null }] },
      { ...blankData(), voice: { id: 'v', analysis: {} } }
    ])
      expect(parseProjectData(bad)).toBeNull();
  });

  it('drops a fact or a result it cannot read without dropping the work', () => {
    const data = {
      ...blankData(),
      facts: [{ key: 'ok', contentId: null, name: 'a', folder: '', durationMs: 1 }, { key: 3 }],
      results: [{ id: 'x' }]
    };
    const parsed = parseProjectData(data);
    expect(parsed?.facts.map(entry => entry.key)).toEqual(['ok']);
    expect(parsed?.results).toEqual([]);
  });

  it('keeps the variation inside the documents', () => {
    const data = { ...blankData(), docs: [blankDoc(), blankDoc()], variation: 9 };
    expect(parseProjectData(data)?.variation).toBe(1);
  });

  it('copies without the exports', () => {
    const data = {
      ...blankData(setup()),
      job: { id: 'j', target: 'space', index: 0, started: 1, folderId: null },
      results: [
        {
          id: 'r',
          target: 'space',
          index: 0,
          started: 1,
          folderId: null,
          result: { state: 'canceled' }
        }
      ]
    };
    const copy = copyProjectData(JSON.parse(JSON.stringify(data))) as typeof data;
    expect(copy.job).toBeNull();
    expect(copy.results).toEqual([]);
    expect(copy.recipe).toEqual(data.recipe);
    expect(copyProjectData({ version: 1 })).toEqual({ version: 1 });
  });
});

describe('composedDocs', () => {
  const clipsOf = (folder: string, count: number): ClipFacts[] =>
    Array.from({ length: count }, (_, i) => ({
      key: `${folder}-${i + 1}`,
      contentId: null,
      name: folder,
      folder,
      durationMs: 9000,
      width: 1080,
      height: 1920
    }));
  const composed = (change: Partial<Parameters<typeof composedDocs>[0]> = {}) =>
    composedDocs({
      scope: 'scope',
      setup: setup(),
      answer,
      at: 5,
      words: [],
      durationMs: 60_000,
      clips: clipsOf('Природа', 6),
      hooks: clipsOf('hook', 3),
      music: clipsOf('song', 2),
      current: [],
      ...change
    });

  it('lays a montage made again around the inserts a person placed or chose', () => {
    const [was] = composed();
    const mine = { ...was!.placements[1]!, clipKey: 'mine', byHand: true as const };
    const current = [{ ...was!, placements: [was!.placements[0]!, mine] }];
    const [doc] = composed({ current, at: 6 });
    expect(doc!.placements.filter(item => item.byHand)).toMatchObject([
      { clipKey: 'mine', startMs: mine.startMs, endMs: mine.endMs }
    ]);
    expect(doc!.placements.length).toBeGreaterThan(3);
    doc!.placements.slice(1).forEach((item, at) => {
      expect(item.startMs).toBeGreaterThanOrEqual(doc!.placements[at]!.endMs);
    });
  });

  it('puts other clips in the place of those on screen while the folders have any', () => {
    const [was] = composed({ clips: clipsOf('Природа', 30) });
    const shown = new Set(was!.placements.map(item => item.clipKey));
    const source = {
      scope: 'scope',
      setup: setup(),
      answer,
      at: 6,
      words: [],
      durationMs: 60_000,
      clips: clipsOf('Природа', 30)
    };
    const [doc] = otherClips(source, [was!], true);
    const places = ({ placements }: MontageDoc) =>
      placements.map(({ startMs, endMs }) => ({ startMs, endMs }));
    expect(places(doc!)).toEqual(places(was!));
    expect(doc!.placements.filter(item => shown.has(item.clipKey))).toEqual([]);
    expect(doc!.placements.some(item => item.reused)).toBe(false);
    expect(otherClips(source, [{ ...was!, placements: [] }], true)[0]!.placements).toEqual([]);
  });

  it('takes the captions and the volumes from the document of the same variation', () => {
    const docs = composed({
      setup: setup({ variations: 3 }),
      current: [
        { ...blankDoc(), captions: 'bold', voiceVolume: 0.5 },
        { ...blankDoc(), captions: 'classic', voiceVolume: 0.7 }
      ]
    });
    expect(docs.map(doc => doc.captions)).toEqual(['bold', 'classic', 'bold']);
    expect(docs.map(doc => doc.voiceVolume)).toEqual([0.5, 0.7, 0.5]);
    expect(new Set(docs.map(doc => doc.hook?.clipKey)).size).toBe(3);
    for (const doc of docs) {
      expect(doc.placements.length).toBeGreaterThan(3);
      // After the hook and the gap that follows it.
      expect(doc.placements[0].startMs).toBeGreaterThanOrEqual(6000);
      expect(doc.hookText).toBe('Дивись');
      expect(doc.music?.clipKey).toMatch(/^song/u);
    }
  });

  it('leaves the hook that stands as it is, while its folder has it', () => {
    const hook = { clipKey: 'hook-2', durationMs: 4200, offsetMs: 100, volume: 0.3 };
    const current = [{ ...blankDoc(), hook }];
    expect(composed({ current })[0].hook).toEqual(hook);
    const [other] = composed({ current, hooks: clipsOf('hook', 1) });
    expect(other.hook).toEqual({ clipKey: 'hook-1', durationMs: 3000, offsetMs: 0 });
  });

  it('has no hook, line or music the recipe does not name', () => {
    const none = { ...setup().hook, source: 'none' as const };
    const [doc] = composed({ setup: setup({ hook: none }), music: [] });
    expect(doc).toMatchObject({ hook: null, hookText: '', music: null });
    expect(doc.tracks).toEqual(blankDoc().tracks);
  });
});

describe('a new project', () => {
  it('counts no variations until a montage is made', () => {
    const blueprint = insertsBlueprint('scope');
    const data = blueprint.blank();
    expect(blueprint.summary(data).variations).toBe(0);
    const made = { ...data, composed: 'key', docs: [blankDoc(), blankDoc()] };
    expect(blueprint.summary(made).variations).toBe(2);
  });
});

describe('the export has one percentage that never goes back', () => {
  it('rises through every stage of a file made in the space', () => {
    const steps: [string, number][] = [
      ['preparing', 40],
      ['downloading', 0],
      ['processing', 20],
      ['processing', 45],
      ['processing', 70],
      ['uploading', 70],
      ['uploading', 95],
      ['finalizing', 96],
      ['completed', 100]
    ];
    const seen = steps.map(([stage, amount]) => overallPercent(stage, amount, false) ?? NaN);
    expect(seen.every(Number.isFinite)).toBe(true);
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
    expect(seen.at(-1)).toBe(100);
  });

  it('rises through every stage of a file made on this computer', () => {
    const steps: [string, number][] = [
      ['picker', 0],
      ['downloading', 50],
      ['processing', 0],
      ['processing', 30],
      ['processing', 100],
      ['finalizing', 100]
    ];
    const seen = steps.map(([stage, amount]) => overallPercent(stage, amount, true) ?? NaN);
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
    expect(seen[seen.length - 2]).toBeLessThan(100);
  });

  it('never reports less than it did', () => {
    let shown: number | null = null;
    for (const next of [10, 30, 25, null, 60, 59]) shown = neverBack(shown, next as number | null);
    expect(shown).toBe(60);
  });

  it('tells the render apart from reading the clips', () => {
    expect(renderShare('processing', 29, true)).toBeNull();
    expect(renderShare('processing', 100, true)).toBe(100);
    expect(renderShare('processing', 20, false)).toBeNull();
    expect(renderShare('uploading', 80, false)).toBeNull();
  });
});

describe('an old draft becomes a project', () => {
  const scope = JSON.stringify(['actor', 'space']);
  const key = 'soty.studio.v1.' + scope;
  const draft = (): StudioDraft => ({
    setup: setup(),
    planKey: 'k',
    versions: { 'voice-1': 'c' },
    plans: [plan(), plan()],
    variation: '1',
    edits: {
      0: {
        captions: 'bold',
        captionLayout: { y: 0.2, scale: 1.2 },
        voiceVolume: 0.5,
        musicVolume: 0.1,
        tracks: { voiceMuted: true, insertsMuted: false, musicMuted: false, insertsHidden: false },
        playhead: 0,
        cut: {
          placements: [placement(0)],
          hook: null,
          voiceVolume: 0.8,
          musicVolume: 0.3
        }
      }
    },
    history: [
      {
        id: 'old',
        target: 'space',
        index: 0,
        started: 5,
        folderId: null,
        result: { state: 'done', name: 'Місто — вставки.mp4', materialId: 'm' }
      }
    ]
  });

  const only = async (store: ProjectStore) => {
    const [summary] = await store.list();
    return summary ? await store.open(summary.id) : null;
  };

  it('moves the plans, the edits and the history into one project', async () => {
    localStorage.setItem(key, JSON.stringify(draft()));
    const store = projectStore(scope);
    await adoptOldDraft(store, scope);
    const project = await only(store);
    expect(project?.name).toBe('Місто');
    const data = parseProjectData(project?.data);
    expect(data).not.toBeNull();
    expect(data?.docs).toHaveLength(2);
    expect(data?.variation).toBe(1);
    expect(data?.composed).toBe(composeKey(setup()));
    expect(data?.voice).toBeNull();
    expect(data?.facts).toEqual([]);
    expect(data?.results.map(entry => entry.id)).toEqual(['old']);
    // The edited variation keeps its edits; the other is the plan as it was.
    const [edited, plain] = data!.docs;
    expect(edited.hook).toBeNull();
    expect(edited.placements).toHaveLength(1);
    expect(edited.captions).toBe('bold');
    expect(edited.captionLayout).toEqual({ y: 0.2, scale: 1.2 });
    expect(edited.voiceVolume).toBe(0.8);
    expect(edited.tracks.voiceMuted).toBe(true);
    expect(plain.hook).toMatchObject({ clipKey: 'hook-1', offsetMs: 500 });
    expect(plain.hookText).toBe('Дивись');
    expect(plain.music).toEqual({ clipKey: 'song-1', offsetMs: 0 });
    expect(plain.tracks.insertsMuted).toBe(true);
  });

  it('keeps the old draft under another name and does nothing the second time', async () => {
    const text = JSON.stringify(draft());
    localStorage.setItem(key, text);
    const store = projectStore(scope);
    await adoptOldDraft(store, scope);
    expect(localStorage.getItem(key)).toBeNull();
    expect(localStorage.getItem('soty.studio.v1.adopted.' + scope)).toBe(text);
    const [first] = await store.list();
    await adoptOldDraft(store, scope);
    const after = await store.list();
    expect(after).toHaveLength(1);
    expect(after[0].revision).toBe(first.revision);
  });

  it('does not run twice at once into two projects', async () => {
    localStorage.setItem(key, JSON.stringify(draft()));
    const store = projectStore(scope);
    await Promise.all([adoptOldDraft(store, scope), adoptOldDraft(store, scope)]);
    expect(await store.list()).toHaveLength(1);
    expect(localStorage.getItem(key)).toBeNull();
  });

  it('leaves the draft where it is when the project could not be saved', async () => {
    const text = JSON.stringify(draft());
    localStorage.setItem(key, text);
    const store: ProjectStore = {
      ...projectStore(scope),
      save: async () => ({ state: 'failed', revision: 0 })
    };
    await adoptOldDraft(store, scope);
    expect(localStorage.getItem(key)).toBe(text);
    expect(localStorage.getItem('soty.studio.v1.adopted.' + scope)).toBeNull();
  });

  it('leaves a draft it cannot read alone', async () => {
    localStorage.setItem(key, '{"setup":');
    const store = projectStore(scope);
    await adoptOldDraft(store, scope);
    expect(localStorage.getItem(key)).toBe('{"setup":');
    expect(await store.list()).toEqual([]);
  });

  it('does nothing without a draft', async () => {
    const store = projectStore(scope);
    await adoptOldDraft(store, scope);
    expect(await store.list()).toEqual([]);
  });
});
