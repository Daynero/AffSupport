import { memo, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useToasts } from '../components/toast';
import { EmptyState, RouteSkeleton } from '../components/ui/index';
import { useI18n } from '../i18n';
import { studioAttempt } from '../inserts/diagnostics';
import { navigateTo } from '../lib/navigation';
import { privateCacheActor, registerPrivateCache } from '../team/private-cache-scope';
import { useTeam } from '../team/TeamContext';
import { useStudioWork } from './activity';
import { createSpaceMedia } from './media/library';
import type { SpaceMedia } from './montage/types';
import { projectStore } from './project/store';
import type { ProjectStore, StudioProjectSummary } from './project/types';
import { StudioHome } from './StudioHome';
import type { StudioTool } from './tools';

/**
 * The studio, a tab of a space: its home (the person's projects) or one project open over the
 * whole window. A project stays mounted while it is out of sight if it is the open one (a trip
 * to another tab keeps what was set up) or while something is running in it (closing it does
 * not stop an export), and is let go otherwise.
 *
 * The tools come from the shell (studio/tools.ts, read there), so the list of what the studio
 * has, and the code that loads each tool, are not a chunk of their own.
 */
export function StudioSection({
  teamId,
  tools,
  tool,
  project,
  shown,
  routeFor
}: {
  teamId: string;
  tools: readonly StudioTool[];
  /** The open project's tool and id from the address; null shows the home. */
  tool: string | null;
  project: string | null;
  /** The studio is the tab on screen. */
  shown: boolean;
  /** The studio's address: a project of a tool, or the home for null. */
  routeFor: (tool: string | null, project?: string | null) => string;
}) {
  const { t } = useI18n();
  const { teams } = useTeam();
  const scope = JSON.stringify([privateCacheActor(), teamId]);
  // The space is the studio's. Projects read and write it through Soty storage and run tools,
  // so a space on other storage, or one where this person may not run tools, has none.
  const available = teams.some(
    entry => entry.id === teamId && entry.storageBackend === 'r2' && entry.permissions.process
  );

  if (!available)
    return (
      <section className="team-panel flex min-w-0 flex-col gap-4" aria-label={t('studioTitle')}>
        <EmptyState title={t('insertsUnavailable')} description={t('insertsUnavailableHelp')} />
      </section>
    );
  return (
    <Studio
      key={scope}
      teamId={teamId}
      scope={scope}
      tools={tools}
      tool={tool}
      project={project}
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
  scope,
  tools,
  tool,
  project,
  shown,
  routeFor
}: {
  teamId: string;
  scope: string;
  tools: readonly StudioTool[];
  tool: string | null;
  project: string | null;
  shown: boolean;
  routeFor: (tool: string | null, project?: string | null) => string;
}) {
  const { t } = useI18n();
  const store = useMemo(() => projectStore(scope), [scope]);
  const work = useStudioWork(teamId);

  // One library of the space's files for every project, made when the studio is first drawn.
  const [media, setMedia] = useState<SpaceMedia | null>(null);
  useEffect(() => {
    const made = createSpaceMedia(teamId);
    setMedia(made);
    return () => made.dispose();
  }, [teamId]);

  const open = project ? (tools.find(entry => entry.id === tool) ?? null) : null;
  const openKey = open && project ? `${open.id}/${project}` : null;

  // Every project opened since, kept for as long as it is the open one or is working.
  const [opened, setOpened] = useState<ReadonlyMap<string, Mounted>>(new Map());
  useEffect(() => {
    setOpened(current => {
      const next = new Map<string, Mounted>();
      for (const [key, entry] of current)
        if (key === openKey || work.has(entry.project)) next.set(key, entry);
      if (open && project && openKey && !next.has(openKey))
        next.set(openKey, { tool: open, project });
      const same = next.size === current.size && [...next.keys()].every(key => current.has(key));
      return same ? current : next;
    });
  }, [openKey, open, project, work]);
  const mounted = new Map(opened);
  if (open && project && openKey && !mounted.has(openKey))
    mounted.set(openKey, { tool: open, project });

  return (
    <section className="team-panel flex min-w-0 flex-col gap-4" aria-label={t('studioTitle')}>
      {!openKey &&
        (media ? (
          <Home
            scope={scope}
            store={store}
            tools={tools}
            media={media}
            work={work}
            routeFor={routeFor}
          />
        ) : (
          <RouteSkeleton variant="tiles" label={t('loading')} />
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
  );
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
  routeFor: (tool: string | null, project?: string | null) => string;
}) {
  const { t } = useI18n();
  const open = useCallback((id: string) => navigateTo(routeFor(tool.id, id)), [routeFor, tool.id]);
  const close = useCallback(() => navigateTo(routeFor(null)), [routeFor]);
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
  scope,
  store,
  tools,
  media,
  work,
  routeFor
}: {
  scope: string;
  store: ProjectStore;
  tools: readonly StudioTool[];
  media: SpaceMedia;
  work: ReadonlyMap<string, string>;
  routeFor: (tool: string | null, project?: string | null) => string;
}) {
  const { t } = useI18n();
  const { push } = useToasts();
  const [projects, setProjects] = useState(() => lists.get(scope) ?? null);

  useEffect(() => {
    let current = true;
    const show = (list: readonly StudioProjectSummary[]) => {
      if (!current) return;
      lists.set(scope, list);
      setProjects(list);
    };
    const read = () =>
      store.list().then(show, () => {
        if (!lists.has(scope)) show([]);
      });
    // Work saved before projects existed becomes projects first, so the home never shows a gap.
    void Promise.all(tools.map(entry => entry.adopt?.(store, scope).catch(() => undefined))).then(
      read
    );
    const stop = store.subscribe(() => void read());
    return () => {
      current = false;
      stop();
    };
  }, [store, scope, tools]);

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

  const create = (entry: StudioTool) => {
    studioAttempt('project', 'home')('created', 'success');
    navigateTo(routeFor(entry.id, crypto.randomUUID()));
  };

  const duplicate = async (summary: StudioProjectSummary) => {
    const log = studioAttempt('project', 'home');
    try {
      const source = await store.open(summary.id);
      if (!source) throw new Error('GONE');
      const copy = tools.find(entry => entry.id === source.tool)?.copy;
      const { state } = await store.save({
        ...source,
        id: crypto.randomUUID(),
        name: t('studioCopyName', { name: source.name }),
        revision: 0,
        createdAt: Date.now(),
        data: copy ? await copy(source.data) : source.data
      });
      if (state !== 'saved') throw new Error('NOT_SAVED');
      log('duplicated', 'success');
    } catch {
      log('duplicated', 'failed');
      push({ tone: 'error', text: t('studioActionFailed') });
    }
  };

  const remove = async (summary: StudioProjectSummary) => {
    const log = studioAttempt('project', 'home');
    try {
      await store.remove(summary.id);
      log('deleted', 'success');
    } catch {
      log('deleted', 'failed');
      push({ tone: 'error', text: t('studioActionFailed') });
    }
  };

  return (
    <StudioHome
      tools={tools}
      projects={projects}
      media={media}
      work={work}
      routeFor={routeFor}
      onCreate={create}
      onDuplicate={summary => void duplicate(summary)}
      onRemove={summary => void remove(summary)}
    />
  );
}
