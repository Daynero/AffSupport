/**
 * What each native-update qualification scenario has to show, as code.
 *
 * The 1.7.x qualification drafted these verdicts with a script kept outside the
 * repository and a person confirmed every one before it was sealed. That review
 * is most of why a qualification took a working day, and it is also where a
 * tired reviewer passes what a rule would not. Here the rule is the verdict: a
 * case is `passed` only when every named condition holds on its own evidence,
 * and anything else is `not-passed` with the conditions that failed. A person is
 * asked only about a case that did not pass, or one no rule can judge.
 *
 * The rules read observations and never the runner's opinion of itself: the
 * capture's `probe.json` (stages, actions, bundle identity), the fixture's
 * request log, the host's own receipt history and the page witness's events.
 * Every run must also be bound to the source being qualified -- a probe of
 * another commit's build proves nothing about this one.
 *
 * No case enters a record on a person's word. Through 1.8.1 one did -- work a
 * computer had claimed from a team space -- because no stand could give an app
 * such work. Now a witness asks a real space for it
 * (scripts/qualify/claimed-work-witness.mjs), and its rule reads the agent's own
 * journal like any other.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { NATIVE_UPDATE_QUALIFICATION_CASES } from '../lib/native-update-qualification.mjs';
import { CLAIM_TRACE } from './claimed-work.mjs';

/** The runs each case is made of. The matrix runs exactly these; a rule may read no other. */
export const CASE_RUNS = Object.freeze({
  'ui-visible': ['r1-a-to-b'],
  'successive-a-b-c': ['r1-a-b-ack-then-c-offered', 'r2-b-to-c'],
  'native-ready-no-browser': ['r1-no-browser', 'r2-browser-later'],
  'tampered-manifest': ['r1-bad-signature'],
  'tampered-archive': ['r1-predownload', 'r2-sparkle-download'],
  'wrong-target': ['r1-x64-under-arm64-key', 'r2-only-x64'],
  'wrong-publisher': ['r1-other-team', 'r2-adhoc-valid-eddsa'],
  'stale-consent': ['r1-stale-and-changed'],
  'lost-accept-reply': ['r1-dropped-same-key'],
  'preconsent-quit': ['r1-quit'],
  'preconsent-crash': ['r1-sigkill'],
  'active-compressor': ['r1-encode'],
  'active-transcription': ['r1-transcribe'],
  'active-stitcher': ['r1-unstitch'],
  'active-landing': ['r1-optimise'],
  'active-transfer': ['r1-upload-in-flight'],
  'waiting-attach': ['r1-awaiting-binding'],
  'preflight-race': ['r1-upload-then-accept', 'r2-accept-then-upload'],
  'defer-before-commit': ['r1-defer-then-accept'],
  'flush-failure': ['r1-state-dir-read-only'],
  'disk-full': ['r1-below-free-bound'],
  'os-refusal': ['r1-cancel-prompt'],
  'crash-after-commit': ['r1-sigkill'],
  'crash-during-replacement': ['r1-kill-installer'],
  'target-readiness-failure': ['r1-frozen-target'],
  'old-runtime-on-port': ['r1-stub-on-port', 'r2-reopen'],
  'helper-budget-20': ['r1-limit-20'],
  'helper-budget-100': ['r1-limit-100'],
  // Derived from the journals of two other cases; it has no run of its own.
  'late-journal': [],
  // Static: the manifest, the installer and the focused regressions.
  'windows-fallback': [],
  'recovery-claim': ['r1-claimed-work']
});

/** Reads one qualification run's files; a missing file is an empty answer, never a throw. */
export function evidenceReader(root) {
  const json = file => {
    try {
      return JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      return null;
    }
  };
  const lines = file => {
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      return [];
    }
    const rows = [];
    for (const line of text.split('\n')) {
      if (!line) continue;
      try {
        rows.push(JSON.parse(line));
      } catch {
        // A line cut off by a killed process is not a record.
      }
    }
    return rows;
  };
  return {
    root,
    probe: (name, run) => json(path.join(root, name, run, 'probe.json')),
    fixture: (name, run) => lines(path.join(root, name, run, 'fixture.ndjson')),
    ui: (name, run) => lines(path.join(root, name, run, 'ui/ui-events.ndjson')),
    lines: relative => lines(path.join(root, relative)),
    text: relative => {
      try {
        return readFileSync(path.join(root, relative), 'utf8');
      } catch {
        return null;
      }
    },
    exists: relative => existsSync(path.join(root, relative)),
    list: relative => {
      try {
        return readdirSync(path.join(root, relative)).sort();
      } catch {
        return [];
      }
    },
    history: (name, run) => {
      const directory = path.join(root, name, run, 'native/history');
      let names;
      try {
        names = readdirSync(directory).sort();
      } catch {
        return [];
      }
      return names.map(file => json(path.join(directory, file))).filter(Boolean);
    }
  };
}

const stages = probe =>
  (probe?.observations ?? [])
    .filter(observation => observation.state)
    .map(observation => ({
      stage: observation.state.stage,
      code: observation.state.code,
      at: observation.at
    }));
const reached = (probe, stage, code) =>
  stages(probe).some(entry => entry.stage === stage && (code === undefined || entry.code === code));
const actions = (probe, name) => (probe?.actions ?? []).filter(action => action.action === name);
const uploads = probe =>
  actions(probe, 'upload-finished').map(action => action.status ?? action.error);
const replaced = probe =>
  Boolean(probe?.launchedBuildId) && probe.finalBundleBuildId !== probe.launchedBuildId;
const unchanged = probe =>
  Boolean(probe?.launchedBuildId) && probe.finalBundleBuildId === probe.launchedBuildId;
const hostExited = probe => actions(probe, 'host-exited').length > 0;
const jobs = action => action.result?.jobs ?? [];
const got = (probe, stage, test) =>
  actions(probe, 'get').some(action => action.stage === stage && jobs(action).some(test));

/** Requests for an archive (anything the fixture served that is not the manifest). */
const archiveRequests = (evidence, name, run) =>
  evidence
    .fixture(name, run)
    .filter(entry => entry.method === 'GET' && entry.path !== '/stable.json').length;

/**
 * A case that carries work across the update: consent was given while the work
 * ran, the update waited for it, and then completed. `consented` lasts
 * milliseconds and the capture's sampler can miss it; the accept action's own
 * time is the consent instant then.
 */
function workConditions(probe, { waitsForWork = true } = {}) {
  const at = stage => stages(probe).find(entry => entry.stage === stage)?.at;
  const consentAt =
    at('consented') ??
    actions(probe, 'accept').find(action => [200, 202].includes(action.status))?.at;
  return {
    drained_after_work:
      !waitsForWork || Boolean(at('drained') && consentAt && at('drained') - consentAt > 900),
    updated: reached(probe, 'native_ready')
  };
}

const RULES = {
  'ui-visible'(evidence) {
    const probe = evidence.probe('ui-visible', 'r1-a-to-b');
    return {
      native_ready: reached(probe, 'native_ready'),
      ui_visible: reached(probe, 'ui_visible'),
      page_ack_202: evidence
        .ui('ui-visible', 'r1-a-to-b')
        .some(
          event =>
            event.event === 'response' &&
            event.path === '/api/app-update/ack-visible' &&
            event.status === 202
        ),
      updated: replaced(probe)
    };
  },
  'successive-a-b-c'(evidence) {
    const first = evidence.probe('successive-a-b-c', 'r1-a-b-ack-then-c-offered');
    const second = evidence.probe('successive-a-b-c', 'r2-b-to-c');
    return {
      a_to_b: reached(first, 'native_ready'),
      c_offered_after_ack_without_check:
        reached(first, 'prepared') && actions(first, 'check').length === 0,
      b_to_c: reached(second, 'native_ready') && replaced(second)
    };
  },
  'native-ready-no-browser'(evidence) {
    const first = evidence.probe('native-ready-no-browser', 'r1-no-browser');
    const second = evidence.probe('native-ready-no-browser', 'r2-browser-later');
    return {
      native_without_ui: reached(first, 'native_ready') && !reached(first, 'ui_visible'),
      ui_later: reached(second, 'ui_visible')
    };
  },
  'tampered-manifest'(evidence) {
    const probe = evidence.probe('tampered-manifest', 'r1-bad-signature');
    return {
      refused: actions(probe, 'check').some(
        action => action.result?.error === 'APP_UPDATE_MANIFEST_INVALID'
      ),
      no_download: archiveRequests(evidence, 'tampered-manifest', 'r1-bad-signature') === 0,
      unchanged: unchanged(probe)
    };
  },
  'tampered-archive'(evidence) {
    const first = evidence.probe('tampered-archive', 'r1-predownload');
    const second = evidence.probe('tampered-archive', 'r2-sparkle-download');
    return {
      digest_refused: reached(first, 'failed', 'APP_UPDATE_DIGEST_MISMATCH'),
      sparkle_refused: reached(second, 'failed'),
      unchanged: unchanged(first) && unchanged(second),
      work_resumes: uploads(second).includes(200)
    };
  },
  'wrong-target'(evidence) {
    const probes = [
      evidence.probe('wrong-target', 'r1-x64-under-arm64-key'),
      evidence.probe('wrong-target', 'r2-only-x64')
    ];
    return {
      refused: probes.every(probe =>
        actions(probe, 'check').some(
          action =>
            action.status >= 400 &&
            action.status !== 401 &&
            /^APP_UPDATE_/u.test(action.result?.error ?? '')
        )
      ),
      no_download:
        archiveRequests(evidence, 'wrong-target', 'r1-x64-under-arm64-key') +
          archiveRequests(evidence, 'wrong-target', 'r2-only-x64') ===
        0,
      unchanged: probes.every(unchanged)
    };
  },
  'wrong-publisher'(evidence) {
    const first = evidence.probe('wrong-publisher', 'r1-other-team');
    const second = evidence.probe('wrong-publisher', 'r2-adhoc-valid-eddsa');
    return {
      descriptor_refused: actions(first, 'check').some(
        action => action.result?.error === 'APP_UPDATE_IDENTITY_MISMATCH'
      ),
      forged_refused_before_consent:
        reached(second, 'failed', 'APP_UPDATE_IDENTITY_MISMATCH') &&
        !reached(second, 'consented') &&
        !reached(second, 'prepared'),
      // The agent's own predownload is the one request; Sparkle must never ask.
      no_sparkle_download:
        archiveRequests(evidence, 'wrong-publisher', 'r2-adhoc-valid-eddsa') <= 1,
      unchanged: unchanged(first) && unchanged(second),
      work_resumes: uploads(second).includes(200)
    };
  },
  'stale-consent'(evidence) {
    const probe = evidence.probe('stale-consent', 'r1-stale-and-changed');
    return {
      stale_refused: actions(probe, 'accept-stale').some(
        action => action.result?.error === 'APP_UPDATE_STALE_REVISION'
      ),
      changed_refused: reached(probe, 'failed', 'APP_UPDATE_CANDIDATE_CHANGED'),
      unchanged: unchanged(probe)
    };
  },
  'lost-accept-reply'(evidence) {
    const probe = evidence.probe('lost-accept-reply', 'r1-dropped-same-key');
    const accept = actions(probe, 'accept-lost-reply')[0];
    return {
      dropped: accept?.first === 'dropped',
      retry_no_second_attempt: [202, 409].includes(accept?.retryStatus),
      // The agent's predownload and Sparkle's own: two, and no third for a second attempt.
      completed_once:
        reached(probe, 'native_ready') &&
        archiveRequests(evidence, 'lost-accept-reply', 'r1-dropped-same-key') === 2
    };
  },
  'preconsent-quit': evidence => preconsent(evidence, 'preconsent-quit', 'r1-quit'),
  'preconsent-crash': evidence => preconsent(evidence, 'preconsent-crash', 'r1-sigkill'),
  'active-compressor'(evidence) {
    const probe = evidence.probe('active-compressor', 'r1-encode');
    return {
      ...workConditions(probe),
      new_work_refused_while_draining: uploads(probe).includes(409),
      job_completed_and_kept: got(
        probe,
        'native_ready',
        job => job.fileName === 'compress-input.mp4' && job.status === 'completed'
      )
    };
  },
  'active-transcription'(evidence) {
    const probe = evidence.probe('active-transcription', 'r1-transcribe');
    return {
      ...workConditions(probe),
      completed_and_kept: got(probe, 'native_ready', job => job.status === 'completed')
    };
  },
  'active-stitcher'(evidence) {
    const probe = evidence.probe('active-stitcher', 'r1-unstitch');
    return {
      // An unstitch of the sample is over within the sampler's interval: that it ran at
      // consent and is kept after is the proof, not how long the drain waited.
      ...workConditions(probe, { waitsForWork: false }),
      running_at_consent: got(probe, 'prepared', job => job.status === 'running'),
      done_kept: got(probe, 'native_ready', job => job.status === 'done')
    };
  },
  'active-landing'(evidence) {
    const probe = evidence.probe('active-landing', 'r1-optimise');
    return {
      ...workConditions(probe),
      completed_before_drained: got(probe, 'drained', job => job.status === 'completed')
    };
  },
  'active-transfer'(evidence) {
    const probe = evidence.probe('active-transfer', 'r1-upload-in-flight');
    return {
      ...workConditions(probe),
      upload_completed: uploads(probe).includes(200),
      kept: got(probe, 'native_ready', job => job.fileName === 'transfer-input.mp4')
    };
  },
  'waiting-attach'(evidence) {
    const probe = evidence.probe('waiting-attach', 'r1-awaiting-binding');
    const enrollments = actions(probe, 'post')
      .map(action => action.result?.enrollmentId)
      .filter(Boolean);
    return {
      prepared_twice: enrollments.length === 2,
      same_intent_after_update: enrollments.length === 2 && enrollments[0] === enrollments[1],
      updated: reached(probe, 'native_ready')
    };
  },
  /*
   * Work this computer had claimed from a team space when the update came.
   *
   * Whatever has an order is read from the agent's own journal: one writer and one
   * sequence, through the old app's records and the new one's. The stand's clock decides
   * nothing here. What only an outsider can know is read from the witness's trace: what
   * the agent answered a new enrollment, that the second piece of work was asked for
   * before consent, which enrollment the computer worked under, and what the beta's
   * database holds of the two operations (a member may not read them).
   */
  'recovery-claim'(evidence) {
    const where = 'recovery-claim/r1-claimed-work';
    const probe = evidence.probe('recovery-claim', 'r1-claimed-work');
    const seen = event =>
      evidence.lines(`${where}/${CLAIM_TRACE}`).filter(entry => entry.event === event);
    const teamId = seen('space')[0]?.teamId;
    // A journal outlives a run. This run's records begin with its first observation.
    const since = probe?.observations?.[0]?.at ?? Infinity;
    const journal = evidence
      .lines(`${where}/diagnostics.jsonl`)
      .filter(record => record.at >= since && Number.isFinite(record.seq));
    // The new app reads the old one's receipts back into the journal; the first record of
    // a stage is the one written when it happened.
    const update = (stage, after) =>
      journal.find(
        record =>
          record.code === 'native_update_stage' &&
          record.props?.stage === stage &&
          (!after || (record.seq > after.seq && record.props.attempt_id === after.props.attempt_id))
      );
    const draining = update('draining');
    const drained = draining && update('drained', draining);
    const ready = draining && update('native_ready', draining);
    const ofSpace = journal.filter(
      record => record.code === 'recovery_state' && record.props?.team_id === teamId
    );
    const work = ofSpace.filter(record => typeof record.props.operation_id === 'string');
    const of = (operation, stage) =>
      work.filter(
        record => record.props.operation_id === operation && record.props.stage === stage
      );
    // The operation that was running when the update began to wait...
    const first = draining
      ? [...work]
          .reverse()
          .find(record => record.seq < draining.seq && record.props.stage === 'running')?.props
          .operation_id
      : undefined;
    const settled = first ? of(first, 'settled') : [];
    // ...and the first one the updated app was given.
    const second = ready
      ? work.find(
          record =>
            record.seq > ready.seq &&
            record.props.stage === 'accepted' &&
            record.props.operation_id !== first
        )?.props.operation_id
      : undefined;
    // The run ends with the updated app's work done. What the stand does after that -- the
    // witness turns the computer's background work off, and the agent notes it as blocked
    // by a revoked permission -- is not the product's doing.
    const end = second ? (of(second, 'settled')[0]?.seq ?? Infinity) : Infinity;
    const asked = phase => seen('enrollment-asked').find(entry => entry.phase === phase);
    const backend = seen('operations').at(-1);
    const processed = (backend?.operations ?? []).filter(row => row.kind === 'process');
    const stored = operation => processed.find(row => row.id === operation);
    const kept = phase => seen('checkpoints').find(entry => entry.phase === phase);
    const enrollment = phase => kept(phase)?.registrations?.[0]?.delegationId;
    return {
      // 1. It was running when consent was given.
      work_running_at_consent:
        Boolean(first) && settled.length > 0 && settled[0].seq > draining.seq,
      // 2. The update waited for it.
      update_waited_for_work:
        Boolean(drained) && settled.length > 0 && settled[0].seq < drained.seq,
      ...workConditions(probe),
      // 3. While the update waited, the computer took nothing new -- by a new enrollment or
      // by a round of its worker that was already going -- though more work was waiting on
      // the backend the whole time.
      no_new_work_while_waiting:
        Boolean(draining && ready) &&
        !work.some(
          record =>
            record.seq > draining.seq &&
            record.seq < ready.seq &&
            record.props.operation_id !== first
        ),
      enrollment_held_while_waiting:
        asked('waiting')?.status === 409 && asked('waiting')?.error === 'UPDATE_PENDING',
      // The same question is answered otherwise when no update waits: the answer above is
      // the hold's, not the route's.
      enrollment_open_before_and_after:
        asked('before')?.status === 400 && asked('after')?.status === 400,
      more_work_waited_through_the_update:
        Boolean(draining) &&
        seen('update-asked').length === 2 &&
        seen('update-asked').every(entry => entry.status === 200 && entry.at < draining.at),
      // 4. It was done once: here, and on the backend.
      work_done_once:
        Boolean(first) &&
        of(first, 'running').length === 1 &&
        settled.length === 1 &&
        stored(first)?.state === 'succeeded' &&
        Boolean(stored(first)?.result_material_id),
      // 5. Another build answers, from another process.
      replaced_by_new_build:
        replaced(probe) && Boolean(ready) && ready.agentInstanceId !== draining.agentInstanceId,
      // 6. The updated app is still the space's worker: unasked, it took the work that had
      // waited and finished it, and the backend gave that work to it...
      updated_app_claims_and_finishes:
        Boolean(second) &&
        of(second, 'running').length === 1 &&
        of(second, 'settled').length === 1 &&
        work
          .filter(record => record.props.operation_id === second)
          .every(record => record.agentInstanceId === ready.agentInstanceId) &&
        stored(second)?.state === 'succeeded' &&
        Boolean(stored(second)?.result_material_id) &&
        stored(second)?.result_material_id !== stored(first)?.result_material_id,
      // ...under the enrollment it had before, with its sealed claim, which it did not lose.
      claim_right_kept:
        !journal.some(record =>
          JSON.stringify(record.props ?? {}).includes('RECOVERY_SECRET_LOST')
        ) &&
        Boolean(enrollment('running')) &&
        enrollment('running') === enrollment('running-again') &&
        kept('running-again')?.sealedClaims >= 1,
      // 7. And nothing else: no failed attempt, no blocked worker, the app answering at the
      // end, and on the backend these two operations and no third.
      nothing_else_happened:
        !reached(probe, 'failed') &&
        !reached(probe, 'unknown') &&
        ['native_ready', 'ui_visible'].includes(stages(probe).at(-1)?.stage) &&
        !ofSpace.some(record => record.props.stage === 'blocked' && record.seq <= end) &&
        backend?.readable === true &&
        Boolean(stored(first)) &&
        processed.filter(row => Date.parse(row.created_at) >= Date.parse(stored(first).created_at))
          .length === 2
    };
  },
  'preflight-race'(evidence) {
    const first = evidence.probe('preflight-race', 'r1-upload-then-accept');
    const second = evidence.probe('preflight-race', 'r2-accept-then-upload');
    return {
      admitted_upload_completes: uploads(first).includes(200),
      late_upload_refused: uploads(second).includes(409),
      both_updated: reached(first, 'native_ready') && reached(second, 'native_ready')
    };
  },
  'defer-before-commit'(evidence) {
    const probe = evidence.probe('defer-before-commit', 'r1-defer-then-accept');
    return {
      deferred: reached(probe, 'deferred'),
      admission_back: uploads(probe).includes(200),
      completed_later: reached(probe, 'native_ready')
    };
  },
  'flush-failure'(evidence) {
    const probe = evidence.probe('flush-failure', 'r1-state-dir-read-only');
    return {
      refused: reached(probe, 'failed', 'APP_UPDATE_FLUSH_FAILED'),
      no_commit: !reached(probe, 'install_committed'),
      work_resumes: uploads(probe).includes(200),
      unchanged: unchanged(probe)
    };
  },
  'disk-full'(evidence) {
    const probe = evidence.probe('disk-full', 'r1-below-free-bound');
    return {
      refused: reached(probe, 'failed', 'APP_UPDATE_DISK_FULL'),
      no_download: archiveRequests(evidence, 'disk-full', 'r1-below-free-bound') === 0,
      unchanged: unchanged(probe)
    };
  },
  'os-refusal'(evidence) {
    const probe = evidence.probe('os-refusal', 'r1-cancel-prompt');
    return {
      prompt_seen_and_refused: evidence
        .lines('os-refusal/r1-cancel-prompt/os-dialog-trace.ndjson')
        .some(entry => entry.event === 'cancel'),
      host_alive: !hostExited(probe),
      failed_permission: reached(probe, 'failed', 'APP_UPDATE_PERMISSION_DENIED'),
      work_resumes: uploads(probe).includes(200),
      unchanged: unchanged(probe)
    };
  },
  'crash-after-commit'(evidence) {
    const probe = evidence.probe('crash-after-commit', 'r1-sigkill');
    return {
      released_not_unknown: reached(probe, 'failed') && !reached(probe, 'unknown'),
      work_resumes: uploads(probe).includes(200),
      unchanged: unchanged(probe)
    };
  },
  'crash-during-replacement'(evidence) {
    const probe = evidence.probe('crash-during-replacement', 'r1-kill-installer');
    return {
      installer_killed: evidence
        .lines('crash-during-replacement/r1-kill-installer/kill-installer-ready.ndjson')
        .some(entry => entry.event === 'killed'),
      released: reached(probe, 'failed') && !reached(probe, 'unknown'),
      host_kept_agent: !hostExited(probe),
      work_resumes: uploads(probe).includes(200)
    };
  },
  'target-readiness-failure'(evidence) {
    const probe = evidence.probe('target-readiness-failure', 'r1-frozen-target');
    return {
      deadline_recorded: reached(probe, 'recovering', 'APP_UPDATE_READINESS_TIMEOUT'),
      late_ready: reached(probe, 'native_ready'),
      work_resumes: uploads(probe).includes(200)
    };
  },
  'old-runtime-on-port'(evidence) {
    // The capture is blind while its long wait step runs, so the host's own durable
    // receipt history -- written by the product at each stage -- is the record of that time.
    const history = evidence.history('old-runtime-on-port', 'r1-stub-on-port');
    const stubStopped = evidence
      .lines('old-runtime-on-port/r1-stub-on-port/old-runtime-stub.ndjson')
      .find(entry => entry.event === 'stopping')?.at;
    const readyAt = history.find(receipt => receipt.stage === 'native_ready')?.recordedAtMs;
    const deadlineAt = history.find(
      receipt => receipt.stage === 'recovering' && receipt.code === 'APP_UPDATE_READINESS_TIMEOUT'
    )?.recordedAtMs;
    const reopened = evidence.probe('old-runtime-on-port', 'r2-reopen');
    return {
      never_success_with_stub: Boolean(stubStopped) && (!readyAt || readyAt > stubStopped),
      deadline: Boolean(deadlineAt) && (!stubStopped || deadlineAt < stubStopped),
      recovered: reached(reopened, 'native_ready') && uploads(reopened).includes(200)
    };
  },
  'helper-budget-20': evidence => helperBudget(evidence, 20),
  'helper-budget-100': evidence => helperBudget(evidence, 100),
  'late-journal'(evidence) {
    const late = evidence
      .list('late-journal')
      .filter(name => name.endsWith('.jsonl'))
      .flatMap(name => evidence.lines(path.join('late-journal', name)))
      .filter(
        record =>
          record.code === 'native_update_stage' &&
          record.props?.receipt_readback &&
          ['replacement_started', 'relaunch_requested', 'target_started'].includes(
            record.props.stage
          ) &&
          Number.isFinite(record.props.native_at_ms)
      );
    return { late_readback_entries: late.length >= 3 };
  },
  // Static: what the signed manifest says about Windows, and the focused regressions run
  // on this very source (scripts/qualify/windows-fallback.mjs writes both).
  'windows-fallback'(evidence, sourceSha) {
    const stated = evidence.text('windows-fallback/static.txt') ?? '';
    const tests = evidence.text('windows-fallback/tests-windows.log') ?? '';
    return {
      windows_installer_published: /^windows artifact: \S+ [a-f0-9]{64}$/mu.test(stated),
      no_native_update_for_windows: /^windows in nativeUpdates: false$/mu.test(stated),
      regressions_pass: tests.split('\n').includes(`exit=0 source=${sourceSha}`)
    };
  }
};

function preconsent(evidence, name, run) {
  const probe = evidence.probe(name, run);
  return {
    relaunched: probe?.launches === 2,
    still_prepared: stages(probe).at(-1)?.stage === 'prepared',
    unchanged: unchanged(probe),
    // The agent's predownload only: nothing was handed to Sparkle before consent.
    no_sparkle: archiveRequests(evidence, name, run) === 1
  };
}

function helperBudget(evidence, limit) {
  const probe = evidence.probe(`helper-budget-${limit}`, `r1-limit-${limit}`);
  const samples = probe?.helperSamples ?? [];
  const helpers = samples
    .flatMap(sample => sample.rows ?? [])
    .filter(row => ['Autoupdate', 'Updater'].includes(row.name));
  return {
    helpers_seen: helpers.length > 0,
    registered: samples.some(
      sample => sample.power?.activeChildren >= 1 && sample.power?.limitPercent === limit
    ),
    throttled_when_limited: limit === 100 || helpers.some(row => String(row.stat).startsWith('T')),
    updated: reached(probe, 'native_ready')
  };
}

/**
 * The verdict of one case from its evidence.
 *
 * @returns {{status: 'passed' | 'not-passed', failed: string[], missing: string[], unbound: string[], runs: string[]}}
 */
export function judgeCase(name, evidence, sourceSha) {
  const runs = (CASE_RUNS[name] ?? []).map(run => `${name}/${run}`);
  const rule = RULES[name];
  if (!rule) return { status: 'not-passed', failed: ['no-rule'], missing: [], unbound: [], runs };
  const probes = (CASE_RUNS[name] ?? []).map(run => [`${name}/${run}`, evidence.probe(name, run)]);
  const missing = probes.filter(([, probe]) => !probe).map(([run]) => run);
  const unbound = probes
    .filter(
      ([, probe]) =>
        probe && (probe.kind !== 'native-update-observation' || probe.sourceSha !== sourceSha)
    )
    .map(([run]) => run);
  const failed = Object.entries(rule(evidence, sourceSha))
    .filter(([, holds]) => holds !== true)
    .map(([condition]) => condition);
  return {
    status: failed.length || missing.length || unbound.length ? 'not-passed' : 'passed',
    failed,
    missing,
    unbound,
    runs
  };
}

/**
 * The x64 build updating itself on an Intel processor. Passing lets a record say
 * `intelEvidence: native`; without it the record rests on static inspection and
 * must say so. Under Rosetta the runner's own Node is arm64, so `host: x64` is
 * only ever written by a real Intel Mac.
 */
export function judgeIntel(evidence, sourceSha) {
  const probe = evidence.probe('_intel', 'r1-x64-a-to-b');
  const notes = evidence.text('_intel/r1-x64-a-to-b/run.txt') ?? '';
  const conditions = {
    observed: Boolean(probe),
    of_this_source: probe?.kind === 'native-update-observation' && probe.sourceSha === sourceSha,
    on_intel_processor: /^host: x64 /mu.test(notes),
    x64_build: /^installed \S+ \S+ macos-x64$/mu.test(notes),
    updated: reached(probe, 'native_ready') && replaced(probe),
    work_resumes: uploads(probe).includes(200)
  };
  const failed = Object.entries(conditions)
    .filter(([, holds]) => holds !== true)
    .map(([condition]) => condition);
  return { status: failed.length ? 'not-passed' : 'passed', failed };
}

/** Every case of the qualification, in the gate's own order. */
export function judgeAll(root, sourceSha) {
  const evidence = evidenceReader(root);
  return Object.fromEntries(
    NATIVE_UPDATE_QUALIFICATION_CASES.map(name => [name, judgeCase(name, evidence, sourceSha)])
  );
}
