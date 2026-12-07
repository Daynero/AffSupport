import { readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Does this release ship the native macOS updater -- decided at start, once.
 *
 * 1.8.1 shipped it with its qualification deferred to promote, because that was
 * what release-runner.env said. Promote then asked for a record of 31 scenarios,
 * about eight hours of work nobody had planned, and production went out by hand:
 * stable.json rewritten without `nativeUpdates`, uploaded with wrangler, adopted
 * after. The updater has to be a decision the release makes when it starts, not
 * a surprise at its end:
 *
 *   1. `SOTY_NATIVE_UPDATES=disabled` -- the owner switched it off: off.
 *   2. A valid qualification record for this exact source exists (the env's
 *      `SOTY_NATIVE_UPDATE_QUALIFICATION`, or a file in the runner's
 *      `native-update-qualification/`): on, with that record; promote passes.
 *   3. The intent plans the qualification (`nativeUpdates: 'qualify'`): on for
 *      next, deferred to promote, said at start as attention.
 *   4. Otherwise: off. A deferral in release-runner.env alone no longer turns
 *      it on -- that default is what stopped 1.8.1.
 *
 * Off means `SOTY_NATIVE_UPDATES=disabled` for every step: package-mac.sh signs
 * no update descriptor, stable.json advertises none, and promote has nothing to
 * ask for. The updater stays compiled in and switched off, as in 1.5.7-1.6.3.
 *
 * The decision is frozen in `<runDir>/native-updates.json` at the first start;
 * a resume reads it back, so a record that appears halfway through cannot give
 * one run two manifests.
 */

export const NATIVE_UPDATES_FILE = 'native-updates.json';
const DEFERRED = 'qualification-deferred-until-promote';

/** Where qualification records are looked for, besides the env. */
export function qualificationDirectories(runnerRoot) {
  return [path.join(runnerRoot, 'native-update-qualification'), runnerRoot];
}

/**
 * @param {string[]} directories
 * @param {string} sourceSha
 * @param {(file: string, sha: string) => Promise<unknown>} read
 */
export async function findQualificationRecord(directories, sourceSha, read) {
  for (const directory of directories) {
    let names;
    try {
      names = readdirSync(directory).filter(name => /qualification.*\.json$/u.test(name));
    } catch {
      continue;
    }
    for (const name of names.sort()) {
      const file = path.join(directory, name);
      try {
        await read(file, sourceSha);
        return file;
      } catch {
        // Another source's record, or not a record.
      }
    }
  }
  return null;
}

/**
 * @param {{
 *   intent: {sourceSha: string, nativeUpdates?: 'qualify' | 'off'},
 *   env?: NodeJS.ProcessEnv,
 *   directories: string[],
 *   read?: ((file: string, sha: string) => Promise<unknown>) | null
 * }} options
 * @returns {Promise<{policy: 'enabled' | 'deferred' | 'disabled', record: string | null, reason: string}>}
 */
export async function resolveNativeUpdates({ intent, env = process.env, directories, read = null }) {
  if (env.SOTY_NATIVE_UPDATES === 'disabled') return { policy: 'disabled', record: null, reason: 'owner-disabled' };
  if (env.SOTY_MACOS_TRUST_POLICY === 'adhoc-pre-048')
    return { policy: 'disabled', record: null, reason: 'no-developer-id' };
  const reader = read ?? (await import('../native-update-qualification.mjs')).readNativeUpdateQualification;
  const named = env.SOTY_NATIVE_UPDATE_QUALIFICATION;
  if (named) {
    try {
      await reader(named, intent.sourceSha);
      return { policy: 'enabled', record: path.resolve(named), reason: 'record' };
    } catch {
      // A named record for another source falls through to the search.
    }
  }
  const found = await findQualificationRecord(directories, intent.sourceSha, reader);
  if (found) return { policy: 'enabled', record: found, reason: 'record' };
  if (intent.nativeUpdates === 'qualify') return { policy: 'deferred', record: null, reason: 'intent-qualify' };
  return { policy: 'disabled', record: null, reason: 'not-planned' };
}

/**
 * A run started before decisions were frozen: what its env said, kept as is.
 * Its packages may already carry an update descriptor; deciding afresh on a
 * resume could give one run two answers.
 *
 * @param {NodeJS.ProcessEnv} env
 */
export function legacyNativeUpdates(env = process.env) {
  if (env.SOTY_NATIVE_UPDATES === 'disabled' || env.SOTY_MACOS_TRUST_POLICY === 'adhoc-pre-048')
    return { policy: 'disabled', record: null, reason: 'legacy-env' };
  if (env.SOTY_NATIVE_UPDATES === DEFERRED) return { policy: 'deferred', record: null, reason: 'legacy-env' };
  return {
    policy: 'enabled',
    record: env.SOTY_NATIVE_UPDATE_QUALIFICATION ? path.resolve(env.SOTY_NATIVE_UPDATE_QUALIFICATION) : null,
    reason: 'legacy-env'
  };
}

/**
 * The step adapter lays these tracked files over the worker's env, so a
 * native-updates variable in one would beat the frozen decision unseen.
 */
export const ENV_OVERLAYS = Object.freeze(['config/production.env', 'apps/web/.env.production']);

/** @param {string} cwd @returns {string[]} overlay files that set a native-updates variable */
export function overlaysSettingNativeUpdates(cwd) {
  return ENV_OVERLAYS.filter(relative => {
    try {
      return /^\s*(?:export\s+)?SOTY_NATIVE_UPDATE(?:S|_QUALIFICATION)\s*=/mu.test(
        readFileSync(path.join(cwd, relative), 'utf8')
      );
    } catch {
      return false;
    }
  });
}

/** The env every step of the run sees for this decision. */
export function nativeUpdatesEnvironment(decision) {
  if (decision.policy === 'enabled')
    return { SOTY_NATIVE_UPDATES: '', SOTY_NATIVE_UPDATE_QUALIFICATION: decision.record ?? '' };
  if (decision.policy === 'deferred')
    return { SOTY_NATIVE_UPDATES: DEFERRED, SOTY_NATIVE_UPDATE_QUALIFICATION: '' };
  return { SOTY_NATIVE_UPDATES: 'disabled', SOTY_NATIVE_UPDATE_QUALIFICATION: '' };
}

/** Applies a decision to an env object in place; empty values are removed. */
export function applyNativeUpdates(env, decision) {
  for (const [key, value] of Object.entries(nativeUpdatesEnvironment(decision))) {
    if (value === '') delete env[key];
    else env[key] = value;
  }
  return env;
}

export function readFrozenNativeUpdates(runDirectory) {
  try {
    const value = JSON.parse(readFileSync(path.join(runDirectory, NATIVE_UPDATES_FILE), 'utf8'));
    return ['enabled', 'deferred', 'disabled'].includes(value?.policy) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Writes the decision unless one is frozen already; returns the one in force.
 *
 * @param {string} runDirectory
 * @param {{policy: string, record: string | null, reason: string}} decision
 * @param {{sourceSha?: string, now?: Date}} [options]
 */
export function freezeNativeUpdates(runDirectory, decision, { sourceSha, now = new Date() } = {}) {
  const frozen = readFrozenNativeUpdates(runDirectory);
  if (frozen) return frozen;
  const value = { schemaVersion: 1, sourceSha, ...decision, decidedAt: now.toISOString() };
  const target = path.join(runDirectory, NATIVE_UPDATES_FILE);
  const temporary = `${target}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  renameSync(temporary, target);
  return value;
}

/**
 * The start-of-run sentence: one of three, so nobody learns it at promote.
 *
 * @returns {{id: string, ok: true, severity: 'info' | 'warning', attention?: true, message: string, fix: string | null, detail: object}}
 */
export function nativeUpdatesCheck(decision, { sourceSha }) {
  const short = sourceSha.slice(0, 8);
  const detail = { policy: decision.policy, reason: decision.reason, record: decision.record };
  if (decision.policy === 'enabled')
    return {
      id: 'native-updates',
      ok: true,
      severity: 'info',
      message: `Реліз піде з автооновленням macOS: запис кваліфікації для ${short} є.`,
      // promote looks in native-update-qualification/ beside the channel by itself.
      fix:
        decision.record && path.basename(path.dirname(decision.record)) === 'native-update-qualification'
          ? null
          : `Для promote: --native-update-qualification=${decision.record}, або поклади запис у native-update-qualification/ раннера — тоді promote знайде його сам.`,
      detail
    };
  if (decision.policy === 'deferred')
    return {
      id: 'native-updates',
      ok: true,
      severity: 'warning',
      attention: true,
      message: `Реліз піде на next з автооновленням macOS, але promote вимагатиме запис кваліфікації (31 сценарій, ≈8 год) для ${short}.`,
      fix: `Після next прожени кваліфікацію й поклади запис у native-update-qualification/ раннера, або перезапусти без "nativeUpdates": "qualify" — тоді реліз піде без автооновлення.`,
      detail
    };
  const why = {
    'legacy-env': 'так вирішив env запуску, розпочатого раніше',
    'owner-disabled': 'SOTY_NATIVE_UPDATES=disabled',
    'no-developer-id': 'немає Developer ID',
    'not-planned': 'кваліфікацію не заплановано'
  }[decision.reason];
  return {
    id: 'native-updates',
    ok: true,
    severity: 'info',
    message: `Реліз піде без автооновлення macOS (${why ?? decision.reason}): promote нічого не вимагатиме.`,
    fix:
      decision.reason === 'not-planned'
        ? 'Щоб увімкнути: "nativeUpdates": "qualify" в intent, або поклади запис кваліфікації для цього коміту в native-update-qualification/ раннера.'
        : null,
    detail
  };
}
