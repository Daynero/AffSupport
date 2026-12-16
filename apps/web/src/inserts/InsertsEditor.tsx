/**
 * Auto inserts on screen (087): one project open in the Studio's montage editor.
 *
 * This file only joins things. What the montage is made from is the recipe (useRecipe), what
 * was read of it is the reading (useReading), the paid step is the plan (usePlan), what costs
 * nothing is laid on at once (useFreeChanges), and the finished videos are the export
 * (useMovieExport). The montage itself — the picture, the timeline, the panels, the history —
 * is the Studio's, the same for every tool.
 *
 * The project is the one copy of everything that lasts: the recipe is read from it and written
 * to it, and the documents are put back into it after every settled edit.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  captionCues,
  insertHookPool,
  insertsExportSupported,
  type InsertClip
} from '@video-compressor/shared';
import { Clapperboard, Film } from 'lucide-react';
import { useAgentStatus } from '../AgentContext';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import { useToasts } from '../components/toast';
import { Button, Tabs } from '../components/ui/index';
import { useI18n } from '../i18n';
import { usePublishStudioActivity } from '../studio/activity';
import { ExportPopover } from '../studio/export/ExportPopover';
import { useFacts, useFactsOf, useTile } from '../studio/media/hooks';
import { ClipsPanel } from '../studio/montage/ClipsPanel';
import {
  insertClipOf,
  neighbourOf,
  previewSourceOf,
  putClip,
  replaceClip,
  rerollHook,
  rerollInsert,
  rerollMusic,
  spanOf,
  withHookClip,
  without,
  type MontageContext
} from '../studio/montage/document';
import { Inspector } from '../studio/montage/Inspector';
import { MontageBar } from '../studio/montage/MontageBar';
import { MontageFrame } from '../studio/montage/MontageFrame';
import type {
  ClipFacts,
  MontageDoc,
  MontagePlayer,
  MontageSelection,
  Picked,
  SpaceMedia
} from '../studio/montage/types';
import { isLaid, useMontage } from '../studio/montage/useMontage';
import { createMontagePlayer } from '../studio/preview/player';
import { Preview } from '../studio/preview/Preview';
import { Transport } from '../studio/preview/Transport';
import type { ProjectStore, StudioProject } from '../studio/project/types';
import type { ProjectModel } from '../studio/project/useProject';
import { Timeline } from '../studio/timeline/Timeline';
import { useTeam } from '../team/TeamContext';
import { AgentNote } from './AgentNote';
import type { InsertsSetup } from './job';
import { Pickers, type Picking } from './Pickers';
import { blankDoc } from './plan';
import { projectWithVideo, type InsertsProjectData, type ProjectVoice } from './project';
import { RecipeFoot, RecipePanel } from './RecipePanel';
import { useFreeChanges } from './useFreeChanges';
import { useMovieExport, type Ledger } from './useMovieExport';
import { usePlan } from './usePlan';
import { useReading } from './useReading';
import { useRecipe } from './useRecipe';

/** The picture's shape until the video's own is known: most of them are for a phone. */
const USUAL_RATIO = 9 / 16;

const seed = () => Date.now() % 1_000_000;

/** Every file the documents draw from, the main video first. */
function filesOf(voice: Picked | null, docs: readonly MontageDoc[]): string[] {
  const keys = new Set<string>(voice ? [voice.id] : []);
  for (const doc of docs) {
    for (const item of doc.placements) keys.add(item.clipKey);
    if (doc.hook) keys.add(doc.hook.clipKey);
    if (doc.music) keys.add(doc.music.clipKey);
  }
  return [...keys];
}

export interface InsertsEditorProps {
  teamId: string;
  scope: string;
  project: StudioProject<InsertsProjectData>;
  model: Pick<ProjectModel<InsertsProjectData>, 'saved' | 'update' | 'retry'>;
  store: ProjectStore;
  media: SpaceMedia;
  shown: boolean;
  open(projectId: string): void;
  close(): void;
}

export function InsertsEditor({
  teamId,
  scope,
  project,
  model,
  store,
  media,
  shown,
  open,
  close
}: InsertsEditorProps) {
  const { t } = useI18n();
  const { push } = useToasts();
  const { revision, notifyStateChanged } = useTeam();
  const { connection, toolContracts } = useAgentStatus();
  const [flow] = useState(() => crypto.randomUUID());
  const { data } = project;
  const { recipe: setup } = data;
  const { update } = model;
  const agentReady = connection === 'connected' && insertsExportSupported(toolContracts);

  // What the project knows of its files stands until the space was asked about them.
  useState(() => media.remember(data.facts));

  // ------------------------------------------------------------ the montage

  const [blank] = useState(blankDoc);
  const montage = useMontage({
    docs: data.docs,
    blank,
    composed: data.composed !== null,
    index: data.variation
  });
  const { doc } = montage;
  const free = useFreeChanges(
    montage,
    flow,
    data.composed === null && !data.docs.some(isLaid) ? setup : null
  );
  // Inserts stand on the timeline, or were made: the montage is past its first step.
  const begun = data.composed !== null || montage.docs.some(entry => entry.placements.length > 0);

  const files = useMemo(() => filesOf(setup.voice, montage.docs), [setup.voice, montage.docs]);
  const facts = useFactsOf(media, files);

  // ------------------------------------------------------------ the tool

  const apply = useCallback(
    (make: (current: InsertsSetup) => InsertsSetup) =>
      update({ data: current => ({ ...current, recipe: make(current.recipe) }) }),
    [update]
  );
  const recipe = useRecipe({ teamId, scope, setup, apply, revision, free });
  const reading = useReading({
    teamId,
    setup,
    stored: data.voice,
    media,
    agent: { ready: agentReady, transcription: toolContracts.transcription ?? 0 },
    onVoice: useCallback((voice: ProjectVoice) => update({ data: { voice } }), [update]),
    free,
    flow
  });
  const plan = usePlan({
    teamId,
    scope,
    setup,
    reading,
    montage,
    composed: data.composed,
    onComposed: useCallback(
      ({ composed, at, docs }) => update({ data: { composed, at, docs } }),
      [update]
    ),
    free,
    flow
  });
  const ledger = useMemo<Ledger>(
    () => ({
      job: data.job,
      results: data.results,
      change: make =>
        update({
          data: current => ({ ...current, ...make({ job: current.job, results: current.results }) })
        })
    }),
    [data.job, data.results, update]
  );
  const exporting = useMovieExport({
    teamId,
    scope,
    montage,
    voice: setup.voice,
    analysis: reading.analysis,
    media,
    destination: setup.destination,
    setDestination: destination => recipe.change({ destination }),
    ledger,
    toolContract: toolContracts.inserts ?? 0,
    notifyStateChanged,
    flow
  });

  // ------------------------------------------------------------ what is kept

  // Every settled edit goes into the project. Opening it is not an edit: nothing is written
  // until a document is another one than the project holds.
  const { docs, index, live } = montage;
  const kept = useRef<{ docs: readonly MontageDoc[]; index: number }>({
    docs: data.docs.length ? data.docs : [blank],
    index
  });
  const unkept = useRef<(() => void) | null>(null);
  useEffect(() => {
    const keep = () => {
      unkept.current = null;
      const before = kept.current;
      if (
        index === before.index &&
        docs.length === before.docs.length &&
        docs.every((entry, at) => entry === before.docs[at])
      )
        return;
      kept.current = { docs, index };
      update({ data: { docs, variation: index, facts } });
    };
    if (live) unkept.current = keep;
    else keep();
  }, [docs, index, live, facts, update]);
  // A line still being typed when the screen closes is kept too (a layout effect: it ends
  // before the project's session does).
  useLayoutEffect(() => () => unkept.current?.(), []);

  // The space is asked about the files when the project opens and whenever the space changes:
  // a file that is gone is marked on the timeline, one that was replaced is read again.
  const filesNow = useRef(files);
  filesNow.current = files;
  const voiceId = setup.voice?.id ?? null;
  useEffect(() => {
    const controller = new AbortController();
    void media.refresh(filesNow.current, controller.signal);
    return () => controller.abort();
  }, [media, revision, voiceId]);

  // ------------------------------------------------------------ the picture

  const [player, setPlayer] = useState<MontagePlayer | null>(null);
  useEffect(() => {
    const made = createMontagePlayer(media);
    setPlayer(made);
    return () => made.dispose();
  }, [media]);
  useEffect(() => {
    if (!shown) player?.pause();
  }, [shown, player]);

  const { analysis } = reading;
  const main = useFacts(media, voiceId);
  const poster = useTile(media, voiceId);
  // The space tells the length and the shape at once; the listening confirms them later.
  const totalMs = analysis?.durationMs ?? main?.durationMs ?? 0;
  const width = analysis?.width ?? main?.width ?? 0;
  const height = analysis?.height ?? main?.height ?? 0;

  const context = useMemo<MontageContext>(() => {
    const known = new Map(facts.map(entry => [entry.key, entry]));
    const clips = reading.library.clips.map(insertClipOf);
    return {
      totalMs,
      facts: key => known.get(key) ?? media.facts(key),
      clips,
      hooks: insertHookPool(reading.library.hooks.map(insertClipOf), clips),
      music: reading.library.music.map(insertClipOf),
      hookGapMs: Math.round(setup.timing.leadInSeconds * 1000)
    };
  }, [totalMs, facts, media, reading.library, setup.timing.leadInSeconds]);

  const source = useMemo(
    () =>
      previewSourceOf(doc, {
        main: voiceId,
        totalMs,
        width,
        height,
        words: analysis?.words ?? [],
        language: analysis?.language ?? null,
        facts: context.facts
      }),
    [doc, voiceId, totalMs, width, height, analysis, context]
  );
  const phrases = useMemo(() => captionCues(analysis?.words ?? [], 'classic'), [analysis]);

  // ------------------------------------------------------------ what is selected

  const [held, setHeld] = useState<MontageSelection>(null);
  // A step back may take the selected block away; the selection then is nothing.
  const selection: MontageSelection =
    (typeof held === 'number' && !doc.placements.some(item => item.slotIndex === held)) ||
    (held === 'hook' && !doc.hook) ||
    (held === 'music' && !doc.music)
      ? null
      : held;

  /** What is selected is what the picture shows: the playhead goes to its start. */
  const select = useCallback(
    (target: MontageSelection, from: MontageDoc = doc) => {
      setHeld(target);
      const span = spanOf(from, target, context.facts);
      if (!player || player.playing() || !span) return;
      const now = player.now();
      if (now < span.startMs || now >= span.endMs) player.seek(span.startMs);
    },
    [doc, context, player]
  );

  const nothingElse = () => push({ tone: 'info', text: t('studioNoClips') });

  const reroll = (target: number | 'hook' | 'music') => {
    const next =
      target === 'hook'
        ? rerollHook(doc, context, seed())
        : target === 'music'
          ? rerollMusic(doc, context)
          : rerollInsert(doc, target, context, seed());
    if (next === doc) nothingElse();
    else montage.edit(() => next);
  };

  const remove = (target: number | 'hook' | 'music') => {
    const next = without(doc, target);
    montage.edit(() => next);
    select(neighbourOf(doc, target), next);
  };

  // ------------------------------------------------------------ the panel

  const [tab, setTab] = useState<'recipe' | 'clips'>('recipe');
  const [picking, setPicking] = useState<Exclude<Picking, 'video'> | null>(null);
  const openVideo = useRef<(() => void) | null>(null);
  const pick = useCallback((what: Picking) => {
    if (what === 'video') openVideo.current?.();
    else setPicking(what);
  }, []);

  const chooseVideo = (voice: Picked) => {
    if (voice.id === voiceId) return;
    // Inserts stand where this video's words are. Another video starts a montage of its own with
    // the same recipe, and this one stays as it is.
    if (!begun) {
      recipe.change({ voice, fresh: false });
      return;
    }
    const next = projectWithVideo(setup, voice);
    void store.save(next).then(({ state }) => {
      if (state === 'saved') open(next.id);
      else push({ tone: 'error', text: t('studioActionFailed') });
    });
  };

  const hooksTitle = setup.hook.folder?.name ?? t('insertsHook');
  const clips = useMemo<readonly ClipFacts[]>(() => {
    const { library } = reading;
    if (selection !== 'hook') return library.clips;
    const own = library.hooks.map(entry => ({ ...entry, folder: hooksTitle }));
    const seen = new Set(own.map(entry => entry.key));
    return [...own, ...library.clips.filter(entry => !seen.has(entry.key))];
  }, [reading.library, selection, hooksTitle]);
  const used = useMemo(() => new Set(filesOf(null, [doc])), [doc]);
  const chosen =
    typeof selection === 'number'
      ? (doc.placements.find(item => item.slotIndex === selection) ?? null)
      : null;
  const inUse = chosen?.clipKey ?? (selection === 'hook' ? (doc.hook?.clipKey ?? null) : null);

  /** A clip pressed in the panel: into what is selected, else where the playhead stands. */
  const putIn = (key: string) => {
    const clip: InsertClip | undefined = clips.map(insertClipOf).find(entry => entry.key === key);
    if (!clip) return;
    if (chosen) montage.edit(current => replaceClip(current, chosen.slotIndex, clip));
    else if (selection === 'hook') montage.edit(current => withHookClip(current, clip, context));
    else {
      const put = putClip(doc, clip, player?.now() ?? 0, context);
      if (!put) return void push({ tone: 'info', text: t('montageNoRoom') });
      montage.edit(() => put.doc);
      select(put.slot, put.doc);
    }
  };

  // ------------------------------------------------------------ what it is doing

  const { running } = exporting;
  const exported = running && Math.round(running.percent ?? 0);
  usePublishStudioActivity(
    scope,
    project.tool,
    project.id,
    exported !== null
      ? t('montageExporting', { percent: exported })
      : plan.state === 'running'
        ? t('montageComposing')
        : reading.voice === 'running'
          ? t(reading.step === 'listening' ? 'montageListening' : 'montageLoading')
          : '',
    exported
  );
  const { notSaved } = reading;
  useEffect(() => {
    if (notSaved) push({ tone: 'warning', text: t('insertsTranscriptNotSaved') });
  }, [notSaved, push, t]);

  // ------------------------------------------------------------ the screen

  const picture = useRef<HTMLDivElement>(null);
  // Kept between renders: the strip measures itself on every one of its own.
  const tabs = useMemo(() => {
    const icon = (Glyph: typeof Film) => (
      <Glyph size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
    );
    return (
      <div className="montage-panel-tabs">
        <Tabs
          size="sm"
          label={t('montagePanel')}
          value={tab}
          onChange={setTab}
          items={[
            { id: 'recipe', label: t('insertsLaneInserts'), icon: icon(Clapperboard) },
            { id: 'clips', label: t('montageClips'), icon: icon(Film) }
          ]}
        />
      </div>
    );
  }, [t, tab]);
  const name = project.name || t('studioNew');
  const foot = { recipe, reading, plan, made: begun, agent: <AgentNote /> };

  return (
    <>
      <MontageFrame
        label={name}
        shown={shown}
        bar={
          <MontageBar
            name={name}
            onRename={next => update({ name: next })}
            onBack={close}
            variations={montage.made ? montage.docs.length : 0}
            index={montage.index}
            onVariation={index => {
              setHeld(null);
              montage.show(index);
            }}
            trouble={model.saved === 'saved' ? null : model.saved}
            onTrouble={model.retry}
            exportSlot={
              <ExportPopover
                model={exporting}
                variations={montage.docs.length}
                current={montage.index}
                library={media}
                disabled={!analysis || !montage.made}
                quiet={!begun}
                agent={agentReady ? null : <AgentNote />}
                onPickFolder={() => setPicking('destination')}
                cover={voiceId}
              />
            }
          />
        }
        panel={
          <>
            {tabs}
            {tab === 'recipe' ? (
              <RecipePanel {...foot} library={media} onPick={pick} />
            ) : (
              <>
                <ClipsPanel
                  clips={clips}
                  used={used}
                  current={inUse}
                  // The folder as it is called now: the plan may have known it by another name.
                  first={clips.find(clip => clip.key === inUse)?.folder ?? null}
                  library={media}
                  loading={reading.clips === 'running'}
                  onPick={putIn}
                />
                <RecipeFoot {...foot} />
              </>
            )}
          </>
        }
        stage={
          !setup.voice ? (
            <div className="montage-canvas">
              <Button color="primary" onClick={() => pick('video')}>
                {t('montageStart')}
              </Button>
            </div>
          ) : (
            player && (
              <>
                <Preview
                  player={player}
                  source={source}
                  ratio={width && height ? width / height : USUAL_RATIO}
                  label={t('insertsMontage')}
                  poster={poster}
                  picture={picture}
                />
                <Transport
                  clock={player}
                  totalMs={totalMs}
                  picture={picture}
                  disabled={!(totalMs > 0)}
                />
              </>
            )
          )
        }
        inspector={
          <Inspector
            doc={doc}
            selection={selection}
            context={context}
            library={media}
            edit={montage.edit}
            settle={montage.settle}
            canListenAgain={reading.fromTranscript && reading.voice === 'ready'}
            onListenAgain={reading.listenAgain}
            onReplace={target => (target === 'music' ? setPicking('music') : setTab('clips'))}
            onReroll={reroll}
          />
        }
        timeline={
          player && (
            <Timeline
              doc={doc}
              totalMs={totalMs}
              mainKey={voiceId}
              phrases={phrases}
              slots={data.composed === null && doc.placements.length === 0 ? plan.slots : null}
              context={context}
              library={media}
              clock={player}
              selection={selection}
              onSelect={select}
              edit={montage.edit}
              settle={montage.settle}
              actions={{
                canUndo: montage.canUndo,
                canRedo: montage.canRedo,
                undo: montage.undo,
                redo: montage.redo,
                reroll,
                remove,
                addMusic: () => setPicking('music')
              }}
              active={shown && picking === null}
            />
          )
        }
      />
      {shown && (
        <Pickers
          teamId={teamId}
          openVideo={openVideo}
          picking={picking}
          onClose={() => setPicking(null)}
          onVideo={chooseVideo}
          onFolder={(what, folder, scan) => {
            setPicking(null);
            if (what === 'folder') recipe.addFolder(folder, scan);
            else if (what === 'hook')
              recipe.change({ hook: { ...setup.hook, source: 'folder', folder } });
            else if (what === 'music') recipe.change({ music: folder });
            else recipe.change({ destination: folder.id === 'root' ? null : folder });
          }}
        />
      )}
    </>
  );
}
