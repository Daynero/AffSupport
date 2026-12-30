import {
  classifyMaterial,
  DEFAULT_CUSTOM_FINAL_IMAGE_DURATION_SECONDS,
  toolContractCompatible,
  type TeamRestitchDefaults
} from '@video-compressor/shared';
import { useOptionalAgent } from '../../AgentContext';

/**
 * What happens to the videos in a drop: kept as they are, or put in the space with the
 * stitching cut off.
 *
 * Every drop with videos asks (owner, 2026-12-30): an answer kept for the space hid the choice
 * for good. The last answer of the space only stands first in the question, where Enter takes it.
 */
export type UploadVideoChoice = 'original' | 'trim';

const CHOICE_KEY = 'soty.upload-video-choice.v2:';

/** The space's last answer; "original" while there was none. */
export function lastVideoChoice(teamId: string): UploadVideoChoice {
  try {
    return localStorage.getItem(CHOICE_KEY + teamId) === 'trim' ? 'trim' : 'original';
  } catch {
    return 'original';
  }
}

export function rememberVideoChoice(teamId: string, choice: UploadVideoChoice): void {
  try {
    localStorage.setItem(CHOICE_KEY + teamId, choice);
  } catch {
    // A browser that refuses storage puts «Original» first next time; nothing else changes.
  }
}

/** By the same classifier the space files materials with, so "video" means one thing. */
export function isVideoUpload(name: string, mimeType: string | null | undefined): boolean {
  const extension = name.includes('.') ? (name.split('.').pop() ?? null) : null;
  return (
    classifyMaterial({ kind: 'file', mimeType: mimeType || null, fileExtension: extension })
      .category === 'video'
  );
}

/**
 * The space's re-stitch with the one operation that needs no photograph: «Прибрати зашивку»,
 * the stitcher's `unstitch`, which cuts the start and end screens a video was stitched with.
 * Nothing here is the space's own setting — removing needs none of them — so a space that has
 * never set up re-stitching can still trim.
 */
export function unstitchDefaults(): TeamRestitchDefaults {
  return {
    operation: 'unstitch',
    startImageIds: [],
    endImageIds: [],
    fitMode: 'cover',
    finalDurationMode: 'random-30-40',
    customFinalDurationSeconds: DEFAULT_CUSTOM_FINAL_IMAGE_DURATION_SECONDS,
    configured: true,
    sourceMode: 'legacy',
    updatedAt: new Date(0).toISOString(),
    updatedBy: null
  };
}

/**
 * Whether the local app can cut the stitching now: it is `closed`, or too `old` for it. Read
 * while the question stands, so opening Soty meanwhile turns the answer on.
 */
export function useTrimReadiness(): 'ready' | 'closed' | 'old' {
  const agent = useOptionalAgent();
  const contracts = agent?.toolContracts ?? {};
  if (agent?.connection === 'agent_update_required') return 'old';
  if (agent?.connection !== 'connected') return 'closed';
  return agent.teamWorkspaceAvailable === true &&
    toolContractCompatible('stitcher', contracts) &&
    (contracts.teamUploadTrim ?? 0) >= 1
    ? 'ready'
    : 'old';
}
