import { query } from './db.js';

/**
 * How the Telegram support bot is doing (public.analytics_support_*, 20270402100000): is it on, what
 * the model cost this month, the day's figures, who waits for an answer and what did not arrive. No
 * name, chat or word of a conversation is in the projection. Before it exists the answer is
 * `unsupported`, never an empty list.
 */
const LIMIT = 100;
const DAYS = 14;
const MINUTE_MS = 60_000;

export interface SupportConversationRow {
  conversation_id: string;
  opened_at: string;
  last_message_at: string;
  closed_at: string | null;
  mode: string;
  needs_human: string | null;
  due_at: string | null;
  tries: number;
  waiting_since: string | null;
  from_person: number;
  from_bot: number;
  from_support: number;
  undelivered: number;
  unsent_since: string | null;
  last_error: string | null;
}

export interface SupportBotDiagnosis {
  status: 'ok' | 'unsupported';
  state: {
    enabled: boolean;
    ai_enabled: boolean;
    work_hours: string;
    answer_after_seconds: number;
    month_usd: number;
    monthly_cap_usd: number;
  } | null;
  days: Record<string, Record<string, number>>;
  conversations: SupportConversationRow[];
  findings: string[];
  blind_spots: string[];
}

const BLIND_SPOTS = [
  'Words, names and chats are not in the projection: read a conversation in its topic of the support group.',
  'Telegram taking a message does not prove that the person read it.',
  'Conversations are erased after private.support_settings.retention_days; only the day figures stay.'
];

const time = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  const parsed = Date.parse(value instanceof Date ? value.toISOString() : String(value));
  if (!Number.isFinite(parsed)) throw new Error('support-bot: malformed time in projection');
  return new Date(parsed).toISOString();
};
const figure = (value: unknown): number => {
  const parsed = Number(value ?? 0);
  if (!Number.isFinite(parsed) || parsed < 0)
    throw new Error('support-bot: malformed figure in projection');
  return parsed;
};

function findings(
  state: NonNullable<SupportBotDiagnosis['state']>,
  rows: readonly SupportConversationRow[],
  asOf: number
): string[] {
  const late = (since: string | null, minutes: number) =>
    since !== null && asOf - Date.parse(since) > minutes * MINUTE_MS;
  return [
    ...(state.month_usd >= state.monthly_cap_usd
      ? ['The month’s money for the model is spent: every question goes to a person.']
      : []),
    ...rows.flatMap(row => [
      ...(state.enabled && row.mode === 'bot' && late(row.due_at, 5)
        ? [`${row.conversation_id}: the bot should have answered at ${row.due_at}`]
        : []),
      ...(late(row.unsent_since, 10)
        ? [
            `${row.conversation_id}: something waits to be sent since ${row.unsent_since}${row.last_error ? `, ${row.last_error}` : ''}`
          ]
        : []),
      ...(row.closed_at === null && row.undelivered > 0
        ? [
            `${row.conversation_id}: ${row.undelivered} not delivered or not confirmed${row.last_error ? `, ${row.last_error}` : ''}`
          ]
        : []),
      ...(late(row.waiting_since, 24 * 60)
        ? [`${row.conversation_id}: waits for a person of support since ${row.waiting_since}`]
        : [])
    ])
  ];
}

export async function getSupportBot(
  asOf: string = new Date().toISOString()
): Promise<SupportBotDiagnosis> {
  const [projection] = await query<{ present: boolean }>(
    `select exists (select 1 from information_schema.tables
      where table_schema = 'public' and table_name = 'analytics_support_conversations') as present`,
    []
  );
  if (projection?.present !== true)
    return {
      status: 'unsupported',
      state: null,
      days: {},
      conversations: [],
      findings: [],
      blind_spots: [
        'The projection analytics_support_conversations is not in this database: nothing about the support bot can be said, not even that nobody wrote.',
        ...BLIND_SPOTS
      ]
    };
  const [settings] = await query<Record<string, unknown>>(
    'select * from public.analytics_support_state',
    []
  );
  if (!settings) throw new Error('support-bot: the settings row is missing');
  const state = {
    enabled: settings.enabled === true,
    ai_enabled: settings.ai_enabled === true,
    work_hours: `${String(settings.work_from).slice(0, 5)}-${String(settings.work_to).slice(0, 5)} Kyiv`,
    answer_after_seconds: figure(settings.answer_after_seconds),
    month_usd: figure(settings.month_usd),
    monthly_cap_usd: figure(settings.monthly_cap_usd)
  };
  const days: SupportBotDiagnosis['days'] = {};
  for (const row of await query<{ day: string; name: string; value: unknown }>(
    `select day::text as day, name, value from public.analytics_support_days
      where day > $1::timestamptz::date - ${DAYS} order by day desc, name`,
    [asOf]
  ))
    (days[row.day] ??= {})[row.name] = figure(row.value);
  const rows = await query<Record<string, unknown>>(
    `select * from public.analytics_support_conversations
      order by (closed_at is null) desc, last_message_at desc, conversation_id limit ${LIMIT + 1}`,
    []
  );
  const conversations = rows.slice(0, LIMIT).map((row): SupportConversationRow => {
    const error = row.last_error === null ? null : String(row.last_error);
    return {
      conversation_id: String(row.conversation_id),
      opened_at: time(row.opened_at) as string,
      last_message_at: time(row.last_message_at) as string,
      closed_at: time(row.closed_at),
      mode: String(row.mode),
      needs_human: row.needs_human === null ? null : String(row.needs_human),
      due_at: time(row.due_at),
      tries: figure(row.tries),
      waiting_since: time(row.waiting_since),
      from_person: figure(row.from_person),
      from_bot: figure(row.from_bot),
      from_support: figure(row.from_support),
      undelivered: figure(row.undelivered),
      unsent_since: time(row.unsent_since),
      last_error: error === null ? null : /^[A-Za-z_]+( \d{1,3})?$/u.test(error) ? error : 'UNKNOWN'
    };
  });
  return {
    status: 'ok',
    state,
    days,
    conversations,
    findings: [
      ...findings(state, conversations, Date.parse(asOf)),
      ...Object.entries(days)
        .filter(([, day]) => (day.topics_left ?? 0) > 0)
        .map(
          ([day, { topics_left }]) =>
            `${day}: ${topics_left} topics with old words stayed in the group; remove them by hand`
        )
    ],
    blind_spots: [
      ...(rows.length > LIMIT
        ? [`Truncated at ${LIMIT} conversations, the open and the latest first.`]
        : []),
      ...BLIND_SPOTS
    ]
  };
}
