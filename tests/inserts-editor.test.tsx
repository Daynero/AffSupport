// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INSERTS_VARIATION_PRICE, type InsertPlacement } from '@video-compressor/shared';
import { ToastProvider } from '../apps/web/src/components/toast';
import InsertsPage from '../apps/web/src/inserts/InsertsPage';
import { INITIAL_SETUP, type InsertsSetup } from '../apps/web/src/inserts/job';
import { blankDoc } from '../apps/web/src/inserts/plan';
import { blankData, composeKey, type InsertsProjectData } from '../apps/web/src/inserts/project';
import type { MovieOutcome } from '../apps/web/src/studio/export/types';
import type { ClipFacts, MontageDoc, SpaceMedia } from '../apps/web/src/studio/montage/types';
import { keptProjects, projectStore } from '../apps/web/src/studio/project/store';
import { SAVE_DELAY_MS } from '../apps/web/src/studio/project/useProject';
import { privateCacheActor } from '../apps/web/src/team/private-cache-scope';
import { MemoryStudioDatabase, replaceStudioDatabase } from '../apps/web/src/studio/store/db';
import { primeCellsVisible } from '../apps/web/src/credits/access';

/*
 * The editor of auto inserts as a person meets it (087): a montage that was made stands on the
 * timeline; what costs nothing changes it at once, what costs something is offered as a button;
 * and every edit is a step that can be taken back. The pieces have tests of their own (the
 * document, the timeline, the hooks); these are the ones that need all of them together.
 */

const mocks = vi.hoisted(() => ({
  folder: vi.fn(),
  listen: vi.fn(),
  sights: vi.fn(),
  invoke: vi.fn(),
  ends: [] as ((outcome: MovieOutcome) => void)[]
}));

vi.mock('../apps/web/src/AgentContext', async original => ({
  ...(await original<typeof import('../apps/web/src/AgentContext')>()),
  useAgentStatus: () => ({
    connection: 'connected',
    connectedOnce: true,
    toolContracts: { inserts: 99, transcription: 7 }
  })
}));
vi.mock('../apps/web/src/team/TeamContext', async original => ({
  ...(await original<typeof import('../apps/web/src/team/TeamContext')>()),
  useTeam: () => ({ teams: [], revision: 0, notifyStateChanged: vi.fn() })
}));
vi.mock('../apps/web/src/api/team', async original => ({
  ...(await original<typeof import('../apps/web/src/api/team')>()),
  invokeTeamFunction: (...args: unknown[]) => mocks.invoke(...args)
}));
vi.mock('../apps/web/src/api/clip-looks', async original => ({
  ...(await original<typeof import('../apps/web/src/api/clip-looks')>()),
  readClipSights: (...args: unknown[]) => mocks.sights(...args)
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
  // The space still has the picked folder when it is looked at again, 400 ms after the screen
  // opens: an empty answer would mean it was deleted, and take the clips away mid-test.
  scanLibraryTree: vi.fn(async () => ({
    groups: [{ id: 'money', path: ['Money'], clips: 3 }],
    capped: false
  }))
}));
vi.mock('../apps/web/src/api/space-storage', async original => ({
  ...(await original<typeof import('../apps/web/src/api/space-storage')>()),
  spaceMaterialUrl: async () => ({ url: 'https://files/x', expiresAt: '', facts: {} })
}));
// The end of an export is told by the test; there is no agent and no space to ask.
vi.mock('../apps/web/src/studio/export/useMovieProgress', () => ({
  useMovieProgress: (_: unknown, __: unknown, on: { finish(outcome: MovieOutcome): void }) => {
    mocks.ends.push(on.finish);
    return { state: 'running', percent: 0 };
  }
}));
vi.mock('../apps/web/src/inserts/transcript', () => ({
  voiceTranscript: async () => null,
  voiceAnalysis: (...args: unknown[]) => mocks.listen(...args),
  saveVoiceTranscript: vi.fn(async () => undefined)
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

const placement = (slotIndex: number, startMs: number, endMs: number): InsertPlacement => ({
  slotIndex,
  startMs,
  endMs,
  folder: 'Money',
  kind: 'theme',
  clipKey: `a${slotIndex}`,
  clipOffsetMs: 0,
  loop: false,
  reused: false,
  zoom: 'combo'
});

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

/** A montage that was made and listened to, with two inserts on it. */
function made(over: Partial<InsertsProjectData> = {}): InsertsProjectData {
  const doc: MontageDoc = {
    ...blankDoc(),
    placements: [placement(0, 5_000, 8_000), placement(1, 20_000, 24_000)]
  };
  return {
    ...blankData(RECIPE),
    composed: composeKey(RECIPE),
    // Without the answer that was paid for, the editor offers to compose again.
    answer: { themes: [], wish: [], without: [] },
    voice: { id: 'voice', contentId: null, fromTranscript: false, analysis },
    facts: [fact('voice', 40_000), ...CLIPS],
    docs: [doc, doc],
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
  mocks.folder.mockResolvedValue({ clips: CLIPS, truncated: false, unreadable: 0 });
  mocks.sights.mockResolvedValue(null);
  mocks.invoke.mockRejectedValue(new Error('no function is asked in this test'));
  // jsdom has no layout, no playback and no canvas; the editor must cope with all three.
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
  mocks.listen.mockReset();
  mocks.sights.mockReset();
  mocks.invoke.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function open(
  data: InsertsProjectData,
  close = vi.fn(),
  ready = () => screen.findByRole('textbox', { name: /show more/iu })
) {
  const opened = vi.fn();
  const store = projectStore(SCOPE);
  await store.save({
    id: PROJECT,
    tool: 'inserts',
    name: 'voice',
    cover: null,
    variations: data.docs.length,
    durationMs: null,
    ready: [],
    createdAt: 1,
    revision: 0,
    data
  });
  const view = render(
    <ToastProvider>
      <InsertsPage
        teamId={SPACE}
        projectId={PROJECT}
        shown
        store={store}
        media={fakeMedia()}
        open={opened}
        close={close}
        gone={vi.fn()}
      />
    </ToastProvider>
  );
  await ready();
  return { store, view, close, opened };
}

const blocks = () =>
  document.body.querySelectorAll<HTMLElement>('.montage-clip[data-clip]:not([data-clip="main"])');

// A person with a paid space, who is shown чарунки.
beforeEach(() => primeCellsVisible(true));

describe('the editor of auto inserts', () => {
  it('keeps a finished video but not the montage that was removed while it was exported', async () => {
    const job = { id: 'job', target: 'space' as const, index: 0, started: 1, folderId: null };
    const { store } = await open(made({ job }));
    await act(async () => {});
    await store.remove(PROJECT);
    await act(async () => mocks.ends.at(-1)!({ state: 'done', name: 'voice.mp4' }));
    // Told on the screen, where its file is opened from; the montage is not written again.
    expect(await screen.findByText('The video is ready')).toBeTruthy();
    // Past the moment a change is written at.
    await act(() => new Promise(resolve => setTimeout(resolve, SAVE_DELAY_MS + 100)));
    expect(await store.list()).toEqual([]);
  });

  it('says that it was removed in another window, and is kept as a new one', async () => {
    const { store, opened } = await open(made());
    expect(screen.queryByText('The project was deleted')).toBeNull();
    await store.remove(PROJECT);
    // The other window's word, as `SyncedProjects` and another tab pass it on.
    act(() => keptProjects(SCOPE).announce(PROJECT));
    expect(await screen.findByText('The project was deleted')).toBeTruthy();
    // It stays as it was, to be looked at and kept.
    expect(blocks()).toHaveLength(2);
    expect(screen.queryByText(/Not saved/u)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save as new' }));
    await waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
    const [kept, ...others] = await store.list();
    expect(others).toEqual([]);
    expect(kept).toMatchObject({ id: opened.mock.calls[0]![0], name: 'voice', variations: 2 });
    expect(kept!.id).not.toBe(PROJECT);
  });

  it('draws the montage that was made, one block for each of its inserts', async () => {
    await open(made());
    await waitFor(() => expect(blocks()).toHaveLength(2));
    expect(screen.getByRole('button', { name: 'Export' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Export' }) as HTMLButtonElement).disabled).toBe(
      false
    );
  });

  it('has no step to compose while the montage is made from this very recipe', async () => {
    await open(made());
    // Until the clips are read there is nothing to offer, whatever the recipe says.
    await waitFor(() => expect(mocks.folder).toHaveBeenCalled(), { timeout: 5_000 });
    await act(async () => {});
    expect(screen.queryByRole('button', { name: /^Compose/u })).toBeNull();
  });

  it.each([
    ['', null],
    ['blur 30%', null],
    ['50% money', null],
    ['50% money, blur 15%', null],
    ['money at the start', /^Compose again/u],
    ['50% money, no cars', /^Compose again/u]
  ] as const)(
    'is made again without opening it anew: «%s»',
    async (wish, paid) => {
      await open(made());
      const other = await screen.findByRole('button', { name: 'Other clips' });
      await waitFor(() => expect((other as HTMLButtonElement).disabled).toBe(false));
      if (wish)
        fireEvent.change(screen.getByRole('textbox', { name: /show more/iu }), {
          target: { value: wish }
        });
      if (paid) await screen.findByRole('button', { name: paid }, { timeout: 3_000 });
      else expect(screen.queryByRole('button', { name: /^Compose/u })).toBeNull();
      expect(screen.getByRole('button', { name: 'Other clips' })).toBeTruthy();
    },
    30_000
  );

  it('changes the motion on the montage at once, and offers nothing to compose', async () => {
    const user = userEvent.setup();
    const { store } = await open(made());
    // A free setting: the motion changes on the montage, and nothing is offered.
    await user.click(screen.getByRole('button', { name: 'Motion: Combo zoom' }));
    await user.click(await screen.findByText('Push in'));
    await waitFor(
      async () => {
        const saved = (await store.open(PROJECT))!.data as InsertsProjectData;
        expect(saved.recipe.zoom).toBe('in');
        for (const doc of saved.docs)
          expect(doc.placements.every(item => item.zoom === 'in')).toBe(true);
      },
      { timeout: 3_000 }
    );
    // Asked once the change has landed: on a slow machine the foot is still being drawn right
    // after the click, and what it shows then is not what it offers.
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Compose/u })).toBeNull());
  }, 30_000);

  it('offers to compose again once what is paid for changes, and leaves the montage on screen as it is', async () => {
    await open(made());
    await waitFor(() => expect(blocks()).toHaveLength(2));
    fireEvent.change(screen.getByRole('textbox', { name: /show more/iu }), {
      target: { value: 'more cash' }
    });
    expect(blocks()).toHaveLength(2);
    const again = await screen.findByRole(
      'button',
      { name: /^Compose again/u },
      { timeout: 3_000 }
    );
    expect((again as HTMLButtonElement).disabled).toBe(false);
  }, 30_000);

  describe('planned before its clips had themes', () => {
    const THEME = { id: 't', name: 'Cash', family: 'Cash', about: '' };
    beforeEach(() =>
      mocks.sights.mockResolvedValue([
        {
          id: 'money',
          auto: false,
          autoNew: true,
          autoLeft: 9,
          editable: true,
          themes: [THEME],
          clips: CLIPS.map(({ key }) => ({
            materialId: key,
            contentId: key,
            state: 'seen',
            theme: THEME.id,
            sorted: true
          }))
        }
      ])
    );
    /** The names of the folders the plan was asked about, once the button is pressed. */
    const askedOf = async (button: HTMLElement) => {
      fireEvent.click(button);
      await waitFor(() => expect(mocks.invoke).toHaveBeenCalled(), { timeout: 5_000 });
      const [fn, body] = mocks.invoke.mock.calls[0] as [string, { folders: { name: string }[] }];
      expect(fn).toBe('inserts-plan');
      return body.folders.map(({ name }) => name);
    };

    it('is planned again with the themes', async () => {
      await open(made());
      const again = await screen.findByRole(
        'button',
        { name: /^Compose again/u },
        { timeout: 5_000 }
      );
      expect(await askedOf(again)).toEqual(['Money / Cash']);
    }, 30_000);

    it('is planned with the themes when the wish changes and variations are added at once', async () => {
      const recipe = { ...RECIPE, variations: 3 };
      const was = { ...recipe, wish: 'more cash' };
      await open(made({ recipe, composed: composeKey(was) }));
      const again = await screen.findByRole(
        'button',
        { name: /^Compose again/u },
        { timeout: 5_000 }
      );
      await waitFor(() => expect(mocks.sights).toHaveBeenCalled());
      await act(async () => {});
      expect(await askedOf(again)).toEqual(['Money / Cash']);
    }, 30_000);

    it('has a variation added as it was planned, at the price of a variation', async () => {
      const recipe = { ...RECIPE, variations: 3 };
      await open(made({ recipe, composed: composeKey(recipe) }));
      const add = await screen.findByRole(
        'button',
        { name: /^Add a variation/u },
        { timeout: 5_000 }
      );
      await waitFor(() => expect(mocks.sights).toHaveBeenCalled());
      await act(async () => {});
      expect(await askedOf(add)).toEqual(['Money']);
      expect(mocks.invoke.mock.calls[0]![1]).toMatchObject({
        expectedPrice: INSERTS_VARIATION_PRICE
      });
    }, 30_000);
  });

  it('removes the selected insert from the keyboard, and takes it back with Undo', async () => {
    const user = userEvent.setup();
    await open(made());
    await waitFor(() => expect(blocks()).toHaveLength(2));
    const body = document.body.querySelector<HTMLElement>('[data-clip="1"] .montage-clip-body')!;
    fireEvent.pointerDown(body, { button: 0, clientX: 300, clientY: 40 });
    fireEvent.pointerUp(body, { button: 0, clientX: 300, clientY: 40 });
    fireEvent.keyDown(window, { code: 'Delete', key: 'Delete' });
    await waitFor(() => expect(blocks()).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(blocks()).toHaveLength(2));
  });

  it('blurs a clip put in by hand as the words of the wish ask', async () => {
    const user = userEvent.setup();
    const recipe = { ...RECIPE, wish: 'blur everything 40%' };
    const { store } = await open(made({ recipe, composed: composeKey(recipe) }));
    await waitFor(() => expect(blocks()).toHaveLength(2));
    const body = document.body.querySelector<HTMLElement>('[data-clip="1"] .montage-clip-body')!;
    fireEvent.pointerDown(body, { button: 0, clientX: 300, clientY: 40 });
    fireEvent.pointerUp(body, { button: 0, clientX: 300, clientY: 40 });
    await user.click(await screen.findByRole('tab', { name: 'Clips' }, { timeout: 5_000 }));
    await user.click(await screen.findByRole('button', { name: 'a2.mp4' }));
    await waitFor(
      async () => {
        const saved = (await store.open(PROJECT))!.data as InsertsProjectData;
        const put = saved.docs[0]!.placements.find(item => item.clipKey === 'a2');
        expect([put?.blur, put?.blurOwn]).toEqual([40, 0]);
      },
      { timeout: 3_000 }
    );
  }, 30_000);

  it('keeps an edit after it is settled, in the project, and not before', async () => {
    const { store } = await open(made());
    await waitFor(() => expect(blocks()).toHaveLength(2));
    const body = document.body.querySelector<HTMLElement>('[data-clip="1"] .montage-clip-body')!;
    fireEvent.pointerDown(body, { button: 0, clientX: 300, clientY: 40 });
    fireEvent.pointerUp(body, { button: 0, clientX: 300, clientY: 40 });
    fireEvent.keyDown(window, { code: 'Delete', key: 'Delete' });
    await waitFor(
      async () => {
        const saved = (await store.open(PROJECT))!.data as InsertsProjectData;
        expect(saved.docs[0]!.placements).toHaveLength(1);
      },
      { timeout: 3_000 }
    );
  });

  it('shows the export as the quiet button, and off, while there is no montage yet', async () => {
    await open({ ...blankData(RECIPE), voice: made().voice });
    const button = screen.getByRole('button', { name: 'Export' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.className).toContain('ui-button--soft');
  });

  it('does not export a montage whose video could not be listened to: its captions are the words', async () => {
    mocks.listen.mockRejectedValue(new Error('INSERTS_LISTEN_FAILED'));
    await open(made({ voice: null }));
    await waitFor(() => expect(blocks()).toHaveLength(2));
    await screen.findByRole('alert', {}, { timeout: 5_000 });
    expect((screen.getByRole('button', { name: 'Export' }) as HTMLButtonElement).disabled).toBe(
      true
    );
  }, 30_000);

  /** A folder with new clips that are looked at by themselves. */
  const LOOKED = {
    id: 'money',
    auto: true,
    autoNew: false,
    autoLeft: 0,
    editable: true,
    themes: [],
    clips: [
      { materialId: 'a1', contentId: 'a'.repeat(64), state: 'waiting', theme: null, sorted: false }
    ]
  };

  it('always shows the switch of what goes on without a press, with what it may take', async () => {
    mocks.sights.mockResolvedValue([LOOKED]);
    await open(made());
    const auto = await screen.findByRole('switch', { name: /New clips without a press.*a day/u });
    expect((auto as HTMLInputElement).checked).toBe(true);
  }, 30_000);

  it('lets a person without a bought space lay the clips by hand and export', async () => {
    primeCellsVisible(false);
    mocks.sights.mockResolvedValue([LOOKED]);
    const user = userEvent.setup();
    await open({ ...blankData(RECIPE), voice: made().voice }, vi.fn(), () =>
      screen.findByText('Motion')
    );
    expect(screen.queryByText('Rhythm')).toBeNull();
    // Nothing on the screen leads to the AI, and no lane says where it would lay the inserts.
    expect(screen.queryByRole('textbox', { name: /show more/iu })).toBeNull();
    expect(screen.queryByText('Variations')).toBeNull();
    expect(document.body.querySelector('.montage-clip.is-place')).toBeNull();
    // Nor is there anything of the looks at the clips: no switch, no price, no question asked.
    const nothingOfLooks = () => {
      expect(mocks.sights).not.toHaveBeenCalled();
      expect(screen.queryByText(/New clips|without a press|\bcells?\b|credits?/iu)).toBeNull();
    };
    nothingOfLooks();
    const exporting = () => screen.getByRole('button', { name: 'Export' }) as HTMLButtonElement;
    expect(exporting().disabled).toBe(true);
    await user.click(
      await screen.findByRole('button', { name: 'Place clips' }, { timeout: 5_000 })
    );
    await user.click(await screen.findByRole('button', { name: 'a1.mp4' }));
    await waitFor(() => expect(blocks()).toHaveLength(1));
    await waitFor(() => expect(exporting().disabled).toBe(false));
    expect(
      screen.queryByRole('button', {
        name: /^(?:Compose|Find inserts|Match to the words|Add a var)/u
      })
    ).toBeNull();
    // The folder was read by now, for the clips to lay by hand.
    nothingOfLooks();
  }, 30_000);

  it('leaves for the list of montages from the bar', async () => {
    const user = userEvent.setup();
    const close = vi.fn();
    await open(made(), close);
    await user.click(screen.getByRole('button', { name: 'To projects' }));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('asks for a video first when the montage has none, and nothing else', async () => {
    const store = projectStore(SCOPE);
    const data = blankData(INITIAL_SETUP);
    await store.save({
      id: PROJECT,
      tool: 'inserts',
      name: '',
      cover: null,
      variations: 0,
      durationMs: null,
      ready: [],
      createdAt: 1,
      revision: 0,
      data
    });
    render(
      <ToastProvider>
        <InsertsPage
          teamId={SPACE}
          projectId={PROJECT}
          shown
          store={store}
          media={fakeMedia()}
          open={vi.fn()}
          close={vi.fn()}
          gone={vi.fn()}
        />
      </ToastProvider>
    );
    expect(await screen.findByRole('button', { name: 'Choose a video with a voice' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Compose/u })).toBeNull();
    expect(within(document.body).queryByRole('alert')).toBeNull();
  });
});
