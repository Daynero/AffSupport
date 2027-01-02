/**
 * The first pictures of each folder a re-stitch slot draws from (owner 2026-12-07).
 *
 * A folder used to stand on the timeline and in its card as a grey tile with a folder glyph and
 * a count, while a single picture showed its face. A folder is a set of pictures, and its first
 * one says what the slot looks like as well as any. So each available folder of the pools is
 * listed once — the same listing the explorer and the pickers read, which on Soty storage (R2)
 * also teaches the thumbnail host each picture's tile — and its pictures are kept in name order;
 * the caller shows the first whose thumbnail exists. No picture is ever downloaded for this: the
 * face is the explorer's thumbnail of it.
 *
 * Kept for the visit per person, client, space and folder, so a second visit shows the faces at
 * once; each visit still lists the folders again underneath, so a folder that changed catches up.
 */

import { useEffect, useState } from 'react';
import { RESTITCH_SCREEN_MIME_TYPES, type RestitchSourcesListing } from '@video-compressor/shared';
import type { TeamMaterialSummary } from '../../../api/team';
import { isR2Space, spaceMaterialOf, spaceStorageApi } from '../../../api/space-storage';
import { privateCacheEpoch, registerPrivateCache } from '../../private-cache-scope';

type ListMaterials = (
  teamId: string,
  parentFolderId: string | null
) => Promise<TeamMaterialSummary[]>;

/** Enough candidates that a picture without a tile yet does not leave the folder faceless. */
const CANDIDATES = 8;

// Kept per client object, so two clients (two shells, two tests) never answer for each other.
let coversByClient = new WeakMap<object, Map<string, readonly string[]>>();
let readsByClient = new WeakMap<object, Map<string, Promise<readonly string[]>>>();

function mapOf<T>(store: WeakMap<object, Map<string, T>>, client: object): Map<string, T> {
  let map = store.get(client);
  if (!map) {
    map = new Map();
    store.set(client, map);
  }
  return map;
}

const SCREEN_TYPES: ReadonlySet<string> = new Set(RESTITCH_SCREEN_MIME_TYPES);
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/**
 * What a folder may show for a face, in name order: the pictures a slot can draw, then the videos
 * the end can take (a folder of videos alone was a bare glyph), then any other picture.
 */
export function folderPictures(materials: readonly TeamMaterialSummary[]): string[] {
  const files = materials
    .filter(material => material.kind === 'file')
    .sort((a, b) => byName.compare(a.name, b.name));
  const pictures = files.filter(material => material.category === 'image');
  const usable = (material: TeamMaterialSummary) =>
    !material.mimeType || SCREEN_TYPES.has(material.mimeType);
  return [
    ...pictures.filter(usable),
    ...files.filter(material => material.category === 'video'),
    ...pictures.filter(material => !usable(material))
  ]
    .slice(0, CANDIDATES)
    .map(material => material.id);
}

/*
 * A folder read in an R2 space says which file is which, not which content it holds: the files
 * host needs the content id to draw a tile. The explorer's folder page carries it; this listing
 * does not (and a read says nothing of whether the tile is made yet, so it is asked for by
 * address, as the pickers do). So the candidates' content is read once, remembered for the tile.
 * A read that fails leaves the folder with its glyph, never an error.
 */
async function teachR2Pictures(teamId: string, pictures: readonly string[]): Promise<void> {
  if (!isR2Space(teamId)) return;
  const unknown = pictures.filter(id => !spaceMaterialOf(teamId, id)?.contentId);
  if (unknown.length === 0) return;
  try {
    await spaceStorageApi.readMaterials(teamId, unknown);
  } catch {
    /* the glyph stays */
  }
}

function keyOf(teamId: string, folderId: string): string {
  return `${privateCacheEpoch()}:${teamId}:${folderId}`;
}

function readFolder(
  list: ListMaterials,
  client: object,
  teamId: string,
  folderId: string
): Promise<readonly string[]> {
  const key = keyOf(teamId, folderId);
  const running = mapOf(readsByClient, client);
  const pending = running.get(key);
  if (pending) return pending;
  const epoch = privateCacheEpoch();
  const read = list(teamId, folderId)
    .then(async materials => {
      const pictures = folderPictures(materials);
      await teachR2Pictures(teamId, pictures);
      if (epoch === privateCacheEpoch()) mapOf(coversByClient, client).set(key, pictures);
      return pictures;
    })
    .finally(() => {
      if (running.get(key) === read) running.delete(key);
    });
  running.set(key, read);
  return read;
}

/** The folders of both pools worth a face: chosen, indexed and still there. */
function foldersOf(listing: RestitchSourcesListing | null): string[] {
  if (!listing) return [];
  const ids = new Set<string>();
  for (const pool of [listing.pools.start, listing.pools.end])
    for (const source of pool.sources)
      if (source.kind === 'folder' && source.materialId && source.availability === 'available')
        ids.add(source.materialId);
  return [...ids];
}

/**
 * For each folder: its pictures in name order, an empty list when it has none, and undefined
 * while it has not been read yet. Null when there is no way to list a folder from here.
 */
export function useRestitchFolderCovers(
  teamId: string,
  listing: RestitchSourcesListing | null,
  list: ListMaterials | undefined,
  /** The object the listing is cached under: the screen's client. */
  owner: object
): ReadonlyMap<string, readonly string[] | undefined> | null {
  const folders = foldersOf(listing);
  const signature = folders.join(',');
  const [, setPulse] = useState(0);

  useEffect(() => {
    if (!list || !signature) return;
    let active = true;
    for (const folderId of signature.split(',')) {
      void readFolder(list, owner, teamId, folderId)
        .then(() => {
          if (active) setPulse(value => value + 1);
        })
        .catch(() => {
          // A folder that cannot be listed keeps its glyph; it is never shown as anything else.
          if (!active) return;
          const covers = mapOf(coversByClient, owner);
          const key = keyOf(teamId, folderId);
          if (!covers.has(key)) covers.set(key, []);
          setPulse(value => value + 1);
        });
    }
    return () => {
      active = false;
    };
  }, [list, owner, teamId, signature]);

  // Read every render: a handful of map lookups, and the pulse re-renders when a folder lands.
  if (!list) return null;
  const found = new Map<string, readonly string[] | undefined>();
  const covers = coversByClient.get(owner);
  for (const folderId of folders) found.set(folderId, covers?.get(keyOf(teamId, folderId)));
  return found;
}

export function clearRestitchFolderCovers(): void {
  coversByClient = new WeakMap();
  readsByClient = new WeakMap();
}

registerPrivateCache(clearRestitchFolderCovers);
