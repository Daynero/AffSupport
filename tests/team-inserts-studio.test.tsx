// @vitest-environment jsdom
import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InsertPlacement } from '@video-compressor/shared';
import type { GivenInserts } from '../apps/web/src/api/team-inserts';
import { INITIAL_SETUP, loadSetup, type InsertsSetup } from '../apps/web/src/inserts/job';
import { blankDoc } from '../apps/web/src/inserts/plan';
import { renderRunOf } from '../apps/web/src/inserts/render';
import { useFreeChanges, type FreeContext } from '../apps/web/src/inserts/useFreeChanges';
import { useReading } from '../apps/web/src/inserts/useReading';
import { useRecipe } from '../apps/web/src/inserts/useRecipe';
import { createClipDrag } from '../apps/web/src/studio/montage/clipDrag';
import type { MontageContext } from '../apps/web/src/studio/montage/document';
import { useMontage } from '../apps/web/src/studio/montage/useMontage';
import type {
  ClipFacts,
  MediaLibrary,
  MontageDoc,
  SpaceMedia
} from '../apps/web/src/studio/montage/types';
import { Timeline } from '../apps/web/src/studio/timeline/Timeline';

/*
 * The team's inserts in the Studio (100): the clips lie in another space than the montage, and
 * are read, rendered, blurred and replaced as such.
 */

const mocks = vi.hoisted(() => ({
  clips: vi.fn(),
  download: vi.fn(),
  given: { value: undefined as unknown }
}));

vi.mock('../apps/web/src/i18n', () => {
  const t = (key: string) => key;
  return { useI18n: () => ({ t, language: 'uk' }), creditsCountKey: () => 'x' };
});
vi.mock('../apps/web/src/studio/diagnostics', () => ({ studioAttempt: () => vi.fn() }));
vi.mock('../apps/web/src/api/team-inserts', async original => ({
  ...(await original<typeof import('../apps/web/src/api/team-inserts')>()),
  readGivenClips: (...args: unknown[]) => mocks.clips(...args)
}));
vi.mock('../apps/web/src/team/inserts/givenStore', () => ({
  useGivenInserts: (teamId: string | null) => (teamId ? mocks.given.value : undefined)
}));
vi.mock('../apps/web/src/api/team', async original => ({
  ...(await original<typeof import('../apps/web/src/api/team')>()),
  teamApi: { requestDownload: (...args: unknown[]) => mocks.download(...args) }
}));
vi.mock('../apps/web/src/inserts/job', async original => ({
  ...(await original<typeof import('../apps/web/src/inserts/job')>()),
  exportRunOptions: () => ({})
}));

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

beforeEach(() => {
  localStorage.clear();
  mocks.clips.mockReset();
  mocks.download.mockReset();
  mocks.given.value = undefined;
});
afterEach(cleanup);

const from = (version: number) => ({ teamId: 'designers', space: 'Design', version });
const taken = (version: number): InsertsSetup => ({
  ...INITIAL_SETUP,
  folders: [
    {
      id: 'root',
      name: 'Root',
      capped: false,
      team: from(version),
      groups: [
        {
          id: 'group',
          path: ['Root'],
          clips: 1,
          description: '',
          off: false,
          from: from(version)
        }
      ]
    }
  ]
});

const placement = (slot: number, clipKey: string, folder: string): InsertPlacement => ({
  slotIndex: slot,
  startMs: 2000 + slot * 5000,
  endMs: 5000 + slot * 5000,
  folder,
  kind: 'fill',
  clipKey,
  clipOffsetMs: 0,
  loop: false,
  reused: false,
  zoom: 'combo'
});
const fact = (key: string, more: Partial<ClipFacts> = {}): ClipFacts => ({
  key,
  contentId: null,
  name: key,
  folder: 'A',
  durationMs: 9000,
  width: 1080,
  height: 1920,
  ...more
});

describe('reading the team’s clips', () => {
  const media = {
    remember: vi.fn(),
    facts: () => null,
    subscribe: () => () => undefined,
    refresh: async () => undefined
  } as unknown as SpaceMedia;

  it('reads them again when their version grows, and not otherwise', async () => {
    mocks.clips.mockResolvedValue([
      {
        id: 'group',
        themes: [],
        clips: [
          {
            id: 'clip',
            contentId: 'c',
            name: 'a.mp4',
            durationMs: 5000,
            width: 1080,
            height: 1920,
            spriteSpanMs: null,
            note: null,
            refused: false,
            theme: null
          }
        ]
      }
    ]);
    const view = renderHook(
      ({ setup }) =>
        useReading({
          teamId: 'mine',
          setup,
          stored: null,
          media,
          agent: { ready: false, transcription: 0 }
        }),
      { initialProps: { setup: taken(1) } }
    );
    await waitFor(() => expect(view.result.current.clips).toBe('ready'), { timeout: 3000 });
    expect(mocks.clips).toHaveBeenCalledTimes(1);
    expect(mocks.clips.mock.calls[0]!.slice(0, 3)).toEqual(['mine', 'designers', ['group']]);
    expect(view.result.current.library.clips[0]).toMatchObject({ key: 'clip', space: 'designers' });

    view.rerender({ setup: taken(1) });
    await act(() => sleep(450));
    expect(mocks.clips).toHaveBeenCalledTimes(1);

    view.rerender({ setup: taken(2) });
    await waitFor(() => expect(mocks.clips).toHaveBeenCalledTimes(2), { timeout: 3000 });
  });
});

describe('a recipe with the team’s inserts', () => {
  const given: GivenInserts = {
    team: true,
    manage: false,
    content: false,
    resume: false,
    folders: [],
    sources: [
      {
        teamId: 'designers',
        space: 'Design',
        version: 3,
        total: 1,
        roots: [
          {
            id: 'root',
            name: 'Root',
            description: '',
            groups: [{ id: 'group', path: ['Root'], clips: 1 }]
          }
        ]
      }
    ]
  } as unknown as GivenInserts;

  it('takes the team’s folders, and remembers them with what the person left out', async () => {
    mocks.given.value = given;
    const view = renderHook(() => {
      const [setup, setSetup] = useState<InsertsSetup>(INITIAL_SETUP);
      return useRecipe({
        teamId: 'mine',
        scope: 'scope',
        setup,
        apply: make => setSetup(make),
        revision: 0,
        team: { composed: false }
      });
    });
    await waitFor(() => expect(view.result.current.taken.folders).toHaveLength(1));
    expect(view.result.current.team?.source).toBe('team');
    expect(view.result.current.taken.folders[0]!.groups![0]!.from).toEqual(from(3));
    // Merely opened: nothing is remembered for the next montage.
    expect(loadSetup('scope').given).toBeUndefined();

    act(() => view.result.current.setGroup('root', 'group', { off: true }));
    await waitFor(() => expect(loadSetup('scope').given?.[0]?.groups?.[0]?.off).toBe(true));
    expect(loadSetup('scope').given![0]!.team).toEqual(from(3));
    expect(loadSetup('scope').folders).toEqual([]);
  });
});

describe('rendering and changing a montage of team clips', () => {
  it('asks the space a clip lies in for its permit', async () => {
    mocks.download.mockResolvedValue({ kind: 'agent', transferUrl: 'u', grant: 'g' });
    const doc: MontageDoc = {
      ...blankDoc('none'),
      placements: [placement(0, 'theirs', 'A'), placement(1, 'mine-clip', 'A')]
    };
    await renderRunOf({
      teamId: 'mine',
      doc,
      analysis: null,
      facts: key => (key === 'theirs' ? { space: 'designers' } : {}),
      signal: new AbortController().signal
    });
    expect(mocks.download.mock.calls.map(call => call.slice(0, 2)).sort()).toEqual([
      ['designers', 'theirs'],
      ['mine', 'mine-clip']
    ]);
  });

  it('blurs by the team folder’s description, which the recipe itself does not hold', () => {
    const doc: MontageDoc = {
      ...blankDoc(),
      placements: [placement(0, 'a', 'First'), placement(1, 'b', 'Second')]
    };
    const view = renderHook(() => {
      const montage = useMontage({ docs: [doc], blank: blankDoc(), composed: true });
      const free = useFreeChanges({ montage, scope: 's', composition: null, untouched: null });
      return { montage, free };
    });
    const group = (id: string, name: string, description: string) => ({
      id,
      path: [name],
      clips: 1,
      description,
      off: false
    });
    const context: FreeContext = {
      totalMs: 40_000,
      words: null,
      facts: () => null,
      clips: [fact('a', { folder: 'First' }), fact('b', { folder: 'Second' })],
      read: [],
      folders: [
        {
          id: 'root',
          name: 'Root',
          capped: false,
          groups: [group('1', 'First', 'адалт'), group('2', 'Second', '')]
        }
      ],
      hooks: { folderId: null, clips: [] },
      music: { folderId: null, clips: [] }
    };
    act(() => view.result.current.free.known(context));
    act(() =>
      view.result.current.free.recipeEdited(INITIAL_SETUP, {
        ...INITIAL_SETUP,
        wish: 'блюр на адалт'
      })
    );
    const [first, second] = view.result.current.montage.doc.placements;
    expect(first!.blur).toBeGreaterThan(0);
    expect(second!.blur).toBeUndefined();
  });
});

describe('a clip the space no longer has', () => {
  const library: MediaLibrary = {
    facts: key => fact(key),
    url: () => null,
    tile: () => null,
    sprite: () => null,
    peaks: () => Promise.resolve(null),
    hold: () => undefined,
    renew: () => Promise.resolve(),
    subscribe: () => () => undefined
  };
  const doc: MontageDoc = {
    ...blankDoc(),
    placements: [placement(0, 'here', 'A'), placement(1, 'lost', 'A')]
  };
  const show = (gone: string[]) => {
    const replace = vi.fn();
    const onSelect = vi.fn();
    const context: MontageContext = {
      totalMs: 40_000,
      facts: key => fact(key, gone.includes(key) ? { gone: true } : {}),
      clips: [],
      hooks: [],
      hookGapMs: 500
    };
    const none = () => undefined;
    const view = render(
      <Timeline
        doc={doc}
        totalMs={40_000}
        mainKey="main"
        phrases={[]}
        places={null}
        context={context}
        library={library}
        clock={{
          now: () => 0,
          playing: () => false,
          subscribe: () => () => undefined,
          seek: none,
          play: none,
          pause: none
        }}
        selection={null}
        onSelect={onSelect}
        edit={none}
        settle={none}
        actions={{
          canUndo: false,
          canRedo: false,
          undo: none,
          redo: none,
          reroll: none,
          remove: none,
          split: none,
          duplicate: none,
          replace,
          clipOf: () => null,
          dropClip: none,
          addMusic: null
        }}
        clipDrag={createClipDrag()}
        active
      />
    );
    return { view, replace, onSelect };
  };

  it('offers to replace it, and opens the clips for that block', () => {
    const { view, replace, onSelect } = show(['lost']);
    fireEvent.click(view.getByRole('button', { name: 'montageReplaceGone' }));
    expect(onSelect).toHaveBeenCalledWith(1);
    expect(replace).toHaveBeenCalledWith(1);
  });

  it('offers nothing while every clip is there', () => {
    expect(show([]).view.queryByRole('button', { name: 'montageReplaceGone' })).toBeNull();
  });
});
