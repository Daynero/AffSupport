/**
 * The recipe of a montage: the video, the folders, the rhythm, the hook, the music, where to
 * save. It is made of the project's own data (`setup` comes in, changes go out through
 * `apply`), so there is one copy and a late answer from a folder search lands on what the
 * recipe is by then, not on what it was when the search began.
 *
 * Changing the recipe is always allowed, during the reading and during the plan, and never
 * touches the montage on screen: the paid part is asked for with a button (usePlan), the free
 * part is laid on at once (useFreeChanges).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { INSERTS_MAX_FOLDERS } from '@video-compressor/shared';
import { spaceMaterialUrl, spaceStorageApi } from '../api/space-storage';
import { teamApi } from '../api/team';
import { useI18n } from '../i18n';
import { teamErrorMessageFor } from '../team/errors';
import { browserMediaDuration } from '../studio/media/browserFacts';
import type { Picked } from '../studio/montage/types';
import {
  activeGroups,
  isClipRow,
  refreshedFolders,
  saveSetup,
  type InsertsGroup,
  type InsertsSetup
} from './job';
import { scanLibraryTree, type LibraryClient, type LibraryScan } from './library';
import type { RecipeModel } from './model';
import type { FreeChanges } from './useFreeChanges';

/** How the library reads the space: the folder pages, the notes, the address of a file. */
export const libraryClient: LibraryClient = {
  listFolderPage: (teamId, input) => teamApi.listFolderPage(teamId, input),
  getMaterialNote: (teamId, materialId, options) =>
    teamApi.getMaterialNote(teamId, materialId, options),
  materialUrl: async (teamId, materialId) => (await spaceMaterialUrl({ teamId, materialId })).url,
  mediaDuration: (url, signal) => browserMediaDuration(url, signal),
  // One call for the length, size and note of many files; an older server answers null.
  clipFacts: (teamId, ids, signal) => spaceStorageApi.clipFacts(teamId, ids, signal)
};

const groupsOfScan = (scan: LibraryScan): InsertsGroup[] =>
  scan.groups.map(group => ({ ...group, description: '', off: false }));

/** A search of a picked folder starts this long after the screen opens or the space changes. */
const REFRESH_DELAY_MS = 400;

export interface RecipeOptions {
  teamId: string;
  /** Where the last recipe of this space is remembered for the next montage. */
  scope: string;
  setup: InsertsSetup;
  /** Changes the project's recipe from what it is at that moment. */
  apply(change: (current: InsertsSetup) => InsertsSetup): void;
  /** The space's revision: the picked folders are looked at again when it moves. */
  revision: number;
  free?: FreeChanges;
}

export function useRecipe(options: RecipeOptions): RecipeModel {
  const { teamId, scope, setup, revision } = options;
  const { t } = useI18n();
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<Record<string, { folders: number; clips: number }>>({});

  // The recipe as it is the moment a change is made, also for a second change before a draw.
  const latest = useRef(setup);
  latest.current = setup;
  const kept = useRef(options);
  kept.current = options;
  const scans = useRef(new Map<string, AbortController>());
  // Only what the person did is remembered for the next montage, not what was merely opened.
  const touched = useRef(false);

  const words = useRef(t);
  words.current = t;

  /** `own`: the person did it, so it is what the next montage of the space starts from. */
  const change = useCallback((make: (current: InsertsSetup) => InsertsSetup, own = true) => {
    if (own) touched.current = true;
    kept.current.apply(make);
  }, []);

  useEffect(() => {
    if (!touched.current || setup.folders.some(root => !root.groups)) return;
    saveSetup(scope, setup);
  }, [scope, setup]);

  useEffect(
    () => () => {
      for (const controller of scans.current.values()) controller.abort();
      scans.current.clear();
    },
    []
  );

  /** Searches under a picked folder; `quiet` keeps what is shown until the answer is in. */
  const search = useCallback(
    (root: Picked, quiet: boolean) => {
      scans.current.get(root.id)?.abort();
      const controller = new AbortController();
      scans.current.set(root.id, controller);
      void scanLibraryTree({
        client: libraryClient,
        teamId,
        root,
        accept: isClipRow,
        signal: controller.signal,
        onProgress: quiet
          ? undefined
          : (folders, clips) => setFound(now => ({ ...now, [root.id]: { folders, clips } }))
      }).then(
        result => {
          if (controller.signal.aborted) return;
          if (quiet) {
            // Nothing new: nothing is written, so nothing is saved for it.
            if (
              refreshedFolders(latest.current.folders, root.id, result) === latest.current.folders
            )
              return;
            change(current => {
              const folders = refreshedFolders(current.folders, root.id, result);
              return folders === current.folders ? current : { ...current, folders: [...folders] };
            }, false);
            return;
          }
          const groups = groupsOfScan(result);
          change(current => ({
            ...current,
            folders: current.folders.map(entry =>
              entry.id === root.id ? { ...entry, groups, capped: result.capped } : entry
            )
          }));
        },
        caught => {
          if (controller.signal.aborted) return;
          // The folders already shown stay; a folder that never was shown goes.
          if (!quiet) {
            change(current => ({
              ...current,
              folders: current.folders.filter(entry => entry.id !== root.id)
            }));
            setError(teamErrorMessageFor(caught, words.current));
          }
        }
      );
    },
    [teamId, change]
  );

  // The recipe opens on folders found earlier, maybe days ago: every picked folder is looked at
  // again as the screen opens and when the space reports a change; one whose first search never
  // finished (the page was closed) is searched the way it was.
  useEffect(() => {
    const timer = setTimeout(() => {
      for (const root of latest.current.folders)
        search({ id: root.id, name: root.name }, Boolean(root.groups));
    }, REFRESH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [search, revision]);

  const model = useMemo<RecipeModel>(
    () => ({
      setup,
      team: null,
      change(patch) {
        const before = latest.current;
        const after = { ...before, ...patch };
        latest.current = after;
        setError(null);
        change(current => ({ ...current, ...patch }));
        kept.current.free?.recipeEdited(before, after);
      },
      addFolder(folder, scan) {
        setError(null);
        const present = latest.current.folders.find(root => root.id === folder.id);
        // One picked before is looked at again; one still being searched is left to finish.
        if (present) {
          if (present.groups) search(folder, true);
          return;
        }
        change(current => ({
          ...current,
          folders: [
            ...current.folders,
            {
              id: folder.id,
              name: folder.name,
              groups: scan ? groupsOfScan(scan) : null,
              capped: scan?.capped ?? false
            }
          ]
        }));
        // What was found while the folder was being looked at in the picker is not looked for again.
        if (!scan) search(folder, false);
      },
      removeFolder(rootId) {
        scans.current.get(rootId)?.abort();
        scans.current.delete(rootId);
        setError(null);
        setFound(now => {
          const { [rootId]: gone, ...rest } = now;
          void gone;
          return rest;
        });
        change(current => ({
          ...current,
          folders: current.folders.filter(root => root.id !== rootId)
        }));
      },
      setGroup(rootId, groupId, patch) {
        setError(null);
        change(current => ({
          ...current,
          folders: current.folders.map(root =>
            root.id === rootId && root.groups
              ? {
                  ...root,
                  groups: root.groups.map(group =>
                    group.id === groupId ? { ...group, ...patch } : group
                  )
                }
              : root
          )
        }));
      },
      setAllGroups(rootId, off) {
        setError(null);
        change(current => ({
          ...current,
          folders: current.folders.map(root =>
            root.id === rootId && root.groups
              ? { ...root, groups: root.groups.map(group => ({ ...group, off })) }
              : root
          )
        }));
      },
      found,
      tooMany:
        activeGroups(setup.folders).length > INSERTS_MAX_FOLDERS
          ? activeGroups(setup.folders).length
          : null,
      error
    }),
    [setup, found, error, change, search]
  );
  return model;
}
