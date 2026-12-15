/**
 * Auto inserts, a tool of the studio (studio/tools.ts): one voiceover from the space the
 * studio is open in, clips from its folders laid over it, a few differently cut variations,
 * rendered by the local app and saved back into the space.
 *
 * The page moves through four steps and keeps every earlier one on screen:
 * 1. settings: the voiceover, the clip folders, the rhythm, the hook, the music, where to save;
 * 2. reading: the local app reads the voiceover (length and every word), the browser reads the
 *    clips' lengths and notes from the space — nothing is downloaded yet, nothing is paid. A
 *    timed transcript of the voiceover in the space stands in for listening unless the person
 *    asks to listen again; one made here is saved to the space (transcript.tsx);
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
import { usePublishStudioActivity } from '../studio/activity';
import { studioAttempt } from './diagnostics';
import { grantOf, withGrant } from './grant';
import { useRenewedGrant } from './useRenewedGrant';
import { MovieProgress, type MovieJob, type MovieOutcome } from './MovieProgress';
import { Modal } from '../components/Modal';
import { StudioResults } from './StudioResults';
import type { MovieRecord } from './draft';
import { requestBody, startTeamAgentProcess } from '../api/client';
import { openDraft, resultHistory, type SaveState, type StudioDraft } from './draft';
import { privateCacheActor } from '../team/private-cache-scope';
import {
  spaceStorageApi,
  spaceMaterialOf,
  spaceMaterialUrl,
  spaceRootOf
} from '../api/space-storage';
import { teamApi } from '../api/team';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import { ReconnectAction } from '../components/ReconnectAction';
import {
  Accordion,
  Alert,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  FormField,
  HelpTip,
  IconButton,
  Input,
  InputNumber,
  SegmentedControl,
  Separator,
  Spinner,
  StageProgress,
  Switch,
  Tabs,
  Textarea
} from '../components/ui/index';
import { refreshCredits, useCredits } from '../credits/store';
import { creditsCountKey, useI18n, type TranslationKey } from '../i18n';
import { FolderPicker } from '../team/catalog/FolderPicker';
import { teamErrorCodeOf, teamErrorMessageFor } from '../team/errors';
import { TaskAttachmentPicker } from '../team/tasks/TaskAttachmentPicker';
import { buildTeamRoute } from '../team/routes';
import { useTeam } from '../team/TeamContext';
import {
  analyzeVoiceover,
  planInserts,
  uploadCaptions,
  type AgentTransfer,
  type InsertsPlanAnswer,
  type VoiceoverAnalysis
} from './api';
import { InsertsEditor, type InsertsEditorExport, type InsertsEditorSource } from './InsertsEditor';
import {
  activeGroups,
  appendJournal,
  clipBudgets,
  clipsOfExport,
  distinctFolderNames,
  evenSide,
  exportOutputName,
  exportRunOptions,
  exportUses,
  groupName,
  groupsOf,
  INSERTS_FOLDER_CLIP_LIMIT,
  INSERTS_JOB_CLIP_LIMIT,
  insertsPlanFailure,
  isClipRow,
  isMusicRow,
  mapLimited,
  missingToRead,
  newJobKey,
  INITIAL_SETUP,
  loadSetup,
  saveSetup,
  stablePlanKey,
  readJournal,
  refreshedFolders,
  setupImpact,
  slotTiming,
  variationHook,
  type InsertsGroup,
  type InsertsSetup
} from './job';
import {
  saveVoiceTranscript,
  TranscriptChoice,
  voiceAnalysis,
  voiceTranscript,
  type SpaceTranscript
} from './transcript';
import {
  browserMediaDuration,
  loadLibraryFolder,
  loadLibraryTree,
  scanLibraryTree,
  type LibraryClient,
  type LibraryClip
} from './library';

/** What the reading step found: the voiceover and every clip the job may use. */
interface Prepared {
  analysis: VoiceoverAnalysis;
  voiceUrl: string;
  /** When the read grant in the addresses runs out (grant.ts). */
  grantExpiresAt: string;
  /** The groups' names as the AI knows them; their descriptions are read at planning. */
  folders: (InsertFolder & { id: string })[];
  clips: LibraryClip[];
  hooks: LibraryClip[];
  music: LibraryClip[];
  /** A folder held more clips than it could bring. */
  truncated: boolean;
  unreadable: number;
  /** Salt of the plan key: empty until a key is spent on the server. */
  jobKey: string;
}

type ExportState =
  | { state: 'idle' }
  | { state: 'running' }
  | { state: 'done'; name: string; href?: string }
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
  combo: 'insertsZoomCombo',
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
  INSERTS_DESTINATION_MISSING: 'insertsDestinationMissing',
  AGENT_UPDATE_REQUIRED: 'insertsAgentUpdate'
};

type ScanResult = Awaited<ReturnType<typeof scanLibraryTree>>;
function FolderSummary({
  teamId,
  root,
  cache
}: {
  teamId: string;
  root: { id: string; name: string };
  cache: Map<string, ScanResult>;
}) {
  const { t } = useI18n();
  const { id, name } = root;
  const [result, setResult] = useState<ScanResult | null | undefined>(() => cache.get(id));
  useEffect(() => {
    if (cache.has(id)) return;
    const controller = new AbortController();
    const timer = setTimeout(
      () =>
        void scanLibraryTree({
          client: libraryClient,
          teamId,
          root: { id, name },
          accept: isClipRow,
          signal: controller.signal
        }).then(
          value => {
            if (controller.signal.aborted) return;
            cache.set(id, value);
            setResult(value);
          },
          () => {
            if (!controller.signal.aborted) setResult(null);
          }
        ),
      250
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [teamId, id, name, cache]);
  return (
    <span role="status">
      {t('studioNested')} ·{' '}
      {result === undefined
        ? t('studioScanning')
        : result === null
          ? t('studioScanFailed')
          : t('insertsScanFound', {
              folders: result.groups.length,
              clips: result.groups.reduce((sum, g) => sum + g.clips, 0)
            })}
      {result?.capped ? ' · ' + t('insertsScanCapped') : null}
    </span>
  );
}

export default function InsertsPage({ teamId }: { teamId: string }) {
  const scope = JSON.stringify([privateCacheActor(), teamId]);
  return <StudioProject key={scope} teamId={teamId} scope={scope} />;
}
function StudioProject({ teamId, scope }: { teamId: string; scope: string }) {
  const { t, language } = useI18n();
  const { status: balance } = useCredits(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { teams, notifyStateChanged, revision } = useTeam();
  const { connection, connectedOnce, toolContracts } = useAgentStatus();
  const id = useId();
  // The space is the studio's. Inserts read and write it through Soty storage and run a tool,
  // so a space on other storage, or one where this person may not run tools, has none.
  const space =
    teams.find(
      entry => entry.id === teamId && entry.storageBackend === 'r2' && entry.permissions.process
    ) ?? null;

  const [store] = useState(() => openDraft(scope));
  const [restore, setRestore] = useState(store.initial);
  const [setup, setSetup] = useState<InsertsSetup>(() => store.initial?.setup ?? loadSetup(scope));
  useEffect(() => {
    if (!setup.folders.some(f => !f.groups)) saveSetup(scope, setup);
  }, [scope, setup]);
  const [saved, setSaved] = useState<SaveState>('saved');
  const draft = useRef<StudioDraft | null>(null);
  const persist = () => {
    if (draft.current) setSaved(store.save(draft.current));
  };
  useEffect(() => {
    if (saved === 'saved') return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [saved]);

  const [picking, setPicking] = useState<null | 'folder' | 'hook' | 'music' | 'destination'>(null);
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [reading, setReading] = useState<{
    stage: number;
    clips: number;
    /** How far the current download or listening is, 0–1. */
    fraction?: number;
  } | null>(null);
  const [plans, setPlans] = useState<InsertsVariationPlan[] | null>(null);
  const [receipt, setReceipt] = useState<{ price: number; reused: boolean } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [planning, setPlanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exportHost, setExportHost] = useState<HTMLDivElement | null>(null);
  const [comparison, setComparison] = useState<{ index: number; time: number }>();
  const [variation, setVariation] = useState('0');
  const [exports, setExports] = useState<Record<number, ExportState>>({});
  const [openParts, setOpenParts] = useState<ReadonlySet<string>>(new Set());
  // The voiceover's transcript in the space: undefined until known.
  const [transcript, setTranscript] = useState<SpaceTranscript | null | undefined>();
  const [notSaved, setNotSaved] = useState(false);
  // A voiceover whose transcription went to the space from here is not sent there twice.
  const savedFor = useRef(new Set<string>());
  // A change that would throw away a paid plan waits here for a yes.
  const [pending, setPending] = useState<(() => void) | null>(null);
  const abort = useRef<AbortController | null>(null);
  // The searches of picked folders, by folder, and what each has found so far.
  const previewScans = useRef(new Map<string, ScanResult>());
  const scans = useRef(new Map<string, AbortController>());
  const [found, setFound] = useState<Record<string, [number, number]>>({});
  const [dialog, setDialog] = useState<{ index: number; result: InsertsEditorExport } | null>(null);
  const [target, setTarget] = useState<MovieJob['target']>('space');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<MovieRecord[]>(() => resultHistory(store.initial));
  const resultsButton = history.length > 0 && (
    <Button variant="ghost" onClick={() => setHistoryOpen(true)}>
      {t('studioResults')} · {history.length}
    </Button>
  );
  const [job, setJob] = useState<MovieJob | null>(null);
  const exporting = Object.values(exports).some(entry => entry.state === 'running') || !!job;
  const [flow] = useState(() => crypto.randomUUID());
  const movieTrace = useRef<ReturnType<typeof studioAttempt> | null>(null);
  const [preparing, setPreparing] = useState<{
    controller: AbortController;
    count: number;
    total: number;
  } | null>(null);
  const prepareController = useRef<AbortController | null>(null);
  const launch = useRef(false);
  useEffect(() => {
    if (saved !== 'saved') studioAttempt('draft', flow)(saved, 'failed');
  }, [saved, flow]);

  const activeJob = useRef<MovieJob | null>(null);
  const finishing = useRef(false);
  // Where focus goes once the next render is on screen: the plan button, then the variations.
  const focusTo = useRef<string | null>(null);

  useEffect(
    () => () => {
      prepareController.current?.abort();
      abort.current?.abort();
      for (const controller of scans.current.values()) controller.abort();
    },
    []
  );
  const voiceId = setup.voice?.id;
  useEffect(() => {
    setTranscript(undefined);
    if (!voiceId) return;
    let live = true;
    voiceTranscript(teamId, voiceId).then(
      found => live && setTranscript(found),
      // No transcript to reuse: the page transcribes the voice itself.
      () => undefined
    );
    return () => {
      live = false;
    };
  }, [teamId, voiceId]);
  useEffect(() => {
    const node = focusTo.current ? document.getElementById(focusTo.current) : null;
    focusTo.current = null;
    if (node?.id === id + 'back') node.scrollIntoView?.({ block: 'center' });
    if (node && node.id === id + 'w') node.scrollIntoView?.({ block: 'start' });
    if (node) (node.querySelector<HTMLElement>('[aria-selected="true"]') ?? node).focus();
  });

  const agentTooOld = connection === 'connected' && !insertsExportSupported(toolContracts);
  const agentReady = connection === 'connected' && !agentTooOld;
  const busy = Boolean(reading) || planning;
  const [movieLabel, setMovieLabel] = useState('');
  usePublishStudioActivity(
    scope,
    reading
      ? t(STAGES[reading.stage])
      : planning
        ? t('insertsPlanning')
        : exporting
          ? movieLabel || t('studioPrepare')
          : ''
  );

  useEffect(() => {
    if (!busy) return;
    const start = Date.now();
    const timer = setInterval(() => setElapsed(Date.now() - start), 1000);
    return () => clearInterval(timer);
  }, [busy]);

  // What a change undoes depends on what it touches (job.ts `setupImpact`): the reading,
  // the plan, or nothing. A new plan needs a new key: the old one answers with the old plan.
  const apply = (next: InsertsSetup) => {
    const impact = setupImpact(setup, next);
    setRestore(null);
    setSetup(next);
    setError(null);
    if (!impact) {
      if (draft.current && plans) {
        draft.current.setup = next;
        persist();
      }
      return;
    }
    setPlans(null);
    setExports({});
    setPrepared(current => (impact === 'read' || !current ? null : current));
  };
  const confirmed = (run: () => void, impact: unknown) => {
    if (plans && impact) setPending(() => run);
    else run();
  };
  const update = (patch: Partial<InsertsSetup>, then?: () => void) => {
    if (busy) return;
    const next = { ...setup, ...patch };
    confirmed(
      () => {
        apply(next);
        then?.();
      },
      setupImpact(setup, next)
    );
  };

  // ------------------------------------------------------------ 1. the folders

  // A picked folder is searched at once, every folder under it, so its groups can be shown.
  const scan = (root: { id: string; name: string }) => {
    const controller = new AbortController();
    scans.current.set(root.id, controller);
    const settle = (groups: InsertsGroup[] | null, capped = false) =>
      setSetup(current => ({
        ...current,
        folders: groups
          ? current.folders.map(entry =>
              entry.id === root.id ? { ...entry, groups, capped } : entry
            )
          : current.folders.filter(entry => entry.id !== root.id)
      }));
    scanLibraryTree({
      client: libraryClient,
      teamId: space?.id ?? teamId,
      root,
      accept: isClipRow,
      signal: controller.signal,
      onProgress: (groups, clips) =>
        setFound(current => ({ ...current, [root.id]: [groups, clips] }))
    }).then(
      result =>
        settle(
          result.groups.map(group => ({ ...group, description: '', off: false })),
          result.capped
        ),
      caught => {
        if (controller.signal.aborted) return;
        settle(null);
        setError(teamErrorMessageFor(caught, t));
      }
    );
  };
  // A picked folder searched again, quietly: what is shown stays until the answer is in, then
  // new folders come in, gone ones go, and what the person set on the rest is kept. Asked for
  // by the person (picking it again) it goes through `update`, which asks before a paid plan
  // is thrown away; on its own it only touches a form that has no plan yet.
  const latest = useRef({ update, setup });
  latest.current = { update, setup };
  const refresh = (root: { id: string; name: string }, asked = false) => {
    scans.current.get(root.id)?.abort();
    const controller = new AbortController();
    scans.current.set(root.id, controller);
    scanLibraryTree({
      client: libraryClient,
      teamId: space?.id ?? teamId,
      root,
      accept: isClipRow,
      signal: controller.signal
    }).then(
      result => {
        if (controller.signal.aborted) return;
        const { setup: now, update: change } = latest.current;
        const folders = refreshedFolders(now.folders, root.id, result);
        if (folders === now.folders) return;
        if (asked) change({ folders: [...folders] });
        else
          setSetup(current => ({
            ...current,
            folders: [...refreshedFolders(current.folders, root.id, result)]
          }));
      },
      // The folders already shown stay; a failed look is not a reason to take them away.
      () => undefined
    );
  };
  // The form opens on folders found earlier, possibly days ago: every picked folder is
  // searched again as the form shows, and again when the space reports a change.
  const formShown = !plans;
  const folderIds = useRef('');
  folderIds.current = setup.folders.map(root => root.id).join(',');
  useEffect(() => {
    if (!formShown || !space || folderIds.current === '') return;
    const timer = setTimeout(() => {
      for (const root of latest.current.setup.folders)
        if (root.groups) refresh({ id: root.id, name: root.name });
    }, 400);
    return () => clearTimeout(timer);
    // `refresh` is rebuilt every render; what it reads is kept in refs.
  }, [formShown, space?.id, revision]);
  const setGroup = (rootId: string, groupId: string, patch: Partial<InsertsGroup>) =>
    update({
      folders: setup.folders.map(root =>
        root.id === rootId && root.groups
          ? {
              ...root,
              groups: root.groups.map(group =>
                group.id === groupId ? { ...group, ...patch } : group
              )
            }
          : root
      )
    });
  /** Every group of a picked folder on or off at once. */
  const setRoot = (rootId: string, off: boolean) =>
    update({
      folders: setup.folders.map(root =>
        root.id === rootId && root.groups
          ? { ...root, groups: root.groups.map(group => ({ ...group, off })) }
          : root
      )
    });
  const groups = groupsOf(setup.folders);
  const active = activeGroups(setup.folders);
  const clipTotal =
    setup.music || setup.hook.source === 'folder'
      ? null
      : Math.min(
          INSERTS_JOB_CLIP_LIMIT,
          active.reduce((sum, g) => sum + Math.min(g.clips, INSERTS_FOLDER_CLIP_LIMIT), 0)
        );
  const scanning = setup.folders.some(root => !root.groups);
  const tooMany = active.length > INSERTS_MAX_FOLDERS;

  const missing = missingToRead(setup);
  const ready =
    Boolean(space) && missing.length === 0 && agentReady && !busy && !scanning && !tooMany;

  // ------------------------------------------------------------ 2. reading

  const versionsOf = (voice: string, entries: LibraryClip[]) =>
    Object.fromEntries(
      [voice, ...entries.map(e => e.clip.key)].map(key => [
        key,
        spaceMaterialOf(teamId, key)?.contentId ?? ''
      ])
    );
  const read = async (previous?: StudioDraft) => {
    if (!space || !setup.voice) return;
    const trace = studioAttempt(previous ? 'restore' : 'analysis', flow);
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    controller.signal.addEventListener('abort', () => trace('cancelled', 'cancelled'), {
      once: true
    });
    setError(null);
    setPrepared(null);
    setPlans(null);
    setExports({});
    setNotSaved(false);
    setElapsed(0);
    setReading({ stage: 0, clips: 0 });
    const teamIdNow = space.id;
    let clipsRead = 0;
    const onClip = () => {
      if (controller.signal.aborted) return;
      trace('clips');
      clipsRead += 1;
      setReading(current => current && { ...current, clips: clipsRead });
    };
    try {
      const picked = setup.voice;
      const voice = await spaceMaterialUrl({ teamId: teamIdNow, materialId: picked.id });
      const listen = async () => {
        const contentKey = voice.facts.contentId;
        if (!contentKey) throw new Error('NOT_FOUND');
        const grant = await teamApi.requestDownload(teamIdNow, picked.id, 'agent');
        if (grant.kind !== 'agent') throw new Error('AGENT_UPDATE_REQUIRED');
        return analyzeVoiceover(
          { contentKey, transfer: { transferUrl: grant.transferUrl, grant: grant.grant } },
          progress =>
            setReading(current => {
              if (!current || controller.signal.aborted) return current;
              // The agent counts one scale: the download is its first 30, listening the rest.
              return progress.stage === 'listening'
                ? { ...current, stage: 1, fraction: (progress.progress - 30) / 70 }
                : { ...current, stage: 0, fraction: progress.progress / 30 };
            }),
          controller.signal
        );
      };
      const names = distinctFolderNames(active.map(group => groupName(group.path)));
      // The job's clips are shared out between the groups: small ones bring all of theirs.
      const budgets = clipBudgets(
        active.map(group => group.clips),
        INSERTS_JOB_CLIP_LIMIT,
        INSERTS_FOLDER_CLIP_LIMIT
      );
      const common = {
        client: libraryClient,
        teamId: teamIdNow,
        signal: controller.signal,
        onClip
      };
      const folderReads = mapLimited(active, 4, (group, index) =>
        loadLibraryFolder({
          ...common,
          folderId: group.id,
          folderName: names[index],
          accept: isClipRow,
          limit: budgets[index]
        })
      );
      // Hooks and music are pools: every clip under the picked folder, subfolders included.
      const hookRead =
        setup.hook.source === 'folder' && setup.hook.folder
          ? loadLibraryTree({
              ...common,
              root: setup.hook.folder,
              folderName: '__hooks',
              accept: isClipRow,
              limit: 60
            })
          : null;
      const musicRead = setup.music
        ? loadLibraryTree({
            ...common,
            root: setup.music,
            folderName: '__music',
            accept: (row: TeamMaterialRow) => isMusicRow(row),
            limit: 40
          })
        : null;
      const [{ analysis, save }, folders, hooks, music] = await Promise.all([
        voiceAnalysis({
          teamId: teamIdNow,
          voiceUrl: voice.url,
          transcript,
          fresh: setup.fresh,
          listen,
          signal: controller.signal
        }).then(done => {
          trace('transcript');
          if (!controller.signal.aborted)
            setReading(current => current && { ...current, stage: 2, fraction: undefined });
          return done;
        }),
        folderReads,
        hookRead,
        musicRead
      ]);
      if (controller.signal.aborted) return;
      const clips = folders.flatMap(folder => folder.clips);
      if (clips.length === 0) throw new Error('INSERTS_NO_CLIPS');
      if (previous) {
        const versions = versionsOf(picked.id, [
          ...clips,
          ...(hooks?.clips ?? []),
          ...(music?.clips ?? [])
        ]);
        if (
          Object.entries(previous.versions).some(
            ([key, value]) => !value || versions[key] !== value
          )
        ) {
          trace('source_changed', 'failed');
          setError(t('studioMissing'));
          return;
        }
        draft.current = previous;
        setPlans(previous.plans);
        setHistory(resultHistory(previous));
        if (previous.job) {
          movieTrace.current = studioAttempt(previous.job.target, flow);
          movieTrace.current('restored', undefined, previous.job.id);
          activeJob.current = previous.job;
          setJob(previous.job);
          setExports({ [previous.job.index]: { state: 'running' } });
        }

        setVariation(previous.variation);
        setReceipt({ price: 0, reused: true });
        setRestore(null);
      }
      setPrepared({
        analysis,
        voiceUrl: voice.url,
        grantExpiresAt: voice.expiresAt,
        folders: names.map((name, index) => ({ name, id: active[index].id })),
        clips,
        hooks: hooks?.clips ?? [],
        music: music?.clips ?? [],
        truncated: [...folders, hooks, music].some(folder => folder?.truncated),
        unreadable: [...folders, hooks, music].reduce(
          (sum, folder) => sum + (folder?.unreadable ?? 0),
          0
        ),
        jobKey: ''
      });
      trace(previous ? 'restored' : 'analysis_ready', 'success');
      focusTo.current = previous ? id + 'w' : id + 'b';
      // Into the space as its own Transcribe would put it; inserts go on either way.
      if (!previous && save && !savedFor.current.has(picked.id)) {
        savedFor.current.add(picked.id);
        saveVoiceTranscript(teamIdNow, picked, toolContracts.transcription ?? 0).catch(() =>
          setNotSaved(true)
        );
      }
    } catch (caught) {
      if (controller.signal.aborted) return;
      trace('failed', 'failed');
      setError(readingError(caught));
    } finally {
      if (abort.current === controller) setReading(null);
    }
  };

  // A saved edit is restored by the person's click on «studioRecover», never on mount: reading
  // listens to the voiceover and picks the edit's job back up.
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
    setElapsed(0);
    const trace = studioAttempt('plan', flow);
    setPlanning(true);
    setError(null);
    // Descriptions are read now: editing one asks for a new plan, not a new reading.
    const described = new Map(groups.map(group => [group.id, group.description.trim()]));
    const folders: InsertFolder[] = prepared.folders.map(({ name, id }) => {
      const description = described.get(id);
      return description ? { name, description } : { name };
    });
    const call = {
      folders,
      slots: slots.map(slot => ({
        index: slot.index,
        phrase: slot.phrase,
        atSeconds: Math.round(slot.startMs / 100) / 10
      })),
      wish: setup.wish.trim(),
      ...(prepared.analysis.language ? { language: prepared.analysis.language } : {}),
      voiceoverMs: prepared.analysis.durationMs,
      variations: setup.variations,
      expectedPrice: price
    };
    try {
      const jobKey = await stablePlanKey(
        { team: space?.id, voice: setup.voice?.id, call },
        prepared.jobKey
      );
      const answer: InsertsPlanAnswer = await planInserts({ ...call, jobKey }, folders);
      setReceipt({ price: answer.price, reused: answer.reused });
      void refreshCredits();
      const assignments = allocateInsertFolders(slots, answer.plan, folders);
      const journal = setup.rememberAcrossJobs && space ? readJournal(scope) : [];
      const built = planInsertsVariations({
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
      });
      if (!setup.voice) return;
      draft.current = {
        previousResults: resultHistory(draft.current ?? store.initial),
        plans: built,
        planKey: jobKey,
        setup,
        edits: {},
        variation: '0',
        versions: versionsOf(setup.voice.id, [
          ...prepared.clips,
          ...prepared.music,
          ...prepared.hooks
        ])
      };
      setHistory(resultHistory(draft.current));
      persist();
      setPlans(built);
      trace(answer.reused ? 'reused' : 'charged', 'success');
      setSettingsOpen(false);
      setComparison(undefined);
      setVariation('0');
      setExports({});
      focusTo.current = `${id}w`;
    } catch (caught) {
      void refreshCredits();
      const failure = insertsPlanFailure(
        teamErrorCodeOf(caught),
        (caught as { details?: Record<string, unknown> } | null)?.details
      );
      trace(
        (caught as { details?: { refunded?: boolean } })?.details?.refunded
          ? 'refunded'
          : 'uncertain',
        'failed'
      );
      if (failure.freshKey) setPrepared(current => current && { ...current, jobKey: newJobKey() });
      setError(
        teamErrorCodeOf(caught) === 'KEY_REUSED'
          ? t('studioRefund')
          : failure.copy
            ? t(failure.copy)
            : teamErrorMessageFor(caught, t)
      );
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

  // The addresses were read with a grant of ten minutes; the montage stays open longer.
  const grant = useRenewedGrant({
    reading: prepared,
    expiresAt: prepared?.grantExpiresAt ?? null,
    renew: async () => {
      const fresh = await spaceMaterialUrl({
        teamId: space?.id ?? teamId,
        materialId: setup.voice?.id ?? '',
        freshGrant: true
      });
      const renewed = grantOf(fresh.url);
      if (!renewed) throw new Error('GRANT_MISSING');
      return { grant: renewed, expiresAt: fresh.expiresAt };
    }
  });

  const sourceFor = (plan: InsertsVariationPlan): InsertsEditorSource | null => {
    if (!prepared) return null;
    const { analysis } = prepared;
    const hook = variationHook(plan, setup.hook, clipByKey, analysis.durationMs);
    const music = plan.music ? everyClip.get(plan.music.clipKey) : undefined;
    return {
      frame: { mainMs: analysis.durationMs },
      width: evenSide(analysis.width),
      height: evenSide(analysis.height),
      mainUrl: withGrant(prepared.voiceUrl, grant),
      words: analysis.words as InsertWord[],
      placements: plan.placements,
      clips: prepared.clips.map(entry => entry.clip),
      clipName: key => everyClip.get(key)?.name,
      clipUrl: key => {
        const url = everyClip.get(key)?.url;
        return url ? withGrant(url, grant) : null;
      },
      hook: hook && { ...hook, folder: setup.hook.folder?.name ?? '' },
      hooks: hookPool,
      hookText: setup.hook.text,
      hookGapMs: Math.round(setup.timing.leadInSeconds * 1000),
      music:
        music && plan.music
          ? {
              url: withGrant(music.url, grant),
              name: music.name,
              offsetMs: plan.music.offsetMs,
              durationMs: music.clip.durationMs
            }
          : null
    };
  };

  const linkFor = (entry: MovieRecord, open = true) => {
    const itemId = entry.result.state === 'done' ? entry.result.materialId : null;
    return itemId
      ? buildTeamRoute({
          spaceId: teamId,
          section: 'explorer',
          query: { folderId: entry.folderId, itemId, open }
        })
      : undefined;
  };
  const finish = async (active: MovieJob, result: MovieOutcome) => {
    if (activeJob.current !== active || finishing.current) return;
    finishing.current = true;
    let final = result;
    if (result.state === 'done' && result.materialId) {
      try {
        const [material] = await spaceStorageApi.readMaterials(teamId, [result.materialId]);
        if (material?.id === result.materialId) final = { ...result, name: material.name };
      } catch {
        /* keep the exact result id for an explicit readback */
      }
      notifyStateChanged();
    }
    movieTrace.current?.(
      final.state === 'done'
        ? 'saved'
        : final.state === 'canceled'
          ? 'cancelled'
          : final.code === 'exists'
            ? 'exists'
            : final.code === 'destination'
              ? 'destination'
              : 'failed',
      final.state === 'done' ? 'success' : final.state === 'canceled' ? 'cancelled' : 'failed',
      active.id
    );
    const record = { ...active, result: final, sourceName: draft.current?.setup.voice?.name };
    const list = [record, ...(draft.current?.history ?? [])].slice(0, 10);
    if (draft.current) {
      delete draft.current.job;
      draft.current.history = list;
      persist();
    }
    setHistory(draft.current ? resultHistory(draft.current) : list);
    const status: ExportState =
      final.state === 'done'
        ? { state: 'done', name: final.name || t('studioPending'), href: linkFor(record) }
        : final.state === 'canceled'
          ? IDLE
          : {
              state: 'failed',
              message: t(
                final.code === 'unknown'
                  ? 'studioUnknown'
                  : final.code === 'destination'
                    ? 'studioCannotSave'
                    : final.code === 'exists'
                      ? 'studioExists'
                      : 'studioFailed'
              )
            };
    setExports(old => ({ ...old, [active.index]: status }));
    activeJob.current = null;
    setJob(null);
    setMovieLabel('');
    launch.current = false;
    finishing.current = false;
  };
  const remember = (active: MovieJob) => {
    movieTrace.current?.('accepted', undefined, active.id);
    activeJob.current = active;
    setJob(active);
    if (draft.current) {
      draft.current.job = active;
      persist();
    }
  };
  const runExport = async (
    index: number,
    plan: InsertsVariationPlan,
    result: InsertsEditorExport
  ) => {
    if (launch.current || exporting || !space || !setup.voice || !prepared) return;
    launch.current = true;
    setDialog(null);
    const destination = setup.destination ?? { id: 'root', name: t('studioRoot') };
    const attempt = {
      id: crypto.randomUUID(),
      index,
      target,
      started: Date.now(),
      folderId: destination.id === 'root' ? null : destination.id
    };
    const controller = new AbortController();
    prepareController.current = controller;
    movieTrace.current = studioAttempt(target, flow, attempt.id);
    const teamIdNow = space.id;
    setExports(current => ({ ...current, [index]: { state: 'running' } }));
    try {
      const { hook } = result;
      const music = plan.music
        ? { clipKey: plan.music.clipKey, offsetMs: plan.music.offsetMs }
        : null;
      const keys = clipsOfExport({ placements: result.placements, hook, music });
      const transfers = new Map<string, AgentTransfer>();
      setPreparing({ controller, count: 0, total: keys.length });
      await mapLimited(keys, 3, async key => {
        controller.signal.throwIfAborted();
        const grant = await teamApi.requestDownload(teamIdNow, key, 'agent');
        if (grant.kind !== 'agent') throw new Error('AGENT_UPDATE_REQUIRED');
        transfers.set(key, { transferUrl: grant.transferUrl, grant: grant.grant });
        setPreparing(current =>
          current?.controller === controller ? { ...current, count: transfers.size } : current
        );
      });
      controller.signal.throwIfAborted();
      const captionsId = result.captionTrack
        ? await uploadCaptions(
            result.captionTrack,
            evenSide(prepared.analysis.width),
            evenSide(prepared.analysis.height)
          )
        : null;
      controller.signal.throwIfAborted();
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
      if (target === 'local') {
        const voice = await teamApi.requestDownload(teamIdNow, setup.voice.id, 'agent');
        if (voice.kind !== 'agent') throw new Error('AGENT_UPDATE_REQUIRED');
        controller.signal.throwIfAborted();
        setPreparing(null);
        prepareController.current = null;
        await requestBody('/api/inserts/local/' + attempt.id, {
          source: {
            contentKey: setup.voice.id,
            grant: voice.grant,
            transferUrl: voice.transferUrl
          },
          options
        });
        remember(attempt);
        return;
      }
      // Several variations go to one folder; a name already there gets a number, never a refusal.
      // The picker names the space root 'root'; the server wants the root folder's real id.
      const destinationId = destination.id === 'root' ? spaceRootOf(teamIdNow) : destination.id;
      if (!destinationId) throw new Error('INSERTS_DESTINATION_MISSING');
      setPreparing(null);
      const started = await teamApi.startProcess({
        teamId: teamIdNow,
        materialId: setup.voice.id,
        toolId: 'inserts',
        optionsSummary: { inserts: result.placements.length, variation: index + 1 },
        destinationFolderId: destinationId,
        outputName,
        conflictMode: 'keep_both',
        idempotencyKey: attempt.id,
        agentContractVersion: 1,
        toolContractVersion: toolContracts.inserts ?? 0
      });
      const active = { ...attempt, id: started.operationId };
      remember(active);
      const outcome = await startTeamAgentProcess({
        operationId: started.operationId,
        toolId: 'inserts',
        options,
        sourceGrant: started.sourceGrant,
        finalizeGrant: started.finalizeGrant
      });
      if (outcome.state !== 'succeeded' || !outcome.materialId) {
        await finish(active, { state: outcome.state === 'canceled' ? 'canceled' : 'failed' });
        return;
      }
      appendJournal(
        scope,
        exportUses({ placements: result.placements, hook, music, now: Date.now() })
      );
      await finish(active, { state: 'done', name: '', materialId: outcome.materialId });
    } catch (caught) {
      setPreparing(null);
      if (activeJob.current) {
        // Once accepted, the observer, not a lost HTTP reply, owns the terminal result.
        movieTrace.current?.('uncertain');
        return;
      }
      if (controller.signal.aborted) {
        activeJob.current = attempt;
        await finish(attempt, { state: 'canceled' });
        return;
      }
      controller.abort();
      if (
        target === 'local' &&
        caught instanceof Error &&
        caught.message === 'CONNECTION_FAILED' &&
        !prepareController.current
      ) {
        remember(attempt);
        return;
      }
      movieTrace.current?.('failed', 'failed');
      launch.current = false;
      const code = caught instanceof Error ? caught.message : '';
      const message = RUN_ERROR_KEYS[code]
        ? t(RUN_ERROR_KEYS[code])
        : teamErrorMessageFor(caught, t);
      setExports(current => ({ ...current, [index]: { state: 'failed', message } }));
    }
  };

  // ------------------------------------------------------------ the page

  // The page's heading is the studio's trail (StudioSection).
  if (!space)
    return (
      <div className="studio-tool">
        <EmptyState title={t('insertsUnavailable')} description={t('insertsUnavailableHelp')} />
      </div>
    );

  // The first answer from Soty is not a warning: wait for it as the other tools do.
  if (!connectedOnce && (connection === 'checking' || connection === 'connecting'))
    return (
      <div className="studio-tool compact-state">
        <Spinner size="md" />
        <span>{t('connectingAgent')}</span>
      </div>
    );

  const needsUpdate = connection === 'agent_update_required' || agentTooOld;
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
  const accordionOpen = (key: string) =>
    setOpenParts(current => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  return (
    <div className="studio-tool">
      {needsUpdate || (!connectedOnce && connection !== 'connected') ? (
        <AgentLockedState
          titleAs="h3"
          title={t(needsUpdate ? 'agentUpdateRequired' : 'toolTileNeedsSoty')}
          subject={t('insertsPageTitle')}
          description={t(needsUpdate ? 'insertsAgentUpdate' : 'insertsAgentNeeded')}
          secondary={!needsUpdate && <ReconnectAction surface="home" size="md" />}
        />
      ) : (
        connection !== 'connected' && (
          <Alert
            color="neutral"
            variant="subtle"
            live="alert"
            title={t('linkConnectSoty')}
            action={<ReconnectAction surface="home" />}
          >
            {t('insertsAgentNeeded')}
          </Alert>
        )
      )}

      {(!plans || settingsOpen) && resultsButton}
      {((restore && !busy) || (plans && settingsOpen)) && (
        <Button
          variant="ghost"
          onClick={() => {
            setSettingsOpen(false);
            setRestore(null);
            apply(INITIAL_SETUP);
          }}
        >
          {t('studioNew')}
        </Button>
      )}
      {plans && settingsOpen && (
        <Button
          id={id + 'back'}
          variant="outline"
          onClick={() => {
            focusTo.current = id + 'w';
            setSettingsOpen(false);
          }}
        >
          {t('studioBack')}
        </Button>
      )}
      {(!plans || settingsOpen) && (
        <Card as="section" role="panel" title={t('insertsSettings')} titleId={`${id}s`}>
          <fieldset className="inserts-fieldset" disabled={busy}>
            <FormField label={t('insertsVoiceover')} hint={tip('insertsVoiceoverHint')} required>
              <TaskAttachmentPicker
                teamId={teamId}
                attachedMaterialIds={new Set()}
                single
                showVideoDetails
                accept={material => material.category === 'video'}
                title={t('insertsVoiceover')}
                confirmLabel={() => t('insertsPick')}
                onAdd={([chosen]) =>
                  chosen && update({ voice: { id: chosen.id, name: chosen.name }, fresh: false })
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
            </FormField>

            <TranscriptChoice
              transcript={transcript}
              fresh={setup.fresh}
              onChange={fresh => update({ fresh })}
            />

            <Separator />

            <FormField
              label={t('insertsFolders')}
              hint={tip('insertsFoldersHelp')}
              error={
                tooMany
                  ? t('insertsTooManyFolders', { count: active.length, max: INSERTS_MAX_FOLDERS })
                  : undefined
              }
              required
            >
              <ul className="inserts-folders">
                {setup.folders.map(root => {
                  const own = groups.filter(group => root.groups?.includes(group));
                  const [foundGroups, foundClips] = found[root.id] ?? [0, 0];
                  const on = own.filter(group => !group.off).length;
                  return (
                    <li key={root.id}>
                      <div className="inserts-folder is-root">
                        <span className="inserts-pick">
                          <Folder size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                          <span className="inserts-folder-name" title={root.name}>
                            {root.name}
                          </span>
                          {!root.groups && <Spinner />}
                        </span>
                        <span className="inserts-muted" aria-live="polite">
                          {root.groups && !own.length
                            ? t('insertsScanEmpty')
                            : t('insertsScanFound', {
                                folders: root.groups ? own.length : foundGroups,
                                clips: root.groups
                                  ? own.reduce((sum, group) => sum + group.clips, 0)
                                  : foundClips
                              })}
                        </span>
                        <span className="inserts-pick">
                          {own.length > 0 && (
                            <Checkbox
                              aria-label={t('insertsAllFolders', { name: root.name })}
                              checked={on > 0}
                              indeterminate={on > 0 && on < own.length}
                              onChange={next => setRoot(root.id, !next)}
                            />
                          )}
                          <IconButton
                            label={t('insertsRemoveFolder', { name: root.name })}
                            title=""
                            onClick={() =>
                              update(
                                { folders: setup.folders.filter(entry => entry !== root) },
                                () => scans.current.get(root.id)?.abort()
                              )
                            }
                          >
                            <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                          </IconButton>
                        </span>
                      </div>
                      {root.capped && <p className="inserts-muted">{t('insertsScanCapped')}</p>}
                      {own.length > 0 && (
                        <ul className="inserts-folders inserts-groups">
                          {own.map(group => {
                            const path = group.path.slice(1);
                            const label = path.join(' / ') || root.name;
                            const parent = path.slice(0, -1).join(' / ');
                            return (
                              <li key={group.id} className="inserts-folder">
                                <Checkbox
                                  checked={!group.off}
                                  label={
                                    <span className="inserts-folder-name" title={label}>
                                      {parent && <span className="inserts-muted">{parent} /</span>}{' '}
                                      {path.at(-1) ?? root.name}
                                    </span>
                                  }
                                  onChange={next => setGroup(root.id, group.id, { off: !next })}
                                />
                                {!group.off && (
                                  <Input
                                    size="sm"
                                    value={group.description}
                                    maxLength={160}
                                    aria-label={t('insertsFolderDescription', { name: label })}
                                    placeholder={t('insertsFolderDescriptionPlaceholder')}
                                    onChange={event =>
                                      setGroup(root.id, group.id, {
                                        description: event.target.value
                                      })
                                    }
                                  />
                                )}
                                <span className="inserts-muted">{group.clips}</span>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </li>
                  );
                })}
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

            <Separator />

            <div className="inserts-row">
              <FormField label={t('insertsVariations')} htmlFor={`${id}v`}>
                <InputNumber
                  aria-label={t('insertsVariations')}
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
            </div>

            <Accordion
              openIds={openParts}
              onToggle={accordionOpen}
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
                              aria-label={t('insertsEvery')}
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
                              aria-label={t('insertsDuration')}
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
                            aria-label={t('insertsLeadIn')}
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
                      <div className="inserts-pick">
                        <Switch
                          label={t('insertsMemory')}
                          checked={setup.rememberAcrossJobs}
                          onChange={rememberAcrossJobs => update({ rememberAcrossJobs })}
                        />
                        {tip('insertsMemoryHint')}
                      </div>
                    </div>
                  )
                },
                {
                  id: 'inserts-hook',
                  title: t('insertsHookMusic'),
                  aside: `${fromFolder ? (setup.hook.folder?.name ?? t('insertsHook')) : t('insertsHookNone')} · ${setup.music?.name ?? t('insertsNoMusic')}`,
                  content: (
                    <div className="inserts-fieldset">
                      <FormField label={t('insertsHook')} hint={tip('insertsHookNotes')}>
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
                            hint={tip('insertsHookFirst')}
                            htmlFor={`${id}h`}
                          >
                            <InputNumber
                              aria-label={t('insertsHookSeconds')}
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
                              onChange={event =>
                                update({ hook: { ...setup.hook, text: event.target.value } })
                              }
                            />
                          </FormField>
                        </div>
                      )}
                      <FormField label={t('insertsMusic')}>
                        <div className="inserts-pick">
                          {pickButton(setup.music?.name, 'music')}
                          {setup.music && (
                            <IconButton
                              label={t('insertsMusicOff')}
                              title=""
                              onClick={() => update({ music: null })}
                            >
                              <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                            </IconButton>
                          )}
                        </div>
                      </FormField>
                    </div>
                  )
                }
              ]}
            />
          </fieldset>

          <Separator />

          {/* The one action of the page, at the end of the settings: what it costs, then the plan. */}
          {prepared && (
            <>
              <p role="status">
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
              {notSaved && <p className="inserts-muted">{t('insertsTranscriptNotSaved')}</p>}
              {slots.length === 0 && (
                <Alert color="warning" variant="soft" live="status">
                  {t('insertsNoRoom')}
                </Alert>
              )}
            </>
          )}
          <div className="inserts-pick">
            {!prepared && !reading && (
              <Button
                color="primary"
                disabled={!ready}
                onClick={() => void read(restore ?? undefined)}
              >
                {t(restore ? 'studioRecover' : 'insertsPrepare')}
              </Button>
            )}
            {prepared && !plans && (
              <span>
                {t('insertsPrepareNote')} {tip('studioFields')}
              </span>
            )}
            {planning && (
              <span role="status">
                {t(elapsed >= 15000 ? 'studioWait' : 'insertsPlanning')} · {formatLength(elapsed)}
              </span>
            )}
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
            {prepared && !plans && (
              <Button
                id={`${id}b`}
                color="primary"
                loading={planning}
                disabled={!agentReady || planning || price === null || slots.length === 0}
                onClick={() => void plan()}
              >
                {planning
                  ? t('insertsPlanning')
                  : t('insertsPlanButton', {
                      count: setup.variations,
                      price: t(creditsCountKey(language, price ?? 0), { count: price ?? 0 })
                    })}
              </Button>
            )}
          </div>
          {prepared && !plans && price !== null && balance && price > balance.available && (
            <span role="status">{t('studioShort', { count: price - balance.available })}</span>
          )}
          {prepared && !plans && <p className="inserts-muted">{t('insertsPlanNote')}</p>}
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
                transcript?.timed && !setup.fresh && t('studioTranscript'),
                t('insertsClipsRead', { count: reading.clips }) +
                  (clipTotal && reading.clips <= clipTotal ? '/' + clipTotal : ''),
                formatLength(elapsed)
              ]
                .filter(Boolean)
                .join(' · ')}
              stepsLabel={t(restore ? 'studioRecover' : 'insertsPrepare')}
              stages={STAGES.map((key, index) => ({
                id: key,
                label: t(key),
                state:
                  index < reading.stage
                    ? 'complete'
                    : index === reading.stage
                      ? 'active'
                      : 'pending',
                fraction: index === reading.stage ? reading.fraction : undefined
              }))}
            />
          )}
          {error && (
            <Alert color="error" variant="soft" live="alert">
              {error}
            </Alert>
          )}
        </Card>
      )}

      {plans && plans.length > 0 && (
        <Card
          as="section"
          id={`${id}w`}
          tabIndex={-1}
          className="studio-cut"
          hidden={settingsOpen}
          aria-label={t('insertsMontage')}
        >
          <div className="inserts-pick">
            <Button
              variant="outline"
              color="neutral"
              disabled={exporting}
              onClick={() => {
                focusTo.current = id + 'back';
                setSettingsOpen(true);
              }}
            >
              {t('insertsSettings')}
            </Button>
            {saved === 'saved' ? (
              <span className="inserts-muted">{t('studioSaved')}</span>
            ) : (
              <Button
                variant="outline"
                onClick={() => (saved === 'stale' ? window.location.reload() : persist())}
              >
                {t(saved === 'stale' ? 'studioStale' : 'studioUnsaved')}
              </Button>
            )}
            {plans && receipt && (
              <span role="status">
                {t(receipt.reused ? 'studioReused' : 'studioPaid')} ·{' '}
                {t(creditsCountKey(language, receipt.price), { count: receipt.price })}
              </span>
            )}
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
                        <CircleAlert
                          size={ICON_SIZE}
                          strokeWidth={ICON_STROKE}
                          aria-hidden="true"
                        />
                      ) : undefined
                  };
                })}
                onChange={value => {
                  setVariation(value);
                  if (draft.current) {
                    draft.current.variation = value;
                    persist();
                  }
                }}
              />
            )}
            {!settingsOpen && resultsButton}
            <div className="ml-auto" ref={setExportHost} />{' '}
          </div>
          {job ? (
            <MovieProgress
              onLabel={setMovieLabel}
              trace={movieTrace.current}
              key={job.id}
              teamId={teamId}
              job={job}
              finish={result => void finish(job, result)}
            />
          ) : exporting ? (
            <div className="inserts-pick">
              <span role="status">
                {t('studioPrepare')}{' '}
                {preparing && preparing.total > 0 ? preparing.count + '/' + preparing.total : null}
              </span>
              {preparing && (
                <Button variant="ghost" onClick={() => preparing.controller.abort()}>
                  {t('cancel')}
                </Button>
              )}
            </div>
          ) : null}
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
                    compare={
                      plans.length > 1
                        ? {
                            number: ((index + 1) % plans.length) + 1,
                            jump: time => {
                              const next = (index + 1) % plans.length;
                              setComparison({ index: next, time });
                              setVariation(String(next));
                              if (draft.current) {
                                draft.current.variation = String(next);
                                persist();
                              }
                              studioAttempt('edit', flow)('compare', 'success');
                            }
                          }
                        : undefined
                    }
                    seekRequest={comparison?.index === index ? comparison : undefined}
                    flow={flow}
                    exportHost={exportHost}
                    source={source}
                    initial={draft.current?.edits[index] ?? EDITOR_INITIAL}
                    draft={draft.current?.edits[index]}
                    onEdit={edit => {
                      if (draft.current) {
                        draft.current.edits[index] = edit;
                        persist();
                      }
                    }}
                    active={shown && !settingsOpen}
                    exportStatus={status}
                    exporting={status.state === 'running'}
                    blockExport={!agentReady || (exporting && status.state !== 'running')}
                    onExport={result => setDialog({ index, result })}
                  />
                </div>
              )
            );
          })}
        </Card>
      )}

      {dialog && !picking && plans && setup.voice && (
        <Modal
          size="sm"
          labelledBy={id + 'export'}
          onClose={() => setDialog(null)}
          closeLabel={t('cancel')}
        >
          <div className="grid gap-4">
            <h2 id={id + 'export'}>
              {t('insertsExport')} · {t('insertsVariationTab', { number: dialog.index + 1 })}
            </h2>
            <SegmentedControl
              label={t('insertsDestination')}
              value={target}
              options={[
                { value: 'space', label: t('studioSpace') },
                { value: 'local', label: t('studioLocal') }
              ]}
              onChange={value => setTarget(value === 'local' ? 'local' : 'space')}
            />
            {target === 'space' ? (
              <>
                <span className="inserts-editor-chosen">
                  {exportOutputName(
                    setup.voice.name,
                    dialog.index,
                    plans.length,
                    t('insertsOutputLabel')
                  )}
                </span>
                {pickButton(setup.destination?.name ?? t('studioRoot'), 'destination')}
              </>
            ) : (
              <span>MP4 · {t('studioLocal')}</span>
            )}
            <Button
              color="primary"
              onClick={() => void runExport(dialog.index, plans[dialog.index], dialog.result)}
            >
              {t('studioExport', { number: dialog.index + 1 })}
            </Button>
          </div>
        </Modal>
      )}
      {historyOpen && (
        <StudioResults
          entries={history}
          flow={flow}
          linkFor={linkFor}
          close={() => setHistoryOpen(false)}
        />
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

      {picking && (
        <FolderPicker
          teamId={teamId}
          client={teamApi}
          describeFolder={
            picking === 'folder'
              ? root => (
                  <FolderSummary
                    key={root.id}
                    teamId={teamId}
                    root={root}
                    cache={previewScans.current}
                  />
                )
              : undefined
          }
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
          onClose={() => {
            previewScans.current.clear();
            setPicking(null);
          }}
          onSelect={folder => {
            const chosen = { id: folder.id, name: folder.name };
            const preview = previewScans.current.get(folder.id);
            previewScans.current.clear();
            if (picking === 'folder') {
              const present = setup.folders.find(entry => entry.id === chosen.id);
              if (present) {
                if (present.groups) refresh(chosen, true);
              } else
                update(
                  {
                    folders: [
                      ...setup.folders,
                      {
                        ...chosen,
                        groups:
                          preview?.groups.map(group => ({
                            ...group,
                            description: '',
                            off: false
                          })) ?? null,
                        capped: preview?.capped ?? false
                      }
                    ]
                  },
                  preview ? undefined : () => scan(chosen)
                );
            } else if (picking === 'hook') update({ hook: { ...setup.hook, folder: chosen } });
            else if (picking === 'music') update({ music: chosen });
            else {
              update({ destination: chosen });
            }
            setPicking(null);
          }}
        />
      )}
    </div>
  );
}

function formatLength(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
