import { useState, type ReactNode } from 'react';
import type { MaterialCategory, TeamMaterialRowKind } from '@video-compressor/shared';
import { FadeImage } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { displayedSize } from '../../format';
import { useTeam } from '../TeamContext';
import { KindIcon } from '../explorer/KindIcon';
import { OpenLinkMark } from './OpenLinkMark';
import { MaterialTags } from '../labels/MaterialTags';
import { KIND_LABEL } from '../explorer/rowKinds';
import { PaneNote } from '../explorer/PaneNote';
import { PaneRank } from '../explorer/PaneRank';
import { usePanePlayer } from '../explorer/usePanePlayer';
import { MaterialRank } from '../ranks/MaterialRank';
import { carriesRank } from '../ranks/creativeRanks';
import type { MaterialCompanions } from './actions';
import { MaterialCatalogFacts } from './MaterialCatalogFacts';
import { MaterialDetail } from './MaterialDetail';
import { MaterialNoteBlock } from './MaterialNote';
import { MaterialTasks } from './MaterialTasks';
import { useInsideSidePanel } from '../../components/ui/SidePanel';
import { useMaterialCompanions } from './useMaterialCompanions';

/** The card has the room the lists do not: every tag, on as many lines as they take. */
const DETAIL_TAGS = 60;

/**
 * What any surface knows about a file it did not get from a folder listing (070, US3): a
 * search result, a task's attachment, a catalog in the updater. Deliberately no provider id,
 * no Drive version and no "thumbnail is ready" flag — a surface that does not have them must
 * not be made to invent them, and the card needs none of them.
 */
export interface DetailMaterial {
  id: string;
  teamId: string;
  name: string;
  kind: TeamMaterialRowKind;
  category: MaterialCategory | null;
  mimeType?: string | null;
  sizeBytes?: number | null;
  modifiedAt?: string | null;
  /** Tag ids, where the surface was told them; read from the links where it was not. */
  labels?: readonly string[];
}

/**
 * The one details card (024 US5, 070 T023/T025), wired: the facts, the rank, the catalog facts,
 * the tasks the file is on, its note and what lives beside it — read here, once, for the file in
 * focus. The explorer's own pane draws the same `MaterialDetail` from a folder row; every other
 * door to a file (a search result, a task's attachment, the updater's row) comes through here,
 * so "is this the right file?" is answered the same way however you arrived.
 *
 * The picture is the host's (how it is fetched genuinely differs); without one it is the kind's
 * glyph. The actions are the host's too, handed the companions so a video whose catalog exists
 * offers that catalog rather than a second one.
 */
export function MaterialDetailCard({
  material,
  folderName,
  picture,
  notes,
  revision = 0,
  className,
  onOpen,
  transcript,
  actions
}: {
  material: DetailMaterial;
  /** Where it lives, as a person would say it. */
  folderName?: string | null;
  /** A picture the host could fetch; the card falls back to the glyph when it fails. */
  picture?: string | null;
  notes?: ReactNode;
  revision?: number;
  className?: string;
  /** Opens the file from its picture. */
  onOpen?: () => void;
  /** The video's text as a line of its own, for a surface that has one. */
  transcript?: (companions: MaterialCompanions | undefined) => ReactNode;
  actions?: (companions: MaterialCompanions | undefined, refresh: () => void) => ReactNode;
}) {
  const inside = useInsideSidePanel();
  const { t } = useI18n();
  const { teams, ranksRevision = 0 } = useTeam();
  const space = teams.find(team => team.id === material.teamId);
  const isFolder = material.kind === 'folder';
  const [made, setMade] = useState(0);
  const companions = useMaterialCompanions(
    {
      id: material.id,
      teamId: material.teamId,
      kind: isFolder ? 'folder' : 'file',
      category: material.category
    },
    { revision: revision + made }
  );
  const [brokenPicture, setBrokenPicture] = useState<string | null>(null);
  const shownPicture = picture && picture !== brokenPicture ? picture : null;
  const size =
    isFolder || material.sizeBytes === null || material.sizeBytes === undefined
      ? null
      : displayedSize(material.sizeBytes, material.mimeType ?? null) === null
        ? null
        : material.sizeBytes;

  const canEditNote = space?.permissions.manage_metadata === true;
  const shown = shownPicture ? (
    <FadeImage
      src={shownPicture}
      alt=""
      decoding="async"
      onError={() => setBrokenPicture(shownPicture)}
    />
  ) : (
    <span className="team-explorer-tile-icon" aria-hidden="true">
      <KindIcon kind={material.kind} />
    </span>
  );
  const player = usePanePlayer({
    teamId: material.teamId,
    materialId: material.kind === 'video' && onOpen ? material.id : null,
    enabled: inside,
    picture: shown,
    onOpen
  });

  return (
    <MaterialDetail
      name={material.name}
      className={className}
      onOpen={player.onOpen}
      onPlay={player.onPlay}
      player={player.player}
      plays={material.kind === 'video' && Boolean(shownPicture)}
      facts={{
        kindLabel: t(KIND_LABEL[material.kind]),
        sizeBytes: size,
        modifiedAt: material.modifiedAt ?? null,
        folderName: folderName ?? null
      }}
      openLink={!isFolder && <OpenLinkMark teamId={material.teamId} id={material.id} worded />}
      companions={companions && transcript ? { ...companions, transcript: null } : companions}
      tags={
        <MaterialTags
          teamId={material.teamId}
          material={{ id: material.id, name: material.name }}
          labels={material.labels}
          /* In the panel «Tags» is among what can be done; here only the tags there are. */
          canEdit={!inside && space?.permissions.edit === true}
          limit={DETAIL_TAGS}
          className="team-material-detail-tags"
        />
      }
      rank={
        !inside && carriesRank(material) ? (
          <MaterialRank
            key={material.id}
            teamId={material.teamId}
            materialId={material.id}
            isOwner={space?.role === 'owner'}
            ranksRevision={ranksRevision}
          />
        ) : null
      }
      catalogFacts={
        isFolder ? null : (
          <MaterialCatalogFacts
            teamId={material.teamId}
            material={{ id: material.id, name: material.name }}
          />
        )
      }
      inTasks={
        isFolder ? null : (
          <MaterialTasks
            teamId={material.teamId}
            material={{ id: material.id, name: material.name }}
            revision={revision}
            adds={!inside}
          />
        )
      }
      note={
        inside ? (
          <div className="team-explorer-pane-folds">
            {!isFolder && (
              <PaneNote
                teamId={material.teamId}
                materialId={material.id}
                canEdit={canEditNote}
                revision={revision}
              />
            )}
            {carriesRank(material) && (
              <PaneRank
                teamId={material.teamId}
                materialId={material.id}
                isOwner={space?.role === 'owner'}
                ranksRevision={ranksRevision}
              />
            )}
            {transcript?.(companions)}
          </div>
        ) : isFolder ? null : (
          <MaterialNoteBlock
            teamId={material.teamId}
            materialId={material.id}
            canEdit={canEditNote}
            revision={revision}
          />
        )
      }
      preview={shown}
      notes={notes}
      actions={actions?.(companions, () => setMade(value => value + 1))}
    />
  );
}
