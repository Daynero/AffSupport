import { rmSync } from 'node:fs';
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  statfs,
  writeFile
} from 'node:fs/promises';
import path from 'node:path';

/**
 * A place on the internal disk for a Mac app while it is signed and imaged.
 *
 * A release is cut in a checkout on the external disk, and that disk spins. The
 * app is 3 500 files and 400 MB, and finishing it goes over all of them again
 * and again: unpacked, held to the build's digests, signed file by file, sealed,
 * verified, zipped for the notary, zipped to ship, copied into the image. On
 * the external disk every one of those passes waits for the disk's head, and
 * for whatever else is reading the disk (signing one target took twelve minutes
 * on 2026-12-08).
 *
 * So the app is worked on here. What ships is written to the release folder:
 * the archive and the digests straight there, as before, and the image either
 * straight there or -- when this disk has room for it as well (`forImage`) --
 * made here beside the app and brought there whole when it is finished.
 * Nothing here is kept. The place is removed when the step ends, however it
 * ends, and a run that finds one a dead run left behind removes that first. A
 * resumed run does not look for it: it unpacks the sealed archive again, or
 * starts from what the hosted build made.
 *
 * The internal disk is also the one that fills up, so a target takes its place
 * only while the disk has room for it and a reserve besides. Otherwise the
 * target is finished in the release folder, as it always was, and the journal
 * says why (`macos_scratch`).
 *
 * A target that finds no room while the other target's app lies here waits for
 * that room, a while (`MAC_SCRATCH_WAIT_MS`): the other gives it back as soon as
 * its image is made and only Apple is left to answer (`freeApp`), and an app
 * finished here a few minutes later is still done sooner than one finished on
 * the external disk now.
 *
 * A target is decided once, when it starts, for its app and its image together,
 * with the whole reserve in hand. When the image is about to be made the disk
 * is asked again, but only whether it has come near full in earnest: room that
 * was there at the start and has gone since went to somebody else -- the
 * system's swap grows on this disk a gigabyte at a time -- and that alone
 * should not send an image of 190 MB to the slow disk.
 *
 * `SOTY_RELEASE_MAC_SCRATCH` chooses: unset is the internal disk (`/private/tmp`),
 * `off` is the release folder, an absolute directory is that directory.
 */

/** Every place this module makes is `<base>/soty-mac-<run>-<random>`. */
export const MAC_SCRATCH_PREFIX = 'soty-mac-';

/**
 * What one target's app takes on the internal disk at its fullest: the app
 * (400 MB) and the copy of it sent to Apple's notary (150 MB), which the signing
 * chain has always written to the temporary folder there. The stage the image is
 * made from is a clone of the app and takes no room of its own.
 */
export const MAC_SCRATCH_TARGET_BYTES = 640 * 1024 ** 2;

/**
 * What one target's disk image takes on top of that while it is made here: the
 * image itself (190 MB). hdiutil writes it compressed as it copies the stage, so
 * no second, uncompressed image lies beside it.
 */
export const MAC_SCRATCH_IMAGE_BYTES = 256 * 1024 ** 2;

/**
 * What a target asks for when it starts: room for its app and, ahead of time,
 * for its image as well.
 */
export const MAC_SCRATCH_START_BYTES = MAC_SCRATCH_TARGET_BYTES + MAC_SCRATCH_IMAGE_BYTES;

/**
 * Left alone on the internal disk when a target starts, whatever a release
 * would like to do with it.
 */
export const MAC_SCRATCH_SPARE_BYTES = 3 * 1024 ** 3;

/**
 * Left alone when the image of a target that is already here is about to be
 * made. Less than the reserve a target starts with, because the image's room
 * was asked for then; enough that the system and its swap do not meet the end
 * of the disk in the three or four minutes an image lies here. Below it the
 * image is made in the release folder, as before, and the journal says why.
 *
 * The real run of 2026-12-08 is the reason: it started with 5.3 GB free, 1.1 GB
 * went elsewhere within three minutes, and both images were sent to the
 * external disk for want of 103 and 27 MB of a 3 GB reserve.
 */
export const MAC_SCRATCH_FLOOR_BYTES = 2 * 1024 ** 3;

/**
 * How long a target that found no room waits for the other target here to give
 * its app's room back, before it is finished in the release folder.
 *
 * The other target gives it back when its image is made and only Apple is left
 * to answer: about three minutes after the waiting one asks, in the run of
 * 2026-12-08. Six minutes is where waiting stops paying: an app finished on the
 * external disk, unloaded, takes about six minutes longer than one finished
 * here. A target held up longer than that -- Apple slow with the first one --
 * goes to the external disk, says so, and the release goes on.
 */
export const MAC_SCRATCH_WAIT_MS = 6 * 60 * 1000;

const DEFAULT_BASE = '/private/tmp';
const OWNER_FILE = 'owner.json';
/** A place with no owner written in it was left by a run that died as it began. */
const OWNERLESS_AFTER_MS = 10 * 60 * 1000;

/**
 * What is asked of the machine, so that a test can answer instead.
 *
 * @typedef {object} MacScratchProbe
 * @property {(dir: string) => Promise<number>} freeBytes  what an ordinary user may still write there
 * @property {(one: string, other: string) => Promise<boolean>} sameDisk
 * @property {(pid: number) => boolean} alive
 */

/** @type {Readonly<MacScratchProbe>} */
export const machineProbe = Object.freeze({
  freeBytes: async dir => {
    const { bavail, bsize } = await statfs(dir);
    return bavail * bsize;
  },
  sameDisk: async (one, other) => (await stat(one)).dev === (await stat(other)).dev,
  alive: pid => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      // Not allowed to signal it: it is somebody's, and it is running.
      return /** @type {NodeJS.ErrnoException} */ (error).code === 'EPERM';
    }
  }
});

const messageOf = error => (error instanceof Error ? error.message : String(error));
const gigabytes = bytes => (bytes / 1024 ** 3).toFixed(1);

/**
 * Where the owner wants the place, read from the release's environment.
 *
 * A base of null is the release folder. `reason` is given only when that was not
 * what was asked for.
 *
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [platform]
 * @returns {{base: string | null, reason?: string}}
 */
export function macScratchBase(env = {}, platform = process.platform) {
  const wish = (env.SOTY_RELEASE_MAC_SCRATCH ?? '').trim();
  if (wish === 'off') return { base: null };
  if (wish === '') return { base: platform === 'darwin' ? DEFAULT_BASE : null };
  if (path.isAbsolute(wish)) return { base: wish };
  return {
    base: null,
    reason: 'SOTY_RELEASE_MAC_SCRATCH is neither "off" nor an absolute directory'
  };
}

/**
 * Whether a target may take its place, given what the disk has free now.
 *
 * `promisedBytes` is room that is still free but already spoken for: the image
 * of a target that started earlier and has not made it yet.
 *
 * @param {{freeBytes: number, neededBytes?: number, spareBytes?: number, promisedBytes?: number, what?: string}} facts
 * @returns {{use: true} | {use: false, reason: string}}
 */
export function macScratchVerdict({
  freeBytes,
  neededBytes = MAC_SCRATCH_START_BYTES,
  spareBytes = MAC_SCRATCH_SPARE_BYTES,
  promisedBytes = 0,
  what = 'a target'
}) {
  if (freeBytes - promisedBytes >= neededBytes + spareBytes) return { use: true };
  const promised = promisedBytes
    ? `, ${gigabytes(promisedBytes)} GB of it promised to the image of another target`
    : '';
  return {
    use: false,
    reason: `the internal disk has ${gigabytes(freeBytes)} GB free${promised}; ${what} needs ${gigabytes(neededBytes)} GB there and ${gigabytes(spareBytes)} GB are left alone`
  };
}

/**
 * Removes the places dead runs left behind, and says which.
 *
 * A place is known by its name and by the owner written in it. One whose owner
 * still runs is another release at work -- a rehearsal beside a release, say --
 * and is not touched; neither is anything that is not this user's directory.
 *
 * @param {{base: string, probe?: Pick<MacScratchProbe, 'alive'>, now?: number}} options
 * @returns {Promise<string[]>}
 */
export async function clearMacScratchLeftovers({ base, probe = machineProbe, now = Date.now() }) {
  /** @type {string[]} */
  const removed = [];
  /** @type {string[]} */
  let names;
  try {
    names = await readdir(base);
  } catch {
    return removed;
  }
  const me = process.getuid?.();
  for (const name of names.sort()) {
    if (!name.startsWith(MAC_SCRATCH_PREFIX)) continue;
    const dir = path.join(base, name);
    try {
      const seen = await lstat(dir);
      if (!seen.isDirectory() || (me !== undefined && seen.uid !== me)) continue;
      /** @type {unknown} */
      let pid = null;
      try {
        pid = JSON.parse(await readFile(path.join(dir, OWNER_FILE), 'utf8')).pid;
      } catch {
        /* No owner was written, or not one that can be read. */
      }
      const abandoned =
        typeof pid === 'number' && Number.isInteger(pid) && pid > 0
          ? !probe.alive(pid)
          : now - seen.mtimeMs > OWNERLESS_AFTER_MS;
      if (!abandoned) continue;
      await rm(dir, { recursive: true, force: true });
      removed.push(name);
    } catch {
      /* Gone meanwhile, or not ours to remove: not this run's to settle. */
    }
  }
  return removed;
}

/**
 * Opens the place for one `macos_package` step.
 *
 * Nothing is made until a target asks (`forTarget`), so a step with nothing left
 * to sign takes no room. `close` must be called when the step ends; a process
 * that exits without reaching it removes the place on its way out.
 *
 * @param {object} options
 * @param {Record<string, string | undefined>} [options.env]
 * @param {string} options.runId
 * @param {string} options.cwd  the release checkout
 * @param {{append: (type: string, payload: object) => Promise<unknown>} | null} [options.journal]
 * @param {string} [options.stepId]
 * @param {Readonly<MacScratchProbe>} [options.probe]
 * @param {string} [options.platform]
 * @param {number} [options.waitMs]  how long a target waits for another one's room
 */
export function openMacScratch({
  env = {},
  runId,
  cwd,
  journal = null,
  stepId = 'macos_package',
  probe = machineProbe,
  platform = process.platform,
  waitMs = MAC_SCRATCH_WAIT_MS
}) {
  const wish = macScratchBase(env, platform);
  /** @type {string | null} */
  let dir = null;
  /** @type {Promise<{base: string | null, reason?: string}> | null} */
  let looked = null;
  /** @type {Promise<string> | null} */
  let made = null;
  /** The targets whose app lies here, and where. @type {Map<string, string>} */
  const places = new Map();
  /**
   * The targets here that have not come to their image yet: its room was asked
   * for when they started, and is not the next target's to take.
   * @type {Set<string>}
   */
  const awaitingImage = new Set();
  /**
   * The targets whose app lies here and will give its room back: when the image
   * is made (`freeApp`) or when the target is done (`release`). Only these are
   * worth waiting for.
   * @type {Set<string>}
   */
  const holding = new Set();
  let closed = false;
  /**
   * How many times room may have changed. A target that decides to wait notes
   * it before it asks the disk, so that a change while it asked or said so --
   * before it waits -- is not lost on it.
   */
  let changes = 0;
  /** Wakes whoever waits for room: some was given back, or will not be. */
  let wake = () => {};
  const roomChanged = () => {
    changes += 1;
    const waiting = wake;
    wake = () => {};
    waiting();
  };
  /**
   * Resolves when room may have changed since `seen`, or after `ms`, whichever is first.
   * @param {number} ms
   * @param {number} seen  `changes` as it was when the disk was asked
   * @returns {Promise<void>}
   */
  const nextChange = (ms, seen) =>
    seen !== changes
      ? Promise.resolve()
      : new Promise(done => {
          const timer = setTimeout(() => done(), ms);
          const before = wake;
          wake = () => {
            before();
            clearTimeout(timer);
            done();
          };
        });

  const tell = async (type, payload) => {
    if (journal) await journal.append(type, { stepId, ...payload }).catch(() => {});
  };
  const say = payload => tell('macos_scratch', payload);
  const removeOnExit = () => {
    if (!dir) return;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* The next run removes what this one could not. */
    }
  };

  /** Once per step: is there a base worth using, and is it clear of the dead. */
  const look = async () => {
    if (!wish.base) return wish;
    const base = wish.base;
    try {
      // A release cut on the internal disk gains nothing by moving within it.
      if (await probe.sameDisk(base, cwd)) return { base: null };
      const removed = await clearMacScratchLeftovers({ base, probe });
      if (removed.length && journal)
        await journal.append('macos_scratch_cleared', { stepId, removed }).catch(() => {});
      return { base };
    } catch (error) {
      return { base: null, reason: `${base} cannot be used: ${messageOf(error)}` };
    }
  };

  const make = async base => {
    const safeRun = String(runId).replace(/[^A-Za-z0-9._-]/gu, '_');
    // Made under a name nobody could have made first, and private to this user.
    const created = await mkdtemp(path.join(base, `${MAC_SCRATCH_PREFIX}${safeRun}-`));
    dir = created;
    process.once('exit', removeOnExit);
    await writeFile(
      path.join(created, OWNER_FILE),
      `${JSON.stringify({ pid: process.pid, runId, startedAt: new Date().toISOString() })}\n`
    );
    return created;
  };

  return {
    /**
     * The directory one target works in, or null for the release folder.
     *
     * Asked when the target starts, of the disk as it is then: what the other
     * target has already put there is no longer free, and what it was promised
     * for its image is not counted as free either. The room asked for is the
     * app's and the image's together (`MAC_SCRATCH_START_BYTES`).
     *
     * Short of that while another target's app lies here, it waits for that app
     * to give its room back (`macos_scratch_waiting`), up to `waitMs`, and asks
     * the disk again each time room may have changed. It stops waiting at once
     * when no target here will give any more back. The verdict says how long it
     * waited (`waitedMs`).
     *
     * @param {string} arch
     * @returns {Promise<string | null>}
     */
    async forTarget(arch) {
      const target = `macos-${arch}`;
      looked ??= look();
      const found = await looked;
      if (!found.base) {
        if (found.reason) await say({ target, where: 'release', reason: found.reason });
        return null;
      }
      try {
        awaitingImage.delete(arch);
        holding.delete(arch);
        /** @type {number | null} */
        let waitingSince = null;
        for (;;) {
          const seen = changes;
          if (closed) return null;
          const freeBytes = await probe.freeBytes(found.base);
          const neededBytes = MAC_SCRATCH_START_BYTES;
          const promisedBytes = awaitingImage.size * MAC_SCRATCH_IMAGE_BYTES;
          const waitedMs = waitingSince === null ? 0 : Date.now() - waitingSince;
          const facts = {
            freeBytes,
            neededBytes,
            ...(promisedBytes ? { promisedBytes } : {}),
            ...(waitingSince === null ? {} : { waitedMs })
          };
          const verdict = macScratchVerdict({ freeBytes, neededBytes, promisedBytes });
          if (verdict.use) {
            made ??= make(found.base);
            const place = path.join(await made, arch);
            await rm(place, { recursive: true, force: true });
            await mkdir(place);
            places.set(arch, place);
            awaitingImage.add(arch);
            holding.add(arch);
            await say({ target, where: 'internal', dir: place, ...facts });
            return place;
          }
          const holders = [...holding].map(other => `macos-${other}`);
          if (holders.length && waitedMs < waitMs) {
            if (waitingSince === null) {
              waitingSince = Date.now();
              await tell('macos_scratch_waiting', {
                target,
                for: holders,
                freeBytes,
                neededBytes,
                ...(promisedBytes ? { promisedBytes } : {}),
                limitMs: waitMs
              });
            }
            await nextChange(Math.max(0, waitMs - waitedMs), seen);
            continue;
          }
          const seconds = Math.round(waitedMs / 1000);
          const waited =
            waitingSince === null
              ? ''
              : holders.length
                ? `; waited ${seconds} s for ${holders.join(' and ')} to give its room back`
                : `; waited ${seconds} s, and no target here gives any more room back`;
          await say({ target, where: 'release', reason: `${verdict.reason}${waited}`, ...facts });
          return null;
        }
      } catch (error) {
        await say({
          target,
          where: 'release',
          reason: `the internal disk could not be used: ${messageOf(error)}`
        });
        return null;
      }
    },

    /**
     * The directory one target's disk image is made in, or null for the release
     * folder.
     *
     * It is the directory the target's app lies in, and only a target whose app
     * lies here is offered it: an image made on one disk from an app read off
     * the other gains little. Asked when the image is about to be made, of the
     * disk as it is then -- the app is already on it. The room was asked for
     * when the target started, so here the disk only has to be above the floor
     * (`MAC_SCRATCH_FLOOR_BYTES`); under it the image is made in the release
     * folder and the journal says why. Either way the promise is settled.
     *
     * @param {string} arch
     * @returns {Promise<string | null>}
     */
    async forImage(arch) {
      const place = places.get(arch);
      if (!place) return null;
      // Its promise is settled here, whatever the answer: a waiting target may count it now.
      if (awaitingImage.delete(arch)) roomChanged();
      const target = `macos-${arch}`;
      try {
        const freeBytes = await probe.freeBytes(path.dirname(path.dirname(place)));
        const neededBytes = MAC_SCRATCH_IMAGE_BYTES;
        const verdict = macScratchVerdict({
          freeBytes,
          neededBytes,
          spareBytes: MAC_SCRATCH_FLOOR_BYTES,
          what: 'the disk image'
        });
        if (!verdict.use) {
          await say({
            target,
            part: 'image',
            where: 'release',
            reason: verdict.reason,
            freeBytes,
            neededBytes
          });
          return null;
        }
        await say({ target, part: 'image', where: 'internal', dir: place, freeBytes, neededBytes });
        return place;
      } catch (error) {
        await say({
          target,
          part: 'image',
          where: 'release',
          reason: `the internal disk could not be used: ${messageOf(error)}`
        });
        return null;
      }
    },

    /**
     * Gives back the room of one target's app before the target is done: once
     * its image is made and only Apple is left to answer, nothing reads the app
     * again -- `package-dmg.sh` says so with its `notarize-dmg` part, after it
     * found the app's own ticket stapled. Only the app is removed, and only one
     * in the target's own place: the image may lie beside it. A target waiting
     * for room is woken. Says what was done (`macos_scratch_app`).
     *
     * @param {string} arch
     * @param {string} app  the app's path, in the target's place
     * @returns {Promise<boolean>} whether the app's room was given back
     */
    async freeApp(arch, app) {
      const place = places.get(arch);
      if (!place || !holding.has(arch) || path.dirname(app) !== place) return false;
      const target = `macos-${arch}`;
      try {
        await rm(app, { recursive: true, force: true });
        holding.delete(arch);
        const freeBytes = await probe
          .freeBytes(path.dirname(path.dirname(place)))
          .catch(() => undefined);
        await tell('macos_scratch_app', {
          target,
          released: true,
          ...(freeBytes === undefined ? {} : { freeBytes })
        });
        return true;
      } catch (error) {
        await tell('macos_scratch_app', {
          target,
          released: false,
          reason: `the app could not be removed: ${messageOf(error)}`
        });
        return false;
      } finally {
        roomChanged();
      }
    },

    /**
     * Says why one target's app was not given back early. It still is when the
     * target is done (`release`), and a target waiting for it goes on waiting.
     *
     * @param {string} arch
     * @param {string} reason
     */
    async keepApp(arch, reason) {
      if (!places.has(arch)) return;
      await tell('macos_scratch_app', { target: `macos-${arch}`, released: false, reason });
    },

    /**
     * One target is over, however it ended: it gives back no more room than it
     * has, so a target waiting for it waits no longer.
     * @param {string} arch
     */
    settle(arch) {
      const held = holding.delete(arch);
      const promised = awaitingImage.delete(arch);
      if (held || promised) roomChanged();
    },

    /**
     * Gives back one target's room as soon as nothing reads its app any more.
     * @param {string} arch
     */
    async release(arch) {
      places.delete(arch);
      awaitingImage.delete(arch);
      holding.delete(arch);
      if (dir) await rm(path.join(dir, arch), { recursive: true, force: true }).catch(() => {});
      roomChanged();
    },

    /** Removes the place. Safe to call when none was made, and twice. */
    async close() {
      closed = true;
      roomChanged();
      if (made) await made.catch(() => {});
      if (!dir) return;
      const gone = dir;
      await rm(gone, { recursive: true, force: true }).catch(() => {});
      process.removeListener('exit', removeOnExit);
      places.clear();
      dir = null;
      made = null;
    }
  };
}
