/**
 * Auto inserts on screen (087): one project open in the Studio's montage editor.
 *
 * This file only joins things. What the montage is made from is the recipe (useRecipe), what
 * was read of it is the reading (useReading), the paid step is the plan (usePlan), what costs
 * nothing is laid on at once (useFreeChanges), and the finished videos are the export
 * (InsertsExport). The montage itself — the picture, the timeline, the panels, the history —
 * is the Studio's (studio/montage/MontageEditor), the same for every tool.
 *
 * The project is the one copy of everything that lasts: the recipe is read from it and written
 * to it, and the documents are put back into it after every settled edit.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  frameMs,
  insertsExportSupported,
  localStitchSupported,
  reinsertSupported,
  type FoundInserts
} from '@video-compressor/shared';
import { Clapperboard } from 'lucide-react';
import { useAgentStatus } from '../AgentContext';
import { useAiWithheld } from '../credits/access';
import { useToasts } from '../components/toast';
import { Button, FileTrigger } from '../components/ui/index';
import { useI18n } from '../i18n';
import { useKnowledgeAnchor } from '../knowledge/useKnowledgePlace';
import {
  MontageEditor,
  type KeptMontage,
  type MontageEditorProps
} from '../studio/montage/MontageEditor';
import type { MontageDoc, Picked, SpaceMedia } from '../studio/montage/types';
import { isLaid, useMontage } from '../studio/montage/useMontage';
import { VIDEO_FILES } from '../studio/media/localVideos';
import { useOutsideVideos } from '../studio/montage/useOutsideVideos';
import { studioAttempt } from '../studio/diagnostics';
import { useFacts } from '../studio/media/hooks';
import { RemovedNotice } from '../studio/montage/RemovedNotice';
import { freeProjectName, saveAsNew } from '../studio/project/store';
import type { ProjectStore, StudioProject } from '../studio/project/types';
import type { ProjectModel } from '../studio/project/useProject';
import { useTeam } from '../team/TeamContext';
import { warmUploadDialogs } from '../team/explorer/lazyUploadDialogs';
import type { UploadVideoChoice } from '../team/explorer/uploadVideoChoice';
import { AgentNote } from './AgentNote';
import { InsertsExport } from './InsertsExport';
import type { InsertsSetup } from './job';
import { Pickers, type Picking } from './Pickers';
import { blankDoc, wishBlurOf } from './plan';
import { wishState } from './wish-state';
import {
  foundOf,
  composeKey,
  composeKeyOf,
  copyProjectData,
  ownJob,
  newProjectData,
  projectWithVideo,
  recipeScopeOf,
  REINSERT_TOOL,
  type InsertsMode,
  type InsertsProjectData,
  type ProjectFound,
  type ProjectVoice
} from './project';
import { RecipeFoot, RecipePanel } from './RecipePanel';
import { appRendersAny } from './render';
import { FILLED, useFreeChanges } from './useFreeChanges';
import { useFinding } from './useFinding';
import type { Ledger } from './useMovieExport';
import { useOtherClips } from './useOtherClips';
import { usePlan } from './usePlan';
import { useReading } from './useReading';
import { useRecipe } from './useRecipe';

export interface InsertsEditorProps {
  teamId: string;
  scope: string;
  project: StudioProject<InsertsProjectData>;
  model: Pick<ProjectModel<InsertsProjectData>, 'saved' | 'removed' | 'update' | 'retry'>;
  store: ProjectStore;
  media: SpaceMedia;
  shown: boolean;
  place: MontageEditorProps['place'];
  /** `reinsert`: the inserts of a finished video are replaced; the same editor, another mode. */
  mode?: InsertsMode;
  open(projectId: string, tool?: string): void;
  close(): void;
}

export function InsertsEditor({
  teamId,
  scope,
  project,
  model,
  store,
  media: space,
  shown,
  place,
  mode = 'inserts',
  open,
  close
}: InsertsEditorProps) {
  const replacing = mode === REINSERT_TOOL;
  const withheld = useAiWithheld();
  const guide = useKnowledgeAnchor(replacing ? 'studio-reinsert' : 'studio-inserts');
  const { t } = useI18n();
  const { push } = useToasts();
  const { revision, notifyStateChanged, permissions } = useTeam();
  const { connection, toolContracts } = useAgentStatus();
  const [flow] = useState(() => crypto.randomUUID());
  const { data } = project;
  const { recipe: setup } = data;
  const { update } = model;
  const agentReady =
    connection === 'connected' &&
    insertsExportSupported(toolContracts) &&
    (!replacing || reinsertSupported(toolContracts));
  const voiceId = setup.voice?.id ?? null;
  const spaceFacts = useFacts(space, voiceId);
  /** What the search found in this very video, if it did. */
  const found: FoundInserts | null = replacing
    ? foundOf(data, spaceFacts?.contentId ?? null)
    : null;

  /**
   * The clips stand on places of a search that is not good any more (made by an older version, or
   * of a file replaced since). A video made of them would lose its captions: search again first.
   */
  const outdated = replacing && data.composed !== null && !found;

  // What the project knows of its files stands until the space was asked about them.
  useState(() => space.remember(data.facts));

  // ------------------------------------------------------------ the montage

  // A finished video has its captions in the picture: the montage has none of its own.
  const [blank] = useState(() => blankDoc(replacing ? 'none' : undefined));
  const montage = useMontage({
    docs: data.docs,
    blank,
    composed: data.composed !== null,
    index: data.variation,
    count: setup.variations
  });
  const outside = useOutsideVideos({
    teamId,
    space,
    montage,
    flow,
    mayTrim: permissions?.process === true
  });
  const { media } = outside;
  const { answer, at } = data;
  const untouched = data.composed === null && !data.docs.some(isLaid);
  const free = useFreeChanges({
    montage,
    scope,
    composition: useMemo(() => answer && { answer, at }, [answer, at]),
    // A replaced video opens with no hook and no music, whatever the space's last recipe says.
    untouched: untouched && !replacing ? setup : null,
    filledAt: at,
    flow,
    ...(replacing
      ? {
          replacing: {
            found,
            fillable: untouched,
            setup,
            onFilled: (docs: MontageDoc[], filledAt: number) =>
              update({
                data: {
                  composed: FILLED,
                  at: filledAt,
                  docs: [...outside.saved(docs)],
                  variation: 0
                }
              })
          }
        }
      : {})
  });
  const blurReady = appRendersAny(montage.docs, toolContracts);
  // Inserts stand on the timeline, or were made: the montage is past its first step.
  const begun = data.composed !== null || montage.docs.some(entry => entry.placements.length > 0);
  const keep = useCallback(
    ({ docs, index, facts }: KeptMontage) => update({ data: { docs, variation: index, facts } }),
    [update]
  );

  /** Removed in another window: what is on the screen goes on as another montage. */
  const keepAsNew = async () => {
    const log = studioAttempt('project', flow);
    try {
      const id = await saveAsNew(store, project, copyProjectData);
      log('duplicated', 'success');
      open(id);
    } catch {
      log('duplicated', 'failed');
      push({ tone: 'error', text: t('studioActionFailed') });
    }
  };

  // ------------------------------------------------------------ the tool

  const apply = useCallback(
    (make: (current: InsertsSetup) => InsertsSetup) =>
      update({ data: current => ({ ...current, recipe: make(current.recipe) }) }),
    [update]
  );
  const recipe = useRecipe({
    teamId,
    scope: recipeScopeOf(scope, mode),
    setup,
    apply,
    revision,
    team: { composed: data.composed !== null },
    free
  });
  // The folders the montage takes, the team's among them: all that follows reads these.
  const { taken } = recipe;
  const reading = useReading({
    teamId,
    setup: taken,
    stored: data.voice,
    media,
    agent: { ready: agentReady, transcription: toolContracts.transcription ?? 0 },
    onVoice: useCallback((voice: ProjectVoice) => update({ data: { voice } }), [update]),
    free,
    flow
  });
  const { analysis, library } = reading;
  const { wish, folders } = taken;
  const videoMs = analysis?.durationMs ?? spaceFacts?.durationMs ?? 0;
  const wishBlur = useMemo(
    () =>
      wishBlurOf(
        { wish, folders },
        videoMs,
        key => (library.clips.find(clip => clip.key === key) ?? media.facts(key))?.folder
      ) ?? undefined,
    [wish, folders, videoMs, library.clips, media]
  );
  // What was paid for, in the words it is known by now, with the team's folders among them.
  const paid = useMemo(
    () => data.composed && composeKeyOf(data.composed, { folders }),
    [data.composed, folders]
  );
  // A montage planned before the clips had themes: variations are added to it as it was planned,
  // at their own price; with none to add it can be planned anew, with the themes.
  const themeless = answer !== null && reading.pools !== null && !answer.pools;
  const extending =
    themeless && setup.variations > montage.kept.length && composeKey(taken) === paid;
  const planned = useMemo(
    () =>
      extending
        ? {
            ...reading,
            folders: reading.plain.folders,
            pools: null,
            library: { ...reading.library, clips: reading.plain.clips }
          }
        : reading,
    [extending, reading]
  );
  const plan = usePlan({
    teamId,
    scope,
    setup: taken,
    reading: planned,
    montage,
    // A montage whose answer was not kept can be made again, not laid by another rhythm.
    composed: answer && (!themeless || extending) ? paid : null,
    answer,
    at,
    onComposed: made => update({ data: { ...made, docs: [...outside.saved(made.docs)] } }),
    flow,
    mode,
    found
  });
  const filled = data.composed === FILLED;
  const onScreen = montage.kept[montage.index];
  const wished = useMemo(
    () =>
      wishState({
        setup: { wish, folders },
        placements: onScreen?.placements ?? [],
        clips: library.clips,
        asked: answer !== null && composeKey(taken) === paid
      }),
    [wish, folders, onScreen, library.clips, answer, taken, paid]
  );
  const other = useOtherClips({
    scope,
    setup: taken,
    reading,
    montage,
    answer,
    filled,
    replacing,
    onLaid: laidAt => update({ data: { at: laidAt } }),
    flow
  });
  const finding = useFinding({
    teamId,
    video: replacing ? setup.voice : null,
    durationMs: analysis?.durationMs ?? spaceFacts?.durationMs ?? null,
    found,
    agentReady: connection === 'connected' && reinsertSupported(toolContracts),
    onFound: (made: ProjectFound) => {
      update({ data: { found: made } });
      free.found(made.found);
    },
    flow
  });
  const job = ownJob(data.job);
  const ledger = useMemo<Ledger>(
    () => ({
      job,
      results: data.results,
      change: make =>
        update({
          data: current => ({ ...current, ...make({ job: current.job, results: current.results }) })
        })
    }),
    [job, data.results, update]
  );

  // ------------------------------------------------------------ what is picked in the space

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
    void begin(projectWithVideo(setup, voice, mode));
  };
  const begin = async (next: ReturnType<typeof projectWithVideo>) => {
    const name = await freeProjectName(store, next.name, next.id);
    const { state } = await store.save({ ...next, name });
    if (state === 'saved') open(next.id, next.tool);
    else push({ tone: 'error', text: t('studioActionFailed') });
  };
  // A video with no inserts to replace: the other tool lays new ones over it.
  const [leaving, setLeaving] = useState(false);
  const toInserts = () => {
    if (!setup.voice || leaving) return;
    setLeaving(true);
    void begin(projectWithVideo(newProjectData(scope).recipe, setup.voice))
      .catch(() => push({ tone: 'error', text: t('studioActionFailed') }))
      .finally(() => setLeaving(false));
  };

  // A video from the computer goes into the space first: the project names it by its place there.
  const here = useRef({ choose: chooseVideo, shown, voiceId, begun });
  here.current = { choose: chooseVideo, shown, voiceId, begun };
  const [bringing, setBringing] = useState(false);
  /** The window the video is chosen in, made anew: what it was open for has been chosen. */
  const [pickers, setPickers] = useState(0);
  const { ask, bring, cut, failed } = outside;
  const bringAgain = useRef<typeof bringVideo>(async () => undefined);
  const bringVideo = useCallback(
    async (files: readonly File[], answered?: UploadVideoChoice) => {
      if (!files[0] || bringing) return;
      setPickers(count => count + 1);
      setBringing(true);
      const [file] = files;
      const chosen = here.current.voiceId;
      const choice = answered ?? (await ask([file]));
      const made = choice === 'trim' ? await cut([file]) : null;
      for (const { cause } of made?.failed ?? [])
        failed(file.name, cause, () => void bringAgain.current([file], 'trim'));
      const ready = choice === 'original' ? file : made?.ready[0];
      const brought =
        ready && (await bring(ready, () => void bringAgain.current([ready], 'original')));
      setBringing(false);
      if (!brought) return;
      const now = here.current;
      // Another video was chosen meanwhile, or the person is elsewhere: nobody is moved.
      if (now.voiceId === chosen && (now.shown || !now.begun)) return now.choose(brought);
      push({
        tone: 'success',
        text: t('montageFileReady', { name: brought.name }),
        ...(now.begun
          ? {
              action: { label: t('studioOpenMontage'), run: () => here.current.choose(brought) }
            }
          : {})
      });
    },
    [ask, bring, bringing, cut, failed, push, t]
  );
  bringAgain.current = bringVideo;

  // ------------------------------------------------------------ what it is doing

  const doing =
    plan.state === 'running'
      ? t('montageComposing')
      : finding.state === 'running'
        ? t(finding.stage === 'downloading' ? 'montageLoading' : 'reinsertFinding')
        : reading.voice === 'running'
          ? t(reading.step === 'listening' ? 'montageListening' : 'montageLoading')
          : '';
  const { notSaved } = reading;
  useEffect(() => {
    if (notSaved) push({ tone: 'warning', text: t('insertsTranscriptNotSaved') });
  }, [notSaved, push, t]);

  // ------------------------------------------------------------ the screen

  // «Again» is for a montage that was paid for. The free fill of a replaced video also keeps a
  // `composed` (FILLED) and puts inserts on the timeline, but «by the words» was not done yet.
  const made = replacing ? data.composed !== null && !filled : begun;
  // Without a bought space nothing is composed and the old inserts are not looked for: the clips
  // are laid by hand, in both modes, and what comes of it is exported as any montage is.
  const byHand = withheld && !begun && voiceId !== null;
  const assisted = !withheld || answer !== null || found !== null;
  // A paid search that is not offered asks for nothing; a free one still says what it needs.
  const aside = withheld && finding.price !== 0;
  const foot = {
    recipe,
    reading,
    plan,
    other,
    filled,
    made,
    agent: <AgentNote />,
    mode,
    ...(replacing
      ? { finding: { ...finding, outdated, needsAgent: finding.needsAgent && !aside } }
      : {})
  };
  // Where the captions may not carry over whole, in the video's own time.
  const doubts = useMemo(
    () =>
      found
        ? found.doubtful.flatMap(at => {
            const slot = found.slots[at];
            return slot
              ? [
                  {
                    startMs: frameMs(found.grid, slot.start),
                    endMs: frameMs(found.grid, slot.end)
                  }
                ]
              : [];
          })
        : [],
    [found]
  );

  return (
    <>
      <MontageEditor
        name={project.name || t('studioNew')}
        onRename={name => update({ name })}
        onBack={close}
        nameRef={guide}
        saved={model.saved}
        onRetry={model.retry}
        notice={model.removed && <RemovedNotice onKeep={keepAsNew} />}
        shown={shown}
        place={place}
        asks={{ teamId, flow }}
        covered={picking !== null}
        montage={montage}
        outside={outside}
        onMainFiles={files => void bringVideo(files)}
        video={{
          key: voiceId,
          heard: analysis,
          // Set even when nothing was found: it says the captions are in the picture.
          ...(replacing ? { burned: found?.captions ?? null, doubts } : {})
        }}
        pool={{
          clips: library.clips,
          hooks: library.hooks,
          music: library.music,
          hooksTitle: setup.hook.folder?.name ?? t('insertsHook'),
          loading: reading.clips === 'running',
          themes: reading.clipThemes,
          empty: folders.length === 0 && (
            <Button block variant="soft" onClick={() => pick('folder')}>
              {t('insertsAddFolder')}
            </Button>
          )
        }}
        hookGapMs={Math.round(setup.timing.leadInSeconds * 1000)}
        wishBlur={wishBlur}
        zoom={setup.zoom}
        places={data.composed === null && assisted ? plan.places : null}
        panel={{
          label: t('insertsLaneInserts'),
          icon: Clapperboard,
          content: toClips => (
            <RecipePanel
              {...foot}
              library={media}
              sights={reading.sights}
              onPick={pick}
              onInserts={toInserts}
              assisted={assisted}
              laid={montage.kept.length}
              onLay={byHand ? toClips : null}
              wished={wished}
              onWished={() => {
                if (!free.reshare(taken)) push({ tone: 'info', text: t('insertsShareKept') });
              }}
            />
          ),
          foot: <RecipeFoot {...foot} />
        }}
        start={
          <div className="montage-start">
            <Button color="primary" disabled={bringing} onClick={() => pick('video')}>
              {t(replacing ? 'reinsertStart' : 'montageStart')}
            </Button>
            <FileTrigger
              acceptedFileTypes={VIDEO_FILES}
              allowsMultiple={false}
              onSelect={files => void bringVideo(files)}
            >
              <Button variant="soft" disabled={bringing} onClick={warmUploadDialogs}>
                {t('launchCreativeComputer')}
              </Button>
            </FileTrigger>
          </div>
        }
        exporting={
          <InsertsExport
            teamId={teamId}
            scope={scope}
            project={project}
            montage={montage}
            voice={setup.voice}
            analysis={analysis}
            media={media}
            outside={outside}
            destination={setup.destination}
            setDestination={destination => recipe.change({ destination })}
            ledger={ledger}
            toolContract={toolContracts.inserts ?? 0}
            reinsert={replacing && found ? { fps: found.grid.fps, captions: found.captions } : null}
            notifyStateChanged={notifyStateChanged}
            flow={flow}
            doing={doing}
            shown={shown}
            // A finished video has its captions in the picture: its words are not in the file.
            disabled={!(replacing || analysis) || !montage.made || (outdated && !aside)}
            quiet={!begun}
            agent={agentReady && blurReady ? null : <AgentNote />}
            stitchAgent={
              localStitchSupported(toolContracts) ? null : (
                <AgentNote text={t('studioStitchUpdate')} />
              )
            }
            onPickFolder={() => setPicking('destination')}
          />
        }
        onPickMusic={replacing ? null : () => setPicking('music')}
        onListenAgain={
          reading.fromTranscript && reading.voice === 'ready'
            ? () => {
                // The new words are timed anew: the lines written over the old ones no longer fit.
                montage.editAll(current =>
                  current.captionFixes ? { ...current, captionFixes: undefined } : current
                );
                reading.listenAgain();
              }
            : null
        }
        onKeep={keep}
      />
      {shown && (
        <Pickers
          key={pickers}
          teamId={teamId}
          openVideo={openVideo}
          picking={picking}
          replacing={replacing}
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
