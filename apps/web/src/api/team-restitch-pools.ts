/**
 * The pictures and videos a re-stitch adds, on three levels (102): the team's, the space's and one's
 * own. The nearest level with files stands; beside one's own the reader picks whether the shared go in
 * too, and switches single shared files off for themselves. An older server knows none of it, and says
 * so with null.
 */

import {
  parseRestitchSourcesListing,
  type RestitchPoolSummary,
  type RestitchSlot,
  type RestitchSourceInput,
  type RestitchSourcesListing
} from '@video-compressor/shared';
import { rememberSpaceBackend } from './space-storage';
import { TeamApiError, untypedTeamRpcIfPresent, type RestitchPoolVideos } from './team';

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const textOrNull = (value: unknown): string | null =>
  typeof value === 'string' && value ? value : null;
const count = (value: unknown): number => {
  const read = Number(value);
  return Number.isFinite(read) && read > 0 ? read : 0;
};
const size = (value: unknown): number | null => count(value) || null;
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.filter(isRow) : []);
const unread = () => new TeamApiError('INVALID_RESPONSE', false);

/** The answer of a function; null from a server that has not got it. */
async function ask(name: string, args: Row): Promise<Row | null> {
  const answer = await untypedTeamRpcIfPresent(name, args);
  if (!answer.present) return null;
  if (!isRow(answer.data)) throw unread();
  return answer.data;
}
async function tell(name: string, args: Row): Promise<Row> {
  const answer = await ask(name, args);
  if (!answer) throw new TeamApiError('INVALID_RESPONSE', true);
  return answer;
}

export type RestitchLevel = 'mine' | 'space' | 'crew';
/** What goes in beside one's own files: nothing, the shared ones too, or only the shared ones. */
export type RestitchPoolMode = 'own' | 'both' | 'shared';

export interface RestitchPoolGroup {
  level: RestitchLevel;
  images: number;
  videos: number;
  /** Switched off by the reader, for the reader. */
  imagesOff: number;
  videosOff: number;
  /** How many of them the next videos are drawn from. */
  takenImages: number;
  takenVideos: number;
}
export interface RestitchPoolSlot {
  groups: RestitchPoolGroup[];
  mode: RestitchPoolMode;
  canChoose: boolean;
}
export interface RestitchPools {
  /** The reader's own files are the space's. */
  owner: boolean;
  /** Whose lengths and switches of the ends stand. */
  settings: 'mine' | 'space';
  startOn: boolean;
  endOn: boolean;
  endKind: 'image' | 'video';
  /** The space the team's files lie in; null outside a team. */
  home: string | null;
  /** The reader keeps the team's files. */
  manages: boolean;
  start: RestitchPoolSlot;
  end: RestitchPoolSlot;
}

const LEVELS: ReadonlySet<string> = new Set(['mine', 'space', 'crew']);
const MODES: ReadonlySet<string> = new Set(['own', 'both', 'shared']);

function slotOf(value: unknown): RestitchPoolSlot {
  if (!isRow(value) || !MODES.has(text(value.mode))) throw unread();
  return {
    mode: value.mode as RestitchPoolMode,
    canChoose: value.canChoose === true,
    groups: rows(value.groups)
      .filter(group => LEVELS.has(text(group.level)))
      .map(group => ({
        level: group.level as RestitchLevel,
        images: count(group.images),
        videos: count(group.videos),
        imagesOff: count(group.imagesOff),
        videosOff: count(group.videosOff),
        takenImages: count(group.takenImages),
        takenVideos: count(group.takenVideos)
      }))
  };
}

function poolsOf(data: Row): RestitchPools {
  const home = textOrNull(data.home);
  // The list of one's own spaces does not name it, and an unnamed space is taken for a Drive one.
  if (home) rememberSpaceBackend(home, 'r2');
  return {
    owner: data.owner === true,
    settings: data.settings === 'mine' ? 'mine' : 'space',
    startOn: data.startOn !== false,
    endOn: data.endOn !== false,
    endKind: data.endKind === 'video' ? 'video' : 'image',
    home,
    manages: data.manages === true,
    start: slotOf(data.start),
    end: slotOf(data.end)
  };
}

export async function readRestitchPools(teamId: string): Promise<RestitchPools | null> {
  const data = await ask('restitch_pools', { p_team: teamId });
  return data && poolsOf(data);
}

export interface RestitchPoolFile {
  id: string;
  /** The space it lies in: the reader's own, or the head's of the team. */
  teamId: string;
  kind: 'image' | 'video';
  name: string;
  /** What the switch goes by: the same picture under two names is one. */
  content: string;
  contentId: string;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  spriteSpanMs: number | null;
  off: boolean;
}

/** The files of a level one by one, folders opened. The server names a thousand at most. */
export async function readRestitchPoolFiles(
  teamId: string,
  level: RestitchLevel,
  slot: RestitchSlot
): Promise<{ total: number; files: RestitchPoolFile[] }> {
  const data = await tell('restitch_pool_files', { p_team: teamId, p_level: level, p_slot: slot });
  const files = rows(data.files).map((file): RestitchPoolFile => ({
    id: text(file.id),
    teamId: text(file.teamId) || teamId,
    kind: file.kind === 'video' ? 'video' : 'image',
    name: text(file.name),
    content: text(file.content),
    contentId: text(file.contentId),
    mimeType: text(file.mimeType),
    sizeBytes: count(file.sizeBytes),
    width: size(file.width),
    height: size(file.height),
    durationMs: size(file.durationMs),
    spriteSpanMs: size(file.spriteSpanMs),
    off: file.off === true
  }));
  for (const home of new Set(files.map(file => file.teamId)))
    if (home !== teamId) rememberSpaceBackend(home, 'r2');
  return { total: count(data.total), files };
}

export const chooseRestitchPool = async (
  teamId: string,
  slot: RestitchSlot,
  mode: RestitchPoolMode
): Promise<RestitchPools> =>
  poolsOf(await tell('set_restitch_pool_choice', { p_team: teamId, p_slot: slot, p_mode: mode }));

export const switchRestitchFiles = async (
  teamId: string,
  contents: readonly string[],
  off: boolean
): Promise<RestitchPools> =>
  poolsOf(
    await tell('set_restitch_pool_off', { p_team: teamId, p_contents: [...contents], p_off: off })
  );

/** One's own files. The person's lengths and switches stay as they are. */
export async function saveMyRestitchSources(
  teamId: string,
  slot: RestitchSlot,
  items: readonly RestitchSourceInput[]
): Promise<RestitchSourcesListing> {
  const parsed = parseRestitchSourcesListing(
    await tell('save_my_restitch_sources', { p_team: teamId, p_slot: slot, p_items: [...items] })
  );
  if (!parsed.ok) throw unread();
  return parsed.value;
}

export async function followSpaceRestitch(teamId: string, useOwner: boolean): Promise<void> {
  await tell('set_my_restitch_use_owner', { p_team: teamId, p_use_owner: useOwner });
}

export interface CatalogRestitchAuthor {
  /** Whose files the catalog's videos are made with; null: whoever's computer is at work. */
  who: 'me' | 'space' | 'person' | null;
  name: string | null;
  /** The end the catalog was given when it was made; null: the settings' own. */
  end: 'image' | 'video' | null;
}

export async function readCatalogRestitchAuthor(
  teamId: string,
  catalogId: string
): Promise<CatalogRestitchAuthor | null> {
  const data = await ask('catalog_restitch_author', { p_team: teamId, p_catalog: catalogId });
  if (!data) return null;
  const who = data.who;
  return {
    who: who === 'me' || who === 'space' || who === 'person' ? who : null,
    name: textOrNull(data.name),
    end: data.end === 'image' || data.end === 'video' ? data.end : null
  };
}

// The team's files, for those who keep them ----------------------------------------------------

export interface CrewRestitchSources {
  pools: Record<RestitchSlot, RestitchPoolSummary>;
  videos: RestitchPoolVideos;
  /** The spaces of the team, the head's own among them. */
  spaces: number;
  /** Those whose videos are made with the team's files now. */
  taking: number;
}

function crewOf(data: Row): CrewRestitchSources {
  const listing = parseRestitchSourcesListing({ pools: data.pools });
  if (!listing.ok) throw unread();
  const sources: Record<string, number> = {};
  for (const [id, videos] of Object.entries(isRow(data.sourceVideos) ? data.sourceVideos : {}))
    if (count(videos)) sources[id] = count(videos);
  return {
    pools: listing.value.pools,
    videos: { count: count(data.videos), sources },
    spaces: count(data.spaces),
    taking: count(data.taking)
  };
}

export async function readCrewRestitchSources(home: string): Promise<CrewRestitchSources | null> {
  const data = await ask('crew_restitch_sources', { p_home: home });
  return data && crewOf(data);
}

export const saveCrewRestitchSources = async (
  home: string,
  slot: RestitchSlot,
  items: readonly RestitchSourceInput[]
): Promise<CrewRestitchSources> =>
  crewOf(
    await tell('set_crew_restitch_sources', { p_home: home, p_slot: slot, p_items: [...items] })
  );
