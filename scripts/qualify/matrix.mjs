/**
 * The native-update qualification matrix: every run, as data.
 *
 * Through 1.7.x this table was a zsh script on one Mac's external disk. It ran
 * the runs one after another because one Mac has one beta port, and a
 * qualification took a working day. As data the same runs can be handed to
 * several machines at once: each run says what it `needs`, and a place that
 * cannot give a need simply does not take that run.
 *
 * Fixture builds are named by role, never by path:
 *   A        the installed build (arm64 or x64, per `arch`)
 *   B, C     later builds of the same source, offered as updates
 *   XB       the x64 B, offered where an arm64 host must refuse it
 *   FORGED   B's bundle re-signed ad hoc, with a valid EdDSA signature
 *
 * Step strings are the capture tool's own grammar
 * (scripts/lib/native-update-capture.mjs); `{media}`, `{faults}` and `{movies}`
 * are filled in by the runner, so no path of one machine lives here.
 */
import { CLAIM_TRACE } from './claimed-work.mjs';
import { CASE_RUNS } from './verdicts.mjs';

/**
 * What a place must have for a run:
 *   sign-in        the local beta account (the beta backend on this machine) -- the page witness
 *   backend        team routes of the beta backend
 *   entitlement    the beta entitlement key of these fixture builds
 *   os-dialog      a desktop session whose authorization prompt can be answered
 *   whisper-model  the transcription model on disk
 *   apple-events   permission to ask an application to quit
 *   claim-space    the qualification space on the beta backend: an R2 space of the beta's
 *                  new-user account with two catalogs (scripts/qualify/claimed-work.mjs)
 *   intel          an Intel processor
 */
export const NEEDS = Object.freeze([
  'sign-in',
  'backend',
  'entitlement',
  'os-dialog',
  'whisper-model',
  'apple-events',
  'claim-space',
  'intel'
]);

/** After a refused or failed attempt new work must be admitted again: one small upload. */
// «Work resumes» is asked by giving the app new work after the attempt. New work needs an
// entitlement, and each run presents its own: on the first stand these runs passed only
// because an earlier run had left the app entitled, which a fresh hosted Mac showed at once.
//
// The rule reads the one upload, sent the instant the attempt is seen to have ended: it has
// to be admitted then, not a moment later. The entitlement asked for again after the wait
// is no part of the rule -- it is there for whoever reads a run that failed, and tells a
// hold that was lifted late from one that was never lifted (08.12.2026: an upload 25 ms
// after «failed» was refused, and only another run could say that work did come back).
const RESUMES = [
  'failed:entitle',
  'failed:upload=/api/files/upload@{media}/late-input.mp4',
  'failed:wait=2000',
  'failed:entitle'
];
const RESUMES_UPDATED = [
  'native_ready:entitle',
  'native_ready:upload=/api/files/upload@{media}/late-input.mp4',
  'native_ready:wait=2000',
  'native_ready:entitle'
];
const CHECK_IDLE = ['idle:wait=3000', 'idle:check'];
const START_ENCODE = [
  'prepared:entitle',
  'prepared:upload=/api/files/upload@{media}/compress-input.mp4',
  'prepared:wait=4000',
  'prepared:queue-start-all'
];

/** @type {ReadonlyArray<Readonly<Record<string, any>>>} */
export const MATRIX = Object.freeze(
  [
    {
      case: 'ui-visible',
      run: 'r1-a-to-b',
      descriptors: ['B'],
      steps: ['prepared:run={faults}/wait-ui.mjs', 'prepared:accept'],
      until: 'ui_visible',
      settleMs: 2000,
      timeoutMs: 175_000,
      ui: true,
      needs: ['sign-in']
    },
    {
      case: 'successive-a-b-c',
      run: 'r1-a-b-ack-then-c-offered',
      descriptors: ['B', 'C'],
      select: true,
      steps: [
        'prepared:run={faults}/wait-ui.mjs',
        'prepared:accept',
        'native_ready:run={faults}/select-c.mjs'
      ],
      until: 'prepared',
      settleMs: 1000,
      timeoutMs: 175_000,
      ui: true,
      needs: ['sign-in']
    },
    {
      case: 'successive-a-b-c',
      run: 'r2-b-to-c',
      continues: true,
      descriptors: ['C'],
      steps: ['prepared:accept'],
      until: 'native_ready',
      settleMs: 2000,
      timeoutMs: 175_000,
      needs: ['sign-in']
    },
    {
      case: 'native-ready-no-browser',
      run: 'r1-no-browser',
      descriptors: ['B'],
      steps: ['prepared:accept'],
      until: 'native_ready',
      settleMs: 30_000,
      timeoutMs: 175_000,
      // Its second half needs the page; the two must be on one machine.
      needs: ['sign-in']
    },
    {
      case: 'native-ready-no-browser',
      run: 'r2-browser-later',
      continues: true,
      descriptors: ['B'],
      steps: [],
      until: 'ui_visible',
      settleMs: 2000,
      timeoutMs: 170_000,
      ui: true,
      needs: ['sign-in']
    },
    {
      case: 'tampered-manifest',
      run: 'r1-bad-signature',
      descriptors: ['B'],
      fault: 'manifest-signature',
      steps: CHECK_IDLE,
      until: 'idle',
      settleMs: 6000,
      timeoutMs: 90_000
    },
    {
      case: 'tampered-archive',
      run: 'r1-predownload',
      descriptors: ['B'],
      fault: 'archive-digest',
      steps: [],
      until: 'failed',
      settleMs: 4000,
      timeoutMs: 120_000
    },
    {
      case: 'tampered-archive',
      run: 'r2-sparkle-download',
      descriptors: ['B'],
      fault: 'archive-digest-after=1',
      steps: ['prepared:accept', ...RESUMES],
      until: 'failed',
      settleMs: 2000,
      timeoutMs: 170_000
    },
    {
      case: 'wrong-target',
      run: 'r1-x64-under-arm64-key',
      descriptors: ['XB'],
      fault: 'target=macos-arm64',
      steps: CHECK_IDLE,
      until: 'idle',
      settleMs: 4000,
      timeoutMs: 90_000
    },
    {
      case: 'wrong-target',
      run: 'r2-only-x64',
      descriptors: ['XB'],
      fault: 'target=macos-x64',
      steps: CHECK_IDLE,
      until: 'idle',
      settleMs: 4000,
      timeoutMs: 90_000
    },
    {
      case: 'wrong-publisher',
      run: 'r1-other-team',
      descriptors: ['B'],
      fault: 'publisher=ZZZZZZZZZZ',
      steps: CHECK_IDLE,
      until: 'idle',
      settleMs: 4000,
      timeoutMs: 90_000
    },
    {
      case: 'wrong-publisher',
      run: 'r2-adhoc-valid-eddsa',
      descriptors: ['FORGED'],
      steps: RESUMES,
      until: 'failed',
      settleMs: 1000,
      timeoutMs: 170_000
    },
    {
      case: 'stale-consent',
      run: 'r1-stale-and-changed',
      descriptors: ['B', 'C'],
      select: true,
      steps: [
        'prepared:accept-stale',
        ...START_ENCODE,
        'prepared:wait=3000',
        'prepared:accept',
        'draining:run={faults}/select-c.mjs'
      ],
      until: 'failed',
      settleMs: 2000,
      timeoutMs: 175_000,
      needs: ['entitlement']
    },
    {
      case: 'lost-accept-reply',
      run: 'r1-dropped-same-key',
      descriptors: ['B'],
      steps: ['prepared:accept-lost-reply'],
      until: 'native_ready',
      settleMs: 2000,
      timeoutMs: 170_000
    },
    {
      case: 'preconsent-quit',
      run: 'r1-quit',
      descriptors: ['B'],
      steps: ['prepared:wait=2000', 'prepared:quit', '*:relaunch', 'prepared:wait=12000'],
      until: 'prepared',
      settleMs: 2000,
      timeoutMs: 170_000,
      needs: ['apple-events']
    },
    {
      case: 'preconsent-crash',
      run: 'r1-sigkill',
      descriptors: ['B'],
      steps: ['prepared:wait=2000', 'prepared:kill', '*:relaunch', 'prepared:wait=12000'],
      until: 'prepared',
      settleMs: 2000,
      timeoutMs: 170_000
    },
    {
      case: 'active-compressor',
      run: 'r1-encode',
      descriptors: ['B'],
      steps: [
        ...START_ENCODE,
        'prepared:wait=4000',
        'prepared:get=/api/queue',
        'prepared:accept',
        'draining:upload=/api/files/upload@{media}/late-input.mp4',
        'draining:wait=2000',
        'draining:get=/api/queue',
        'drained:get=/api/queue',
        'native_ready:wait=3000',
        'native_ready:get=/api/queue'
      ],
      until: 'native_ready',
      settleMs: 1000,
      timeoutMs: 175_000,
      needs: ['entitlement']
    },
    {
      case: 'active-transcription',
      run: 'r1-transcribe',
      descriptors: ['B'],
      steps: [
        'prepared:entitle',
        'prepared:upload=/api/transcription/files/upload@{media}/speech-input.m4a',
        'prepared:wait=3000',
        'prepared:transcription-start-all',
        'prepared:wait=5000',
        'prepared:get=/api/transcription/state',
        'prepared:accept',
        'draining:wait=5000',
        'draining:get=/api/transcription/state',
        'drained:get=/api/transcription/state',
        'native_ready:wait=3000',
        'native_ready:get=/api/transcription/state'
      ],
      until: 'native_ready',
      settleMs: 1000,
      timeoutMs: 178_000,
      needs: ['entitlement', 'whisper-model']
    },
    {
      case: 'active-stitcher',
      run: 'r1-unstitch',
      descriptors: ['B'],
      prepare: 'stitch-input',
      steps: [
        'prepared:entitle',
        'prepared:drop=/api/stitcher/dropped@{movies}/stitch-input.mp4',
        'prepared:stitch-start=unstitch',
        'prepared:get=/api/stitcher',
        'prepared:accept',
        'draining:get=/api/stitcher',
        'drained:get=/api/stitcher',
        'native_ready:wait=3000',
        'native_ready:get=/api/stitcher'
      ],
      until: 'native_ready',
      settleMs: 1000,
      timeoutMs: 170_000,
      needs: ['entitlement']
    },
    {
      case: 'active-landing',
      run: 'r1-optimise',
      descriptors: ['B'],
      steps: [
        'prepared:entitle',
        'prepared:upload=/api/landing/upload/zip@{media}/landing-input.zip',
        'prepared:wait=12000',
        'prepared:post=/api/landing/start@{media}/empty.json',
        'prepared:wait=2500',
        'prepared:accept',
        'draining:wait=15000',
        'draining:get=/api/landing/state',
        'draining:wait=15000',
        'draining:get=/api/landing/state',
        'drained:get=/api/landing/state'
      ],
      until: 'native_ready',
      settleMs: 1000,
      timeoutMs: 175_000,
      needs: ['entitlement']
    },
    {
      case: 'active-transfer',
      run: 'r1-upload-in-flight',
      descriptors: ['B'],
      steps: [
        'prepared:entitle',
        'prepared:upload=/api/files/upload@{media}/transfer-input.mp4@2500000',
        'prepared:wait=6000',
        'prepared:accept',
        'draining:wait=5000',
        'draining:get=/api/queue',
        'native_ready:wait=3000',
        'native_ready:get=/api/queue'
      ],
      until: 'native_ready',
      settleMs: 1000,
      timeoutMs: 175_000,
      needs: ['entitlement']
    },
    {
      case: 'waiting-attach',
      run: 'r1-awaiting-binding',
      descriptors: ['B'],
      steps: [
        'prepared:entitle',
        'prepared:get=/api/team/catalog-video/foreground/capabilities',
        'prepared:post=/api/team/catalog-video/foreground/prepare@{media}/foreground-binding.json',
        'prepared:wait=7000',
        'prepared:accept',
        'native_ready:wait=4000',
        'native_ready:post=/api/team/catalog-video/foreground/prepare@{media}/foreground-binding.json',
        'native_ready:wait=4000'
      ],
      until: 'native_ready',
      settleMs: 1000,
      timeoutMs: 175_000,
      needs: ['entitlement', 'backend']
    },
    {
      case: 'recovery-claim',
      run: 'r1-claimed-work',
      descriptors: ['B'],
      // The work is a real space's: its witness signs in as a member and asks for it, and
      // the steps here only wait and consent. No entitlement step -- one signed for a
      // made-up subject reads to the agent as another person, and it lets the space's
      // work go. The page is signed in, so the run ends where a person sees the update.
      steps: [
        'prepared:run={faults}/wait-claimed-work.mjs',
        'prepared:accept',
        'native_ready:run={faults}/wait-claimed-again.mjs'
      ],
      until: 'ui_visible',
      settleMs: 1000,
      timeoutMs: 900_000,
      ui: 'claimed-work',
      prepare: 'fresh-worker',
      collect: [CLAIM_TRACE],
      needs: ['sign-in', 'backend', 'claim-space']
    },
    {
      case: 'preflight-race',
      run: 'r1-upload-then-accept',
      descriptors: ['B'],
      steps: [
        'prepared:entitle',
        'prepared:upload=/api/files/upload@{media}/compress-input.mp4@40000000',
        'prepared:accept',
        'native_ready:wait=2500',
        'native_ready:get=/api/queue'
      ],
      until: 'native_ready',
      settleMs: 1000,
      timeoutMs: 170_000,
      needs: ['entitlement']
    },
    {
      case: 'preflight-race',
      run: 'r2-accept-then-upload',
      descriptors: ['B'],
      steps: [
        'prepared:entitle',
        'prepared:accept',
        '*:upload=/api/files/upload@{media}/compress-input.mp4'
      ],
      until: 'native_ready',
      settleMs: 1000,
      timeoutMs: 170_000,
      needs: ['entitlement']
    },
    {
      case: 'defer-before-commit',
      run: 'r1-defer-then-accept',
      descriptors: ['B'],
      steps: [
        ...START_ENCODE,
        'prepared:wait=3000',
        'prepared:accept',
        'draining:wait=2000',
        'draining:defer',
        'deferred:upload=/api/files/upload@{media}/late-input.mp4',
        'deferred:wait=2500',
        'deferred:get=/api/queue',
        'deferred:wait=20000',
        'deferred:get=/api/queue',
        'deferred:accept',
        'native_ready:get=/api/queue'
      ],
      until: 'native_ready',
      settleMs: 1000,
      timeoutMs: 178_000,
      needs: ['entitlement']
    },
    {
      case: 'flush-failure',
      run: 'r1-state-dir-read-only',
      descriptors: ['B'],
      steps: [
        'prepared:run={faults}/support-ro.mjs',
        'prepared:accept',
        'failed:wait=2000',
        'failed:run={faults}/support-rw.mjs',
        ...RESUMES
      ],
      until: 'failed',
      settleMs: 1000,
      timeoutMs: 120_000
    },
    {
      case: 'disk-full',
      run: 'r1-below-free-bound',
      descriptors: ['B'],
      // The update directory is put on a volume too small for the candidate before launch.
      prepare: 'small-volume',
      steps: ['failed:wait=2000', 'failed:get=/api/app-update'],
      until: 'failed',
      settleMs: 2000,
      timeoutMs: 90_000
    },
    {
      case: 'os-refusal',
      run: 'r1-cancel-prompt',
      descriptors: ['B'],
      steps: [
        'prepared:run={faults}/bundle-immutable.mjs',
        'prepared:run={faults}/refuse-os-dialog.mjs',
        'prepared:accept',
        'failed:wait=17000',
        'failed:run={faults}/bundle-mutable.mjs',
        ...RESUMES
      ],
      until: 'failed',
      settleMs: 1000,
      timeoutMs: 175_000,
      collect: ['os-dialog-trace.ndjson'],
      needs: ['os-dialog']
    },
    {
      case: 'crash-after-commit',
      run: 'r1-sigkill',
      descriptors: ['B'],
      steps: [
        'prepared:accept',
        'install_committed:kill',
        '*:wait=10000',
        '*:run={faults}/bundle-verify.mjs',
        '*:relaunch',
        'failed:wait=2000',
        ...RESUMES
      ],
      until: 'failed',
      settleMs: 1000,
      timeoutMs: 150_000
    },
    {
      case: 'crash-during-replacement',
      run: 'r1-kill-installer',
      descriptors: ['B'],
      steps: [
        'prepared:run={faults}/kill-installer-when-ready.mjs',
        'prepared:accept',
        'failed:wait=6000',
        'failed:run={faults}/bundle-verify.mjs',
        ...RESUMES
      ],
      until: 'failed',
      settleMs: 1000,
      timeoutMs: 150_000,
      collect: ['kill-installer-ready.ndjson']
    },
    {
      case: 'target-readiness-failure',
      run: 'r1-frozen-target',
      descriptors: ['B'],
      steps: [
        'prepared:accept',
        'install_committed:freeze-new-agent',
        'recovering:thaw-agent',
        'native_ready:wait=2000',
        ...RESUMES_UPDATED
      ],
      until: 'native_ready',
      settleMs: 1000,
      timeoutMs: 300_000
    },
    {
      case: 'old-runtime-on-port',
      run: 'r1-stub-on-port',
      descriptors: ['B'],
      steps: [
        'prepared:accept',
        'install_committed:run={faults}/occupy-port.mjs',
        'target_started:wait=150000',
        '*:run={faults}/stop-stub.mjs',
        '*:wait=30000'
      ],
      until: 'none',
      settleMs: 3000,
      timeoutMs: 280_000,
      collect: ['old-runtime-stub.ndjson']
    },
    {
      case: 'old-runtime-on-port',
      run: 'r2-reopen',
      continues: true,
      descriptors: ['B'],
      steps: RESUMES_UPDATED,
      until: 'native_ready',
      settleMs: 1000,
      timeoutMs: 90_000
    },
    {
      case: 'helper-budget-20',
      run: 'r1-limit-20',
      descriptors: ['B'],
      // The power limit is a tool route: it answers only an entitled app.
      steps: [
        'prepared:entitle',
        'prepared:power=20',
        'prepared:sample-helpers',
        'prepared:accept',
        'native_ready:power=100'
      ],
      until: 'native_ready',
      settleMs: 1000,
      timeoutMs: 178_000
    },
    {
      case: 'helper-budget-100',
      run: 'r1-limit-100',
      descriptors: ['B'],
      steps: [
        'prepared:entitle',
        'prepared:power=100',
        'prepared:sample-helpers',
        'prepared:accept'
      ],
      until: 'native_ready',
      settleMs: 1000,
      timeoutMs: 170_000
    }
  ].map(run =>
    Object.freeze({
      arch: 'arm64',
      collect: [],
      ...run,
      // A run that presents an entitlement needs one, written beside it or not.
      needs: [
        ...new Set([
          ...(run.needs ?? []),
          ...(run.steps.some(step => step.endsWith(':entitle')) ? ['entitlement'] : [])
        ])
      ]
    })
  )
);

/**
 * The x64 build updating itself on a real Intel processor. Not one of the
 * thirty-one cases: it is what lets a record say `intelEvidence: native`
 * instead of resting on static inspection.
 */
export const INTEL_RUN = Object.freeze({
  case: '_intel',
  run: 'r1-x64-a-to-b',
  arch: 'x64',
  scenario: 'successive-a-b-c',
  descriptors: ['XB'],
  // The entitlement is presented to the updated build: «work resumes» is asked of B, and
  // a hosted Mac has no signed-in page to have entitled it.
  steps: ['prepared:accept', ...RESUMES_UPDATED],
  until: 'native_ready',
  settleMs: 1000,
  timeoutMs: 240_000,
  collect: [],
  needs: ['intel', 'entitlement']
});

export const LATENCY_SAMPLES = 20;

/** Controlled A→B samples: each from a fresh install, the page signed in before consent. */
export function latencyRuns(count = LATENCY_SAMPLES) {
  return Array.from({ length: count }, (_, index) =>
    Object.freeze({
      case: 'latency',
      run: `s${String(index + 1).padStart(2, '0')}`,
      arch: 'arm64',
      scenario: 'ui-visible',
      descriptors: ['B'],
      steps: ['prepared:run={faults}/wait-ui.mjs', 'prepared:accept'],
      until: 'ui_visible',
      settleMs: 1500,
      timeoutMs: 300_000,
      ui: true,
      collect: [],
      needs: ['sign-in']
    })
  );
}

/** Every run of a qualification. */
export function allRuns() {
  return [...MATRIX, INTEL_RUN, ...latencyRuns()];
}

/** The runs a place with these capabilities can take. A continuation goes with its case. */
export function runsFor(capabilities, runs = allRuns()) {
  const able = new Set(capabilities);
  const blocked = new Set(
    runs.filter(run => run.needs.some(need => !able.has(need))).map(run => run.case)
  );
  return runs.filter(run => !blocked.has(run.case));
}

/**
 * Splits runs over `count` machines so each case stays whole (a continuation
 * needs the state its first run left) and the machines finish about together.
 */
export function shards(runs, count) {
  const cases = new Map();
  for (const run of runs) {
    if (!cases.has(run.case)) cases.set(run.case, []);
    cases.get(run.case).push(run);
  }
  const groups = [...cases.values()]
    .map(group => ({ group, cost: group.reduce((sum, run) => sum + run.timeoutMs, 0) }))
    .sort((a, b) => b.cost - a.cost);
  /** @type {Array<{runs: any[], cost: number}>} */
  const result = Array.from({ length: count }, () => ({ runs: [], cost: 0 }));
  for (const { group, cost } of groups) {
    const lightest = result.reduce((best, shard) => (shard.cost < best.cost ? shard : best));
    lightest.runs.push(...group);
    lightest.cost += cost;
  }
  return result.map(shard => shard.runs);
}

/** A table that names a run the rules do not expect, or misses one they do, is a broken table. */
export function matrixProblems() {
  const problems = [];
  const planned = new Map();
  for (const run of MATRIX) {
    if (!planned.has(run.case)) planned.set(run.case, []);
    planned.get(run.case).push(run.run);
    for (const need of run.needs)
      if (!NEEDS.includes(need)) problems.push(`${run.case}: unknown need ${need}`);
  }
  for (const [name, runs] of Object.entries(CASE_RUNS)) {
    // Derived and static cases have no scripted run here.
    if (['late-journal', 'windows-fallback'].includes(name)) continue;
    const have = planned.get(name) ?? [];
    if (JSON.stringify(have) !== JSON.stringify(runs))
      problems.push(`${name}: matrix runs [${have}] but the rule reads [${runs}]`);
  }
  for (const name of planned.keys())
    if (!(name in CASE_RUNS)) problems.push(`${name}: no rule reads this case`);
  return problems;
}
