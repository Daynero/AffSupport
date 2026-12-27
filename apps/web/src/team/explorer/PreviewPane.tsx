import { AudioLines, Clock, X } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { IconButton } from '../../components/ui/index';
import { useCallback, useEffect, useRef, useState } from 'react';
import { crossfadePart, leaveCopy } from '../../lib/auto-crossfade';
import { BeforeChange } from '../../lib/before-change';
import { knownBroken, markBroken } from './brokenPictures';
import type {
  LandingRenderPointer,
  RenderArtifactRef,
  TeamMaterialRow,
  ThumbnailSession
} from '@video-compressor/shared';
import type { TeamMaterialSummary } from '../../api/team';
import { useI18n } from '../../i18n';
import { KIND_REASON, PREVIEWABLE_KINDS, kindLabelKey, previewSummary } from './rowKinds';
import { KindIcon } from './KindIcon';
import { useExplorer } from './ExplorerProvider';
import { PaneCard } from './PaneCard';
import { useThumbnailSession, type ThumbnailSessionClient } from './useThumbnailSession';
import { PaneActions } from './PaneActions';
import { VideoTextActions } from '../library/VideoTextActions';
import { WorkStrip } from '../../translation/TranslationProgress';
import type { AgentQueueFileState } from './useAgentQueue';
import { useToasts } from '../../components/toast';
import { MaterialDetail } from '../materials/MaterialDetail';
import { OpenLinkMark } from '../materials/OpenLinkMark';
import { MaterialTags } from '../labels/MaterialTags';
import { useMaterialCompanions } from '../materials/useMaterialCompanions';
import type { FolderPickerClient } from '../catalog/FolderPicker';
import { EmptyState, FadeImage } from '../../components/ui/index';
import { useInsideSidePanel } from '../../components/ui/SidePanel';
import { MaterialNoteBlock } from '../materials/MaterialNote';
import { displayedSize } from '../../format';
import { MaterialCatalogFacts } from '../materials/MaterialCatalogFacts';
import { MaterialTasks } from '../materials/MaterialTasks';
import { useTeam } from '../TeamContext';
import { PaneRank } from './PaneRank';
import { carriesRank } from '../ranks/creativeRanks';
import { rememberPreviewPoster } from '../preview/previewPoster';
import { useAgentMode } from '../../lib/agent-mode';
import { isR2Space } from '../../api/space-storage';

/**
 * What the selected row looks like, before it is opened (011, FR-016): the
 * prepared thumbnail or poster at once, the landing screenshot when a render
 * exists, and the way into the full viewer. Nothing here waits on the provider.
 */
export interface PreviewPaneClient extends ThumbnailSessionClient {
  listLandingRenders?: (
    teamId: string,
    materialIds: string[],
    preset: string
  ) => Promise<LandingRenderPointer[]>;
  landingRenderImageUrl?: (artifact: RenderArtifactRef, segment: number) => string;
}

/**
 * What the card waits for before it is shown in place of the one before it: its picture, the
 * note and the tasks it is on — the three that arrive a moment after the name does.
 */
const CARD_NOT_READY =
  '.team-material-detail-visual [aria-busy="true"], .team-material-note-pending, .material-tasks[data-reading]';

export function PreviewPane({
  row,
  client,
  onOpen,
  onTranscribe,
  transcription,
  textRefresh = 0,
  onCreateTask,
  onDownload,
  onDownloadRestitched,
  onDelete,
  browseClient,
  onChanged,
  onClose,
  revision = 0
}: {
  /** The selected row, or null when nothing is selected. */
  row: TeamMaterialRow | null;
  client: PreviewPaneClient;
  /** Reads the folder tree for the move picker the shared actions own. */
  browseClient: FolderPickerClient;
  /** Something changed on the server; the shell reloads its page. */
  onChanged: () => void;
  onOpen?: (material: TeamMaterialSummary) => void;
  /** Start (re-)transcribing a video from its card. */
  /** `fresh` is a re-transcribe (012, T007): never reuse an identical transcript. */
  onTranscribe?: (row: TeamMaterialRow, options?: { fresh?: boolean }) => void;
  /** The video currently being transcribed and how far along, if any. */
  /**
   * This video's place in the transcription queue (2026-12-05): waiting, with its place in line,
   * or running, with its progress. While it has one, the pane offers no second «Transcribe».
   */
  transcription?: AgentQueueFileState | null;
  /** Grows when the queue finishes this video, so its text is read again. */
  textRefresh?: number;
  /** Create a task from this material (shown on a file's card). */
  onCreateTask?: (asset: { id: string; name: string }) => void;
  /** Save the original to this computer; absent when the member may not download. */
  onDownload?: (row: TeamMaterialRow) => void;
  /** Cut this video's stitching and save that instead; videos only. */
  onDownloadRestitched?: (row: TeamMaterialRow) => void;
  /** Whether this space has already looked inside the file, so the cut is seconds away. */
  restitchPrepared?: boolean;
  /** Share by link; absent when the member may not share. */
  onShare?: boolean;
  /** Move it to the space's bin; absent when the member may not delete. */
  onDelete?: (row: TeamMaterialRow) => void;
  /** The space's realtime revision; a video's catalog is read again when it moves (022). */
  revision?: number;
  /** Puts the card away — on a phone it is a sheet over the list, and needs a way down. */
  onClose?: () => void;
}) {
  const { t } = useI18n();
  const { push } = useToasts();
  const { teamId } = useExplorer();
  const { teams, ranksRevision = 0 } = useTeam();
  const isOwner = teams.find(team => team.id === teamId)?.role === 'owner';
  const canEditNote = teams.find(team => team.id === teamId)?.permissions.manage_metadata === true;
  const session = useThumbnailSession({ teamId, client, enabled: row !== null });
  const agentMode = useAgentMode();
  const sotyAway = agentMode !== 'ready' && agentMode !== 'pending';
  const onR2 = isR2Space(teamId);
  const [render, setRender] = useState<RenderArtifactRef | null>(null);
  // A new row (or a new version of the same one) deserves a fresh attempt — unless the same
  // picture has just failed on its tile, which it would again.
  const pictureKey = row ? `${row.id}:${row.driveVersion}` : '';
  const [brokenKey, setBrokenKey] = useState<string | null>(null);
  const broken = brokenKey === pictureKey || knownBroken(pictureKey);
  /** The picture that has decoded: until then the card before this one is still the one shown. */
  const [loadedImage, setLoadedImage] = useState<string | null>(null);
  /**
   * Whether the card has already shown another file. The first picture fades in over its
   * holder; one that replaces another arrives under the crossfade of the whole card.
   */
  const [first] = useState(row?.id);
  const [replaced, setReplaced] = useState(false);
  if (row && !replaced && row.id !== first) setReplaced(true);

  useEffect(() => {
    setRender(null);
    if (!row || row.kind !== 'landing' || row.landingRender?.state !== 'ready') return;
    if (!client.listLandingRenders) return;
    let active = true;
    void client
      .listLandingRenders(teamId, [row.id], 'default')
      .then(pointers => {
        if (!active) return;
        const pointer = pointers.find(item => item.materialId === row.id);
        setRender(pointer?.state === 'ready' && pointer.artifact ? pointer.artifact : null);
      })
      .catch(() => {
        if (active) setRender(null);
      });
    return () => {
      active = false;
    };
  }, [client, row, teamId]);

  // A cached thumbnail can go away — an evicted entry, an expired session —
  // and the tile already degrades to its kind glyph when that happens. The
  // pane showed the browser's torn-page icon instead, which reads as a broken
  // file rather than a missing preview.
  // One file is in focus here, so what lives beside it is worth two requests.
  // Read once, in the pane, and handed to both the card and the actions.
  const [madeRevision, setMadeRevision] = useState(0);
  const companions = useMaterialCompanions(
    {
      id: row?.id ?? '',
      teamId,
      kind: row?.kind === 'folder' ? 'folder' : 'file',
      category: row?.category ?? null
    },
    { enabled: Boolean(row), revision: revision + madeRevision }
  );

  // The card sees itself out (058). When it is taken away — the selection dropped, another
  // folder, a search — a copy of it slides off the way it came. Done here, as the element
  // leaves, it covers every way of losing the selection.
  const card = useRef<HTMLElement | null>(null);
  const leaving = useCallback((node: HTMLElement | null) => {
    card.current = node;
    if (!node) return;
    return () => {
      card.current = null;
      leaveCopy(node, 'is-leaving');
    };
  }, []);
  // In the side panel the panel itself is what leaves; the card is only its content.
  const inside = useInsideSidePanel();
  const stay = useCallback((node: HTMLElement | null) => {
    card.current = node;
  }, []);
  // Another file in a card that is already open (058): the picture went blank and came back,
  // and the note's row dropped out and returned, so the card flinched on every press. Now the
  // card as it was stays up until the next one has its picture, and dissolves into it — one
  // change, of the whole card. A copy already up (arrow keys held down) is left to finish.
  const swap = useCallback(
    () => crossfadePart(card.current, { keep: true, waitFor: CARD_NOT_READY }),
    []
  );

  if (!row) {
    return (
      <PaneCard className=" is-empty">
        {/* Nothing is chosen, which is not a failure and has no action: the
            pattern's smallest size, with the sentence and nothing else. */}
        <EmptyState size="sm" title={t('teamExplorerPreviewEmpty')} />
      </PaneCard>
    );
  }

  const image = broken ? null : visual(row, session, render, client);
  const reason = KIND_REASON[row.kind];
  // 077. A Drive video without a poster, opened where no Soty runs: the card says who makes
  // the picture, as its tile in the grid does, instead of blaming Google for not having one.
  const sotyMakesPoster =
    sotyAway && !onR2 && row.kind === 'video' && row.previewState === 'unavailable';

  const open =
    onOpen && PREVIEWABLE_KINDS.has(row.kind) ? () => onOpen(previewSummary(row)) : undefined;

  return (
    <PaneCard cardRef={inside ? stay : leaving}>
      <BeforeChange of={row.id} run={swap} />
      {onClose && <PaneClose onClose={onClose} />}
      <MaterialDetail
        name={row.name}
        className="team-explorer-pane-detail"
        onOpen={open}
        plays={row.kind === 'video' && Boolean(image)}
        facts={{
          kindLabel: t(kindLabelKey(row)),
          sizeBytes:
            row.kind === 'folder' || displayedSize(row.sizeBytes, row.mimeType) === null
              ? null
              : row.sizeBytes,
          modifiedAt: row.modifiedAt
        }}
        openLink={row.kind !== 'folder' && <OpenLinkMark teamId={teamId} id={row.id} worded />}
        companions={companions}
        catalogFacts={
          row.kind === 'folder' ? null : (
            <MaterialCatalogFacts
              key={`catalog:${row.id}`}
              teamId={teamId}
              material={{ id: row.id, name: row.name }}
            />
          )
        }
        inTasks={
          row.kind === 'folder' ? null : (
            // Its own per file: the last file's tasks stood here, with links, until the answer came.
            <MaterialTasks
              key={`tasks:${row.id}`}
              teamId={teamId}
              material={{ id: row.id, name: row.name }}
              revision={revision}
              adds={!inside}
            />
          )
        }
        preview={
          image ? (
            <FadeImage
              src={image}
              alt=""
              decoding="async"
              immediate={replaced}
              aria-busy={loadedImage !== image || undefined}
              onLoad={event => {
                setLoadedImage(image);
                if (row.kind === 'video') rememberPreviewPoster(row.id, event.currentTarget);
              }}
              onError={() => {
                markBroken(pictureKey);
                setBrokenKey(pictureKey);
              }}
            />
          ) : (
            <span className="team-explorer-tile-icon" aria-hidden="true">
              <KindIcon kind={row.kind} />
            </span>
          )
        }
        /*
         * Below the name and its facts, in the order the card is read (090, FR-036): what can be
         * done with the file, its tags, the note, and its league in one line. These ride in the
         * card's «notes» slot because that is the one that follows the facts directly.
         */
        notes={
          <>
            <PaneActions
              row={row}
              teamId={teamId}
              browseClient={browseClient}
              onChanged={onChanged}
              companions={companions}
              onCompanionsChanged={() => setMadeRevision(value => value + 1)}
              onOpen={open}
              onCreateTask={
                onCreateTask ? () => onCreateTask({ id: row.id, name: row.name }) : undefined
              }
              onDownload={onDownload ? () => onDownload(row) : undefined}
              onDownloadRestitched={
                onDownloadRestitched ? () => onDownloadRestitched(row) : undefined
              }
              onDelete={onDelete ? () => onDelete(row) : undefined}
              /* Not `transcribe` here (024, FR-093): the text section below
                 offers the original text, and a second "make text" icon above it was the same
                 press twice. */
            />
            <MaterialTags
              teamId={teamId}
              material={row}
              labels={row.labels}
              canEdit={teams.find(team => team.id === teamId)?.permissions.edit === true}
              limit={60}
              className="team-material-detail-tags"
            />
            {row.kind !== 'folder' && (
              <MaterialNoteBlock
                teamId={teamId}
                materialId={row.id}
                canEdit={canEditNote}
                revision={revision}
              />
            )}
            {carriesRank(row) && (
              <PaneRank
                key={row.id}
                teamId={teamId}
                materialId={row.id}
                isOwner={isOwner}
                ranksRevision={ranksRevision}
              />
            )}
            {reason && <p className="team-explorer-tile-reason">{t(reason)}</p>}
            {sotyMakesPoster ? (
              <p className="team-explorer-tile-reason">{t('teamExplorerPreviewBySoty')}</p>
            ) : (
              row.previewState === 'unavailable' &&
              row.previewReason && (
                <p className="team-explorer-tile-reason">
                  {t(`teamExplorerThumbnail_${row.previewReason}` as never)}
                </p>
              )
            )}
            {row.kind === 'landing' && row.landingRender && row.landingRender.state !== 'ready' && (
              <p className="team-explorer-tile-reason">
                {t(
                  row.landingRender.state === 'rendering'
                    ? 'teamExplorerRenderRendering'
                    : row.landingRender.state === 'failed'
                      ? 'teamExplorerRenderFailed'
                      : 'teamExplorerRenderNone'
                )}
              </p>
            )}
          </>
        }
      />
      {/*
       * The catalog block that used to stand here is gone (024): "Product
       * catalog" is in the action list, and the dialog it opens already
       * offers the one that exists as well as a new one, so the block was a
       * second vocabulary for something the registry names.
       *
       * The text block stays, and deliberately. It is the one surface that
       * displays the original transcript directly, with its view, copy and retry actions.
       * `copyText` stays unwired in `PaneActions` to avoid a duplicate shortcut.
       */}
      {row.category === 'video' && (
        <div className="team-explorer-pane-transcript">
          <p className="team-explorer-pane-transcript-title">{t('teamTranscriptSection')}</p>
          {transcription?.state === 'running' ? (
            <div className="team-explorer-pane-transcribing">
              <WorkStrip
                compact
                icon={<AudioLines size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                label={t('teamTranscriptInProgress')}
                percent={transcription.progress}
              />
            </div>
          ) : transcription?.state === 'queued' ? (
            // Waiting its turn: said where the button was, with no bar, because nothing moves yet.
            <div className="team-explorer-pane-transcribing">
              <div className="translation-progress is-compact" role="status">
                <div className="translation-progress-head">
                  <Clock size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  <span className="translation-progress-text">
                    {t('teamTranscriptQueued', { position: transcription.position })}
                  </span>
                </div>
              </div>
            </div>
          ) : (
            <VideoTextActions
              teamId={teamId}
              videoId={row.id}
              reloadKey={textRefresh}
              onTranscribe={onTranscribe ? () => onTranscribe(row) : undefined}
              onRetranscribe={onTranscribe ? () => onTranscribe(row, { fresh: true }) : undefined}
              videoName={row.name}
              onCopied={variant =>
                push({ tone: 'success', text: t('textTranslationCopied', { variant }) })
              }
              compact
            />
          )}
        </div>
      )}
    </PaneCard>
  );
}

/** The sheet's way down on a phone (070); beside a list it is not drawn — the list is there. */
export function PaneClose({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  // The side panel has a close button of its own.
  if (useInsideSidePanel()) return null;
  return (
    <IconButton
      className="team-explorer-pane-close"
      size="sm"
      variant="ghost"
      label={t('teamClose')}
      title=""
      onClick={onClose}
    >
      <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
    </IconButton>
  );
}

function visual(
  row: TeamMaterialRow,
  session: ThumbnailSession | null,
  render: RenderArtifactRef | null,
  client: PreviewPaneClient
): string | null {
  if (session && row.thumbnailReady && (row.kind === 'image' || row.kind === 'video')) {
    return client.thumbnailUrl(session, row.id);
  }
  if (render && client.landingRenderImageUrl) return client.landingRenderImageUrl(render, 0);
  return null;
}
