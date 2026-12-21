import type { TeamMaterialRow } from '@video-compressor/shared';
import { useI18n, type TranslationKey } from '../../i18n';
import { formatSize } from '../../format';
import { kindLabelKey } from './rowKinds';
import { PaneClose } from './PreviewPane';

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
    // By the word each tile wears, so two text files read «Text 2» and not «File 2».
    const counts = new Map<TranslationKey, number>();
    for (const row of rows) {
      const word = kindLabelKey(row);
      counts.set(word, (counts.get(word) ?? 0) + 1);
    }
    for (const [word, count] of counts) lines.push([t(word), String(count)]);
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
