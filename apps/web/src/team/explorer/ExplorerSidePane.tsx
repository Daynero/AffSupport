import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { TeamMaterialRow } from '@video-compressor/shared';
import { SidePanel } from '../../components/ui/SidePanel';
import { type SidePanelSize } from '../../components/ui/useSidePanelWidth';
import { useI18n } from '../../i18n';
import { useBackCloses } from '../../lib/back-closes';
import { useBrowserRoute } from '../../lib/navigation';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { parseTeamRoute } from '../routes';
import { ChosenRows } from './ChosenPictures';
import { DetailsSummary } from './DetailsSummary';
import { LazyPaneActs } from './lazySelection';
import type { SelectedMaterial } from './useSelectionActions';
import { kindLabelKey } from './rowKinds';
import { FULL_SCREEN } from './useExplorerSidePanel';
import type { ThumbnailSessionClient } from './useThumbnailSession';

/**
 * What stands beside the files: one file in full, several as a summary, none — the open folder,
 * or a search's result, which lands in `host` from the results (070, T023). Under it, what can be
 * done with that.
 *
 * One panel for all of them, so going from a file to several, or from the folder to a search,
 * changes what is in it and does not bring it in again.
 */
export function ExplorerSidePane({
  shown,
  searching,
  count,
  client,
  described,
  folderName,
  folderCount,
  shownIds,
  size,
  setHost,
  setActsHost,
  acts,
  list,
  onClose,
  renderFile
}: {
  shown: boolean;
  searching: boolean;
  /** How many things are chosen, in the folder or among the results. */
  count: number;
  client: ThumbnailSessionClient;
  described: readonly TeamMaterialRow[];
  folderName: string;
  folderCount: number | null;
  /** What is on screen; the rest of what is chosen is elsewhere. */
  shownIds: ReadonlySet<string>;
  size: SidePanelSize;
  setHost: (node: HTMLDivElement | null) => void;
  /** Where the results put their acts. */
  setActsHost: (node: HTMLDivElement | null) => void;
  acts: Omit<Parameters<typeof LazyPaneActs<SelectedMaterial>>[0], 'items'>;
  /** The list's own keyboard, where the focus goes back to. */
  list: () => HTMLElement | null | undefined;
  onClose: () => void;
  renderFile: (row: TeamMaterialRow) => ReactNode;
}) {
  const { t } = useI18n();
  const one = !searching && described.length === 1 ? described[0]! : null;
  const idle = count === 0;
  const fullScreen = useMediaQuery(FULL_SCREEN);
  const place = parseTeamRoute(useBrowserRoute());
  /* An opened file is put away by Back. Several beside the list are a choice made with some work,
     and nothing covers the list then: Back goes where it goes, and the choice stays. */
  useBackCloses(
    shown && (count === 1 || (fullScreen && !idle)),
    onClose,
    place?.kind === 'space' && place.query.open
  );
  /* The cross that let go of the last but one went with the list it stood in. */
  const counted = useRef(count);
  const home = useRef(list);
  home.current = list;
  useLayoutEffect(() => {
    const before = counted.current;
    counted.current = count;
    if (before === 2 && count === 1 && document.activeElement === document.body)
      home.current()?.focus({ preventScroll: true });
  }, [count]);
  /* The short card of the open folder unfolds into the whole panel when something is chosen. */
  const [wasIdle, setWasIdle] = useState(false);
  if (shown && idle && !wasIdle) setWasIdle(true);
  if (!shown && wasIdle) setWasIdle(false);
  if (!shown) return null;
  const away = described.filter(row => !shownIds.has(row.id)).length;
  const elsewhere = away > 0 ? t('teamExplorerSelectedElsewhere', { count: away }) : null;
  return (
    <SidePanel
      className={`team-explorer-side${idle ? ' is-idle' : wasIdle ? ' is-unfolding' : ''}`}
      label={t('teamExplorerPaneLabel')}
      title={
        count > 1
          ? t('teamExplorerSelectedCount', { count })
          : one
            ? t(kindLabelKey(one))
            : t('teamExplorerDetails')
      }
      closeLabel={count > 0 ? t('teamExplorerClearSelectionCount', { count }) : t('teamClose')}
      widthLabel={t('sidePanelWidth')}
      size={size}
      /* With nothing chosen there is nothing to let go of. */
      onClose={count > 0 ? onClose : undefined}
      returnFocus={list}
      /* One file dissolves into the next by itself (`PreviewPane`). */
      shows={`${searching ? 'found' : 'folder'}:${Math.min(count, 2)}`}
      footer={
        <>
          {!searching && described.length > 0 && <LazyPaneActs items={described} {...acts} />}
          <div ref={setActsHost} className="team-explorer-pane-host" />
        </>
      }
    >
      <p className="visually-hidden" role="status">
        {count > 1 ? t('teamExplorerSelectedCount', { count }) : ''}
      </p>
      {searching ? null : one ? (
        <>
          {elsewhere && <p className="team-explorer-selection-elsewhere">{elsewhere}</p>}
          {renderFile(one)}
        </>
      ) : (
        <DetailsSummary
          rows={described}
          folderName={folderName}
          folderCount={folderCount}
          elsewhere={elsewhere}
        >
          {described.length > 0 && <ChosenRows rows={described} client={client} />}
        </DetailsSummary>
      )}
      <div ref={setHost} className="team-explorer-pane-host" />
    </SidePanel>
  );
}
