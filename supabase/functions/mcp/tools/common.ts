/** Pieces the tools share: schemas said once, pages, and finding things by the names people use. */
import { ToolError } from '../access.ts';
import type { InputSchema } from '../input-schema.ts';
import type { Args, ToolContext } from '../tool.ts';

export const UUID = '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
const UUID_RE = new RegExp(UUID, 'u');
export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID_RE.test(value);

export const id = (description: string): InputSchema => ({
  type: 'string',
  pattern: UUID,
  description
});
export const ids = (description: string, maxItems = 100): InputSchema => ({
  type: 'array',
  items: { type: 'string', pattern: UUID },
  minItems: 1,
  maxItems,
  description
});
export const words = (description: string, maxLength = 200): InputSchema => ({
  type: 'string',
  minLength: 1,
  maxLength,
  description
});
export const day = (description: string): InputSchema => ({
  type: 'string',
  pattern: '^\\d{4}-\\d{2}-\\d{2}$',
  description
});
export const limit = (maximum: number): InputSchema => ({
  type: 'integer',
  minimum: 1,
  maximum,
  description: `How many at once, up to ${maximum}. 25 when left out.`
});
export const CURSOR: InputSchema = {
  type: 'string',
  maxLength: 2000,
  description: 'next_cursor of the previous answer, to read on from there.'
};
export const TIMEZONE: InputSchema = {
  type: 'string',
  maxLength: 60,
  pattern: '^[A-Za-z0-9_+/-]+$',
  description: 'IANA time zone of the person. Europe/Kyiv when left out.'
};

export type Row = Record<string, unknown>;
export const isRow = (value: unknown): value is Row =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
export const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.filter(isRow) : []);

/** The named fields of a row under the names of the answer, without the empty ones. */
export function pick(row: Row, fields: Readonly<Record<string, string>>): Row {
  const picked: Row = {};
  for (const [to, from] of Object.entries(fields)) {
    const value = row[from];
    if (value === undefined || value === null || (Array.isArray(value) && value.length === 0))
      continue;
    picked[to] = value;
  }
  return picked;
}

export const pageSize = (args: Args): number => (args.limit as number | undefined) ?? 25;

export function toCursor(value: Row | null | undefined): Row {
  if (!value) return {};
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  return { next_cursor: btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join('')) };
}

/** The cursor's own fields as text; a cursor that is not one of ours is a plain mistake. */
export function fromCursor(args: Args): Record<string, string> | null {
  if (args.cursor === undefined) return null;
  try {
    const value: unknown = JSON.parse(
      new TextDecoder().decode(
        Uint8Array.from(atob(args.cursor as string), char => char.charCodeAt(0))
      )
    );
    if (!isRow(value)) throw new Error('not a cursor');
    return Object.fromEntries(
      Object.entries(value)
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
        .slice(0, 8)
    );
  } catch {
    throw new ToolError('INVALID_ARGUMENTS', 'cursor: use next_cursor of the previous answer');
  }
}

export function timezoneOf(args: Args): string {
  const zone = (args.timezone as string | undefined) ?? 'Europe/Kyiv';
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return zone;
  } catch {
    throw new ToolError('INVALID_ARGUMENTS', 'timezone: is not a known time zone');
  }
}

/** Only a space on Soty's own storage is changed; one on Google Drive is read. */
export function requireSotyStorage(context: ToolContext): void {
  if (context.space.storage !== 'r2') throw new ToolError('STORAGE_BACKEND_MISMATCH');
}

/** As people say a name: a buyer «Olena K» is kept as «Olena_K». */
const spoken = (name: string) =>
  name
    .normalize('NFC')
    .trim()
    .toLocaleLowerCase()
    .replace(/[\s_]+/gu, ' ');
const same = (a: unknown, b: string) => typeof a === 'string' && spoken(a) === spoken(b);

/** One row by its id or by one of its names, and never a guess between two. */
export function findOne(
  what: string,
  list: readonly Row[],
  wanted: string,
  names: (row: Row) => unknown[]
): Row {
  const found = list.filter(
    row => row.id === wanted || names(row).some(name => same(name, wanted))
  );
  if (found.length === 1) return found[0]!;
  const choices = (found.length ? found : list)
    .slice(0, 30)
    .map(row => ({ id: String(row.id), name: String(names(row)[0]) }));
  throw new ToolError(
    found.length ? 'AMBIGUOUS_NAME' : 'NOT_FOUND',
    found.length
      ? `Several match this ${what}. Ask the person which one, and use its id from choices.`
      : `There is no such ${what}.${choices.length ? ' There are those in choices, up to 30.' : ''}`,
    null,
    choices
  );
}

export async function dictionaries(
  context: ToolContext
): Promise<{ offers: Row[]; buyers: Row[] }> {
  const value = await context.rpc<Row>('list_launch_dictionaries', { p_team: context.space.id });
  return { offers: rows(value?.offers), buyers: rows(value?.buyers) };
}

/** Every ad account of the space with the label people know it by: «Name-123». */
export async function adAccounts(context: ToolContext): Promise<Row[]> {
  const accounts = rows(await context.rpc('list_team_accounts', { p_team: context.space.id }));
  return accounts.flatMap(account =>
    rows(account.agents).map(agent => ({
      id: agent.id,
      account_id: account.id,
      social: account.name,
      agent_id: agent.agent_id,
      label: `${String(account.name)}-${String(agent.agent_id).slice(-3)}`,
      ...(isRow(agent.availability) ? { state: agent.availability.status } : {})
    }))
  );
}

export async function assignees(context: ToolContext): Promise<Row[]> {
  return rows(await context.rpc('list_launch_assignees', { p_team: context.space.id })).map(
    row => ({
      id: row.user_id,
      name: row.display_name
    })
  );
}

/** A member by id or name; «me» is the person the key belongs to. */
export async function assigneeId(context: ToolContext, wanted: string): Promise<string> {
  if (wanted === 'me') return context.person;
  return String(findOne('person', await assignees(context), wanted, row => [row.name]).id);
}

/** A file by its id or its exact name, with or without the extension. */
export async function findFile(context: ToolContext, wanted: string): Promise<Row> {
  const byName = async (query: string) => {
    const found = await context.rpc<Row>('search_materials', {
      p_team: context.space.id,
      p_query: query,
      p_page_size: 50,
      p_recursive: true
    });
    return rows(found?.items);
  };
  if (isUuid(wanted)) {
    if (context.space.storage !== 'r2')
      throw new ToolError(
        'NOT_FOUND',
        'The files of this space are on Google Drive: name the file by its exact name, not by id.'
      );
    const [known] = rows(
      await context.rpc('service_read_space_materials', {
        p_team: context.space.id,
        p_ids: [wanted]
      })
    );
    if (!known) throw new ToolError('NOT_FOUND', `There is no file ${wanted} in this space.`);
    return known;
  }
  return findOne('file', await byName(wanted), wanted, row => [
    row.name,
    String(row.name).replace(/\.[^.]+$/u, '')
  ]);
}
