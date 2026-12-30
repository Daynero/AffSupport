/** Launches: find, read, write, generate, and what a person does with the result. */
// @deno-types="../../../../packages/shared/dist/team/assistant-apply.d.ts"
import { assistantBlockedFields } from '../../../../packages/shared/dist/team/assistant-apply.js';
// @deno-types="../../../../packages/shared/dist/team/launches.d.ts"
import { launchBudgets, type LaunchDraft } from '../../../../packages/shared/dist/team/launches.js';
import { TEAM_ERROR_CODES } from '../../../../packages/shared/dist/team/transport.js';
import { TeamFunctionError } from '../../_shared/errors.ts';
import { acceptLaunchBatch } from '../../drive-ops/launch-batch.ts';
import { launchNameTemplateReader } from '../../drive-ops/launch-name-templates.ts';
import { proveSpaceLaunch } from '../../drive-ops/launch-space-source.ts';
import { generateLaunch } from '../../drive-ops/launches.ts';
import { ToolError } from '../access.ts';
import type { InputSchema } from '../input-schema.ts';
import { asToolError, HINTS, type Args, type Tool, type ToolContext } from '../tool.ts';
import {
  adAccounts,
  assigneeId,
  assignees,
  CURSOR,
  day,
  dictionaries,
  findOne,
  fromCursor,
  id,
  isRow,
  limit,
  pageSize,
  pick,
  requireSotyStorage,
  rows,
  TIMEZONE,
  timezoneOf,
  toCursor,
  words,
  type Row
} from './common.ts';
import { changedDraft, fieldName, freshDraft, LAUNCH_PROPERTIES } from './launch-draft.ts';

const STATUS: InputSchema = {
  type: 'string',
  enum: ['todo', 'in_progress', 'done'],
  description: 'Work status the person sees in the list.'
};
const VERSION: InputSchema = {
  type: 'string',
  pattern: '^\\d{1,18}$',
  description:
    'version from get_launch. When given, the change is refused if the Launch changed since then.'
};
const LAUNCH = id('Launch id.');

/** Nothing chosen yet: the person has to give it, nothing they gave is wrong. */
const unset = (draft: Row, path: string): boolean => {
  const value = path
    .split('.')
    .reduce<unknown>((inside, key) => (isRow(inside) ? inside[key] : undefined), draft);
  return value === undefined || value === null || value === '';
};

const BUDGETS_RULE =
  'Give one sum per campaign, each larger than the one before. For equal sums use budget_mode=single and max_budget.';

/** What stands between a draft and its generation, in the words of the arguments. */
const missingOf = (draft: LaunchDraft) =>
  assistantBlockedFields(draft).map(({ field, code }) => ({
    field: fieldName(field),
    code: unset(draft as Row, field) ? 'NOT_SET' : code,
    // The one rule an agent cannot guess from the code: two equal sums look right to it.
    ...(field === 'budgets' && draft.budgetMode === 'manual' ? { why: BUDGETS_RULE } : {})
  }));

/** The sum of every campaign: a budget is given for one, and the person pays for all of them. */
function moneyOf(draft: Row): Row {
  const { campaignCount, maxBudget, budgets, minBudget, budgetMode } = draft as LaunchDraft;
  if (campaignCount === undefined || maxBudget === undefined) return {};
  try {
    const sums = launchBudgets(campaignCount, maxBudget, budgets, minBudget, budgetMode);
    return { campaign_budgets: sums, budget_total: sums.reduce((all, sum) => all + sum, 0) };
  } catch {
    return {};
  }
}

const generationOf = (value: unknown): Row =>
  isRow(value)
    ? pick(value, {
        id: 'id',
        state: 'state',
        stage: 'stage',
        progress: 'progress',
        error: 'errorCode'
      })
    : {};

async function detailOf(context: ToolContext, launch: unknown, revision: unknown = null) {
  const detail = await context.rpc<Row | null>('get_launch', {
    p_team: context.space.id,
    p_launch: launch,
    p_revision: revision
  });
  if (!isRow(detail)) throw new ToolError('NOT_FOUND');
  return detail;
}

function versionOf(detail: Row, args: Args): string {
  const version = String(detail.version);
  if (args.version !== undefined && args.version !== version)
    throw new ToolError('LAUNCH_VERSION_CONFLICT');
  return version;
}

const listLaunches: Tool = {
  name: 'list_launches',
  title: 'Launches',
  description:
    'Launches of the space, newest first: offer, ad account, date, status, budgets and whether the result is ready. get_launch gives the link and the names.',
  level: 'read',
  spaced: true,
  properties: {
    search: words('Words from the offer, the ad account, the creative or the names.'),
    status: STATUS,
    offer: words('Only this offer: id or exact name.'),
    ad_account: words('Only this ad account: id or name.'),
    from: day('First launch date.'),
    to: day('Last launch date.'),
    limit: limit(100),
    cursor: CURSOR
  },
  run: async (args, context) => {
    const cursor = fromCursor(args);
    const filter: Row = {
      sort: 'created',
      ...pick(args, { search: 'search', status: 'status', from: 'from', to: 'to' })
    };
    if (args.offer !== undefined)
      filter.offerId = findOne(
        'offer',
        (await dictionaries(context)).offers,
        args.offer as string,
        row => [row.value]
      ).id;
    // The list knows the social account; its ad account is picked out of the rows below.
    const account =
      args.ad_account === undefined
        ? null
        : findOne('ad account', await adAccounts(context), args.ad_account as string, row => [
            row.label,
            row.agent_id
          ]);
    if (account) filter.accountId = account.account_id;
    if (cursor) Object.assign(filter, { cursorId: cursor.id, cursorCreatedAt: cursor.createdAt });
    const page = await context.rpc<Row>('list_launches', {
      p_team: context.space.id,
      p_filter: filter,
      p_limit: pageSize(args)
    });
    return {
      data: {
        launches: rows(page?.items)
          .filter(row => !account || row.agentId === account.agent_id)
          .map(row => ({
            ...pick(row, {
              id: 'id',
              offer: 'offer',
              social: 'accountName',
              agent_id: 'agentId',
              creative: 'creativeAlias',
              creative_name: 'creativeLabel',
              date: 'launchDate',
              status: 'workStatus',
              assignee: 'assigneeLabel',
              method: 'method',
              campaigns: 'campaignCount',
              budgets: 'budgets',
              created_at: 'createdAt'
            }),
            has_result: row.hasResult === true,
            ...(row.generationState ? { generation: row.generationState } : {})
          })),
        ...toCursor(isRow(page?.nextCursor) ? page.nextCursor : null)
      }
    };
  }
};

/** The draft with names beside the ids, as a person reads the form. */
async function readableDraft(context: ToolContext, draft: Row): Promise<Row> {
  const [lists, accounts] = await Promise.all([dictionaries(context), adAccounts(context)]);
  const name = (list: readonly Row[], wanted: unknown, field: string) =>
    typeof wanted === 'string' && wanted
      ? { id: wanted, name: list.find(row => row.id === wanted)?.[field] ?? null }
      : undefined;
  const catalog = isRow(draft.catalog) ? draft.catalog : {};
  const subs = isRow(draft.subConfig) ? draft.subConfig : {};
  return {
    offer: name(lists.offers, draft.offerId, 'value'),
    buyer: name(lists.buyers, draft.buyerId, 'value'),
    ad_account: name(accounts, draft.agentRowId, 'label'),
    creatives: rows(draft.creatives).length
      ? rows(draft.creatives).map(row =>
          pick(row, { id: 'materialId', name: 'alias', products: 'copies' })
        )
      : draft.materialId
        ? [{ id: draft.materialId, name: draft.creativeAlias }]
        : [],
    ...pick(draft, {
      creative_name: 'creativeLabel',
      url: 'originalUrl',
      date: 'launchDate',
      timezone: 'timezone',
      method: 'method',
      campaigns: 'campaignCount',
      ads: 'adsCount',
      budget_mode: 'budgetMode',
      min_budget: 'minBudget',
      max_budget: 'maxBudget',
      budgets: 'budgets',
      age: 'age',
      gender: 'gender',
      advantage_plus: 'advantagePlus'
    }),
    ...moneyOf(draft),
    ...pick(catalog, {
      products: 'productCount',
      restitch: 'restitchEnabled',
      video_variations: 'videoVariationCount',
      copy_video_to_r2: 'copyVideoToR2'
    }),
    ...pick(subs, { sub1: 'sub1', sub2: 'sub2', sub3: 'sub3' }),
    ...(rows(draft.notes).length
      ? { notes: rows(draft.notes).map(note => pick(note, { title: 'title', text: 'text' })) }
      : {})
  };
}

/** What the generation made with what a person changed by hand on top of it. */
function resultOf(revision: Row): Row {
  const made = isRow(revision.baseline) ? revision.baseline : {};
  const own = isRow(revision.overrides) ? revision.overrides : {};
  const catalog = isRow(revision.catalog) ? revision.catalog : {};
  const typed = isRow(own.campaigns) ? own.campaigns : {};
  return {
    revision: revision.id,
    ...pick(revision, { revision_number: 'revisionNo', made_at: 'createdAt' }),
    advertising_url: own.advertisingUrl ?? made.advertisingUrl ?? null,
    sub_values: {
      ...(isRow(made.subValues) ? made.subValues : {}),
      ...(isRow(own.subValues) ? own.subValues : {})
    },
    ...(isRow(revision.catalog) || own.catalogUrl || own.catalogName
      ? {
          catalog: {
            id: catalog.materialId ?? null,
            name: own.catalogName ?? catalog.currentName ?? catalog.name ?? null,
            url: own.catalogUrl ?? catalog.url ?? null,
            ...(catalog.available === false ? { available: false } : {})
          }
        }
      : {}),
    campaigns: rows(made.campaigns).map(campaign => {
      const change = typed[String(campaign.ordinal)];
      const hand = isRow(change) ? change : {};
      return {
        number: campaign.ordinal,
        name: hand.name ?? campaign.name,
        budget: hand.budget ?? campaign.budget,
        ads: hand.adRange ?? `${String(campaign.adStart)}-${String(campaign.adEnd)}`
      };
    })
  };
}

const getLaunch: Tool = {
  name: 'get_launch',
  title: 'One Launch',
  description:
    'Everything about one Launch: its settings, what is still missing before generation, the state of generation, and the result: advertising link, sub values, catalog link, campaign names, budgets and ad ranges. history=true lists earlier results; revision reads one of them.',
  level: 'read',
  spaced: true,
  properties: {
    launch: LAUNCH,
    revision: id('Id of an earlier result from history.'),
    history: { type: 'boolean', description: 'Also list the earlier results.' }
  },
  required: ['launch'],
  run: async (args, context) => {
    const detail = await detailOf(context, args.launch, args.revision ?? null);
    const draft = isRow(detail.draft) ? detail.draft : {};
    const [settings, people, history] = await Promise.all([
      readableDraft(context, draft),
      assignees(context),
      args.history === true
        ? context.rpc('list_launch_revisions', {
            p_team: context.space.id,
            p_launch: args.launch,
            p_before: null
          })
        : null
    ]);
    const missing = missingOf(draft as LaunchDraft);
    return {
      data: {
        id: detail.id,
        version: String(detail.version),
        status: detail.workStatus,
        ...(detail.assigneeId
          ? {
              assignee: {
                id: detail.assigneeId,
                name: people.find(row => row.id === detail.assigneeId)?.name ?? null
              }
            }
          : {}),
        settings,
        ...(missing.length ? { missing_before_generation: missing } : {}),
        generation: isRow(detail.generation) ? generationOf(detail.generation) : null,
        result: isRow(detail.activeRevision) ? resultOf(detail.activeRevision) : null,
        ...(history
          ? {
              history: rows(history).map(row =>
                pick(row, {
                  id: 'id',
                  number: 'revisionNo',
                  kind: 'kind',
                  at: 'createdAt',
                  state: 'state'
                })
              )
            }
          : {})
      }
    };
  }
};

/**
 * What the Launch is made from, as it is now. A generation starts only from a Launch saved with
 * this, as the page saves it; something archived meanwhile leaves it unsaved, not the Launch.
 */
async function sourcesOf(context: ToolContext, config: LaunchDraft): Promise<Row | null> {
  if (!config.agentRowId || !config.offerId || !config.buyerId || !config.materialId) return null;
  try {
    return await context.rpc<Row>('resolve_launch_selection', {
      p_team: context.space.id,
      p_config: config
    });
  } catch (cause) {
    if (cause instanceof ToolError && cause.code === 'SOURCE_CHANGED') return null;
    throw cause;
  }
}

async function saveDraft(
  context: ToolContext,
  draft: LaunchDraft,
  launch: string | null,
  version: string | null
): Promise<{ id: string; version: string }> {
  const config = { ...draft, schemaVersion: 1 as const };
  const saved = await context.rpc<Row>('save_launch_draft', {
    p_team: context.space.id,
    p_launch: launch,
    p_expected_version: version,
    p_request_key: await context.requestKey('draft'),
    p_config: config,
    p_expected_sources: await sourcesOf(context, config)
  });
  return { id: String(saved.id), version: String(saved.version) };
}

async function saveMetadata(
  context: ToolContext,
  launch: string,
  version: string,
  status: unknown,
  assignee: unknown
): Promise<string> {
  const saved = await context.rpc<Row>('update_launch_metadata', {
    p_team: context.space.id,
    p_launch: launch,
    p_expected_version: version,
    p_request_key: await context.requestKey('metadata'),
    p_status: status,
    p_assignee: assignee
  });
  return String(saved.version);
}

const ASSIGNEE = words('Who does it: id or name from get_space, «me», or «nobody».');
const assigneeOf = async (context: ToolContext, wanted: unknown) =>
  wanted === 'nobody' ? null : await assigneeId(context, wanted as string);

const createLaunch: Tool = {
  name: 'create_launch',
  title: 'New Launch',
  description:
    'Makes a Launch from the saved defaults of the person and the values you give. Nothing is generated: the answer shows every setting, those the defaults filled in as well, the sum of all budgets, and what is still missing. Tell the person the number of campaigns and budget_total. Then call generate_launches.',
  level: 'write',
  spaced: true,
  properties: { ...LAUNCH_PROPERTIES, assignee: ASSIGNEE },
  required: ['offer'],
  run: async (args, context) => {
    const assignee =
      args.assignee === undefined ? undefined : await assigneeOf(context, args.assignee);
    const draft = await changedDraft(await freshDraft(args, context), args, context);
    const saved = await saveDraft(context, draft, null, null);
    if (assignee)
      saved.version = await saveMetadata(context, saved.id, saved.version, 'todo', assignee);
    const missing = missingOf(draft);
    return {
      data: {
        done: true,
        launch: saved.id,
        version: saved.version,
        settings: await readableDraft(context, draft as Row),
        ...(missing.length ? { missing_before_generation: missing } : { ready_to_generate: true })
      },
      ref: { launch: saved.id }
    };
  }
};

const updateLaunch: Tool = {
  name: 'update_launch',
  title: 'Change a Launch',
  description:
    'Changes the settings, the work status or the assignee of a Launch. Only the fields you give change. A result made earlier stays until the next generation; to correct the result itself use edit_launch_result.',
  level: 'write',
  spaced: true,
  properties: {
    launch: LAUNCH,
    version: VERSION,
    ...LAUNCH_PROPERTIES,
    status: STATUS,
    assignee: ASSIGNEE
  },
  required: ['launch'],
  run: async (args, context) => {
    const launch = args.launch as string;
    const detail = await detailOf(context, launch);
    let version = versionOf(detail, args);
    let draft = (isRow(detail.draft) ? detail.draft : {}) as LaunchDraft;
    const settings = Object.keys(LAUNCH_PROPERTIES).some(name => args[name] !== undefined);
    if (!settings && args.status === undefined && args.assignee === undefined)
      throw new ToolError('INVALID_ARGUMENTS', 'Give at least one field to change.');
    const assignee =
      args.assignee === undefined ? detail.assigneeId : await assigneeOf(context, args.assignee);
    if (settings) {
      draft = await changedDraft(draft, args, context);
      version = (await saveDraft(context, draft, launch, version)).version;
    }
    if (args.status !== undefined || args.assignee !== undefined)
      version = await saveMetadata(
        context,
        launch,
        version,
        args.status ?? detail.workStatus,
        assignee ?? null
      );
    const missing = missingOf(draft);
    return {
      data: {
        done: true,
        launch,
        version,
        ...(settings ? { settings: await readableDraft(context, draft as Row) } : {}),
        ...(missing.length ? { missing_before_generation: missing } : {})
      },
      ref: { launch }
    };
  }
};

const editResult: Tool = {
  name: 'edit_launch_result',
  title: 'Correct the result of a Launch',
  description:
    'Corrects by hand what the generation made: the advertising link, the catalog name or link, sub values, or the name, budget and ad range of a campaign. Only what you give changes.',
  level: 'write',
  spaced: true,
  properties: {
    launch: LAUNCH,
    version: VERSION,
    advertising_url: words('Advertising link.', 8192),
    catalog_name: words('Catalog name.', 240),
    catalog_url: words('Catalog link.', 8192),
    sub1: words('Value of sub1: letters, digits, _ and -.', 512),
    sub2: words('Value of sub2.', 512),
    sub3: words('Value of sub3.', 512),
    campaigns: {
      type: 'array',
      minItems: 1,
      maxItems: 100,
      description: 'The campaigns to correct, by number.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['number'],
        properties: {
          number: { type: 'integer', minimum: 1, maximum: 100 },
          name: { type: 'string', minLength: 1, maxLength: 512 },
          budget: { type: 'integer', minimum: 1, maximum: 999_999 },
          ads: { type: 'string', pattern: '^\\d{1,4}-\\d{1,4}$' }
        }
      }
    }
  },
  required: ['launch'],
  run: async (args, context) => {
    const detail = await detailOf(context, args.launch);
    const revision = detail.activeRevision;
    if (!isRow(revision))
      throw new ToolError('NOT_FOUND', 'This Launch has no result yet. Generate it first.');
    // Saved whole, so what a person corrected before is carried on.
    const before = isRow(revision.overrides) ? revision.overrides : {};
    const campaigns: Record<string, Row> = {};
    for (const [number, value] of Object.entries(isRow(before.campaigns) ? before.campaigns : {}))
      if (isRow(value)) campaigns[number] = { ...value };
    for (const change of rows(args.campaigns)) {
      const key = String(change.number);
      campaigns[key] = {
        ...campaigns[key],
        ...pick(change, { name: 'name', adRange: 'ads' }),
        ...(change.budget === undefined ? {} : { budget: String(change.budget) })
      };
    }
    const subs = {
      ...(isRow(before.subValues) ? before.subValues : {}),
      ...pick(args, { sub1: 'sub1', sub2: 'sub2', sub3: 'sub3' })
    };
    const saved = await context.rpc<Row>('save_launch_overrides', {
      p_team: context.space.id,
      p_launch: args.launch,
      p_baseline: revision.baselineRevisionId ?? revision.id,
      p_expected_version: versionOf(detail, args),
      p_request_key: await context.requestKey('overrides'),
      p_overrides: {
        ...before,
        ...pick(args, {
          advertisingUrl: 'advertising_url',
          catalogName: 'catalog_name',
          catalogUrl: 'catalog_url'
        }),
        ...(Object.keys(subs).length ? { subValues: subs } : {}),
        ...(Object.keys(campaigns).length ? { campaigns } : {})
      }
    });
    return {
      data: { done: true, launch: args.launch, version: String(saved.version) },
      ref: { launch: args.launch }
    };
  }
};

const copyLaunch: Tool = {
  name: 'copy_launch',
  title: 'Copy a Launch',
  description:
    'Makes a new Launch with the same settings, dated tomorrow. Change the copy with update_launch.',
  level: 'write',
  spaced: true,
  properties: { launch: LAUNCH, version: VERSION, timezone: TIMEZONE },
  required: ['launch'],
  run: async (args, context) => {
    const detail = await detailOf(context, args.launch);
    const made = await context.rpc<Row>('copy_launch', {
      p_team: context.space.id,
      p_source: args.launch,
      p_revision: null,
      p_expected_version: versionOf(detail, args),
      p_key: await context.requestKey('copy'),
      p_timezone: timezoneOf(args)
    });
    return {
      data: {
        done: true,
        launch: made.id,
        version: String(made.version),
        date: made.launchDate,
        ...(made.assigneeCleared === true ? { assignee: 'cleared: no longer in the space' } : {})
      },
      ref: { launch: made.id }
    };
  }
};

const SAVE_AGAIN =
  'The file, offer, buyer or account changed after this Launch was saved. Check it with get_launch, give one of its settings again with update_launch, then generate.';

const HAS_RESULT =
  'It already has a result. If the person wants a new one, call again with again=true: the earlier stays in history, and what was corrected by hand is not carried over.';
/** How many Launches one call takes that were generated before: each goes in on its own. */
const AGAIN_MAX = 10;

/** One line of the answer about a Launch that was sent to be generated. */
const sentLaunch = (launch: string, state: string, generation?: string, error?: string): Row => {
  const todo =
    state === 'pending'
      ? error === 'AGENT_REQUIRED'
        ? `${HINTS.AGENT_REQUIRED} Then it starts by itself: do not send it again.`
        : 'Soty starts it by itself as soon as it can. Nothing to do.'
      : error === 'SOURCE_CHANGED'
        ? SAVE_AGAIN
        : error && HINTS[error];
  return {
    launch,
    state,
    ...(generation ? { generation } : {}),
    ...(error ? { error } : {}),
    ...(todo ? { what_to_do: todo } : {})
  };
};

/**
 * A Launch generated before, whether it was stopped, failed or has a result, goes the way of the
 * button on its page: a batch takes only those nothing was ever made for.
 */
async function generateAnew(context: ToolContext, launch: string, version: string): Promise<Row> {
  const { client, person, space } = context;
  try {
    const made = await generateLaunch(
      {
        caller: client,
        service: client,
        spaceStorage: true,
        readNameTemplates: launchNameTemplateReader(client),
        catalogReady: async () => {
          if ((await context.rpc('service_launch_worker_ready')) !== true)
            throw new TeamFunctionError('NO_WORK');
        },
        proveSource: (team, actor, config, source) =>
          proveSpaceLaunch(
            async (name, given) => {
              try {
                return await context.rpc(name, given);
              } catch (cause) {
                const { code } = asToolError(cause);
                throw new TeamFunctionError(
                  TEAM_ERROR_CODES.find(known => known === code) ?? 'TEAM_TRANSPORT_UNAVAILABLE'
                );
              }
            },
            team,
            actor,
            config,
            source
          ),
        wakeRecovery: async () => client.rpc('service_wake_launch_recovery', { p_accepted: true })
      },
      {
        teamId: space.id,
        launchId: launch,
        expectedVersion: version,
        requestKey: await context.requestKey(`generate ${launch}`)
      },
      person
    );
    return sentLaunch(
      launch,
      'accepted',
      isRow(made) && typeof made.id === 'string' ? made.id : undefined
    );
  } catch (cause) {
    return sentLaunch(launch, 'refused', undefined, asToolError(cause).code);
  }
}

const generateLaunches: Tool = {
  name: 'generate_launches',
  title: 'Generate Launches',
  description:
    'Starts making the results of up to 50 Launches: links, names, budgets and catalogs. It spends no cells. A Launch that was stopped or failed starts anew. The work goes on in Soty after the answer: read get_launch later, not more often than every 20 seconds.',
  level: 'write',
  spaced: true,
  properties: {
    launches: {
      type: 'array',
      items: { type: 'string', pattern: LAUNCH.pattern! },
      minItems: 1,
      maxItems: 50,
      description: 'Launch ids.'
    },
    again: {
      type: 'boolean',
      description: `Make a new result for Launches that already have one, up to ${AGAIN_MAX} at once. Only when the person asked for it.`
    }
  },
  required: ['launches'],
  run: async (args, context) => {
    requireSotyStorage(context);
    const wanted = [...new Set(args.launches as string[])];
    const refused: Row[] = [];
    const items: Row[] = [];
    const before: { launch: string; version: string }[] = [];
    for (const launch of wanted) {
      const detail = await detailOf(context, launch);
      const missing = missingOf((isRow(detail.draft) ? detail.draft : {}) as LaunchDraft);
      if (missing.length) refused.push({ launch, missing_before_generation: missing });
      else if (isRow(detail.activeRevision) && args.again !== true)
        refused.push({ launch, error: 'LAUNCH_HAS_RESULT', what_to_do: HAS_RESULT });
      else if (isRow(detail.activeRevision) || isRow(detail.generation))
        before.push({ launch, version: String(detail.version) });
      else
        items.push({
          launchId: launch,
          expectedVersion: String(detail.version),
          childRequestKey: await context.requestKey(`generate ${launch}`)
        });
    }
    // Half of a batch started is worse to repeat than none: all are ready, or none begins.
    if (refused.length) return { data: { done: false, started: 0, fix_first: refused } };
    if (before.length > AGAIN_MAX)
      throw new ToolError(
        'INVALID_ARGUMENTS',
        `Give at most ${AGAIN_MAX} Launches at once that were generated before.`
      );
    const sent: Row[] = [];
    let ref: Row = {};
    if (items.length) {
      const batch = await acceptLaunchBatch(
        context.client,
        context.person,
        {
          teamId: context.space.id,
          expectedActorId: context.person,
          // Of these versions: a Launch set right after a refusal is another batch, not a repeat.
          requestKey: await context.requestKey(
            `batch ${items.map(item => `${String(item.launchId)}:${String(item.expectedVersion)}`).join()}`
          ),
          items
        },
        {
          readNameTemplates: launchNameTemplateReader(context.client),
          spaceStorage: async () => true
        }
      );
      ref = { batch: batch.id };
      for (const item of batch.items)
        sent.push(
          sentLaunch(
            item.launchId,
            item.admission,
            item.generationId ?? undefined,
            item.errorCode ?? undefined
          )
        );
    }
    for (const { launch, version } of before)
      sent.push(await generateAnew(context, launch, version));
    const started = sent.filter(item => item.state !== 'refused').length;
    return { data: { done: started > 0, started, launches: sent }, ref };
  }
};

const cancelGeneration: Tool = {
  name: 'cancel_generation',
  title: 'Stop a generation',
  description: 'Stops the generation of one Launch that is going on now. The Launch stays.',
  level: 'write',
  spaced: true,
  properties: { launch: LAUNCH },
  required: ['launch'],
  run: async (args, context) => {
    const detail = await detailOf(context, args.launch);
    const generation = isRow(detail.generation) ? detail.generation : null;
    if (!generation) throw new ToolError('NOT_FOUND', 'This Launch is not being generated.');
    await context.rpc('cancel_launch_generation', {
      p_team: context.space.id,
      p_launch: args.launch,
      p_generation: generation.id,
      p_request_key: await context.requestKey('cancel')
    });
    return { data: { done: true, launch: args.launch }, ref: { launch: args.launch } };
  }
};

const archiveLaunch: Tool = {
  name: 'archive_launch',
  title: 'Remove a Launch from the list',
  description:
    'Puts a Launch into the archive: it leaves the list. A catalog, if it has one, stays in the files. There is no tool here to bring it back.',
  level: 'write',
  spaced: true,
  destructive: true,
  properties: { launch: LAUNCH },
  required: ['launch'],
  preview: async (args, context) => {
    const detail = await detailOf(context, args.launch);
    const warning = await context.rpc<Row>('get_launch_archive_warning', {
      p_team: context.space.id,
      p_launch: args.launch
    });
    const settings = await readableDraft(context, isRow(detail.draft) ? detail.draft : {});
    return {
      archive: {
        id: detail.id,
        version: String(detail.version),
        ...pick(settings, { offer: 'offer', ad_account: 'ad_account', date: 'date' })
      },
      ...(warning?.hasCatalog === true ? { its_catalog: 'stays in the files of the space' } : {})
    };
  },
  run: async (args, context) => {
    const detail = await detailOf(context, args.launch);
    await context.rpc('archive_launch', {
      p_team: context.space.id,
      p_launch: args.launch,
      p_expected_version: String(detail.version),
      p_key: await context.requestKey('archive'),
      p_suppress: false
    });
    return { data: { done: true, archived: args.launch }, ref: { launch: args.launch } };
  }
};

const editDictionary: Tool = {
  name: 'edit_dictionary',
  title: 'Offers and buyers',
  description:
    'Adds, renames or archives an offer or a buyer of the space. Launches made before keep the names they were made with.',
  level: 'write',
  spaced: true,
  destructive: true,
  properties: {
    list: { type: 'string', enum: ['offers', 'buyers'], description: 'Which list.' },
    action: { type: 'string', enum: ['add', 'rename', 'archive'], description: 'What to do.' },
    entry: words('The entry to rename or archive: id or exact name.'),
    name: words('The new name, for add and rename.', 160)
  },
  required: ['list', 'action'],
  asksFirst: args => args.action === 'archive',
  preview: async (args, context) => {
    const entry = await entryOf(args, context);
    return { archive: { list: args.list, id: entry.id, name: entry.value } };
  },
  run: async (args, context) => {
    const { list, action, name } = args;
    if (action !== 'archive' && name === undefined)
      throw new ToolError('INVALID_ARGUMENTS', 'name: is needed to add or rename');
    const key = await context.requestKey(String(action));
    if (action === 'add') {
      const made = await context.rpc<Row>('create_launch_dictionary', {
        p_team: context.space.id,
        p_kind: list,
        p_value: name,
        p_request_key: key
      });
      return { data: { done: true, id: made.id, name: made.value }, ref: { id: made.id } };
    }
    const entry = await entryOf(args, context);
    const saved = await context.rpc<Row>('edit_launch_dictionary', {
      p_team: context.space.id,
      p_kind: list,
      p_id: entry.id,
      p_expected_updated_at: entry.updatedAt,
      p_operation: action,
      p_value: action === 'rename' ? name : null,
      p_request_key: key
    });
    // Soty may write a name in its own way: a buyer's spaces become «_».
    return { data: { done: true, id: entry.id, name: saved.value }, ref: { id: entry.id } };
  }
};

async function entryOf(args: Args, context: ToolContext): Promise<Row> {
  if (args.entry === undefined)
    throw new ToolError('INVALID_ARGUMENTS', 'entry: say which one, by id or exact name');
  const lists = await dictionaries(context);
  return findOne(
    args.list === 'offers' ? 'offer' : 'buyer',
    args.list === 'offers' ? lists.offers : lists.buyers,
    args.entry as string,
    row => [row.value]
  );
}

export const launchTools: readonly Tool[] = [
  listLaunches,
  getLaunch,
  createLaunch,
  updateLaunch,
  editResult,
  copyLaunch,
  generateLaunches,
  cancelGeneration,
  archiveLaunch,
  editDictionary
];
