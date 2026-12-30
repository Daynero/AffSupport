/** Tasks of a space. Deleting one is for good, so there is no tool for it. */
import { ToolError } from '../access.ts';
import type { InputSchema } from '../input-schema.ts';
import type { Args, Tool, ToolContext } from '../tool.ts';
import {
  assigneeId,
  CURSOR,
  day,
  findFile,
  findOne,
  fromCursor,
  id,
  isRow,
  limit,
  pageSize,
  pick,
  rows,
  toCursor,
  words,
  type Row
} from './common.ts';

const STATUS: InputSchema = {
  type: 'string',
  enum: ['todo', 'in_progress', 'done'],
  description: 'Status of the task.'
};
const LABELS: InputSchema = {
  type: 'array',
  items: { type: 'string', minLength: 1, maxLength: 100 },
  maxItems: 20,
  description: 'Labels: ids or exact names from get_space.'
};

const shown = (row: Row): Row => ({
  ...pick(row, {
    id: 'id',
    title: 'title',
    note: 'note',
    status: 'status',
    date: 'task_date',
    created_at: 'created_at',
    done_at: 'completed_at',
    files: 'attachment_count'
  }),
  // The name stays on the row after the person is taken off the task.
  ...(row.assignee_id ? { assignee: row.assignee_label_snapshot } : {}),
  ...(Number(row.progress_max) > 0
    ? { progress: `${String(row.progress_value)}/${String(row.progress_max)}` }
    : {}),
  ...(rows(row.labels).length ? { labels: rows(row.labels).map(label => label.name) } : {})
});

async function labelIds(context: ToolContext, wanted: unknown): Promise<string[]> {
  if (!Array.isArray(wanted) || !wanted.length) return [];
  const known = rows(
    await context.rpc('list_team_labels', { p_team: context.space.id, p_scope: 'task' })
  );
  return wanted.map(one => String(findOne('label', known, String(one), row => [row.name]).id));
}

const listTasks: Tool = {
  name: 'list_tasks',
  title: 'Tasks',
  description: 'Tasks of the space, newest first, with status, person, date, progress and labels.',
  level: 'read',
  spaced: true,
  properties: {
    status: STATUS,
    assignee: words('Only tasks of this person: id, name, «me», or «nobody».'),
    labels: LABELS,
    limit: limit(100),
    cursor: CURSOR
  },
  run: async (args, context) => {
    const size = pageSize(args);
    const labels = await labelIds(context, args.labels);
    const nobody = args.assignee === 'nobody';
    const list = rows(
      await context.rpc('list_team_tasks', {
        p_team: context.space.id,
        p_cursor: fromCursor(args)?.id ?? null,
        p_page_size: size,
        p_status: args.status ?? null,
        ...(labels.length ? { p_labels: labels } : {}),
        ...(nobody
          ? { p_unassigned: true }
          : args.assignee === undefined
            ? {}
            : { p_assignee: await assigneeId(context, args.assignee as string) })
      })
    );
    const last = list.at(-1);
    return {
      data: {
        tasks: list.map(shown),
        ...(list.length === size && last ? toCursor({ id: last.id }) : {})
      }
    };
  }
};

async function taskOf(context: ToolContext, task: unknown): Promise<Row> {
  const found = await context.rpc<Row>('get_team_task', {
    p_team: context.space.id,
    p_task: task,
    p_attachment_cursor: null,
    p_attachment_page_size: 100
  });
  if (!isRow(found) || !isRow(found.task)) throw new ToolError('NOT_FOUND');
  return found;
}

const getTask: Tool = {
  name: 'get_task',
  title: 'One task',
  description: 'One task with its whole note and its files.',
  level: 'read',
  spaced: true,
  properties: { task: id('Task id.') },
  required: ['task'],
  run: async (args, context) => {
    const found = await taskOf(context, args.task);
    return {
      data: {
        ...shown(found.task as Row),
        updated_at: (found.task as Row).updated_at,
        files: rows(found.attachments).map(file =>
          pick(file, { id: 'materialId', name: 'name', kind: 'category', state: 'availability' })
        )
      }
    };
  }
};

/** The fields a new task is not made with and an old one is changed by. */
async function patchOf(args: Args, context: ToolContext): Promise<Row> {
  const patch: Row = {};
  if (args.title !== undefined) patch.title = args.title;
  if (args.note !== undefined) patch.note = args.note === '' ? null : args.note;
  if (args.status !== undefined) patch.status = args.status;
  if (args.date !== undefined) patch.dateOn = args.date;
  if (args.progress_max !== undefined) patch.progressMax = args.progress_max;
  if (args.progress_value !== undefined) patch.progressValue = args.progress_value;
  if (args.assignee !== undefined)
    patch.assigneeId =
      args.assignee === 'nobody' ? null : await assigneeId(context, args.assignee as string);
  return patch;
}

const saveTask: Tool = {
  name: 'save_task',
  title: 'Make or change a task',
  description:
    'Without task makes a new one (title is needed); with task changes only what you give. Deleting tasks is left to the person.',
  level: 'write',
  spaced: true,
  properties: {
    task: id('Task to change. Leave out to make a new one.'),
    title: words('Title.', 160),
    note: { type: 'string', maxLength: 10_000, description: 'Description. Empty text clears it.' },
    status: STATUS,
    assignee: words('Person: id, name, «me», or «nobody».'),
    date: day('Date of the task.'),
    progress_max: { type: 'integer', minimum: 1, maximum: 10_000, description: 'Pieces to do.' },
    progress_value: { type: 'integer', minimum: 0, maximum: 10_000, description: 'Pieces done.' },
    add_labels: LABELS,
    remove_labels: LABELS,
    add_files: {
      type: 'array',
      items: { type: 'string', minLength: 1, maxLength: 260 },
      minItems: 1,
      maxItems: 50,
      description: 'Files of the space to attach: ids or exact names.'
    },
    remove_files: {
      type: 'array',
      items: { type: 'string', pattern: id('').pattern! },
      minItems: 1,
      maxItems: 50,
      description: 'Ids of attached files to detach. The files stay in the space.'
    }
  },
  run: async (args, context) => {
    const team = context.space.id;
    if (args.task === undefined && args.title === undefined)
      throw new ToolError('INVALID_ARGUMENTS', 'title: is needed for a new task');
    // Everything named is found before anything is written.
    const patch = await patchOf(args, context);
    const [add, remove] = [
      await labelIds(context, args.add_labels),
      await labelIds(context, args.remove_labels)
    ];
    const files: string[] = [];
    for (const wanted of (args.add_files as string[] | undefined) ?? [])
      files.push(String((await findFile(context, wanted)).id));

    let task = args.task as string | undefined;
    if (task === undefined) {
      const made = await context.rpc<Row>('create_team_task_once', {
        p_team: team,
        p_request: await context.requestKey('task'),
        p_title: patch.title,
        p_note: patch.note ?? null,
        p_assignee: patch.assigneeId ?? null,
        p_initial_material: null
      });
      task = String(made.id);
      for (const field of ['title', 'note', 'assigneeId']) delete patch[field];
    }
    if (Object.keys(patch).length)
      await context.rpc('update_team_task', { p_team: team, p_task: task, p_patch: patch });
    for (const label of add)
      await context.rpc('attach_team_task_label', { p_team: team, p_task: task, p_label: label });
    for (const label of remove)
      await context.rpc('detach_team_task_label', { p_team: team, p_task: task, p_label: label });
    if (files.length)
      await context.rpc('attach_team_task_materials', {
        p_team: team,
        p_task: task,
        p_materials: [...new Set(files)]
      });
    for (const file of (args.remove_files as string[] | undefined) ?? [])
      await context.rpc('detach_team_task_material', {
        p_team: team,
        p_task: task,
        p_material: file
      });
    return { data: { done: true, task }, ref: { task } };
  }
};

export const taskTools: readonly Tool[] = [listTasks, getTask, saveTask];
