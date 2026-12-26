import { SPACE_MUTATION_BATCH } from '@video-compressor/shared';
import { X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { spaceStorageApi } from '../../api/space-storage';
import { teamApi } from '../../api/team';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Alert, Button, Collapse, IconButton } from '../../components/ui/index';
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

/** A line over the space. While it closes it keeps its words. */
function Row({
  color,
  said,
  action
}: {
  color: 'info' | 'warning';
  said: string | null;
  action: ReactNode;
}) {
  const last = useRef(said);
  if (said) last.current = said;
  return (
    <Collapse open={said !== null}>
      <div className="sf-aside">
        {last.current && (
          <Alert color={color} action={action}>
            {last.current}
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
  const { t, files, one } = words;
  const { ready, send, failedToAct, folder, press, ...view } = useFolder({ ...rest, heard });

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

  const mine = (of: { team: string; person: string }) =>
    of.team === team.id && of.person === person;
  // Files that never went up and stayed on this Mac: the line stands until they are sorted.
  const aside = heard?.board.aside.find(mine)?.files ?? 0;

  /* Somebody else signed in, and the folder left: the person did nothing for it. */
  const gone = heard?.board.gone.find(mine) ?? null;
  const [read, setRead] = useState(false);
  useEffect(() => {
    if (!gone) setRead(false);
  }, [gone]);
  const closeGone = async () => {
    setRead(true);
    if (await send({ action: 'close-gone' })) setRead(false);
  };

  return (
    <>
      <Row
        color="info"
        said={
          gone && !read && view.view === 'off'
            ? [t('teamSpaceFolderOther'), gone.safe && t('teamSpaceFolderOtherSafe')]
                .filter(Boolean)
                .join(' ')
            : null
        }
        action={
          <>
            {allowed && (
              <Button size="sm" variant="outline" color="neutral" onClick={press}>
                {t('teamSpaceFolderOpen')}
              </Button>
            )}
            <IconButton label={t('teamClose')} size="sm" onClick={() => void closeGone()}>
              <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden />
            </IconButton>
          </>
        }
      />
      <Row
        color="warning"
        said={
          aside
            ? t(one(aside) ? 'teamSpaceFolderAsideOne' : 'teamSpaceFolderAsideMany', {
                files: files(aside)
              })
            : null
        }
        action={
          <Button
            size="sm"
            variant="outline"
            color="neutral"
            onClick={() => void send({ action: 'show-aside' })}
          >
            {t('teamSpaceFolderAsideShow')}
          </Button>
        }
      />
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
