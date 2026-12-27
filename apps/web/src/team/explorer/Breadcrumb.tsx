import { useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, MoreHorizontal } from 'lucide-react';
import { useI18n } from '../../i18n';
import { useSpaceHistory } from '../../lib/navigation';
import { useExplorer } from './ExplorerProvider';
import { Button, DropdownMenu, IconButton } from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { dropZoneProps, ROOT_DROP } from './materialDrag';

/**
 * How deep a path is shown in full before the middle folds away.
 *
 * A path of four or more ran past the toolbar and was cut mid-word — "…айли /
 * OneMedi" beside the Search button, with no way to read where you were or to
 * step back to anywhere but the root. Two ancestors and the open folder is what
 * a person needs to see; the rest is one press away.
 */
const VISIBLE_TAIL = 2;

/** One step back and one forward among the places this tab visited in the space. */
export type FolderHistory = {
  canBack: boolean;
  canForward: boolean;
  back: () => void;
  forward: () => void;
};

/**
 * The explorer's Back and Forward are the browser's own (090, FR-013; 092, FR-005).
 *
 * The explorer kept a list of its own (011), so the two arrows and the browser's two buttons
 * walked different paths: after a browser Back the list cut its own "forward" off, and an arrow
 * press wrote an entry the browser then walked through again. Entering a folder is an entry in
 * the browser's history now, so there is one path. The arrows stop where a step would leave the
 * space — the reason the explorer had its own list in the first place.
 */
export function useFolderHistory(): FolderHistory {
  const { teamId } = useExplorer();
  const { canGoBack, canGoForward, goBack, goForward } = useSpaceHistory(teamId);
  return { canBack: canGoBack, canForward: canGoForward, back: goBack, forward: goForward };
}

/** The two arrows, as one group of the row's own plates (070, T012). */
export function FolderHistoryButtons({ history }: { history: FolderHistory }) {
  const { t } = useI18n();
  return (
    <div className="team-explorer-history" role="group" aria-label={t('teamExplorerHistoryLabel')}>
      {/* Obvious arrows carry no tooltip (docs/DESIGN.md, «Кнопки дій»); the name stays. */}
      <IconButton
        label={t('teamExplorerHistoryBack')}
        title=""
        disabled={!history.canBack}
        onClick={history.back}
      >
        <ChevronLeft size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
      <IconButton
        label={t('teamExplorerHistoryForward')}
        title=""
        disabled={!history.canForward}
        onClick={history.forward}
      >
        <ChevronRight size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
    </div>
  );
}

/**
 * Where you are (011): the root, the open folder's ancestors and the open folder, on one line.
 *
 * The steps are the inventory's ghost buttons (070, T012) — they were bare `<button>`s with
 * their own height, colour and focus ring, the only links in the toolbar that did not look
 * like its other controls. The folded middle is the inventory's menu, which brings the arrows,
 * typeahead and focus return its hand-written popover was re-deriving.
 */
export function Breadcrumb({
  before,
  onDropMaterials
}: {
  before?: ReactNode;
  /** Where dragged files go when let go on a crumb; absent where nothing may be moved. */
  onDropMaterials?: (target: string, materialIds: string[]) => void;
} = {}) {
  const { t } = useI18n();
  const { currentFolderId, pathTo, openFolder } = useExplorer();
  const path = pathTo(currentFolderId);
  const folded = path.length > VISIBLE_TAIL + 1 ? path.slice(0, path.length - VISIBLE_TAIL) : [];
  const shown = folded.length > 0 ? path.slice(path.length - VISIBLE_TAIL) : path;

  /*
   * The whole trail behind the open folder, for the strip too narrow to show
   * any of it. Below about 360px there is room for one name, and it has to be
   * the folder a person is standing in — so everything above it, the root
   * included, goes into one menu. CSS chooses which of the two renderings is
   * on; both are always in the document, so the way back never depends on a
   * width.
   */
  const ancestors = path.slice(0, path.length - 1);

  return (
    <div className="team-explorer-location">
      {before}
      <nav
        // A path deep enough to fold its middle gives up its ancestors sooner than a short one
        // (090, FR-038): see `.is-deep` in explorer.css.
        className={`team-explorer-breadcrumb${folded.length > 0 ? ' is-deep' : ''}`}
        aria-label={t('teamExplorerBreadcrumbLabel')}
      >
        <ol>
          {path.length > 0 && (
            <li className="team-explorer-breadcrumb-compact">
              <FoldedPath
                nodes={[
                  { id: 'root', driveFileId: '', name: t('teamExplorerRootLabel') },
                  ...ancestors
                ]}
                onOpen={driveFileId => openFolder(driveFileId === '' ? null : driveFileId)}
                label={t('teamExplorerBreadcrumbFolded', { count: ancestors.length + 1 })}
              />
              <Separator />
            </li>
          )}
          <li className="team-explorer-breadcrumb-step">
            {path.length === 0 ? (
              <span aria-current="page" className="team-explorer-crumb-here">
                {t('teamExplorerRootLabel')}
              </span>
            ) : (
              <Crumb
                name={t('teamExplorerRootLabel')}
                onOpen={() => openFolder(null)}
                dropTarget={ROOT_DROP}
                onDropMaterials={onDropMaterials}
              />
            )}
          </li>
          {folded.length > 0 && (
            <li className="team-explorer-breadcrumb-step">
              <Separator />
              <FoldedPath
                nodes={folded}
                onOpen={driveFileId => openFolder(driveFileId)}
                label={t('teamExplorerBreadcrumbFolded', { count: folded.length })}
              />
            </li>
          )}
          {shown.map((node, index) => (
            <li
              key={node.id}
              className={index === shown.length - 1 ? '' : 'team-explorer-breadcrumb-step'}
            >
              <Separator
                className={index === shown.length - 1 ? 'team-explorer-breadcrumb-step' : ''}
              />
              {index === shown.length - 1 ? (
                /* The open folder, cut with an ellipsis when it must be: the whole name is
                   its tooltip and what a screen reader hears (spec, Edge Cases). */
                <span aria-current="page" className="team-explorer-crumb-here" title={node.name}>
                  {node.name}
                </span>
              ) : (
                <Crumb
                  name={node.name}
                  onOpen={() => openFolder(node.driveFileId)}
                  dropTarget={node.driveFileId}
                  onDropMaterials={onDropMaterials}
                />
              )}
            </li>
          ))}
        </ol>
      </nav>
    </div>
  );
}

function Crumb({
  name,
  onOpen,
  dropTarget,
  onDropMaterials
}: {
  name: string;
  onOpen: () => void;
  dropTarget?: string;
  onDropMaterials?: (target: string, materialIds: string[]) => void;
}) {
  const [over, setOver] = useState(false);
  const zone = dropZoneProps({
    target: dropTarget ?? ROOT_DROP,
    onDropMaterials: dropTarget === undefined ? undefined : onDropMaterials,
    active: over,
    setActive: setOver
  });
  // The drop handlers sit on a wrapper: the button's own press handling does not pass them on.
  return (
    <span
      {...zone}
      className={`team-explorer-crumb-drop${zone.className ? ` ${zone.className}` : ''}`}
    >
      <Button
        variant="ghost"
        size="sm"
        className="team-explorer-crumb"
        /* A name cut by the ellipsis is still readable on hover. */
        title={name}
        onClick={onOpen}
      >
        {name}
      </Button>
    </span>
  );
}

function Separator({ className = '' }: { className?: string }) {
  return (
    <span className={`team-explorer-breadcrumb-separator ${className}`.trim()} aria-hidden="true">
      /
    </span>
  );
}

/** The ancestors the row has no space for, still one press away. */
function FoldedPath({
  nodes,
  onOpen,
  label
}: {
  nodes: { id: string; driveFileId: string; name: string }[];
  onOpen: (driveFileId: string) => void;
  label: string;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement | null>(null);
  return (
    <div className="team-explorer-breadcrumb-folded">
      <IconButton
        ref={button}
        size="sm"
        label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(value => !value)}
      >
        <MoreHorizontal size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
      <DropdownMenu
        open={open}
        onClose={() => setOpen(false)}
        anchor={button}
        placement="bottom-start"
        label={label}
        items={nodes.map(node => ({
          id: node.id,
          label: node.name,
          onSelect: () => onOpen(node.driveFileId)
        }))}
      />
    </div>
  );
}
