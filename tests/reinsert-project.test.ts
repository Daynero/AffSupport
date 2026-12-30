// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FoundInserts } from '@video-compressor/shared';
import { INITIAL_SETUP, saveSetup } from '../apps/web/src/inserts/job';
import {
  blankData,
  copyProjectData,
  foundOf,
  insertsBlueprint,
  mergeProjectData,
  newProjectData,
  parseProjectData,
  projectWithVideo,
  recipeScopeOf,
  type InsertsProjectData,
  type ProjectFound
} from '../apps/web/src/inserts/project';

const FOUND: FoundInserts = {
  version: 2,
  grid: { fps: 30, frames: 3000, width: 1080, height: 1920 },
  slots: [
    { start: 30, end: 120 },
    { start: 300, end: 420 }
  ],
  captions: null,
  carry: 'none',
  doubtful: [1]
};
const found = (videoId = 'video', contentId: string | null = 'c1'): ProjectFound => ({
  videoId,
  contentId,
  found: FOUND
});
const withVideo = (id = 'video') => ({ ...INITIAL_SETUP, voice: { id, name: `${id}.mp4` } });
const data = (over: Partial<InsertsProjectData> = {}): InsertsProjectData => ({
  ...blankData(withVideo()),
  ...over
});

beforeEach(() => localStorage.clear());
afterEach(() => localStorage.clear());

describe('a replace-inserts project', () => {
  it('reads a project saved before the field existed, and one that has it', () => {
    const old = parseProjectData(JSON.parse(JSON.stringify(blankData(withVideo()))));
    expect(old).not.toBeNull();
    expect(old && 'found' in old).toBe(false);
    const kept = parseProjectData(JSON.parse(JSON.stringify(data({ found: found() }))));
    expect(kept?.found).toEqual(found());
  });

  it('drops only the found field when it cannot be read', () => {
    const raw = JSON.parse(JSON.stringify(data({ found: found() })));
    raw.found.found.slots = 'nope';
    const parsed = parseProjectData(raw);
    expect(parsed).not.toBeNull();
    expect(parsed?.found ?? null).toBeNull();
    raw.found = 7;
    expect(parseProjectData(raw)).not.toBeNull();
  });

  it('counts what was found only for the video it was found in', () => {
    const mine = data({ found: found('video', 'c1') });
    expect(foundOf(mine)).toBe(FOUND);
    expect(foundOf(mine, 'c1')).toBe(FOUND);
    // The file was replaced in the space after the search.
    expect(foundOf(mine, 'c2')).toBeNull();
    expect(foundOf({ ...mine, recipe: withVideo('other') })).toBeNull();
    expect(foundOf(data())).toBeNull();
  });

  it('keeps what was found in a copy', () => {
    const copy = copyProjectData(data({ found: found() })) as InsertsProjectData;
    expect(copy.found).toEqual(found());
    expect(copy.results).toEqual([]);
  });

  it('takes what was found from the side that has it, whoever changed the work', () => {
    const was = data();
    const theirs = data({ found: found() });
    // Nobody changed the work: theirs stands, and so does what they found.
    const merged = mergeProjectData(was, data(), theirs);
    expect(merged?.side).toBe('theirs');
    expect((merged?.data as InsertsProjectData).found).toEqual(found());
    // Only ours changed the work: ours stands, and the search that only they have is added.
    const changed = data({ recipe: { ...withVideo(), wish: 'more' } });
    const joined = mergeProjectData(was, changed, theirs);
    expect(joined?.side).toBe('ours');
    expect((joined?.data as InsertsProjectData).found).toEqual(found());
    // A search for another video is not this project's.
    const elsewhere = mergeProjectData(was, changed, data({ found: found('other') }));
    expect((elsewhere?.data as InsertsProjectData).found ?? null).toBeNull();
  });
});

describe('the two tools', () => {
  it('names its tool in the blueprint', () => {
    expect(insertsBlueprint('scope').tool).toBe('inserts');
    expect(insertsBlueprint('scope', 'reinsert').tool).toBe('reinsert');
  });

  it('opens a replaced video with no hook and no music, whatever the space left', () => {
    const left = {
      ...INITIAL_SETUP,
      hook: {
        ...INITIAL_SETUP.hook,
        source: 'folder' as const,
        folder: { id: 'h', name: 'Hooks' }
      },
      music: { id: 'm', name: 'Music' }
    };
    localStorage.setItem('soty.inserts.setup.scope', JSON.stringify(left));
    localStorage.setItem('soty.inserts.setup.scope#reinsert', JSON.stringify(left));
    expect(newProjectData('scope').recipe.music).not.toBeNull();
    const replacing = newProjectData('scope', 'reinsert').recipe;
    expect(replacing.music).toBeNull();
    expect(replacing.hook.source).toBe('none');
  });

  it('starts with no wish in both tools, and with all else as the space left it', () => {
    const left = {
      ...INITIAL_SETUP,
      wish: '50% city, blur 15%',
      variations: 3,
      zoom: 'in' as const,
      rememberAcrossJobs: false
    };
    for (const tool of ['inserts', 'reinsert'] as const) {
      saveSetup(recipeScopeOf('scope', tool), left);
      const { recipe } = newProjectData('scope', tool);
      expect(recipe.wish).toBe('');
      expect(recipe).toMatchObject({ variations: 3, zoom: 'in', rememberAcrossJobs: false });
    }
  });

  it('leaves the wish with the project it was written in, not with another video', () => {
    const own = blankData({ ...withVideo(), wish: '50% city' });
    expect(parseProjectData(JSON.parse(JSON.stringify(own)))!.recipe.wish).toBe('50% city');
    expect(projectWithVideo(own.recipe, { id: 'next', name: 'n.mp4' }).data.recipe.wish).toBe('');
  });

  it('keeps the form of each tool apart', () => {
    expect(recipeScopeOf('scope', 'inserts')).toBe('scope');
    expect(recipeScopeOf('scope', 'reinsert')).not.toBe('scope');
  });

  it('starts another video in the same tool, without what was found', () => {
    const next = projectWithVideo(withVideo(), { id: 'next', name: 'next.mp4' }, 'reinsert');
    expect(next.tool).toBe('reinsert');
    expect(next.data.found ?? null).toBeNull();
  });
});
