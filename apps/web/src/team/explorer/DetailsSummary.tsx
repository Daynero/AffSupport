import type { TeamMaterialRow, TeamMaterialRowKind } from '@video-compressor/shared';
import { useI18n } from '../../i18n';
import { formatSize } from '../../format';
import { KIND_LABEL } from './rowKinds';
import { PaneClose } from './PreviewPane';

/** Kinds the summary counts by name; everything else is one «other» line. */
const COUNTED: readonly TeamMaterialRowKind[] = ['video', 'image', 'folder'];

/**
 * The details pane when it describes more than one file, or none (090, FR-021): with several
 * chosen, how many, how big and of what kind; with nothing chosen, the open folder. Plain lines
 * of «name · number» — the pane says what is there and nothing else.
 */
export function DetailsSummary({
  rows,
  folderName,
  folderCount,
  onClose
}: {
  /** The chosen rows; empty when the pane shows the open folder. */
  rows: readonly TeamMaterialRow[];
  folderName: string;
  /** What the open folder holds, as far as it is loaded. */
  folderCount: number;
  onClose?: () => void;
}) {
  const { t, language } = useI18n();
  const lines: Array<[string, string]> = [];
  if (rows.length > 0) {
    const totalBytes = rows.reduce(
      (sum, row) => (row.kind === 'folder' ? sum : sum + (row.sizeBytes ?? 0)),
      0
    );
    lines.push([t('teamExplorerPaneSize'), formatSize(totalBytes, language)]);
    for (const kind of COUNTED) {
      const count = rows.filter(row => row.kind === kind).length;
      if (count > 0) lines.push([t(KIND_LABEL[kind]), String(count)]);
    }
    const others = rows.filter(row => !COUNTED.includes(row.kind)).length;
    if (others > 0) lines.push([t(KIND_LABEL.other), String(others)]);
  } else {
    lines.push([t('teamExplorerDetailsItems'), String(folderCount)]);
  }
  return (
    <aside className="team-explorer-pane" aria-label={t('teamExplorerPaneLabel')}>
      {onClose && <PaneClose onClose={onClose} />}
      <p className="team-explorer-pane-name">
        {rows.length > 0 ? t('teamExplorerSelectedCount', { count: rows.length }) : folderName}
      </p>
      <dl className="team-explorer-pane-facts">
        {lines.map(([name, value]) => (
          <div key={name} className="team-explorer-pane-fact">
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </aside>
  );
}
