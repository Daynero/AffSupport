import { useSyncExternalStore } from 'react';
import {
  classifyMaterial,
  DEFAULT_CUSTOM_FINAL_IMAGE_DURATION_SECONDS,
  toolContractCompatible,
  type TeamPermissions,
  type TeamRestitchDefaults
} from '@video-compressor/shared';
import { useOptionalAgent } from '../../AgentContext';

/**
 * What happens to the videos in a drop: kept as they are, or put in the space with the
 * stitching cut off.
 *
 * The first drop with videos into a space asks once (070); the answer is then kept for that
 * space (090, FR-024) so the question does not come back with every drop. It is changed in the
 * menu of «Завантажити», where the current one is marked.
 */
export type UploadVideoChoice = 'original' | 'trim';

const CHOICE_KEY = 'soty.upload-video-choice.v2:';

const listeners = new Set<() => void>();

/** The space's kept answer, or `null` while it has never been asked. */
export function savedVideoChoice(teamId: string): UploadVideoChoice | null {
  try {
    const value = localStorage.getItem(CHOICE_KEY + teamId);
    return value === 'trim' || value === 'original' ? value : null;
  } catch {
    return null;
  }
}

export function lastVideoChoice(teamId: string): UploadVideoChoice {
  return savedVideoChoice(teamId) ?? 'original';
}

export function rememberVideoChoice(teamId: string, choice: UploadVideoChoice): void {
  try {
    localStorage.setItem(CHOICE_KEY + teamId, choice);
  } catch {
    // A browser that refuses storage asks again next time; nothing else changes.
  }
  for (const listener of listeners) listener();
}

/** The space's kept choice for the toolbar menu; it follows a change made anywhere. */
export function useSavedVideoChoice(teamId: string): UploadVideoChoice | null {
  return useSyncExternalStore(
    listener => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => savedVideoChoice(teamId),
    () => null
  );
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

export function useCanTrimUpload(permissions: Pick<TeamPermissions, 'process'> | null): boolean {
  const agent = useOptionalAgent();
  const contracts = agent?.toolContracts ?? {};
  return (
    Boolean(permissions?.process) &&
    agent?.teamWorkspaceAvailable === true &&
    toolContractCompatible('stitcher', contracts) &&
    (contracts.teamUploadTrim ?? 0) >= 1
  );
}
