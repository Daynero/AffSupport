/**
 * A file's or folder's tags, read (081): chips on one line wherever a material is picked,
 * searched or already chosen. Kept apart from the editing half so a screen that only reads
 * them carries nothing more.
 */

import type { TeamTaskLabel } from '@video-compressor/shared';
import { TaskLabelChips } from './TaskLabelChip';
import { useMaterialTagDictionary, useMaterialTagIds } from './materialTagStore';

/** Past this many the rest fold into "+N", whose hint names them. */
export const SHOWN_TAGS = 2;

export function useCarriedTags(
  teamId: string,
  materialId: string,
  labels?: readonly string[]
): TeamTaskLabel[] {
  const ids = useMaterialTagIds(teamId, materialId, labels);
  const dictionary = useMaterialTagDictionary(teamId);
  return ids.length === 0 ? [] : dictionary.filter(label => ids.includes(label.id));
}

export function MaterialTagList({
  labels,
  limit = SHOWN_TAGS
}: {
  labels: readonly TeamTaskLabel[];
  limit?: number;
}) {
  return <TaskLabelChips labels={labels} limit={limit} className="team-material-tags" />;
}

export function MaterialTagChips({
  teamId,
  materialId,
  labels,
  limit = SHOWN_TAGS,
  className
}: {
  teamId: string;
  materialId: string;
  /** The ids the row came with; without them they are read from the links. */
  labels?: readonly string[] | undefined;
  limit?: number;
  className?: string;
}) {
  const carried = useCarriedTags(teamId, materialId, labels);
  return carried.length === 0 ? null : (
    <span className={`team-material-tags-slot${className ? ` ${className}` : ''}`}>
      <MaterialTagList labels={carried} limit={limit} />
    </span>
  );
}
