import type { FolderPageCursor, TeamMaterialRow } from '@video-compressor/shared';
import { teamApi, type ClosedSpaceFiles } from '../../api/team';
import { browserDownloadVerdict, downloadMaterial } from '../materials/download-material';

/** The browser takes them one by one: past this many a person picks a part. */
export const CLOSED_SPACE_DOWNLOAD_MAX = 500;

export class TooManyClosedSpaceFiles extends Error {
  constructor() {
    super('TOO_MANY_FILES');
  }
}

export type ReadClosedSpace = (
  teamId: string,
  input: { folderId: string | null; after?: FolderPageCursor | null; signal?: AbortSignal }
) => Promise<ClosedSpaceFiles>;

/** The chosen files and those inside the chosen folders, each once. */
export async function closedSpaceSelection(
  teamId: string,
  rows: readonly TeamMaterialRow[],
  read: ReadClosedSpace
): Promise<TeamMaterialRow[]> {
  const files = new Map<string, TeamMaterialRow>();
  const walked = new Set<string>();
  const folders = rows.filter(row => row.kind === 'folder').map(row => row.id);
  const add = (row: TeamMaterialRow) => {
    if (row.kind === 'folder') folders.push(row.id);
    else files.set(row.id, row);
    if (files.size > CLOSED_SPACE_DOWNLOAD_MAX) throw new TooManyClosedSpaceFiles();
  };
  for (const row of rows) if (row.kind !== 'folder') add(row);
  for (let folder = folders.shift(); folder; folder = folders.shift()) {
    if (walked.has(folder)) continue;
    walked.add(folder);
    let after: FolderPageCursor | null = null;
    do {
      const page: ClosedSpaceFiles = await read(teamId, { folderId: folder, after });
      page.rows.forEach(add);
      after = page.next;
    } while (after);
  }
  return [...files.values()];
}

/**
 * One file to the disk, by the browser alone: Soty on the computer does nothing for a closed space.
 * Clean where the browser can clean it, else the file as it is kept. Answers whether it came clean.
 */
export async function downloadClosedSpaceFile(
  teamId: string,
  file: TeamMaterialRow
): Promise<boolean> {
  const save = (metadata: 'clean' | 'original') =>
    downloadMaterial({
      teamId,
      materialId: file.id,
      fileName: file.name,
      metadata,
      requestDownload: (team, id, consumer) => teamApi.requestDownload(team, id, consumer),
      downloadWithAgent: () => Promise.reject(new Error('AGENT_REQUIRED')),
      takeOverAgentPath: () => Promise.reject(new Error('AGENT_REQUIRED'))
    });
  const cleanable = browserDownloadVerdict({
    backend: 'r2',
    sizeBytes: file.sizeBytes,
    fileName: file.name,
    metadata: 'clean'
  }).ok;
  if (cleanable) {
    try {
      await save('clean');
      return true;
    } catch (cause) {
      if (!(cause instanceof Error) || cause.message !== 'AGENT_REQUIRED') throw cause;
    }
  }
  await save('original');
  return false;
}
