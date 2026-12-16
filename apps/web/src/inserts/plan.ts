/**
 * The arithmetic of composing a montage, apart from React: which folders are read and how
 * they are named, where the inserts could stand, what the paid call asks, and how its answer
 * becomes documents. The hooks (usePlan, useReading) only decide when to call these.
 */

import {
  allocateInsertFolders,
  buildInsertSlots,
  DEFAULT_INSERT_MUSIC,
  DEFAULT_INSERTS_SETTINGS,
  planInsertsVariations,
  type InsertClip,
  type InsertClipUse,
  type InsertFolder,
  type InsertSlot,
  type InsertsAiPlan,
  type InsertsVariationPlan
} from '@video-compressor/shared';
import { teamErrorMessageFor } from '../team/errors';
import type { TranslationKey } from '../i18n';
import { insertClipOf } from '../studio/montage/document';
import type { ClipFacts, MontageDoc, MontageTracks } from '../studio/montage/types';
import type { InsertsPlanCall, VoiceoverAnalysis } from './api';
import {
  activeGroups,
  distinctFolderNames,
  groupName,
  groupsOf,
  slotTiming,
  variationHook,
  type InsertsSetup
} from './job';

// ---------------------------------------------------------------- words for what went wrong

export const RUN_ERROR_KEYS: Record<string, TranslationKey> = {
  INSERTS_OPTIONS_INVALID: 'insertsErrorOptions',
  INSERTS_CAPTIONS_EXPIRED: 'insertsErrorCaptions',
  INSERTS_CAPTIONS_SIZE: 'insertsErrorCaptions',
  INSERTS_CAPTIONS_FAILED: 'insertsErrorCaptions',
  INSERTS_SOURCE_NOT_VIDEO: 'insertsErrorSource',
  INSERTS_CLIP_UNAVAILABLE: 'insertsErrorClip',
  INSERTS_HOOK_TOO_SHORT: 'insertsErrorHookShort',
  INSERTS_PLACEMENT_PAST_END: 'insertsErrorPastEnd',
  INSERTS_RENDER_FAILED: 'insertsErrorRender',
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
export function blankDoc(): MontageDoc {
  return {
    placements: [],
    hook: null,
    hookText: '',
    music: null,
    voiceVolume: DEFAULT_INSERT_MUSIC.voiceVolume,
    musicVolume: DEFAULT_INSERT_MUSIC.musicVolume,
    captions: DEFAULT_INSERTS_SETTINGS.captions,
    captionLayout: DEFAULT_INSERTS_SETTINGS.captionLayout,
    tracks: DEFAULT_TRACKS
  };
}

// ---------------------------------------------------------------- what is read and planned

/** The folders a job reads: the groups that are on, each under the name the plan knows it by. */
export function readFolders(
  setup: Pick<InsertsSetup, 'folders'>
): { id: string; name: string; clips: number; path: string[] }[] {
  const groups = activeGroups(setup.folders);
  const names = distinctFolderNames(groups.map(group => groupName(group.path)));
  return groups.map((group, index) => ({
    id: group.id,
    name: names[index],
    clips: group.clips,
    path: group.path
  }));
}

/** Where the inserts would stand with this rhythm, from the words of the video. */
export function slotsOf(
  analysis: Pick<VoiceoverAnalysis, 'words' | 'durationMs'>,
  setup: Pick<InsertsSetup, 'timing' | 'hook'>
): InsertSlot[] {
  return buildInsertSlots(
    analysis.words,
    analysis.durationMs,
    slotTiming(setup),
    DEFAULT_INSERTS_SETTINGS.seed
  );
}

/**
 * The paid call as the setup says it. The descriptions are read now: editing one asks for a
 * new montage, not a new reading.
 */
export function planCall(input: {
  setup: InsertsSetup;
  folders: readonly { id: string; name: string }[];
  slots: readonly InsertSlot[];
  analysis: VoiceoverAnalysis;
  price: number;
}): { call: Omit<InsertsPlanCall, 'jobKey'>; folders: InsertFolder[] } {
  const described = new Map(
    groupsOf(input.setup.folders).map(group => [group.id, group.description.trim()])
  );
  const folders: InsertFolder[] = input.folders.map(({ name, id }) => {
    const description = described.get(id);
    return description ? { name, description } : { name };
  });
  const { analysis, setup } = input;
  return {
    folders,
    call: {
      folders,
      slots: input.slots.map(slot => ({
        index: slot.index,
        phrase: slot.phrase,
        atSeconds: Math.round(slot.startMs / 100) / 10
      })),
      wish: setup.wish.trim(),
      ...(analysis.language ? { language: analysis.language } : {}),
      voiceoverMs: analysis.durationMs,
      variations: setup.variations,
      expectedPrice: input.price
    }
  };
}

/** The AI's answer turned into every variation's inserts, hook and music. */
export function variationsOf(input: {
  setup: InsertsSetup;
  slots: readonly InsertSlot[];
  answer: InsertsAiPlan;
  folders: readonly InsertFolder[];
  clips: readonly InsertClip[];
  hooks: readonly InsertClip[];
  music: readonly InsertClip[];
  journal: readonly InsertClipUse[];
  now: number;
  /** The montage on screen: its hooks and its music stay where the recipe still names them. */
  current: readonly MontageDoc[];
}): InsertsVariationPlan[] {
  const { setup } = input;
  return planInsertsVariations({
    slots: input.slots,
    assignments: allocateInsertFolders(input.slots, input.answer, input.folders),
    clips: input.clips,
    hooks: input.hooks,
    music: input.music,
    settings: {
      ...DEFAULT_INSERTS_SETTINGS,
      timing: slotTiming(setup),
      zoom: setup.zoom,
      memory: setup.rememberAcrossJobs ? 'global' : 'job',
      hook: setup.hook,
      music: { ...DEFAULT_INSERT_MUSIC, enabled: input.music.length > 0 },
      wish: setup.wish,
      variations: setup.variations,
      seed: input.now % 1_000_000
    },
    journal: input.journal,
    now: input.now,
    standing: input.current
  });
}

/**
 * The plans as documents. The captions, where they stand, the volumes and the lanes come from
 * the documents there are: variation N from the N-th, a new one from the first. The inserts,
 * the hook and the music are the plan's, which left a hook and a music that stood where they were.
 */
export function docsOfPlans(
  plans: readonly InsertsVariationPlan[],
  input: {
    setup: Pick<InsertsSetup, 'hook'>;
    current: readonly MontageDoc[];
    clips: readonly ClipFacts[];
    voiceMs: number;
  }
): MontageDoc[] {
  const byKey = new Map(input.clips.map(facts => [facts.key, insertClipOf(facts)] as const));
  return plans.map((plan, index) => {
    const base = input.current[index] ?? input.current[0] ?? blankDoc();
    const hook = variationHook(plan, input.setup.hook, byKey, input.voiceMs);
    const stood = input.current[index]?.hook;
    return {
      ...base,
      placements: plan.placements,
      hook: hook && {
        ...(stood?.clipKey === hook.clipKey ? stood : {}),
        clipKey: hook.clipKey,
        durationMs: hook.durationMs,
        offsetMs: hook.offsetMs
      },
      hookText: hook ? input.setup.hook.text : '',
      music: plan.music ? { clipKey: plan.music.clipKey, offsetMs: plan.music.offsetMs } : null
    };
  });
}
