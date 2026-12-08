import { readFileSync } from 'node:fs';
import { WORKFLOW_TIMEOUT_MS } from './github-watch.mjs';

export const STEP_IDS = /** @type {const} */ ([
  'preflight',
  'prepare',
  'candidate_gate',
  'beta_package',
  'beta_verify',
  // Declared server changes are rehearsed against the isolated beta project
  // before anything depends on them, and applied only after the artifacts are
  // published and proven — never in the other order, because a database that
  // has moved ahead of the clients that talk to it cannot be moved back.
  'backend_beta',
  'readiness',
  // The hosted Windows run is collected here, before the long unattended half
  // begins: it is the last thing that has ever been found red, and its answer
  // is what turns "started" into "will finish" (see ATTENDED_UNTIL).
  'windows_smoke',
  'macos_package',
  'publish',
  'manifest',
  'manifest_beta_verify',
  'backend_apply',
  'deploy',
  'live_verify'
]);

/**
 * Where a declared backend change runs, by the position its plan names.
 *
 * `backend-plan.mjs` accepts exactly these two positions; this is what makes
 * them mean something in the registry rather than being free-form labels.
 */
export const BACKEND_STEPS = Object.freeze({
  'before-readiness': 'backend_beta',
  'before-web': 'backend_apply'
});

/** The steps that exist only to carry a declared backend plan. */
export const BACKEND_STEP_IDS = /** @type {readonly string[]} */ (
  Object.freeze(Object.values(BACKEND_STEPS))
);

/**
 * Which steps are heavy boundaries, and of what kind.
 *
 * Every step that compiles, installs, archives, starts the beta stack, or moves
 * and hashes whole artifacts is named here, because a boundary that is missing
 * from this table is a boundary that runs without asking the machine whether it
 * can afford to. Only three steps are genuinely light: `preflight` reads local
 * state and asks remote services what they already know, `windows_smoke` waits
 * for a build that runs on somebody else's machine, and `backend_apply` writes
 * to a remote database — expensive to get wrong, cheap in local load.
 */
const RESOURCE_CLASS = Object.freeze({
  prepare: 'shared_compile',
  candidate_gate: 'serial_tests',
  beta_package: 'package_archive',
  beta_verify: 'hash_download',
  // The rehearsal drives the local beta stack, so it is a heavy boundary even
  // though the change it rehearses is remote.
  backend_beta: 'beta_stack',
  readiness: 'beta_stack',
  macos_package: 'package_archive',
  // `windows_smoke` is deliberately absent. It asks GitHub how a hosted build is
  // doing and brings home a proof of a few hundred bytes; nothing it does
  // competes for this machine. Classed as heavy it queued behind the resource
  // gate anyway -- 76 minutes across the releases measured, 46 in one wait --
  // for permission to poll an API.
  publish: 'hash_download',
  manifest: 'hash_download',
  manifest_beta_verify: 'hash_download',
  deploy: 'web_agent_native_build',
  live_verify: 'hash_download'
});

/**
 * Steps whose effect is visible outside this machine the moment it lands. They
 * are bounded and reconciled rather than killed, because a publish interrupted
 * halfway is worse than one that finishes. `backend_apply` belongs here for the
 * same reason even though it costs this machine almost nothing: killing it
 * mid-write is the one interruption that cannot be tidied up afterwards.
 */
const NON_INTERRUPTIBLE = new Set(['publish', 'manifest', 'backend_apply', 'deploy']);

/**
 * Steps whose remote half is started when the run starts, not when the walk
 * reaches them.
 *
 * The hosted Windows build needs nothing this machine produces -- only the
 * source commit -- yet it was dispatched ninth, after the beta and both Mac
 * packages, so its fifty minutes were added to theirs and a red suite was
 * learned of an hour and a half into the release. Started first, it runs beside
 * them: by the time the walk reaches `windows_smoke` there is usually nothing
 * left to wait for, and a failure is known while the local work it invalidates
 * is still young.
 *
 * The step itself is unchanged: it adopts the run already under way, exactly as
 * it adopts one on a resume.
 */
const EARLY_REMOTE = new Set(['windows_smoke', 'macos_package']);

/**
 * Where the attended half of a release ends.
 *
 * A release that fails does so, almost always, for a reason that was knowable
 * in its first minutes: a port in use, a key not on this machine, a commit that
 * is not on the beta line, a red suite. Of forty-five failed steps measured,
 * forty would have been met before this boundary -- and the worst of them was
 * met eight hours later instead, by somebody who had gone to bed on the
 * strength of "started".
 *
 * So everything that has ever failed for a predictable reason runs first: the
 * environment, the gates, the whole hosted suite and Windows build (started with
 * the run, beside the local steps), the signing identity and the notary's
 * answer, and the packaged beta actually built and exercised. When the step
 * named here completes, the run says `unattended_ready`: what is left is
 * packaging, publishing and deploying work that retries its own network
 * failures. Before it, any stop is `attention_needed` -- said while the person
 * who can fix it is still at the keyboard.
 */
export const ATTENDED_UNTIL = 'windows_smoke';

/**
 * Where each step's work happens and how hard it leans on this machine, for the
 * person watching: a release that is all in the cloud leaves the Mac free, one
 * that is packaging does not. Declared, not derived from the resource class --
 * that class is about what the step must be allowed to reserve, and a step may
 * reserve a great deal while mostly waiting.
 *
 * @type {Readonly<Record<string, {where: 'mac' | 'cloud', load: 'high' | 'medium' | 'low'}>>}
 */
const PLACEMENT = Object.freeze({
  preflight: { where: 'mac', load: 'low' },
  prepare: { where: 'mac', load: 'low' },
  candidate_gate: { where: 'mac', load: 'high' },
  beta_package: { where: 'mac', load: 'high' },
  beta_verify: { where: 'mac', load: 'medium' },
  backend_beta: { where: 'mac', load: 'medium' },
  readiness: { where: 'mac', load: 'low' },
  windows_smoke: { where: 'cloud', load: 'low' },
  macos_package: { where: 'mac', load: 'high' },
  publish: { where: 'mac', load: 'low' },
  manifest: { where: 'mac', load: 'low' },
  manifest_beta_verify: { where: 'mac', load: 'medium' },
  backend_apply: { where: 'cloud', load: 'low' },
  deploy: { where: 'mac', load: 'medium' },
  live_verify: { where: 'cloud', load: 'low' }
});

const LIGHT_TIMEOUT_MS = 15 * 60_000;

const profiles = JSON.parse(
  readFileSync(new URL('../../../config/release-resource-profiles.json', import.meta.url), 'utf8')
);

/**
 * Timeouts come from the calibrated resource profile rather than a number
 * repeated here. Watching a remote workflow is the exception: its local
 * hash/download resource budget must not kill a healthy Windows build after
 * 30 minutes. Leave the watcher time to report its own bounded timeout.
 */
function timeoutFor(resourceClass) {
  if (resourceClass === 'light') return LIGHT_TIMEOUT_MS;
  const classProfile = profiles.default.classes[resourceClass];
  if (!classProfile) throw new Error(`Unknown release resource class: ${resourceClass}`);
  return classProfile.timeoutMs;
}

export const STEP_DEFINITIONS = Object.freeze(
  STEP_IDS.map((id, index) => {
    const resourceClass = RESOURCE_CLASS[id] ?? 'light';
    return Object.freeze({
      id,
      dependencies: index === 0 ? [] : [STEP_IDS[index - 1]],
      resourceClass,
      heavy: resourceClass !== 'light',
      timeoutMs: ['windows_smoke', 'macos_package', 'publish'].includes(id)
        ? Math.max(timeoutFor(resourceClass), WORKFLOW_TIMEOUT_MS + 60_000)
        : timeoutFor(resourceClass),
      interruption: NON_INTERRUPTIBLE.has(id) ? 'reconcile' : 'terminate',
      retry: NON_INTERRUPTIBLE.has(id) ? 'inspect-before-retry' : 'bounded',
      early: EARLY_REMOTE.has(id),
      ...PLACEMENT[id],
      // 1 while somebody is expected to be watching, 2 once the run has said
      // it can be left alone.
      phase: index <= STEP_IDS.indexOf(ATTENDED_UNTIL) ? 1 : 2
    });
  })
);

/**
 * Which phase a step belongs to when the attended phase ends at `boundary`.
 *
 * The registry's own `phase` is for the default boundary. A run whose Mac apps
 * are built on GitHub waits for that build too before it may be left, so its
 * boundary is one step later; whoever reports on such a run asks here. That
 * step straddles the verdict -- its hosted build is waited for, the signing
 * that follows is not (flow.mjs) -- so a stop is placed by whether the verdict
 * had been given, and by this only before it (attention.mjs `verdictGiven`).
 *
 * @param {string} stepId
 * @param {string} [boundary]
 * @returns {1 | 2}
 */
export function phaseOf(stepId, boundary = ATTENDED_UNTIL) {
  const index = STEP_IDS.indexOf(/** @type {any} */ (stepId));
  const last = STEP_IDS.indexOf(/** @type {any} */ (boundary));
  if (index < 0 || last < 0) throw new Error(`Unknown release step: ${index < 0 ? stepId : boundary}`);
  return index <= last ? 1 : 2;
}

export function stepDefinition(stepId) {
  const step = STEP_DEFINITIONS.find(candidate => candidate.id === stepId);
  if (!step) throw new Error(`Unknown release step: ${stepId}`);
  return step;
}

export function dependenciesSatisfied(stepId, completed) {
  return stepDefinition(stepId).dependencies.every(id => completed.has(id));
}

/** The heavy steps, in registry order; used to assert no boundary is unguarded. */
export function heavySteps() {
  return STEP_DEFINITIONS.filter(step => step.heavy).map(step => step.id);
}

/** The steps whose remote half starts with the run, in registry order. */
export function earlySteps() {
  return STEP_DEFINITIONS.filter(step => step.early).map(step => step.id);
}
