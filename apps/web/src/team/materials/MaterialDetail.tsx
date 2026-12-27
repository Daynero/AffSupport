import { useCallback, useLayoutEffect, useRef, type ReactNode } from 'react';
import { ClipboardList, FileText, FolderOpen, Maximize2, Play } from 'lucide-react';
import { Button, IconButton } from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useI18n, type TranslationKey } from '../../i18n';
import { formatStorage } from '../../format';
import { BeforeChange } from '../../lib/before-change';
import { moveFromPlaces, rememberPlaces } from '../../lib/layout-move';
import type { MaterialCompanions } from './actions';

/**
 * One file, one card, wherever you meet it (024, US5).
 *
 * A file looked like a different object on every screen. The explorer's detail
 * pane showed a preview, a name, a kind, a size and a modified date. A search
 * result showed a path and a set of tags and no preview at all. A task
 * attachment showed a thumbnail and six icons. The updater's row showed a
 * folder name and a product count. Four descriptions of the same thing, none
 * of them a superset of any other, so "is this the right file?" was answered
 * differently depending on how you had arrived.
 *
 * This is the description. The preview is supplied by the host, because how a
 * thumbnail is fetched genuinely differs — the explorer holds a session and a
 * set of render pointers, a task holds its own preview client — but everything
 * a reader is being asked to recognise the file *by* is here, in one order.
 */

export interface MaterialDetailFacts {
  /** What the product calls this kind of file. */
  kindLabel: string;
  sizeBytes?: number | null;
  modifiedAt?: string | null;
  /** Where it lives, as a name a person would recognise. */
  folderName?: string | null;
}

export function MaterialDetail({
  name,
  facts,
  openLink,
  preview,
  onOpen,
  onPlay,
  player,
  plays = false,
  notes,
  note,
  inTasks,
  catalogFacts,
  rank,
  companions,
  tags,
  actions,
  className
}: {
  name: string;
  facts: MaterialDetailFacts;
  /** The mark of a file whose public link is open; on the kind's line, so nothing moves for it. */
  openLink?: ReactNode;
  /** The thumbnail, the kind glyph, or whatever the host can render. */
  preview: ReactNode;
  /** Opens the file itself: a press on its picture does. */
  onOpen?: () => void;
  /** Plays it in the place of its picture; opening it is then a button beside. */
  onPlay?: () => void;
  /** What plays, once it does. */
  player?: ReactNode;
  /** The picture is a frame of something that plays. */
  plays?: boolean;
  /** Why the preview is not what it should be, in the host's own words. */
  notes?: ReactNode;
  /** The note a person left on the file (024), read and edited in place. */
  note?: ReactNode;
  /** What a catalog sheet is: its video, its products, its last update (024, US23). */
  catalogFacts?: ReactNode;
  /** 059 — a video's honey league, its launches and, for the owner, the way down. */
  rank?: ReactNode;
  /** The tasks the file is on, and the way onto one more (024). */
  inTasks?: ReactNode;
  companions?: MaterialCompanions;
  /** Its tags (081), and the way to put one on where the reader may. */
  tags?: ReactNode;
  /** The material's action surface, from the one registry. */
  actions?: ReactNode;
  className?: string;
}) {
  const { t, language } = useI18n();
  const rows: Array<[TranslationKey, ReactNode]> = [];
  rows.push([
    'teamExplorerPaneKind',
    openLink ? (
      <>
        {facts.kindLabel}
        {openLink}
      </>
    ) : (
      facts.kindLabel
    )
  ]);
  if (typeof facts.sizeBytes === 'number') {
    rows.push(['teamExplorerPaneSize', formatStorage(facts.sizeBytes, language)]);
  }
  if (facts.modifiedAt) {
    rows.push([
      'teamExplorerPaneModified',
      // A day and a minute, in the reader's language — not the machine's
      // locale and not the second (024, benchmarked on Drive's details panel).
      new Date(facts.modifiedAt).toLocaleString(language === 'uk' ? 'uk-UA' : 'en-GB', {
        dateStyle: 'medium',
        timeStyle: 'short'
      })
    ]);
  }
  if (facts.folderName) rows.push(['teamExplorerPaneFolder', facts.folderName]);

  const catalog = companions?.productCatalog;
  const transcript = companions?.transcript;

  // The player is taller than the picture: what is under it slides down to make the room.
  const root = useRef<HTMLDivElement>(null);
  const playing = Boolean(player);
  const remember = useCallback(() => rememberPlaces(root.current, ':scope > *'), []);
  useLayoutEffect(() => {
    moveFromPlaces(root.current);
  }, [playing]);
  const press = onPlay ?? onOpen;

  return (
    <div ref={root} className={['team-material-detail', className].filter(Boolean).join(' ')}>
      <BeforeChange of={playing} run={remember} />
      <div className={`team-material-detail-visual${playing ? ' is-playing' : ''}`}>
        {player ?? preview}
        {press && !playing && (
          <Button
            variant="ghost"
            className="team-material-detail-open"
            aria-label={t(onPlay ? 'teamExplorerPlayNamed' : 'teamExplorerOpenNamed', { name })}
            onClick={press}
          >
            {plays && (
              <span className="team-explorer-tile-play" aria-hidden="true">
                <Play size={16} fill="currentColor" />
              </span>
            )}
          </Button>
        )}
        {onPlay && onOpen && (
          <IconButton
            size="sm"
            variant="secondary"
            className="team-material-detail-fullscreen"
            label={t('teamExplorerFullscreen')}
            onClick={onOpen}
          >
            <Maximize2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
        )}
      </div>
      <h3 className="team-material-detail-name" title={name}>
        {name}
      </h3>
      {tags}
      <dl className="team-material-detail-facts">
        {rows.map(([key, value]) => (
          <div key={key}>
            <dt>{t(key)}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {rank}
      {note}
      {notes}
      {/*
       * What lives beside it. Said here rather than left to be discovered:
       * a video whose catalog already exists should not be offering to make a
       * second one, and the text somebody paid to have made should not be
       * three screens away from the video it belongs to.
       */}
      {(catalog || transcript) && (
        <ul className="team-material-detail-companions">
          {catalog && (
            <li>
              <ClipboardList size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              {(catalog.count ?? 1) > 1
                ? t('materialCompanionCatalogVariations', { count: catalog.count ?? 1 })
                : catalog.productCount === null
                  ? t('materialCompanionCatalog')
                  : t('materialCompanionCatalogCount', { count: catalog.productCount })}
            </li>
          )}
          {transcript && (
            <li>
              <FileText size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              {t(transcript.ready ? 'materialCompanionText' : 'materialCompanionTextPending')}
            </li>
          )}
          {companions?.restitchedPreparedFor && (
            <li>
              <FolderOpen size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              {t('materialCompanionRestitched')}
            </li>
          )}
        </ul>
      )}
      {catalogFacts}
      {inTasks}
      {actions}
    </div>
  );
}
