/**
 * Video inserts: one voiceover from a space, clips from the space's folders laid over it, a
 * few differently cut variations, rendered by the local app and saved back into the space.
 *
 * The page moves through four steps and keeps every earlier one on screen:
 * 1. settings: the voiceover, the clip folders, the rhythm, the hook, the music, where to save;
 * 2. reading: the local app reads the voiceover (length and every word), the browser reads the
 *    clips' lengths and notes from the space — nothing is downloaded yet, nothing is paid;
 * 3. the plan: one paid call (чарунки, price shown on the button) picks a folder per phrase,
 *    then the clips are chosen here, without repeats between variations;
 * 4. the timeline per variation, and Export: the app downloads only the clips that variation
 *    uses, renders it and uploads the result into the chosen folder.
 */

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, CircleAlert, Clapperboard, Folder, FolderOpen, Plus, X } from 'lucide-react';
import {
  allocateInsertFolders,
  buildInsertSlots,
  DEFAULT_INSERT_MUSIC,
  DEFAULT_INSERTS_SETTINGS,
  INSERT_HOOK_MAX_SECONDS,
  INSERTS_MAX_FOLDERS,
  INSERTS_MAX_VARIATIONS,
  insertHookPool,
  insertsExportSupported,
  insertsJobPrice,
  planInsertsVariations,
  type InsertFolder,
  type InsertsVariationPlan,
  type InsertTimingMode,
  type InsertWord,
  type InsertZoom,
  type TeamMaterialRow
} from '@video-compressor/shared';
import { useAgentStatus } from '../AgentContext';
import { AgentLockedState } from '../agent-lock/AgentLockedState';
import { startTeamAgentProcess } from '../api/client';
import { spaceMaterialUrl } from '../api/space-storage';
import { teamApi, type TeamContextSnapshot } from '../api/team';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import { ReconnectAction } from '../components/ReconnectAction';
import {
  Accordion,
  Alert,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  FormField,
  HelpTip,
  IconButton,
  Input,
  InputNumber,
  SegmentedControl,
  Select,
  Spinner,
  StageProgress,
  Switch,
  Tabs,
  Textarea
} from '../components/ui/index';
import { refreshCredits } from '../credits/store';
import { creditsCountKey, useI18n, type TranslationKey } from '../i18n';
import { navigateTo, usePageEntrance } from '../lib/navigation';
import { FolderPicker } from '../team/catalog/FolderPicker';
import { teamErrorCodeOf, teamErrorMessageFor } from '../team/errors';
import { TaskAttachmentPicker } from '../team/tasks/TaskAttachmentPicker';
import { useTeam } from '../team/TeamContext';
import {
  analyzeVoiceover,
  planInserts,
  uploadCaptions,
  type AgentTransfer,
  type VoiceoverAnalysis
} from './api';
import { InsertsEditor, type InsertsEditorExport, type InsertsEditorSource } from './InsertsEditor';
import {
  appendJournal,
  clipsOfExport,
  distinctFolderNames,
  evenSide,
  exportOutputName,
  exportRunOptions,
  exportUses,
  INITIAL_SETUP,
  INSERTS_FOLDER_CLIP_LIMIT,
  INSERTS_JOB_CLIP_LIMIT,
  isClipRow,
  isMusicRow,
  missingToRead,
  newJobKey,
  PLAN_REFUNDED,
  readJournal,
  setupImpact,
  slotTiming,
  variationHook,
  type InsertsSetup
} from './job';
import {
  browserMediaDuration,
  loadLibraryFolder,
  type LibraryClient,
  type LibraryClip
} from './library';

/** What the reading step found: the voiceover and every clip the job may use. */
interface Prepared {
  analysis: VoiceoverAnalysis;
  voiceUrl: string;
  /** The folders' names as the AI knows them; their descriptions are read at planning. */
  folders: InsertFolder[];
  clips: LibraryClip[];
  hooks: LibraryClip[];
  music: LibraryClip[];
  /** How many files a folder gave when it held more; 0 when none did. */
  truncated: number;
  unreadable: number;
  jobKey: string;
}

type ExportState =
  | { state: 'idle' }
  | { state: 'running' }
  | { state: 'done'; name: string }
  | { state: 'failed'; message: string };

const IDLE: ExportState = { state: 'idle' };

const EDITOR_INITIAL = {
  captions: DEFAULT_INSERTS_SETTINGS.captions,
  captionLayout: DEFAULT_INSERTS_SETTINGS.captionLayout,
  voiceVolume: DEFAULT_INSERT_MUSIC.voiceVolume,
  musicVolume: DEFAULT_INSERT_MUSIC.musicVolume
};

const TIMING: Record<InsertTimingMode, TranslationKey> = {
  fixed: 'insertsTimingFixed',
  random: 'insertsTimingRandom',
  full: 'insertsTimingFull'
};
const ZOOM: Record<InsertZoom, TranslationKey> = {
  alternate: 'insertsZoomAlternate',
  in: 'insertsZoomIn',
  out: 'insertsZoomOut',
  none: 'insertsZoomNone'
};
const STAGES: TranslationKey[] = [
  'insertsStageDownload',
  'insertsStageListen',
  'insertsStageClips'
];

const libraryClient: LibraryClient = {
  listFolderPage: (teamId, input) => teamApi.listFolderPage(teamId, input),
  getMaterialNote: (teamId, materialId, options) =>
    teamApi.getMaterialNote(teamId, materialId, options),
  materialUrl: async (teamId, materialId) => (await spaceMaterialUrl({ teamId, materialId })).url,
  mediaDuration: (url, signal) => browserMediaDuration(url, signal)
};

const RUN_ERROR_KEYS: Record<string, TranslationKey> = {
  INSERTS_OPTIONS_INVALID: 'insertsErrorOptions',
  INSERTS_CAPTIONS_EXPIRED: 'insertsErrorCaptions',
  INSERTS_CAPTIONS_SIZE: 'insertsErrorCaptions',
  INSERTS_SOURCE_NOT_VIDEO: 'insertsErrorSource',
  INSERTS_CLIP_UNAVAILABLE: 'insertsErrorClip',
  INSERTS_HOOK_TOO_SHORT: 'insertsErrorHookShort',
  INSERTS_PLACEMENT_PAST_END: 'insertsErrorPastEnd',
  INSERTS_RENDER_FAILED: 'insertsErrorRender',
  AGENT_UPDATE_REQUIRED: 'insertsAgentUpdate'
};

function usableSpaces(teams: readonly TeamContextSnapshot[]): TeamContextSnapshot[] {
  return teams.filter(team => team.storageBackend === 'r2' && team.permissions.process);
}

export default function InsertsPage() {
  const { t, language } = useI18n();
  const { teams, activeTeamId } = useTeam();
  const { connection, connectedOnce, toolContracts } = useAgentStatus();
  const entering = usePageEntrance();
  const id = useId();
  const spaces = useMemo(() => usableSpaces(teams), [teams]);
  const [teamId, setTeamId] = useState<string | null>(null);
  const space =
    spaces.find(entry => entry.id === teamId) ??
    spaces.find(entry => entry.id === activeTeamId) ??
    spaces[0] ??
    null;

  const [setup, setSetup] = useState<InsertsSetup>(INITIAL_SETUP);
  const [picking, setPicking] = useState<null | 'folder' | 'hook' | 'music' | 'destination'>(null);
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [reading, setReading] = useState<{
    stage: number;
    clips: number;
    /** How far the current download or listening is, 0–1. */
    fraction?: number;
  } | null>(null);
  const [plans, setPlans] = useState<InsertsVariationPlan[] | null>(null);
  const [planning, setPlanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [variation, setVariation] = useState('0');
  const [exports, setExports] = useState<Record<number, ExportState>>({});
  const [rhythmOpen, setRhythmOpen] = useState(false);
  // A change that would throw away a paid plan waits here for a yes.
  const [pending, setPending] = useState<(() => void) | null>(null);
  const abort = useRef<AbortController | null>(null);
  // Where focus goes once the next render is on screen: the plan button, then the variations.
  const focusTo = useRef<string | null>(null);

  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    const node = focusTo.current && document.getElementById(focusTo.current);
    focusTo.current = null;
    if (node) (node.querySelector<HTMLElement>('[aria-selected="true"]') ?? node).focus();
  });

  const agentTooOld = connection === 'connected' && !insertsExportSupported(toolContracts);
  const agentReady = connection === 'connected' && !agentTooOld;
  const busy = Boolean(reading) || planning;

  // What a change undoes depends on what it touches (job.ts `setupImpact`): the reading,
  // the plan, or nothing. A new plan needs a new key: the old one answers with the old plan.
  const apply = (next: InsertsSetup) => {
    const impact = setupImpact(setup, next);
    setSetup(next);
    setError(null);
    if (!impact) return;
    setPlans(null);
    setExports({});
    setPrepared(current =>
      impact === 'read' || !current ? null : { ...current, jobKey: newJobKey() }
    );
  };
  const confirmed = (run: () => void, impact: unknown) => {
    if (plans && impact) setPending(() => run);
    else run();
  };
  const update = (patch: Partial<InsertsSetup>) => {
    if (busy) return;
    const next = { ...setup, ...patch };
    confirmed(() => apply(next), setupImpact(setup, next));
  };
  const changeSpace = (next: string) => {
    if (busy) return;
    confirmed(() => {
      setTeamId(next);
      apply({
        ...setup,
        voice: null,
        folders: [],
        hook: { ...setup.hook, folder: null },
        music: null,
        destination: null
      });
    }, true);
  };

  const missing = missingToRead(setup);
  const ready = Boolean(space) && missing.length === 0 && agentReady && !busy;

  // ------------------------------------------------------------ 2. reading

  const read = async () => {
    if (!space || !setup.voice) return;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setError(null);
    setPrepared(null);
    setPlans(null);
    setExports({});
    setReading({ stage: 0, clips: 0 });
    const teamIdNow = space.id;
    let clipsRead = 0;
    const onClip = () => {
      clipsRead += 1;
      setReading(current => current && { ...current, clips: clipsRead });
    };
    try {
      const voice = await spaceMaterialUrl({ teamId: teamIdNow, materialId: setup.voice.id });
      const contentKey = voice.facts.contentId;
      if (!contentKey) throw new Error('NOT_FOUND');
      const grant = await teamApi.requestDownload(teamIdNow, setup.voice.id, 'agent');
      if (grant.kind !== 'agent') throw new Error('AGENT_UPDATE_REQUIRED');
      const names = distinctFolderNames(setup.folders.map(folder => folder.name));
      const limit = Math.min(
        INSERTS_FOLDER_CLIP_LIMIT,
        Math.max(10, Math.floor(INSERTS_JOB_CLIP_LIMIT / Math.max(1, setup.folders.length)))
      );
      const folderReads = setup.folders.map((folder, index) =>
        loadLibraryFolder({
          client: libraryClient,
          teamId: teamIdNow,
          folderId: folder.id,
          folderName: names[index],
          accept: isClipRow,
          limit,
          signal: controller.signal,
          onClip
        })
      );
      const hookRead =
        setup.hook.source === 'folder' && setup.hook.folder
          ? loadLibraryFolder({
              client: libraryClient,
              teamId: teamIdNow,
              folderId: setup.hook.folder.id,
              folderName: '__hooks',
              accept: isClipRow,
              limit: 60,
              signal: controller.signal,
              onClip
            })
          : null;
      const musicRead = setup.music
        ? loadLibraryFolder({
            client: libraryClient,
            teamId: teamIdNow,
            folderId: setup.music.id,
            folderName: '__music',
            accept: (row: TeamMaterialRow) => isMusicRow(row),
            limit: 40,
            signal: controller.signal,
            onClip
          })
        : null;
      const [analysis, folders, hooks, music] = await Promise.all([
        analyzeVoiceover(
          { contentKey, transfer: { transferUrl: grant.transferUrl, grant: grant.grant } },
          progress =>
            setReading(current => {
              if (!current) return current;
              // The agent counts one scale: the download is its first 30, listening the rest.
              return progress.stage === 'listening'
                ? { ...current, stage: 1, fraction: (progress.progress - 30) / 70 }
                : { ...current, stage: 0, fraction: progress.progress / 30 };
            }),
          controller.signal
        ).then(done => {
          setReading(current => current && { ...current, stage: 2, fraction: undefined });
          return done;
        }),
        Promise.all(folderReads),
        hookRead,
        musicRead
      ]);
      const clips = folders.flatMap(folder => folder.clips);
      if (clips.length === 0) throw new Error('INSERTS_NO_CLIPS');
      setPrepared({
        analysis,
        voiceUrl: voice.url,
        folders: names.map(name => ({ name })),
        clips,
        hooks: hooks?.clips ?? [],
        music: music?.clips ?? [],
        truncated: folders.some(folder => folder.truncated)
          ? limit
          : hooks?.truncated
            ? 60
            : music?.truncated
              ? 40
              : 0,
        unreadable: [...folders, hooks, music].reduce(
          (sum, folder) => sum + (folder?.unreadable ?? 0),
          0
        ),
        jobKey: newJobKey()
      });
      focusTo.current = `${id}b`;
    } catch (caught) {
      if (controller.signal.aborted) return;
      setError(readingError(caught));
    } finally {
      if (abort.current === controller) setReading(null);
    }
  };

  const readingError = (caught: unknown) => {
    const code = caught instanceof Error ? caught.message : '';
    if (code === 'INSERTS_NO_CLIPS') return t('insertsNoClips');
    if (RUN_ERROR_KEYS[code]) return t(RUN_ERROR_KEYS[code]);
    if (/^[A-Z_]+$/u.test(code) && code.startsWith('INSERTS_')) return t('insertsErrorAnalyze');
    return teamErrorMessageFor(caught, t);
  };

  // ------------------------------------------------------------ 3. the plan

  const timing = useMemo(() => slotTiming(setup), [setup]);
  const slots = useMemo(
    () =>
      prepared
        ? buildInsertSlots(
            prepared.analysis.words,
            prepared.analysis.durationMs,
            timing,
            DEFAULT_INSERTS_SETTINGS.seed
          )
        : [],
    [prepared, timing]
  );
  const price = prepared ? insertsJobPrice(prepared.analysis.durationMs, setup.variations) : null;

  const plan = async () => {
    if (!prepared || price === null || slots.length === 0) return;
    setPlanning(true);
    setError(null);
    // Descriptions are read now: editing one asks for a new plan, not a new reading.
    const folders: InsertFolder[] = prepared.folders.map(({ name }, index) => {
      const description = setup.folders[index]?.description.trim();
      return description ? { name, description } : { name };
    });
    try {
      const answer = await planInserts(
        {
          folders,
          slots: slots.map(slot => ({
            index: slot.index,
            phrase: slot.phrase,
            atSeconds: Math.round(slot.startMs / 100) / 10
          })),
          wish: setup.wish.trim(),
          ...(prepared.analysis.language ? { language: prepared.analysis.language } : {}),
          jobKey: prepared.jobKey,
          voiceoverMs: prepared.analysis.durationMs,
          variations: setup.variations,
          expectedPrice: price
        },
        folders
      );
      void refreshCredits();
      const assignments = allocateInsertFolders(slots, answer.plan, folders);
      const journal = setup.rememberAcrossJobs && space ? readJournal(space.id) : [];
      setPlans(
        planInsertsVariations({
          slots,
          assignments,
          clips: prepared.clips.map(entry => entry.clip),
          hooks: prepared.hooks.map(entry => entry.clip),
          music: prepared.music.map(entry => entry.clip),
          settings: {
            ...DEFAULT_INSERTS_SETTINGS,
            timing,
            zoom: setup.zoom,
            memory: setup.rememberAcrossJobs ? 'global' : 'job',
            hook: setup.hook,
            music: { ...DEFAULT_INSERT_MUSIC, enabled: prepared.music.length > 0 },
            wish: setup.wish,
            variations: setup.variations,
            seed: Date.now() % 1_000_000
          },
          journal,
          now: Date.now()
        })
      );
      setVariation('0');
      setExports({});
      focusTo.current = `${id}w`;
    } catch (caught) {
      void refreshCredits();
      // Refunded on the server, and its key is closed there: the next press needs a new one.
      const refunded = PLAN_REFUNDED[teamErrorCodeOf(caught) ?? ''];
      if (refunded) setPrepared(current => current && { ...current, jobKey: newJobKey() });
      setError(refunded ? t(refunded) : teamErrorMessageFor(caught, t));
    } finally {
      setPlanning(false);
    }
  };

  // ------------------------------------------------------------ 4. the editor and export

  const everyClip = useMemo(() => {
    const map = new Map<string, LibraryClip>();
    for (const entry of [
      ...(prepared?.clips ?? []),
      ...(prepared?.hooks ?? []),
      ...(prepared?.music ?? [])
    ])
      map.set(entry.clip.key, entry);
    return map;
  }, [prepared]);
  const clipByKey = useMemo(
    () => new Map([...everyClip].map(([key, entry]) => [key, entry.clip] as const)),
    [everyClip]
  );
  const hookPool = useMemo(
    () =>
      insertHookPool(
        (prepared?.hooks ?? []).map(entry => entry.clip),
        (prepared?.clips ?? []).map(entry => entry.clip)
      ),
    [prepared]
  );

  const sourceFor = (plan: InsertsVariationPlan): InsertsEditorSource | null => {
    if (!prepared) return null;
    const { analysis } = prepared;
    const hook = variationHook(plan, setup.hook, clipByKey, analysis.durationMs);
    const music = plan.music ? everyClip.get(plan.music.clipKey) : undefined;
    return {
      frame: { mainMs: analysis.durationMs },
      width: evenSide(analysis.width),
      height: evenSide(analysis.height),
      mainUrl: prepared.voiceUrl,
      words: analysis.words as InsertWord[],
      placements: plan.placements,
      clips: prepared.clips.map(entry => entry.clip),
      clipUrl: key => everyClip.get(key)?.url ?? null,
      hook: hook && { ...hook, folder: setup.hook.folder?.name ?? '' },
      hooks: hookPool,
      hookText: setup.hook.text,
      music:
        music && plan.music
          ? {
              url: music.url,
              name: music.name,
              offsetMs: plan.music.offsetMs,
              durationMs: music.clip.durationMs
            }
          : null
    };
  };

  const runExport = async (
    index: number,
    plan: InsertsVariationPlan,
    result: InsertsEditorExport
  ) => {
    const destination = setup.destination;
    if (!destination) {
      setExports(current => ({
        ...current,
        [index]: { state: 'failed', message: t('insertsDestinationMissing') }
      }));
      return;
    }
    if (!space || !setup.voice || !prepared) return;
    const teamIdNow = space.id;
    setExports(current => ({ ...current, [index]: { state: 'running' } }));
    try {
      const { hook } = result;
      const music = plan.music
        ? { clipKey: plan.music.clipKey, offsetMs: plan.music.offsetMs }
        : null;
      const keys = clipsOfExport({ placements: result.placements, hook, music });
      const transfers = new Map<string, AgentTransfer>();
      for (const key of keys) {
        const grant = await teamApi.requestDownload(teamIdNow, key, 'agent');
        if (grant.kind !== 'agent') throw new Error('AGENT_UPDATE_REQUIRED');
        transfers.set(key, { transferUrl: grant.transferUrl, grant: grant.grant });
      }
      const captionsId = result.captionTrack
        ? await uploadCaptions(
            result.captionTrack,
            evenSide(prepared.analysis.width),
            evenSide(prepared.analysis.height)
          )
        : null;
      const options = exportRunOptions({
        placements: result.placements,
        hook,
        music,
        voiceVolume: result.voiceVolume,
        musicVolume: result.musicVolume,
        captionsId,
        transfers
      });
      const outputName = exportOutputName(
        setup.voice.name,
        index,
        plans?.length ?? 1,
        t('insertsOutputLabel')
      );
      // Several variations go to one folder; a name already there gets a number, never a refusal.
      const started = await teamApi.startProcess({
        teamId: teamIdNow,
        materialId: setup.voice.id,
        toolId: 'inserts',
        optionsSummary: { inserts: result.placements.length, variation: index + 1 },
        destinationFolderId: destination.id,
        outputName,
        conflictMode: 'keep_both',
        idempotencyKey: crypto.randomUUID(),
        agentContractVersion: 1,
        toolContractVersion: toolContracts.inserts ?? 0
      });
      const outcome = await startTeamAgentProcess({
        operationId: started.operationId,
        toolId: 'inserts',
        options,
        sourceGrant: started.sourceGrant,
        finalizeGrant: started.finalizeGrant
      });
      if (outcome.state !== 'succeeded') throw new Error('INSERTS_RENDER_FAILED');
      appendJournal(
        teamIdNow,
        exportUses({ placements: result.placements, hook, music, now: Date.now() })
      );
      setExports(current => ({ ...current, [index]: { state: 'done', name: outputName } }));
    } catch (caught) {
      const code = caught instanceof Error ? caught.message : '';
      const message = RUN_ERROR_KEYS[code]
        ? t(RUN_ERROR_KEYS[code])
        : teamErrorMessageFor(caught, t);
      setExports(current => ({ ...current, [index]: { state: 'failed', message } }));
    }
  };

  // ------------------------------------------------------------ the page

  const enter = entering ? ' page-enter' : '';
  // The first answer from Soty is not a warning: wait for it as the other tools do.
  if (!connectedOnce && (connection === 'checking' || connection === 'connecting'))
    return (
      <main className={`workspace compact-state${enter}`}>
        <Spinner size="md" />
        <span>{t('connectingAgent')}</span>
      </main>
    );

  const needsUpdate = connection === 'agent_update_required' || agentTooOld;
  if (needsUpdate || (!connectedOnce && connection !== 'connected'))
    return (
      <main className={`workspace${enter}`}>
        <AgentLockedState
          titleAs="h2"
          title={t('insertsPageTitle')}
          subject={t('insertsPageTitle')}
          description={t(needsUpdate ? 'insertsAgentUpdate' : 'insertsAgentNeeded')}
          secondary={!needsUpdate && <ReconnectAction surface="home" size="md" />}
        />
      </main>
    );

  const heading = (
    <header className="page-heading">
      <div>
        <h2>{t('insertsPageTitle')}</h2>
        <p className="prose">{t('insertsPageLead')}</p>
      </div>
    </header>
  );

  if (spaces.length === 0)
    return (
      <main className={`workspace inserts-page${enter}`}>
        {heading}
        <EmptyState
          title={t('insertsNoSpaces')}
          description={t('insertsNoSpacesHelp')}
          action={
            <Button color="primary" onClick={() => navigateTo('/team')}>
              {t('teamWorkspace')}
            </Button>
          }
        />
      </main>
    );

  const tip = (key: TranslationKey) => <HelpTip label={t(key)}>{t(key)}</HelpTip>;
  const seconds = t('secondsUnit');
  const fromFolder = setup.hook.source === 'folder';
  const tooLong = timing.mode === 'fixed' && timing.durationSeconds > timing.everySeconds;
  const pickButton = (name: string | undefined, target: typeof picking) => (
    <Button
      variant="outline"
      color="neutral"
      leading={<FolderOpen size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
      onClick={() => setPicking(target)}
    >
      {name ?? t('insertsChooseFolder')}
    </Button>
  );

  return (
    <main className={`workspace inserts-page${enter}`}>
      {heading}

      {connection !== 'connected' && (
        <Alert
          color="neutral"
          variant="subtle"
          live="alert"
          title={t('linkConnectSoty')}
          action={<ReconnectAction surface="home" />}
        >
          {t('insertsAgentNeeded')}
        </Alert>
      )}

      <Card as="section" role="panel" title={t('insertsSettings')} titleId={`${id}s`}>
        <fieldset className="inserts-fieldset" disabled={busy}>
          {spaces.length > 1 && (
            <FormField label={t('insertsSpace')} htmlFor={`${id}sp`}>
              <Select
                id={`${id}sp`}
                value={space?.id ?? ''}
                options={spaces.map(entry => ({ value: entry.id, label: entry.name }))}
                onChange={changeSpace}
              />
            </FormField>
          )}

          <FormField label={t('insertsVoiceover')} required>
            {space && (
              <TaskAttachmentPicker
                teamId={space.id}
                attachedMaterialIds={new Set()}
                single
                accept={material => material.category === 'video'}
                title={t('insertsVoiceover')}
                confirmLabel={() => t('insertsPick')}
                onAdd={([chosen]) =>
                  chosen && update({ voice: { id: chosen.id, name: chosen.name } })
                }
                trigger={open => (
                  <Button
                    variant="outline"
                    color="neutral"
                    leading={
                      <Clapperboard size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    }
                    onClick={open}
                  >
                    {setup.voice?.name ?? t('insertsChooseVoiceover')}
                  </Button>
                )}
              />
            )}
          </FormField>

          <FormField label={t('insertsFolders')} hint={tip('insertsFoldersHelp')} required>
            <ul className="inserts-folders">
              {setup.folders.map((folder, index) => (
                <li key={folder.id} className="inserts-folder">
                  <Folder size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  <span className="inserts-folder-name">{folder.name}</span>
                  <Input
                    size="sm"
                    value={folder.description}
                    maxLength={160}
                    aria-label={t('insertsFolderDescription', { name: folder.name })}
                    placeholder={t('insertsFolderDescriptionPlaceholder')}
                    onChange={event =>
                      update({
                        folders: setup.folders.map((entry, at) =>
                          at === index ? { ...entry, description: event.target.value } : entry
                        )
                      })
                    }
                  />
                  <IconButton
                    label={t('insertsRemoveFolder', { name: folder.name })}
                    onClick={() =>
                      update({ folders: setup.folders.filter((_, at) => at !== index) })
                    }
                  >
                    <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  </IconButton>
                </li>
              ))}
            </ul>
            {setup.folders.length < INSERTS_MAX_FOLDERS && (
              <Button
                size="sm"
                variant="outline"
                color="neutral"
                leading={<Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                onClick={() => setPicking('folder')}
              >
                {t('insertsAddFolder')}
              </Button>
            )}
          </FormField>

          <FormField label={t('insertsWish')} hint={tip('insertsWishHelp')} htmlFor={`${id}wi`}>
            <Textarea
              id={`${id}wi`}
              rows={2}
              maxLength={400}
              value={setup.wish}
              placeholder={t('insertsWishPlaceholder')}
              onChange={event => update({ wish: event.target.value })}
            />
          </FormField>

          <div className="inserts-row">
            <FormField label={t('insertsVariations')} htmlFor={`${id}v`}>
              <InputNumber
                id={`${id}v`}
                value={setup.variations}
                min={1}
                max={INSERTS_MAX_VARIATIONS}
                step={1}
                steppers
                stepUpLabel={t('insertsMoreVariations')}
                stepDownLabel={t('insertsFewerVariations')}
                onChange={value =>
                  update({
                    variations: Math.min(
                      INSERTS_MAX_VARIATIONS,
                      Math.max(1, Math.round(value || 1))
                    )
                  })
                }
              />
            </FormField>
            <Switch
              label={t('insertsMemory')}
              checked={setup.rememberAcrossJobs}
              onChange={rememberAcrossJobs => update({ rememberAcrossJobs })}
            />
          </div>

          <Accordion
            openIds={new Set(rhythmOpen ? ['inserts-rhythm'] : [])}
            onToggle={() => setRhythmOpen(open => !open)}
            items={[
              {
                id: 'inserts-rhythm',
                title: t('insertsRhythm'),
                aside: [
                  t(TIMING[setup.timing.mode]),
                  setup.timing.mode !== 'random' && `${setup.timing.everySeconds} ${seconds}`,
                  t(ZOOM[setup.zoom])
                ]
                  .filter(Boolean)
                  .join(' · '),
                content: (
                  <div className="inserts-fieldset">
                    <div className="inserts-row">
                      <FormField label={t('insertsTiming')} hint={tip('insertsTimingHelp')}>
                        <SegmentedControl<InsertTimingMode>
                          label={t('insertsTiming')}
                          value={setup.timing.mode}
                          options={(Object.keys(TIMING) as InsertTimingMode[]).map(value => ({
                            value,
                            label: t(TIMING[value])
                          }))}
                          onChange={mode => update({ timing: { ...setup.timing, mode } })}
                        />
                      </FormField>
                      {setup.timing.mode !== 'random' && (
                        <FormField label={t('insertsEvery')} htmlFor={`${id}e`}>
                          <InputNumber
                            id={`${id}e`}
                            suffix={seconds}
                            value={setup.timing.everySeconds}
                            min={1}
                            max={60}
                            step={0.5}
                            onChange={value =>
                              update({ timing: { ...setup.timing, everySeconds: value || 1 } })
                            }
                          />
                        </FormField>
                      )}
                      {setup.timing.mode === 'fixed' && (
                        <FormField
                          label={t('insertsDuration')}
                          htmlFor={`${id}d`}
                          error={tooLong ? t('insertsDurationTooLong') : undefined}
                        >
                          <InputNumber
                            id={`${id}d`}
                            suffix={seconds}
                            invalid={tooLong}
                            value={setup.timing.durationSeconds}
                            min={0.6}
                            max={30}
                            step={0.5}
                            onChange={value =>
                              update({ timing: { ...setup.timing, durationSeconds: value || 1 } })
                            }
                          />
                        </FormField>
                      )}
                      <FormField
                        label={t('insertsLeadIn')}
                        hint={tip('insertsLeadInHelp')}
                        htmlFor={`${id}l`}
                      >
                        <InputNumber
                          id={`${id}l`}
                          suffix={seconds}
                          value={setup.timing.leadInSeconds}
                          min={0}
                          max={30}
                          step={0.5}
                          onChange={value =>
                            update({ timing: { ...setup.timing, leadInSeconds: value || 0 } })
                          }
                        />
                      </FormField>
                    </div>
                    <FormField label={t('insertsZoom')} hint={tip('insertsZoomHelp')}>
                      <SegmentedControl<InsertZoom>
                        label={t('insertsZoom')}
                        value={setup.zoom}
                        options={(Object.keys(ZOOM) as InsertZoom[]).map(value => ({
                          value,
                          label: t(ZOOM[value])
                        }))}
                        onChange={zoom => update({ zoom })}
                      />
                    </FormField>
                  </div>
                )
              }
            ]}
          />

          <FormField label={t('insertsHook')} help={fromFolder ? t('insertsHookNotes') : undefined}>
            <SegmentedControl<'none' | 'folder'>
              label={t('insertsHook')}
              value={fromFolder ? 'folder' : 'none'}
              options={[
                { value: 'none', label: t('insertsHookNone') },
                { value: 'folder', label: t('insertsHookFolder') }
              ]}
              onChange={source => update({ hook: { ...setup.hook, source } })}
            />
          </FormField>
          {fromFolder && (
            <div className="inserts-row">
              <FormField label={t('insertsHookFolderLabel')} required>
                {pickButton(setup.hook.folder?.name, 'hook')}
              </FormField>
              <FormField
                label={t('insertsHookSeconds')}
                htmlFor={`${id}h`}
                help={t('insertsHookFirst')}
              >
                <InputNumber
                  id={`${id}h`}
                  suffix={seconds}
                  value={setup.hook.durationSeconds}
                  min={0.5}
                  max={INSERT_HOOK_MAX_SECONDS}
                  step={0.5}
                  onChange={value =>
                    update({ hook: { ...setup.hook, durationSeconds: value || 3 } })
                  }
                />
              </FormField>
              <FormField label={t('insertsHookText')} htmlFor={`${id}t`}>
                <Input
                  id={`${id}t`}
                  value={setup.hook.text}
                  maxLength={120}
                  placeholder={t('insertsHookTextPlaceholder')}
                  onChange={event => update({ hook: { ...setup.hook, text: event.target.value } })}
                />
              </FormField>
            </div>
          )}

          <div className="inserts-row">
            <FormField label={t('insertsMusic')}>
              <div className="inserts-pick">
                {pickButton(setup.music?.name, 'music')}
                {setup.music && (
                  <IconButton label={t('insertsMusicOff')} onClick={() => update({ music: null })}>
                    <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  </IconButton>
                )}
              </div>
            </FormField>
            <FormField label={t('insertsDestination')}>
              {pickButton(setup.destination?.name, 'destination')}
            </FormField>
          </div>
        </fieldset>

        <div className="inserts-pick">
          <Button
            color={prepared ? 'neutral' : 'primary'}
            variant={prepared ? 'outline' : 'solid'}
            disabled={!ready}
            onClick={() => confirmed(() => void read(), true)}
          >
            {t('insertsPrepare')}
          </Button>
          {reading && (
            <Button
              variant="ghost"
              color="neutral"
              onClick={() => {
                abort.current?.abort();
                setReading(null);
              }}
            >
              {t('cancel')}
            </Button>
          )}
        </div>
        {missing.length > 0 && (
          <p className="inserts-muted">
            {t('insertsMissing', { missing: missing.map(key => t(key)).join(', ') })}
          </p>
        )}
        {reading && (
          <StageProgress
            label={t(STAGES[reading.stage])}
            detail={[
              reading.fraction !== undefined && `${Math.round(reading.fraction * 100)}%`,
              t('insertsClipsRead', { count: reading.clips })
            ]
              .filter(Boolean)
              .join(' · ')}
            stepsLabel={t('insertsPrepare')}
            stages={STAGES.map((key, index) => ({
              id: key,
              label: t(key),
              state:
                index < reading.stage ? 'complete' : index === reading.stage ? 'active' : 'pending',
              fraction: index === reading.stage ? reading.fraction : undefined
            }))}
          />
        )}
      </Card>

      {error && (
        <Alert color="error" variant="soft" live="alert">
          {error}
        </Alert>
      )}

      {prepared && (
        <Card as="section" title={t('insertsPlanSection')} titleId={`${id}p`}>
          <p role="status">
            {t('insertsReady', {
              length: formatLength(prepared.analysis.durationMs),
              words: prepared.analysis.words.length,
              clips: prepared.clips.length,
              slots: slots.length
            })}
          </p>
          {prepared.truncated > 0 && (
            <p className="inserts-muted">{t('insertsTruncated', { limit: prepared.truncated })}</p>
          )}
          {prepared.unreadable > 0 && (
            <p className="inserts-muted">
              {t('insertsUnreadable', { count: prepared.unreadable })}
            </p>
          )}
          {slots.length === 0 && (
            <Alert color="warning" variant="soft" live="status">
              {t('insertsNoRoom')}
            </Alert>
          )}
          {!plans && (
            <>
              <div className="inserts-pick">
                <Button
                  id={`${id}b`}
                  color="primary"
                  loading={planning}
                  disabled={planning || price === null || slots.length === 0}
                  onClick={() => void plan()}
                >
                  {planning
                    ? t('insertsPlanning')
                    : t('insertsPlanButton', {
                        price: t(creditsCountKey(language, price ?? 0), { count: price ?? 0 })
                      })}
                </Button>
              </div>
              <p className="inserts-muted">{t('insertsPlanNote')}</p>
            </>
          )}
        </Card>
      )}

      {plans && plans.length > 0 && (
        <Card
          as="section"
          id={`${id}w`}
          tabIndex={-1}
          title={t('insertsVariations')}
          titleId={`${id}x`}
        >
          {plans.length > 1 && (
            <Tabs
              label={t('insertsVariations')}
              value={variation}
              items={plans.map((_, index) => {
                const state = exports[index]?.state;
                return {
                  id: String(index),
                  label: t('insertsVariationTab', { number: index + 1 }),
                  icon:
                    state === 'done' ? (
                      <Check size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    ) : state === 'failed' ? (
                      <CircleAlert size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    ) : undefined
                };
              })}
              onChange={setVariation}
            />
          )}
          {/* One editor per variation, kept mounted so a tab switch keeps its edits; only the
              one on screen plays. */}
          {plans.map((entry, index) => {
            const source = sourceFor(entry);
            const status = exports[index] ?? IDLE;
            const shown = String(index) === variation;
            return (
              source && (
                <div key={index} hidden={!shown}>
                  <InsertsEditor
                    source={source}
                    initial={EDITOR_INITIAL}
                    active={shown}
                    exportStatus={status}
                    exporting={status.state === 'running'}
                    onExport={result => void runExport(index, entry, result)}
                  />
                </div>
              )
            );
          })}
        </Card>
      )}

      {pending && (
        <ConfirmDialog
          title={t('insertsDiscardTitle')}
          body={t('insertsDiscardBody')}
          confirmLabel={t('insertsDiscard')}
          cancelLabel={t('cancel')}
          onCancel={() => setPending(null)}
          onConfirm={() => {
            pending();
            setPending(null);
          }}
        />
      )}

      {space && picking && (
        <FolderPicker
          teamId={space.id}
          client={teamApi}
          allowRoot={picking === 'destination'}
          title={t(
            picking === 'destination'
              ? 'insertsDestination'
              : picking === 'music'
                ? 'insertsMusic'
                : picking === 'hook'
                  ? 'insertsHookFolderLabel'
                  : 'insertsFolders'
          )}
          onClose={() => setPicking(null)}
          onSelect={folder => {
            const chosen = { id: folder.id, name: folder.name };
            if (picking === 'folder') {
              if (!setup.folders.some(entry => entry.id === chosen.id))
                update({ folders: [...setup.folders, { ...chosen, description: '' }] });
            } else if (picking === 'hook') update({ hook: { ...setup.hook, folder: chosen } });
            else if (picking === 'music') update({ music: chosen });
            else update({ destination: chosen });
            setPicking(null);
          }}
        />
      )}
    </main>
  );
}

function formatLength(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
