/** Accounts, their ad accounts, and the money people write down for them. */
import { ToolError } from '../access.ts';
import type { InputSchema } from '../input-schema.ts';
import type { Args, Tool, ToolContext } from '../tool.ts';
import {
  adAccounts,
  day,
  findOne,
  isRow,
  pick,
  rows,
  TIMEZONE,
  timezoneOf,
  words,
  type Row
} from './common.ts';

const accountsOf = async (context: ToolContext): Promise<Row[]> =>
  rows(await context.rpc('list_team_accounts', { p_team: context.space.id }));

const listAccounts: Tool = {
  name: 'list_accounts',
  title: 'Accounts',
  description:
    'Social accounts of the space with their ad accounts: ids, labels, notes and whether an ad account is free or busy.',
  level: 'read',
  spaced: true,
  properties: { search: words('Part of an account name or of an ad account number.') },
  run: async (args, context) => {
    const wanted = (args.search as string | undefined)?.trim().toLocaleLowerCase() ?? '';
    const list = (await accountsOf(context)).filter(
      account =>
        !wanted ||
        [account.name, ...rows(account.agents).map(agent => agent.agent_id)].some(name =>
          String(name).toLocaleLowerCase().includes(wanted)
        )
    );
    return {
      data: {
        accounts: list.map(account => ({
          ...pick(account, { id: 'id', name: 'name', tasks: 'task_count' }),
          ad_accounts: rows(account.agents).map(agent => ({
            ...pick(agent, { id: 'id', agent_id: 'agent_id', note: 'note' }),
            ...(isRow(agent.availability) ? { state: agent.availability.status } : {}),
            ...(rows(agent.labels).length
              ? { labels: rows(agent.labels).map(label => label.name) }
              : {})
          }))
        }))
      }
    };
  }
};

const METRICS = ['balance', 'topup', 'spend'] as const;

async function financeOf(context: ToolContext, from: unknown, to: unknown, timezone: string) {
  return await context.rpc<Row>('get_team_agent_finance_v2', {
    p_team: context.space.id,
    p_from: from,
    p_to: to,
    p_timezone: timezone
  });
}

/** Cents, so that sums of money are exact. */
const cents = (value: unknown): number => Math.round(Number(value) * 100);
const money = (value: number): string => (value / 100).toFixed(2);

const financeReport: Tool = {
  name: 'finance_report',
  title: 'Money by ad account',
  description:
    'Balance, top-ups and spend in USD that people wrote down, by ad account and day, for up to 31 days. Totals are of top-ups and spend; a balance is not summed.',
  level: 'read',
  spaced: true,
  properties: {
    from: day('First day.'),
    to: day('Last day.'),
    ad_account: words('Only this ad account: id or name.'),
    totals_only: { type: 'boolean', description: 'Only totals, without the days.' },
    timezone: TIMEZONE
  },
  required: ['from', 'to'],
  run: async (args, context) => {
    const days = (Date.parse(args.to as string) - Date.parse(args.from as string)) / 86_400_000;
    if (!(days >= 0 && days <= 30))
      throw new ToolError('INVALID_ARGUMENTS', 'from, to: up to 31 days, from before to');
    const accounts = await adAccounts(context);
    const only =
      args.ad_account === undefined
        ? null
        : findOne('ad account', accounts, args.ad_account as string, row => [
            row.label,
            row.agent_id
          ]).id;
    const report = await financeOf(context, args.from, args.to, timezoneOf(args));
    const names = new Map(rows(report?.agents).map(agent => [agent.id, agent.agentId]));
    const labels = new Map(accounts.map(row => [row.id, row.label]));
    const byAccount = new Map<unknown, { days: Map<unknown, Row>; topup: number; spend: number }>();
    let [topup, spend] = [0, 0];
    for (const field of rows(report?.fields)) {
      if (field.value === null || (only && field.agentRowId !== only)) continue;
      const entry = byAccount.get(field.agentRowId) ?? { days: new Map(), topup: 0, spend: 0 };
      byAccount.set(field.agentRowId, entry);
      const line = entry.days.get(field.date) ?? { date: field.date };
      line[String(field.metric)] = field.value;
      entry.days.set(field.date, line);
      if (field.metric === 'topup') {
        entry.topup += cents(field.value);
        topup += cents(field.value);
      }
      if (field.metric === 'spend') {
        entry.spend += cents(field.value);
        spend += cents(field.value);
      }
    }
    return {
      data: {
        currency: 'USD',
        from: args.from,
        to: args.to,
        total: { topup: money(topup), spend: money(spend) },
        ad_accounts: [...byAccount].map(([account, entry]) => ({
          id: account,
          name: labels.get(account) ?? names.get(account) ?? null,
          total: { topup: money(entry.topup), spend: money(entry.spend) },
          ...(args.totals_only === true
            ? {}
            : {
                days: [...entry.days.values()].sort((a, b) =>
                  String(a.date) < String(b.date) ? -1 : 1
                )
              })
        }))
      }
    };
  }
};

const setFinance: Tool = {
  name: 'set_finance',
  title: 'Write down money',
  description:
    'Writes the balance, top-up or spend of one ad account for one day, in USD. If another amount is already there it is not replaced until you repeat it in replaces.',
  level: 'write',
  spaced: true,
  properties: {
    ad_account: words('Ad account: id or name.'),
    date: day('The day. Not in the future.'),
    metric: { type: 'string', enum: [...METRICS], description: 'What the amount is.' },
    amount: {
      type: 'string',
      pattern: '^(?:\\d{1,9}(?:\\.\\d{1,2})?|)$',
      description: 'Amount like 120.50. Empty text clears it.'
    },
    replaces: {
      type: 'string',
      pattern: '^\\d{1,9}(?:\\.\\d{1,2})?$',
      description: 'The amount that is there now, when there is one.'
    },
    timezone: TIMEZONE
  },
  required: ['ad_account', 'date', 'metric', 'amount'],
  run: async (args, context) => {
    const timezone = timezoneOf(args);
    const account = findOne(
      'ad account',
      await adAccounts(context),
      args.ad_account as string,
      row => [row.label, row.agent_id]
    );
    const report = await financeOf(context, args.date, args.date, timezone);
    const now = rows(report?.fields).find(
      field =>
        field.agentRowId === account.id && field.date === args.date && field.metric === args.metric
    );
    const place = rows(report?.placements).find(
      row =>
        row.agentRowId === account.id &&
        String(row.startsOn) <= (args.date as string) &&
        (row.endsOn === null || String(row.endsOn) > (args.date as string))
    );
    const there = now && now.value !== null ? cents(now.value) : null;
    const wanted = args.amount === '' ? null : cents(args.amount);
    if (
      there !== null &&
      there !== wanted &&
      (args.replaces === undefined || cents(args.replaces) !== there)
    )
      throw new ToolError(
        'FINANCE_CONFLICT',
        `There is ${money(there)} already. To change it, give replaces=${money(there)}.`
      );
    if (!place)
      throw new ToolError('DATE_BEFORE_AGENT', 'The ad account was not in the space on that day.');
    await context.rpc('set_team_agent_finance_value', {
      p_team: context.space.id,
      p_agent: account.id,
      p_date: args.date,
      p_metric: args.metric,
      p_value: args.amount === '' ? null : args.amount,
      p_expected_version: String(now?.version ?? '0'),
      p_timezone: timezone,
      p_request_id: await context.requestKey('finance'),
      p_expected_placement_id: place.id,
      p_intent: 'normal'
    });
    return {
      data: { done: true, ad_account: account.label, was: there === null ? null : money(there) },
      ref: { ad_account: account.id }
    };
  }
};

const ACTIONS = ['create', 'rename', 'add_ad_account', 'archive', 'restore'];
const ACCOUNT: InputSchema = words('Social account: id or exact name.');

async function archiveTarget(args: Args, context: ToolContext) {
  if (args.ad_account !== undefined) {
    const found = findOne(
      'ad account',
      await adAccounts(context),
      args.ad_account as string,
      row => [row.label, row.agent_id]
    );
    return { kind: 'agent', id: String(found.id), name: found.label };
  }
  const found = await accountOf(args, context);
  return { kind: 'social', id: String(found.id), name: found.name };
}

async function accountOf(args: Args, context: ToolContext): Promise<Row> {
  if (args.account === undefined)
    throw new ToolError('INVALID_ARGUMENTS', 'account: say which one, by id or exact name');
  return findOne('account', await accountsOf(context), args.account as string, row => [row.name]);
}

const preflightOf = (context: ToolContext, target: { kind: string; id: string }) =>
  context.rpc<Row>('get_team_account_archive_preflight', {
    p_team: context.space.id,
    p_kind: target.kind,
    p_entity: target.id
  });

const saveAccount: Tool = {
  name: 'save_account',
  title: 'Make or change accounts',
  description:
    'Makes or renames a social account, adds an ad account to it, archives either or takes it back. The money and the history of an archived one stay.',
  level: 'write',
  spaced: true,
  destructive: true,
  properties: {
    action: { type: 'string', enum: ACTIONS, description: 'What to do.' },
    account: ACCOUNT,
    ad_account: words('Ad account to archive or restore: id or name. To restore, its id.'),
    name: words('Name, for create and rename.', 160),
    agent_id: words('Number of the new ad account.', 100),
    note: words('Note of the new ad account.', 1000),
    timezone: TIMEZONE
  },
  required: ['action'],
  asksFirst: args => args.action === 'archive',
  preview: async (args, context) => {
    const target = await archiveTarget(args, context);
    const state = await preflightOf(context, target);
    return {
      archive: {
        kind: target.kind === 'agent' ? 'ad account' : 'account',
        id: target.id,
        name: target.name
      },
      ...(target.kind === 'social' ? { ad_accounts_inside: state?.childCount ?? 0 } : {}),
      stays: 'money and history'
    };
  },
  run: async (args, context) => {
    const team = context.space.id;
    const { action } = args;
    if (action === 'create' || action === 'rename') {
      if (args.name === undefined) throw new ToolError('INVALID_ARGUMENTS', 'name: is needed');
      const saved =
        action === 'create'
          ? await context.rpc<Row>('create_team_account', {
              p_team: team,
              p_name: args.name,
              p_timezone: timezoneOf(args)
            })
          : await context.rpc<Row>('rename_team_account', {
              p_team: team,
              p_account: (await accountOf(args, context)).id,
              p_name: args.name
            });
      return { data: { done: true, account: saved.id }, ref: { account: saved.id } };
    }
    if (action === 'add_ad_account') {
      if (args.agent_id === undefined)
        throw new ToolError('INVALID_ARGUMENTS', 'agent_id: is needed');
      const account = await accountOf(args, context);
      const saved = await context.rpc<Row>('add_team_account_agent', {
        p_team: team,
        p_account: account.id,
        p_agent_id: args.agent_id,
        p_note: args.note ?? null,
        p_timezone: timezoneOf(args)
      });
      return {
        data: { done: true, account: account.id, ad_account: saved?.id ?? null },
        ref: { account: account.id }
      };
    }
    // An archived one is in no list, so it comes back by its id.
    const target =
      action === 'archive'
        ? await archiveTarget(args, context)
        : args.ad_account !== undefined
          ? { kind: 'agent', id: args.ad_account as string }
          : { kind: 'social', id: args.account as string };
    const state = await preflightOf(context, target);
    await context.rpc('set_team_account_archived', {
      p_team: team,
      p_kind: target.kind,
      p_entity: target.id,
      p_archived: action === 'archive',
      p_expected_version: state.lifecycleVersion,
      p_preflight_token: state.token,
      p_request_id: await context.requestKey(String(action))
    });
    return { data: { done: true, id: target.id }, ref: { id: target.id } };
  }
};

export const accountTools: readonly Tool[] = [listAccounts, financeReport, setFinance, saveAccount];
