import { requireCompletedFileOperation } from './file-operation-outcome';
import { teamApi } from '../../api/team';
import { isR2Space, type SpaceDeletionCounts } from '../../api/space-storage';
import type { TeamFileOperationResult } from '@video-compressor/shared';

/**
 * One place that knows what travels with a material (owner, 2026-09-02).
 *
 * A video owns a transcript; a landing owns its rendered preview. Before this,
 * every surface carried the tail itself — and only two of them did. Rename and
 * move (012, T008/T009) took the transcript along from the row menu, while the
 * same move from a drag, a cut-and-paste, a copy and a trash did not: a pasted
 * video arrived without its text, and deleting from the wrong menu left an
 * orphan .txt behind.
 *
 * So every one of those goes through this module instead. Adding an operation
 * means adding it here: a new companion such as a poster is one change rather than six.
 *
 * The landing's tail is not here because it is not a second file: the copy's
 * render is cloned server-side by `service_clone_material_extras`, inside the
 * same request that made the copy.
 */
export interface TailMaterial {
  id: string;
  name: string;
  category: string | null;
}

export interface TailClient {
  copyMaterial: (input: {
    teamId: string;
    materialId: string;
    destinationFolderId: string | null;
    idempotencyKey: string;
  }) => Promise<TeamFileOperationResult>;
  moveMaterial: (input: {
    teamId: string;
    materialId: string;
    destinationFolderId: string | null;
    conflictMode: 'cancel' | 'keep_both';
    idempotencyKey: string;
  }) => Promise<TeamFileOperationResult>;
  renameMaterial: (input: {
    teamId: string;
    materialId: string;
    newName: string;
    conflictMode: 'cancel' | 'keep_both';
    idempotencyKey: string;
  }) => Promise<TeamFileOperationResult>;
  trashMaterial: (input: {
    teamId: string;
    materialId: string;
    idempotencyKey: string;
    expectedActorId?: string;
    receiptProtocol?: 2;
    permanent?: boolean;
    withCatalogs?: readonly string[];
  }) => Promise<unknown>;
}

/**
 * Each operation asks only for the call it makes, so a surface that can move
 * but not copy still gets the tail behaviour for what it can do.
 */
export type CopyTailClient = Pick<TailClient, 'copyMaterial'>;
export type MoveTailClient = Pick<TailClient, 'moveMaterial'>;
export type RenameTailClient = Pick<TailClient, 'renameMaterial'>;
export type TrashTailClient = Pick<TailClient, 'trashMaterial'>;

/** What the catalog says belongs to this material right now. */
export interface MaterialTail {
  transcript: { id: string; name: string } | null;
  /** 022 — the video's product catalog sheets: one per variation (024, US15). */
  catalogs: Array<{ id: string; name: string; variant: number }>;
}

const key = () => crypto.randomUUID();

const NO_TAIL: MaterialTail = { transcript: null, catalogs: [] };

/**
 * The tail as it stands, or an empty one.
 *
 * Never throws: a tail that cannot be read must not stop the operation the
 * person actually asked for. The cost of missing it is one file left behind,
 * which is what happened before this module existed and is still better than a
 * move that refuses to happen.
 */
export async function tailOf(teamId: string, material: TailMaterial): Promise<MaterialTail> {
  if (material.category !== 'video') return { transcript: null, catalogs: [] };
  const [companion, catalogs] = await Promise.all([
    teamApi.getTranscriptCompanion(teamId, material.id).catch(() => null),
    teamApi.listProductCatalogs(teamId, material.id).catch(() => [])
  ]);
  return {
    transcript: companion ? { id: companion.id, name: companion.name } : null,
    catalogs: catalogs.map(catalog => ({
      id: catalog.id,
      name: catalog.name,
      variant: catalog.variant
    }))
  };
}

/**
 * `IN 40.mp4`, variation 2 → `IN 40_v2_catalog`: the naming rule the Edge Function creates
 * catalogs with (022; numbered for variations in 024).
 */
export function productCatalogNameFor(videoName: string, variant: number): string {
  const stem = videoName.replace(/\.[^.]+$/u, '');
  return `${stem.length > 0 ? stem : videoName}_v${variant}_catalog`;
}

/**
 * A catalog's name after its video is renamed: the video's old name in it becomes the new one,
 * and the rest stays as the space's catalog template made it (owner, 2026-12-05: «назви
 * каталогів всюди так як в налаштованому шаблоні»). A name without the video's name in it is not
 * the video's to change. Before, every catalog was renamed to `<video>_vN_catalog`, so a rename
 * undid the template and dropped a catalog's `+N`.
 */
export function renamedCatalogName(
  catalogName: string,
  oldVideoName: string,
  newVideoName: string
): string | null {
  const stem = (name: string) => name.replace(/\.[^.]+$/u, '') || name;
  const before = stem(oldVideoName);
  const at = catalogName.indexOf(before);
  if (!before || at < 0) return null;
  const renamed =
    catalogName.slice(0, at) + stem(newVideoName) + catalogName.slice(at + before.length);
  return renamed === catalogName ? null : renamed;
}

/** `<stem>.txt` for a video's name — the one naming rule for a transcript. */
export function transcriptNameFor(videoName: string): string {
  return `${videoName.replace(/\.[^.]+$/u, '')}.txt`;
}

/**
 * Copies a material and gives the copy its own tail.
 *
 * The transcript is copied rather than shared: each video owns exactly one, so
 * re-transcribing a copy replaces the copy's text and leaves the original's
 * alone. Named after the copy — a copy called `clip (2).mp4` gets
 * `clip (2).txt` — so the pair still reads as a pair.
 *
 * The product catalog is deliberately left behind (022): every row of a catalog
 * links to one specific video file, so a copied sheet would describe the
 * original. The copy starts without one and offers to make its own.
 */
export async function copyMaterialWithTail(input: {
  teamId: string;
  material: TailMaterial;
  destinationFolderId: string | null;
  client: CopyTailClient;
}): Promise<TeamFileOperationResult> {
  const { teamId, material, destinationFolderId, client } = input;
  const tail = await tailOf(teamId, material);
  const result = await client.copyMaterial({
    teamId,
    materialId: material.id,
    destinationFolderId,
    idempotencyKey: key()
  });
  if (!tail.transcript || !result.materialId) return result;
  try {
    const copiedTranscript = await client.copyMaterial({
      teamId,
      materialId: tail.transcript.id,
      destinationFolderId,
      idempotencyKey: key()
    });
    if (!copiedTranscript.materialId) return result;
    // Names line up on their own: both files are copied into the same folder
    // under the same conflict rule, so a video that lands as "clip (2).mp4"
    // brings "clip (2).txt" with it. The link is what makes them a pair; the
    // name is how a person reads it.
    await teamApi.linkTranscriptCompanion(teamId, result.materialId, copiedTranscript.materialId);
  } catch {
    // The video is copied either way; a tail that failed is visible as a video
    // with no text, and re-transcribing it is one click.
  }
  return result;
}

/**
 * Gives a video its own copy of a transcript, named after it and linked to it.
 *
 * The one primitive behind two journeys (012): a compressed or re-encoded result carries the
 * source's text (T010), and a video whose audio was already transcribed elsewhere in the space
 * reuses that text instead of running whisper again (FR-T2). Either way the copy is the video's
 * own — re-transcribing it later replaces this copy and leaves the original alone.
 *
 * Returns the linked copy's id, or null when the video did not end up with one. Never throws:
 * the video exists either way, and a video without text is one press from getting it.
 */
export async function carryTranscript(input: {
  teamId: string;
  transcriptId: string;
  video: { id: string; name: string };
  destinationFolderId: string | null;
  client: CopyTailClient & RenameTailClient;
}): Promise<string | null> {
  const { teamId, transcriptId, video, destinationFolderId, client } = input;
  try {
    const copied = await client.copyMaterial({
      teamId,
      materialId: transcriptId,
      destinationFolderId,
      idempotencyKey: key()
    });
    const copyId = copied.materialId;
    if (!copyId) return null;
    // The copy lands under the source transcript's name ("clip.txt", or "clip (2).txt" beside
    // it); the video it now belongs to is called something else ("clip_1.mp4").
    await client
      .renameMaterial({
        teamId,
        materialId: copyId,
        newName: transcriptNameFor(video.name),
        conflictMode: 'keep_both',
        idempotencyKey: key()
      })
      .catch(() => undefined);
    return (await teamApi.linkTranscriptCompanion(teamId, video.id, copyId)) ? copyId : null;
  } catch {
    return null;
  }
}

/**
 * A file made *from* a video — a compression, an embed — takes the source's transcript along
 * (012, T010). An overwrite is not one: the result is the same material, and its companion
 * never left.
 */
export async function carryTranscriptToDerivative(input: {
  teamId: string;
  source: TailMaterial;
  derivative: { id: string; name: string };
  destinationFolderId: string | null;
  client: CopyTailClient & RenameTailClient;
}): Promise<string | null> {
  const { teamId, source, derivative, destinationFolderId, client } = input;
  if (derivative.id === source.id) return null;
  const tail = await tailOf(teamId, source);
  if (!tail.transcript) return null;
  return carryTranscript({
    teamId,
    transcriptId: tail.transcript.id,
    video: derivative,
    destinationFolderId,
    client
  });
}

/** The tools whose result is a new video made from the source, so it takes the text along. */
const DERIVING_TOOLS = new Set(['compressor', 'imageEmbedding']);

/**
 * What every surface that runs a tool does once the run has written its result (012, T010):
 * a compression or an embed into a new file gives that file the source's transcript. The
 * same rule for the queue, the process dialog and a search result, so no path forgets it.
 */
export async function carryTranscriptAfterProcess(input: {
  teamId: string;
  toolId: string;
  source: TailMaterial;
  result: { materialId: string | null; name: string };
  versionOf?: string | null;
  destinationFolderId: string | null;
  client: CopyTailClient & RenameTailClient;
}): Promise<string | null> {
  const { teamId, toolId, source, result, versionOf, destinationFolderId, client } = input;
  if (!DERIVING_TOOLS.has(toolId) || versionOf || !result.materialId) return null;
  return carryTranscriptToDerivative({
    teamId,
    source,
    derivative: { id: result.materialId, name: result.name },
    destinationFolderId,
    client
  });
}

/** The client a surface without its own copy/rename seam uses. */
export const defaultTailClient: CopyTailClient & RenameTailClient = {
  copyMaterial: input => teamApi.copyMaterial(input),
  renameMaterial: input => teamApi.renameMaterial(input)
};

/**
 * Compute-time dedup (012, FR-T2): when another video in the space already has text for the
 * same bytes or the same decoded audio, this video gets its own copy of it instead of a whisper
 * run. Returns the new transcript's id, or null when there was nothing to reuse (or reusing it
 * failed) and the caller should transcribe as usual.
 *
 * Re-transcribe (T007) never calls this: a person who asks for a fresh transcript gets one.
 */
export async function reuseTranscriptFor(input: {
  teamId: string;
  video: { id: string; name: string };
  destinationFolderId: string | null;
  client: CopyTailClient & RenameTailClient;
}): Promise<string | null> {
  const { teamId, video, destinationFolderId, client } = input;
  const reusable = await teamApi.findReusableTranscript(teamId, video.id).catch(() => null);
  if (!reusable) return null;
  return carryTranscript({
    teamId,
    transcriptId: reusable.id,
    video,
    destinationFolderId,
    client
  });
}

/** Moves companions first, then their video. The source keeps showing one complete
 * video until the move finishes, instead of exposing orphan catalog folders. */
export async function moveMaterialWithTail(input: {
  teamId: string;
  material: TailMaterial;
  destinationFolderId: string | null;
  conflictMode?: 'cancel' | 'keep_both';
  client: MoveTailClient;
}): Promise<TeamFileOperationResult> {
  const { teamId, material, destinationFolderId, client } = input;
  const tail = await tailOf(teamId, material);
  await Promise.all(
    [tail.transcript, ...tail.catalogs]
      .filter(companion => companion !== null)
      .map(companion =>
        client
          .moveMaterial({
            teamId,
            materialId: companion.id,
            destinationFolderId,
            conflictMode: 'keep_both',
            idempotencyKey: key()
          })
          .catch(() => undefined)
      )
  );
  return client.moveMaterial({
    teamId,
    materialId: material.id,
    destinationFolderId,
    conflictMode: input.conflictMode ?? 'cancel',
    idempotencyKey: key()
  });
}

/** Renames a material, and its transcript and catalog after it. */
export async function renameMaterialWithTail(input: {
  teamId: string;
  material: TailMaterial;
  newName: string;
  conflictMode?: 'cancel' | 'keep_both';
  client: RenameTailClient;
}): Promise<TeamFileOperationResult> {
  const { teamId, material, newName, client } = input;
  const tail = await tailOf(teamId, material);
  const result = await client.renameMaterial({
    teamId,
    materialId: material.id,
    newName,
    conflictMode: input.conflictMode ?? 'cancel',
    idempotencyKey: key()
  });
  const renames = [
    tail.transcript && { id: tail.transcript.id, name: transcriptNameFor(newName) },
    ...tail.catalogs.map(catalog => {
      const name = renamedCatalogName(catalog.name, material.name, newName);
      return name && { id: catalog.id, name };
    })
  ];
  for (const companion of renames) {
    if (!companion) continue;
    await client
      .renameMaterial({
        teamId,
        materialId: companion.id,
        newName: companion.name,
        conflictMode: 'keep_both',
        idempotencyKey: key()
      })
      .catch(() => undefined);
  }
  return result;
}

/**
 * Trashes a material and the transcript and catalog that belong to it.
 *
 * No question asked, because there is nothing to weigh: a video owns its
 * transcript, copies get their own, and text without the video it describes is
 * not something anyone keeps on purpose. Both are recoverable from the trash.
 *
 * An R2 space takes them along itself (20270221110000), so nothing is sent for
 * them there: with `permanent` that would erase a catalog nobody was shown.
 * Answers the counts of a delete for good, when the server gave them.
 */
export async function trashMaterialWithTail(input: {
  teamId: string;
  material: TailMaterial;
  client: TrashTailClient;
  idempotencyKey?: string;
  owner?: { options(): { expectedActorId: string } };
  /** R2 spaces: deleted for good at once, the companions with it. */
  permanent?: boolean;
  /** With `permanent`: the catalogs the person was shown before confirming. */
  withCatalogs?: readonly string[];
}): Promise<SpaceDeletionCounts | undefined> {
  const { teamId, material, client } = input;
  const permanent = input.permanent ? { permanent: true } : {};
  const tail = isR2Space(teamId) ? NO_TAIL : await tailOf(teamId, material);
  const answer = await client.trashMaterial({
    teamId,
    materialId: material.id,
    idempotencyKey: input.idempotencyKey ?? key(),
    ...input.owner?.options(),
    ...permanent,
    ...(input.permanent && input.withCatalogs ? { withCatalogs: input.withCatalogs } : {})
  });
  requireCompletedFileOperation(answer);
  for (const companion of [tail.transcript, ...tail.catalogs]) {
    if (!companion) continue;
    const options = input.owner?.options();
    await client
      .trashMaterial({
        teamId,
        materialId: companion.id,
        idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:${companion.id}` : key(),
        ...options,
        ...permanent
      })
      .catch(() => undefined);
  }
  return (answer as { deletion?: SpaceDeletionCounts }).deletion;
}

/**
 * The same for several materials at once, for a space that trashes many in one request (R2). The
 * companions go after their materials, together; if that request is refused (one of them is
 * already gone), one by one.
 */
export async function trashMaterialsWithTails(input: {
  teamId: string;
  materials: TailMaterial[];
  trashAll: (materialIds: string[]) => Promise<void>;
  client: TrashTailClient;
}): Promise<void> {
  const { teamId, materials, trashAll, client } = input;
  // An R2 space moves what belongs to a video by itself.
  const tails = isR2Space(teamId)
    ? []
    : await Promise.all(materials.map(material => tailOf(teamId, material)));
  const chosen = materials.map(material => material.id);
  await trashAll(chosen);
  const companions = tails
    .flatMap(tail => [tail.transcript, ...tail.catalogs])
    .flatMap(companion => (companion && !chosen.includes(companion.id) ? [companion.id] : []));
  for (let at = 0; at < companions.length; at += materials.length) {
    const ids = companions.slice(at, at + materials.length);
    await trashAll(ids).catch(async () => {
      for (const materialId of ids)
        await client
          .trashMaterial({ teamId, materialId, idempotencyKey: key() })
          .catch(() => undefined);
    });
  }
}
