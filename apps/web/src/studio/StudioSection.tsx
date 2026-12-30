import {
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode
} from 'react';
import { projectServer } from '../api/studio-projects';
import { useToasts } from '../components/toast';
import { useNotFoundNotice } from '../team/notFoundNotice';
import { EmptyState, RouteSkeleton } from '../components/ui/index';
import { useI18n } from '../i18n';
import { navigateTo } from '../lib/navigation';
import { privateCacheActor, registerPrivateCache } from '../team/private-cache-scope';
import { LANDING_TOOL } from '../team/routes';
import { useTeam } from '../team/TeamContext';
import { briefOf, useCreateTaskForThing } from '../team/tasks/useCreateTaskForThing';
import { useStudioWork } from './activity';
import { useStitchesAsked } from './stitch/asks';
import { studioDevice } from './device';
import { studioAttempt } from './diagnostics';
import { createTeamMedia } from './media/teamLibrary';
import type { SpaceMedia } from './montage/types';
import { freeProjectName, projectStore, readyShelf } from './project/store';
import { SyncedProjects } from './project/sync';
import type { ProjectStore, StudioProjectSummary } from './project/types';
import { renameProject } from './project/useProject';
import { studioAvailable } from './availability';
import { useRecentLandings, type LandingCard } from './landings';
import { forgetKeptMovies } from '../inserts/kept';
import { takeStudioSeed } from './seed';
import { StudioHome, type PanelPress, type VideoViewer } from './StudioHome';
import { ProjectGone } from './useProjectBatch';
import type { StudioTool } from './tools';

/** The landing editor as the shell hands it over: lazy, and absent from a build without it. */
export type LandingEditorSlot = ComponentType<{
  teamId: string;
  project: string | null;
  onOpen: (id: string) => void;
  onLeave: (to: 'home' | 'start') => void;
}>;

/** A person who has no montages here has none of their tools either. */
const NO_TOOLS: readonly StudioTool[] = [];

/**
 * The studio, a tab of a space: its home (the person's projects) or one project open over the
 * whole window. A project stays mounted while it is out of sight if it is the open one (a trip
 * to another tab keeps what was set up) or while something is running in it (closing it does
 * not stop an export), and is let go otherwise.
 *
 * The tools come from the shell (studio/tools.ts, read there), so the list of what the studio
 * has, and the code that loads each tool, are not a chunk of their own. So does the viewer of a
 * finished video: it is the space's, and is there already.
 */
export function StudioSection({
  teamId,
  tools,
  Viewer,
  tool,
  project,
  shelf = null,
  seed = null,
  shown,
  routeFor,
  Landing = null
}: {
  teamId: string;
  tools: readonly StudioTool[];
  Viewer: VideoViewer;
  Landing?: LandingEditorSlot | null;
  /** The open project's tool and id from the address; null shows the home. */
  tool: string | null;
  project: string | null;
  /** A video waiting for the tool in the address (studio/seed.ts): the project is made from it. */
  seed?: string | null;
  /** The home's shelf from the address: the finished videos, or the montages for null. */
  shelf?: 'ready' | null;
  /** The studio is the tab on screen. */
  shown: boolean;
  /** The studio's address: a project of a tool, or the home for null. */
  routeFor: (tool: string | null, project?: string | null, shelf?: 'ready' | null) => string;
}) {
  const { t } = useI18n();
  const { teams } = useTeam();
  const owner = privateCacheActor();
  const scope = JSON.stringify([owner, teamId]);
  // Montages are the space's. They read and write it through Soty storage and run tools,
  // so a space on other storage, or one where this person may not run tools, has none. The
  // landing editor asks neither: it is there for everyone in every space.
  const montages = teams.some(
    entry => entry.id === teamId && studioAvailable(entry.storageBackend, entry.permissions)
  );

  // A montage's own address is answered the same way as ever where there are none.
  if (!montages && (!Landing || (tool && tool !== LANDING_TOOL))) {
    const r2 = teams.find(entry => entry.id === teamId)?.storageBackend === 'r2';
    return (
      <section className="team-panel flex min-w-0 flex-col gap-4" aria-label={t('studioTitle')}>
        <EmptyState
          title={t('studioUnavailable')}
          description={t(r2 ? 'studioNoRight' : 'studioOtherStorage')}
        />
      </section>
    );
  }
  return (
    <Studio
      key={`${scope}|${montages}`}
      teamId={teamId}
      owner={owner}
      scope={scope}
      tools={montages ? tools : NO_TOOLS}
      Landing={Landing}
      Viewer={Viewer}
      tool={tool}
      project={project}
      shelf={shelf}
      seed={seed}
      shown={shown}
      routeFor={routeFor}
    />
  );
}

interface Mounted {
  tool: StudioTool;
  project: string;
}

function Studio({
  teamId,
  owner,
  scope,
  tools,
  Viewer,
  tool,
  project,
  shelf,
  seed,
  shown,
  routeFor,
  Landing
}: {
  teamId: string;
  Landing: LandingEditorSlot | null;
  /** Whose projects these are; null while nobody is signed in. */
  owner: string | null;
  scope: string;
  tools: readonly StudioTool[];
  Viewer: VideoViewer;
  tool: string | null;
  project: string | null;
  shelf: 'ready' | null;
  seed: string | null;
  shown: boolean;
  routeFor: (tool: string | null, project?: string | null, shelf?: 'ready' | null) => string;
}) {
  const { t } = useI18n();
  const { push } = useToasts();
  const beside = useRef<(project: StudioProjectSummary) => void>(() => undefined);
  beside.current = made =>
    push({
      tone: 'info',
      text: t('studioBeside', { name: made.name }),
      action: { label: t('openFile'), run: () => navigateTo(routeFor(made.tool, made.id)) }
    });

  // This browser's projects, kept level with the ones on the server.
  const synced = useMemo(() => {
    if (!owner || tools === NO_TOOLS) return null;
    const device = studioDevice();
    return new SyncedProjects(scope, {
      server: projectServer(owner, teamId, device),
      device,
      merge: async (id, was, ours, theirs) =>
        (await tools.find(entry => entry.id === id)?.merge?.(was, ours, theirs)) ?? null,
      onBeside: made => beside.current(made)
    });
  }, [owner, scope, teamId, tools]);
  useEffect(() => synced?.watch(), [synced]);
  const store = useMemo<ProjectStore>(() => synced ?? projectStore(scope), [synced, scope]);
  const work = useStudioWork(teamId);

  // One library of the space's files for every project, made when the studio is first drawn.
  const [media, setMedia] = useState<SpaceMedia | null>(null);
  useEffect(() => {
    const made = createTeamMedia(teamId);
    setMedia(made);
    return () => made.dispose();
  }, [teamId]);

  // A video that came with the address (the Explorer's «Replace inserts») becomes a project of
  // the tool, once: the seed is erased by the read, and the address moves onto the project by a
  // replace, so neither Back nor a reload makes a second one. A seed that is gone (another tab,
  // an old link) is only the studio. While it is read the home is not drawn behind it.
  const seeding = Boolean(seed) && !project;
  const taken = useRef(new Set<string>());
  useEffect(() => {
    if (!seed || project || taken.current.has(seed)) return;
    taken.current.add(seed);
    const given = takeStudioSeed(teamId, seed);
    const entry = given && given.tool === tool ? tools.find(item => item.id === tool) : null;
    if (!given || !entry?.fromVideo) {
      navigateTo(routeFor(null), true);
      return;
    }
    const log = studioAttempt('project', 'home');
    void entry
      .fromVideo(scope, given.video)
      .then(async made => {
        const name = await freeProjectName(store, made.name, made.id);
        const { state } = await store.save({ ...made, name });
        if (state !== 'saved') throw new Error('NOT_SAVED');
        log('created', 'success');
        navigateTo(routeFor(entry.id, made.id), true);
      })
      .catch(() => {
        log('created', 'failed');
        push({ tone: 'error', text: t('studioActionFailed') });
        navigateTo(routeFor(null), true);
      });
  }, [seed, project, tool, tools, teamId, scope, store, routeFor, push, t]);

  const open = project ? (tools.find(entry => entry.id === tool) ?? null) : null;
  const openKey = open && project ? `${open.id}/${project}` : null;

  // «Stitch» on the shelf is done by the project that made the video, out of sight.
  const stitches = useStitchesAsked();

  // Every project opened since, kept for as long as it is the open one or is working.
  const [opened, setOpened] = useState<ReadonlyMap<string, Mounted>>(new Map());
  useEffect(() => {
    setOpened(current => {
      const next = new Map<string, Mounted>();
      for (const [key, entry] of current)
        if (
          key === openKey ||
          work.has(entry.project) ||
          stitches.some(asked => asked.projectId === entry.project)
        )
          next.set(key, entry);
      for (const asked of stitches) {
        const entry = tools.find(item => item.id === asked.tool);
        const key = `${asked.tool}/${asked.projectId}`;
        if (entry && !next.has(key)) next.set(key, { tool: entry, project: asked.projectId });
      }
      if (open && project && openKey && !next.has(openKey))
        next.set(openKey, { tool: open, project });
      const same = next.size === current.size && [...next.keys()].every(key => current.has(key));
      return same ? current : next;
    });
  }, [openKey, open, project, work, stitches, tools]);
  const mounted = new Map(opened);
  if (open && project && openKey && !mounted.has(openKey))
    mounted.set(openKey, { tool: open, project });

  const landing = Landing && tool === LANDING_TOOL ? Landing : null;
  const openLanding = useCallback(
    // Over its own start: Back from the landing leads to the home, not to the choice again.
    (id: string) => navigateTo(routeFor(LANDING_TOOL, id), true),
    [routeFor]
  );
  const leaveLanding = useCallback(
    (to: 'home' | 'start') =>
      navigateTo(routeFor(to === 'start' ? LANDING_TOOL : null), to === 'start'),
    [routeFor]
  );
  const panelPress: PanelPress = useRef(null);
  const home = (landings?: readonly LandingCard[]) => (
    <Home
      teamId={teamId}
      shelf={shelf}
      scope={scope}
      store={store}
      tools={tools}
      Viewer={Viewer}
      media={media!}
      work={work}
      routeFor={routeFor}
      landings={landings}
      panelPress={panelPress}
    />
  );

  return (
    <>
      {landing && (
        <div className="studio-landing">
          <Suspense fallback={<RouteSkeleton variant="tool" label={t('loading')} />}>
            <LandingPanel
              Editor={landing}
              teamId={teamId}
              project={project}
              onOpen={openLanding}
              onLeave={leaveLanding}
            />
          </Suspense>
        </div>
      )}
      <section
        className="team-panel flex min-w-0 flex-col gap-4"
        aria-label={t('studioTitle')}
        hidden={Boolean(landing)}
        onPointerDown={event => panelPress.current?.(event)}
      >
        {!openKey &&
          !landing &&
          (seeding || !media ? (
            <RouteSkeleton variant="tiles" label={t('loading')} />
          ) : Landing ? (
            <WithLandings>{home}</WithLandings>
          ) : (
            home()
          ))}
        {media &&
          [...mounted].map(([key, entry]) => (
            <div key={key} hidden={key !== openKey}>
              <Opened
                teamId={teamId}
                tool={entry.tool}
                project={entry.project}
                shown={shown && key === openKey}
                store={store}
                media={media}
                routeFor={routeFor}
              />
            </div>
          ))}
      </section>
    </>
  );
}

/** Memoized: a montage's percent climbing is not the landing's business. */
const LandingPanel = memo(function LandingPanel({
  Editor,
  ...props
}: {
  Editor: LandingEditorSlot;
  teamId: string;
  project: string | null;
  onOpen: (id: string) => void;
  onLeave: (to: 'home' | 'start') => void;
}) {
  return <Editor {...props} />;
});

/** The last landings are asked after only where there is an editor. */
function WithLandings({ children }: { children: (landings: readonly LandingCard[]) => ReactNode }) {
  return children(useRecentLandings());
}

/** One project in its tool. Memoized: another project's percent climbing is not its business. */
const Opened = memo(function Opened({
  teamId,
  tool,
  project,
  shown,
  store,
  media,
  routeFor
}: {
  teamId: string;
  tool: StudioTool;
  project: string;
  shown: boolean;
  store: ProjectStore;
  media: SpaceMedia;
  routeFor: (tool: string | null, project?: string | null, shelf?: 'ready' | null) => string;
}) {
  const { t } = useI18n();
  const open = useCallback(
    (id: string, other: string = tool.id) => navigateTo(routeFor(other, id)),
    [routeFor, tool.id]
  );
  const close = useCallback(() => navigateTo(routeFor(null)), [routeFor]);
  const notFound = useNotFoundNotice();
  // An address of a project that is not there: back to the studio, and told once.
  const gone = useCallback(() => {
    notFound('studio_project');
    navigateTo(routeFor(null), true);
  }, [routeFor, notFound]);
  return (
    <Suspense fallback={<RouteSkeleton variant="tool" label={t('loading')} />}>
      <tool.Component
        teamId={teamId}
        projectId={project}
        shown={shown}
        store={store}
        media={media}
        open={open}
        close={close}
        gone={gone}
      />
    </Suspense>
  );
});

/** The last list each scope was shown, so a way back from a montage is not a skeleton. */
const lists = new Map<string, readonly StudioProjectSummary[]>();
registerPrivateCache(() => lists.clear());

/**
 * The home with its list. On its own, and mounted only while it is on screen: an open montage
 * saves itself after every change, and nobody is looking at the list then.
 */
function Home({
  teamId,
  shelf,
  scope,
  store,
  tools,
  Viewer,
  media,
  work,
  routeFor,
  landings,
  panelPress
}: {
  teamId: string;
  panelPress: PanelPress;
  /** The last landings; absent in a build without the editor. */
  landings?: readonly LandingCard[] | undefined;
  shelf: 'ready' | null;
  scope: string;
  store: ProjectStore;
  tools: readonly StudioTool[];
  Viewer: VideoViewer;
  media: SpaceMedia;
  work: ReadonlyMap<string, string>;
  routeFor: (tool: string | null, project?: string | null, shelf?: 'ready' | null) => string;
}) {
  const { t } = useI18n();
  const { push } = useToasts();
  // Where there are no montages there is no list of them to read.
  const [projects, setProjects] = useState<readonly StudioProjectSummary[] | null>(() =>
    tools.length ? (lists.get(scope) ?? null) : []
  );
  // The list could not be read and there is none from before to show; a press on «Retry» reads it.
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!tools.length) return;
    let current = true;
    const show = (list: readonly StudioProjectSummary[]) => {
      if (!current) return;
      lists.set(scope, list);
      setProjects(list);
      setFailed(false);
    };
    const read = () =>
      store.list().then(show, () => {
        if (current && !lists.has(scope)) setFailed(true);
      });
    // Work saved before projects existed becomes projects first, so the home never shows a gap.
    void Promise.all(tools.map(entry => entry.adopt?.(store, scope).catch(() => undefined))).then(
      read
    );
    const stop = store.subscribe(() => void read());
    store.refresh();
    return () => {
      current = false;
      stop();
    };
  }, [store, scope, tools, attempt]);

  // The next press opens one of these: its tool's code is on the way while the list is read.
  useEffect(() => {
    const next = new Set((projects ?? []).map(project => project.tool));
    for (const entry of tools) if (tools.length === 1 || next.has(entry.id)) void entry.preload();
  }, [projects, tools]);

  // What the covers are drawn from: a project opened on another day has no facts loaded here.
  useEffect(() => {
    const covers = (projects ?? []).flatMap(project => (project.cover ? [project.cover] : []));
    const missing = covers.filter(key => !media.facts(key));
    if (!missing.length) return;
    const stop = new AbortController();
    void media.refresh(missing, stop.signal).catch(() => undefined);
    return () => stop.abort();
  }, [projects, media]);

  // The finished videos are asked after only when they are the shelf on screen: a file that was
  // deleted from the space is then marked gone and left out.
  const shelfNow = shelf === 'ready' ? 'ready' : 'projects';
  const readyKey = useMemo(
    () =>
      shelfNow === 'ready'
        ? readyShelf(projects ?? [])
            .map(video => video.id)
            .sort()
            .join(',')
        : null,
    [shelfNow, projects]
  );
  const [checkedKey, setCheckedKey] = useState<string | null>(null);
  useEffect(() => {
    if (readyKey === null || readyKey === '') return;
    const stop = new AbortController();
    void media.refresh(readyKey.split(','), stop.signal).then(
      () => !stop.signal.aborted && setCheckedKey(readyKey),
      () => undefined
    );
    return () => stop.abort();
  }, [readyKey, media]);

  const create = (entry: StudioTool) => {
    studioAttempt('project', 'home')('created', 'success');
    navigateTo(routeFor(entry.id, store.begin()));
  };

  const rename = async (summary: StudioProjectSummary, name: string) => {
    const next = name.trim();
    if (!next || next === summary.name) return;
    const log = studioAttempt('project', 'home');
    const state = await renameProject(store, summary.id, next).catch(() => 'failed');
    log('saved', state === 'saved' ? 'success' : 'failed');
    if (state === 'saved') return;
    push({ tone: 'error', text: t('studioActionFailed') });
    // Another tab has changed it or taken it away: the list shows what is there now.
    setAttempt(count => count + 1);
  };

  const copyOf = async (summary: StudioProjectSummary) => {
    const source = await store.open(summary.id);
    if (!source) throw new ProjectGone();
    const copy = tools.find(entry => entry.id === source.tool)?.copy;
    const id = crypto.randomUUID();
    const { state } = await store.save({
      ...source,
      id,
      name: t('studioCopyName', { name: source.name }),
      revision: 0,
      createdAt: Date.now(),
      data: copy ? await copy(source.data) : source.data
    });
    if (state !== 'saved') throw new Error('NOT_SAVED');
    return id;
  };

  const duplicate = async (summary: StudioProjectSummary) => {
    const log = studioAttempt('project', 'home');
    try {
      await copyOf(summary);
      log('duplicated', 'success');
    } catch {
      log('duplicated', 'failed');
      push({ tone: 'error', text: t('studioActionFailed') });
    }
  };

  /** With the finished videos of it that this computer keeps after a failed upload. */
  const removeProject = async ({ id }: StudioProjectSummary) => {
    await store.remove(id);
    forgetKeptMovies(id);
  };

  const remove = async (summary: StudioProjectSummary) => {
    const log = studioAttempt('project', 'home');
    try {
      await removeProject(summary);
      log('deleted', 'success');
    } catch {
      log('deleted', 'failed');
      push({ tone: 'error', text: t('studioActionFailed') });
    }
  };

  const { canCreate: canCreateTask, create: createTask } = useCreateTaskForThing(teamId, 'studio');
  const addressOf = (summary: StudioProjectSummary) =>
    new URL(routeFor(summary.tool, summary.id), window.location.origin).href;
  /** One task for several projects, the way «Запуски» make one: every address in its brief. */
  const createTaskFor = async (chosen: readonly StudioProjectSummary[]) => {
    const { note, fitted } = briefOf(chosen.map(addressOf));
    const [first] = chosen;
    if (!first) return false;
    const made = await createTask({
      name:
        chosen.length > 1
          ? t('launchesTaskTitleMany', { first: first.name, count: chosen.length - 1 })
          : first.name,
      address: note
    });
    if (made && fitted < chosen.length)
      push({
        tone: 'warning',
        text: t('studioTaskNoteCut', { count: fitted, total: chosen.length })
      });
    return made;
  };

  return (
    <StudioHome
      teamId={teamId}
      tools={tools}
      Viewer={Viewer}
      projects={projects}
      failed={failed}
      landings={
        landings && {
          items: landings,
          href: id => routeFor(LANDING_TOOL, id),
          onCreate: () => navigateTo(routeFor(LANDING_TOOL))
        }
      }
      media={media}
      work={work}
      shelf={shelfNow}
      readyChecked={readyKey !== null && readyKey === checkedKey}
      routeFor={routeFor}
      onShelf={next => navigateTo(routeFor(null, null, next === 'ready' ? 'ready' : null))}
      onRetry={() => setAttempt(count => count + 1)}
      onRename={(summary, name) => void rename(summary, name)}
      onCreate={create}
      onDuplicate={summary => void duplicate(summary)}
      onCreateTask={
        canCreateTask
          ? summary => void createTask({ name: summary.name, address: addressOf(summary) })
          : undefined
      }
      onRemove={summary => void remove(summary)}
      acts={{ copy: copyOf, remove: removeProject }}
      onCreateTaskFor={canCreateTask ? createTaskFor : undefined}
      panelPress={panelPress}
    />
  );
}
