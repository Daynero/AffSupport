import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MAC_SCRATCH_FLOOR_BYTES,
  MAC_SCRATCH_IMAGE_BYTES,
  MAC_SCRATCH_SPARE_BYTES,
  MAC_SCRATCH_START_BYTES,
  MAC_SCRATCH_TARGET_BYTES,
  MAC_SCRATCH_WAIT_MS,
  clearMacScratchLeftovers,
  macScratchBase,
  macScratchVerdict,
  openMacScratch
} from '../scripts/lib/release/mac-scratch.mjs';
import { itRequiring, requireBinaries } from './support/requires.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

const zshHost = await requireBinaries('zsh', 'shasum');
const GB = 1024 ** 3;
const MB = 1024 ** 2;
const made: string[] = [];
const folder = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'release-mac-scratch-'));
  made.push(dir);
  return dir;
};
/** A journal that keeps what it is told, and can be waited on. */
const journal = () => {
  const events: { type: string; payload: Record<string, unknown> }[] = [];
  const waiting: { type: string; done: () => void }[] = [];
  return {
    events,
    append: async (type: string, payload: object) => {
      events.push({ type, payload: payload as Record<string, unknown> });
      for (const entry of waiting.filter(candidate => candidate.type === type)) entry.done();
    },
    /** Resolves when an event of this type has been written. */
    until: (type: string) =>
      events.some(event => event.type === type)
        ? Promise.resolve()
        : new Promise<void>(done => waiting.push({ type, done }))
  };
};
/** A machine with this much room, where the release lies on another disk. */
const machine = (freeBytes: number, alive: (pid: number) => boolean = () => true) => ({
  freeBytes: async () => freeBytes,
  sameDisk: async () => false,
  alive
});

afterEach(async () => {
  for (const dir of made.splice(0)) await removeTemporaryDirectory(dir);
});

describe('where the Mac app is worked on', () => {
  it('is the internal disk on a Mac, the release folder elsewhere or when told so', () => {
    expect(macScratchBase({}, 'darwin')).toEqual({ base: '/private/tmp' });
    expect(macScratchBase({ SOTY_RELEASE_MAC_SCRATCH: '' }, 'darwin')).toEqual({
      base: '/private/tmp'
    });
    expect(macScratchBase({}, 'win32')).toEqual({ base: null });
    expect(macScratchBase({ SOTY_RELEASE_MAC_SCRATCH: 'off' }, 'darwin')).toEqual({ base: null });
    expect(macScratchBase({ SOTY_RELEASE_MAC_SCRATCH: '/Volumes/Fast/tmp' }, 'darwin')).toEqual({
      base: '/Volumes/Fast/tmp'
    });
    // A wish that cannot be read is not guessed at, and not a reason to stop a release.
    const unread = macScratchBase({ SOTY_RELEASE_MAC_SCRATCH: 'fast' }, 'darwin');
    expect(unread.base).toBeNull();
    expect(unread.reason).toContain('SOTY_RELEASE_MAC_SCRATCH');
  });

  it('takes the internal disk only while a reserve is left on it', () => {
    const enough = MAC_SCRATCH_START_BYTES + MAC_SCRATCH_SPARE_BYTES;
    expect(macScratchVerdict({ freeBytes: enough })).toEqual({ use: true });
    const short = macScratchVerdict({ freeBytes: enough - 1 });
    expect(short.use).toBe(false);
    expect(short).toMatchObject({ reason: expect.stringContaining('3.0 GB are left alone') });
    // The reserve is the larger part of what is asked for: the disk is the owner's, not the release's.
    expect(MAC_SCRATCH_SPARE_BYTES).toBe(3 * GB);
    // A target is decided once, for its app and its image together.
    expect(MAC_SCRATCH_START_BYTES).toBe(MAC_SCRATCH_TARGET_BYTES + MAC_SCRATCH_IMAGE_BYTES);
    expect(MAC_SCRATCH_START_BYTES).toBeLessThan(GB);
  });

  it('does not count as free what another target was promised for its image', () => {
    const enough = MAC_SCRATCH_START_BYTES + MAC_SCRATCH_SPARE_BYTES;
    const promisedBytes = MAC_SCRATCH_IMAGE_BYTES;
    expect(macScratchVerdict({ freeBytes: enough + promisedBytes, promisedBytes })).toEqual({
      use: true
    });
    const short = macScratchVerdict({ freeBytes: enough + promisedBytes - 1, promisedBytes });
    expect(short).toMatchObject({
      use: false,
      reason: expect.stringContaining('promised to the image of another target')
    });
  });

  it('gives each target a directory of its own and removes everything when the step ends', async () => {
    const base = await folder();
    const told = journal();
    const scratch = openMacScratch({
      env: { SOTY_RELEASE_MAC_SCRATCH: base },
      runId: 'run/1 of 2',
      cwd: await folder(),
      journal: told,
      probe: machine(10 * GB)
    });
    // Nothing is made until a target asks.
    expect(await readdir(base)).toEqual([]);

    const arm = await scratch.forTarget('arm64');
    const intel = await scratch.forTarget('x64');
    expect(arm).not.toBeNull();
    expect(intel).not.toBeNull();
    const [place] = await readdir(base);
    // One place for the run, named so that the next run knows it, with nothing odd from the run's id.
    expect(place).toMatch(/^soty-mac-run_1_of_2-[A-Za-z0-9]+$/u);
    expect(arm).toBe(join(base, place, 'arm64'));
    expect(intel).toBe(join(base, place, 'x64'));
    expect(JSON.parse(await readFile(join(base, place, 'owner.json'), 'utf8'))).toMatchObject({
      pid: process.pid,
      runId: 'run/1 of 2'
    });
    expect(
      told.events.map(event => [event.type, event.payload.target, event.payload.where])
    ).toEqual([
      ['macos_scratch', 'macos-arm64', 'internal'],
      ['macos_scratch', 'macos-x64', 'internal']
    ]);
    expect(told.events[0].payload).toMatchObject({
      stepId: 'macos_package',
      dir: arm,
      freeBytes: 10 * GB,
      neededBytes: MAC_SCRATCH_START_BYTES
    });
    // The first target has not made its image yet: its room is named to the second.
    expect(told.events[0].payload).not.toHaveProperty('promisedBytes');
    expect(told.events[1].payload).toMatchObject({ promisedBytes: MAC_SCRATCH_IMAGE_BYTES });

    await writeFile(join(arm as string, 'app'), 'signed');
    await scratch.release('arm64');
    expect(existsSync(arm as string)).toBe(false);
    expect(existsSync(intel as string)).toBe(true);

    const exitListeners = process.listenerCount('exit');
    await scratch.close();
    expect(await readdir(base)).toEqual([]);
    expect(process.listenerCount('exit')).toBe(exitListeners - 1);
    await scratch.close();
  });

  it('removes the place when the process exits before the step could', async () => {
    const base = await folder();
    const before = process.listeners('exit');
    const scratch = openMacScratch({
      env: { SOTY_RELEASE_MAC_SCRATCH: base },
      runId: 'run-2',
      cwd: await folder(),
      probe: machine(10 * GB)
    });
    const arm = (await scratch.forTarget('arm64')) as string;
    await writeFile(join(arm, 'app'), 'half signed');
    const added = process.listeners('exit').filter(listener => !before.includes(listener));
    expect(added).toHaveLength(1);
    // What a worker stopped by a signal runs on its way out.
    (added[0] as () => void)();
    expect(await readdir(base)).toEqual([]);
    await scratch.close();
    expect(process.listeners('exit').filter(listener => !before.includes(listener))).toEqual([]);
  });

  it('finishes in the release folder when the disk is short, and says so for each target', async () => {
    const base = await folder();
    const told = journal();
    const scratch = openMacScratch({
      env: { SOTY_RELEASE_MAC_SCRATCH: base },
      runId: 'run-3',
      cwd: await folder(),
      journal: told,
      probe: machine(2 * GB)
    });
    expect(await scratch.forTarget('arm64')).toBeNull();
    expect(await scratch.forTarget('x64')).toBeNull();
    expect(await readdir(base)).toEqual([]);
    expect(told.events).toHaveLength(2);
    expect(told.events[1]).toMatchObject({
      type: 'macos_scratch',
      payload: {
        target: 'macos-x64',
        where: 'release',
        freeBytes: 2 * GB,
        neededBytes: MAC_SCRATCH_START_BYTES,
        reason: expect.stringContaining('2.0 GB free')
      }
    });
    await scratch.close();
  });

  it('asks the disk again for the second target', async () => {
    const base = await folder();
    const told = journal();
    let free = MAC_SCRATCH_START_BYTES + MAC_SCRATCH_SPARE_BYTES;
    const scratch = openMacScratch({
      env: { SOTY_RELEASE_MAC_SCRATCH: base },
      runId: 'run-4',
      cwd: await folder(),
      journal: told,
      // The verdict as it is asked; waiting for the room is held below.
      waitMs: 0,
      probe: { ...machine(0), freeBytes: async () => free }
    });
    expect(await scratch.forTarget('arm64')).not.toBeNull();
    // The first app now lies there, and the room it took is no longer free.
    free -= 400 * 1024 ** 2;
    expect(await scratch.forTarget('x64')).toBeNull();
    expect(told.events.map(event => event.payload.where)).toEqual(['internal', 'release']);
    await scratch.close();
  });

  it('keeps for the first target the room its image was promised', async () => {
    const base = await folder();
    const told = journal();
    // A disk that would hold a second target, were the first one's image not still to come.
    const free = MAC_SCRATCH_START_BYTES + MAC_SCRATCH_SPARE_BYTES + MAC_SCRATCH_IMAGE_BYTES - 1;
    const scratch = openMacScratch({
      env: { SOTY_RELEASE_MAC_SCRATCH: base },
      runId: 'run-4b',
      cwd: await folder(),
      journal: told,
      waitMs: 0,
      probe: machine(free)
    });
    expect(await scratch.forTarget('arm64')).not.toBeNull();
    expect(await scratch.forTarget('x64')).toBeNull();
    expect(told.events[1].payload).toMatchObject({
      target: 'macos-x64',
      where: 'release',
      promisedBytes: MAC_SCRATCH_IMAGE_BYTES,
      reason: expect.stringContaining('promised to the image of another target')
    });
    // Once the first has come to its image the promise is settled, here or not.
    expect(await scratch.forImage('arm64')).not.toBeNull();
    expect(await scratch.forTarget('x64')).not.toBeNull();
    expect(told.events.at(-1)?.payload).not.toHaveProperty('promisedBytes');
    await scratch.close();
  });

  it('stays in the release folder, silently, when told to or when nothing would be gained', async () => {
    const base = await folder();
    const told = journal();
    const off = openMacScratch({
      env: { SOTY_RELEASE_MAC_SCRATCH: 'off' },
      runId: 'run-5',
      cwd: base,
      journal: told,
      probe: machine(10 * GB)
    });
    expect(await off.forTarget('arm64')).toBeNull();
    const sameDisk = openMacScratch({
      env: { SOTY_RELEASE_MAC_SCRATCH: base },
      runId: 'run-5',
      cwd: base,
      journal: told,
      probe: { ...machine(10 * GB), sameDisk: async () => true }
    });
    expect(await sameDisk.forTarget('arm64')).toBeNull();
    expect(told.events).toEqual([]);
    expect(await readdir(base)).toEqual([]);
    await off.close();
    await sameDisk.close();
  });

  it('says why when the place it was told to use cannot be used', async () => {
    const told = journal();
    const scratch = openMacScratch({
      env: { SOTY_RELEASE_MAC_SCRATCH: 'somewhere fast' },
      runId: 'run-6',
      cwd: await folder(),
      journal: told,
      probe: machine(10 * GB)
    });
    expect(await scratch.forTarget('arm64')).toBeNull();
    expect(told.events[0].payload).toMatchObject({
      where: 'release',
      reason: expect.stringContaining('SOTY_RELEASE_MAC_SCRATCH')
    });

    const base = await folder();
    const gone = openMacScratch({
      env: { SOTY_RELEASE_MAC_SCRATCH: join(base, 'not-there') },
      runId: 'run-6',
      cwd: await folder(),
      journal: told,
      probe: machine(10 * GB)
    });
    expect(await gone.forTarget('arm64')).toBeNull();
    expect(told.events[1].payload).toMatchObject({ where: 'release' });
    expect(String(told.events[1].payload.reason)).toContain('could not be used');
    await scratch.close();
    await gone.close();
  });
});

describe('a target that finds the room taken by the other one', () => {
  /**
   * A disk that has room for one target and its image, and for a second only
   * once the first one's app is gone: what each app takes is no longer free.
   */
  const crowded = () => {
    const apps: string[] = [];
    const room = MAC_SCRATCH_START_BYTES + MAC_SCRATCH_SPARE_BYTES + MAC_SCRATCH_TARGET_BYTES - 1;
    return {
      apps,
      probe: {
        ...machine(0),
        freeBytes: async () =>
          room - apps.filter(app => existsSync(app)).length * MAC_SCRATCH_TARGET_BYTES
      }
    };
  };

  it('waits six minutes at most, so that a slow Apple does not hold it longer', () => {
    expect(MAC_SCRATCH_WAIT_MS).toBe(6 * 60 * 1000);
  });

  it('waits for the app to give its room back, and then takes the internal disk', async () => {
    const base = await folder();
    const told = journal();
    const disk = crowded();
    const scratch = openMacScratch({
      env: { SOTY_RELEASE_MAC_SCRATCH: base },
      runId: 'run-w1',
      cwd: await folder(),
      journal: told,
      probe: disk.probe
    });
    const arm = (await scratch.forTarget('arm64')) as string;
    const armApp = join(arm, 'Soty.app');
    await mkdir(armApp);
    disk.apps.push(armApp);

    const intel = scratch.forTarget('x64');
    await told.until('macos_scratch_waiting');
    expect(told.events.at(-1)?.payload).toMatchObject({
      target: 'macos-x64',
      for: ['macos-arm64'],
      promisedBytes: MAC_SCRATCH_IMAGE_BYTES,
      limitMs: MAC_SCRATCH_WAIT_MS
    });
    // The first one comes to its image: its promise is settled, but its app is still there.
    expect(await scratch.forImage('arm64')).toBe(arm);
    await writeFile(join(arm, 'Soty.dmg'), 'image');
    // Its image is made and Apple has it: nothing reads the app again.
    expect(await scratch.freeApp('arm64', armApp)).toBe(true);
    const place = await intel;
    expect(place).toBe(join(arm, '..', 'x64'));
    // Only the app went: the image beside it is still on its way to the release folder.
    expect(existsSync(armApp)).toBe(false);
    expect(existsSync(join(arm, 'Soty.dmg'))).toBe(true);
    const said = told.events.map(event => [
      event.type,
      event.payload.target,
      event.payload.part ?? event.payload.where ?? event.payload.released
    ]);
    expect(said).toEqual([
      ['macos_scratch', 'macos-arm64', 'internal'],
      ['macos_scratch_waiting', 'macos-x64', undefined],
      ['macos_scratch', 'macos-arm64', 'image'],
      ['macos_scratch_app', 'macos-arm64', true],
      ['macos_scratch', 'macos-x64', 'internal']
    ]);
    expect(told.events.at(-1)?.payload).toMatchObject({ waitedMs: expect.any(Number) });
    await scratch.close();
  });

  it('waits no longer than it was told, and then finishes in the release folder', async () => {
    const base = await folder();
    const told = journal();
    const disk = crowded();
    const scratch = openMacScratch({
      env: { SOTY_RELEASE_MAC_SCRATCH: base },
      runId: 'run-w2',
      cwd: await folder(),
      journal: told,
      probe: disk.probe,
      waitMs: 40
    });
    const arm = (await scratch.forTarget('arm64')) as string;
    disk.apps.push(join(arm, 'Soty.app'));
    await mkdir(join(arm, 'Soty.app'));
    // The first one never gives its app back: Apple is slow with it.
    expect(await scratch.forTarget('x64')).toBeNull();
    expect(told.events.at(-1)?.payload).toMatchObject({
      target: 'macos-x64',
      where: 'release',
      waitedMs: expect.any(Number),
      reason: expect.stringContaining('for macos-arm64 to give its room back')
    });
    expect(Number(told.events.at(-1)?.payload.waitedMs)).toBeGreaterThanOrEqual(40);
    await scratch.close();
  });

  it('stops waiting at once when the other target ends without giving its app back', async () => {
    const base = await folder();
    const told = journal();
    const disk = crowded();
    const scratch = openMacScratch({
      env: { SOTY_RELEASE_MAC_SCRATCH: base },
      runId: 'run-w3',
      cwd: await folder(),
      journal: told,
      probe: disk.probe
    });
    const arm = (await scratch.forTarget('arm64')) as string;
    disk.apps.push(join(arm, 'Soty.app'));
    await mkdir(join(arm, 'Soty.app'));
    const intel = scratch.forTarget('x64');
    await told.until('macos_scratch_waiting');
    // The first one failed: its app stays where it is until the step ends.
    scratch.settle('arm64');
    expect(await intel).toBeNull();
    expect(told.events.at(-1)?.payload).toMatchObject({
      target: 'macos-x64',
      where: 'release',
      reason: expect.stringContaining('no target here gives any more room back')
    });
    expect(Number(told.events.at(-1)?.payload.waitedMs)).toBeLessThan(MAC_SCRATCH_WAIT_MS);
    await scratch.close();
  });

  it('does not wait for a target whose app is not on the internal disk', async () => {
    const told = journal();
    const scratch = openMacScratch({
      env: { SOTY_RELEASE_MAC_SCRATCH: await folder() },
      runId: 'run-w4',
      cwd: await folder(),
      journal: told,
      probe: machine(2 * GB)
    });
    expect(await scratch.forTarget('arm64')).toBeNull();
    expect(await scratch.forTarget('x64')).toBeNull();
    expect(told.events.map(event => event.type)).toEqual(['macos_scratch', 'macos_scratch']);
    await scratch.close();
  });

  it('is woken by the end of the step, and makes nothing after it', async () => {
    const base = await folder();
    const told = journal();
    const disk = crowded();
    const scratch = openMacScratch({
      env: { SOTY_RELEASE_MAC_SCRATCH: base },
      runId: 'run-w5',
      cwd: await folder(),
      journal: told,
      probe: disk.probe
    });
    const arm = (await scratch.forTarget('arm64')) as string;
    disk.apps.push(join(arm, 'Soty.app'));
    await mkdir(join(arm, 'Soty.app'));
    const intel = scratch.forTarget('x64');
    await told.until('macos_scratch_waiting');
    await scratch.close();
    expect(await intel).toBeNull();
    expect(await readdir(base)).toEqual([]);
  });

  it('removes only the app, and only from the place of the target it belongs to', async () => {
    const base = await folder();
    const told = journal();
    const scratch = openMacScratch({
      env: { SOTY_RELEASE_MAC_SCRATCH: base },
      runId: 'run-w6',
      cwd: await folder(),
      journal: told,
      probe: machine(10 * GB)
    });
    const arm = (await scratch.forTarget('arm64')) as string;
    const intel = (await scratch.forTarget('x64')) as string;
    for (const place of [arm, intel]) await mkdir(join(place, 'Soty.app'));
    // Not another target's app, and not anything outside its place.
    expect(await scratch.freeApp('arm64', join(intel, 'Soty.app'))).toBe(false);
    expect(await scratch.freeApp('arm64', join(base, 'Soty.app'))).toBe(false);
    expect(existsSync(join(intel, 'Soty.app'))).toBe(true);
    expect(await scratch.freeApp('arm64', join(arm, 'Soty.app'))).toBe(true);
    // Given back once.
    expect(await scratch.freeApp('arm64', join(arm, 'Soty.app'))).toBe(false);
    expect(told.events.filter(event => event.type === 'macos_scratch_app')).toHaveLength(1);
    // Kept, and said why: it is given back when the target is done.
    await scratch.keepApp('x64', 'the archive is not whole beside its digest');
    expect(told.events.at(-1)).toMatchObject({
      type: 'macos_scratch_app',
      payload: { target: 'macos-x64', released: false, reason: expect.stringContaining('archive') }
    });
    expect(existsSync(join(intel, 'Soty.app'))).toBe(true);
    await scratch.close();
  });
});

describe('where the disk image is made', () => {
  it('is beside the app, while the internal disk has room for that as well', async () => {
    const base = await folder();
    const told = journal();
    const asked: string[] = [];
    const scratch = openMacScratch({
      env: { SOTY_RELEASE_MAC_SCRATCH: base },
      runId: 'run-5',
      cwd: await folder(),
      journal: told,
      probe: {
        ...machine(0),
        freeBytes: async (dir: string) => {
          asked.push(dir);
          return 8 * GB;
        }
      }
    });
    const place = await scratch.forTarget('arm64');
    expect(place).not.toBeNull();
    expect(await scratch.forImage('arm64')).toBe(place);
    // The disk asked is the one the place lies on, and it is asked both times.
    expect(asked).toEqual([base, base]);
    expect(told.events.at(-1)).toEqual({
      type: 'macos_scratch',
      payload: {
        stepId: 'macos_package',
        target: 'macos-arm64',
        part: 'image',
        where: 'internal',
        dir: place,
        freeBytes: 8 * GB,
        neededBytes: MAC_SCRATCH_IMAGE_BYTES
      }
    });
    // A target that gave its room back has no app left to make an image beside.
    await scratch.release('arm64');
    expect(await scratch.forImage('arm64')).toBeNull();
    expect(told.events).toHaveLength(2);
    await scratch.close();
  });

  it('is the release folder when the app is there, and nothing is said of it', async () => {
    const base = await folder();
    const told = journal();
    const scratch = openMacScratch({
      env: { SOTY_RELEASE_MAC_SCRATCH: base },
      runId: 'run-6',
      cwd: await folder(),
      journal: told,
      probe: machine(2 * GB)
    });
    expect(await scratch.forTarget('arm64')).toBeNull();
    expect(await scratch.forImage('arm64')).toBeNull();
    // A target nobody placed is not offered a directory either.
    expect(await scratch.forImage('x64')).toBeNull();
    expect(told.events.map(event => event.payload.part ?? 'app')).toEqual(['app']);
    await scratch.close();
  });

  it('is the release folder when the disk filled up meanwhile, and the journal says why', async () => {
    const base = await folder();
    const told = journal();
    let free = MAC_SCRATCH_START_BYTES + MAC_SCRATCH_SPARE_BYTES;
    const scratch = openMacScratch({
      env: { SOTY_RELEASE_MAC_SCRATCH: base },
      runId: 'run-7',
      cwd: await folder(),
      journal: told,
      probe: { ...machine(0), freeBytes: async () => free }
    });
    expect(await scratch.forTarget('arm64')).not.toBeNull();
    // The image's room was asked for at the start; here the disk only has to be above
    // a floor, which is lower than the reserve a target starts with.
    expect(MAC_SCRATCH_FLOOR_BYTES).toBe(2 * GB);
    expect(MAC_SCRATCH_FLOOR_BYTES).toBeLessThan(MAC_SCRATCH_SPARE_BYTES);
    free = MAC_SCRATCH_IMAGE_BYTES + MAC_SCRATCH_FLOOR_BYTES - 1;
    // Under the floor: the release folder, a reason in the journal, and nothing thrown.
    expect(await scratch.forImage('arm64')).toBeNull();
    expect(told.events.at(-1)?.payload).toMatchObject({
      target: 'macos-arm64',
      part: 'image',
      where: 'release',
      freeBytes: free,
      neededBytes: MAC_SCRATCH_IMAGE_BYTES,
      reason: expect.stringContaining('the disk image needs')
    });
    expect(String(told.events.at(-1)?.payload.reason)).toContain('2.0 GB are left alone');
    // One byte more and it is made there.
    free += 1;
    expect(await scratch.forImage('arm64')).not.toBeNull();
    await scratch.close();
  });

  it('stays beside the app when a gigabyte went elsewhere between the start and the image', async () => {
    const base = await folder();
    const told = journal();
    // The real run of 2026-12-08, as the disk answered it: 5388 MB when the first
    // target started, 4806 when the second did, and -- the system's swap having
    // taken a gigabyte meanwhile -- 3225 and 3301 when the images were due. Under
    // the reserve a target starts with (3 GB) both images went to the external disk.
    const answers = [5388, 4806, 3225, 3301].map(megabytes => megabytes * MB);
    const scratch = openMacScratch({
      env: { SOTY_RELEASE_MAC_SCRATCH: base },
      runId: 'run-8',
      cwd: await folder(),
      journal: told,
      probe: { ...machine(0), freeBytes: async () => answers.shift() ?? 0 }
    });
    const arm = await scratch.forTarget('arm64');
    const intel = await scratch.forTarget('x64');
    expect(arm).not.toBeNull();
    expect(intel).not.toBeNull();
    expect(await scratch.forImage('arm64')).toBe(arm);
    expect(await scratch.forImage('x64')).toBe(intel);
    expect(
      told.events.map(event => [
        event.payload.target,
        event.payload.part ?? 'app',
        event.payload.where
      ])
    ).toEqual([
      ['macos-arm64', 'app', 'internal'],
      ['macos-x64', 'app', 'internal'],
      ['macos-arm64', 'image', 'internal'],
      ['macos-x64', 'image', 'internal']
    ]);
    // What the old rule asked of the same disk, for the record of why it changed.
    expect(3225 * MB).toBeLessThan(MAC_SCRATCH_IMAGE_BYTES + MAC_SCRATCH_SPARE_BYTES);
    await scratch.close();
  });

  it('goes to the release folder when the disk came near full meanwhile, and the release goes on', async () => {
    const base = await folder();
    const told = journal();
    // Two gigabytes and more went elsewhere: now the disk is short in earnest.
    const answers = [5388 * MB, MAC_SCRATCH_IMAGE_BYTES + MAC_SCRATCH_FLOOR_BYTES - MB];
    const scratch = openMacScratch({
      env: { SOTY_RELEASE_MAC_SCRATCH: base },
      runId: 'run-9',
      cwd: await folder(),
      journal: told,
      probe: { ...machine(0), freeBytes: async () => answers.shift() ?? 0 }
    });
    const arm = await scratch.forTarget('arm64');
    expect(arm).not.toBeNull();
    expect(await scratch.forImage('arm64')).toBeNull();
    expect(told.events.map(event => event.payload.where)).toEqual(['internal', 'release']);
    expect(told.events[1].payload).toMatchObject({
      part: 'image',
      reason: expect.stringContaining('2.0 GB are left alone')
    });
    // The app stays where it is worked on: only the image is made elsewhere.
    expect(existsSync(arm as string)).toBe(true);
    await scratch.close();
  });

  /**
   * The end of `package-dmg.sh`, run as it stands: an image made beside the app
   * is brought to the release folder, and one made in the release folder is
   * hashed where it lies.
   */
  const bring = async (
    options: { beside?: boolean; prelude?: string } = {}
  ): Promise<{ status: number | null; stderr: string; release: string; made: string }> => {
    const script = await readFile('scripts/package-dmg.sh', 'utf8');
    const from = script.indexOf('\nif [[ "$dmg" != "$shipped" ]]; then\n');
    expect(from).toBeGreaterThan(-1);
    const release = await folder();
    const beside = options.beside === false ? release : await folder();
    await writeFile(join(beside, 'Soty-test.dmg'), 'an image, signed and stapled');
    const ran = spawnSync(
      'zsh',
      [
        '-c',
        [
          'set -euo pipefail',
          'phase() { :; }',
          'root="$T_RELEASE"; shipped="$root/Soty-test.dmg"; dmg="$T_BESIDE/Soty-test.dmg"',
          options.prelude ?? '',
          script.slice(from + 1)
        ].join('\n')
      ],
      {
        env: { PATH: process.env.PATH ?? '', T_RELEASE: release, T_BESIDE: beside },
        encoding: 'utf8'
      }
    );
    return { status: ran.status, stderr: ran.stderr, release, made: join(beside, 'Soty-test.dmg') };
  };
  const digestLine = `${createHash('sha256').update('an image, signed and stapled').digest('hex')}  Soty-test.dmg\n`;

  itRequiring(
    zshHost,
    'is brought to the release folder whole, and hashed as it lies there',
    async () => {
      const { status, stderr, release, made } = await bring();
      expect(`${status} ${stderr}`).toBe('0 ');
      expect((await readdir(release)).sort()).toEqual(['Soty-test.dmg', 'Soty-test.dmg.sha256']);
      expect(await readFile(join(release, 'Soty-test.dmg'), 'utf8')).toBe(
        'an image, signed and stapled'
      );
      // The digest names the file the way `shasum` run beside it does.
      expect(await readFile(join(release, 'Soty-test.dmg.sha256'), 'utf8')).toBe(digestLine);
      // Nothing of it is left where it was made.
      expect(existsSync(made)).toBe(false);
    },
    30_000
  );

  itRequiring(
    zshHost,
    'is hashed where it lies when it was made in the release folder',
    async () => {
      const { status, release } = await bring({ beside: false });
      expect(status).toBe(0);
      expect((await readdir(release)).sort()).toEqual(['Soty-test.dmg', 'Soty-test.dmg.sha256']);
      expect(await readFile(join(release, 'Soty-test.dmg.sha256'), 'utf8')).toBe(digestLine);
    },
    30_000
  );

  itRequiring(
    zshHost,
    'is not given its name in the release folder when the copy is not the image that was made',
    async () => {
      // A copy that arrives one byte longer: a disk that lied, or a cable.
      const { status, stderr, release, made } = await bring({
        prelude: 'cp() { command cp "$@"; print -n x >> "$2"; }'
      });
      expect(status).toBe(1);
      expect(stderr).toContain('DMG_COPY_FAILED');
      // Neither the image nor a digest: the target is not there, and is made again.
      expect(await readdir(release)).toEqual([]);
      // What was made is still where it was made.
      expect(existsSync(made)).toBe(true);
    },
    30_000
  );
});

describe('what a dead run left on the internal disk', () => {
  const leftover = async (base: string, name: string, owner: object | null) => {
    await mkdir(join(base, name, 'arm64', 'Soty.app'), { recursive: true });
    if (owner) await writeFile(join(base, name, 'owner.json'), JSON.stringify(owner));
    return join(base, name);
  };
  const old = new Date(Date.now() - 60 * 60 * 1000);

  it('is removed by the next run, and nothing else is', async () => {
    const base = await folder();
    const dead = await leftover(base, 'soty-mac-run-a-AbC123', { pid: 4242, runId: 'run-a' });
    const running = await leftover(base, 'soty-mac-run-b-XyZ789', { pid: 4343, runId: 'run-b' });
    const ownerlessOld = await leftover(base, 'soty-mac-run-c-000000', null);
    await utimes(ownerlessOld, old, old);
    const ownerlessNew = await leftover(base, 'soty-mac-run-d-111111', null);
    const unreadable = join(base, 'soty-mac-run-e-222222');
    await mkdir(unreadable);
    await writeFile(join(unreadable, 'owner.json'), 'not json');
    await utimes(unreadable, old, old);
    const other = await leftover(base, 'soty-dmg-window', { pid: 4242 });
    await writeFile(join(base, 'soty-mac-a-file'), 'not a directory');

    const removed = await clearMacScratchLeftovers({
      base,
      probe: { alive: pid => pid === 4343 }
    });

    expect(removed).toEqual([
      'soty-mac-run-a-AbC123',
      'soty-mac-run-c-000000',
      'soty-mac-run-e-222222'
    ]);
    expect(existsSync(dead)).toBe(false);
    expect(existsSync(ownerlessOld)).toBe(false);
    expect(existsSync(unreadable)).toBe(false);
    // Another release at work beside this one, and one that has only just begun.
    expect(existsSync(running)).toBe(true);
    expect(existsSync(ownerlessNew)).toBe(true);
    expect(existsSync(other)).toBe(true);
    expect(existsSync(join(base, 'soty-mac-a-file'))).toBe(true);
  });

  it('is cleared before a target takes its place, and the journal names it', async () => {
    const base = await folder();
    await leftover(base, 'soty-mac-run-7-AbC123', { pid: 4242, runId: 'run-7' });
    const told = journal();
    const scratch = openMacScratch({
      env: { SOTY_RELEASE_MAC_SCRATCH: base },
      runId: 'run-7',
      cwd: await folder(),
      journal: told,
      probe: machine(10 * GB, () => false)
    });
    const arm = await scratch.forTarget('arm64');
    expect(told.events.map(event => event.type)).toEqual([
      'macos_scratch_cleared',
      'macos_scratch'
    ]);
    expect(told.events[0].payload).toEqual({
      stepId: 'macos_package',
      removed: ['soty-mac-run-7-AbC123']
    });
    // The resumed run starts in a place of its own, with nothing of the dead one in it.
    expect(await readdir(arm as string)).toEqual([]);
    expect(await readdir(base)).toHaveLength(1);
    await scratch.close();
  });

  it('is nothing at all when the base is not there', async () => {
    expect(await clearMacScratchLeftovers({ base: join(await folder(), 'missing') })).toEqual([]);
  });
});
