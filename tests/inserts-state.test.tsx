// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InsertPlacement, InsertsAnswer } from '@video-compressor/shared';
import { INITIAL_SETUP, readJournal, type InsertsSetup } from '../apps/web/src/inserts/job';
import type { VoiceoverAnalysis } from '../apps/web/src/inserts/api';
import { blankDoc } from '../apps/web/src/inserts/plan';
import { composeKey } from '../apps/web/src/inserts/project';
import {
  useFreeChanges,
  TYPING_SETTLE_MS,
  type FreeChangesOptions,
  type FreeContext
} from '../apps/web/src/inserts/useFreeChanges';
import { studioDevice } from '../apps/web/src/studio/device';
import { useMovieExport, type Ledger } from '../apps/web/src/inserts/useMovieExport';
import { usePlan } from '../apps/web/src/inserts/usePlan';
import { useReading, type ReadingHandle } from '../apps/web/src/inserts/useReading';
import type { MovieJob, MovieRecord } from '../apps/web/src/studio/export/types';
import { TeamApiError } from '../apps/web/src/api/team';
import { withZoom } from '../apps/web/src/studio/montage/document';
import { useMontage } from '../apps/web/src/studio/montage/useMontage';
import type { ClipFacts, MontageDoc, SpaceMedia } from '../apps/web/src/studio/montage/types';
import { rememberBegun } from '../apps/web/src/studio/project/begun';
import { projectStore } from '../apps/web/src/studio/project/store';
import {
  renameProject,
  useProject,
  type ProjectBlueprint,
  type ProjectPatch
} from '../apps/web/src/studio/project/useProject';
import { reportAgentLinked } from '../apps/web/src/api/agent-link';
import { MemoryStudioDatabase, replaceStudioDatabase } from '../apps/web/src/studio/store/db';
import { primeCellsVisible } from '../apps/web/src/credits/access';

const mocks = vi.hoisted(() => {
  const content = new Map<string, string>();
  return {
    content,
    analyze: vi.fn(),
    plan: vi.fn(),
    folder: vi.fn(),
    tree: vi.fn(),
    download: vi.fn(),
    startProcess: vi.fn(),
    agentProcess: vi.fn(),
    operation: vi.fn(),
    cancelOperation: vi.fn(),
    local: vi.fn(),
    asked: vi.fn(),
    captions: vi.fn(),
    toast: vi.fn(),
    stitch: vi.fn(),
    stitchOptions: vi.fn(),
    spaceRoot: vi.fn(),
    hooksAndMusic: { hooks: [] as unknown[], music: [] as unknown[] },
    agentPercent: { value: null as number | null },
    finishers: [] as ((outcome: unknown) => void)[],
    /** What the space and the agent's events say of a run, for the real observer. */
    cloud: {} as Record<string, unknown>
  };
});

vi.mock('../apps/web/src/i18n', () => {
  const t = (key: string) => key;
  return { useI18n: () => ({ t, language: 'uk' }), creditsCountKey: () => 'x' };
});
vi.mock('../apps/web/src/studio/stitch/stitch', () => ({
  stitchVideo: mocks.stitch,
  stitchOptions: (...args: unknown[]) => mocks.stitchOptions(...args)
}));
vi.mock('../apps/web/src/studio/diagnostics', () => ({ studioAttempt: () => vi.fn() }));
vi.mock('../apps/web/src/components/toast', () => ({ useToasts: () => ({ push: mocks.toast }) }));
vi.mock('../apps/web/src/credits/store', () => ({
  useCredits: () => ({ status: { available: 100 } }),
  refreshCredits: vi.fn(async () => undefined)
}));
vi.mock('../apps/web/src/api/space-storage', () => ({
  spaceMaterialOf: (_team: string, id: string) =>
    mocks.content.has(id) ? { contentId: mocks.content.get(id) } : null,
  spaceMaterialUrl: async (input: { materialId: string }) => {
    mocks.content.set(input.materialId, 'c1');
    return { url: 'https://files/x', expiresAt: '', facts: { contentId: 'c1' } };
  },
  spaceStorageApi: { readMaterials: async () => [], clipFacts: async () => null }
}));
vi.mock('../apps/web/src/api/team', () => ({
  TeamApiError: class extends Error {
    constructor(
      readonly code: string,
      readonly retryable: boolean,
      readonly details?: Record<string, unknown>
    ) {
      super(code);
    }
  },
  invokeTeamFunction: (...args: unknown[]) => mocks.plan(...args),
  teamApi: {
    requestDownload: (...args: unknown[]) => mocks.download(...args),
    spaceRoot: (...args: unknown[]) => mocks.spaceRoot(...args),
    startProcess: (...args: unknown[]) => mocks.startProcess(...args),
    getOperation: (...args: unknown[]) => mocks.operation(...args),
    cancelOperation: (...args: unknown[]) => mocks.cancelOperation(...args),
    listFolderPage: vi.fn(),
    getMaterialNote: vi.fn()
  }
}));
vi.mock('../apps/web/src/api/client', () => ({
  requestBody: (...args: unknown[]) => mocks.local(...args),
  request: (...args: unknown[]) => mocks.asked(...args),
  startTeamAgentProcess: (...args: unknown[]) => mocks.agentProcess(...args)
}));
vi.mock('../apps/web/src/inserts/api', () => ({
  analyzeVoiceover: (...args: unknown[]) => mocks.analyze(...args),
  uploadCaptions: (...args: unknown[]) => mocks.captions(...args)
}));
vi.mock('../apps/web/src/inserts/transcript', () => ({
  voiceTranscript: async () => null,
  voiceAnalysis: async (input: { listen: () => Promise<unknown> }) => ({
    analysis: await input.listen(),
    save: false
  }),
  saveVoiceTranscript: vi.fn(async () => undefined)
}));
vi.mock('../apps/web/src/inserts/library', async original => ({
  ...(await original<typeof import('../apps/web/src/inserts/library')>()),
  loadLibraryFolder: (...args: unknown[]) => mocks.folder(...args),
  loadLibraryTree: (...args: unknown[]) => mocks.tree(...args),
  scanLibraryTree: vi.fn(async () => ({ groups: [], capped: false }))
}));
vi.mock('../apps/web/src/studio/preview/captionTrack', () => ({
  drawCaptionTrack: async () => ({ pictures: new ArrayBuffer(0), sizes: [], segments: [] })
}));
vi.mock('../apps/web/src/inserts/job', async original => ({
  ...(await original<typeof import('../apps/web/src/inserts/job')>()),
  exportRunOptions: (input: { placements: unknown[]; captionsId: string | null }) => ({
    placements: input.placements,
    captionsId: input.captionsId
  })
}));
vi.mock('../apps/web/src/team/processing/useTeamOperation', () => ({
  useTeamOperation: () => mocks.cloud
}));
vi.mock('../apps/web/src/studio/export/useMovieProgress', () => ({
  useMovieProgress: (
    _job: unknown,
    _team: string,
    handlers: { finish: (outcome: unknown) => void }
  ) => {
    mocks.finishers.push(handlers.finish);
    return {
      label: 'x',
      percent: mocks.agentPercent.value,
      leftSeconds: null,
      stopping: false,
      cancel: null
    };
  }
}));

let restore = () => {};
beforeEach(() => {
  restore = replaceStudioDatabase(new MemoryStudioDatabase());
  localStorage.clear();
  mocks.content.clear();
  mocks.finishers.length = 0;
  mocks.agentPercent.value = null;
  mocks.hooksAndMusic = { hooks: [], music: [] };
  for (const mock of [
    mocks.spaceRoot,
    mocks.analyze,
    mocks.plan,
    mocks.folder,
    mocks.tree,
    mocks.download,
    mocks.startProcess,
    mocks.agentProcess,
    mocks.operation,
    mocks.local,
    mocks.asked,
    mocks.captions,
    mocks.toast
  ])
    mock.mockReset();
  mocks.asked.mockResolvedValue({ folder: null });
  mocks.captions.mockResolvedValue('captions-1');
  mocks.operation.mockResolvedValue({ state: 'running' });
});
afterEach(() => {
  cleanup();
  restore();
  vi.useRealTimers();
});

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** Lets the request that was lost settle, then says Soty is back. */
const linkBack = () =>
  act(async () => {
    await sleep(0);
    reportAgentLinked();
  });

const placement = (slot: number): InsertPlacement => ({
  slotIndex: slot,
  startMs: 2000 + slot * 5000,
  endMs: 5000 + slot * 5000,
  folder: 'A',
  kind: 'theme',
  clipKey: `clip-${slot}`,
  clipOffsetMs: 0,
  loop: false,
  reused: false,
  zoom: 'combo'
});
const fact = (key: string, folder = 'A', durationMs = 9000): ClipFacts => ({
  key,
  contentId: null,
  name: key,
  folder,
  durationMs,
  width: 1080,
  height: 1920
});
const analysis: VoiceoverAnalysis = {
  durationMs: 40_000,
  width: 1080,
  height: 1920,
  frameRate: 30,
  hasAudio: true,
  language: 'uk',
  words: Array.from({ length: 40 }, (_, index) => ({
    text: `w${index}`,
    startMs: index * 1000,
    endMs: index * 1000 + 800
  }))
};
const group = (id: string) => ({
  id,
  path: [id.toUpperCase()],
  clips: 6,
  description: '',
  off: false
});
const withFolders = (...ids: string[]): InsertsSetup => ({
  ...INITIAL_SETUP,
  voice: { id: 'voice-1', name: 'Місто.mp4' },
  folders: [
    {
      id: 'root',
      name: 'Root',
      capped: false,
      groups: ids.map(group)
    }
  ]
});
const media = (): SpaceMedia =>
  ({
    remember: vi.fn(),
    facts: () => null,
    subscribe: () => () => undefined,
    refresh: async () => undefined
  }) as unknown as SpaceMedia;

// ---------------------------------------------------------------- the project

type Data = { video: { name: string } | null; n: number };
const blueprint: ProjectBlueprint<Data> = {
  tool: 'inserts',
  blank: () => ({ video: null, n: 0 }),
  parse: raw =>
    raw && typeof raw === 'object' && 'n' in raw && typeof raw.n === 'number'
      ? (raw as Data)
      : null,
  video: data => data.video,
  summary: () => ({ cover: null, variations: 1, durationMs: null, ready: [] })
};

// A person with a paid space, who is shown чарунки.
beforeEach(() => primeCellsVisible(true));

describe('useProject', () => {
  // One store for the screen, as the page has: a new one at every draw would reopen the project.
  const kept = projectStore('scope');
  const store = () => kept;
  beforeEach(() => rememberBegun('p'));

  it('keeps nothing until the project has a video, then saves after the last change', async () => {
    const { result } = renderHook(() => useProject(store(), 'p', blueprint));
    await waitFor(() => expect(result.current.state).toBe('ready'));
    act(() => result.current.update({ data: { n: 1 } }));
    await act(() => sleep(450));
    expect(await store().list()).toEqual([]);
    act(() => result.current.update({ data: { video: { name: 'Місто.mp4' } } }));
    act(() => result.current.update({ data: { n: 2 } }));
    await act(() => sleep(150));
    expect(await store().list()).toEqual([]);
    await act(() => sleep(300));
    const saved = await store().open<Data>('p');
    expect(saved?.data.n).toBe(2);
    expect(saved?.name).toBe('Місто');
  });

  it('does not show or keep a drag until it is settled', async () => {
    const { result } = renderHook(() => useProject(store(), 'p', blueprint));
    await waitFor(() => expect(result.current.state).toBe('ready'));
    act(() => result.current.update({ data: { video: { name: 'a.mp4' }, n: 1 } }));
    act(() => result.current.update({ data: { n: 5 } }, true));
    expect(result.current.project?.data.n).toBe(5);
    await act(() => sleep(450));
    expect((await store().open<Data>('p'))?.data.n).toBe(1);
  });

  it('puts beside what another tab saved meanwhile, and never writes over it', async () => {
    const { result } = renderHook(() => useProject(store(), 'p', blueprint));
    await waitFor(() => expect(result.current.state).toBe('ready'));
    act(() => result.current.update({ data: { video: { name: 'a.mp4' }, n: 1 } }));
    await act(() => sleep(450));
    expect(result.current.saved).toBe('saved');
    // Another tab saves a newer one.
    const mine = await store().open<Data>('p');
    await store().save({ ...mine!, data: { video: { name: 'a.mp4' }, n: 9 } });
    act(() => result.current.update({ data: { n: 2 } }));
    await act(() => sleep(450));
    expect(result.current).toMatchObject({ saved: 'saved', project: { data: { n: 2 } } });
    const all = await store().list();
    const kept = await Promise.all(all.map(({ id }) => store().open<Data>(id)));
    expect(Object.fromEntries(kept.map(project => [project!.name, project!.data.n]))).toEqual({
      a: 2,
      'a (2)': 9
    });
  });

  it('is called after its video, with a number when the name is taken, until the person names it', async () => {
    const other = { tool: 'inserts', cover: null, variations: 1, durationMs: null, ready: [] };
    for (const name of ['a', 'b'])
      await store().save({ ...other, id: name, name, createdAt: 1, revision: 0, data: null });
    const { result } = renderHook(() => useProject(store(), 'p', blueprint));
    await waitFor(() => expect(result.current.state).toBe('ready'));
    const named = async (patch: ProjectPatch<Data>) => {
      act(() => result.current.update(patch));
      await act(() => sleep(400));
      expect((await store().open<Data>('p'))?.name).toBe(result.current.project?.name);
      return result.current.project?.name;
    };
    expect(await named({ data: { video: { name: 'a.mp4' } } })).toBe('a (2)');
    expect(await named({ data: { n: 1 } })).toBe('a (2)');
    expect(await named({ data: { video: { name: 'b.mp4' } } })).toBe('b (2)');
    // What the person typed stays as typed; an empty name is the video's again.
    expect(await named({ name: 'b' })).toBe('b');
    expect(await named({ name: 'Mine' })).toBe('Mine');
    expect(await named({ name: '' })).toBe('b (2)');
    expect(await named({ name: 'Mine' })).toBe('Mine');
    expect(await named({ data: { video: { name: 'c.mp4' } } })).toBe('Mine');
  });

  it('takes a name given from the home while it works, and goes on saving', async () => {
    const { result } = renderHook(() => useProject(store(), 'p', blueprint));
    await waitFor(() => expect(result.current.state).toBe('ready'));
    act(() => result.current.update({ data: { video: { name: 'a.mp4' }, n: 1 } }));
    await act(() => sleep(400));
    await act(async () => expect(await renameProject(store(), 'p', 'Mine')).toBe('saved'));
    expect(result.current.project?.name).toBe('Mine');
    // What it makes after that is kept, under the new name.
    act(() => result.current.update({ data: { n: 7 } }));
    await act(() => sleep(400));
    expect(result.current.saved).toBe('saved');
    expect(await store().open<Data>('p')).toMatchObject({ name: 'Mine', data: { n: 7 } });
    cleanup();
    expect(await renameProject(store(), 'p', 'Closed')).toBe('saved');
    expect((await store().open<Data>('p'))?.name).toBe('Closed');
    expect(await renameProject(store(), 'gone', 'x')).toBe('failed');
  });

  it('never writes over a project it cannot read', async () => {
    await store().save({
      id: 'p',
      tool: 'inserts',
      name: 'x',
      cover: null,
      variations: 1,
      durationMs: null,
      ready: [],
      createdAt: 1,
      revision: 0,
      data: { version: 'from the future' }
    });
    const { result } = renderHook(() => useProject(store(), 'p', blueprint));
    await waitFor(() => expect(result.current.state).toBe('unreadable'));
    act(() => result.current.update({ data: { n: 3, video: { name: 'a.mp4' } } }));
    await act(() => sleep(450));
    expect((await store().open<unknown>('p'))?.data).toEqual({ version: 'from the future' });
  });
});

// ---------------------------------------------------------------- the montage

describe('useMontage', () => {
  const docs = (): MontageDoc[] => [blankDoc(), blankDoc()];

  it('opens on the variation it was left on', () => {
    const { result } = renderHook(() =>
      useMontage({ docs: docs(), blank: blankDoc(), composed: false, index: 1 })
    );
    expect(result.current.index).toBe(1);
    const far = renderHook(() =>
      useMontage({ docs: docs(), blank: blankDoc(), composed: false, index: 9 })
    );
    expect(far.result.current.index).toBe(1);
  });

  it('makes a new montage a step of every variation, and drops the extra ones', () => {
    const { result } = renderHook(() =>
      useMontage({ docs: docs(), blank: blankDoc(), composed: false })
    );
    const made = { ...blankDoc(), placements: [placement(0)] };
    act(() => result.current.replace([made]));
    expect(result.current.docs).toHaveLength(1);
    expect(result.current.made).toBe(true);
    act(() => result.current.undo());
    expect(result.current.doc.placements).toEqual([]);
  });

  it('applies one change to every variation as a step in each', () => {
    const { result } = renderHook(() =>
      useMontage({ docs: docs(), blank: blankDoc(), composed: false })
    );
    act(() => result.current.editAll((doc, index) => ({ ...doc, hookText: `h${index}` })));
    expect(result.current.docs.map(doc => doc.hookText)).toEqual(['h0', 'h1']);
    act(() => result.current.show(1));
    expect(result.current.canUndo).toBe(true);
    act(() => result.current.undo());
    expect(result.current.doc.hookText).toBe('');
  });

  it('settles a live change in every variation, and keeps what is on screen in the snapshot', () => {
    const { result } = renderHook(() =>
      useMontage({ docs: docs(), blank: blankDoc(), composed: false })
    );
    act(() => result.current.editAll(doc => ({ ...doc, hookText: 'ab' }), true));
    expect(result.current.snapshot().map(doc => doc.hookText)).toEqual(['ab', 'ab']);
    expect(result.current.canUndo).toBe(false);
    act(() => result.current.settle());
    act(() => result.current.show(1));
    expect(result.current.canUndo).toBe(true);
    // One line was typed: it is taken back, and brought again, in every variation at once.
    act(() => result.current.undo());
    expect(result.current.docs.map(doc => doc.hookText)).toEqual(['', '']);
    act(() => result.current.redo());
    expect(result.current.docs.map(doc => doc.hookText)).toEqual(['ab', 'ab']);
  });

  it('takes a common change back only where it is still the last one', () => {
    const { result } = renderHook(() =>
      useMontage({ docs: docs(), blank: blankDoc(), composed: false })
    );
    act(() => result.current.editAll(doc => ({ ...doc, hookText: 'ab' })));
    act(() => result.current.show(1));
    act(() => result.current.edit(doc => ({ ...doc, voiceVolume: 0.5 })));
    act(() => result.current.show(0));
    act(() => result.current.undo());
    expect(result.current.docs.map(doc => doc.hookText)).toEqual(['', 'ab']);
    // The other one's own step is undone by itself, and then the common one.
    act(() => result.current.show(1));
    act(() => result.current.undo());
    expect(result.current.docs.map(doc => doc.voiceVolume)).toEqual([
      blankDoc().voiceVolume,
      blankDoc().voiceVolume
    ]);
    act(() => result.current.undo());
    expect(result.current.docs.map(doc => doc.hookText)).toEqual(['', '']);
  });

  it('ends a change to every variation before the person’s own step, or an undo', () => {
    const laid = () => ({ ...blankDoc(), placements: [placement(0), placement(1)] });
    const open = () =>
      renderHook(() => useMontage({ docs: [laid(), laid()], blank: blankDoc(), composed: true }))
        .result;
    const shifted = (doc: MontageDoc): MontageDoc => ({
      ...doc,
      placements: doc.placements.map(item => ({ ...item, volume: 0.3 }))
    });

    const own = open();
    act(() => own.current.editAll(shifted, true));
    act(() =>
      own.current.edit(doc => ({
        ...doc,
        placements: doc.placements.map(item =>
          item.slotIndex === 1 ? { ...item, volume: 0.9 } : item
        )
      }))
    );
    expect(own.current.doc.placements.map(item => item.byHand)).toEqual([undefined, true]);
    act(() => own.current.undo());
    expect(own.current.doc.placements.map(item => item.volume)).toEqual([0.3, 0.3]);

    const back = open();
    act(() => back.current.edit(doc => ({ ...doc, hookText: 'mine' })));
    act(() => back.current.editAll(shifted, true));
    act(() => back.current.undo());
    expect(back.current.doc.hookText).toBe('mine');
    for (const doc of back.current.docs)
      expect(doc.placements.some(item => item.volume === 0.3)).toBe(false);
    act(() => back.current.redo());
    for (const doc of back.current.docs)
      expect(doc.placements.every(item => item.volume === 0.3)).toBe(true);

    // The quiet that ends the common change does not end a drag that has begun since.
    const drag = open();
    act(() => drag.current.editAll(shifted, true));
    act(() => drag.current.edit(doc => ({ ...doc, hookText: 'a' }), true));
    act(() => drag.current.settleAll());
    expect(drag.current.live).toBe(true);

    // The rhythm comes under a drag: still one insert is the person's, not all of them.
    const under = open();
    const held = (volume: number) => (): MontageDoc => ({
      ...laid(),
      placements: [placement(0), { ...placement(1), volume }]
    });
    act(() => under.current.edit(held(0.5), true));
    act(() => under.current.editAll(shifted, true));
    act(() => under.current.edit(held(0.6), true));
    act(() => under.current.settle());
    expect(under.current.live).toBe(false);
    expect(under.current.doc.placements.map(item => item.byHand)).toEqual([undefined, true]);

    // A common change that changes nothing ends the one that was going all the same.
    const idle = open();
    act(() => idle.current.editAll(shifted, true));
    act(() => idle.current.editAll(doc => doc));
    act(() => idle.current.settleAll());
    expect(idle.current.live).toBe(false);
  });

  it('shows as many variations as are wanted, and keeps the others with their history', () => {
    const { result, rerender } = renderHook(
      ({ count }) => useMontage({ docs: docs(), blank: blankDoc(), composed: true, count }),
      { initialProps: { count: 2 } }
    );
    act(() => result.current.show(1));
    act(() => result.current.edit(doc => ({ ...doc, hookText: 'second' })));
    rerender({ count: 1 });
    expect(result.current.docs).toHaveLength(1);
    expect(result.current.index).toBe(0);
    expect(result.current.canUndo).toBe(false);
    expect(result.current.kept[1].hookText).toBe('second');
    act(() => result.current.edit(doc => ({ ...doc, hookText: 'first' })));
    rerender({ count: 2 });
    expect(result.current.docs.map(doc => doc.hookText)).toEqual(['first', 'second']);
    expect(result.current.index).toBe(1);
    act(() => result.current.undo());
    expect(result.current.doc.hookText).toBe('');
  });

  it('knows the inserts a person has changed, and forgets those put back', () => {
    const laid = { ...blankDoc(), placements: [placement(0), placement(1)] };
    const { result } = renderHook(() =>
      useMontage({ docs: [laid], blank: blankDoc(), composed: true })
    );
    const louder = (volume: number) => (doc: MontageDoc) => ({
      ...doc,
      placements: doc.placements.map(item => (item.slotIndex === 1 ? { ...item, volume } : item))
    });
    act(() => result.current.edit(louder(0.5), true));
    expect(result.current.doc.placements.map(item => item.byHand)).toEqual([undefined, true]);
    act(() => result.current.edit(() => laid, true));
    act(() => result.current.settle());
    expect(result.current.canUndo).toBe(false);
    act(() => result.current.edit(louder(0.5)));
    // A change made to all of them is the recipe's, not a hand's.
    act(() => result.current.editAll(doc => withZoom(doc, 'none')));
    expect(result.current.doc.placements.map(item => item.byHand)).toEqual([undefined, true]);
  });
});

// ---------------------------------------------------------------- the free changes

describe('useFreeChanges', () => {
  const harness = (
    docs: MontageDoc[],
    untouched: InsertsSetup | null = null,
    composition: FreeChangesOptions['composition'] = null
  ) =>
    renderHook(() => {
      const montage = useMontage({ docs, blank: blankDoc(), composed: false });
      const free = useFreeChanges({ montage, scope: 'scope', composition, untouched });
      return { montage, free };
    });
  const context = (over: Partial<FreeContext> = {}): FreeContext => ({
    totalMs: 40_000,
    words: null,
    facts: () => null,
    clips: [fact('clip-0')],
    read: [fact('clip-0')],
    folders: [],
    hooks: { folderId: null, clips: [] as ClipFacts[] },
    music: { folderId: null, clips: [] as ClipFacts[] },
    ...over
  });
  const hooked = (text: string): InsertsSetup => ({
    ...INITIAL_SETUP,
    hook: { ...INITIAL_SETUP.hook, source: 'folder', folder: { id: 'H', name: 'Hooks' }, text }
  });
  const withHookOn = (): MontageDoc => ({
    ...blankDoc(),
    hook: { clipKey: 'hook-1', durationMs: 3000, offsetMs: 0 }
  });

  it('makes the hook line typed letter by letter one step, after the typing stops', () => {
    vi.useFakeTimers();
    const { result } = harness([withHookOn(), withHookOn()]);
    let before = hooked('');
    for (const text of ['A', 'AB', 'ABC']) {
      const after = hooked(text);
      act(() => result.current.free.recipeEdited(before, after));
      before = after;
    }
    expect(result.current.montage.docs.map(doc => doc.hookText)).toEqual(['ABC', 'ABC']);
    expect(result.current.montage.canUndo).toBe(false);
    act(() => void vi.advanceTimersByTime(TYPING_SETTLE_MS));
    act(() => result.current.montage.undo());
    expect(result.current.montage.doc.hookText).toBe('');
  });

  it('puts the hook and its line when the folder the person chose is read after the montage was made without one', () => {
    const { result } = harness([blankDoc()]);
    act(() =>
      result.current.free.recipeEdited(
        { ...INITIAL_SETUP, hook: { ...INITIAL_SETUP.hook, source: 'none' } },
        hooked('Дивись')
      )
    );
    // The folder is not read yet: nothing to lay.
    act(() => result.current.free.known(context()));
    expect(result.current.montage.doc.hook).toBeNull();
    act(() =>
      result.current.free.known(
        context({ hooks: { folderId: 'H', clips: [fact('hook-1', '__hooks')] } })
      )
    );
    expect(result.current.montage.doc.hook?.clipKey).toBe('hook-1');
    expect(result.current.montage.doc.hookText).toBe('Дивись');
    act(() => result.current.montage.undo());
    expect(result.current.montage.doc.hook).toBeNull();
  });

  it('lays the music once, when the folder the person asked for is read, never on a plain read', () => {
    const { result } = harness([blankDoc(), blankDoc()]);
    const song = [fact('song-1', '__music'), fact('song-2', '__music')];
    // A folder read when nobody asked (the screen was opened) changes nothing.
    act(() => result.current.free.known(context({ music: { folderId: 'X', clips: song } })));
    expect(result.current.montage.doc.music).toBeNull();
    // Asked for, but not read yet: nothing to lay.
    act(() =>
      result.current.free.recipeEdited(INITIAL_SETUP, {
        ...INITIAL_SETUP,
        music: { id: 'M', name: 'Music' }
      })
    );
    expect(result.current.montage.doc.music).toBeNull();
    act(() => result.current.free.known(context({ music: { folderId: 'M', clips: song } })));
    const first = result.current.montage.docs.map(doc => doc.music?.clipKey);
    expect(first.every(Boolean)).toBe(true);
    expect(new Set(first).size).toBe(2);
    act(() =>
      result.current.free.known(
        context({ music: { folderId: 'M', clips: [fact('song-9', '__music')] } })
      )
    );
    expect(result.current.montage.docs.map(doc => doc.music?.clipKey)).toEqual(first);
  });

  it('takes the hook and the music a new montage already names from its first read', () => {
    const recipe: InsertsSetup = { ...hooked('Дивись'), music: { id: 'M', name: 'Music' } };
    const { result } = harness([blankDoc(), blankDoc()], recipe);
    act(() =>
      result.current.free.known(
        context({
          hooks: { folderId: 'H', clips: [fact('hook-1', '__hooks'), fact('hook-2', '__hooks')] },
          music: { folderId: 'M', clips: [fact('song-1', '__music'), fact('song-2', '__music')] }
        })
      )
    );
    const { docs } = result.current.montage;
    expect(docs.every(doc => doc.hook && doc.music)).toBe(true);
    expect(docs.map(doc => doc.hookText)).toEqual(['Дивись', 'Дивись']);
  });

  it('lays nothing from the recipe on a montage that already has something', () => {
    const { result } = harness([blankDoc()], null);
    act(() =>
      result.current.free.known(
        context({
          hooks: { folderId: 'H', clips: [fact('hook-1', '__hooks')] },
          music: { folderId: 'M', clips: [fact('song-1', '__music')] }
        })
      )
    );
    expect(result.current.montage.doc.hook).toBeNull();
    expect(result.current.montage.doc.music).toBeNull();
    expect(result.current.montage.canUndo).toBe(false);
  });

  it('changes the motion of the inserts on every variation as one step each, with no new montage', () => {
    const laid = (): MontageDoc => ({ ...blankDoc(), placements: [placement(0), placement(1)] });
    const { result } = harness([laid(), laid()]);
    act(() => result.current.free.recipeEdited(INITIAL_SETUP, { ...INITIAL_SETUP, zoom: 'none' }));
    expect(
      result.current.montage.docs.flatMap(doc => doc.placements.map(entry => entry.zoom))
    ).toEqual(['none', 'none', 'none', 'none']);
    act(() => result.current.montage.undo());
    expect(result.current.montage.doc.placements.map(entry => entry.zoom)).toEqual([
      'combo',
      'combo'
    ]);
  });

  it('changes how long the hook is on every variation', () => {
    const { result } = harness([withHookOn(), withHookOn()]);
    act(() => result.current.free.known(context()));
    const before = hooked('');
    act(() =>
      result.current.free.recipeEdited(before, {
        ...before,
        hook: { ...before.hook, durationSeconds: 5 }
      })
    );
    expect(result.current.montage.docs.map(doc => doc.hook?.durationMs)).toEqual([5000, 5000]);
  });

  describe('of the rhythm', () => {
    const every = (everySeconds: number): InsertsSetup => ({
      ...INITIAL_SETUP,
      timing: { ...INITIAL_SETUP.timing, everySeconds }
    });
    const answer: InsertsAnswer = { themes: [], wish: [], without: [] };
    const read = () =>
      context({
        words: analysis.words,
        clips: ['0', '1', '2', '3'].map(key => fact(`clip-${key}`))
      });
    const laid = (): MontageDoc => ({ ...withHookOn(), placements: [placement(1)] });

    it('lay the inserts anew from the answer that was paid for, as one step to undo', () => {
      vi.useFakeTimers();
      const { result } = harness([laid(), laid()], null, { answer, at: 1 });
      act(() => result.current.free.known(read()));
      expect(result.current.montage.doc.placements).toEqual([placement(1)]);
      act(() => result.current.free.recipeEdited(every(6), every(20)));
      const rare = result.current.montage.doc.placements.length;
      act(() => result.current.free.recipeEdited(every(20), every(7)));
      const { docs } = result.current.montage;
      expect(docs[0].placements.length).toBeGreaterThan(rare);
      expect(docs[1].placements).not.toEqual(docs[0].placements);
      // The hook stays, and the first insert comes after it and the gap.
      expect(docs[0].hook).toEqual(withHookOn().hook);
      expect(docs[0].placements[0].startMs).toBeGreaterThanOrEqual(6000);
      expect(mocks.plan).not.toHaveBeenCalled();
      act(() => void vi.advanceTimersByTime(TYPING_SETTLE_MS));
      act(() => result.current.montage.undo());
      expect(result.current.montage.doc.placements).toEqual([placement(1)]);
      expect(result.current.montage.canUndo).toBe(false);
    });

    it('turn to «auto» and back for nothing, around what the person made their own', () => {
      const own = { ...placement(1), byHand: true as const };
      const { result } = harness([{ ...laid(), placements: [own] }], null, { answer, at: 1 });
      const auto: InsertsSetup = {
        ...INITIAL_SETUP,
        timing: { ...INITIAL_SETUP.timing, mode: 'auto' }
      };
      act(() => result.current.free.known(read()));
      act(() => result.current.free.recipeEdited(every(6), auto));
      expect(result.current.montage.doc.placements).toEqual([own]);
      act(() => result.current.free.recipeEdited(auto, every(7)));
      expect(result.current.montage.doc.placements.length).toBeGreaterThan(1);
      expect(result.current.montage.doc.placements).toContainEqual(own);
      expect(mocks.plan).not.toHaveBeenCalled();
    });

    it('wait for the words and the clips to be read', () => {
      const { result } = harness([laid()], null, { answer, at: 1 });
      act(() => result.current.free.known(context()));
      act(() => result.current.free.recipeEdited(every(6), every(10)));
      expect(result.current.montage.doc.placements).toEqual([placement(1)]);
      act(() => result.current.free.known(read()));
      expect(result.current.montage.doc.placements.length).toBeGreaterThan(1);
    });

    it('wait for the themes of the clips, which the answer names', () => {
      const { result } = harness([laid()], null, { answer, at: 1 });
      act(() => result.current.free.known({ ...read(), unsettled: true }));
      act(() => result.current.free.recipeEdited(every(6), every(10)));
      expect(result.current.montage.doc.placements).toEqual([placement(1)]);
      act(() => result.current.free.known(read()));
      expect(result.current.montage.doc.placements.length).toBeGreaterThan(1);
    });

    it('leave a montage whose answer was not kept as it is', () => {
      const { result } = harness([laid()]);
      act(() => result.current.free.known(read()));
      act(() => result.current.free.recipeEdited(every(6), every(10)));
      expect(result.current.montage.doc.placements).toEqual([placement(1)]);
    });
  });

  it('takes nothing when there is nothing to change', () => {
    const { result } = harness([blankDoc()]);
    act(() => result.current.free.known(context()));
    act(() => result.current.free.recipeEdited(INITIAL_SETUP, { ...INITIAL_SETUP, zoom: 'none' }));
    expect(result.current.montage.canUndo).toBe(false);
  });
});

// ---------------------------------------------------------------- the reading

describe('useReading', () => {
  const agentOn = { ready: true, transcription: 1 };
  const loaded = (clips: ClipFacts[]) => ({ clips, truncated: false, unreadable: 0 });
  const render = (initial: { setup: InsertsSetup; agent?: typeof agentOn }) =>
    renderHook(
      (props: { setup: InsertsSetup; agent: typeof agentOn }) =>
        useReading({
          teamId: 'space',
          setup: props.setup,
          stored: null,
          media: media(),
          agent: props.agent
        }),
      { initialProps: { agent: agentOn, ...initial } }
    );

  it('listens exactly once to a video chosen with no facts in the cache', async () => {
    mocks.analyze.mockResolvedValue(analysis);
    mocks.folder.mockResolvedValue(loaded([fact('c1')]));
    mocks.download.mockResolvedValue({ kind: 'agent', transferUrl: 'u', grant: 'g' });
    const { result, rerender } = render({ setup: withFolders('a') });
    await waitFor(() => expect(result.current.voice).toBe('ready'), { timeout: 3000 });
    // Its content became known during the read: that does not read it again.
    rerender({ setup: withFolders('a'), agent: agentOn });
    await act(() => sleep(450));
    expect(mocks.analyze).toHaveBeenCalledTimes(1);
  });

  it('does not listen again when the folders change', async () => {
    mocks.analyze.mockResolvedValue(analysis);
    mocks.folder.mockResolvedValue(loaded([fact('c1')]));
    mocks.download.mockResolvedValue({ kind: 'agent', transferUrl: 'u', grant: 'g' });
    const { result, rerender } = render({ setup: withFolders('a') });
    await waitFor(() => expect(result.current.clips).toBe('ready'), { timeout: 3000 });
    rerender({ setup: withFolders('a', 'b'), agent: agentOn });
    await waitFor(() => expect(mocks.folder).toHaveBeenCalledTimes(3), { timeout: 3000 });
    expect(mocks.analyze).toHaveBeenCalledTimes(1);
    expect(result.current.analysis).not.toBeNull();
  });

  it('keeps the newer result when an older read finishes late', async () => {
    mocks.analyze.mockResolvedValue(analysis);
    mocks.download.mockResolvedValue({ kind: 'agent', transferUrl: 'u', grant: 'g' });
    let slow: (value: unknown) => void = () => undefined;
    mocks.folder.mockImplementation(async (input: { folderId: string; folderName: string }) =>
      input.folderId === 'a'
        ? new Promise(resolve => {
            slow = resolve;
          })
        : loaded([fact('from-b', input.folderName)])
    );
    const { result, rerender } = render({ setup: withFolders('a') });
    await waitFor(() => expect(mocks.folder).toHaveBeenCalled(), { timeout: 3000 });
    rerender({ setup: withFolders('b'), agent: agentOn });
    await waitFor(() => expect(result.current.library.clips.map(c => c.key)).toEqual(['from-b']), {
      timeout: 3000
    });
    await act(async () => {
      slow(loaded([fact('from-a')]));
      await sleep(20);
    });
    expect(result.current.library.clips.map(c => c.key)).toEqual(['from-b']);
  });

  it('waits for the agent, and goes by itself when it comes', async () => {
    mocks.analyze.mockResolvedValue(analysis);
    mocks.folder.mockResolvedValue(loaded([fact('c1')]));
    mocks.download.mockResolvedValue({ kind: 'agent', transferUrl: 'u', grant: 'g' });
    const { result, rerender } = render({
      setup: withFolders('a'),
      agent: { ready: false, transcription: 1 }
    });
    await waitFor(() => expect(result.current.needsAgent).toBe(true), { timeout: 3000 });
    expect(mocks.analyze).not.toHaveBeenCalled();
    rerender({ setup: withFolders('a'), agent: agentOn });
    await waitFor(() => expect(result.current.voice).toBe('ready'), { timeout: 3000 });
    expect(mocks.analyze).toHaveBeenCalledTimes(1);
  });

  it('goes on listening through a break in the link, and never calls it failed', async () => {
    mocks.analyze.mockRejectedValueOnce(new Error('CONNECTION_FAILED')).mockResolvedValue(analysis);
    mocks.folder.mockResolvedValue(loaded([fact('c1')]));
    mocks.download.mockResolvedValue({ kind: 'agent', transferUrl: 'u', grant: 'g' });
    const { result } = render({ setup: withFolders('a') });
    await waitFor(() => expect(mocks.analyze).toHaveBeenCalledTimes(1), { timeout: 3000 });
    await act(() => sleep(0));
    expect(result.current.voice).toBe('running');
    await linkBack();
    await waitFor(() => expect(result.current.voice).toBe('ready'), { timeout: 3000 });
    // The same content is asked about: the app joins it to the listening that runs.
    expect(mocks.analyze.mock.calls.map(([input]) => input.contentKey)).toEqual(['c1', 'c1']);
  });

  it('shows a stopped first reading as stopped, and goes on with retry', async () => {
    mocks.folder.mockImplementation(() => new Promise(() => undefined));
    const { result } = render({ setup: { ...withFolders('a'), voice: null } });
    await waitFor(() => expect(result.current.clips).toBe('running'), { timeout: 3000 });
    act(() => result.current.cancel());
    expect(result.current.stopped).toBe(true);
    expect(result.current.clips).toBe('idle');
    mocks.folder.mockResolvedValue(loaded([fact('c1')]));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.clips).toBe('ready'), { timeout: 3000 });
    expect(result.current.stopped).toBe(false);
  });
});

// ---------------------------------------------------------------- composing

describe('usePlan', () => {
  const reading = (): ReadingHandle =>
    ({
      voice: 'ready',
      clips: 'ready',
      step: null,
      fraction: null,
      analysis,
      library: {
        clips: ['0', '1', '2', '3', '4', '5'].map(key => fact(`clip-${key}`, 'A')),
        hooks: mocks.hooksAndMusic.hooks,
        music: mocks.hooksAndMusic.music,
        truncated: false,
        unreadable: 0
      },
      folders: [{ id: 'a', name: 'A' }],
      fromTranscript: false,
      needsAgent: false,
      stopped: false,
      error: null,
      notSaved: false,
      saveTranscript: vi.fn(),
      cancel: vi.fn(),
      retry: vi.fn(),
      listenAgain: vi.fn()
    }) as unknown as ReadingHandle;
  const setup = { ...withFolders('a'), variations: 2 };
  const harness = (onComposed = vi.fn(), docs: MontageDoc[] = [], first: InsertsSetup = setup) =>
    renderHook(() => {
      const [recipe, setRecipe] = useState(first);
      const montage = useMontage({
        docs,
        blank: blankDoc(),
        composed: false,
        count: recipe.variations
      });
      const read = reading();
      const [composed, setComposed] = useState<string | null>(null);
      const [answer, setAnswer] = useState<InsertsAnswer | null>(null);
      const plan = usePlan({
        teamId: 'space',
        scope: 'scope',
        setup: recipe,
        reading: read,
        montage,
        composed,
        answer,
        at: 1_000,
        onComposed: made => {
          onComposed(made);
          setComposed(made.composed);
          setAnswer(made.answer);
        }
      });
      return {
        montage,
        plan,
        want: (variations: number) => setRecipe(now => ({ ...now, variations }))
      };
    });

  it('composes once however many times the button is pressed, and the montage is a step to undo', async () => {
    mocks.plan.mockResolvedValue({
      plan: { parts: [{ first: 0, last: 0, folder: 'A', kind: 'theme' }], wish: [], without: [] },
      price: 3,
      reused: false
    });
    const onComposed = vi.fn();
    const { result } = harness(onComposed);
    expect(result.current.plan.state).toBe('ready');
    act(() => {
      result.current.plan.run();
      result.current.plan.run();
    });
    await waitFor(() => expect(result.current.plan.state).toBe('fresh'), { timeout: 3000 });
    expect(mocks.plan).toHaveBeenCalledTimes(1);
    expect(onComposed).toHaveBeenCalledTimes(1);
    const [fn, asked] = mocks.plan.mock.calls[0];
    expect(fn).toBe('inserts-plan');
    expect(asked).toMatchObject({ folders: [{ name: 'A' }], wish: '', variations: 2 });
    expect(asked.phrases[0]).toEqual({ text: 'w0 w1 w2 w3', atSeconds: 0 });
    // The rhythm is free: it is neither asked about nor a part of what is paid for.
    expect(asked).not.toHaveProperty('timing');
    const made = onComposed.mock.calls[0][0];
    expect(made.composed).toBe(composeKey(setup));
    expect(made.answer.themes[0]).toMatchObject({ startMs: 0, folder: 'A', kind: 'theme' });
    expect(made.docs).toEqual(result.current.montage.docs);
    expect(result.current.montage.docs).toHaveLength(2);
    expect(result.current.montage.doc.placements.length).toBeGreaterThan(0);
    act(() => result.current.montage.undo());
    expect(result.current.montage.doc.placements).toEqual([]);
  });

  it('says that «auto» found nothing to lay, and only while there is nothing', async () => {
    mocks.plan.mockResolvedValue({
      plan: { parts: [{ first: 0, last: 0, folder: '', kind: 'fill' }], wish: [], without: [] },
      price: 3,
      reused: false
    });
    const auto: InsertsSetup = { ...setup, timing: { ...setup.timing, mode: 'auto' } };
    const { result } = harness(vi.fn(), [], auto);
    // Before the words are matched there is nothing to say, and nothing to draw.
    expect(result.current.plan).toMatchObject({ state: 'ready', unmatched: null, places: [] });
    act(() => result.current.plan.run());
    await waitFor(() => expect(result.current.plan.state).toBe('fresh'), { timeout: 3000 });
    expect(result.current.montage.doc.placements).toEqual([]);
    expect(result.current.plan.unmatched).toBe('words');
    const own = { ...blankDoc(), placements: [placement(1)] };
    act(() => result.current.montage.replace([own, own]));
    expect(result.current.plan.unmatched).toBe(null);
  });

  it('says that the wish kept every folder out, whatever the rhythm', async () => {
    mocks.plan.mockResolvedValue({
      plan: {
        parts: [{ first: 0, last: 0, folder: 'A', kind: 'theme' }],
        wish: [],
        without: [{ folder: 'A', first: 0, last: 99 }]
      },
      price: 3,
      reused: false
    });
    const { result } = harness(vi.fn(), [], setup);
    act(() => result.current.plan.run());
    await waitFor(() => expect(result.current.plan.state).toBe('fresh'), { timeout: 3000 });
    expect(result.current.montage.doc.placements).toEqual([]);
    expect(result.current.plan.unmatched).toBe('wish');
  });

  it('says nothing of a lane the person emptied', async () => {
    mocks.plan.mockResolvedValue({
      plan: { parts: [{ first: 0, last: 0, folder: 'A', kind: 'theme' }], wish: [], without: [] },
      price: 3,
      reused: false
    });
    const auto: InsertsSetup = {
      ...setup,
      timing: { ...setup.timing, mode: 'auto', leadInSeconds: 0 }
    };
    const { result } = harness(vi.fn(), [], auto);
    act(() => result.current.plan.run());
    await waitFor(() => expect(result.current.plan.state).toBe('fresh'), { timeout: 3000 });
    expect(result.current.montage.doc.placements.length).toBeGreaterThan(0);
    act(() => result.current.montage.replace([blankDoc(), blankDoc()]));
    expect(result.current.plan.unmatched).toBe(null);
  });

  it('changes only the inserts: the hook, its volume and the music that stand stay, in one step to undo', async () => {
    mocks.plan.mockResolvedValue({ plan: {}, price: 3, reused: false });
    const standing = (): MontageDoc => ({
      ...blankDoc(),
      hook: { clipKey: 'hook-2', durationMs: 3000, offsetMs: 1500, volume: 0.3 },
      hookText: 'Дивись',
      music: { clipKey: 'song-2', offsetMs: 4000 }
    });
    const recipe: InsertsSetup = {
      ...setup,
      hook: { ...setup.hook, source: 'folder', folder: { id: 'H', name: 'Hooks' }, text: 'Дивись' },
      music: { id: 'M', name: 'Music' }
    };
    mocks.hooksAndMusic = {
      hooks: [fact('hook-1', '__hooks'), fact('hook-2', '__hooks')],
      music: [fact('song-1', '__music'), fact('song-2', '__music')]
    };
    const { result } = harness(vi.fn(), [standing(), standing()], recipe);
    act(() => result.current.plan.run());
    await waitFor(() => expect(result.current.plan.state).toBe('fresh'), { timeout: 3000 });
    for (const doc of result.current.montage.docs) {
      expect(doc.hook).toMatchObject({ clipKey: 'hook-2', offsetMs: 1500, volume: 0.3 });
      expect(doc.music).toEqual({ clipKey: 'song-2', offsetMs: 4000 });
      expect(doc.placements.length).toBeGreaterThan(0);
    }
    act(() => result.current.montage.undo());
    expect(result.current.montage.doc.placements).toEqual([]);
    expect(result.current.montage.doc.hook?.volume).toBe(0.3);
    expect(result.current.montage.canUndo).toBe(false);
  });

  const answer = {
    plan: { parts: [{ first: 0, last: 0, folder: 'A', kind: 'theme' }], wish: [], without: [] }
  };

  it('adds a variation for its own price, and leaves the ones there are as they were', async () => {
    mocks.plan.mockResolvedValue({ ...answer, price: 3, reused: false });
    const onComposed = vi.fn();
    const { result } = harness(onComposed);
    const whole = result.current.plan.price!;
    act(() => result.current.plan.run());
    await waitFor(() => expect(result.current.plan.state).toBe('fresh'), { timeout: 3000 });
    act(() => result.current.montage.edit(doc => ({ ...doc, hookText: 'mine' })));
    const before = result.current.montage.docs;

    // Fewer costs nothing, and neither does the number they were made for.
    act(() => result.current.want(1));
    expect(result.current.plan.state).toBe('fresh');
    expect(result.current.montage.docs).toHaveLength(1);
    act(() => result.current.want(2));
    expect(result.current.plan.state).toBe('fresh');
    expect(result.current.montage.docs).toEqual(before);

    act(() => result.current.want(3));
    expect(result.current.plan).toMatchObject({ state: 'ready', price: 1, adding: 1 });
    expect(whole).toBeGreaterThan(1);
    act(() => result.current.plan.run());
    await waitFor(() => expect(result.current.plan.state).toBe('fresh'), { timeout: 3000 });
    expect(mocks.plan.mock.calls[1][1]).toMatchObject({ variations: 3, expectedPrice: 1 });
    const { docs, index } = result.current.montage;
    expect(docs).toHaveLength(3);
    expect(docs[0]).toBe(before[0]);
    expect(docs[1]).toBe(before[1]);
    expect(docs[2].placements.length).toBeGreaterThan(0);
    expect(index).toBe(2);
    // The one added is laid from the moment the others were.
    expect(onComposed.mock.calls[1][0].at).toBe(1_000);
  });

  it('asks the price the server counts when it is another one', async () => {
    mocks.plan.mockRejectedValueOnce(new TeamApiError('PRICE_CHANGED', false, { price: 9 }));
    mocks.plan.mockResolvedValueOnce({ ...answer, price: 9, reused: false });
    const { result } = harness();
    act(() => result.current.plan.run());
    await waitFor(() => expect(result.current.plan.price).toBe(9), { timeout: 3000 });
    expect(result.current.plan.state).toBe('ready');
    expect(result.current.plan.error).toBe('insertsPriceMoved');
    act(() => result.current.plan.run());
    await waitFor(() => expect(result.current.plan.state).toBe('fresh'), { timeout: 3000 });
    expect(mocks.plan.mock.calls[1][1].expectedPrice).toBe(9);
    expect(result.current.plan.error).toBeNull();
  });

  it('asks again under the same key after a failure that charged nothing', async () => {
    mocks.plan.mockRejectedValueOnce(new Error('NETWORK'));
    mocks.plan.mockResolvedValueOnce({ plan: {}, price: 0, reused: true });
    const { result } = harness();
    act(() => result.current.plan.run());
    await waitFor(() => expect(result.current.plan.error).not.toBeNull(), { timeout: 3000 });
    act(() => result.current.plan.run());
    await waitFor(() => expect(result.current.plan.state).toBe('fresh'), { timeout: 3000 });
    const [first, second] = mocks.plan.mock.calls.map(call => call[1].jobKey);
    expect(first).toBe(second);
  });
});

// ---------------------------------------------------------------- exporting

describe('useMovieExport', () => {
  const voice = { id: 'voice-1', name: 'Місто.mp4' };
  const twoDocs = (): MontageDoc[] => [
    { ...blankDoc(), placements: [placement(0)] },
    { ...blankDoc(), placements: [placement(0), placement(1)] }
  ];
  const harness = (
    job: MovieJob | null = null,
    results: MovieRecord[] = [],
    over: Partial<Parameters<typeof useMovieExport>[0]> = {},
    docs = twoDocs()
  ) =>
    renderHook(() => {
      const montage = useMontage({ docs, blank: blankDoc(), composed: true });
      const [state, setState] = useState<{ job: MovieJob | null; results: MovieRecord[] }>({
        job,
        results
      });
      const ledger: Ledger = { ...state, change: make => setState(make) };
      const exporting = useMovieExport({
        teamId: 'space',
        scope: 'scope',
        montage,
        voice,
        analysis,
        media: { facts: () => null },
        destination: null,
        setDestination: () => undefined,
        ledger,
        toolContract: 1,
        notifyStateChanged: () => undefined,
        ...over
      });
      return { montage, exporting, ledger };
    });

  beforeEach(() => {
    mocks.spaceRoot.mockResolvedValue('root-id');
    mocks.download.mockResolvedValue({ kind: 'agent', transferUrl: 'u', grant: 'g' });
    let count = 0;
    mocks.startProcess.mockImplementation(async () => ({
      operationId: `op-${++count}`,
      sourceGrant: 's',
      finalizeGrant: 'f'
    }));
  });

  it('makes the variations one after another, each from what it was when the button was pressed', async () => {
    const done: ((value: unknown) => void)[] = [];
    mocks.agentProcess.mockImplementation(() => new Promise(resolve => done.push(resolve)));
    const { result } = harness();
    act(() => result.current.exporting.start([0, 1]));
    await waitFor(() => expect(mocks.agentProcess).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(result.current.exporting.waiting.map(item => item.variation)).toEqual([1]);
    // The montage is edited while the first is made: the second is still the one pressed for.
    act(() =>
      result.current.montage.editAll(doc => ({
        ...doc,
        placements: [...doc.placements, placement(7)]
      }))
    );
    expect(mocks.agentProcess.mock.calls[0][0].options.placements).toHaveLength(1);
    expect(mocks.agentProcess).toHaveBeenCalledTimes(1);
    await act(async () => done[0]({ state: 'succeeded', materialId: 'm1' }));
    await waitFor(() => expect(mocks.agentProcess).toHaveBeenCalledTimes(2), { timeout: 3000 });
    expect(mocks.agentProcess.mock.calls[1][0].options.placements).toHaveLength(2);
    await act(async () => done[1]({ state: 'succeeded', materialId: 'm2' }));
    await waitFor(() => expect(result.current.exporting.results).toHaveLength(2), {
      timeout: 3000
    });
    // Both are in the journal of clips already used.
    expect(readJournal('scope').length).toBeGreaterThan(0);
  });

  it('makes a file without the words only when nothing in it is drawn from them', async () => {
    mocks.agentProcess.mockImplementation(() => new Promise(() => undefined));
    const plain = (): MontageDoc[] => [{ ...blankDoc('none'), placements: [placement(0)] }];
    const reinsert = { fps: 30, captions: null };
    // Replaced inserts, found or laid by hand: the same run with the words and without them.
    for (const mode of [reinsert, null]) {
      for (const heard of [analysis, null]) {
        const { result, unmount } = harness(null, [], { analysis: heard, reinsert: mode }, plain());
        mocks.agentProcess.mockClear();
        act(() => result.current.exporting.start([0]));
        await waitFor(() => expect(mocks.agentProcess).toHaveBeenCalledTimes(1), {
          timeout: 3000
        });
        expect(mocks.agentProcess.mock.calls[0][0].options).toEqual({
          placements: [expect.objectContaining({ slotIndex: 0 })],
          captionsId: null
        });
        unmount();
      }
    }
    // Captions are drawn from the words.
    mocks.agentProcess.mockClear();
    const { result } = harness(null, [], { analysis: null });
    act(() => result.current.exporting.start([0]));
    await waitFor(
      () => expect(result.current.exporting.results[0]?.text).toBe('insertsErrorSource'),
      {
        timeout: 3000
      }
    );
    expect(mocks.agentProcess).not.toHaveBeenCalled();
  });

  it('does not start a second export while one found in the project is still running', async () => {
    const job: MovieJob = { id: 'old-op', target: 'space', index: 0, started: 1, folderId: null };
    mocks.agentProcess.mockResolvedValue({ state: 'succeeded', materialId: 'm' });
    const { result } = harness(job);
    expect(result.current.exporting.running).not.toBeNull();
    act(() => result.current.exporting.start([1]));
    await act(() => sleep(100));
    expect(mocks.download).not.toHaveBeenCalled();
    expect(result.current.exporting.waiting.map(item => item.variation)).toEqual([1]);
    // The observer says the first one ended: the waiting one begins.
    await act(async () => mocks.finishers.at(-1)?.({ state: 'done', name: '', materialId: 'm0' }));
    await waitFor(() => expect(mocks.agentProcess).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(result.current.ledger.results.map(entry => entry.id)).toContain('old-op');
  });

  describe('after an upload that failed', () => {
    const ended = (state: string, resultMaterialId: string | null = null) => ({
      state,
      resultMaterialId
    });
    const states = (view: ReturnType<typeof harness>) =>
      view.result.current.ledger.results.map(({ id, result }) => [id, result.state]);
    const forgotten = () =>
      mocks.local.mock.calls.filter(([url]) => url === '/api/inserts/kept/forget');
    const press = async (view: ReturnType<typeof harness>, runs: number) => {
      act(() => view.result.current.exporting.start([0]));
      await waitFor(() => expect(mocks.agentProcess).toHaveBeenCalledTimes(runs), {
        timeout: 3000
      });
    };
    beforeEach(() => {
      mocks.agentProcess.mockReset().mockResolvedValue({ state: 'failed' });
      mocks.operation.mockReset().mockResolvedValue(ended('failed'));
      mocks.cancelOperation.mockReset().mockResolvedValue(ended('failed'));
      mocks.local.mockReset().mockResolvedValue({});
    });
    /** One export whose upload failed, and what the space says of it from then on. */
    const failedOnce = async () => {
      const view = harness(null, [], { projectId: 'project-1' });
      await press(view, 1);
      await waitFor(() => expect(states(view)).toEqual([['op-1', 'failed']]), { timeout: 3000 });
      return view;
    };

    it('takes the video that is in the space for the result, though the app says it failed', async () => {
      mocks.operation.mockResolvedValue(ended('succeeded', 'm1'));
      const view = harness(null, [], { projectId: 'project-1' });
      await press(view, 1);
      await waitFor(() => expect(states(view)).toEqual([['op-1', 'done']]), { timeout: 3000 });
      expect(forgotten().map(([, body]) => body)).toEqual([{ id: 'project-1', variation: 0 }]);
    });

    it('closes the failed run in the space before it goes again, and only then', async () => {
      const view = await failedOnce();
      const order: string[] = [];
      mocks.cancelOperation.mockImplementation(async (_team: string, id: string) => {
        order.push(`close ${id}`);
        return ended('canceled');
      });
      mocks.agentProcess.mockImplementation(async () => {
        order.push('go');
        return { state: 'succeeded', materialId: 'm2' };
      });
      await press(view, 2);
      expect(order).toEqual(['close op-1', 'go']);
      await waitFor(() => expect(states(view)).toContainEqual(['op-2', 'done']), { timeout: 3000 });
    });

    it('makes no second copy when the first one arrived after all', async () => {
      const view = await failedOnce();
      mocks.cancelOperation.mockResolvedValue(ended('succeeded', 'm1'));
      act(() => view.result.current.exporting.start([0]));
      await waitFor(() => expect(states(view)).toEqual([['op-1', 'done']]), { timeout: 3000 });
      expect(mocks.startProcess).toHaveBeenCalledTimes(1);
      expect(mocks.agentProcess).toHaveBeenCalledTimes(1);
      expect(view.result.current.exporting.running).toBeNull();
    });

    it('still makes a montage edited since, after the page was opened anew too', async () => {
      const first = await failedOnce();
      const results = [...first.result.current.ledger.results];
      first.unmount();
      mocks.cancelOperation.mockResolvedValue(ended('succeeded', 'm1'));
      const [voiced, other] = twoDocs();
      const edited = [{ ...voiced!, placements: [...voiced!.placements, placement(5)] }, other!];
      const view = harness(null, results, { projectId: 'project-1' }, edited);
      await press(view, 2);
      expect(states(view)).toContainEqual(['op-1', 'done']);

      // Not edited: what arrived is the result.
      const same = harness(null, results, { projectId: 'project-1' });
      act(() => same.result.current.exporting.start([0]));
      await waitFor(() => expect(states(same)).toEqual([['op-1', 'done']]), { timeout: 3000 });
      expect(mocks.agentProcess).toHaveBeenCalledTimes(2);
    });

    it('goes on when the space knows no such run', async () => {
      const view = await failedOnce();
      const { TeamApiError } = await import('../apps/web/src/api/team');
      mocks.cancelOperation.mockRejectedValue(new TeamApiError('NOT_FOUND', false));
      await press(view, 2);
    });
  });

  describe('with stitching', () => {
    type Request = {
      source: { id: string; name: string };
      ask: unknown;
      had: object;
      signal: AbortSignal;
      started(id: string, folderId: string | null): void;
    };
    const asked = (at: number) => mocks.stitch.mock.calls[at] as [Request, (e: unknown) => void];
    const stitches = (count: number) =>
      waitFor(() => expect(mocks.stitch).toHaveBeenCalledTimes(count), { timeout: 3000 });
    const end = (outcome: object) => act(async () => mocks.finishers.at(-1)?.(outcome));

    beforeEach(() => {
      localStorage.removeItem('soty.studio.stitch');
      mocks.stitch.mockReset().mockResolvedValue(undefined);
      let made = 0;
      mocks.agentProcess.mockImplementation(async () => ({
        state: 'succeeded',
        materialId: `m${++made}`
      }));
    });

    it('is off for a new person, and is remembered once switched', () => {
      const first = harness();
      expect(first.result.current.exporting.stitching.on).toBe(false);
      act(() => first.result.current.exporting.stitching.setOn(true));
      first.unmount();
      expect(harness().result.current.exporting.stitching.on).toBe(true);
    });

    it('stitches each variation after its render, and keeps the clean videos', async () => {
      const { result } = harness();
      act(() => result.current.exporting.stitching.setOn(true));
      act(() => result.current.exporting.start([0, 1]));
      await stitches(1);
      // The first one is finished whole before the second one is made.
      expect(mocks.agentProcess).toHaveBeenCalledTimes(1);
      expect(asked(0)[0].source.id).toBe('m1');
      act(() => asked(0)[0].started('stitch-1', 'restitched-folder'));
      expect(result.current.exporting.running?.variation).toBe(0);
      await end({ state: 'done', name: 'a restitched.mp4', materialId: 's1' });
      await stitches(2);
      expect(asked(1)[0].source.id).toBe('m2');
      // One set of drawn pictures for all of them: that is what keeps them different.
      expect(asked(1)[0].had).toBe(asked(0)[0].had);
      act(() => asked(1)[0].started('stitch-2', 'restitched-folder'));
      await end({ state: 'done', name: 'b restitched.mp4', materialId: 's2' });
      const { results } = result.current.exporting;
      expect(results.map(entry => entry.materialId).sort()).toEqual(['m1', 'm2', 's1', 's2']);
      const stitched = results.find(entry => entry.materialId === 's1')!;
      expect(stitched.from).toBe('m1');
      expect(stitched.stitch).toBeNull();
      expect(stitched.href).toContain('restitched-folder');
      // The clean one of a stitched pair does not ask to be stitched again.
      expect(results.find(entry => entry.materialId === 'm1')!.stitch).toBeNull();
    });

    it('makes only the stitch again when only the stitch failed', async () => {
      mocks.stitch.mockImplementationOnce(async (_: Request, failed: (e: unknown) => void) =>
        failed(new Error('NETWORK'))
      );
      const { result } = harness();
      act(() => result.current.exporting.stitching.setOn(true));
      act(() => result.current.exporting.start([0]));
      await waitFor(
        () =>
          expect(result.current.exporting.results.map(entry => entry.state).sort()).toEqual([
            'done',
            'failed'
          ]),
        { timeout: 3000 }
      );
      const failed = result.current.exporting.results.find(entry => entry.state === 'failed')!;
      act(() => failed.stitch!());
      await stitches(2);
      expect(asked(1)[0].source.id).toBe('m1');
      expect(mocks.agentProcess).toHaveBeenCalledTimes(1);
    });

    it('stops a stitch that is being prepared, and the clean video stays', async () => {
      mocks.stitch.mockImplementationOnce(
        ({ signal }: Request, failed: (e: unknown) => void) =>
          new Promise<void>(resolve =>
            signal.addEventListener('abort', () => (failed(signal.reason), resolve()))
          )
      );
      const { result } = harness();
      act(() => result.current.exporting.stitching.setOn(true));
      act(() => result.current.exporting.start([0]));
      await stitches(1);
      await act(async () => result.current.exporting.running?.cancel?.());
      await waitFor(() => expect(result.current.exporting.running).toBeNull(), { timeout: 3000 });
      const done = result.current.exporting.results.filter(entry => entry.state === 'done');
      expect(done.map(entry => entry.materialId)).toEqual(['m1']);
    });

    it('lets a variation be made again while its earlier video is stitched', async () => {
      const { result } = harness();
      act(() => result.current.exporting.stitch({ id: 'old', name: 'old.mp4' }));
      await stitches(1);
      act(() => asked(0)[0].started('stitch-1', null));
      act(() => result.current.exporting.start([0]));
      expect(result.current.exporting.waiting).toEqual([
        expect.objectContaining({ variation: 0, stitching: false })
      ]);
      // Pressed twice, one video is stitched once.
      act(() => result.current.exporting.stitch({ id: 'old', name: 'old.mp4' }));
      expect(result.current.exporting.waiting).toHaveLength(1);
    });

    describe('on this computer', () => {
      const sent = () => mocks.local.mock.calls.filter(([url]) => /\/stitch$/u.test(String(url)));
      const running = (of: 'render' | 'stitch') =>
        waitFor(
          () => {
            const job = result().ledger.job;
            expect(job && (job.source ? 'stitch' : 'render')).toBe(of);
          },
          { timeout: 3000 }
        );
      let view: ReturnType<typeof harness>;
      const result = () => view.result.current;

      beforeEach(() => {
        mocks.local.mockReset().mockResolvedValue({ state: 'running' });
        mocks.stitchOptions.mockReset().mockResolvedValue({ defaults: 'of the space' });
        view = harness();
        act(() => result().exporting.stitching.setOn(true));
        act(() => result().exporting.setTarget('local'));
      });

      it('names the clean video by the number of its export, and keeps it', async () => {
        act(() => result().exporting.start([0, 1]));
        await running('render');
        const clean = result().ledger.job!.id;
        await end({ state: 'done', name: 'a.mp4' });
        await running('stitch');
        const job = result().ledger.job!;
        expect(job).toMatchObject({ target: 'local', source: { id: clean, target: 'local' } });
        expect(sent()).toEqual([
          [
            `/api/inserts/local/${clean}/stitch`,
            { id: job.id, options: { defaults: 'of the space' } }
          ]
        ]);
        // Nothing of it goes through the space.
        expect(mocks.stitch).not.toHaveBeenCalled();
        await end({ state: 'done', name: 'a restitched.mp4' });
        // Then the next variation, with the same drawn pictures.
        await running('render');
        await end({ state: 'done', name: 'b.mp4' });
        await waitFor(() => expect(sent()).toHaveLength(2), { timeout: 3000 });
        const [first, second] = mocks.stitchOptions.mock.calls.map(([asked]) => asked.had);
        expect(second).toBe(first);
        const { results } = result().exporting;
        expect(results.find(entry => entry.id === job.id)).toMatchObject({
          ...{ state: 'done', from: clean, stitch: null, href: null }
        });
        expect(results.find(entry => entry.id === clean)!.stitch).toBeNull();
      });

      it('repeats only the stitch, and says which app it needs', async () => {
        mocks.stitchOptions.mockRejectedValueOnce(new Error('AGENT_UPDATE_REQUIRED'));
        act(() => result().exporting.start([0]));
        await running('render');
        await end({ state: 'done', name: 'a.mp4' });
        await waitFor(() => expect(result().exporting.results).toHaveLength(2), { timeout: 3000 });
        const failed = result().exporting.results.find(entry => entry.state === 'failed')!;
        expect(failed.text).toBe('teamRestitchAgentTooOld');
        expect(sent()).toEqual([]);
        act(() => failed.stitch!());
        await running('stitch');
        expect(sent()).toHaveLength(1);
        // One render, one stitch.
        expect(mocks.local).toHaveBeenCalledTimes(2);
      });

      it('sends it again after a break in the link, with pictures drawn anew', async () => {
        act(() => result().exporting.start([0]));
        await running('render');
        mocks.asked.mockImplementation(async (url: string) => {
          if (url === '/api/inserts/folder') return { folder: null };
          throw Object.assign(new Error('NOT_FOUND'), { status: 404 });
        });
        mocks.local.mockRejectedValueOnce(new Error('CONNECTION_FAILED'));
        await end({ state: 'done', name: 'a.mp4' });
        await waitFor(() => expect(sent()).toHaveLength(1), { timeout: 3000 });
        await linkBack();
        await running('stitch');
        expect(mocks.stitchOptions).toHaveBeenCalledTimes(2);
        const [first, second] = sent().map(([, body]) => (body as { id: string }).id);
        expect(second).toBe(first);
      });

      it('stopped while the pictures are drawn, gives nothing to the app', async () => {
        mocks.stitchOptions.mockImplementation(
          ({ signal }: { signal: AbortSignal }) =>
            new Promise((_, reject) =>
              signal.addEventListener('abort', () => reject(signal.reason as Error))
            )
        );
        act(() => result().exporting.start([0]));
        await running('render');
        await end({ state: 'done', name: 'a.mp4' });
        await waitFor(() => expect(mocks.stitchOptions).toHaveBeenCalled(), { timeout: 3000 });
        await act(async () => result().exporting.running?.cancel?.());
        await waitFor(() => expect(result().exporting.running).toBeNull(), { timeout: 3000 });
        expect(mocks.local).toHaveBeenCalledTimes(1);
        expect(
          result()
            .exporting.results.map(entry => entry.state)
            .sort()
        ).toEqual(['canceled', 'done']);
      });

      it('is offered only where the file is', () => {
        const made = (device: string): MovieRecord => ({
          ...{ id: device, target: 'local', index: 0, started: 1, folderId: null, device },
          result: { state: 'done', name: 'a.mp4' }
        });
        const { result: list } = harness(null, [made(studioDevice()), made('another')]);
        expect(list.current.exporting.results.map(entry => entry.stitch !== null)).toEqual([
          true,
          false
        ]);
      });
    });
  });

  it('keeps a lost reply of the local agent as a job the observer will end', async () => {
    mocks.local.mockRejectedValue(new Error('CONNECTION_FAILED'));
    const { result } = harness();
    act(() => result.current.exporting.setTarget('local'));
    act(() => result.current.exporting.start([0]));
    await waitFor(() => expect(mocks.local).toHaveBeenCalledTimes(1), { timeout: 3000 });
    // Back again, the agent knows the job: it is not sent a second time.
    await linkBack();
    await waitFor(() => expect(result.current.ledger.job?.target).toBe('local'), { timeout: 3000 });
    expect(mocks.local).toHaveBeenCalledTimes(1);
    expect(mocks.asked).toHaveBeenLastCalledWith(mocks.local.mock.calls[0]![0]);
    expect(result.current.ledger.results.filter(entry => entry.result.state === 'failed')).toEqual(
      []
    );
  });

  it('sends the job again under the same id when the local agent never got it', async () => {
    mocks.asked.mockImplementation(async (url: string) => {
      if (url === '/api/inserts/folder') return { folder: null };
      throw Object.assign(new Error('NOT_FOUND'), { status: 404 });
    });
    mocks.local
      .mockRejectedValueOnce(new Error('CONNECTION_FAILED'))
      .mockResolvedValue({ state: 'running' });
    const { result } = harness();
    act(() => result.current.exporting.setTarget('local'));
    act(() => result.current.exporting.start([0]));
    await waitFor(() => expect(mocks.local).toHaveBeenCalledTimes(1), { timeout: 3000 });
    await linkBack();
    await waitFor(() => expect(result.current.ledger.job).not.toBeNull(), { timeout: 3000 });
    const url = '/api/inserts/local/' + result.current.ledger.job!.id;
    expect(mocks.local.mock.calls.map(([asked]) => asked)).toEqual([url, url]);
  });

  it('starts the next one only when Soty has let go of the one stopped while it was away', async () => {
    let running = true;
    mocks.asked.mockImplementation(async (url: string) =>
      url === '/api/inserts/folder' ? { folder: null } : { state: running ? 'running' : 'canceled' }
    );
    mocks.local.mockRejectedValueOnce(new Error('CONNECTION_FAILED')).mockResolvedValue({});
    const { result } = harness();
    act(() => result.current.exporting.setTarget('local'));
    act(() => result.current.exporting.start([0, 1]));
    await waitFor(() => expect(mocks.local).toHaveBeenCalledTimes(1), { timeout: 3000 });
    await act(() => sleep(0));
    act(() => result.current.exporting.running?.cancel?.());
    const first = mocks.local.mock.calls[0]![0] as string;
    await waitFor(() => expect(mocks.local).toHaveBeenCalledTimes(2));
    expect(mocks.local.mock.calls[1]![0]).toBe(first + '/cancel');
    await act(() => sleep(100));
    expect(mocks.local).toHaveBeenCalledTimes(2);
    running = false;
    await waitFor(() => expect(mocks.local).toHaveBeenCalledTimes(3), { timeout: 3000 });
    expect(mocks.local.mock.calls[2]![0]).not.toBe(first);
  });

  it('does not send an export stopped while its captions went up again', async () => {
    let up = (_: string) => {};
    mocks.captions
      .mockResolvedValueOnce('captions-1')
      .mockImplementationOnce(() => new Promise(resolve => (up = resolve)));
    mocks.asked.mockImplementation(async (url: string) => {
      if (url === '/api/inserts/folder') return { folder: null };
      throw Object.assign(new Error('NOT_FOUND'), { status: 404 });
    });
    mocks.local.mockRejectedValueOnce(new Error('CONNECTION_FAILED')).mockResolvedValue({});
    const { result } = harness();
    act(() => result.current.exporting.setTarget('local'));
    act(() => result.current.exporting.start([0]));
    await waitFor(() => expect(mocks.local).toHaveBeenCalledTimes(1), { timeout: 3000 });
    await linkBack();
    await waitFor(() => expect(mocks.captions).toHaveBeenCalledTimes(2), { timeout: 3000 });
    act(() => result.current.exporting.running?.cancel?.());
    await act(async () => up('captions-2'));
    await waitFor(() => expect(result.current.exporting.running).toBeNull(), { timeout: 3000 });
    const first = mocks.local.mock.calls[0]![0] as string;
    expect(mocks.local.mock.calls.filter(([url]) => url === first)).toHaveLength(1);
    expect(result.current.ledger.job).toBeNull();
  });

  it('can stop the one that waits for Soty to let go of the last', async () => {
    mocks.asked.mockImplementation((url: string) =>
      url === '/api/inserts/folder'
        ? Promise.resolve({ folder: null })
        : // Soty took the question and never answers it.
          new Promise(() => undefined)
    );
    mocks.local.mockRejectedValueOnce(new Error('CONNECTION_FAILED')).mockResolvedValue({});
    const { result } = harness();
    act(() => result.current.exporting.setTarget('local'));
    act(() => result.current.exporting.start([0, 1]));
    await waitFor(() => expect(mocks.local).toHaveBeenCalledTimes(1), { timeout: 3000 });
    await act(() => sleep(0));
    act(() => result.current.exporting.running?.cancel?.());
    await waitFor(() => expect(mocks.local).toHaveBeenCalledTimes(2), { timeout: 3000 });
    await act(() => sleep(50));
    act(() => result.current.exporting.running?.cancel?.());
    await waitFor(() => expect(result.current.exporting.running).toBeNull(), { timeout: 3000 });
    expect(mocks.local).toHaveBeenCalledTimes(2);
  });

  it('hands a job in the space over again under the same operation, and not one that ended', async () => {
    mocks.agentProcess.mockRejectedValue(new Error('CONNECTION_FAILED'));
    mocks.captions.mockResolvedValueOnce('captions-1').mockResolvedValue('captions-2');
    const { result } = harness();
    act(() => result.current.exporting.start([0]));
    await waitFor(() => expect(mocks.agentProcess).toHaveBeenCalledTimes(1), { timeout: 3000 });
    await linkBack();
    await waitFor(() => expect(mocks.agentProcess).toHaveBeenCalledTimes(2), { timeout: 3000 });
    expect(mocks.agentProcess.mock.calls.map(([input]) => input.operationId)).toEqual([
      'op-1',
      'op-1'
    ]);
    // The captions live in the app's memory: a second handing over brings them again.
    const tracks = mocks.agentProcess.mock.calls.map(([input]) => input.options.captionsId);
    expect(tracks).toEqual(['captions-1', 'captions-2']);
    // Made meanwhile, as the space says: a third request would make it once more.
    mocks.operation.mockResolvedValue({ state: 'succeeded' });
    await linkBack();
    await act(() => sleep(50));
    await linkBack();
    expect(mocks.agentProcess).toHaveBeenCalledTimes(2);
    expect(mocks.startProcess).toHaveBeenCalledTimes(1);
    // The end of it is the observer's to tell.
    expect(result.current.ledger.job?.id).toBe('op-1');
  });

  it('names the file it makes on this computer, and shows it there', async () => {
    mocks.local.mockImplementation(async (url: string) =>
      url === '/api/inserts/folder' ? { folder: '/Users/ada/Ролики' } : { state: 'running' }
    );
    const { result } = harness();
    expect(result.current.exporting.folder).toBeNull();
    act(() => result.current.exporting.setTarget('local'));
    // The folder is the app's to know: the page asks, and asks for another one.
    await waitFor(() => expect(mocks.asked).toHaveBeenCalledWith('/api/inserts/folder'));
    await act(async () => result.current.exporting.chooseFolder?.());
    expect(result.current.exporting.folder).toBe('/Users/ada/Ролики');
    act(() => result.current.exporting.start([1]));
    await waitFor(() => expect(result.current.ledger.job).not.toBeNull(), { timeout: 3000 });
    const { id } = result.current.ledger.job!;
    const [url, body] = mocks.local.mock.calls.at(-1)!;
    expect(url).toBe('/api/inserts/local/' + id);
    expect(body).toMatchObject({ name: 'Місто — insertsOutputLabel 2.mp4' });
    await act(async () => mocks.finishers.at(-1)?.({ state: 'done', name: 'Місто.mp4' }));
    const [done] = result.current.exporting.results;
    expect(done).toMatchObject({ state: 'done', text: 'Місто.mp4', href: null });
    act(() => done.show?.());
    expect(mocks.local).toHaveBeenLastCalledWith(`/api/inserts/local/${id}/reveal`, {});
    // The next export starts from where this one went.
    expect(harness().result.current.exporting.target).toBe('local');
    // A video that is not where it was is said.
    mocks.local.mockRejectedValue(new Error('NOT_FOUND'));
    await act(async () => done.show?.());
    expect(mocks.toast).toHaveBeenCalledWith({ tone: 'error', text: 'errorFileUnavailable' });
  });

  it('stops one variation and goes on with the rest, and a waiting one can be taken out', async () => {
    mocks.agentProcess.mockImplementation(() => new Promise(() => undefined));
    let grant = (_: unknown) => {};
    mocks.download.mockImplementationOnce(() => new Promise(resolve => (grant = resolve)));
    const { result } = harness();
    act(() => result.current.exporting.start([0, 1]));
    act(() => result.current.exporting.drop(result.current.exporting.waiting[0]!.key));
    expect(result.current.exporting.waiting).toEqual([]);
    act(() => result.current.exporting.start([1]));
    expect(result.current.exporting.waiting.map(item => item.variation)).toEqual([1]);
    // The permits are asked for last: stopped while the first one is on its way.
    await waitFor(() => expect(mocks.download).toHaveBeenCalled(), { timeout: 3000 });
    act(() => result.current.exporting.running?.cancel?.());
    expect(result.current.exporting.running?.stopping).toBe(true);
    await act(async () => grant({ kind: 'agent', transferUrl: 'u', grant: 'g' }));
    await waitFor(() => expect(mocks.agentProcess).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(mocks.agentProcess.mock.calls[0][0].options.placements).toHaveLength(2);
    expect(result.current.exporting.results.map(entry => [entry.variation, entry.state])).toEqual([
      [0, 'canceled']
    ]);
  });

  it('saves into the root of the space when nobody has named it yet, and says so when the space will not', async () => {
    mocks.agentProcess.mockResolvedValue({ state: 'succeeded', materialId: 'm1' });
    const { result } = harness();
    act(() => result.current.exporting.start([0]));
    await waitFor(() => expect(mocks.startProcess).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(mocks.startProcess.mock.calls[0][0].destinationFolderId).toBe('root-id');

    mocks.spaceRoot.mockResolvedValue(null);
    mocks.startProcess.mockClear();
    const silent = harness();
    act(() => silent.result.current.exporting.start([1]));
    await waitFor(() => expect(silent.result.current.ledger.results).toHaveLength(1), {
      timeout: 3000
    });
    expect(mocks.startProcess).not.toHaveBeenCalled();
    expect(silent.result.current.ledger.results[0].result).toMatchObject({
      state: 'failed',
      message: 'insertsDestinationMissing'
    });
  });

  it('takes away the old failure of a variation when it is made again, and touches no other result', async () => {
    mocks.agentProcess.mockResolvedValue({ state: 'succeeded', materialId: 'm1' });
    const base = { target: 'space' as const, started: 1, folderId: null };
    const old: MovieRecord[] = [
      { ...base, id: 'fail-0', index: 0, result: { state: 'failed', code: 'render' } },
      { ...base, id: 'fail-1', index: 1, result: { state: 'failed', code: 'render' } },
      { ...base, id: 'done-0', index: 0, result: { state: 'done', name: 'a.mp4' } }
    ];
    const { result } = harness(null, old);
    act(() => result.current.exporting.start([0]));
    await waitFor(() => expect(result.current.ledger.results.length).toBeGreaterThan(0), {
      timeout: 3000
    });
    await waitFor(
      () =>
        expect(
          result.current.ledger.results.some(entry => !old.some(was => was.id === entry.id))
        ).toBe(true),
      { timeout: 3000 }
    );
    const ids = result.current.ledger.results.map(entry => entry.id);
    expect(ids).not.toContain('fail-0');
    expect(ids).toEqual(expect.arrayContaining(['fail-1', 'done-0']));
    expect(ids).toHaveLength(3);
  });

  it('carries the reason of a failure to the screen, from the app and from the space', async () => {
    const { useMovieProgress } = await vi.importActual<
      typeof import('../apps/web/src/studio/export/useMovieProgress')
    >('../apps/web/src/studio/export/useMovieProgress');
    const job = (target: 'local' | 'space'): MovieJob => ({
      id: `job-${target}`,
      index: 0,
      target,
      started: 1,
      folderId: null
    });
    const endOf = async (target: 'local' | 'space') => {
      const finish = vi.fn();
      const watched = job(target);
      const { unmount } = renderHook(() => useMovieProgress(watched, 'space', { finish }));
      await waitFor(() => expect(finish).toHaveBeenCalled(), { timeout: 3000 });
      unmount();
      return finish.mock.calls[0]![0];
    };
    mocks.cloud = { operation: null, localState: null, localErrorCode: null, refetch: vi.fn() };
    mocks.asked.mockResolvedValue({ state: 'failed', code: 'render', reason: 'INSERTS_DISK_FULL' });
    expect(await endOf('local')).toEqual({ state: 'failed', code: 'INSERTS_DISK_FULL' });
    mocks.cloud = {
      ...mocks.cloud,
      localState: 'failed',
      localErrorCode: 'INSERTS_CLIPS_EXPIRED'
    };
    expect(await endOf('space')).toEqual({ state: 'failed', code: 'INSERTS_CLIPS_EXPIRED' });

    const failed = (code: string): MovieRecord => ({
      ...job('space'),
      id: code,
      result: { state: 'failed', code }
    });
    const { result } = harness(
      null,
      ['INSERTS_DISK_FULL', 'INSERTS_CLIPS_EXPIRED', 'PROCESS_FAILED', 'render'].map(failed)
    );
    expect(result.current.exporting.results.map(row => row.text)).toEqual([
      'insertsErrorDiskFull',
      'insertsErrorClipsExpired',
      'studioFailed',
      'studioFailed'
    ]);
  });

  it('does not show a smaller percent when the work passes from preparing to the render', async () => {
    mocks.agentProcess.mockImplementation(() => new Promise(() => undefined));
    const { result } = harness();
    act(() => result.current.exporting.start([0]));
    await waitFor(() => expect(result.current.ledger.job).not.toBeNull(), { timeout: 3000 });
    // The agent has not said anything yet, or says less than the page did by itself.
    expect(result.current.exporting.running?.percent).toBe(5);
    mocks.agentPercent.value = 2;
    await act(async () => {
      await result.current.ledger.change(state => ({ ...state }));
    });
    expect(result.current.exporting.running?.percent).toBe(5);
    mocks.agentPercent.value = 40;
    await act(async () => {
      await result.current.ledger.change(state => ({ ...state }));
    });
    expect(result.current.exporting.running?.percent).toBe(40);
  });
});
