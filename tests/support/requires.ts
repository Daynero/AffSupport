import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { describe, it } from 'vitest';

const run = promisify(execFile);

/**
 * Skips that say why, and that a machine can count.
 *
 * Fourteen sites across five files did `if (!available) return;` inside a test body. That
 * reports as **passed**, not skipped — so a runner without FFmpeg produced a green tick
 * for tests that checked nothing. The constitution has named this an anti-pattern since
 * ratification and it survived anyway, because nothing enforced it.
 *
 * Two design points, both load-bearing:
 *
 * 1. **The probe runs at collection time**, via top-level await in the importing module.
 *    At every one of those fourteen sites the availability flag was assigned inside a
 *    `beforeAll`, so a collection-time `skipIf` would have read `false` and skipped
 *    everything. The probe has to have already run before the suite is declared.
 *
 * 2. **The reason is encoded in the suite title** as `[needs: ffmpeg,ffprobe]`. That makes
 *    it visible in the runner's JSON report with no ledger file, no global state and no
 *    reporter plugin — so the verification command can histogram skip reasons, and can
 *    fail on any skipped test whose name carries no marker. An unexplained skip becomes a
 *    failure rather than a silent gap.
 *
 * Set `SOTY_REQUIRE_ALL=1` (the release form does) to make a missing requirement **throw**
 * instead of skip, naming what is absent. Otherwise a release runner that quietly lost its
 * toolchain reports zero skips because nothing ran, which looks identical to success.
 */

export interface Requirement {
  /** What is missing, for the title marker and the failure message. */
  readonly names: readonly string[];
  /** True when at least one named dependency could not be found. */
  readonly missing: boolean;
}

const requireAll = process.env.SOTY_REQUIRE_ALL === '1';

function enforce(requirement: Requirement): Requirement {
  if (requirement.missing && requireAll) {
    throw new Error(
      `SOTY_REQUIRE_ALL is set but a required dependency is absent: ${requirement.names.join(', ')}. ` +
        'On the release runner every dependency must be present; a skip here would report ' +
        'as zero skipped tests and be indistinguishable from a clean run.'
    );
  }
  return requirement;
}

/** True when every named executable answers `--version` (or `-version`). */
export async function requireBinaries(...names: string[]): Promise<Requirement> {
  const checks = await Promise.all(
    names.map(async name => {
      for (const flag of ['--version', '-version']) {
        try {
          await run(name, [flag]);
          return true;
        } catch {
          // Try the other flag before concluding the binary is absent — FFmpeg answers
          // `-version`, most other tools answer `--version`.
        }
      }
      return false;
    })
  );
  return enforce({ names, missing: checks.some(found => !found) });
}

/** True when every named path exists. Use for build outputs and downloaded models. */
export function requirePath(...paths: string[]): Requirement {
  return enforce({ names: paths, missing: paths.some(candidate => !existsSync(candidate)) });
}

/** True when the current platform is one of those named. */
export function requirePlatform(...platforms: NodeJS.Platform[]): Requirement {
  return enforce({
    names: platforms.map(platform => `platform:${platform}`),
    missing: !platforms.includes(process.platform)
  });
}

/**
 * True when an environment variable is set to `1`.
 *
 * For suites whose cost is the machine rather than a missing binary: a
 * sustained-load measurement has to hold every core busy for its whole window,
 * which is fine on a release runner and is not fine in an inner loop on a
 * laptop. Off by default, visible as a skip with a reason, and counted like any
 * other — so it cannot quietly become a suite nobody runs anywhere.
 */
export function requireEnvFlag(name: string): Requirement {
  return enforce({ names: [`env:${name}`], missing: process.env[name] !== '1' });
}

/**
 * True when the transcription model is present on this machine.
 *
 * The model is several gigabytes. Downloading it inside automation to satisfy a
 * fidelity assertion would trade a named, visible skip for a multi-gigabyte
 * download on every runner — so the cases that need it say so and skip, and the
 * release form (SOTY_REQUIRE_ALL) turns that skip into a failure that names the
 * model, on the one runner where it must be present.
 */
export function requireTranscriptionModel(): Requirement {
  const configured = process.env.WHISPER_MODEL_PATH;
  return enforce({
    names: ['whisper-model'],
    missing: !configured || !existsSync(configured)
  });
}

/**
 * True when Chromium can start inside its own sandbox.
 *
 * Some Linux runners forbid the user namespaces it is built from. Only that refusal
 * counts as missing: a browser that fails to start for another reason leaves the test
 * to run and to fail, so a real breakage does not turn into a skip.
 */
export async function requireChromiumSandbox(): Promise<Requirement> {
  const { chromium } = await import('playwright-core');
  let missing = !existsSync(chromium.executablePath());
  if (!missing && process.platform === 'linux') {
    try {
      await (await chromium.launch({ chromiumSandbox: true })).close();
    } catch (error) {
      missing = /sandbox/iu.test(String(error));
    }
  }
  return enforce({ names: ['chromium-sandbox'], missing });
}

/** Combines requirements so one suite can state everything it needs. */
export function allOf(...requirements: Requirement[]): Requirement {
  return {
    names: requirements.flatMap(requirement => requirement.names),
    missing: requirements.some(requirement => requirement.missing)
  };
}

/**
 * Declares a suite that skips — visibly, with a reason — when its requirement is absent.
 *
 * The `[needs: ...]` marker is not decoration. The verification command reads it back out
 * of the runner's report; a skipped test without one fails the run.
 */
export function describeRequiring(requirement: Requirement, title: string, body: () => void): void {
  const marked = `${title} [needs: ${requirement.names.join(',')}]`;
  if (requirement.missing) {
    describe.skip(marked, body);
    return;
  }
  describe(marked, body);
}

/**
 * One test that skips when its requirement is absent, marked the same way.
 *
 * `describeRequiring` is the right tool when a whole suite needs something. It is
 * the wrong one when a single case in an otherwise portable suite does — wrapping
 * the suite would skip the seven cases that do run, and trading real coverage for
 * a tidier diff is how a platform quietly stops being tested.
 *
 * The marker goes in the test's own title; the aggregator reads
 * `ancestorTitles + title`, so it counts either way.
 */
export function itRequiring(
  requirement: Requirement,
  title: string,
  body: () => void | Promise<void>,
  timeout?: number
): void {
  const marked = `${title} [needs: ${requirement.names.join(',')}]`;
  if (requirement.missing) {
    it.skip(marked, body, timeout);
    return;
  }
  it(marked, body, timeout);
}

/** A requirement-aware describe with Vitest's two-argument call shape. */
export function describeWithRequirement(
  requirement: Requirement
): (title: string, body: () => void) => void {
  return (title, body) => describeRequiring(requirement, title, body);
}
