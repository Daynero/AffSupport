/** A Launch as an agent writes it: names and plain values in, the draft the form would save out. */
// @deno-types="../../../../packages/shared/dist/team/assistant-apply.d.ts"
import {
  applyAssistantChange,
  type AssistantApplyContext,
  type ResolvedMaterial
} from '../../../../packages/shared/dist/team/assistant-apply.js';
// @deno-types="../../../../packages/shared/dist/team/launches.d.ts"
import {
  LAUNCH_ADS_MAX,
  LAUNCH_BUDGET_MAX,
  LAUNCH_CAMPAIGN_MAX,
  LAUNCH_SUB_VARIABLES,
  LAUNCH_URL_MAX,
  type LaunchDraft
} from '../../../../packages/shared/dist/team/launches.js';
// @deno-types="../../../../packages/shared/dist/team/launches/creative-patch.d.ts"
import { withVariationCount } from '../../../../packages/shared/dist/team/launches/creative-patch.js';
// @deno-types="../../../../packages/shared/dist/team/launches/defaults-merge.d.ts"
import {
  builtinLaunchCatalogConfig,
  newDraftFromDefaults,
  type LaunchDefaultsProfile
} from '../../../../packages/shared/dist/team/launches/defaults-merge.js';
// @deno-types="../../../../packages/shared/dist/team/launches/persistence.d.ts"
import { parseLaunchDraft } from '../../../../packages/shared/dist/team/launches/persistence.js';
import { ToolError } from '../access.ts';
import type { InputSchema } from '../input-schema.ts';
import type { Args, ToolContext } from '../tool.ts';
import {
  adAccounts,
  day,
  dictionaries,
  findFile,
  findOne,
  isRow,
  timezoneOf,
  TIMEZONE,
  words,
  type Row
} from './common.ts';

const count = (maximum: number, description: string): InputSchema => ({
  type: 'integer',
  minimum: 1,
  maximum,
  description
});
const sub = (slot: number): InputSchema => ({
  type: 'array',
  items: { type: 'string', enum: [...LAUNCH_SUB_VARIABLES] },
  maxItems: LAUNCH_SUB_VARIABLES.length,
  description: `What sub${slot} of the advertising link is made of, in order.`
});

/** The fields of a Launch an agent sets; the same in making one and in changing one. */
export const LAUNCH_PROPERTIES: Readonly<Record<string, InputSchema>> = {
  offer: words('Offer: id or exact name.'),
  buyer: words('Buyer: id or exact name.'),
  ad_account: words('Ad account: id or its name as in get_space, like «Name-123».'),
  creatives: {
    type: 'array',
    items: { type: 'string', minLength: 1, maxLength: 260 },
    minItems: 1,
    maxItems: 50,
    description:
      'Files of the space, ids or exact names: all videos or all images. Replaces the whole list.'
  },
  creative_name: words('One name for several creatives: letters a-z, digits, _ + -.', 80),
  url: words('Link of the offer, https.', LAUNCH_URL_MAX),
  date: day('Launch date, YYYY-MM-DD. Tomorrow when left out of a new Launch.'),
  timezone: TIMEZONE,
  method: {
    type: 'string',
    enum: ['catalog', 'other'],
    description: 'catalog: Soty makes a product catalog. other: only names, links and budgets.'
  },
  products: count(10_000, 'Products in the catalog. The space may allow fewer.'),
  campaigns: count(LAUNCH_CAMPAIGN_MAX, 'Number of campaigns.'),
  ads: count(LAUNCH_ADS_MAX, 'Number of ads in each campaign, not in all of them together.'),
  budget_mode: {
    type: 'string',
    enum: ['auto', 'single', 'manual'],
    description:
      'auto: sums between min_budget and max_budget. single: max_budget for each campaign. manual: the sums in budgets, each larger than the one before. For equal sums use single.'
  },
  min_budget: count(LAUNCH_BUDGET_MAX, 'Lowest budget of a campaign, whole USD.'),
  max_budget: count(LAUNCH_BUDGET_MAX, 'Highest budget of a campaign, whole USD.'),
  budgets: {
    type: 'array',
    items: { type: 'integer', minimum: 1, maximum: LAUNCH_BUDGET_MAX },
    minItems: 1,
    maxItems: LAUNCH_CAMPAIGN_MAX,
    description:
      'The budget of each campaign in order, whole USD. One per campaign, each larger than the one before. For equal sums give budget_mode=single and max_budget instead.'
  },
  age: { type: 'integer', minimum: 13, maximum: 65, description: 'Lowest age of the audience.' },
  gender: { type: 'string', enum: ['M', 'W', 'ALL'], description: 'Men, women or all.' },
  advantage_plus: { type: 'boolean', description: 'Advantage+ audience.' },
  restitch: { type: 'boolean', description: 'Make a changed copy of the video for the catalog.' },
  video_variations: count(100, 'How many different copies of the video the catalog gets.'),
  copy_video_to_r2: { type: 'boolean', description: 'Give the catalog a fast video link.' },
  sub1: sub(1),
  sub2: sub(2),
  sub3: sub(3),
  note: {
    type: 'string',
    maxLength: 8000,
    description: 'One note on the Launch. Notes written by people stay.'
  }
};

/** The words of the answer for the paths of a draft. */
const NAMES: Readonly<Record<string, string>> = {
  offerId: 'offer',
  buyerId: 'buyer',
  agentRowId: 'ad_account',
  materialId: 'creatives',
  creativeAlias: 'creatives',
  creativeLabel: 'creative_name',
  originalUrl: 'url',
  launchDate: 'date',
  campaignCount: 'campaigns',
  adsCount: 'ads',
  budgetMode: 'budget_mode',
  minBudget: 'min_budget',
  maxBudget: 'max_budget',
  advantagePlus: 'advantage_plus',
  'catalog.productCount': 'products',
  'catalog.restitchEnabled': 'restitch',
  'catalog.videoVariationCount': 'video_variations',
  'catalog.copyVideoToR2': 'copy_video_to_r2'
};
export const fieldName = (path: string): string => NAMES[path] ?? path;

/** In the order the form fills them: the method decides what the rest may be. */
const CHANGES: ReadonlyArray<readonly [argument: string, path: string]> = [
  ['offer', 'offerId'],
  ['buyer', 'buyerId'],
  ['ad_account', 'agentRowId'],
  ['products', 'catalog.productCount'],
  ['creatives', 'creatives'],
  ['campaigns', 'campaignCount'],
  ['ads', 'adsCount'],
  ['budget_mode', 'budgetMode'],
  ['min_budget', 'minBudget'],
  ['max_budget', 'maxBudget'],
  ['budgets', 'budgets'],
  ['url', 'originalUrl'],
  ['date', 'launchDate'],
  ['sub1', 'subConfig.sub1'],
  ['sub2', 'subConfig.sub2'],
  ['sub3', 'subConfig.sub3'],
  ['copy_video_to_r2', 'catalog.copyVideoToR2'],
  ['restitch', 'catalog.restitchEnabled']
];

const WHY: Readonly<Record<string, string>> = {
  NOT_CATALOG: 'only a Launch with method=catalog has this',
  INVALID_VALUE: 'Soty does not accept this value here',
  UNRESOLVED: 'was not found'
};
const refuse = (argument: string, why: string): never => {
  throw new ToolError('INVALID_ARGUMENTS', `${argument}: ${why}`);
};

type Refs = AssistantApplyContext['refs'];

async function creatives(
  context: ToolContext,
  wanted: readonly string[]
): Promise<ResolvedMaterial[]> {
  const found: ResolvedMaterial[] = [];
  for (const one of wanted) {
    const file = await findFile(context, one);
    const kind = kindOf(file);
    if (!kind) refuse('creatives', `«${one}» is not a video or an image`);
    found.push({ materialId: String(file.id), name: String(file.name), kind: kind! });
  }
  if (new Set(found.map(file => file.materialId)).size !== found.length)
    refuse('creatives', 'the same file is named twice');
  return found;
}

const VIDEO = /\.(?:mp4|mov|m4v|webm|mkv|avi)$/iu;
const IMAGE = /\.(?:jpe?g|png|webp|gif|heic|bmp)$/iu;
/** The search says the category; the storage says the type and the name. */
export function kindOf(file: Row): 'video' | 'image' | null {
  if (file.kind === 'folder') return null;
  const type = String(file.category ?? file.mimeType ?? '');
  if (type.startsWith('video')) return 'video';
  if (type.startsWith('image')) return 'image';
  const name = String(file.name);
  return VIDEO.test(name) ? 'video' : IMAGE.test(name) ? 'image' : null;
}

async function refsOf(args: Args, context: ToolContext): Promise<Refs> {
  const refs: Refs = {};
  if (args.offer !== undefined || args.buyer !== undefined) {
    const lists = await dictionaries(context);
    const one = (what: string, list: readonly Row[], wanted: unknown) =>
      String(findOne(what, list, wanted as string, row => [row.value]).id);
    if (args.offer !== undefined) refs.offerId = one('offer', lists.offers, args.offer);
    if (args.buyer !== undefined) refs.buyerId = one('buyer', lists.buyers, args.buyer);
  }
  if (args.ad_account !== undefined)
    refs.agentRowId = String(
      findOne('ad account', await adAccounts(context), args.ad_account as string, row => [
        row.label,
        row.agent_id
      ]).id
    );
  if (args.creatives !== undefined)
    refs.materials = await creatives(context, args.creatives as string[]);
  if (args.url !== undefined) refs.url = args.url as string;
  return refs;
}

const profile = (value: unknown): LaunchDefaultsProfile | null => {
  if (!isRow(value) || !isRow(value.config)) return null;
  // A Launch's link is said every time, whatever a shared profile holds.
  const config = { ...value.config };
  delete config.originalUrl;
  return { ...value, config } as unknown as LaunchDefaultsProfile;
};

/** What the form opens with: the person's saved values for the offer, or for the space. */
export async function freshDraft(args: Args, context: ToolContext): Promise<LaunchDraft> {
  const timezone = timezoneOf(args);
  const refs = args.offer === undefined ? {} : await refsOf({ offer: args.offer }, context);
  const [offer, workspace] = await Promise.all([
    refs.offerId
      ? context.rpc('get_launch_offer_defaults', {
          p_team: context.space.id,
          p_offer: refs.offerId
        })
      : null,
    context.rpc('get_launch_defaults', { p_team: context.space.id })
  ]);
  const { draft } = newDraftFromDefaults({
    offer: profile(offer),
    workspace: profile(workspace),
    now: context.now,
    timezone
  });
  if (draft.catalog && !draft.catalog.restitchEnabled) delete draft.catalog.restitchTail;
  return draft;
}

/** Apply what the agent named; what it did not name stays as it was. */
export async function changedDraft(
  before: LaunchDraft,
  args: Args,
  context: ToolContext
): Promise<LaunchDraft> {
  const timezone =
    args.timezone === undefined ? (before.timezone ?? timezoneOf(args)) : timezoneOf(args);
  const refs = await refsOf(args, context);
  let draft: LaunchDraft = structuredClone(before);
  if (args.timezone !== undefined) draft.timezone = timezone;
  if (args.method !== undefined && args.method !== draft.method)
    draft = withMethod(draft, args.method as NonNullable<LaunchDraft['method']>);
  for (const [argument, path] of CHANGES) {
    const value = args[argument];
    if (value === undefined) continue;
    const applied = applyAssistantChange(
      draft,
      { field: path, op: 'set', value },
      { now: context.now, timezone, refs }
    );
    if (!applied.ok) return refuse(argument, WHY[applied.code] ?? applied.code);
    draft = applied.draft;
  }
  // As the form: sums said one by one carry the limits with them.
  if (args.budgets !== undefined) {
    const sums = args.budgets as number[];
    draft.minBudget = sums[0]!;
    draft.maxBudget = Math.max(...sums);
  }
  if (args.age !== undefined) draft.age = args.age as number;
  if (args.gender !== undefined) draft.gender = args.gender as LaunchDraft['gender'];
  if (args.advantage_plus !== undefined) draft.advantagePlus = args.advantage_plus as boolean;
  if (args.creative_name !== undefined) {
    if (!/^[A-Za-z0-9_+-]{1,80}$/u.test(args.creative_name as string))
      refuse('creative_name', 'only letters a-z, digits, _ + -');
    draft.creativeLabel = args.creative_name as string;
  }
  if (args.video_variations !== undefined) {
    if (!draft.catalog?.restitchEnabled)
      refuse('video_variations', 'works only together with restitch=true');
    draft.catalog = withVariationCount(draft.catalog!, args.video_variations as number);
  }
  if (args.note !== undefined) draft.notes = await withNote(draft, args.note as string, context);
  draft = await withOwnEnd(draft, context);
  if (draft.method === 'other' && (args.creatives as string[] | undefined)?.[1])
    refuse('creatives', 'method=other takes one file');
  // Through JSON, as the form saves it: a field that was taken off is absent, not undefined.
  const parsed = parseLaunchDraft(JSON.parse(JSON.stringify({ schemaVersion: 1, ...draft })));
  if (!parsed) throw new ToolError('INVALID_INPUT');
  return parsed;
}

/** As the form does when a person switches it. */
function withMethod(draft: LaunchDraft, method: NonNullable<LaunchDraft['method']>): LaunchDraft {
  if (method === 'catalog')
    return { ...draft, method, catalog: draft.catalog ?? builtinLaunchCatalogConfig() };
  const other = { ...draft, method };
  delete other.creatives;
  delete other.creativeKind;
  delete other.creativeLabel;
  return other;
}

const AGENT_NOTE = 'Agent';
/** The agent has one note of its own on a Launch, and never touches anybody else's. */
async function withNote(draft: LaunchDraft, text: string, context: ToolContext) {
  const others = (draft.notes ?? []).filter(note => note.title !== AGENT_NOTE);
  if (!text.trim()) return others;
  const own = (draft.notes ?? []).find(note => note.title === AGENT_NOTE);
  return [
    ...others,
    { id: own?.id ?? (await context.requestKey('note')), title: AGENT_NOTE, text }
  ];
}

/** A re-stitch that does not say how it ends takes the end the person chose in their settings. */
async function withOwnEnd(draft: LaunchDraft, context: ToolContext): Promise<LaunchDraft> {
  const catalog = draft.catalog;
  if (!catalog?.restitchEnabled || catalog.restitchTail) return draft;
  const own = await context.rpc<Row | null>('get_effective_restitch_defaults', {
    p_team: context.space.id
  });
  return isRow(own) && own.endKind === 'video'
    ? { ...draft, catalog: { ...catalog, restitchTail: 'video' } }
    : draft;
}
