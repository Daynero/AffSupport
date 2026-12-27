import type { ReactNode } from 'react';
import type { TeamMaterialRow } from '@video-compressor/shared';
import { useI18n, type TranslationKey } from '../../i18n';
import { formatStorage } from '../../format';
import { kindLabelKey } from './rowKinds';
import { PaneCard } from './PaneCard';

/**
 * The details pane when it describes more than one file, or none (090, FR-021): with several
 * chosen, how many, how big and of what kind; with nothing chosen, the open folder. Plain lines
 * of «name · number» — the pane says what is there and nothing else.
 */
export function DetailsSummary({
  rows,
  folderName,
  folderCount,
  elsewhere,
  children
}: {
  /** The chosen rows; empty when the pane shows the open folder. */
  rows: readonly Pick<TeamMaterialRow, 'kind' | 'category' | 'sizeBytes' | 'mimeType' | 'name'>[];
  folderName: string;
  /** What the open folder holds, as far as it is loaded; null while that is not known. */
  folderCount: number | null;
  /** How many of the chosen are not on screen, in words. */
  elsewhere?: string | null;
  /** The chosen files themselves, one by one. */
  children?: ReactNode;
}) {
  const { t, language } = useI18n();
  const lines: Array<[string, string]> = [];
  if (rows.length > 0) {
    const totalBytes = rows.reduce(
      (sum, row) => (row.kind === 'folder' ? sum : sum + (row.sizeBytes ?? 0)),
      0
    );
    lines.push([t('teamExplorerPaneSize'), formatStorage(totalBytes, language)]);
    // By the word each tile wears, so two text files read «Text 2» and not «File 2».
    const counts = new Map<TranslationKey, number>();
    for (const row of rows) {
      const word = kindLabelKey(row);
      counts.set(word, (counts.get(word) ?? 0) + 1);
    }
    for (const [word, count] of counts) lines.push([t(word), String(count)]);
  } else {
    lines.push([t('teamExplorerDetailsItems'), folderCount === null ? '…' : String(folderCount)]);
  }
  return (
    <PaneCard>
      {/* The panel's head says how many are chosen. */}
      {rows.length === 0 && <p className="team-explorer-pane-name">{folderName}</p>}
      {elsewhere && <p className="team-explorer-selection-elsewhere">{elsewhere}</p>}
      <dl className={`team-explorer-pane-facts${rows.length > 0 ? ' is-line' : ''}`}>
        {lines.map(([name, value]) => (
          <div key={name} className="team-explorer-pane-fact">
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {children}
    </PaneCard>
  );
}
