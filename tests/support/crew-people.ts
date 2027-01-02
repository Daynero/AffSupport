import type { Crew } from '../../apps/web/src/api/team-inserts';
import type { CrewLead, CrewPeopleClient, CrewPlace } from '../../apps/web/src/api/crew-people';
import { TeamApiError } from '../../apps/web/src/api/team';

/** A place of a team as the server tells of it (101). */
export const crewPlace = (id: string, over: Partial<CrewPlace> = {}): CrewPlace => ({
  id,
  state: 'in',
  space: `Space ${id}`,
  person: `person-${id}`,
  email: '',
  gb: 30,
  usedGb: 5,
  members: 50,
  people: 1,
  mostMembers: null,
  back: { kind: 'room', bytes: 25_000_000_000, days: null },
  ...over
});

/** A lead's plan that answers as the server does: what does not fit is refused and changes nothing. */
export function crewServer(places: CrewPlace[], plan: Partial<CrewLead> = {}) {
  let pool = plan.pool ?? { gb: 120, people: 4 };
  let list = places;
  let asked = 0;
  const lead = (): CrewLead => ({
    role: 'head',
    held: true,
    until: null,
    stays: true,
    personGb: 30,
    ...plan,
    // A plan that is not shared now has no numbers, and lets nothing be changed.
    pool: plan.held === false ? null : pool,
    free:
      plan.held === false
        ? null
        : {
            gb: pool.gb - list.reduce((sum, { gb }) => sum + (gb ?? 0), 0),
            people: pool.people - list.length
          },
    places: list
  });
  const put = (id: string, change: Partial<CrewPlace>) => {
    const next = list.map(place => (place.id === id ? { ...place, ...change } : place));
    if (next.reduce((sum, { gb }) => sum + (gb ?? 0), 0) > pool.gb)
      throw new TeamApiError('CREW_NO_ROOM', false);
    list = next;
  };
  const calls: unknown[][] = [];
  const client: CrewPeopleClient = {
    read: async () => lead(),
    add: async (home, email, gb) => {
      calls.push(['add', home, email, gb]);
      asked += 1;
      const id = `30000000-0000-4000-8000-${String(asked).padStart(12, '0')}`;
      list = [...list, crewPlace(id, { state: 'waits', email, gb, space: '', person: '' })];
      return id;
    },
    set: async (home, id, change) => {
      calls.push(['set', home, id, change]);
      if (plan.held === false) throw new TeamApiError('WRONG_STATE', false);
      put(id, change);
      return lead();
    },
    buy: async (home, next, give) => {
      calls.push(give ? ['buy', home, next, give] : ['buy', home, next]);
      pool = next;
      if (give) put(give.place, { gb: give.gb });
      return lead();
    }
  };
  return {
    client,
    calls,
    lead,
    drop: (id: string) => (list = list.filter(place => place.id !== id))
  };
}

/** The same team as the overview of its spaces tells of it. */
export const crewOf = (places: readonly CrewPlace[]): Crew => ({
  role: 'head',
  spaces: places
    .filter(({ state }) => state !== 'waits')
    .map(({ id, space, person, state }) => ({
      id,
      name: space,
      owner: person,
      own: state === 'head',
      people: [person],
      usedBytes: 0,
      capacityBytes: 1,
      lapsed: false,
      gives: 'off' as const,
      clips: null,
      total: null
    }))
});
