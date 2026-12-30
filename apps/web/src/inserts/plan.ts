/**
 * The arithmetic of composing a montage, apart from React: which folders are read and how
 * they are named, what the paid call asks, and how its answer becomes documents. Where the
 * inserts stand is the shared `inserts-plan`. The hooks (usePlan, useFreeChanges, useReading)
 * only decide when to call these.
 */

import {
  blurredLike,
  clipLabels,
  cutInserts,
  DEFAULT_INSERT_CAPTION_LAYOUT,
  DEFAULT_INSERT_CAPTIONS,
  DEFAULT_MUSIC_VOLUME,
  DEFAULT_VOICE_VOLUME,
  folderCovers,
  insertHookPool,
  pickOpenings,
  reshareInserts,
  themePools,
  withBlurSaid,
  type FolderSights,
  type InsertFolder,
  type InsertPlacement,
  type InsertsAnswer,
  type InsertsPlanRequest,
  type InsertWord,
  type SpokenPhrase,
  type ThemePool
} from '@video-compressor/shared';
import { readBlurWish, wishedBlurs, wishedHookBlur, type BlurRule } from './blur-wish';
import { readWish, wishFolders } from './mix-wish';
import { teamErrorMessageFor } from '../team/errors';
import type { TranslationKey } from '../i18n';
import {
  aroundOwn,
  blurredAs,
  hiddenHookOf,
  hiddenIn,
  insertClipOf,
  laidAround,
  laidIn,
  without,
  type MontageContext
} from '../studio/montage/document';
import type { ClipFacts, MontageDoc, MontageHook, MontageTracks } from '../studio/montage/types';
import {
  activeGroups,
  distinctFolderNames,
  exportUses,
  groupName,
  groupsOf,
  readJournal,
  type GivenFrom,
  type InsertsSetup
} from './job';

// ---------------------------------------------------------------- words for what went wrong

export const RUN_ERROR_KEYS: Record<string, TranslationKey> = {
  INSERTS_OPTIONS_INVALID: 'insertsErrorOptions',
  INSERTS_CAPTIONS_EXPIRED: 'insertsErrorCaptions',
  INSERTS_CAPTIONS_SIZE: 'insertsErrorCaptions',
  INSERTS_CAPTIONS_FAILED: 'insertsErrorCaptions',
  INSERTS_CAPTIONS_TOO_BIG: 'insertsErrorCaptionsBig',
  INSERTS_TOO_MANY_CLIPS: 'insertsErrorManyClips',
  INSERTS_TOO_MANY_INSERTS: 'insertsErrorManyInserts',
  INSERTS_CLIPS_EXPIRED: 'insertsErrorClipsExpired',
  INSERTS_SOURCE_NOT_VIDEO: 'insertsErrorSource',
  INSERTS_CLIP_UNAVAILABLE: 'insertsErrorClip',
  INSERTS_HOOK_TOO_SHORT: 'insertsErrorHookShort',
  INSERTS_PLACEMENT_PAST_END: 'insertsErrorPastEnd',
  INSERTS_RENDER_FAILED: 'insertsErrorRender',
  INSERTS_DISK_FULL: 'insertsErrorDiskFull',
  INSERTS_DESTINATION_MISSING: 'insertsDestinationMissing',
  AGENT_UPDATE_REQUIRED: 'insertsAgentUpdate'
};

/** What went wrong with the reading, in the person's words. */
export function readingFailure(caught: unknown, t: (key: TranslationKey) => string): string {
  const code = caught instanceof Error ? caught.message : '';
  if (code === 'INSERTS_NO_CLIPS') return t('insertsNoClips');
  if (RUN_ERROR_KEYS[code]) return t(RUN_ERROR_KEYS[code]);
  if (/^[A-Z_]+$/u.test(code) && code.startsWith('INSERTS_')) return t('insertsErrorAnalyze');
  return teamErrorMessageFor(caught, t);
}

/** What went wrong with an export, in the person's words. */
export function exportFailure(caught: unknown, t: (key: TranslationKey) => string): string {
  const code = caught instanceof Error ? caught.message : '';
  return RUN_ERROR_KEYS[code] ? t(RUN_ERROR_KEYS[code]) : teamErrorMessageFor(caught, t);
}

// ---------------------------------------------------------------- the blank document

/** The lanes as a new montage has them: the inserts are silent unless the person turns them on. */
export const DEFAULT_TRACKS: MontageTracks = {
  voiceMuted: false,
  insertsMuted: true,
  musicMuted: false,
  insertsHidden: false
};

/** The montage before any inserts were made: the captions and the volumes only. */
export function blankDoc(captions: MontageDoc['captions'] = DEFAULT_INSERT_CAPTIONS): MontageDoc {
  return {
    placements: [],
    hook: null,
    hookText: '',
    music: null,
    voiceVolume: DEFAULT_VOICE_VOLUME,
    musicVolume: DEFAULT_MUSIC_VOLUME,
    captions,
    captionLayout: DEFAULT_INSERT_CAPTION_LAYOUT,
    tracks: DEFAULT_TRACKS
  };
}

// ---------------------------------------------------------------- what is read and planned

/** The folders a job reads: the groups that are on, each under the name the plan knows it by. */
export function readFolders(
  setup: Pick<InsertsSetup, 'folders'>
): { id: string; name: string; clips: number; path: string[]; from?: GivenFrom }[] {
  const groups = activeGroups(setup.folders);
  const names = distinctFolderNames(groups.map(group => groupName(group.path)));
  return groups.map((group, index) => ({
    id: group.id,
    name: names[index],
    clips: group.clips,
    path: group.path,
    ...(group.from ? { from: group.from } : {})
  }));
}

/** A folder the plan is asked with: one that was read, or a theme inside it. */
export interface PlanFolder {
  /** The folder of the space; its themes share it. */
  id: string;
  name: string;
  about?: string;
}

/** How much of a folder's description the plan reads, and how much of it a theme's own may take. */
const DESCRIPTION_READ_CHARS = 160;
const ABOUT_THEME_CHARS = 80;

/** The clips that were read, each in its theme: a theme is a folder for all that follows. */
export function themedClips(
  found: { clips: readonly ClipFacts[]; folders: readonly { id: string; name: string }[] },
  known: ReadonlyMap<string, FolderSights> | null
): { clips: readonly ClipFacts[]; folders: readonly PlanFolder[]; pools: ThemePool[] | null } {
  const { clips, folders } = found;
  if (!folders.some(({ id }) => known?.get(id)?.themes.length))
    return { clips, folders, pools: null };
  const { folderOf, pools, source } = themePools(
    folders.map(({ id, name }) => {
      const { themes = [], clips: sights = [] } = known?.get(id) ?? {};
      return {
        name,
        themes,
        themeOf: new Map(
          sights.flatMap(sight => (sight.theme ? [[sight.materialId, sight.theme]] : []))
        ),
        clips: clips.filter(clip => clip.folder === name).map(clip => clip.key)
      };
    })
  );
  const ids = new Map(folders.map(({ id, name }) => [name, id]));
  return {
    clips: clips.map(clip => ({ ...clip, folder: folderOf.get(clip.key) ?? clip.folder })),
    folders: pools.map(({ name, about }) => ({
      id: ids.get(source.get(name) ?? name) ?? '',
      name,
      ...(about ? { about } : {})
    })),
    pools: pools.some(({ inside }) => inside) ? pools : null
  };
}

/**
 * What the paid call asks: the video's phrases, the folders with what their clips are called, and
 * the wish. The descriptions are read now: editing one asks for a new montage, not a new reading.
 */
export function planRequest(input: {
  setup: InsertsSetup;
  folders: readonly PlanFolder[];
  clips: readonly Pick<ClipFacts, 'folder' | 'name'>[];
  phrases: readonly SpokenPhrase[];
  language: string | null;
  /** The language of the interface. */
  aboutIn?: string;
}): InsertsPlanRequest {
  const described = new Map(
    groupsOf(input.setup.folders).map(group => [group.id, group.description.trim()])
  );
  return {
    folders: input.folders.map(({ name, id, about }): InsertFolder => {
      // What the person said of the folder is true of each of its themes, and goes first; the plan
      // reads so much of it, and what tells the themes apart must be in that.
      const kept = about?.slice(0, ABOUT_THEME_CHARS);
      const whole = described.get(id);
      const said = kept ? whole?.slice(0, DESCRIPTION_READ_CHARS - kept.length - 2).trim() : whole;
      const description = [said, kept].filter(Boolean).join('. ');
      const clips = clipLabels(
        input.clips.filter(clip => clip.folder === name).map(clip => clip.name)
      );
      return {
        name,
        ...(description ? { description } : {}),
        ...(clips.length ? { clips } : {})
      };
    }),
    phrases: input.phrases.map(({ text, startMs }) => ({
      text,
      atSeconds: Math.round(startMs / 100) / 10
    })),
    // What the wish says of blur, and of how much of a folder there is, is carried out here, for
    // nothing: the model is not told of it.
    wish: readWish(input.setup.wish, wishFolders(input.setup)).rest,
    ...(input.language ? { language: input.language } : {}),
    ...(input.aboutIn ? { aboutIn: input.aboutIn } : {})
  };
}

// ---------------------------------------------------------------- what is laid

/** What the inserts of a montage are laid from: the answer that was paid for, and what is free. */
export interface MontageSource {
  /** Where the journal («do not repeat») is kept. */
  scope: string;
  setup: Pick<InsertsSetup, 'timing' | 'zoom' | 'rememberAcrossJobs' | 'wish' | 'folders'>;
  answer: InsertsAnswer;
  /** When the montage was composed. */
  at: number;
  words: readonly InsertWord[];
  durationMs: number;
  clips: readonly ClipFacts[];
  /**
   * Replace-inserts mode: where the inserts stand, given. Each one is as long as its place, and
   * the rhythm is not asked.
   */
  fixed?: readonly { startMs: number; endMs: number }[];
  /** Clips that others are wanted in the place of. */
  avoid?: ReadonlySet<string>;
  /** The first variations, which stand: the ones laid come after them and keep off their clips. */
  standing?: readonly MontageDoc[];
}

/** What was exported before the montage was composed. Its own exports do not change it. */
const historyOf = ({ scope, setup, at }: Pick<MontageSource, 'scope' | 'setup' | 'at'>) =>
  setup.rememberAcrossJobs ? readJournal(scope).filter(use => use.usedAt < at) : [];

/**
 * The folders a wish of blur may name: those that were read, with what the person wrote of them,
 * and the themes inside them as the inserts name them.
 */
function blurFoldersOf(
  setup: Pick<InsertsSetup, 'folders'>,
  placements: readonly Pick<InsertPlacement, 'folder'>[]
): { name: string; description?: string }[] {
  const read = wishFolders(setup);
  const names = new Set(read.map(folder => folder.name));
  const themes = new Set(placements.map(item => item.folder).filter(name => !names.has(name)));
  return [...read, ...[...themes].map(name => ({ name }))];
}

/**
 * The blur the wish asks for, for each of the inserts given; null when it says nothing of it.
 * A place may be filled from another folder than it names: the words are about the clip, so the
 * folder is the clip's own (`folderOf`), unless the place says more exactly where in it.
 */
export function wishBlurOf(
  setup: Pick<InsertsSetup, 'wish' | 'folders'>,
  totalMs: number,
  folderOf: (clipKey: string) => string | undefined,
  { rules }: { rules: readonly BlurRule[] } = readBlurWish(setup.wish ?? '')
): NonNullable<MontageContext['wishBlur']> | null {
  if (!rules.length) return null;
  return placements => {
    const items = placements.map(item => {
      const folder = folderOf(item.clipKey);
      return !folder || folderCovers(folder, item.folder) ? item : { ...item, folder };
    });
    return wishedBlurs(items, rules, { folders: blurFoldersOf(setup, items), totalMs });
  };
}

/** What the wish says of how much of each folder there is, for `cutInserts`. */
const sharesOf = (setup: Pick<InsertsSetup, 'wish' | 'folders'>) => ({
  shares: readWish(setup.wish ?? '', wishFolders(setup)).shares
});

/** The inserts of a document that are the person's own, but for those its hook now covers. */
export const ownIn = (
  doc: Pick<MontageDoc, 'placements'> | undefined,
  hook: MontageDoc['hook']
): InsertPlacement[] =>
  doc?.placements.filter(item => item.byHand && item.startMs >= (hook?.durationMs ?? 0)) ?? [];

/**
 * The inserts of every document, around the hook it has and the inserts in `own`, which count for
 * the shares of the wish and are not among those returned.
 */
export function insertsOf(
  source: MontageSource,
  docs: readonly (Pick<MontageDoc, 'hook'> & { own?: readonly InsertPlacement[] })[]
): InsertPlacement[][] {
  const { setup, answer, at, words, durationMs, standing = [] } = source;
  const cut = cutInserts(
    {
      answer,
      words,
      durationMs,
      clips: source.clips.map(insertClipOf),
      timing: setup.timing,
      zoom: setup.zoom,
      at,
      history: [
        ...historyOf(source),
        ...standing.flatMap((doc, index) => exportUses({ ...doc, now: at + index }))
      ],
      from: standing.length,
      ...sharesOf(setup),
      own: docs.map(({ own = [] }) => own),
      ...(source.fixed ? { fixed: source.fixed } : {}),
      ...(source.avoid ? { avoid: source.avoid } : {})
    },
    docs.map(doc => doc.hook)
  );
  const folders = new Map(source.clips.map(clip => [clip.key, clip.folder]));
  const wishBlur = wishBlurOf(setup, durationMs, key => folders.get(key));
  if (!wishBlur) return cut;
  return cut.map(placements => {
    const blurs = wishBlur(placements);
    return placements.map((item, at) => withBlurSaid(item, blurs[at]));
  });
}

/**
 * The inserts of the documents with the shares of the wish as it is now: only what must go from
 * one folder to another gets another clip, blurred as the wish says of it. It costs nothing.
 */
export function resharedInserts(
  source: Omit<MontageSource, 'fixed' | 'standing' | 'avoid'>,
  docs: readonly MontageDoc[]
): (readonly InsertPlacement[])[] {
  const { setup, answer, at, words, durationMs } = source;
  const laid = reshareInserts(
    {
      answer,
      words,
      durationMs,
      clips: source.clips.map(insertClipOf),
      zoom: setup.zoom,
      at,
      history: historyOf(source),
      ...sharesOf(setup)
    },
    docs
  );
  const folders = new Map(source.clips.map(clip => [clip.key, clip.folder]));
  const wishBlur = wishBlurOf(setup, durationMs, key => folders.get(key));
  if (!wishBlur) return laid;
  return laid.map((placements, index) => {
    const was = docs[index]!.placements;
    if (placements === was) return was;
    const blurs = wishBlur(placements);
    return placements.map((item, at) =>
      item.clipKey === was[at]?.clipKey ? item : withBlurSaid(item, blurs[at])
    );
  });
}

/**
 * The answer turned into a document for every variation. The captions, where they stand, the
 * volumes and the lanes come from the documents there are: variation N from the N-th, a new one
 * from the first. The hook and the music that stand stay where the recipe still names them; the
 * inserts are new, around those the person placed or chose. The variations in `standing` are left
 * as they are, and the others added.
 */
export function composedDocs(
  source: MontageSource & {
    setup: Pick<InsertsSetup, 'hook' | 'variations'>;
    hooks: readonly ClipFacts[];
    music: readonly ClipFacts[];
    /** The montage on screen. */
    current: readonly MontageDoc[];
  }
): MontageDoc[] {
  const { setup, durationMs, at, current, standing = [] } = source;
  const openings = pickOpenings({
    hooks:
      setup.hook.source === 'folder'
        ? insertHookPool(source.hooks.map(insertClipOf), source.clips.map(insertClipOf))
        : [],
    hookSeconds: setup.hook.durationSeconds,
    music: source.music.map(insertClipOf),
    durationMs,
    variations: setup.variations,
    at,
    history: historyOf(source),
    standing: current
  });
  const { rules } = readBlurWish(setup.wish ?? '');
  const docs = openings
    .map(({ hook, music }, index): MontageDoc => {
      // A hook that is not picked again leaves its blur behind for the next one.
      const was = current[index] ? [current[index]] : current;
      const base = without(was[0] ?? blankDoc(), 'hook');
      return {
        ...base,
        hook:
          hook &&
          withBlurSaid<MontageHook>(
            hook,
            wishedHookBlur(rules, hook.durationMs),
            // A new variation hides what is hidden in any of the others.
            blurredLike({}, ...was.map(doc => hiddenHookOf(doc, hook.clipKey)))
          ),
        hookText: hook ? setup.hook.text : '',
        music
      };
    })
    .slice(standing.length);
  const owned = docs.map(({ hook }, index) => ownIn(current[standing.length + index], hook));
  const inserts = insertsOf(
    source,
    docs.map(({ hook }, index) => ({ hook, own: owned[index]! }))
  );
  return [
    ...standing,
    ...docs.map((doc, index) => {
      // The clips are new, and what the person hid stays hidden and is remembered; a new
      // variation hides what is hidden in any of the others.
      const own = current[standing.length + index];
      const was = own ? [own] : current;
      const placements = was.flatMap(entry => entry.placements);
      const hidden = hiddenIn(was);
      const laid = laidIn(
        { ...doc, placements: [], hook: null, hidden },
        blurredAs(placements, inserts[index]!, hidden),
        doc.hook
      );
      const mine = owned[index]!;
      return mine.length ? aroundOwn({ ...laid, placements: mine }, laid.placements) : laid;
    })
  ];
}

/**
 * The same montage with other clips, from the answer it was made from: each variation keeps off
 * what is on screen now and what the ones before it took. What the person placed or chose stays.
 * `keepPlaces`: the inserts of a replaced video stand where they stood.
 */
export function otherClips(
  source: Omit<MontageSource, 'fixed' | 'standing' | 'avoid'>,
  current: readonly MontageDoc[],
  keepPlaces: boolean
): MontageDoc[] {
  const avoid = new Set(current.flatMap(doc => doc.placements.map(item => item.clipKey)));
  return current.reduce<MontageDoc[]>((standing, doc) => {
    const fixed = doc.placements
      .map(({ startMs, endMs }) => ({ startMs, endMs }))
      .sort((a, b) => a.startMs - b.startMs);
    // Emptied by the person: there is nothing to put another clip in the place of.
    if (!fixed.length) return [...standing, doc];
    const [inserts] = insertsOf({ ...source, avoid, standing, ...(keepPlaces ? { fixed } : {}) }, [
      { hook: doc.hook, own: ownIn(doc, null) }
    ]);
    return [...standing, laidAround(doc, inserts!)];
  }, []);
}
