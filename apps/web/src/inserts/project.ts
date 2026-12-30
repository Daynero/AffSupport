/**
 * What an auto-inserts project keeps (087): the recipe, what was read of the video, what the AI
 * said of it, the variations of the montage, and the exports. Everything else on screen is made
 * from this.
 *
 * `parseProjectData` is the one gate between the Studio's browser database and the tool: what
 * it does not understand it refuses whole, and the Studio then never writes over it.
 */

import {
  DEFAULT_INSERT_HOOK,
  INSERT_BLUR_MAX,
  insertBlur,
  parseFoundInserts,
  steadyTiming,
  withBlurOf,
  type Blurred,
  type FoundInserts,
  type InsertCaptionStyle,
  type InsertsAnswer,
  type InsertZoom
} from '@video-compressor/shared';
import { readWish, wishFolders } from './mix-wish';
import { studioDevice } from '../studio/device';
import type { MovieJob, MovieRecord } from '../studio/export/types';
import type { ClipFacts, MontageDoc, Picked } from '../studio/montage/types';
import { isLaid } from '../studio/montage/useMontage';
import { withoutExtension } from '../studio/project/store';
import { READY_LIMIT, type ReadyVideo, type StudioProject } from '../studio/project/types';
import type { ProjectBlueprint } from '../studio/project/useProject';
import type { VoiceoverAnalysis } from './api';
import {
  activeGroups,
  INITIAL_SETUP,
  INSERT_SOURCES,
  loadSetup,
  steadyHookSeconds,
  type InsertsGroup,
  type InsertsRoot,
  type InsertsSetup,
  type InsertSource
} from './job';

/** What was heard of the video, kept with the file it was heard in. */
export interface ProjectVoice {
  id: string;
  contentId: string | null;
  /** The words came from the space's transcript, not from listening. */
  fromTranscript: boolean;
  analysis: VoiceoverAnalysis;
}

/**
 * Where the old inserts of a finished video were found (088). It is kept with the file it was
 * found in: a project that is given another video has no use for it.
 */
export interface ProjectFound {
  videoId: string;
  contentId: string | null;
  found: FoundInserts;
}

export interface InsertsProjectData {
  version: 2;
  recipe: InsertsSetup;
  /**
   * The `composeKey` of the recipe the montage was composed from. Null: not composed yet. Every
   * one of `docs` was paid for with it.
   */
  composed: string | null;
  /**
   * What was paid for: what the words are about. Another rhythm is laid from it for nothing.
   * Null in a montage composed before it was kept.
   */
  answer: InsertsAnswer | null;
  voice: ProjectVoice | null;
  /** Of the files the documents use, and of the main video. */
  facts: readonly ClipFacts[];
  /** The recipe says how many of them are shown; the others wait for the number to grow back. */
  docs: readonly MontageDoc[];
  variation: number;
  /** When the montage was composed. */
  at: number;
  job: MovieJob | null;
  results: MovieRecord[];
  /** Replace-inserts mode only: what the search found. Absent in an auto-inserts project. */
  found?: ProjectFound | null;
}

/** The two tools that share this project: the same page in two modes. */
export type InsertsMode = 'inserts' | 'reinsert';
export const PROJECT_TOOL: InsertsMode = 'inserts';
export const REINSERT_TOOL: InsertsMode = 'reinsert';

/**
 * Where a mode keeps the form it was last left in. The folders are the space's, but the hook,
 * the music and the rhythm of one mode mean nothing in the other.
 */
export const recipeScopeOf = (scope: string, tool: InsertsMode): string =>
  tool === REINSERT_TOOL ? `${scope}#${REINSERT_TOOL}` : scope;

/** What stands in the recipe of a replaced video: no hook and no music, whatever was left. */
const withoutOpening = (recipe: InsertsSetup): InsertsSetup => ({
  ...recipe,
  hook: { ...recipe.hook, source: 'none' },
  music: null
});

/** What the search found, when it was found in this very video; null otherwise. */
export function foundOf(
  data: Pick<InsertsProjectData, 'found'> & { recipe: Pick<InsertsSetup, 'voice'> },
  contentId?: string | null
): FoundInserts | null {
  const { found } = data;
  if (!found || found.videoId !== data.recipe.voice?.id) return null;
  // A file replaced in the space after the search is another video.
  if (contentId && found.contentId && contentId !== found.contentId) return null;
  return found.found;
}
/** The results a project remembers. */
export const RESULTS_LIMIT = 50;

/**
 * What the montage is paid for: the video, the folders that are on with their descriptions, the
 * wish without its words of blur, which are carried out for nothing. The rhythm, the motion, the
 * hook, the music, «do not repeat» and where to save are not in it: changing them never asks for
 * a new montage. Nor is the number of variations: fewer are fewer of the ones there are, and more
 * are paid for by themselves.
 */
export function composeKey(setup: InsertsSetup): string {
  const folders = activeGroups(setup.folders)
    .map(group => [group.id, group.description.trim()] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return JSON.stringify([
    setup.voice?.id ?? null,
    folders,
    readWish(setup.wish, wishFolders(setup)).rest
  ]);
}

/**
 * A key as it is made now, from one kept when the number of variations was its fourth part, or
 * when the words of blur, or the shares of the folders, were part of the wish. The shares name
 * folders, and those the montage takes from the team are not in the project: they are read where
 * all of them are known and the keys are compared (`setup`).
 */
export function composeKeyOf(kept: string, setup?: Pick<InsertsSetup, 'folders'>): string {
  try {
    const parts: unknown = JSON.parse(kept);
    if (!Array.isArray(parts) || (parts.length !== 3 && parts.length !== 4)) return kept;
    const [voice, folders, wish] = parts;
    const paid =
      typeof wish === 'string' ? readWish(wish, setup ? wishFolders(setup) : []).rest : wish;
    return JSON.stringify([voice, folders, paid]);
  } catch {
    return kept;
  }
}

/** The data of a project that has just been made, from the recipe last used in this space. */
export function newProjectData(
  scope: string,
  tool: InsertsMode = PROJECT_TOOL
): InsertsProjectData {
  // The video is chosen again for every montage; the folders and the rhythm carry over.
  const recipe = { ...loadSetup(recipeScopeOf(scope, tool)), voice: null, fresh: false };
  return blankData(tool === REINSERT_TOOL ? withoutOpening(recipe) : recipe);
}

/**
 * Another montage with the recipe of this one, on another video; not saved yet. The wish stays
 * behind: it was said of this video.
 */
export function projectWithVideo(
  recipe: InsertsSetup,
  voice: Picked,
  tool: InsertsMode = PROJECT_TOOL
): Omit<StudioProject<InsertsProjectData>, 'updatedAt'> {
  const data = blankData({ ...recipe, voice, fresh: false, wish: '' });
  return {
    id: crypto.randomUUID(),
    tool,
    name: withoutExtension(voice.name),
    ...summaryOf(data),
    createdAt: Date.now(),
    revision: 0,
    data
  };
}

/** The finished videos that are in the space, newest first: what the Studio's «Ready» shelf lists. */
export function readyOf(results: readonly MovieRecord[]): ReadyVideo[] {
  const seen = new Set<string>();
  return results
    .flatMap((record): ReadyVideo[] =>
      record.result.state === 'done' && record.result.materialId
        ? [
            {
              id: record.result.materialId,
              name: record.result.name,
              at: record.finishedAt ?? record.started,
              folderId: record.folderId,
              ...(record.source ? { stitched: true as const } : {})
            }
          ]
        : []
    )
    .sort((a, b) => b.at - a.at)
    .filter(video => !seen.has(video.id) && seen.add(video.id))
    .slice(0, READY_LIMIT);
}

const summaryOf = ({ recipe, voice, composed, docs, results }: InsertsProjectData) => ({
  cover: recipe.voice?.id ?? null,
  // Counted only once there is a montage: before that the one document holds settings.
  variations: composed !== null || docs.some(isLaid) ? Math.min(docs.length, recipe.variations) : 0,
  // Of this video: another one was chosen and is not read yet.
  durationMs: voice && voice.id === recipe.voice?.id ? voice.analysis.durationMs : null,
  ready: readyOf(results)
});

export function blankData(recipe: InsertsSetup = INITIAL_SETUP): InsertsProjectData {
  return {
    version: 2,
    recipe,
    composed: null,
    answer: null,
    voice: null,
    facts: [],
    docs: [],
    variation: 0,
    at: 0,
    job: null,
    results: []
  };
}

/**
 * A project's data as a copy starts with: the recipe, the montage and what was read, but not
 * the exports. The original's job and results stay the original's.
 */
export function copyProjectData(data: unknown): unknown {
  const parsed = parseProjectData(data);
  // Data this version does not understand is handed back as it is, not rebuilt into a guess.
  return parsed ? { ...parsed, job: null, results: [] } : data;
}

/**
 * What of a project is the person's work: the recipe, the documents and whether they were
 * composed. What was read of the files, the exports and which variation is on screen change by
 * themselves.
 */
function workOf({ recipe, docs, composed }: InsertsProjectData): string {
  const folders = recipe.folders.map(({ id, groups }) => [
    id,
    (groups ?? []).flatMap(({ id, description, off }) =>
      description.trim() || off ? [[id, description.trim(), off]] : []
    )
  ]);
  return JSON.stringify([{ ...recipe, folders }, docs, composed]);
}

/** The export this browser is making: another one follows its own to the end. */
export const ownJob = (job: MovieJob | null): MovieJob | null =>
  job?.device && job.device !== studioDevice() ? null : job;

/**
 * One project out of two that were the same at `was` and were changed apart since, in two tabs
 * or on two computers: the side whose work was changed, with the exports of both. Null when both
 * changed the work, or when one cannot be read: those are two projects.
 */
export function mergeProjectData(
  was: unknown,
  ours: unknown,
  theirs: unknown
): { side: 'ours' | 'theirs'; data: unknown } | null {
  const [before, here, there] = [was, ours, theirs].map(parseProjectData);
  if (!before || !here || !there) return null;
  const [old, mine, other] = [before, here, there].map(workOf);
  const side = mine === old || mine === other ? 'theirs' : other === old ? 'ours' : null;
  if (!side) return null;
  const [kept, added] = side === 'ours' ? [here, there] : [there, here];
  const known = new Set(kept.results.map(result => result.id));
  const more = added.results.filter(result => !known.has(result.id));
  const over = new Set([...here.results, ...there.results].map(result => result.id));
  const going = (job: MovieJob | null) => (job && !over.has(job.id) ? job : null);
  // This browser knows how its own export is going, and another computer has only an old word of
  // it; one that is news here was started in another tab.
  const news = !ownJob(there.job) || here.job?.id === before.job?.id;
  const job = going(ownJob(here.job)) ?? (news ? going(there.job) : null);
  // What was found grows by itself, like the finished videos: it comes from the side that has
  // it for the video the project is on now.
  const found = foundOf(kept) ? kept.found : foundOf(added) ? added.found : kept.found;
  if (!more.length && job === kept.job && found === kept.found)
    return { side, data: side === 'ours' ? ours : theirs };
  const ended = (result: MovieRecord) => result.finishedAt ?? result.started;
  const results = [...kept.results, ...more]
    .sort((a, b) => ended(b) - ended(a))
    .slice(0, RESULTS_LIMIT);
  return { side, data: { ...kept, job, results, ...(found ? { found } : {}) } };
}

/** What the Studio needs to keep, name and list an inserts project. */
export function insertsBlueprint(
  scope: string,
  tool: InsertsMode = PROJECT_TOOL
): ProjectBlueprint<InsertsProjectData> {
  return {
    tool,
    blank: () => newProjectData(scope, tool),
    parse: parseProjectData,
    video: data => data.recipe.voice,
    summary: summaryOf,
    work: workOf,
    merge: mergeProjectData
  };
}

// ---------------------------------------------------------------- reading what was stored

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isNum = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const isStr = (value: unknown): value is string => typeof value === 'string';
const isBool = (value: unknown): value is boolean => typeof value === 'boolean';

/** A picked file or folder; undefined for something that is not one. */
function picked(value: unknown): { id: string; name: string } | null | undefined {
  if (value === null) return null;
  return isObj(value) && isStr(value.id) && isStr(value.name)
    ? { id: value.id, name: value.name }
    : undefined;
}

function group(value: unknown): InsertsGroup | null {
  if (!isObj(value)) return null;
  const { id, path, clips, description, off } = value;
  if (!isStr(id) || !Array.isArray(path) || !path.every(isStr) || !isNum(clips)) return null;
  return {
    id,
    path,
    clips,
    description: isStr(description) ? description : '',
    off: off === true
  };
}

function root(value: unknown): InsertsRoot | null {
  const base = picked(value);
  if (!base || !isObj(value)) return null;
  let groups: InsertsGroup[] | null = null;
  if (Array.isArray(value.groups)) {
    groups = value.groups.map(group).filter((entry): entry is InsertsGroup => entry !== null);
  }
  return { ...base, groups, capped: value.capped === true };
}

/** A folder of the team as the recipe keeps it; without its space it cannot be read. */
function givenRoot(value: unknown): InsertsRoot | null {
  const base = root(value);
  if (!base || !isObj(value) || !isObj(value.team) || !isStr(value.team.teamId)) return null;
  const { teamId, space, version } = value.team;
  return {
    ...base,
    team: { teamId, space: isStr(space) ? space : null, version: isNum(version) ? version : 0 }
  };
}

const ZOOMS: readonly InsertZoom[] = ['combo', 'alternate', 'in', 'out', 'none'];

function recipe(value: unknown): InsertsSetup | null {
  if (!isObj(value) || !Array.isArray(value.folders)) return null;
  const voice = picked(value.voice ?? null);
  const music = picked(value.music ?? null);
  const destination = picked(value.destination ?? null);
  if (voice === undefined || music === undefined || destination === undefined) return null;
  const hook = isObj(value.hook) ? value.hook : {};
  const hookFolder = picked(hook.folder ?? null);
  if (hookFolder === undefined) return null;
  const variations = isNum(value.variations) ? Math.max(1, Math.trunc(value.variations)) : 2;
  return {
    ...INITIAL_SETUP,
    voice,
    fresh: value.fresh === true,
    folders: value.folders.map(root).filter((entry): entry is InsertsRoot => entry !== null),
    ...(INSERT_SOURCES.includes(value.source as InsertSource)
      ? { source: value.source as InsertSource }
      : {}),
    ...(Array.isArray(value.given)
      ? {
          given: value.given.map(givenRoot).filter((entry): entry is InsertsRoot => entry !== null)
        }
      : {}),
    timing: steadyTiming(isObj(value.timing) ? value.timing : null),
    zoom: ZOOMS.includes(value.zoom as InsertZoom)
      ? (value.zoom as InsertZoom)
      : INITIAL_SETUP.zoom,
    zoomSchema: isNum(value.zoomSchema) ? value.zoomSchema : INITIAL_SETUP.zoomSchema,
    wish: isStr(value.wish) ? value.wish : '',
    variations,
    rememberAcrossJobs: value.rememberAcrossJobs !== false,
    hook: {
      ...DEFAULT_INSERT_HOOK,
      ...hook,
      durationSeconds: steadyHookSeconds(hook.durationSeconds),
      folder: hookFolder
    },
    music,
    destination
  };
}

const CAPTIONS: readonly InsertCaptionStyle[] = ['none', 'classic', 'bold', 'karaoke'];

/** The folders a clip is taken from: one, and others that show the same. */
const pool = ({ folder, also }: Obj) =>
  isStr(folder) && (also === undefined || (Array.isArray(also) && also.every(isStr)));

/** A place in the picture, when there is one: the numbers are all that is asked of it here. */
const frameOk = (frame: unknown) =>
  frame === undefined || (isObj(frame) && isNum(frame.scale) && isNum(frame.x) && isNum(frame.y));

function placement(value: unknown): boolean {
  return (
    isObj(value) &&
    pool(value) &&
    frameOk(value.frame) &&
    isNum(value.slotIndex) &&
    isNum(value.startMs) &&
    isNum(value.endMs) &&
    isNum(value.clipOffsetMs) &&
    isStr(value.clipKey)
  );
}

function doc(value: unknown): value is MontageDoc {
  if (!isObj(value) || !Array.isArray(value.placements) || !value.placements.every(placement))
    return false;
  const { hook, music, tracks, captionLayout } = value;
  return (
    (hook === null ||
      (isObj(hook) &&
        isStr(hook.clipKey) &&
        isNum(hook.durationMs) &&
        isNum(hook.offsetMs) &&
        frameOk(hook.frame))) &&
    (music === null || (isObj(music) && isStr(music.clipKey) && isNum(music.offsetMs))) &&
    (value.captionFixes === undefined ||
      (Array.isArray(value.captionFixes) &&
        value.captionFixes.every(
          fix => isObj(fix) && isNum(fix.startMs) && isNum(fix.endMs) && isStr(fix.text)
        ))) &&
    isStr(value.hookText) &&
    isNum(value.voiceVolume) &&
    isNum(value.musicVolume) &&
    CAPTIONS.includes(value.captions as InsertCaptionStyle) &&
    isObj(captionLayout) &&
    isNum(captionLayout.scale) &&
    (captionLayout.y === null || isNum(captionLayout.y)) &&
    isObj(tracks) &&
    isBool(tracks.voiceMuted) &&
    isBool(tracks.insertsMuted) &&
    isBool(tracks.musicMuted) &&
    isBool(tracks.insertsHidden)
  );
}

function fact(value: unknown): value is ClipFacts {
  return (
    isObj(value) &&
    isStr(value.key) &&
    isStr(value.name) &&
    isStr(value.folder) &&
    isNum(value.durationMs) &&
    (value.contentId === null || isStr(value.contentId))
  );
}

const stitchAsk = (value: unknown) =>
  isObj(value) &&
  (value.duration === null ||
    (isObj(value.duration) && isNum(value.duration.low) && isNum(value.duration.high)));

function job(value: unknown): value is MovieJob {
  return (
    isObj(value) &&
    isStr(value.id) &&
    (value.target === 'space' || value.target === 'local') &&
    isNum(value.index) &&
    isNum(value.started) &&
    (value.folderId === null || isStr(value.folderId)) &&
    (value.made === undefined || isStr(value.made)) &&
    (value.stitch === undefined || stitchAsk(value.stitch)) &&
    (value.source === undefined ||
      (isObj(value.source) &&
        isStr(value.source.id) &&
        isStr(value.source.name) &&
        (value.source.target === undefined ||
          value.source.target === 'space' ||
          value.source.target === 'local') &&
        stitchAsk(value.source.ask)))
  );
}

function record(value: unknown): value is MovieRecord {
  if (!job(value)) return false;
  const { result } = value as unknown as Obj;
  return (
    isObj(result) &&
    ((result.state === 'done' && isStr(result.name)) ||
      result.state === 'failed' ||
      result.state === 'canceled')
  );
}

const THEMES: readonly InsertsAnswer['themes'][number]['kind'][] = [
  'theme',
  'placed',
  'near',
  'fill'
];

/** A folder the answer was asked with; every word but its name may be missing. */
const themePool = (value: unknown) =>
  isObj(value) &&
  isStr(value.name) &&
  [value.about, value.family, value.inside].every(said => said === undefined || isStr(said));

/** What was paid for, or null: then it is asked for again, with its price on the button. */
function answer(value: unknown): InsertsAnswer | null {
  if (!isObj(value)) return null;
  const { themes, wish, without, pools = [] } = value;
  const listed = (rows: unknown, fits: (row: Obj) => boolean) =>
    Array.isArray(rows) && rows.every(row => isObj(row) && pool(row) && fits(row));
  const timed = (row: Obj) => isNum(row.startMs) && isNum(row.endMs);
  return listed(themes, row => timed(row) && THEMES.some(kind => kind === row.kind)) &&
    listed(wish, row => isNum(row.share)) &&
    listed(without, timed) &&
    Array.isArray(pools) &&
    pools.every(themePool)
    ? (value as unknown as InsertsAnswer)
    : null;
}

/** What the search found; null for anything that cannot be read, which only costs a new search. */
function projectFound(value: unknown): ProjectFound | null {
  if (!isObj(value) || !isStr(value.videoId)) return null;
  const found = parseFoundInserts(value.found);
  if (!found) return null;
  return {
    videoId: value.videoId,
    contentId: isStr(value.contentId) ? value.contentId : null,
    found
  };
}

function voice(value: unknown): ProjectVoice | null | undefined {
  if (value === null || value === undefined) return null;
  if (!isObj(value) || !isStr(value.id) || !isObj(value.analysis)) return undefined;
  const { analysis } = value;
  if (
    !isNum(analysis.durationMs) ||
    !isNum(analysis.width) ||
    !isNum(analysis.height) ||
    !Array.isArray(analysis.words)
  )
    return undefined;
  return {
    id: value.id,
    contentId: isStr(value.contentId) ? value.contentId : null,
    fromTranscript: value.fromTranscript === true,
    analysis: value.analysis as unknown as VoiceoverAnalysis
  };
}

/**
 * A stored document with every blur a whole percent, or gone when it is none. One that cannot be
 * read hid something: it is the strongest, never none.
 */
function steadyBlurs(entry: MontageDoc): MontageDoc {
  const steady = <T extends { blur?: unknown; blurOwn?: unknown }>(item: T) =>
    withBlurOf(
      item as T & Blurred,
      item.blur === undefined || (isNum(item.blur) && item.blur >= 0)
        ? insertBlur(item.blur)
        : INSERT_BLUR_MAX,
      isNum(item.blurOwn) ? Math.max(0, item.blurOwn) : undefined
    );
  const placements = entry.placements.map(steady);
  const hook = entry.hook && steady(entry.hook);
  const same = hook === entry.hook && placements.every((item, at) => item === entry.placements[at]);
  const next = same ? { ...entry } : { ...entry, placements, hook };
  if (entry.hiddenHook !== undefined) next.hiddenHook = steady({ blur: entry.hiddenHook }).blur;
  if (!entry.hidden) return next;
  const hidden = Array.isArray(entry.hidden)
    ? entry.hidden.filter(item => isObj(item) && isStr(item.clipKey) && isStr(item.folder))
    : [];
  return { ...next, hidden: hidden.map(steady) };
}

/**
 * The project's data as stored. Null for anything of another shape: a project that cannot be
 * read is left alone, never rebuilt. Facts, jobs and results that cannot be read are dropped
 * one by one (facts are read again, a result is only a line of history); the recipe and the
 * documents are the person's work and are taken whole or not at all.
 */
export function parseProjectData(value: unknown): InsertsProjectData | null {
  if (!isObj(value) || value.version !== 2) return null;
  const parsedRecipe = recipe(value.recipe);
  const parsedVoice = voice(value.voice);
  if (!parsedRecipe || parsedVoice === undefined) return null;
  const docs = value.docs ?? [];
  if (!Array.isArray(docs) || !docs.every(doc)) return null;
  const count = docs.length;
  const variation = isNum(value.variation) ? Math.trunc(value.variation) : 0;
  const found = projectFound(value.found);
  return {
    version: 2,
    recipe: parsedRecipe,
    composed: isStr(value.composed) ? composeKeyOf(value.composed) : null,
    answer: answer(value.answer),
    voice: parsedVoice,
    facts: Array.isArray(value.facts) ? value.facts.filter(fact) : [],
    docs: docs.map(steadyBlurs),
    variation: Math.min(Math.max(0, variation), Math.max(0, count - 1)),
    at: isNum(value.at) ? value.at : 0,
    job: job(value.job) ? value.job : null,
    results: Array.isArray(value.results)
      ? value.results.filter(record).slice(0, RESULTS_LIMIT)
      : [],
    ...(found ? { found } : {})
  };
}
