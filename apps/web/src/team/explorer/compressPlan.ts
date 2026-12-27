import type { AgentQueueItem } from './useAgentQueue';

/*
 * What the team compressor's window decides, and the queue jobs that come of it — apart from
 * the window itself (090): the queue reads the remembered folder on the first screen, the window
 * is fetched only when someone asks to process something.
 */
export interface CompressPlanItem {
  id: string;
  name: string;
  folderId: string | null;
}

export interface CompressPlan {
  items: CompressPlanItem[];
  embed: boolean;
  suffix: string;
  destination:
    | { kind: 'beside' }
    | { kind: 'folder'; folderId: string | null; folderName: string }
    /** The folder on this computer; null asks once, as the first file starts. */
    | { kind: 'local'; folder: string | null }
    | { kind: 'overwrite' };
}

/** Where this member's locally saved compressions land, per space, in their own browser. */
function localFolderKey(teamId: string): string {
  return `wishly.team-compress-folder.v1:${teamId}`;
}

export function rememberedLocalFolder(teamId: string): string | null {
  try {
    return localStorage.getItem(localFolderKey(teamId));
  } catch {
    // A browser that refuses storage asks for the folder once per batch instead.
    return null;
  }
}

export function rememberLocalFolder(teamId: string, folder: string): void {
  try {
    localStorage.setItem(localFolderKey(teamId), folder);
  } catch {
    // Remembering is a convenience; the next batch simply asks again.
  }
}

/**
 * The queue jobs a plan asks for (024): one per file, named as the plan says.
 *
 * Out of `ExplorerShell` so a task attachment can compress too — the same
 * dialog, the same names, the same queue — and carry the task its result
 * belongs on.
 */
export function compressJobs(plan: CompressPlan, attachTo?: { taskId: string }): AgentQueueItem[] {
  const suffix = plan.suffix;
  return plan.items.map(item => {
    const stem = item.name.replace(/\.[^.]+$/u, '');
    const overwrite = plan.destination.kind === 'overwrite';
    const outputName = overwrite
      ? suffix
        ? `${stem}${suffix}.mp4`
        : item.name
      : `${stem}${suffix || '_1'}.mp4`;
    return {
      id: item.id,
      name: item.name,
      folderId: plan.destination.kind === 'folder' ? plan.destination.folderId : item.folderId,
      tool: 'compressor' as const,
      outputName,
      ...(overwrite ? { versionOf: item.id } : {}),
      ...(plan.destination.kind === 'local'
        ? { local: { embed: plan.embed, suffix, folder: plan.destination.folder } }
        : {}),
      options: plan.embed ? { imageEmbedding: { enabled: true } } : {},
      ...(attachTo ? { attachTo } : {})
    };
  });
}
