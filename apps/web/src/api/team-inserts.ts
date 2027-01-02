/**
 * The inserts of a team (100): the folders a space gives, what of them the team takes, and the
 * spaces that are one team. An older server knows none of it, and says so with null.
 */

import { CLIP_LOOKS_VERSION, type ClipTheme } from '@video-compressor/shared';
import { teamErrorCodeOf } from '../team/errors';
import { TeamApiError, untypedTeamRpcIfPresent } from './team';

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const count = (value: unknown): number => {
  const read = Number(value);
  return Number.isFinite(read) ? read : 0;
};
const size = (value: unknown): number | null => (count(value) > 0 ? count(value) : null);
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.filter(isRow) : []);
const texts = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string') : [];

/** The answer of a function; null from a server that has not got it. */
async function ask(name: string, args: Row, signal?: AbortSignal): Promise<Row | null> {
  const answer = await untypedTeamRpcIfPresent(name, args, signal ? { signal } : {});
  if (!answer.present) return null;
  if (!isRow(answer.data)) throw new TeamApiError('INVALID_RESPONSE', false);
  return answer.data;
}
async function tell(name: string, args: Row): Promise<unknown> {
  const answer = await untypedTeamRpcIfPresent(name, args);
  if (!answer.present) throw new TeamApiError('INVALID_RESPONSE', true);
  return answer.data;
}

// What the studio takes ---------------------------------------------------------------------

export interface GivenGroup {
  /** The folder of the clips. */
  id: string;
  /** Its place under the folder that was picked, which is named first. */
  path: string[];
  clips: number;
}
export interface GivenRoot {
  id: string;
  name: string;
  description: string;
  groups: GivenGroup[];
}
export interface GivenSource {
  /** The space the folders lie in. */
  teamId: string;
  /** Its name; null for the reader's own space. */
  space: string | null;
  /** Grows with every refresh: the clips are read again only then. */
  version: number;
  /** How many clips there will be, while they are still being looked at; null when they are not. */
  total: number | null;
  roots: GivenRoot[];
}
export interface GivenInserts {
  /** The space is on a team's tariff, or in a team: there is something to choose from. */
  team: boolean;
  /** The reader keeps the inserts of this space. */
  manage: boolean;
  /** The reader is a content manager: launches and accounts are not theirs. */
  content: boolean;
  /** The reader's run waits for the чарунки of this day. */
  resume: boolean;
  /** The folders this space gives, for the marks in the file browser. */
  folders: string[];
  sources: GivenSource[];
}

export async function readGivenInserts(
  teamId: string,
  signal?: AbortSignal
): Promise<GivenInserts | null> {
  const data = await ask('space_inserts', { p_team: teamId }, signal);
  if (!data) return null;
  return {
    team: data.team === true,
    manage: data.manage === true,
    content: data.content === true,
    resume: data.resume === true,
    folders: texts(data.folders),
    sources: rows(data.sources).map(source => ({
      teamId: text(source.teamId),
      space: textOrNull(source.space),
      version: count(source.version),
      total: size(source.total),
      roots: rows(source.roots).map(root => ({
        id: text(root.id),
        name: text(root.name),
        description: text(root.description),
        groups: rows(root.groups).map(group => ({
          id: text(group.id),
          path: texts(group.path),
          clips: count(group.clips)
        }))
      }))
    }))
  };
}

export interface GivenClip {
  id: string;
  contentId: string;
  name: string;
  durationMs: number | null;
  width: number | null;
  height: number | null;
  note: string;
  spriteSpanMs: number | null;
  /** The theme it was sorted into, by its id. */
  theme: string | null;
  /** Nobody could look at it: it is planned by its name. */
  refused: boolean;
}
export interface GivenFolder {
  id: string;
  themes: ClipTheme[];
  clips: GivenClip[];
}
const clipOf = (row: Row): GivenClip => ({
  id: text(row.id),
  contentId: text(row.contentId ?? row.content_id),
  name: text(row.name),
  durationMs: size(row.durationMs ?? row.duration_ms),
  width: size(row.width),
  height: size(row.height),
  note: text(row.note),
  spriteSpanMs: size(row.spriteSpanMs ?? row.sprite_span_ms),
  theme: textOrNull(row.theme),
  refused: row.refused === true
});

/** The function takes this many folders a call. */
const FOLDERS_MAX = 60;

export async function readGivenClips(
  teamId: string,
  source: string,
  folders: readonly string[],
  signal?: AbortSignal
): Promise<GivenFolder[]> {
  const found: GivenFolder[] = [];
  for (let at = 0; at < folders.length; at += FOLDERS_MAX) {
    const data = await ask(
      'space_insert_clips',
      { p_team: teamId, p_source: source, p_folders: folders.slice(at, at + FOLDERS_MAX) },
      signal
    );
    found.push(
      ...rows(data?.folders).map(folder => ({
        id: text(folder.id),
        themes: rows(folder.themes).map(theme => ({
          id: text(theme.id),
          name: text(theme.name),
          family: text(theme.family) || text(theme.name),
          about: text(theme.about)
        })),
        clips: rows(folder.clips).map(clipOf)
      }))
    );
  }
  return found;
}

/** The function takes this many clips a call. */
const CLIPS_MAX = 500;

/** What is known of clips a montage was made of; those that are read no more are not there. */
export async function readGivenFacts(
  source: string,
  materials: readonly string[],
  signal?: AbortSignal
): Promise<GivenClip[]> {
  const found: GivenClip[] = [];
  for (let at = 0; at < materials.length; at += CLIPS_MAX) {
    const answer = await untypedTeamRpcIfPresent(
      'space_insert_facts',
      { p_source: source, p_materials: materials.slice(at, at + CLIPS_MAX) },
      signal ? { signal } : {}
    );
    if (answer.present) found.push(...rows(answer.data).map(clipOf));
  }
  return found;
}

// The folders a space gives -------------------------------------------------------------------

/** How many clips the folders of a space may hold; of the folders, `INSERTS_MAX_FOLDERS`. */
export const SPACE_INSERTS_MAX_CLIPS = 3000;

export type InsertChange = 'added' | 'renamed' | 'moved' | 'removed';
export interface InsertsRun {
  /** Whose it is, when it is not the reader's. */
  by: string | null;
  job: string | null;
  done: number;
  total: number;
  sorting: boolean;
  /** The чарунки of the day are spent: it goes on with tomorrow's. */
  later: boolean;
  /** Somebody is at work now. */
  live: boolean;
}
export interface InsertsReview {
  roots: {
    id: string;
    name: string;
    description: string;
    state: 'live' | 'trashed' | 'gone';
    leaving: boolean;
    folders: number;
    clips: number;
    changes: Record<InsertChange, { count: number; names: string[] }>;
  }[];
  folders: number;
  clips: number;
  /** Clips to look at, those whose picture is still being made, and what the month has left. */
  waiting: number;
  preparing: number;
  left: number;
  changed: boolean;
  ready: { clips: number; at: string; version: number } | null;
  /** The spaces that read these inserts. */
  spaces: number;
  run: InsertsRun | null;
}

const runOf = (value: unknown): InsertsRun | null =>
  isRow(value)
    ? {
        by: textOrNull(value.by),
        job: textOrNull(value.job),
        done: count(value.done),
        total: count(value.total),
        sorting: value.sorting === true,
        later: value.later === true,
        live: value.live === true
      }
    : null;
const changeOf = (value: unknown) =>
  isRow(value) ? { count: count(value.count), names: texts(value.names) } : { count: 0, names: [] };

export async function readInsertsReview(
  teamId: string,
  signal?: AbortSignal
): Promise<InsertsReview | null> {
  const data = await ask(
    'space_inserts_review',
    { p_team: teamId, p_version: CLIP_LOOKS_VERSION },
    signal
  );
  if (!data) return null;
  const ready = isRow(data.ready) ? data.ready : null;
  return {
    roots: rows(data.roots).map(root => {
      const changes = isRow(root.changes) ? root.changes : {};
      return {
        id: text(root.id),
        name: text(root.name),
        description: text(root.description),
        state: root.state === 'trashed' || root.state === 'gone' ? root.state : 'live',
        leaving: root.leaving === true,
        folders: count(root.folders),
        clips: count(root.clips),
        changes: {
          added: changeOf(changes.added),
          renamed: changeOf(changes.renamed),
          moved: changeOf(changes.moved),
          removed: changeOf(changes.removed)
        }
      };
    }),
    folders: count(data.folders),
    clips: count(data.clips),
    waiting: count(data.waiting),
    preparing: count(data.preparing),
    left: count(data.left),
    changed: data.changed === true,
    ready: ready && {
      clips: count(ready.clips),
      at: text(ready.at),
      version: count(ready.version)
    },
    spaces: count(data.spaces),
    run: runOf(data.run)
  };
}

/** The folders with something to do, from the top of the list down, and the clips to look at. */
export async function readInsertsWork(
  teamId: string
): Promise<{ id: string; contents: string[] }[]> {
  const data = await tell('space_inserts_work', {
    p_team: teamId,
    p_version: CLIP_LOOKS_VERSION
  });
  return rows(data).map(folder => ({ id: text(folder.id), contents: texts(folder.contents) }));
}

export const addInsertRoots = async (teamId: string, folders: readonly string[]) =>
  void (await tell('add_space_insert_roots', { p_team: teamId, p_folders: folders }));

export const setInsertRoot = async (
  teamId: string,
  folder: string,
  change: { leaving?: boolean; description?: string }
) =>
  void (await tell('set_space_insert_root', {
    p_team: teamId,
    p_folder: folder,
    p_leaving: change.leaving ?? null,
    p_description: change.description ?? null
  }));

/** Says how the run goes, and is told whose run it is by now. */
export async function holdInserts(
  teamId: string,
  job: string,
  state: 'start' | 'run' | 'sorting' | 'later' | 'stop',
  done: number,
  total: number
): Promise<InsertsRun | null> {
  return runOf(
    await tell('hold_space_inserts', {
      p_team: teamId,
      p_job: job,
      p_state: state,
      p_done: done,
      p_total: total
    })
  );
}

export const refreshInserts = async (teamId: string) =>
  void (await tell('refresh_space_inserts', { p_team: teamId, p_version: CLIP_LOOKS_VERSION }));

// The spaces of a team ------------------------------------------------------------------------

export type CrewGives = 'on' | 'off' | 'asked';
const givesOf = (value: unknown): CrewGives =>
  value === 'on' || value === 'asked' ? value : 'off';

/** The head asks for the inserts of a space that was moved without a word: all its owner is told. */
export interface CrewWants {
  head: string;
  clips: number;
  spaces: number;
}

export type Crew =
  | {
      role: 'head';
      wants?: CrewWants;
      spaces: {
        id: string;
        name: string;
        owner: string;
        own: boolean;
        people: string[];
        usedBytes: number;
        capacityBytes: number;
        lapsed: boolean;
        gives: CrewGives;
        clips: number | null;
        /** Of how many, while they are still being looked at. */
        total: number | null;
      }[];
    }
  | {
      role: 'joined';
      /** Who leads it. */
      head: string;
      gives: CrewGives;
      clips: number;
      spaces: number;
    }
  | { role: 'none'; wants?: CrewWants };

/** What this space is in its team; null from a server that knows no teams of spaces. */
export async function readCrew(teamId: string, signal?: AbortSignal): Promise<Crew | null> {
  const data = await ask('crew_overview', { p_team: teamId }, signal);
  if (!data) return null;
  const by = (one: Record<string, unknown>) => ({
    head: text(one.head),
    clips: count(one.clips),
    spaces: count(one.spaces)
  });
  const wants = data.wants ? { wants: by(data.wants as Record<string, unknown>) } : {};
  if (data.role === 'head')
    return {
      role: 'head',
      ...wants,
      spaces: rows(data.spaces).map(space => ({
        id: text(space.id),
        name: text(space.name),
        owner: text(space.owner),
        own: space.own === true,
        people: texts(space.people),
        usedBytes: count(space.usedBytes),
        capacityBytes: count(space.capacityBytes),
        lapsed: space.lapsed === true,
        gives: givesOf(space.gives),
        clips: space.clips === null || space.clips === undefined ? null : count(space.clips),
        total: size(space.total)
      }))
    };
  if (data.role === 'joined')
    return {
      role: 'joined',
      gives: givesOf(data.gives),
      ...by(data)
    };
  return { role: 'none', ...wants };
}

/** An ask to join a team, and the spaces of the person that may. */
export interface CrewAsk {
  id: string;
  head: string;
  /** The room there will be; null while the team has no plan of its own. */
  gb: number | null;
  /** The space they have chosen already, while the lead finds room for it. */
  wants: string | null;
  /** The days of the own plan wait while the space is in the team. */
  stands: boolean;
  /** `empty`: the one every new person is given, not a space of theirs yet. */
  spaces: { id: string; name: string; usedGb: number; empty: boolean }[];
  /** In a team already. */
  busy: { id: string; name: string }[];
}
export async function readCrewAsks(signal?: AbortSignal): Promise<CrewAsk[]> {
  const answer = await untypedTeamRpcIfPresent('my_crew_asks', {}, signal ? { signal } : {});
  if (!answer.present) return [];
  return rows(answer.data).map(one => ({
    id: text(one.id),
    head: text(one.head),
    gb: one.held === true ? count(one.gb) : null,
    wants: text(one.wants) || null,
    stands: one.stands === true,
    spaces: rows(one.spaces).map(space => ({
      id: text(space.id),
      name: text(space.name),
      usedGb: count(space.usedGb),
      empty: space.empty === true
    })),
    busy: rows(one.busy).map(space => ({ id: text(space.id), name: text(space.name) }))
  }));
}

/** `waits`: more is taken in the space than the lead gave, and it joins once there is room. */
export interface CrewEntry {
  state: 'in' | 'waits';
  team: string;
}

export const crewApi = {
  takeBack: (askId: string) => tell('crew_take_back', { p_ask: askId }),
  /** Without a space it is the one they were given, or a new one. */
  accept: async (askId: string, teamId: string | null): Promise<CrewEntry> => {
    const data = (await tell('crew_accept', {
      p_ask: askId,
      ...(teamId ? { p_team: teamId } : {})
    })) as Record<string, unknown> | null;
    const team = text(data?.team);
    if (!team) throw new TeamApiError('INVALID_RESPONSE', false);
    return { state: data?.state === 'waits' ? 'waits' : 'in', team };
  },
  decline: (askId: string) => tell('crew_decline', { p_ask: askId }),
  leave: (teamId: string) => tell('crew_leave', { p_team: teamId }),
  remove: (home: string, teamId: string) => tell('crew_remove', { p_home: home, p_team: teamId }),
  setGives: (home: string, teamId: string, on: boolean) =>
    tell('crew_set_gives', { p_home: home, p_team: teamId, p_on: on }),
  answerGives: (teamId: string, on: boolean) =>
    tell('crew_answer_gives', { p_team: teamId, p_on: on })
};

// What a person does in the space --------------------------------------------------------------

export interface SpaceDuties {
  mine: 'content' | null;
  members: readonly string[];
  invitations: readonly string[];
}
const NO_DUTIES: SpaceDuties = { mine: null, members: [], invitations: [] };

/** Who is a content manager here. Nobody, where the server has no such duty or does not say. */
export async function readDuties(teamId: string, signal?: AbortSignal): Promise<SpaceDuties> {
  const data = await ask('space_duties', { p_team: teamId }, signal).catch(error => {
    if (teamErrorCodeOf(error) === 'PERMISSION_DENIED') return null;
    throw error;
  });
  if (!data) return NO_DUTIES;
  return {
    mine: data.mine === 'content' ? 'content' : null,
    members: texts(data.members),
    invitations: texts(data.invitations)
  };
}
export const setDuty = async (teamId: string, member: string, duty: 'content' | null) =>
  void (await tell('set_member_duty', { p_team: teamId, p_member: member, p_duty: duty }));
