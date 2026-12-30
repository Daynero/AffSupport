/** Where the agent starts: what the key opens, and what one space holds. */
import type { Args, Tool, ToolContext } from '../tool.ts';
import {
  adAccounts,
  assignees,
  CURSOR,
  dictionaries,
  fromCursor,
  isRow,
  limit,
  pageSize,
  pick,
  rows,
  toCursor,
  type Row
} from './common.ts';

/** Said to the agent before it promises the person something this server has no tool for. */
export const NOT_HERE = [
  'editing videos in Studio, transcribing, translating and anything else that spends cells',
  'payments and tariffs',
  'members and their rights',
  'deleting a space, an account or anything for good',
  'making or changing access keys'
];

const getContext: Tool = {
  name: 'get_context',
  title: 'What this access opens',
  description:
    'Call this first. Says which Soty spaces the key opens, whether it only reads or also changes things, and what cannot be done here.',
  level: 'read',
  spaced: false,
  properties: {},
  run: async (_args, context) => ({
    data: {
      access: context.access.level === 'write' ? 'reads and changes' : 'only reads',
      now: context.now.toISOString(),
      spaces: context.access.spaces.map(space => ({
        id: space.id,
        name: space.name,
        role: space.role,
        ...(space.storage === 'r2'
          ? {}
          : { files: 'on Google Drive: they are read here, not changed or generated' })
      })),
      not_available_here: NOT_HERE
    }
  })
};

async function labels(context: ToolContext, scope: string): Promise<Row[]> {
  const list = rows(
    await context.rpc('list_team_labels', { p_team: context.space.id, p_scope: scope })
  );
  return list.map(row => pick(row, { id: 'id', name: 'name', color: 'color' }));
}

const getSpace: Tool = {
  name: 'get_space',
  title: 'What a space holds',
  description:
    'The offers, buyers, ad accounts, people and labels of one space with their ids. Other tools take these ids or the exact names.',
  level: 'read',
  spaced: true,
  properties: {},
  run: async (_args, context) => {
    const [{ offers, buyers }, accounts, people, taskLabels] = await Promise.all([
      dictionaries(context),
      adAccounts(context),
      assignees(context),
      labels(context, 'task')
    ]);
    const named = (list: Row[]) => list.map(row => pick(row, { id: 'id', name: 'value' }));
    return {
      data: {
        space: { id: context.space.id, name: context.space.name, role: context.space.role },
        offers: named(offers),
        buyers: named(buyers),
        ad_accounts: accounts.map(row =>
          pick(row, { id: 'id', name: 'label', agent_id: 'agent_id', state: 'state' })
        ),
        people: people.map(row => ({ ...row, ...(row.id === context.person ? { me: true } : {}) })),
        task_labels: taskLabels
      }
    };
  }
};

const listActivity: Tool = {
  name: 'list_activity',
  title: 'History of a space',
  description:
    'Who did what in the space, newest first. Only its owner and administrators may read it. via=agent marks what an agent did for a person.',
  level: 'read',
  spaced: true,
  properties: { limit: limit(100), cursor: CURSOR },
  run: async (args: Args, context) => {
    const size = pageSize(args);
    const events = rows(
      await context.rpc('list_team_audit_events', {
        p_team: context.space.id,
        p_limit: size,
        p_before: fromCursor(args)?.before ?? null
      })
    );
    const last = events.at(-1);
    return {
      data: {
        events: events.map(row =>
          pick(row, {
            at: 'occurred_at',
            who: 'actor_label',
            action: 'action',
            about: 'subject_label',
            details: 'target',
            result: 'result',
            error: 'error_code'
          })
        ),
        ...(events.length === size && last ? toCursor({ before: last.occurred_at }) : {})
      }
    };
  }
};

const listStudio: Tool = {
  name: 'list_studio_projects',
  title: 'Studio projects',
  description:
    'Video projects the person has in Studio of this space: names and when they changed. Editing them is done in Soty.',
  level: 'read',
  spaced: true,
  properties: {},
  run: async (_args, context) => {
    const projects = rows(
      await context.rpc('studio_projects', { p_team: context.space.id, p_after: 0 })
    );
    return {
      data: {
        projects: projects
          .filter(row => row.removed !== true)
          .map(row => ({ id: row.id, tool: row.tool, ...summaryOf(row.summary) }))
      }
    };
  }
};

/** The page keeps its own summary as text; only its name and day are for the agent. */
function summaryOf(value: unknown): Row {
  try {
    const summary: unknown = JSON.parse(String(value));
    return isRow(summary)
      ? pick(summary, { name: 'name', title: 'title', changed_at: 'updatedAt' })
      : {};
  } catch {
    return {};
  }
}

export const contextTools: readonly Tool[] = [getContext, getSpace, listActivity, listStudio];
