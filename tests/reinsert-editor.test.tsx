// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FoundInserts } from '@video-compressor/shared';
import { ToastProvider } from '../apps/web/src/components/toast';
import ReinsertPage from '../apps/web/src/inserts/ReinsertPage';
import { INITIAL_SETUP, type InsertsSetup } from '../apps/web/src/inserts/job';
import { blankDoc } from '../apps/web/src/inserts/plan';
import { blankData, composeKey, type InsertsProjectData } from '../apps/web/src/inserts/project';
import userEvent from '@testing-library/user-event';
import { STUDIO_TOOLS } from '../apps/web/src/studio/tools';
import type { ClipFacts, SpaceMedia } from '../apps/web/src/studio/montage/types';
import { projectStore } from '../apps/web/src/studio/project/store';
import { MemoryStudioDatabase, replaceStudioDatabase } from '../apps/web/src/studio/store/db';
import { privateCacheActor } from '../apps/web/src/team/private-cache-scope';
import { primeCellsVisible } from '../apps/web/src/credits/access';

/*
 * The replace-inserts mode as a person meets it (088): the same editor, with the places of the
 * old inserts on the timeline, filled for nothing from the folders, and a panel that has no
 * rhythm, hook or music.
 */

const mocks = vi.hoisted(() => ({
  folder: vi.fn(),
  scan: vi.fn(),
  listen: vi.fn(),
  render: vi.fn(),
  contracts: { inserts: 99, transcription: 7, reinsert: 99 } as Record<string, number>
}));

vi.mock('../apps/web/src/AgentContext', async original => ({
  ...(await original<typeof import('../apps/web/src/AgentContext')>()),
  useAgentStatus: () => ({
    connection: 'connected',
    connectedOnce: true,
    capabilities: ['native-app-updates-v1'],
    toolContracts: mocks.contracts
  })
}));
vi.mock('../apps/web/src/team/TeamContext', async original => ({
  ...(await original<typeof import('../apps/web/src/team/TeamContext')>()),
  useTeam: () => ({ teams: [], revision: 0, notifyStateChanged: vi.fn() })
}));
vi.mock('../apps/web/src/credits/store', () => ({
  useCredits: () => ({ status: { available: 100 } }),
  refreshCredits: vi.fn(async () => undefined)
}));
vi.mock('../apps/web/src/inserts/Pickers', () => ({ Pickers: () => null }));
vi.mock('../apps/web/src/studio/diagnostics', () => ({ studioAttempt: () => vi.fn() }));
vi.mock('../apps/web/src/inserts/library', async original => ({
  ...(await original<typeof import('../apps/web/src/inserts/library')>()),
  loadLibraryFolder: (...args: unknown[]) => mocks.folder(...args),
  scanLibraryTree: (...args: unknown[]) => mocks.scan(...args)
}));
vi.mock('../apps/web/src/api/space-storage', async original => ({
  ...(await original<typeof import('../apps/web/src/api/space-storage')>()),
  spaceMaterialUrl: async () => ({ url: 'https://files/x', expiresAt: '', facts: {} })
}));
vi.mock('../apps/web/src/inserts/transcript', () => ({
  voiceTranscript: async () => null,
  voiceAnalysis: (...args: unknown[]) => mocks.listen(...args),
  saveVoiceTranscript: vi.fn(async () => undefined)
}));
vi.mock('../apps/web/src/inserts/render', async original => ({
  ...(await original<typeof import('../apps/web/src/inserts/render')>()),
  renderRunOf: (...args: unknown[]) => mocks.render(...args)
}));

const SPACE = 'space';
const PROJECT = 'project-1';
const SCOPE = JSON.stringify([privateCacheActor(), SPACE]);

const fact = (key: string, durationMs = 20_000): ClipFacts => ({
  key,
  contentId: key,
  name: `${key}.mp4`,
  folder: 'Money',
  durationMs,
  width: 1080,
  height: 1920
});
const CLIPS = [fact('a0'), fact('a1'), fact('a2')];

const RECIPE: InsertsSetup = {
  ...INITIAL_SETUP,
  voice: { id: 'voice', name: 'voice.mp4' },
  folders: [
    {
      id: 'money',
      name: 'Money',
      capped: false,
      groups: [{ id: 'money', path: ['Money'], clips: 3, description: '', off: false }]
    }
  ]
};
const FOUND: FoundInserts = {
  version: 2,
  grid: { fps: 30, frames: 1200, width: 1080, height: 1920 },
  slots: [
    { start: 30, end: 120 },
    { start: 300, end: 420 }
  ],
  captions: null,
  carry: 'none',
  doubtful: []
};
const analysis = {
  durationMs: 40_000,
  width: 1080,
  height: 1920,
  frameRate: 30,
  hasAudio: true,
  language: 'en',
  words: Array.from({ length: 40 }, (_, at) => ({
    text: `w${at}`,
    startMs: at * 1000,
    endMs: at * 1000 + 800
  }))
};

function project(over: Partial<InsertsProjectData> = {}): InsertsProjectData {
  return {
    ...blankData(RECIPE),
    voice: { id: 'voice', contentId: null, fromTranscript: false, analysis },
    facts: [fact('voice', 40_000), ...CLIPS],
    found: { videoId: 'voice', contentId: null, found: FOUND },
    ...over
  };
}

function fakeMedia(): SpaceMedia {
  const known = new Map<string, ClipFacts>();
  return {
    facts: key => known.get(key) ?? null,
    url: () => null,
    tile: () => null,
    sprite: () => null,
    peaks: async () => null,
    hold: () => undefined,
    renew: async () => undefined,
    subscribe: () => () => undefined,
    remember: list => list.forEach(entry => known.set(entry.key, entry)),
    refresh: async () => undefined,
    dispose: () => undefined
  };
}

let restore = () => {};
beforeEach(() => {
  restore = replaceStudioDatabase(new MemoryStudioDatabase());
  localStorage.setItem('language', 'en');
  mocks.contracts = { inserts: 99, transcription: 7, reinsert: 99 };
  mocks.folder.mockResolvedValue({ clips: CLIPS, truncated: false, unreadable: 0 });
  // The picked folder is looked at again 400 ms after the screen opens. The space still has it:
  // an empty answer would mean it was deleted, and the clips would leave the recipe mid-test.
  mocks.scan.mockResolvedValue({
    groups: [{ id: 'money', path: ['Money'], clips: 3 }],
    capped: false
  });
  vi.stubGlobal('PointerEvent', MouseEvent);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1_000);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => {
  cleanup();
  restore();
  localStorage.clear();
  mocks.folder.mockReset();
  mocks.scan.mockReset();
  mocks.listen.mockReset();
  mocks.render.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function open(data: InsertsProjectData, ready = 'Variations', go = vi.fn()) {
  const store = projectStore(SCOPE);
  await store.save({
    id: PROJECT,
    tool: 'reinsert',
    name: 'voice',
    cover: null,
    variations: data.docs.length,
    durationMs: null,
    ready: [],
    createdAt: 1,
    revision: 0,
    data
  });
  render(
    <ToastProvider>
      <ReinsertPage
        teamId={SPACE}
        projectId={PROJECT}
        shown
        store={store}
        media={fakeMedia()}
        open={go}
        close={vi.fn()}
        gone={vi.fn()}
      />
    </ToastProvider>
  );
  await screen.findByText(ready);
  return store;
}

/** A project whose two inserts were laid already: by the free fill, or by the words. */
function laid(how: 'filled' | 'composed', chosen = false): InsertsProjectData {
  const recipe = { ...RECIPE, variations: 1 };
  const place = (slotIndex: number, startMs: number, endMs: number) => ({
    slotIndex,
    startMs,
    endMs,
    folder: 'Money',
    kind: 'theme' as const,
    clipKey: `a${slotIndex}`,
    clipOffsetMs: 0,
    loop: false,
    reused: false,
    zoom: 'combo' as const
  });
  const second = place(1, 10_000, 14_000);
  return project({
    recipe,
    composed: how === 'filled' ? 'reinsert:filled' : composeKey(recipe),
    answer:
      how === 'filled'
        ? null
        : {
            themes: [{ folder: 'Money', startMs: 0, endMs: 40_000, kind: 'theme' }],
            wish: [],
            without: []
          },
    docs: [
      {
        ...blankDoc('none'),
        placements: [place(0, 1_000, 4_000), chosen ? { ...second, byHand: true } : second]
      }
    ]
  });
}
const IN_TURN = 'Clips stand in turn, not by the words';
const wishBox = () => screen.getByRole('textbox', { name: /show more/iu });

const blocks = () =>
  document.body.querySelectorAll<HTMLElement>('.montage-clip[data-clip]:not([data-clip="main"])');

// A person with a paid space, who is shown чарунки.
beforeEach(() => primeCellsVisible(true));

describe('the replace-inserts tool', () => {
  it('is a second tool of the Studio, with its own title', () => {
    expect(STUDIO_TOOLS.map(tool => tool.id)).toEqual(['inserts', 'reinsert']);
    expect(STUDIO_TOOLS[1].title).toBe('reinsertPageTitle');
  });
});

describe('the editor in replace-inserts mode', () => {
  it('lays the folders’ clips on the old places for nothing, as long as the places', async () => {
    const store = await open(project());
    await waitFor(() => expect(blocks()).toHaveLength(2), { timeout: 5_000 });
    await waitFor(
      async () => {
        const saved = (await store.open(PROJECT))!.data as InsertsProjectData;
        expect(saved.composed).not.toBeNull();
        for (const doc of saved.docs) {
          expect(doc.captions).toBe('none');
          expect(doc.placements.map(p => [p.startMs, p.endMs])).toEqual([
            [1000, 4000],
            [10000, 14000]
          ]);
        }
      },
      { timeout: 5_000 }
    );
  }, 30_000);

  it('says how many places were found, and has no rhythm, hook or music', async () => {
    await open(project());
    expect(await screen.findByText(/2 inserts$/u)).toBeTruthy();
    // The settings list of the panel (the timeline has a lane of its own for music).
    const rows = within(document.body.querySelector<HTMLElement>('.montage-rows')!);
    for (const word of ['Rhythm', 'Hook', 'Music']) expect(rows.queryByText(word)).toBeNull();
    expect(rows.getByText('Motion')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Find inserts/u })).toBeNull();
  }, 30_000);

  it('says that a video has no inserts, and leads to auto inserts with the same video', async () => {
    const go = vi.fn();
    const { found } = project();
    const none = { ...found!, found: { ...found!.found, slots: [], doubtful: [] } };
    const store = await open(project({ found: none }), 'Variations', go);
    expect(await screen.findByText('No inserts were found in this video.')).toBeTruthy();
    expect(screen.queryByText('0 inserts')).toBeNull();
    const button = screen.getByRole('button', { name: 'Auto inserts' });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(go).toHaveBeenCalled());
    // One new montage for two presses; this one stays as it is.
    expect(go.mock.calls).toEqual([[expect.any(String), 'inserts']]);
    const made = await store.open<InsertsProjectData>(go.mock.calls[0]![0] as string);
    expect(made).toMatchObject({ tool: 'inserts', data: { recipe: { voice: RECIPE.voice } } });
    expect(await store.open(PROJECT)).toMatchObject({ tool: 'reinsert' });
  }, 30_000);

  it('offers to find the places, with the price, before they were found', async () => {
    await open(project({ found: null }));
    const button = await screen.findByRole('button', { name: /^Find inserts/u });
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(blocks()).toHaveLength(0);
    // Nothing can be exported before there are places to put the inserts on.
    expect((screen.getByRole('button', { name: 'Export' }) as HTMLButtonElement).disabled).toBe(
      true
    );
  }, 30_000);

  it('exports nothing laid on places of a search that is out of date', async () => {
    const store = await open(project());
    await waitFor(() => expect(blocks()).toHaveLength(2), { timeout: 5_000 });
    const exporting = () => screen.getByRole('button', { name: 'Export' }) as HTMLButtonElement;
    await waitFor(() => expect(exporting().disabled).toBe(false));
    let laid: InsertsProjectData | undefined;
    await waitFor(
      async () => {
        laid = (await store.open(PROJECT))?.data as InsertsProjectData | undefined;
        expect(laid?.composed).toBeTruthy();
      },
      { timeout: 5_000 }
    );
    cleanup();
    restore();
    restore = replaceStudioDatabase(new MemoryStudioDatabase());
    // What an older version found is dropped when the project is read; its clips stay.
    await open({ ...laid!, found: null });
    await waitFor(() => expect(blocks()).toHaveLength(2), { timeout: 5_000 });
    expect(exporting().disabled).toBe(true);
    expect(screen.getByText(/Find the inserts again to export/u)).toBeTruthy();
    expect(await screen.findByRole('button', { name: /^Find inserts/u })).toBeTruthy();
    // With no bought space there is no search to send them to: they are told what is lost.
    act(() => primeCellsVisible(false));
    expect(await screen.findByText(/will have no captions/u)).toBeTruthy();
    expect(exporting().disabled).toBe(false);
  }, 30_000);

  it('lets a person without a bought space lay the clips by hand and export', async () => {
    primeCellsVisible(false);
    const user = userEvent.setup();
    await open(project({ found: null }), 'Motion');
    // Nothing on the screen leads to the AI, and no lane says where it would lay the inserts.
    expect(screen.queryByRole('textbox', { name: /show more/iu })).toBeNull();
    expect(screen.queryByText('Variations')).toBeNull();
    expect(document.body.querySelector('.montage-clip.is-place')).toBeNull();
    const exporting = () => screen.getByRole('button', { name: 'Export' }) as HTMLButtonElement;
    expect(exporting().disabled).toBe(true);
    await user.click(
      await screen.findByRole('button', { name: 'Place clips' }, { timeout: 5_000 })
    );
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Clips' }));
    await user.click(await screen.findByRole('button', { name: 'a1.mp4' }));
    await waitFor(() => expect(blocks()).toHaveLength(1));
    await waitFor(() => expect(exporting().disabled).toBe(false));
    // A space bought meanwhile, or an answer not here yet, takes nothing away.
    for (const paid of [true, null]) {
      act(() => primeCellsVisible(paid));
      expect(exporting().disabled).toBe(false);
    }
    act(() => primeCellsVisible(false));
    expect(
      screen.queryByRole('button', {
        name: /^(?:Compose|Find inserts|Match to the words|Add a var)/u
      })
    ).toBeNull();
  }, 30_000);

  // The clips stand on places that were paid for, and the finished video's own captions are in
  // its picture: what is said in it changes nothing in the file.
  it.each([
    ['is listened to', () => new Promise(() => undefined), null],
    ['could not be listened to', () => Promise.reject(new Error('INSERTS_LISTEN_FAILED')), null],
    ['was not listened to the end', () => new Promise(() => undefined), 'Cancel']
  ])(
    'exports a filled montage while its video %s',
    async (state, listening, stop) => {
      mocks.listen.mockImplementation(listening);
      mocks.render.mockImplementation(() => new Promise(() => undefined));
      const user = userEvent.setup();
      await open(project({ voice: null }));
      await waitFor(() => expect(blocks()).toHaveLength(2), { timeout: 5_000 });
      await waitFor(() => expect(mocks.listen).toHaveBeenCalled(), { timeout: 5_000 });
      if (stop) {
        await user.click(await screen.findByRole('button', { name: stop }));
        await screen.findByRole('button', { name: 'Resume' });
      } else if (state.startsWith('could')) await screen.findByRole('alert');
      const exporting = screen.getByRole('button', { name: 'Export' }) as HTMLButtonElement;
      expect(exporting.disabled).toBe(false);
      // Laying the clips by the words does need them.
      expect(screen.queryByRole('button', { name: /^Match to the words/u })).toBeNull();
      await user.click(exporting);
      const dialog = await screen.findByRole('dialog', { name: 'Export' });
      await user.click(within(dialog).getByRole('button', { name: 'Export' }));
      await waitFor(() => expect(mocks.render).toHaveBeenCalledTimes(1));
      expect(mocks.render.mock.calls[0]![0]).toMatchObject({
        analysis: null,
        reinsert: { fps: 30, captions: null }
      });
    },
    30_000
  );

  it('exports clips laid by hand on a finished video that could not be listened to', async () => {
    primeCellsVisible(false);
    mocks.listen.mockRejectedValue(new Error('INSERTS_LISTEN_FAILED'));
    mocks.render.mockImplementation(() => new Promise(() => undefined));
    const user = userEvent.setup();
    await open(project({ found: null, voice: null }), 'Motion');
    await screen.findByRole('alert', {}, { timeout: 5_000 });
    await user.click(
      await screen.findByRole('button', { name: 'Place clips' }, { timeout: 5_000 })
    );
    await user.click(await screen.findByRole('button', { name: 'a1.mp4' }));
    await waitFor(() => expect(blocks()).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: 'Export' }));
    const dialog = await screen.findByRole('dialog', { name: 'Export' });
    await user.click(within(dialog).getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(mocks.render).toHaveBeenCalledTimes(1));
    expect(mocks.render.mock.calls[0]![0]).toMatchObject({
      analysis: null,
      reinsert: null,
      doc: { captions: 'none', hook: null }
    });
  }, 30_000);

  it('asks the person to update the app when it cannot look for inserts', async () => {
    mocks.contracts = { inserts: 99, transcription: 7 };
    await open(project({ found: null }));
    expect(screen.queryByRole('button', { name: /^Find inserts/u })).toBeNull();
    expect(screen.getByRole('button', { name: 'Update Soty' })).toBeTruthy();
  }, 30_000);

  it('has no music lane: nothing to add, and no empty row for it', async () => {
    await open(project());
    await screen.findByText(/2 inserts$/u);
    expect(screen.queryByRole('button', { name: 'Music' })).toBeNull();
    expect(document.body.querySelector('.montage-lane.is-music')).toBeNull();
    expect(document.body.querySelector('.montage-timeline.is-musicless')).not.toBeNull();
  }, 30_000);

  it('says «again» only once «to the words» was done, not after the free fill', async () => {
    await open(project());
    await waitFor(() => expect(blocks()).toHaveLength(2), { timeout: 20_000 });
    // Past the second look at the folders, as on a slow computer: the offer has to outlive it.
    await waitFor(() => expect(mocks.scan).toHaveBeenCalled(), { timeout: 20_000 });
    await act(async () => undefined);
    await waitFor(
      () => expect(screen.getByRole('button', { name: /^Match to the words · / })).toBeTruthy(),
      { timeout: 20_000 }
    );
    expect(screen.queryByRole('button', { name: /again/u })).toBeNull();
  }, 60_000);

  it('says of the free fill that the words were not looked at', async () => {
    await open(project());
    await waitFor(() => expect(blocks()).toHaveLength(2), { timeout: 20_000 });
    await screen.findByText(IN_TURN, {}, { timeout: 20_000 });
  }, 60_000);

  // The button used to go once the montage was made, unless the words outside blur changed.
  it.each([
    ['filled', '', /^Match to the words · /u],
    ['filled', 'blur 30%', /^Match to the words · /u],
    ['filled', '50% money', /^Match to the words · /u],
    ['filled', '50% money, blur 15%', /^Match to the words · /u],
    ['composed', '', null],
    ['composed', 'blur 30%', null],
    ['composed', '50% money', null],
    ['composed', '50% money, blur 15%', null],
    ['composed', 'money at the start', /^To the words again · /u],
    ['composed', '50% money, no cars', /^To the words again · /u]
  ] as const)(
    'is made again without opening it anew: %s, «%s»',
    async (how, wish, paid) => {
      await open(laid(how));
      const other = await screen.findByRole('button', { name: 'Other clips' });
      await waitFor(() => expect((other as HTMLButtonElement).disabled).toBe(false));
      if (wish) fireEvent.change(wishBox(), { target: { value: wish } });
      if (paid) await screen.findByRole('button', { name: paid }, { timeout: 3_000 });
      else expect(screen.queryByRole('button', { name: /to the words/iu })).toBeNull();
      expect(screen.getByRole('button', { name: 'Other clips' })).toBeTruthy();
      expect(screen.queryByText(IN_TURN) !== null).toBe(how === 'filled');
    },
    30_000
  );

  it.each(['filled', 'composed'] as const)(
    'puts other clips on the same places for nothing, around the ones a person chose: %s',
    async how => {
      const store = await open(laid(how, true));
      const other = await screen.findByRole('button', { name: 'Other clips' });
      await waitFor(() => expect((other as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(other);
      const kept = async () =>
        ((await store.open(PROJECT))!.data as InsertsProjectData).docs[0]!.placements.map(
          ({ clipKey, startMs, endMs, byHand }) => ({ clipKey, startMs, endMs, byHand })
        );
      const mine = { clipKey: 'a1', startMs: 10_000, endMs: 14_000, byHand: true };
      await waitFor(
        async () =>
          expect(await kept()).toEqual([
            { clipKey: 'a2', startMs: 1_000, endMs: 4_000, byHand: undefined },
            mine
          ]),
        { timeout: 5_000 }
      );
      fireEvent.keyDown(document.body, { key: 'z', code: 'KeyZ', metaKey: true, ctrlKey: true });
      await waitFor(async () => expect((await kept())[0]!.clipKey).toBe('a0'), { timeout: 5_000 });
      expect((await kept())[1]).toEqual(mine);
    },
    30_000
  );

  it('asks for a finished video, not a main video, in an empty project', async () => {
    await open(
      project({ voice: null, found: null, facts: [], recipe: { ...RECIPE, voice: null } })
    );
    expect(await screen.findByRole('button', { name: 'Choose a finished video' })).toBeTruthy();
    expect(screen.queryByText('Choose a video with a voice')).toBeNull();
  }, 30_000);

  it('does not lay anything again on a montage that was made and then emptied', async () => {
    const store = await open(
      project({ composed: 'reinsert:filled', docs: [{ ...(await blank()), placements: [] }] })
    );
    // The folders are read, and the clips are there: this is the moment a fill would be laid.
    await waitFor(() => expect(mocks.folder).toHaveBeenCalled());
    await act(async () => undefined);
    await act(async () => undefined);
    expect(blocks()).toHaveLength(0);
    expect(((await store.open(PROJECT))!.data as InsertsProjectData).docs[0].placements).toEqual(
      []
    );
  }, 30_000);

  describe('the given video against the montage', () => {
    const view = (name: string) => screen.getByRole('radio', { name });
    const pair = () => document.body.querySelector('.montage-canvas[data-view="side"]');
    const phone = (matches: boolean) =>
      vi.stubGlobal('matchMedia', (media: string) => ({
        media,
        matches: matches && media === '(max-width: 640px)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      }));

    it('waits, in its place, until something is replaced', async () => {
      await open(project({ found: null }));
      for (const name of ['After', 'Before', 'Side by side'])
        expect((view(name) as HTMLButtonElement).disabled).toBe(true);
      expect(view('After').getAttribute('aria-checked')).toBe('true');
    }, 30_000);

    it('shows one, the other or both, and lets the second picture go', async () => {
      const user = userEvent.setup();
      await open(project());
      await waitFor(() => expect(blocks()).toHaveLength(2), { timeout: 5_000 });
      const layers = document.body.querySelector('.montage-layers')!;
      const videos = document.body.querySelectorAll('video').length;

      await user.click(view('Before'));
      expect(layers.hasAttribute('data-original')).toBe(true);
      expect(screen.getByRole('img', { name: 'Before' })).toBeTruthy();
      expect(pair()).toBeNull();

      await user.click(view('Side by side'));
      expect(layers.hasAttribute('data-original')).toBe(false);
      expect(pair()!.querySelectorAll('.montage-side canvas')).toHaveLength(1);
      expect(document.body.querySelectorAll('video')).toHaveLength(videos);

      await user.click(view('After'));
      expect(pair()).toBeNull();
      expect(document.body.querySelector('.montage-side:not(.auto-leaving)')).toBeNull();
      expect(document.body.querySelector('.montage-layers')).toBe(layers);
    }, 30_000);

    it('goes to the pressed insert again, though it is the chosen one already', async () => {
      const user = userEvent.setup();
      await open(project());
      await waitFor(() => expect(blocks()).toHaveLength(2), { timeout: 5_000 });
      const press = () => user.click(blocks()[1]!.querySelector('.montage-clip-body')!);
      const at = () =>
        Number(document.body.querySelector('.montage-ruler')!.getAttribute('aria-valuenow'));
      await press();
      const start = at();
      expect(start).toBeGreaterThan(0);

      // The montage alone stays where the person took it; the comparison goes to the insert.
      await user.keyboard('{Home}');
      await press();
      expect(at()).toBe(0);
      await user.click(view('Side by side'));
      await press();
      expect(at()).toBe(start);
    }, 30_000);

    it('shows two on a phone only of a tall video', async () => {
      phone(true);
      await open(project());
      expect(view('Side by side')).toBeTruthy();
      cleanup();
      restore();
      restore = replaceStudioDatabase(new MemoryStudioDatabase());
      const wide = { ...analysis, width: 1920, height: 1080 };
      await open(
        project({ voice: { id: 'voice', contentId: null, fromTranscript: false, analysis: wide } })
      );
      expect(view('Before')).toBeTruthy();
      expect(screen.queryByRole('radio', { name: 'Side by side' })).toBeNull();
    }, 30_000);
  });
});

async function blank() {
  const { blankDoc } = await import('../apps/web/src/inserts/plan');
  return blankDoc('none');
}
