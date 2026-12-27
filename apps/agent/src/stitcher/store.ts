/**
 * The stitcher's persisted state.
 *
 * Only two things are worth surviving a restart: the settings the user chose, and the list
 * of what has been produced. A run itself cannot survive — its temp directory is gone — so
 * the queue marks anything found mid-flight as interrupted rather than resuming it.
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  STITCH_ERROR_CODES,
  STITCH_FINAL_ERROR_CODES,
  defaultStitchSettings,
  knownErrorCode,
  parseStitchFinalChoice,
  parseStitchSettingsPatch,
  type StitchFinalChoice,
  type StitchJob,
  type StitchSettings,
  type StitchTail
} from '@video-compressor/shared';
import { applicationSupportRoot } from '../files/support-dir.js';

/** Enough history to answer "where did that file go", not enough to grow forever. */
const MAX_REMEMBERED_JOBS = 50;

export interface StitcherPersistedState {
  settings: StitchSettings;
  jobs: StitchJob[];
}

export function stitcherStatePath(root = applicationSupportRoot()): string {
  return path.join(root, 'stitcher', 'state.json');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The final part as it was saved, one field at a time: a field this build cannot read is left
 * out, and does not take the destination folder with it.
 */
function storedFinalChoice(value: Record<string, unknown>): StitchFinalChoice {
  const choice: StitchFinalChoice = {};
  for (const field of ['endKind', 'endVideoIds', 'finalDurationRangeSeconds']) {
    const parsed = parseStitchFinalChoice({ [field]: value[field] });
    if (parsed.ok) Object.assign(choice, parsed.value);
  }
  return choice;
}

function storedTail(value: unknown): StitchTail | null {
  if (!isRecord(value) || (value.kind !== 'video' && value.kind !== 'image')) return null;
  return {
    kind: value.kind,
    ...(value.source === 'own' || value.source === 'global' ? { source: value.source } : {}),
    failures: Array.isArray(value.failures)
      ? value.failures.filter((code): code is string => typeof code === 'string')
      : []
  };
}

/** A stored job is untrusted like anything else off disk: unrecognisable entries are dropped. */
function parseJob(value: unknown): StitchJob | null {
  if (!isRecord(value)) return null;
  const { id, sourcePath, status } = value;
  if (typeof id !== 'string' || typeof sourcePath !== 'string') return null;
  if (
    status !== 'ready' &&
    status !== 'queued' &&
    status !== 'running' &&
    status !== 'done' &&
    status !== 'failed' &&
    status !== 'cancelled'
  )
    return null;
  const job = value as unknown as StitchJob;
  /* A job written by an older build has no before/after figures. Filling them in beats
     dropping the row — and beats handing the interface a job whose `source` is undefined,
     which is exactly how one stale entry took the whole page down.

     A plan and a detection are absent by design on a row that has not run: both are decided
     by the run. Requiring them here quietly threw away every waiting row on restart. */
  return {
    ...job,
    source: isRecord(value.source)
      ? job.source
      : { sizeBytes: 0, durationSeconds: 0, width: 0, height: 0, frameRate: 0, codec: '' },
    result: isRecord(value.result) ? job.result : null,
    detected: isRecord(value.detected) ? job.detected : null,
    plan: isRecord(value.plan) ? job.plan : null,
    // Kept only when it is one of the closed codes (033 FR-007); an older record has none.
    errorCode:
      status === 'failed'
        ? (knownErrorCode(STITCH_ERROR_CODES, value.errorCode) ??
          knownErrorCode(STITCH_FINAL_ERROR_CODES, value.errorCode))
        : null,
    ...(isRecord(value.final) ? { final: storedFinalChoice(value.final) } : {}),
    ...(value.tail === undefined ? {} : { tail: storedTail(value.tail) })
  };
}

/** The limit is on history. A row still waiting for its run is work, however many there are. */
function remembered(jobs: readonly StitchJob[]): StitchJob[] {
  const settled = jobs.filter(
    ({ status }) => status === 'done' || status === 'failed' || status === 'cancelled'
  );
  const forgotten = new Set(settled.slice(0, -MAX_REMEMBERED_JOBS));
  return jobs.filter(job => !forgotten.has(job));
}

export async function loadStitcherState(
  root = applicationSupportRoot()
): Promise<StitcherPersistedState> {
  try {
    const raw: unknown = JSON.parse(await readFile(stitcherStatePath(root), 'utf8'));
    if (!isRecord(raw)) return { settings: defaultStitchSettings(), jobs: [] };
    const saved = isRecord(raw.settings) ? raw.settings : {};
    const patch = parseStitchSettingsPatch({
      ...('destination' in saved ? { destination: saved.destination } : {}),
      ...('outputSuffix' in saved ? { outputSuffix: saved.outputSuffix } : {})
    });
    const jobs = Array.isArray(raw.jobs)
      ? raw.jobs.map(parseJob).filter((job): job is StitchJob => job !== null)
      : [];
    return {
      settings: {
        ...defaultStitchSettings(),
        ...(patch.ok ? patch.value : {}),
        ...storedFinalChoice(saved)
      },
      jobs: remembered(jobs)
    };
  } catch {
    return { settings: defaultStitchSettings(), jobs: [] };
  }
}

/**
 * Written through a temp file and renamed, so a crash mid-write cannot leave a state file
 * that parses as half a list.
 */
export async function saveStitcherState(
  state: StitcherPersistedState,
  root = applicationSupportRoot(),
  strict = false
): Promise<void> {
  const target = stitcherStatePath(root);
  const staging = `${target}.tmp`;
  const payload = JSON.stringify(
    { settings: state.settings, jobs: remembered(state.jobs) },
    null,
    2
  );
  try {
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(staging, payload, 'utf8');
    await rename(staging, target);
  } catch (error) {
    // Losing the history is not worth failing a run over.
    if (strict) throw error;
  }
}
