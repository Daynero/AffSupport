/** Product catalogs: their links, their state, and when they update. */
import { ToolError } from '../access.ts';
import type { Tool, ToolContext } from '../tool.ts';
import {
  CURSOR,
  findOne,
  fromCursor,
  limit,
  pageSize,
  pick,
  rows,
  toCursor,
  words,
  type Row
} from './common.ts';

const catalogsOf = async (context: ToolContext): Promise<Row[]> =>
  rows(await context.rpc('list_team_product_catalogs', { p_team: context.space.id }));

const shown = (row: Row): Row => ({
  ...pick(row, {
    id: 'catalog_id',
    name: 'name',
    url: 'sheet_url',
    video: 'video_name',
    folder: 'folder_name',
    products: 'product_count',
    made_at: 'created_at',
    updated_at: 'last_updated_at',
    updates: 'update_count',
    updates_every: 'update_interval',
    next_update_at: 'next_run_at',
    stage: 'update_stage',
    last_error: 'last_update_error'
  }),
  updating_now: row.update_pending === true
});

const listCatalogs: Tool = {
  name: 'list_catalogs',
  title: 'Catalogs',
  description:
    'Product catalogs of the space, newest first: name, feed link, number of products, when each was updated and will be, whether an update runs now and the last error.',
  level: 'read',
  spaced: true,
  properties: {
    search: words('Part of the catalog name, or its id.'),
    limit: limit(100),
    cursor: CURSOR
  },
  run: async (args, context) => {
    const wanted = (args.search as string | undefined)?.trim().toLocaleLowerCase();
    const list = (await catalogsOf(context))
      .filter(
        row =>
          !wanted ||
          row.catalog_id === wanted ||
          [row.name, ...(Array.isArray(row.name_aliases) ? row.name_aliases : [])].some(name =>
            String(name).toLocaleLowerCase().includes(wanted)
          )
      )
      .sort((a, b) => (String(a.created_at) < String(b.created_at) ? 1 : -1));
    const from = Math.max(0, Number(fromCursor(args)?.from ?? 0) || 0);
    const until = from + pageSize(args);
    return {
      data: {
        total: list.length,
        catalogs: list.slice(from, until).map(shown),
        ...(until < list.length ? toCursor({ from: String(until) }) : {})
      }
    };
  }
};

const updateCatalogs: Tool = {
  name: 'update_catalogs',
  title: 'Update catalogs',
  description:
    'Updates catalogs now, or sets how often they update by themselves. An update changes what each catalog is set up to change in Soty and keeps its link. Give action=now or action=schedule.',
  level: 'write',
  spaced: true,
  properties: {
    action: { type: 'string', enum: ['now', 'schedule'], description: 'What to do.' },
    catalogs: {
      type: 'array',
      items: { type: 'string', minLength: 1, maxLength: 260 },
      minItems: 1,
      maxItems: 100,
      description: 'Catalogs: ids or exact names.'
    },
    every: {
      type: 'string',
      pattern: '^(?:off|1d|1w|[1-9]\\d{0,2}h)$',
      description: 'For schedule: hours like 6h (up to 720h), 1d, 1w, or off.'
    }
  },
  required: ['action', 'catalogs'],
  run: async (args, context) => {
    if (args.action === 'schedule' && args.every === undefined)
      throw new ToolError('INVALID_ARGUMENTS', 'every: is needed for schedule');
    const list = (await catalogsOf(context)).map(row => ({ ...row, id: row.catalog_id }) as Row);
    const chosen = [
      ...new Set(
        (args.catalogs as string[]).map(wanted =>
          String(findOne('catalog', list, wanted, row => [row.name]).id)
        )
      )
    ];
    if (args.action === 'schedule') {
      await context.rpc('set_team_catalog_update_interval', {
        p_team: context.space.id,
        p_catalogs: chosen,
        p_interval: args.every === 'off' ? null : args.every
      });
      return { data: { done: true, catalogs: chosen.length }, ref: { catalogs: chosen } };
    }
    const accepted = await context.rpc('run_team_catalog_update_now', {
      p_team: context.space.id,
      p_catalogs: chosen
    });
    return {
      data: {
        done: true,
        asked: chosen.length,
        accepted,
        next: 'The work goes on in Soty. list_catalogs shows updating_now and the last error.'
      },
      ref: { catalogs: chosen }
    };
  }
};

export const catalogTools: readonly Tool[] = [listCatalogs, updateCatalogs];
