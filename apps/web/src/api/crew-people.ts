import { TeamApiError, untypedTeamRpc, untypedTeamRpcIfPresent } from './team';

/** The people of a team and the room each of them has: a place is one person with one space (101). */
export interface CrewAmount {
  gb: number;
  people: number;
}
/** What a space will be off the team: on its own plan, open with the room it has without one, or closed. */
export interface CrewBack {
  kind: 'plan' | 'room' | 'closes';
  bytes: number;
  /** Of its own plan, and only to the person whose space it is. */
  days: number | null;
  /** Closed, it will still give its files to its owner: not one Soty closed on purpose. */
  exit?: boolean;
}
export interface CrewPlace {
  /** Of the space, or of the invitation while nobody has come. */
  id: string;
  state: 'head' | 'in' | 'waits';
  space: string;
  person: string;
  /** Of an invitation only. */
  email: string;
  /** Null while the lead has no plan the team fits into. */
  gb: number | null;
  /** Taken, rounded up. Of an invitation: what they came with, when the place is smaller. */
  usedGb: number | null;
  /** How many may work in the space; null where nothing limits it. */
  members: number | null;
  people: number;
  /** How many people the plan lets into the space of the head; null where nothing but the product limits it. */
  mostMembers: number | null;
  /** Of a space that has come. */
  back: CrewBack | null;
}
export interface CrewLead {
  role: 'head';
  held: boolean;
  until: string | null;
  /** The plan has no last day: more of it is taken here, with no payment. */
  stays: boolean;
  /** What one more person adds to the plan. */
  personGb: number;
  pool: CrewAmount | null;
  free: CrewAmount | null;
  places: CrewPlace[];
}
export interface CrewMine {
  role: 'joined';
  /** Who leads the team. */
  person: string;
  held: boolean;
  gb: number | null;
  usedGb: number;
  back: CrewBack;
}
export type CrewPeople = CrewLead | CrewMine | { role: 'none' };

export interface CrewPeopleClient {
  /** Null from a server that knows no people of a team. */
  read: (teamId: string, signal?: AbortSignal) => Promise<CrewPeople | null>;
  /** The id of the invitation: the same address is the same place. */
  add: (home: string, email: string, gb: number) => Promise<string>;
  set: (
    home: string,
    place: string,
    change: { gb?: number; members?: number; email?: string }
  ) => Promise<CrewPeople>;
  /** What the plan will have, not what is added: pressed twice, it adds nothing twice. */
  buy: (
    home: string,
    plan: CrewAmount,
    give?: { place: string; gb: number }
  ) => Promise<CrewPeople>;
}

type Row = Record<string, unknown>;
const row = (value: unknown): Row | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : null;
const whole = (value: unknown): number | null =>
  Number.isSafeInteger(value) ? Number(value) : null;
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

function amount(value: unknown): CrewAmount | null {
  const from = row(value);
  const gb = whole(from?.gb);
  const people = whole(from?.people);
  return gb === null || people === null ? null : { gb, people };
}

const KINDS: readonly unknown[] = ['plan', 'room', 'closes'] satisfies CrewBack['kind'][];
function backOf(value: unknown): CrewBack | null {
  const from = row(value);
  if (!from) return null;
  const days = whole(from.days);
  const kind = KINDS.includes(from.kind) ? (from.kind as CrewBack['kind']) : days ? 'plan' : 'room';
  return { kind, bytes: Number(from.bytes) || 0, days, ...(from.exit === true && { exit: true }) };
}

function place(value: unknown): CrewPlace | null {
  const from = row(value);
  const state = from?.state;
  if (!from || typeof from.id !== 'string') return null;
  if (state !== 'head' && state !== 'in' && state !== 'waits') return null;
  return {
    id: from.id,
    state,
    space: text(from.space),
    person: text(from.person),
    email: text(from.email),
    gb: whole(from.gb),
    usedGb: whole(from.usedGb),
    members: whole(from.members),
    people: whole(from.people) ?? 0,
    mostMembers: whole(from.mostMembers),
    back: backOf(from.back)
  };
}

/** Null for an answer that is not one: room read wrong would be given out wrong. */
export function parseCrewPeople(value: unknown): CrewPeople | null {
  const from = row(Array.isArray(value) && value.length === 1 ? value[0] : value);
  if (from?.role === 'none') return { role: 'none' };
  if (from?.role === 'joined') {
    return {
      role: 'joined',
      person: text(from.person),
      held: from.held === true,
      gb: whole(from.gb),
      usedGb: whole(from.usedGb) ?? 0,
      back: backOf(from.back) ?? { kind: 'room', bytes: 0, days: null }
    };
  }
  if (from?.role !== 'head') return null;
  const held = from.held === true;
  const pool = amount(from.pool);
  const free = amount(from.free);
  const places = (Array.isArray(from.places) ? from.places : []).map(place);
  if ((held && (!pool || !free)) || places.includes(null)) return null;
  return {
    role: 'head',
    held,
    until: typeof from.until === 'string' ? from.until : null,
    stays: from.stays === true,
    personGb: whole(from.personGb) ?? 0,
    pool: held ? pool : null,
    free: held ? free : null,
    places: places as CrewPlace[]
  };
}

function parsed(value: unknown): CrewPeople {
  const people = parseCrewPeople(value);
  if (!people) throw new TeamApiError('INVALID_RESPONSE', false);
  return people;
}

export const crewPeopleApi: CrewPeopleClient = {
  read: async (teamId, signal) => {
    const answer = await untypedTeamRpcIfPresent(
      'crew_people',
      { p_team: teamId },
      signal ? { signal } : {}
    );
    return answer.present ? parsed(answer.data) : null;
  },
  add: async (home, email, gb) => {
    const id = await untypedTeamRpc('crew_place_add', { p_home: home, p_email: email, p_gb: gb });
    if (typeof id !== 'string') throw new TeamApiError('INVALID_RESPONSE', false);
    return id;
  },
  set: async (home, id, { gb, members, email }) =>
    parsed(
      await untypedTeamRpc('crew_place_set', {
        p_home: home,
        p_place: id,
        ...(gb === undefined ? {} : { p_gb: gb }),
        ...(members === undefined ? {} : { p_members: members }),
        ...(email === undefined ? {} : { p_email: email })
      })
    ),
  buy: async (home, plan, give) =>
    parsed(
      await untypedTeamRpc('crew_buy', {
        p_home: home,
        p_people: plan.people,
        p_gb: plan.gb,
        ...(give ? { p_place: give.place, p_place_gb: give.gb } : {})
      })
    )
};

/** Whose the invitation is, enough to pick the account by: «m•••@example.com». */
export async function readCrewPlaceHint(id: string, signal?: AbortSignal): Promise<string | null> {
  const answer = await untypedTeamRpcIfPresent(
    'crew_place_hint',
    { p_ask: id },
    signal ? { signal } : {}
  );
  return answer.present && typeof answer.data === 'string' ? answer.data : null;
}
