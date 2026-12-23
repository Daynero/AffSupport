// @vitest-environment jsdom
/**
 * «Створити запуск» on Explorer's selection (owner, 2026-12-04): the checked videos reach the
 * Launches page as a new launch's creatives, quick or full, through this tab's storage.
 */
import { afterEach, expect, it } from 'vitest';
import { hostQuickLaunch } from '../apps/web/src/team/launches/quickLaunchHost';
import {
  readLaunchSeed,
  stashLaunchSeed,
  startLaunchWith,
  withSeedCreatives
} from '../apps/web/src/team/launches/launchSeed';
import { buildTeamRoute, emptyTeamRouteQuery, parseTeamRoute } from '../apps/web/src/team/routes';
import {
  builtinLaunchDraft,
  draftCreatives,
  launchCreativeAlias
} from '../packages/shared/src/team/launches';
import { CATALOG_VARIANT_COUNT_MAX } from '../packages/shared/src/team/catalog-video-set';

afterEach(() => sessionStorage.clear());

const TEAM = 'team-1';
const files = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `video-${index}`,
    name: `Ролик ${index}.mp4`
  }));

it('keeps the selection under a short key for this space only', () => {
  const key = stashLaunchSeed(TEAM, { mode: 'quick', kind: 'video', materials: files(3) });
  expect(key).toMatch(/^[A-Za-z0-9-]+$/u);
  expect(readLaunchSeed(TEAM, key)).toEqual({ mode: 'quick', kind: 'video', materials: files(3) });
  expect(readLaunchSeed('other-team', key)).toBeNull();
  expect(readLaunchSeed(TEAM, 'missing-key-123')).toBeNull();
  expect(readLaunchSeed(TEAM, '../../etc')).toBeNull();
  expect(readLaunchSeed(TEAM, null)).toBeNull();
});

it('drops what it cannot trust and never takes more creatives than a launch holds', () => {
  sessionStorage.setItem(
    'soty.launch-seed.tampered-key',
    JSON.stringify({
      teamId: TEAM,
      mode: 'full',
      kind: 'video',
      materials: [{ id: 'a', name: 'a.mp4' }, { id: 'a', name: 'again.mp4' }, { id: 7 }, null]
    })
  );
  expect(readLaunchSeed(TEAM, 'tampered-key')?.materials).toEqual([{ id: 'a', name: 'a.mp4' }]);
  sessionStorage.setItem(
    'soty.launch-seed.wrong-mode',
    JSON.stringify({ teamId: TEAM, mode: 'other', kind: 'video', materials: files(1) })
  );
  expect(readLaunchSeed(TEAM, 'wrong-mode')).toBeNull();
  const key = stashLaunchSeed(TEAM, {
    mode: 'full',
    kind: 'video',
    materials: files(CATALOG_VARIANT_COUNT_MAX + 5)
  });
  expect(readLaunchSeed(TEAM, key)?.materials).toHaveLength(CATALOG_VARIANT_COUNT_MAX);
});

it('writes several videos as a catalog launch’s creatives, split the way the picker splits them', () => {
  const draft = builtinLaunchDraft(new Date('2026-12-04T12:00:00Z'), 'Europe/Kyiv');
  const seeded = withSeedCreatives(draft, files(3), 'video');
  const creatives = draftCreatives(seeded);
  expect(seeded.method).toBe('catalog');
  expect(seeded.creativeKind).toBe('video');
  expect(creatives.map(creative => creative.materialId)).toEqual(['video-0', 'video-1', 'video-2']);
  expect(creatives[0]!.alias).toBe(launchCreativeAlias('Ролик 0.mp4'));
  expect(creatives.reduce((sum, creative) => sum + creative.copies, 0)).toBe(
    seeded.catalog!.productCount
  );
  // The first creative stays mirrored, as older readers of a draft expect.
  expect(seeded.materialId).toBe('video-0');
});

it('opens several videos as a catalog in a space whose launches are of another kind', () => {
  const other = {
    ...builtinLaunchDraft(new Date(), 'UTC'),
    method: 'other' as const,
    catalog: undefined
  };
  const seeded = withSeedCreatives(other, files(2), 'video');
  expect(seeded.method).toBe('catalog');
  expect(seeded.catalog?.productCount).toBeGreaterThanOrEqual(2);
  expect(draftCreatives(seeded)).toHaveLength(2);
  // One file in such a space stays the one creative the picker would choose.
  const single = withSeedCreatives(other, files(1), 'video');
  expect(single.method).toBe('other');
  expect(single.materialId).toBe('video-0');
});

it('keeps pictures pictures, and leaves a draft alone when nothing was brought', () => {
  const draft = builtinLaunchDraft(new Date(), 'UTC');
  // The preview's one file, of a kind the address does not say, stays the picker's one creative.
  const preview = withSeedCreatives(draft, files(1));
  expect(preview.creativeKind).toBeUndefined();
  expect(preview.creatives).toBeUndefined();
  expect(preview.materialId).toBe('video-0');
  expect(withSeedCreatives(draft, files(1), 'image').creativeKind).toBe('image');
  expect(withSeedCreatives(draft, files(2), 'image').creativeKind).toBe('image');
  expect(withSeedCreatives(draft, [], 'video')).toBe(draft);
  expect(withSeedCreatives(draft, null)).toBe(draft);
});

it('carries the key into a new launch or the quick form, never into a saved launch', () => {
  const full = parseTeamRoute(
    buildTeamRoute({
      spaceId: 'space',
      section: 'launches',
      query: { launchId: 'new', launchTab: 'settings', launchSeed: 'seed-key-1' }
    })
  );
  if (full?.kind !== 'space') throw new Error('expected a space route');
  expect(full.query.launchSeed).toBe('seed-key-1');
  expect(full.query.launchId).toBe('new');
  const quick = parseTeamRoute(
    buildTeamRoute({ spaceId: 'space', section: 'launches', query: { launchSeed: 'seed-key-2' } })
  );
  if (quick?.kind !== 'space') throw new Error('expected a space route');
  expect(quick.query.launchSeed).toBe('seed-key-2');
  expect(
    buildTeamRoute({
      spaceId: 'space',
      section: 'launches',
      query: { launchId: 'saved-launch', launchSeed: 'seed-key-3' }
    })
  ).not.toContain('launchSeed');
});

/*
 * 1.8.2: a quick launch started in Explorer goes back to that Explorer address, folder and all,
 * when its form is closed unsent. A full launch, or one started elsewhere, keeps today's way.
 */
const seedStored = () => {
  const keys = Object.keys(sessionStorage).filter(key => key.startsWith('soty.launch-seed.'));
  expect(keys).toHaveLength(1);
  return readLaunchSeed(TEAM, keys[0]!.slice('soty.launch-seed.'.length));
};

it('remembers the Explorer address a quick launch was started from', () => {
  const route = buildTeamRoute({
    spaceId: TEAM,
    section: 'explorer',
    query: { ...emptyTeamRouteQuery(), folderId: 'folder-7' }
  });
  window.history.replaceState(null, '', route);
  startLaunchWith(TEAM, 'quick', 'video', files(2));
  expect(seedStored()?.returnTo).toBe(route);
  expect(route).toContain('folder-7');
});

it('remembers the task a quick launch was started from, attachment tile and all', () => {
  const route = buildTeamRoute({
    spaceId: TEAM,
    section: 'tasks',
    query: { ...emptyTeamRouteQuery(), taskId: 'task-9' }
  });
  window.history.replaceState(null, '', route);
  startLaunchWith(TEAM, 'quick', 'video', files(1));
  expect(seedStored()?.returnTo).toBe(route);
  expect(route).toContain('task-9');
});

it('remembers nothing for a full launch or a launch started outside Explorer and Tasks', () => {
  window.history.replaceState(null, '', buildTeamRoute({ spaceId: TEAM, section: 'explorer' }));
  startLaunchWith(TEAM, 'full', 'video', files(1));
  expect(seedStored()?.returnTo).toBeUndefined();
  sessionStorage.clear();
  window.history.replaceState(null, '', buildTeamRoute({ spaceId: TEAM, section: 'accounts' }));
  startLaunchWith(TEAM, 'quick', 'video', files(1));
  expect(seedStored()?.returnTo).toBeUndefined();
});

it('never follows a stored return address that is not this space’s Explorer', () => {
  for (const returnTo of [
    'https://evil.example/explorer',
    '//evil.example',
    '/\\evil',
    buildTeamRoute({ spaceId: 'other-team', section: 'explorer' }),
    buildTeamRoute({ spaceId: 'other-team', section: 'tasks' }),
    buildTeamRoute({ spaceId: TEAM, section: 'launches' }),
    42
  ]) {
    sessionStorage.setItem(
      'soty.launch-seed.return-key',
      JSON.stringify({ teamId: TEAM, mode: 'quick', kind: 'video', materials: files(1), returnTo })
    );
    expect(readLaunchSeed(TEAM, 'return-key')?.returnTo).toBeUndefined();
  }
});

/*
 * Owner, 2026-12-22: «Швидкий запуск» from a task closed the task, showed the Launches page and
 * only then the form. While the space is up, the form opens over the screen it was asked from.
 */
it('opens a quick launch over the task it was asked from, without leaving it', () => {
  const route = buildTeamRoute({
    spaceId: TEAM,
    section: 'tasks',
    query: { ...emptyTeamRouteQuery(), taskId: '11111111-1111-4111-8111-111111111111' }
  });
  window.history.replaceState(null, '', route);
  const opened: unknown[] = [];
  const leave = hostQuickLaunch(TEAM, seed => opened.push(seed));
  startLaunchWith(TEAM, 'quick', 'video', files(2));
  expect(opened).toEqual([
    {
      mode: 'quick',
      kind: 'video',
      materials: files(2),
      returnTo: route,
      taskId: '11111111-1111-4111-8111-111111111111'
    }
  ]);
  expect(window.location.pathname + window.location.search).toBe(route);
  // The full launch is a page of its own, and so is a quick one once the space is gone.
  startLaunchWith(TEAM, 'full', 'video', files(1));
  expect(opened).toHaveLength(1);
  expect(window.location.pathname).toContain('launches');
  leave();
  window.history.replaceState(null, '', route);
  startLaunchWith(TEAM, 'quick', 'video', files(1));
  expect(opened).toHaveLength(1);
  expect(window.location.search).toContain('launchSeed=');
});
