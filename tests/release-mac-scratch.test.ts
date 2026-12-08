import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MAC_SCRATCH_SPARE_BYTES,
  MAC_SCRATCH_TARGET_BYTES,
  clearMacScratchLeftovers,
  macScratchBase,
  macScratchVerdict,
  openMacScratch
} from '../scripts/lib/release/mac-scratch.mjs';

const GB = 1024 ** 3;
const made: string[] = [];
const folder = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'release-mac-scratch-'));
  made.push(dir);
  return dir;
};
/** A journal that keeps what it is told. */
const journal = () => {
  const events: { type: string; payload: Record<string, unknown> }[] = [];
  return {
    events,
    append: async (type: string, payload: object) => {
      events.push({ type, payload: payload as Record<string, unknown> });
    }
  };
};
/** A machine with this much room, where the release lies on another disk. */
const machine = (freeBytes: number, alive: (pid: number) => boolean = () => true) => ({
  freeBytes: async () => freeBytes,
  sameDisk: async () => false,
  alive
});

afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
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
    const enough = MAC_SCRATCH_TARGET_BYTES + MAC_SCRATCH_SPARE_BYTES;
    expect(macScratchVerdict({ freeBytes: enough })).toEqual({ use: true });
    const short = macScratchVerdict({ freeBytes: enough - 1 });
    expect(short.use).toBe(false);
    expect(short).toMatchObject({ reason: expect.stringContaining('3.0 GB are left alone') });
    // The reserve is the larger part of what is asked for: the disk is the owner's, not the release's.
    expect(MAC_SCRATCH_SPARE_BYTES).toBe(3 * GB);
    expect(MAC_SCRATCH_TARGET_BYTES).toBeLessThan(GB);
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
      neededBytes: MAC_SCRATCH_TARGET_BYTES
    });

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
        neededBytes: MAC_SCRATCH_TARGET_BYTES,
        reason: expect.stringContaining('2.0 GB free')
      }
    });
    await scratch.close();
  });

  it('asks the disk again for the second target', async () => {
    const base = await folder();
    const told = journal();
    let free = MAC_SCRATCH_TARGET_BYTES + MAC_SCRATCH_SPARE_BYTES;
    const scratch = openMacScratch({
      env: { SOTY_RELEASE_MAC_SCRATCH: base },
      runId: 'run-4',
      cwd: await folder(),
      journal: told,
      probe: { ...machine(0), freeBytes: async () => free }
    });
    expect(await scratch.forTarget('arm64')).not.toBeNull();
    // The first app now lies there, and the room it took is no longer free.
    free -= 400 * 1024 ** 2;
    expect(await scratch.forTarget('x64')).toBeNull();
    expect(told.events.map(event => event.payload.where)).toEqual(['internal', 'release']);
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
