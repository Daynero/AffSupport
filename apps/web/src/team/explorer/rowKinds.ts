import type {
  MaterialCategory,
  TeamMaterialRow,
  TeamMaterialRowKind
} from '@video-compressor/shared';
import type { TeamMaterialSummary } from '../../api/team';
import type { TranslationKey } from '../../i18n';

/** The drag payload: a comma-joined list of material ids (011, FR-026). */
export const DRAG_TYPE = 'application/x-soty-materials';

/** One vocabulary for the nine row kinds, shared by list, grid and pane (011). */
export const KIND_ICON: Record<TeamMaterialRowKind, string> = {
  folder: '📁',
  image: '🖼',
  video: '🎬',
  landing: '🧩',
  archive: '🗜',
  transcript: '📝',
  document: '📄',
  shortcut: '↗',
  other: '▤'
};

export const KIND_LABEL: Record<TeamMaterialRowKind, TranslationKey> = {
  folder: 'teamExplorerKindFolder',
  image: 'teamExplorerKindImage',
  video: 'teamExplorerKindVideo',
  landing: 'teamExplorerKindLanding',
  archive: 'teamExplorerKindArchive',
  transcript: 'teamExplorerKindTranscript',
  document: 'teamExplorerKindDocument',
  shortcut: 'teamExplorerKindShortcut',
  other: 'teamExplorerKindOther'
};

/**
 * The word for one row. "Transcript" is what Soty's transcription made: the server links it to
 * its video (`companionKind`). Any other text file someone uploaded is just "Text" (FR-043).
 * A server that predates the field sends nothing, and the file reads as plain text.
 */
export function kindLabelKey(row: {
  kind: TeamMaterialRowKind;
  companionKind?: string | null;
}): TranslationKey {
  if (row.kind === 'transcript' && row.companionKind !== 'transcript')
    return 'teamExplorerKindText';
  return KIND_LABEL[row.kind];
}

/** A classifier category by the same word the explorer uses for its kind. */
export const CATEGORY_LABEL: Record<MaterialCategory, TranslationKey> = {
  image: 'teamExplorerKindImage',
  video: 'teamExplorerKindVideo',
  landing: 'teamExplorerKindLanding',
  archive: 'teamExplorerKindArchive',
  transcript: 'teamExplorerKindTranscript',
  other: 'teamExplorerKindOther'
};

/** Kinds that cannot be opened in Soty say so in one line (FR-011). */
export const KIND_REASON: Partial<Record<TeamMaterialRowKind, TranslationKey>> = {
  document: 'teamExplorerReasonDocument',
  shortcut: 'teamExplorerReasonShortcut'
};

export const PREVIEWABLE_KINDS: ReadonlySet<TeamMaterialRowKind> = new Set([
  'image',
  'video',
  'transcript',
  'archive',
  'landing'
]);

/** The viewer still speaks the catalog's older three-kind shape. */
export function previewSummary(row: TeamMaterialRow): TeamMaterialSummary {
  return {
    id: row.id,
    teamId: row.teamId,
    providerId: row.driveFileId,
    parentFolderId: row.parentFolderId,
    name: row.name,
    kind: row.kind === 'folder' ? 'folder' : row.kind === 'shortcut' ? 'shortcut' : 'file',
    category: row.category,
    mimeType: row.mimeType,
    fileExtension: row.fileExtension,
    sizeBytes: row.sizeBytes,
    modifiedAt: row.modifiedAt,
    previewState: row.previewState,
    companionKind: row.companionKind,
    landingRender: row.landingRender
  };
}
