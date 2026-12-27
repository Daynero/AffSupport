import { useCallback, useState } from 'react';
import type { TeamMaterialRow, TeamMaterialRowKind } from '@video-compressor/shared';
import { FadeImage } from '../../components/ui/index';
import { useExplorer } from './ExplorerProvider';
import { KindIcon } from './KindIcon';
import { PaneChosen } from './PaneChosen';
import { RowThumbnail } from './RowThumbnail';
import { useThumbnailSession, type ThumbnailSessionClient } from './useThumbnailSession';

/** The files chosen in the folders, with the pictures the list draws them with. */
export function ChosenRows({
  rows,
  client
}: {
  rows: readonly TeamMaterialRow[];
  client: ThumbnailSessionClient;
}) {
  const { teamId, toggleSelected } = useExplorer();
  const session = useThumbnailSession({ teamId, client });
  const picture = useCallback(
    (row: TeamMaterialRow) => <RowThumbnail row={row} client={client} session={session} />,
    [client, session]
  );
  return <PaneChosen items={rows} picture={picture} onRemove={toggleSelected} />;
}

/** A found file's picture at the size of a line; its kind where there is none. */
export function ResultPicture({ url, kind }: { url: string | null; kind: TeamMaterialRowKind }) {
  const [broken, setBroken] = useState<string | null>(null);
  const shown = url !== null && url !== broken;
  return (
    <span className={`team-explorer-row-thumb${shown ? '' : ' is-icon'}`} aria-hidden="true">
      {shown ? (
        <FadeImage
          src={url}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setBroken(url)}
        />
      ) : (
        <KindIcon kind={kind} />
      )}
    </span>
  );
}
