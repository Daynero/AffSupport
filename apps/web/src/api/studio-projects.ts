/**
 * A person's Studio projects on the server (087): the four functions of
 * `20270111100000_studio_projects.sql`, as the Studio's store uses them (studio/project/sync.ts).
 *
 * `owner` goes with every call and the server refuses it when somebody else is signed in by
 * then: what one account left waiting in this browser never lands in another one.
 */

import { TeamApiError, untypedTeamRpcIfPresent } from './team';

/** The server has no such functions (an older one): the projects stay in this browser. */
export class ProjectServerMissing extends Error {}
/** The server does not take this, however often it is asked: too large, or not allowed. */
export class ProjectRefused extends Error {}

/** A project on the server as the list of changes tells of it. */
export interface ProjectChange {
  id: string;
  tool: string;
  revision: number;
  /** The number of the change: asking for what came after it starts the next list. */
  seq: number;
  /** The browser that made it. */
  device: string;
  removed: boolean;
  /** What the list shows of it, as that browser wrote it. */
  summary: unknown;
}

export interface ServerProject extends Omit<ProjectChange, 'removed'> {
  data: unknown;
}

export type ProjectSaveAnswer =
  | { state: 'saved'; revision: number }
  /** Nothing was written: the server is at `revision`, by `device`. */
  | { state: 'conflict'; revision: number; device: string; removed: boolean };

export interface ProjectServer {
  /** What changed after the change `seq`, oldest first; a long list comes in parts. */
  changes(after: number): Promise<ProjectChange[]>;
  /** Null when there is none, or it was removed. */
  open(id: string): Promise<ServerProject | null>;
  /** `base`: the server's revision that this one was made from; 0 for a new project. */
  save(project: {
    id: string;
    base: number;
    tool: string;
    summary: unknown;
    data: unknown;
  }): Promise<ProjectSaveAnswer>;
  remove(id: string): Promise<void>;
}

/** A request that says nothing for this long is taken for no connection. */
const REQUEST_WAIT_MS = 20_000;

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function parsed(text: unknown): unknown {
  try {
    return typeof text === 'string' ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

function projectOf(row: unknown): Omit<ProjectChange, 'removed'> {
  if (!isRow(row)) throw new ProjectRefused('INVALID_RESPONSE');
  const revision = Number(row.revision);
  const seq = Number(row.seq);
  const { id, tool, device } = row;
  if (
    typeof id !== 'string' ||
    typeof tool !== 'string' ||
    typeof device !== 'string' ||
    !Number.isSafeInteger(revision) ||
    !Number.isSafeInteger(seq)
  )
    throw new ProjectRefused('INVALID_RESPONSE');
  return { id, tool, device, revision, seq, summary: parsed(row.summary) };
}

async function call(name: string, args: Record<string, unknown>): Promise<unknown> {
  let answer: Awaited<ReturnType<typeof untypedTeamRpcIfPresent>>;
  try {
    answer = await untypedTeamRpcIfPresent(name, args, {
      signal: AbortSignal.timeout(REQUEST_WAIT_MS)
    });
  } catch (error) {
    if (error instanceof TeamApiError && !error.retryable) throw new ProjectRefused(error.code);
    throw error;
  }
  if (!answer.present) throw new ProjectServerMissing(name);
  return answer.data;
}

async function rows(name: string, args: Record<string, unknown>): Promise<unknown[]> {
  const data = await call(name, args);
  if (!Array.isArray(data)) throw new ProjectRefused('INVALID_RESPONSE');
  return data;
}

export function projectServer(owner: string, teamId: string, device: string): ProjectServer {
  const whose = { p_owner: owner, p_team: teamId };
  return {
    async changes(after) {
      const list = await rows('studio_projects', { ...whose, p_after: after });
      return list.map(row => ({ ...projectOf(row), removed: isRow(row) && row.removed === true }));
    },

    async open(id) {
      const [row] = await rows('studio_project', { ...whose, p_id: id });
      return row === undefined
        ? null
        : { ...projectOf(row), data: isRow(row) ? parsed(row.data) : null };
    },

    async save({ id, base, tool, summary, data }) {
      const answer = await call('studio_project_save', {
        ...whose,
        p_id: id,
        p_base: base,
        p_tool: tool,
        p_summary: JSON.stringify(summary),
        p_data: JSON.stringify(data),
        p_device: device
      });
      const revision = isRow(answer) ? Number(answer.revision) : NaN;
      if (!isRow(answer) || !Number.isSafeInteger(revision))
        throw new ProjectRefused('INVALID_RESPONSE');
      return answer.state === 'saved'
        ? { state: 'saved', revision }
        : {
            state: 'conflict',
            revision,
            device: String(answer.device),
            removed: answer.removed === true
          };
    },

    async remove(id) {
      await call('studio_project_remove', { ...whose, p_id: id, p_device: device });
    }
  };
}
