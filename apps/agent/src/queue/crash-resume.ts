import { randomUUID } from 'node:crypto';
import { access, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { replaceFile } from '../files/replace-file.js';

/**
 * What the queues were doing when the agent stopped without anyone asking it to, so they go on
 * without anyone pressing Start again.
 *
 * The disk decides, not the reason this process was started for. A crash is followed by a
 * restart, but just as well by a new build, an installer or the next sign-in after a power cut.
 * The one stop after which waiting files stay waiting is a person quitting Soty, and the host
 * leaves a mark for exactly that (`QUIT_MARK_NAME`).
 *
 * Three rules keep a crash from turning into a loop or a surprise:
 * - a job that was running is started again once. If the agent dies on it a second time, that
 *   file may be the reason, and it stays «interrupted» while the rest of the queue goes on;
 * - a queue the person had paused stays where it stands;
 * - the plan is on disk until it is carried out, so a second crash on the way does not lose it.
 */
export type ResumableTool = 'compression' | 'transcription' | 'stitcher';
export type ResumePlan = Record<ResumableTool, string[]>;

/** Written by both hosts when a person quits: Launcher.swift and TrayApplication.cs. */
export const QUIT_MARK_NAME = 'quit-by-person';

const TOOLS: readonly ResumableTool[] = ['compression', 'transcription', 'stitcher'];
const RUNNING = new Set(['processing', 'running']);
const MAX_REMEMBERED = 500;

interface ResumeMemory {
  /** Running jobs already started again after a crash. */
  once: string[];
  pending: ResumePlan;
}

interface Unfinished {
  running: string[];
  waiting: string[];
  paused: boolean;
}

export function emptyResumePlan(): ResumePlan {
  return { compression: [], transcription: [], stitcher: [] };
}

export function hasResumeWork(plan: ResumePlan): boolean {
  return TOOLS.some(tool => plan[tool].length > 0);
}

/**
 * Reads the queues as the dead agent left them. Call before anything saves them again: the
 * first save of this process turns «processing» into «interrupted» and «queued» into «ready».
 */
export async function planCrashResume(options: {
  /** The host says it is replacing an agent that stopped by itself. */
  restarted: boolean;
  /** Run by a host that leaves the quit mark; without one a missing mark says nothing. */
  hosted: boolean;
  states: Record<ResumableTool, string>;
  memoryFile: string;
  quitMark: string;
}): Promise<ResumePlan> {
  const quit = await exists(options.quitMark);
  // The memory is written by every hosted start, so its absence means that the last agent here
  // was older than the mark, and its «processing» may be from a quit months ago.
  const cutOff =
    options.restarted || (options.hosted && !quit && (await exists(options.memoryFile)));
  if (quit) await unlink(options.quitMark).catch(() => {});
  if (!cutOff) {
    if (options.hosted) {
      await writeMemory(options.memoryFile, { once: [], pending: emptyResumePlan() });
    } else await unlink(options.memoryFile).catch(() => {});
    return emptyResumePlan();
  }
  const left = emptyUnfinished();
  for (const tool of TOOLS) left[tool] = await readUnfinished(options.states[tool]);
  const { memory, saved } = await remember(options.memoryFile, left);
  const plan = memory.pending;
  // Without the memory «once» cannot be kept, and a file that kills the agent would do it for
  // ever. The waiting ones are still safe: each becomes a running one first.
  if (!saved) {
    for (const tool of TOOLS) plan[tool] = plan[tool].filter(id => left[tool].waiting.includes(id));
  }
  return plan;
}

/**
 * Before an agent leaves: what is unfinished now. Stopping the queues rewrites their rows as
 * cancelled, failed or ready, and nothing in those says they were cut off. A stop like this is
 * no fault of the file being worked on, so it does not use up the one retry after a crash.
 * `released` are the compressions a lost media engine has already taken out of the queue; the
 * file it was lost on does use it up.
 */
export async function noteUnfinishedWork(options: {
  memoryFile: string;
  jobs: Record<ResumableTool, readonly unknown[]>;
  released?: readonly { id: string; running: boolean }[];
}): Promise<void> {
  const left = emptyUnfinished();
  for (const tool of TOOLS) {
    const { running, waiting, paused } = unfinishedOf(options.jobs[tool]);
    left[tool] = { running: [], waiting: [...running, ...waiting], paused };
  }
  for (const { id, running } of options.released ?? []) {
    (running ? left.compression.running : left.compression.waiting).push(id);
  }
  if (!TOOLS.some(tool => left[tool].running.length || left[tool].waiting.length)) return;
  await remember(options.memoryFile, left);
}

/** One tool's plan is about to be carried out; from here its own state says what is left. */
export async function settleCrashResume(memoryFile: string, tool: ResumableTool): Promise<void> {
  const memory = await readMemory(memoryFile);
  memory.pending[tool] = [];
  await writeMemory(memoryFile, memory);
}

/**
 * Carries the plan out. A new agent often answers before it can work: the media engine is still
 * being checked, an update holds new tasks, the drive that fell off is not mounted yet. Starting
 * then is refused once and for all, so it waits; the plan stays on disk meanwhile.
 */
export async function carryOutCrashResume(options: {
  plan: ResumePlan;
  memoryFile: string;
  /** Whether new work would be accepted now; `leaving` ends the wait for good. */
  ready: () => boolean;
  leaving: () => boolean;
  sources: (tool: ResumableTool, ids: string[]) => string[];
  start: Record<ResumableTool, (ids: string[]) => Promise<number>>;
  onError: (error: unknown) => void;
  everyMs?: number;
  sourceWaitMs?: number;
}): Promise<{ refused: number } | null> {
  const everyMs = options.everyMs ?? 1000;
  const until = async (done: () => boolean | Promise<boolean>, limitMs = Infinity) => {
    const since = Date.now();
    while (!options.leaving() && !(await done())) {
      if (Date.now() - since >= limitMs) return;
      await new Promise<void>(resolve => {
        setTimeout(resolve, everyMs).unref();
      });
    }
  };
  const files = TOOLS.flatMap(tool => options.sources(tool, options.plan[tool]));
  await until(
    async () => (await Promise.all(files.map(exists))).every(Boolean),
    options.sourceWaitMs ?? 60_000
  );
  let refused = 0;
  for (const tool of TOOLS) {
    const ids = options.plan[tool];
    if (!ids.length) continue;
    await until(options.ready);
    if (options.leaving()) return null;
    await settleCrashResume(options.memoryFile, tool);
    // Together first; one file that cannot start must not hold back the others.
    try {
      const started = await options.start[tool](ids);
      if (started > 0 || ids.length === 1) {
        refused += ids.length - started;
        continue;
      }
    } catch (error) {
      if (ids.length === 1) {
        refused += 1;
        options.onError(error);
        continue;
      }
    }
    for (const id of ids) {
      try {
        if (!(await options.start[tool]([id]))) refused += 1;
      } catch (error) {
        // The row stays in the list and can be started by hand, as before.
        refused += 1;
        options.onError(error);
      }
    }
  }
  return { refused };
}

async function remember(
  file: string,
  left: Record<ResumableTool, Unfinished>
): Promise<{ memory: ResumeMemory; saved: boolean }> {
  const before = await readMemory(file);
  const tried = new Set(before.once);
  const memory: ResumeMemory = { once: [], pending: emptyResumePlan() };
  const once = new Set<string>();
  for (const tool of TOOLS) {
    const { running, waiting, paused } = left[tool];
    const planned = before.pending[tool];
    // Only a file still in play is remembered as tried: one that finished may be run anew.
    for (const id of [...running, ...planned]) if (tried.has(id)) once.add(id);
    if (paused) continue;
    const again = running.filter(id => !tried.has(id));
    for (const id of again) once.add(id);
    memory.pending[tool] = [...new Set([...planned, ...again, ...waiting])];
  }
  memory.once = [...once];
  return { memory, saved: await writeMemory(file, memory) };
}

function emptyUnfinished(): Record<ResumableTool, Unfinished> {
  const none = (): Unfinished => ({ running: [], waiting: [], paused: false });
  return { compression: none(), transcription: none(), stitcher: none() };
}

function unfinishedOf(jobs: unknown): Unfinished {
  const left: Unfinished = { running: [], waiting: [], paused: false };
  for (const value of Array.isArray(jobs) ? jobs : []) {
    const job = value as { id?: unknown; status?: unknown; paused?: unknown } | null;
    if (typeof job?.id !== 'string' || typeof job.status !== 'string') continue;
    if (RUNNING.has(job.status)) {
      left.running.push(job.id);
      if (job.paused === true) left.paused = true;
    } else if (job.status === 'queued') left.waiting.push(job.id);
  }
  return left;
}

async function readUnfinished(file: string): Promise<Unfinished> {
  try {
    const state = JSON.parse(await readFile(file, 'utf8')) as { jobs?: unknown } | null;
    return unfinishedOf(state?.jobs);
  } catch {
    // No list, or one that cannot be read: nothing to go on with.
    return unfinishedOf([]);
  }
}

async function exists(file: string): Promise<boolean> {
  return access(file).then(
    () => true,
    () => false
  );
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
