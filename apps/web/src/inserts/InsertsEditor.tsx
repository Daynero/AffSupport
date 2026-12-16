/**
 * Auto inserts on screen (087): one project open in the Studio's montage editor.
 *
 * This file only joins things. What the montage is made from is the recipe (useRecipe), what
 * was read of it is the reading (useReading), the paid step is the plan (usePlan), what costs
 * nothing is laid on at once (useFreeChanges), and the finished videos are the export
 * (useMovieExport). The montage itself — the picture, the timeline, the panels, the history —
 * is the Studio's (studio/montage/MontageEditor), the same for every tool.
 *
 * The project is the one copy of everything that lasts: the recipe is read from it and written
 * to it, and the documents are put back into it after every settled edit.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { insertsExportSupported } from '@video-compressor/shared';
import { Clapperboard } from 'lucide-react';
import { useAgentStatus } from '../AgentContext';
import { useToasts } from '../components/toast';
import { Button } from '../components/ui/index';
import { useI18n } from '../i18n';
import { usePublishStudioActivity } from '../studio/activity';
import {
  MontageEditor,
  type KeptMontage,
  type MontageEditorProps
} from '../studio/montage/MontageEditor';
import type { Picked, SpaceMedia } from '../studio/montage/types';
import { isLaid, useMontage } from '../studio/montage/useMontage';
import { freeProjectName } from '../studio/project/store';
import type { ProjectStore, StudioProject } from '../studio/project/types';
import type { ProjectModel } from '../studio/project/useProject';
import { useTeam } from '../team/TeamContext';
import { AgentNote } from './AgentNote';
import type { InsertsSetup } from './job';
import { Pickers, type Picking } from './Pickers';
import { blankDoc } from './plan';
import { ownJob, projectWithVideo, type InsertsProjectData, type ProjectVoice } from './project';
import { RecipeFoot, RecipePanel } from './RecipePanel';
import { useFreeChanges } from './useFreeChanges';
import { useMovieExport, type Ledger } from './useMovieExport';
import { usePlan } from './usePlan';
import { useReading } from './useReading';
import { useRecipe } from './useRecipe';

export interface InsertsEditorProps {
  teamId: string;
  scope: string;
  project: StudioProject<InsertsProjectData>;
  model: Pick<ProjectModel<InsertsProjectData>, 'saved' | 'update' | 'retry'>;
  store: ProjectStore;
  media: SpaceMedia;
  shown: boolean;
  place: MontageEditorProps['place'];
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
  place,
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
  const { answer, at } = data;
  const free = useFreeChanges({
    montage,
    scope,
    composition: useMemo(() => answer && { answer, at }, [answer, at]),
    untouched: data.composed === null && !data.docs.some(isLaid) ? setup : null,
    flow
  });
  // Inserts stand on the timeline, or were made: the montage is past its first step.
  const begun = data.composed !== null || montage.docs.some(entry => entry.placements.length > 0);
  const keep = useCallback(
    ({ docs, index, facts }: KeptMontage) => update({ data: { docs, variation: index, facts } }),
    [update]
  );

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
  const { analysis, library } = reading;
  const plan = usePlan({
    teamId,
    scope,
    setup,
    reading,
    montage,
    // A montage whose answer was not kept can be made again, not laid by another rhythm.
    composed: answer && data.composed,
    onComposed: made => update({ data: made }),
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
  const exporting = useMovieExport({
    teamId,
    scope,
    montage,
    voice: setup.voice,
    analysis,
    media,
    destination: setup.destination,
    setDestination: destination => recipe.change({ destination }),
    ledger,
    toolContract: toolContracts.inserts ?? 0,
    notifyStateChanged,
    flow
  });

  // ------------------------------------------------------------ what is picked in the space

  const [picking, setPicking] = useState<Exclude<Picking, 'video'> | null>(null);
  const openVideo = useRef<(() => void) | null>(null);
  const pick = useCallback((what: Picking) => {
    if (what === 'video') openVideo.current?.();
    else setPicking(what);
  }, []);

  const voiceId = setup.voice?.id ?? null;
  const chooseVideo = (voice: Picked) => {
    if (voice.id === voiceId) return;
    // Inserts stand where this video's words are. Another video starts a montage of its own with
    // the same recipe, and this one stays as it is.
    if (!begun) {
      recipe.change({ voice, fresh: false });
      return;
    }
    const next = projectWithVideo(setup, voice);
    void freeProjectName(store, next.name, next.id)
      .then(name => store.save({ ...next, name }))
      .then(({ state }) => {
        if (state === 'saved') open(next.id);
        else push({ tone: 'error', text: t('studioActionFailed') });
      });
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

  const foot = { recipe, reading, plan, made: begun, agent: <AgentNote /> };

  return (
    <>
      <MontageEditor
        name={project.name || t('studioNew')}
        onRename={name => update({ name })}
        onBack={close}
        saved={model.saved}
        onRetry={model.retry}
        shown={shown}
        place={place}
        covered={picking !== null}
        montage={montage}
        media={media}
        video={{ key: voiceId, heard: analysis }}
        pool={{
          clips: library.clips,
          hooks: library.hooks,
          music: library.music,
          hooksTitle: setup.hook.folder?.name ?? t('insertsHook'),
          loading: reading.clips === 'running'
        }}
        hookGapMs={Math.round(setup.timing.leadInSeconds * 1000)}
        places={data.composed === null ? plan.places : null}
        panel={{
          label: t('insertsLaneInserts'),
          icon: Clapperboard,
          content: <RecipePanel {...foot} library={media} onPick={pick} />,
          foot: <RecipeFoot {...foot} />
        }}
        start={
          <Button color="primary" onClick={() => pick('video')}>
            {t('montageStart')}
          </Button>
        }
        exporting={{
          model: exporting,
          disabled: !analysis || !montage.made,
          quiet: !begun,
          agent: agentReady ? null : <AgentNote />,
          onPickFolder: () => setPicking('destination')
        }}
        onPickMusic={() => setPicking('music')}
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
