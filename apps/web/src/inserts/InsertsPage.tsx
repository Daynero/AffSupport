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

import { useEffect, useMemo, useRef, useState } from 'react';
import { Clapperboard, Folder, FolderOpen, Plus, X } from 'lucide-react';
import {
  allocateInsertFolders,
  buildInsertSlots,
  DEFAULT_INSERT_HOOK,
  DEFAULT_INSERT_MUSIC,
  DEFAULT_INSERT_TIMING,
  DEFAULT_INSERTS_SETTINGS,
  INSERT_HOOK_MAX_SECONDS,
  INSERTS_MAX_FOLDERS,
  INSERTS_MAX_VARIATIONS,
  insertsExportSupported,
  insertsJobPrice,
  planInsertsVariations,
  type InsertCaptionStyle,
  type InsertFolder,
  type InsertHookSettings,
  type InsertsVariationPlan,
  type InsertTimingMode,
  type InsertWord,
  type InsertZoom,
  type TeamMaterialRow
} from '@video-compressor/shared';
import { useAgentStatus } from '../AgentContext';
import { startTeamAgentProcess } from '../api/client';
import { spaceMaterialUrl } from '../api/space-storage';
import { teamApi, type TeamContextSnapshot } from '../api/team';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import {
  Alert,
  Button,
  FormField,
  IconButton,
  Input,
  InputNumber,
  Progress,
  SegmentedControl,
  Switch,
  Tabs,
  Textarea
} from '../components/ui/index';
import { refreshCredits } from '../credits/store';
import { useI18n, type TranslationKey } from '../i18n';
import { FolderPicker } from '../team/catalog/FolderPicker';
import { teamErrorMessageFor } from '../team/errors';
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
  INSERTS_JOB_CLIP_LIMIT,
  isClipRow,
  isMusicRow,
  newJobKey,
  readJournal,
  variationHook
} from './job';
import {
  browserMediaDuration,
  loadLibraryFolder,
  type LibraryClient,
  type LibraryClip
} from './library';

type Picked = { id: string; name: string };
type ClipFolder = Picked & { description: string };

interface Setup {
  voice: Picked | null;
  folders: ClipFolder[];
  timing: typeof DEFAULT_INSERT_TIMING;
  zoom: InsertZoom;
  wish: string;
  variations: number;
  rememberAcrossJobs: boolean;
  captions: InsertCaptionStyle;
  hook: InsertHookSettings & { folder: Picked | null };
  music: Picked | null;
  destination: Picked | null;
}

const INITIAL_SETUP: Setup = {
  voice: null,
  folders: [],
  timing: DEFAULT_INSERT_TIMING,
  zoom: DEFAULT_INSERTS_SETTINGS.zoom,
  wish: '',
  variations: 2,
  rememberAcrossJobs: true,
  captions: DEFAULT_INSERTS_SETTINGS.captions,
  hook: { ...DEFAULT_INSERT_HOOK, folder: null },
  music: null,
  destination: null
};

/** What the reading step found: the voiceover and every clip the job may use. */
interface Prepared {
  analysis: VoiceoverAnalysis;
  voiceUrl: string;
  folders: InsertFolder[];
  clips: LibraryClip[];
  hooks: LibraryClip[];
  music: LibraryClip[];
  truncated: boolean;
  unreadable: number;
  jobKey: string;
}

type ExportState =
  | { state: 'idle' }
  | { state: 'running' }
  | { state: 'done'; name: string }
  | { state: 'failed'; message: string };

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
  const { t } = useI18n();
  const { teams, activeTeamId } = useTeam();
  const { connection, toolContracts } = useAgentStatus();
  const spaces = useMemo(() => usableSpaces(teams), [teams]);
  const [teamId, setTeamId] = useState<string | null>(null);
  const space =
    spaces.find(entry => entry.id === teamId) ??
    spaces.find(entry => entry.id === activeTeamId) ??
    spaces[0] ??
    null;

  const [setup, setSetup] = useState<Setup>(INITIAL_SETUP);
  const [picking, setPicking] = useState<null | 'folder' | 'hook' | 'music' | 'destination'>(null);
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [reading, setReading] = useState<{ percent: number; clips: number } | null>(null);
  const [plans, setPlans] = useState<InsertsVariationPlan[] | null>(null);
  const [planning, setPlanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [variation, setVariation] = useState('0');
  const [exports, setExports] = useState<Record<number, ExportState>>({});
  const abort = useRef<AbortController | null>(null);

  useEffect(() => () => abort.current?.abort(), []);

  const agentReady = connection === 'connected' && insertsExportSupported(toolContracts);
  const agentTooOld = connection === 'connected' && !insertsExportSupported(toolContracts);
  const update = (patch: Partial<Setup>) => {
    setSetup(current => ({ ...current, ...patch }));
    // Any change after reading means reading again: the plan was made for the old settings.
    setPrepared(null);
    setPlans(null);
    setExports({});
  };

  const changeSpace = (id: string) => {
    abort.current?.abort();
    setTeamId(id);
    setSetup(INITIAL_SETUP);
    setPrepared(null);
    setPlans(null);
    setExports({});
    setError(null);
  };

  const ready =
    Boolean(space && setup.voice && setup.destination && setup.folders.length > 0) &&
    agentReady &&
    !reading &&
    !planning &&
    (setup.hook.source !== 'folder' || Boolean(setup.hook.folder));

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
    setReading({ percent: 0, clips: 0 });
    const teamIdNow = space.id;
    let clipsRead = 0;
    const onClip = () => {
      clipsRead += 1;
      setReading(current => (current ? { ...current, clips: clipsRead } : current));
    };
    try {
      const voice = await spaceMaterialUrl({ teamId: teamIdNow, materialId: setup.voice.id });
      const contentKey = voice.facts.contentId;
      if (!contentKey) throw new Error('NOT_FOUND');
      const grant = await teamApi.requestDownload(teamIdNow, setup.voice.id, 'agent');
      if (grant.kind !== 'agent') throw new Error('AGENT_UPDATE_REQUIRED');
      const names = distinctFolderNames(setup.folders.map(folder => folder.name));
      const perFolder = Math.max(
        10,
        Math.floor(INSERTS_JOB_CLIP_LIMIT / Math.max(1, setup.folders.length))
      );
      const folderReads = setup.folders.map((folder, index) =>
        loadLibraryFolder({
          client: libraryClient,
          teamId: teamIdNow,
          folderId: folder.id,
          folderName: names[index],
          accept: isClipRow,
          limit: Math.min(perFolder, 120),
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
            setReading(current =>
              current ? { ...current, percent: Math.round(progress.progress) } : current
            ),
          controller.signal
        ),
        Promise.all(folderReads),
        hookRead,
        musicRead
      ]);
      const clips = folders.flatMap(folder => folder.clips);
      if (clips.length === 0) throw new Error('INSERTS_NO_CLIPS');
      setPrepared({
        analysis,
        voiceUrl: voice.url,
        folders: setup.folders.map((folder, index) => ({
          name: names[index],
          ...(folder.description.trim() ? { description: folder.description.trim() } : {})
        })),
        clips,
        hooks: hooks?.clips ?? [],
        music: music?.clips ?? [],
        truncated: [...folders, hooks, music].some(folder => folder?.truncated),
        unreadable: [...folders, hooks, music].reduce(
          (sum, folder) => sum + (folder?.unreadable ?? 0),
          0
        ),
        jobKey: newJobKey()
      });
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

  const timing = setup.timing;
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
    try {
      const answer = await planInserts(
        {
          folders: prepared.folders,
          slots: slots.map(slot => ({ index: slot.index, phrase: slot.phrase })),
          wish: setup.wish.trim(),
          ...(prepared.analysis.language ? { language: prepared.analysis.language } : {}),
          jobKey: prepared.jobKey,
          voiceoverMs: prepared.analysis.durationMs,
          variations: setup.variations,
          expectedPrice: price
        },
        prepared.folders
      );
      void refreshCredits();
      const assignments = allocateInsertFolders(slots, answer.plan, prepared.folders);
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
            captions: setup.captions,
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
    } catch (caught) {
      void refreshCredits();
      setError(teamErrorMessageFor(caught, t));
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

  const sourceFor = (plan: InsertsVariationPlan): InsertsEditorSource | null => {
    if (!prepared) return null;
    const { analysis } = prepared;
    const hook = variationHook(plan, setup.hook, clipByKey, analysis.durationMs);
    const hookUrl = hook ? everyClip.get(hook.clipKey)?.url : undefined;
    const music = plan.music ? everyClip.get(plan.music.clipKey) : undefined;
    return {
      frame: {
        mainMs: analysis.durationMs,
        hookMs: hook?.mode === 'prepend' ? hook.durationMs : 0
      },
      width: evenSide(analysis.width),
      height: evenSide(analysis.height),
      mainUrl: prepared.voiceUrl,
      words: analysis.words as InsertWord[],
      placements: plan.placements,
      clips: prepared.clips.map(entry => entry.clip),
      clipUrl: key => everyClip.get(key)?.url ?? null,
      hook: hook && hookUrl ? { ...hook, url: hookUrl } : null,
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
    if (!space || !setup.voice || !setup.destination || !prepared) return;
    const teamIdNow = space.id;
    setExports(current => ({ ...current, [index]: { state: 'running' } }));
    try {
      const hook = variationHook(plan, setup.hook, clipByKey, prepared.analysis.durationMs);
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
        destinationFolderId: setup.destination.id,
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

  if (spaces.length === 0) {
    return (
      <main className="page-container inserts-page">
        <InsertsHeader />
        <Alert color="neutral" variant="soft">
          {t('insertsNoSpaces')}
        </Alert>
      </main>
    );
  }

  const hookSeconds = setup.hook.durationSeconds;
  const timingMode = setup.timing.mode;
  const currentIndex = Number(variation);
  const currentPlan = plans?.[currentIndex] ?? null;
  const currentSource = currentPlan ? sourceFor(currentPlan) : null;
  const currentExport = exports[currentIndex] ?? { state: 'idle' };

  return (
    <main className="page-container inserts-page">
      <InsertsHeader />

      {connection !== 'connected' && (
        <Alert color="warning" variant="soft" live="status">
          {t('insertsAgentNeeded')}
        </Alert>
      )}
      {agentTooOld && (
        <Alert color="warning" variant="soft" live="status">
          {t('insertsAgentUpdate')}
        </Alert>
      )}

      <section className="inserts-setup" aria-label={t('insertsSettings')}>
        {spaces.length > 1 && (
          <FormField label={t('insertsSpace')}>
            <SegmentedControl
              label={t('insertsSpace')}
              value={space?.id ?? ''}
              options={spaces.map(entry => ({ value: entry.id, label: entry.name }))}
              onChange={changeSpace}
            />
          </FormField>
        )}

        <FormField label={t('insertsVoiceover')}>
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

        <FormField label={t('insertsFolders')} help={t('insertsFoldersHelp')}>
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
                  size="sm"
                  variant="ghost"
                  color="neutral"
                  label={t('insertsRemoveFolder', { name: folder.name })}
                  onClick={() => update({ folders: setup.folders.filter((_, at) => at !== index) })}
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

        <FormField label={t('insertsWish')}>
          <Textarea
            rows={2}
            maxLength={400}
            value={setup.wish}
            placeholder={t('insertsWishPlaceholder')}
            onChange={event => update({ wish: event.target.value })}
          />
        </FormField>

        <div className="inserts-row">
          <FormField label={t('insertsTiming')}>
            <SegmentedControl<InsertTimingMode>
              label={t('insertsTiming')}
              value={timingMode}
              options={[
                { value: 'fixed', label: t('insertsTimingFixed') },
                { value: 'random', label: t('insertsTimingRandom') },
                { value: 'full', label: t('insertsTimingFull') }
              ]}
              onChange={mode => update({ timing: { ...setup.timing, mode } })}
            />
          </FormField>
          {timingMode !== 'random' && (
            <FormField label={t('insertsEvery')}>
              <InputNumber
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
          {timingMode === 'fixed' && (
            <FormField label={t('insertsDuration')}>
              <InputNumber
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
          <FormField label={t('insertsLeadIn')}>
            <InputNumber
              value={setup.timing.leadInSeconds}
              min={0}
              max={30}
              step={0.5}
              onChange={value => update({ timing: { ...setup.timing, leadInSeconds: value || 0 } })}
            />
          </FormField>
        </div>

        <div className="inserts-row">
          <FormField label={t('insertsZoom')}>
            <SegmentedControl<InsertZoom>
              label={t('insertsZoom')}
              value={setup.zoom}
              options={[
                { value: 'alternate', label: t('insertsZoomAlternate') },
                { value: 'in', label: t('insertsZoomIn') },
                { value: 'out', label: t('insertsZoomOut') },
                { value: 'none', label: t('insertsZoomNone') }
              ]}
              onChange={zoom => update({ zoom })}
            />
          </FormField>
          <FormField label={t('insertsVariations')}>
            <InputNumber
              value={setup.variations}
              min={1}
              max={INSERTS_MAX_VARIATIONS}
              step={1}
              steppers
              onChange={value =>
                update({
                  variations: Math.min(INSERTS_MAX_VARIATIONS, Math.max(1, Math.round(value || 1)))
                })
              }
            />
          </FormField>
        </div>
        <Switch
          label={t('insertsMemory')}
          checked={setup.rememberAcrossJobs}
          onChange={rememberAcrossJobs => update({ rememberAcrossJobs })}
        />

        <FormField label={t('insertsHook')} help={t('insertsHookNotes')}>
          <SegmentedControl<'none' | 'folder'>
            label={t('insertsHook')}
            value={setup.hook.source === 'folder' ? 'folder' : 'none'}
            options={[
              { value: 'none', label: t('insertsHookNone') },
              { value: 'folder', label: t('insertsHookFolder') }
            ]}
            onChange={source => update({ hook: { ...setup.hook, source } })}
          />
        </FormField>
        {setup.hook.source === 'folder' && (
          <div className="inserts-row">
            <Button
              variant="outline"
              color="neutral"
              leading={<FolderOpen size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
              onClick={() => setPicking('hook')}
            >
              {setup.hook.folder?.name ?? t('insertsHookChoose')}
            </Button>
            <SegmentedControl<'prepend' | 'cover'>
              label={t('insertsHookMode')}
              value={setup.hook.mode}
              options={[
                { value: 'prepend', label: t('insertsHookModePrepend') },
                { value: 'cover', label: t('insertsHookModeCover') }
              ]}
              onChange={mode => update({ hook: { ...setup.hook, mode } })}
            />
            <FormField label={t('insertsHookSeconds')}>
              <InputNumber
                value={hookSeconds}
                min={0.5}
                max={INSERT_HOOK_MAX_SECONDS}
                step={0.5}
                onChange={value => update({ hook: { ...setup.hook, durationSeconds: value || 3 } })}
              />
            </FormField>
            <FormField label={t('insertsHookText')}>
              <Input
                value={setup.hook.text}
                maxLength={120}
                onChange={event => update({ hook: { ...setup.hook, text: event.target.value } })}
              />
            </FormField>
          </div>
        )}

        <div className="inserts-row">
          <FormField label={t('insertsMusic')}>
            <div className="inserts-row">
              <Button
                variant="outline"
                color="neutral"
                leading={
                  <FolderOpen size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                }
                onClick={() => setPicking('music')}
              >
                {setup.music?.name ?? t('insertsMusicChoose')}
              </Button>
              {setup.music && (
                <Button variant="ghost" color="neutral" onClick={() => update({ music: null })}>
                  {t('insertsMusicOff')}
                </Button>
              )}
            </div>
          </FormField>
          <FormField label={t('insertsDestination')}>
            <Button
              variant="outline"
              color="neutral"
              leading={<FolderOpen size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
              onClick={() => setPicking('destination')}
            >
              {setup.destination?.name ?? t('insertsDestinationChoose')}
            </Button>
          </FormField>
        </div>

        <div className="inserts-actions">
          <Button color="primary" disabled={!ready} onClick={() => void read()}>
            {t('insertsPrepare')}
          </Button>
          {reading && (
            <div className="inserts-reading">
              <Progress
                value={reading.percent}
                size="sm"
                label={t('insertsAnalyzing', { percent: reading.percent })}
                valueText={t('insertsAnalyzing', { percent: reading.percent })}
              />
              <span className="inserts-muted">
                {t('insertsAnalyzing', { percent: reading.percent })} ·{' '}
                {t('insertsClipsRead', { count: reading.clips })}
              </span>
            </div>
          )}
        </div>
      </section>

      {error && (
        <Alert color="error" variant="soft" live="alert">
          {error}
        </Alert>
      )}

      {prepared && (
        <section className="inserts-plan" aria-label={t('insertsPlanSection')}>
          <p>
            {t('insertsReady', {
              length: formatLength(prepared.analysis.durationMs),
              words: prepared.analysis.words.length,
              clips: prepared.clips.length,
              slots: slots.length
            })}
          </p>
          {prepared.truncated && <p className="inserts-muted">{t('insertsTruncated')}</p>}
          {prepared.unreadable > 0 && (
            <p className="inserts-muted">
              {t('insertsUnreadable', { count: prepared.unreadable })}
            </p>
          )}
          {!plans && (
            <Button
              color="primary"
              disabled={planning || price === null || slots.length === 0}
              onClick={() => void plan()}
            >
              {planning ? t('insertsPlanning') : t('insertsPlanButton', { price: price ?? 0 })}
            </Button>
          )}
        </section>
      )}

      {plans && plans.length > 0 && currentPlan && currentSource && (
        <section className="inserts-variations" aria-label={t('insertsVariations')}>
          {plans.length > 1 && (
            <Tabs
              label={t('insertsVariations')}
              value={variation}
              items={plans.map((_, index) => ({
                id: String(index),
                label: t('insertsVariationTab', { number: index + 1 })
              }))}
              onChange={setVariation}
            />
          )}
          <InsertsEditor
            key={`${prepared?.jobKey}:${currentIndex}`}
            source={currentSource}
            initial={{
              captions: setup.captions,
              captionLayout: DEFAULT_INSERTS_SETTINGS.captionLayout,
              voiceVolume: DEFAULT_INSERT_MUSIC.voiceVolume,
              musicVolume: DEFAULT_INSERT_MUSIC.musicVolume
            }}
            exporting={currentExport.state === 'running'}
            onExport={result => void runExport(currentIndex, currentPlan, result)}
          />
          {currentExport.state === 'running' && (
            <div className="inserts-reading">
              <Progress size="sm" label={t('insertsExporting')} />
              <span className="inserts-muted">{t('insertsExporting')}</span>
            </div>
          )}
          {currentExport.state === 'done' && (
            <Alert color="success" variant="soft" live="status">
              {t('insertsExported', { name: currentExport.name })}
            </Alert>
          )}
          {currentExport.state === 'failed' && (
            <Alert color="error" variant="soft" live="alert">
              {currentExport.message}
            </Alert>
          )}
        </section>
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
                  ? 'insertsHook'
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
            else setSetup(current => ({ ...current, destination: chosen }));
            setPicking(null);
          }}
        />
      )}
    </main>
  );
}

function InsertsHeader() {
  const { t } = useI18n();
  return (
    <header className="inserts-header">
      <h1>{t('insertsPageTitle')}</h1>
      <p className="inserts-muted">{t('insertsPageLead')}</p>
    </header>
  );
}

function formatLength(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
