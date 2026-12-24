import { SPACE_MUTATION_BATCH, type SpaceFolderAside } from '@video-compressor/shared';
import { useRef, useState } from 'react';
import { spaceStorageApi } from '../../api/space-storage';
import { teamApi } from '../../api/team';
import { Alert, Button, Collapse } from '../../components/ui/index';
import { openNativeAppUpdate } from '../../updates/openNativeAppUpdate';
import type { CatalogReinsertTarget } from '../catalog-updater/reinsert/CatalogReinsertWindow';
import { LazyCatalogReinsertWindow } from '../catalog-updater/reinsert/LazyCatalogReinsertWindow';
import { buildTeamRoute, catalogManagerRoute } from '../routes';
import { eventKey, folderEvents, type EventAct, type FolderEvent } from './events';
import { useFolderBoard, type HeardBoard } from './program';
import { SpaceFolderDialog } from './SpaceFolderDialog';
import { actKey } from './SpaceFolderRows';
import { useFolder } from './useFolder';
import type { SpaceFolderLayerProps } from './useSpaceFolderEntry';
import { useFolderWords } from './words';
import './space-folder.lazy.css';

/** Files that never went up and stayed on this Mac: a line over the space until they are sorted. */
function AsideRow({ aside, onShow }: { aside: SpaceFolderAside | null; onShow: () => void }) {
  const { t, files, one } = useFolderWords();
  const last = useRef(aside);
  if (aside) last.current = aside;
  const count = last.current?.files ?? 0;
  return (
    <Collapse open={aside !== null}>
      <div className="sf-aside">
        {count > 0 && (
          <Alert
            color="warning"
            action={
              <Button size="sm" variant="outline" color="neutral" onClick={onShow}>
                {t('teamSpaceFolderAsideShow')}
              </Button>
            }
          >
            {t(one(count) ? 'teamSpaceFolderAsideOne' : 'teamSpaceFolderAsideMany', {
              files: files(count)
            })}
          </Alert>
        )}
      </div>
    </Collapse>
  );
}

interface Swapping {
  event: FolderEvent;
  targets: CatalogReinsertTarget[];
  names: ReadonlyMap<string, string>;
}

function Folder({
  heard,
  allowed,
  mayFree,
  onSpaceStorage,
  onGo,
  ...rest
}: SpaceFolderLayerProps & { heard: HeardBoard | null }) {
  const { team, person, open, onOpenChange } = rest;
  const words = useFolderWords();
  const { ready, send, failedToAct, folder, ...view } = useFolder({ ...rest, heard });

  /* What has happened: a row put away goes at once, and comes back if the program did not take it. */
  const [away, setAway] = useState<ReadonlySet<string>>(new Set());
  const events = folderEvents(folder?.notices ?? [], words).filter(
    event => !away.has(eventKey(event))
  );
  const dismiss = async (event: FolderEvent) => {
    const key = eventKey(event);
    const { kind, number, entries } = event.notice;
    setAway(before => new Set(before).add(key));
    const items =
      entries.length === event.entries.length
        ? [undefined]
        : event.entries.map(entry => entry.item);
    for (const item of items) {
      const code = await send({ action: 'dismiss', kind, number, ...(item ? { item } : {}) });
      if (!code || code === 'SPACE_FOLDER_NOT_FOUND') continue;
      setAway(before => new Set([...before].filter(other => other !== key)));
      return;
    }
  };

  const [working, setWorking] = useState<string | null>(null);
  const [swapping, setSwapping] = useState<Swapping | null>(null);
  const swapped = useRef(new Set<string>());
  const manager = buildTeamRoute({ spaceId: team.id, query: { updater: true } });

  const act = async (event: FolderEvent, how: EventAct) => {
    // Of several files the first is shown: the others were thrown away with it.
    const [entry] = event.entries;
    if (how === 'show') {
      await send({ action: 'show', item: entry.newItem ?? entry.item });
      return;
    }
    if (how === 'restore') {
      const ids = event.entries.map(({ item }) => item);
      for (let at = 0; at < ids.length; at += SPACE_MUTATION_BATCH)
        await spaceStorageApi.mutate({
          teamId: team.id,
          action: 'restore',
          materialIds: ids.slice(at, at + SPACE_MUTATION_BATCH)
        });
      await dismiss(event);
      return;
    }
    if (entry.reason === 'catalog') {
      onGo(catalogManagerRoute(team.id, entry.item));
      return;
    }
    const catalogs = (await teamApi.listTeamProductCatalogs(team.id)).filter(
      ({ videoId }) => videoId === entry.item
    );
    // Another person has seen to it, or the catalogue has gone: the manager tells the rest.
    if (!catalogs.length || how === 'catalog' || !entry.newItem) {
      onGo(catalogs.length ? catalogManagerRoute(team.id, catalogs[0].catalogId) : manager);
      return;
    }
    const replacement = { materialId: entry.newItem, name: entry.newName ?? entry.name };
    swapped.current = new Set();
    setSwapping({
      event,
      targets: catalogs.map(({ catalogId, videoId, videoName }) => ({
        catalogId,
        videoId,
        videoName,
        replacement
      })),
      names: new Map(catalogs.map(({ catalogId, name }) => [catalogId, name]))
    });
  };
  const onEvent = async (event: FolderEvent, how: EventAct) => {
    if (working) return;
    setWorking(actKey(event, how));
    try {
      await act(event, how);
    } catch {
      failedToAct();
    } finally {
      setWorking(null);
    }
  };

  const aside =
    heard?.board.aside.find(
      ({ files, ...of }) => files > 0 && of.team === team.id && of.person === person
    ) ?? null;

  return (
    <>
      <AsideRow aside={aside} onShow={() => void send({ action: 'show-aside' })} />
      <SpaceFolderDialog
        {...view}
        open={open && allowed && ready}
        onClose={() => onOpenChange(false)}
        space={team.name}
        folder={folder}
        events={events}
        working={working}
        onEvent={(event, how) => void onEvent(event, how)}
        onEventClose={event => void dismiss(event)}
        onUpdate={openNativeAppUpdate}
        mayFree={mayFree}
        onSpaceStorage={onSpaceStorage}
      />
      {swapping && allowed && (
        <LazyCatalogReinsertWindow
          teamId={team.id}
          targets={swapping.targets}
          catalogName={id => swapping.names.get(id)}
          onClose={() => setSwapping(null)}
          onChanged={({ catalogId, state }) => {
            const { event, targets } = swapping;
            if (state === 'returned') swapped.current.delete(catalogId);
            else swapped.current.add(catalogId);
            if (swapped.current.size === targets.length) void dismiss(event);
          }}
        />
      )}
    </>
  );
}

/**
 * «Відкрити як папку», the part that comes after the space is on the screen: it listens to the
 * program on this Mac, draws the window and does what is asked in it.
 */
export function SpaceFolderLayer(props: SpaceFolderLayerProps) {
  const heard = useFolderBoard();
  // Another space or another person is another folder: nothing of the last one stays.
  return <Folder key={`${props.person}:${props.team.id}`} {...props} heard={heard} />;
}
