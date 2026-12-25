/** What the frames of a space's clips show, and the themes they are sorted into. */

import {
  CLIP_LOOKS_VERSION,
  parseClipSights,
  type ClipLooksRequest,
  type FolderSights
} from '@video-compressor/shared';
import { invokeTeamFunction, TeamApiError, untypedTeamRpcIfPresent } from './team';

/** The function takes this many folders a call. */
const FOLDERS_MAX = 60;

/** What is known of the folders; null when the server cannot tell (an older one). */
export async function readClipSights(
  teamId: string,
  folderIds: readonly string[],
  signal?: AbortSignal
): Promise<FolderSights[] | null> {
  const answer = await untypedTeamRpcIfPresent(
    'space_clip_sights',
    { p_team: teamId, p_folders: folderIds.slice(0, FOLDERS_MAX), p_version: CLIP_LOOKS_VERSION },
    signal ? { signal } : {}
  );
  if (!answer.present) return null;
  const folders = parseClipSights(answer.data);
  if (!folders) throw new TeamApiError('INVALID_RESPONSE', false);
  return folders;
}

/** Puts a clip into a theme of its folder, or into none; it stays there. */
export async function moveSpaceClip(input: {
  teamId: string;
  folderId: string;
  contentId: string;
  themeId: string | null;
}): Promise<void> {
  const answer = await untypedTeamRpcIfPresent('move_space_clip', {
    p_team: input.teamId,
    p_folder: input.folderId,
    p_content: input.contentId,
    p_theme: input.themeId
  });
  if (!answer.present) throw new TeamApiError('INVALID_RESPONSE', true);
}

/** Whether new clips of the folders are looked at by themselves for this person, in every tab. */
export async function setClipLooksAuto(
  teamId: string,
  folderIds: readonly string[],
  on: boolean
): Promise<void> {
  const answer = await untypedTeamRpcIfPresent('set_space_clip_auto', {
    p_team: teamId,
    p_folders: folderIds.slice(0, FOLDERS_MAX),
    p_on: on
  });
  if (!answer.present) throw new TeamApiError('INVALID_RESPONSE', true);
}

/**
 * `more`: some are left, ask again; `busy`: somebody else sorts this folder now; `spent`: no more
 * tries today; `nothing`: there was nothing to sort.
 */
export interface SortAnswer {
  state: 'done' | 'more' | 'busy' | 'spent' | 'nothing';
  sorted: number;
  /** How many themes the folder has by now. */
  themes: number;
}

const isSortAnswer = (value: unknown): value is SortAnswer => {
  const { state, sorted, themes } = (value ?? {}) as Partial<SortAnswer>;
  return typeof state === 'string' && typeof sorted === 'number' && typeof themes === 'number';
};

/** Names the themes of a folder and sorts what was looked at into them. */
export async function sortClips(teamId: string, folderId: string): Promise<SortAnswer> {
  const body: ClipLooksRequest = { op: 'sort', teamId, folderId };
  return invokeTeamFunction('clip-looks', { ...body }, isSortAnswer);
}
