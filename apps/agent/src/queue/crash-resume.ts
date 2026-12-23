import { randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { replaceFile } from '../files/replace-file.js';

/**
 * What the queues were doing when the agent stopped by itself, so they go on without anyone
 * pressing Start again.
 *
 * Only for an agent its host brought back (`AGENT_START_REASON=restart`). When a person quits
 * Soty and opens it later, a waiting file stays waiting: they may not want it any more.
 *
 * Three rules keep a crash from turning into a loop or a surprise:
 * - a job that was running is started again once. If the agent dies on it a second time, that
 *   file may be the reason, and it stays «interrupted» while the rest of the queue goes on;
 * - a queue the person had paused stays where it stands;
 * - the plan is on disk until it is carried out, so a second crash on the way does not lose it.
 */
export type ResumableTool = 'compression' | 'transcription' | 'stitcher';
export type ResumePlan = Record<ResumableTool, string[]>;

const TOOLS: readonly ResumableTool[] = ['compression', 'transcription', 'stitcher'];
const RUNNING = new Set(['processing', 'running']);
const MAX_REMEMBERED = 500;

interface ResumeMemory {
  /** Running jobs already started again after a crash. */
  once: string[];
  pending: ResumePlan;
}

export function emptyResumePlan(): ResumePlan {
  return { compression: [], transcription: [], stitcher: [] };
}

/**
 * Reads the queues as the dead agent left them. Call before anything saves them again: the
 * first save of this process turns «processing» into «interrupted» and «queued» into «ready».
 */
export async function planCrashResume(options: {
  restarted: boolean;
  states: Record<ResumableTool, string>;
  memoryFile: string;
}): Promise<ResumePlan> {
  if (!options.restarted) {
    await unlink(options.memoryFile).catch(() => {});
    return emptyResumePlan();
  }
  const memory = await readMemory(options.memoryFile);
  const once = new Set(memory.once);
  const plan = emptyResumePlan();
  for (const tool of TOOLS) {
    const left = await readUnfinished(options.states[tool]);
    if (left.paused) continue;
    const again = left.running.filter(id => !once.has(id));
    for (const id of again) once.add(id);
    plan[tool] = [...new Set([...memory.pending[tool], ...again, ...left.waiting])];
  }
  const saved = await writeMemory(options.memoryFile, { once: [...once], pending: plan });
  // Without the memory «once» cannot be kept, and a file that kills the agent would do it for
  // ever. The waiting ones are still safe: each becomes a running one first.
  if (!saved) {
    for (const tool of TOOLS) {
      const { waiting } = await readUnfinished(options.states[tool]);
      plan[tool] = plan[tool].filter(id => waiting.includes(id));
    }
  }
  return plan;
}

/** The plan is about to be carried out; from here the queues' own state says what is left. */
export async function settleCrashResume(memoryFile: string): Promise<void> {
  const { once } = await readMemory(memoryFile);
  await writeMemory(memoryFile, { once, pending: emptyResumePlan() });
}

async function readUnfinished(
  file: string
): Promise<{ running: string[]; waiting: string[]; paused: boolean }> {
  const left = { running: [] as string[], waiting: [] as string[], paused: false };
  try {
    const state = JSON.parse(await readFile(file, 'utf8')) as { jobs?: unknown } | null;
    for (const value of Array.isArray(state?.jobs) ? state.jobs : []) {
      const job = value as { id?: unknown; status?: unknown; paused?: unknown } | null;
      if (typeof job?.id !== 'string' || typeof job.status !== 'string') continue;
      if (RUNNING.has(job.status)) {
        left.running.push(job.id);
        if (job.paused === true) left.paused = true;
      } else if (job.status === 'queued') left.waiting.push(job.id);
    }
  } catch {
    // No list, or one that cannot be read: nothing to go on with.
  }
  return left;
}

function ids(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((id): id is string => typeof id === 'string').slice(-MAX_REMEMBERED)
    : [];
}

async function readMemory(file: string): Promise<ResumeMemory> {
  const memory: ResumeMemory = { once: [], pending: emptyResumePlan() };
  try {
    const stored = JSON.parse(await readFile(file, 'utf8')) as Partial<ResumeMemory> | null;
    memory.once = ids(stored?.once);
    for (const tool of TOOLS) memory.pending[tool] = ids(stored?.pending?.[tool]);
  } catch {
    // The first restart, or a file cut short by the crash itself.
  }
  return memory;
}

async function writeMemory(file: string, memory: ResumeMemory): Promise<boolean> {
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(
      temporary,
      JSON.stringify({ ...memory, once: memory.once.slice(-MAX_REMEMBERED) }),
      { encoding: 'utf8', mode: 0o600 }
    );
    await replaceFile(temporary, file);
    return true;
  } catch {
    return false;
  } finally {
    await unlink(temporary).catch(() => {});
  }
}
