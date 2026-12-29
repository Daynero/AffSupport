/**
 * The inserts a team gives (100), as the recipe of a montage and its reading see them.
 *
 * They stand in the recipe beside the person's own folders (`setup.given`), as they were last
 * seen: a montage then opens on them at once, and what the person left out stays left out. Which
 * of the two the montage takes is `setup.source`; everything after the recipe reads one list of
 * folders (`takenFolders`) and does not ask where they came from.
 */

import { INSERTS_MAX_FOLDERS, parseClipNote, type FolderSights } from '@video-compressor/shared';
import { readGivenClips, type GivenFolder, type GivenInserts } from '../api/team-inserts';
import type { ClipFacts } from '../studio/montage/types';
import {
  activeGroups,
  type GivenFrom,
  type InsertsGroup,
  type InsertsRoot,
  type InsertsSetup,
  type InsertSource
} from './job';

/**
 * The folders the team gives now, over the ones the recipe has kept: a folder that is still there
 * keeps whether it is left out. Of a first sight of them, only as many are on as a montage may
 * read. The same `kept` comes back when nothing changed.
 */
export function givenRoots(kept: readonly InsertsRoot[], given: GivenInserts): InsertsRoot[] {
  const off = new Map(
    kept.flatMap(root => (root.groups ?? []).map(group => [group.id, group.off] as const))
  );
  let room = kept.length ? Infinity : INSERTS_MAX_FOLDERS;
  const roots = given.sources.flatMap(({ teamId, space, version, roots: own }) =>
    own.map((root): InsertsRoot => ({
      id: root.id,
      name: root.name,
      groups: root.groups.map(({ id, path, clips }) => ({
        id,
        path,
        clips,
        description: root.description,
        off: off.get(id) ?? room-- <= 0
      })),
      capped: false,
      team: { teamId, space, version }
    }))
  );
  return JSON.stringify(roots) === JSON.stringify(kept) ? (kept as InsertsRoot[]) : roots;
}

/** Whether there is anything to choose from: some space of the team gives something. */
export const givesInserts = (given: GivenInserts | null | undefined): boolean =>
  Boolean(given?.team && given.sources.some(source => source.roots.length));

/**
 * Whose inserts the montage takes when nobody has said: the team's, unless the person has folders
 * of their own, or the montage was composed before there was a choice.
 */
export const firstSource = (
  setup: Pick<InsertsSetup, 'source' | 'folders'>,
  composed: boolean
): InsertSource => setup.source ?? (composed || setup.folders.length ? 'mine' : 'team');

/** The folders a montage takes, the team's first; one that is both the team's and own is there once. */
export function takenFolders(
  own: readonly InsertsRoot[],
  given: readonly InsertsRoot[],
  source: InsertSource
): readonly InsertsRoot[] {
  if (source === 'mine') return own;
  const shared = given.map((root): InsertsRoot => ({
    ...root,
    groups: root.groups && root.groups.map(group => ({ ...group, from: root.team }))
  }));
  return source === 'team' ? shared : [...shared, ...ownBeside(own, given)];
}

/** The person's own folders that are not the team's already. */
export const ownBeside = (own: readonly InsertsRoot[], given: readonly InsertsRoot[]) =>
  own.filter(root => !given.some(({ id }) => id === root.id));

export const tooManyOf = (folders: readonly InsertsRoot[]): number | null => {
  const { length } = activeGroups(folders);
  return length > INSERTS_MAX_FOLDERS ? length : null;
};

// ---------------------------------------------------------------- reading them

export interface GivenGroupRead {
  clips: ClipFacts[];
  truncated: boolean;
  unreadable: number;
  sights: FolderSights;
}

const sightsOf = (folder: GivenFolder): FolderSights => ({
  id: folder.id,
  auto: false,
  autoNew: false,
  autoLeft: 0,
  editable: false,
  themes: folder.themes,
  clips: folder.clips.map(clip => ({
    materialId: clip.id,
    contentId: clip.contentId,
    state: clip.refused ? 'refused' : 'seen',
    theme: clip.theme,
    sorted: true
  }))
});

/**
 * The clips of the team's folders with what is known of them: one call a space, nothing measured
 * and nothing looked at here. `budget` is how many a folder may bring.
 */
export async function readGivenGroups(
  teamId: string,
  groups: readonly (Pick<InsertsGroup, 'id'> & { name: string; from: GivenFrom; budget: number })[],
  signal?: AbortSignal
): Promise<Map<string, GivenGroupRead>> {
  const found = new Map<string, GivenGroupRead>();
  for (const source of new Set(groups.map(group => group.from.teamId))) {
    const own = groups.filter(group => group.from.teamId === source);
    const folders = await readGivenClips(
      teamId,
      source,
      own.map(group => group.id),
      signal
    );
    const byId = new Map(folders.map(folder => [folder.id, folder]));
    for (const { id, name, budget } of own) {
      const folder = byId.get(id) ?? { id, themes: [], clips: [] };
      const readable = folder.clips.filter(clip => clip.durationMs);
      found.set(id, {
        clips: readable.slice(0, budget).map((clip): ClipFacts => {
          const hints = parseClipNote(clip.note);
          return {
            key: clip.id,
            contentId: clip.contentId,
            name: clip.name,
            folder: name,
            durationMs: clip.durationMs!,
            width: clip.width,
            height: clip.height,
            ...(clip.spriteSpanMs ? { spriteSpanMs: clip.spriteSpanMs } : {}),
            ...(hints ? { hints } : {}),
            ...(source === teamId ? {} : { space: source })
          };
        }),
        truncated: readable.length > budget,
        unreadable: folder.clips.length - readable.length,
        sights: sightsOf(folder)
      });
    }
  }
  return found;
}
