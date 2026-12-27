import type { ReactNode } from 'react';
import type { TeamMaterialRow } from '@video-compressor/shared';
import { SidePanel } from '../../components/ui/SidePanel';
import { type SidePanelSize } from '../../components/ui/useSidePanelWidth';
import { useI18n } from '../../i18n';
import { DetailsSummary } from './DetailsSummary';
import { kindLabelKey } from './rowKinds';

/**
 * What stands beside the files: one file in full, several as a summary, none — the open folder,
 * or a search's result, which lands in `host` from the results (070, T023).
 *
 * One panel for all of them, so going from a file to several, or from the folder to a search,
 * changes what is in it and does not bring it in again.
 */
export function ExplorerSidePane({
  shown,
  searching,
  described,
  folderName,
  folderCount,
  size,
  setHost,
  list,
  onClose,
  renderFile
}: {
  shown: boolean;
  searching: boolean;
  described: readonly TeamMaterialRow[];
  folderName: string;
  folderCount: number;
  size: SidePanelSize;
  setHost: (node: HTMLDivElement | null) => void;
  /** The list's own keyboard, where the focus goes back to. */
  list: () => HTMLElement | null | undefined;
  onClose: () => void;
  renderFile: (row: TeamMaterialRow) => ReactNode;
}) {
  const { t } = useI18n();
  const one = !searching && described.length === 1 ? described[0]! : null;
  const content = searching ? null : one ? (
    renderFile(one)
  ) : (
    <DetailsSummary
      rows={described}
      folderName={folderName}
      folderCount={folderCount}
      onClose={onClose}
    />
  );
  const host = <div ref={setHost} className="team-explorer-pane-host" />;
  // The literal and not `SIDE_PANEL`: the bundler drops what stands behind it.
  if (!import.meta.env.VITE_SIDE_PANEL) {
    return (
      <>
        {shown && content}
        {/* The search's details pane lands here (070, T023); it takes the same column. */}
        {host}
      </>
    );
  }
  if (!shown) return null;
  return (
    <SidePanel
      label={t('teamExplorerPaneLabel')}
      title={one ? t(kindLabelKey(one)) : t('teamExplorerDetails')}
      closeLabel={t('teamClose')}
      widthLabel={t('sidePanelWidth')}
      size={size}
      onClose={onClose}
      returnFocus={list}
    >
      {content}
      {host}
    </SidePanel>
  );
}
