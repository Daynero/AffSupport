import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ readGivenClips: vi.fn(), readGivenFacts: vi.fn() }));
vi.mock('../apps/web/src/api/team-inserts', () => api);

import {
  firstSource,
  givenRoots,
  givesInserts,
  readGivenGroups,
  takenFolders
} from '../apps/web/src/inserts/given';
import { activeGroups, type InsertsRoot } from '../apps/web/src/inserts/job';
import { createTeamMedia } from '../apps/web/src/studio/media/teamLibrary';
import type { ClipFacts, SpaceMedia } from '../apps/web/src/studio/montage/types';
import { isR2Space } from '../apps/web/src/api/space-storage';
import type { GivenInserts } from '../apps/web/src/api/team-inserts';

/** The inserts a team gives, in the recipe of a montage (inserts/given.ts, studio/media/teamLibrary.ts). */

const HOME = 'home';
const HEAD = 'head';

const given = (version = 1, names = ['Море', 'Гори']): GivenInserts => ({
  team: true,
  manage: false,
  content: false,
  resume: false,
  folders: [],
  sources: [
    {
      teamId: HEAD,
      space: 'Голова',
      version,
      total: names.length,
      roots: [
        {
          id: 'root',
          name: 'Природа',
          description: 'краєвиди',
          groups: names.map((name, index) => ({
            id: name,
            path: ['Природа', name],
            clips: index + 1
          }))
        }
      ]
    }
  ]
});
const own = (id: string): InsertsRoot => ({
  id,
  name: id,
  groups: [{ id: `${id}-group`, path: [id], clips: 3, description: '', off: false }],
  capped: false
});

describe('the folders of the team in the recipe', () => {
  it('keeps what the person left out when the team refreshes its inserts', () => {
    const [root] = givenRoots([], given());
    const kept = [
      { ...root, groups: root.groups!.map(group => ({ ...group, off: group.id === 'Море' })) }
    ];
    const next = givenRoots(kept, given(2, ['Море', 'Гори', 'Ліс']));
    expect(next[0].groups!.map(({ id, off }) => [id, off])).toEqual([
      ['Море', true],
      ['Гори', false],
      ['Ліс', false]
    ]);
    expect(next[0].team).toEqual({ teamId: HEAD, space: 'Голова', version: 2 });
    // Nothing new: the same list, so nothing is written for it.
    expect(givenRoots(next, given(2, ['Море', 'Гори', 'Ліс']))).toBe(next);
  });

  it('takes no more folders at first sight than a montage reads', () => {
    const names = Array.from({ length: 75 }, (_, index) => `т${index}`);
    expect(activeGroups(givenRoots([], given(1, names)))).toHaveLength(60);
  });

  it('starts on the team, but not over folders of one’s own or a montage made before', () => {
    expect(firstSource({ folders: [] }, false)).toBe('team');
    expect(firstSource({ folders: [own('моя')] }, false)).toBe('mine');
    expect(firstSource({ folders: [] }, true)).toBe('mine');
    expect(firstSource({ folders: [own('моя')], source: 'both' }, true)).toBe('both');
  });

  it('puts a folder that is both the team’s and own there once', () => {
    const team = givenRoots([], given());
    const mine = [own('root'), own('моя')];
    expect(takenFolders(mine, team, 'mine')).toBe(mine);
    expect(takenFolders(mine, team, 'team').map(({ id }) => id)).toEqual(['root']);
    const both = takenFolders(mine, team, 'both');
    expect(both.map(({ id }) => id)).toEqual(['root', 'моя']);
    expect(both[0].groups![0].from?.teamId).toBe(HEAD);
    expect(both[1].groups![0].from).toBeUndefined();
  });

  it('offers a choice only where something is given', () => {
    expect(givesInserts(given())).toBe(true);
    expect(givesInserts({ ...given(), sources: [] })).toBe(false);
    expect(givesInserts({ ...given(), team: false })).toBe(false);
    expect(givesInserts(null)).toBe(false);
  });
});

describe('the clips of the team', () => {
  beforeEach(() => vi.clearAllMocks());
  const clip = (id: string, durationMs: number | null) => ({
    id,
    contentId: `c-${id}`,
    name: `${id}.mp4`,
    durationMs,
    width: 1080,
    height: 1920,
    note: null,
    spriteSpanMs: null,
    theme: 'хвилі',
    refused: false
  });

  it('come with their themes and the space they lie in, one call a space', async () => {
    api.readGivenClips.mockResolvedValue([
      {
        id: 'Море',
        themes: [{ id: 'хвилі', name: 'Хвилі', family: 'Хвилі', about: '' }],
        clips: [clip('a', 2000), clip('b', null), clip('c', 3000)]
      }
    ]);
    const from = { teamId: HEAD, space: 'Голова', version: 1 };
    const read = await readGivenGroups(HOME, [
      { id: 'Море', name: 'Природа / Море', from, budget: 1 },
      { id: 'Гори', name: 'Природа / Гори', from, budget: 5 }
    ]);
    expect(api.readGivenClips).toHaveBeenCalledTimes(1);
    const sea = read.get('Море')!;
    expect(sea.clips.map(({ key, space, folder }) => [key, space, folder])).toEqual([
      ['a', HEAD, 'Природа / Море']
    ]);
    expect([sea.truncated, sea.unreadable]).toEqual([true, 1]);
    expect(sea.sights.clips[0]).toMatchObject({ materialId: 'a', theme: 'хвилі', state: 'seen' });
    // A folder the team has taken away since is empty, not an error.
    expect(read.get('Гори')).toMatchObject({ clips: [], truncated: false });
  });
});

describe('the media of a montage with clips of another space', () => {
  const library = (space: string) =>
    ({
      facts: vi.fn(() => null),
      url: vi.fn((key: string) => `${space}/${key}`),
      hold: vi.fn(),
      renew: vi.fn(async () => undefined),
      subscribe: vi.fn(() => () => undefined),
      remember: vi.fn(),
      refresh: vi.fn(async () => undefined),
      dispose: vi.fn()
    }) as unknown as SpaceMedia;
  const fact = (key: string, space?: string): ClipFacts => ({
    key,
    contentId: null,
    name: key,
    folder: 'f',
    durationMs: 1000,
    width: 1080,
    height: 1920,
    ...(space ? { space } : {})
  });

  it('takes each file from the space it lies in', async () => {
    const made = new Map<string, SpaceMedia>();
    const media = createTeamMedia(HOME, space => {
      made.set(space, library(space));
      return made.get(space)!;
    });
    expect([...made.keys()]).toEqual([HOME]);
    const heard = vi.fn();
    media.subscribe(heard);
    media.remember([fact('mine'), fact('theirs', HEAD), fact('same', HOME)]);
    expect(isR2Space(HEAD)).toBe(true);
    expect([media.url('mine'), media.url('theirs'), media.url('same')]).toEqual([
      'home/mine',
      'head/theirs',
      'home/same'
    ]);
    // Whoever listened before the second space was known hears of it too.
    expect(made.get(HEAD)!.subscribe).toHaveBeenCalledWith(heard);
    await media.refresh(['mine', 'theirs']);
    expect(made.get(HEAD)!.refresh).toHaveBeenCalledWith(['theirs'], undefined);
    // The last montage's files are let go of where the next one asks for none.
    media.hold([]);
    expect(made.get(HEAD)!.hold).toHaveBeenCalledWith([]);
    media.dispose();
    expect(made.get(HEAD)!.dispose).toHaveBeenCalled();
  });
});
