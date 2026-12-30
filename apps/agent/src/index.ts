import { callCatalogVideoForegroundHttp } from './team-bridge/catalog-video-foreground-http.js';
import { runCatalogVariantRecovery } from './team-bridge/catalog-variant-recovery.js';
import {
  CATALOG_FOREGROUND_VAULT_ACCOUNT,
  CatalogVideoForegroundController
} from './team-bridge/catalog-video-foreground.js';
import { NativeRestitchVaultFile } from './team-bridge/native-restitch-vault.js';
import { settleCatalogVariantProcess } from './team-bridge/catalog-variant-closure.js';
import { randomUUID } from 'node:crypto';
import { isRecord, NATIVE_UPDATE_LIMITS } from '@video-compressor/shared';
import { NativeRestitchController } from './team-bridge/native-restitch-controller.js';
import { NativeRestitchJournal } from './team-bridge/native-restitch-journal.js';
import { ScreenCacheError } from './team-bridge/screen-cache.js';
import { TeamRecoveryWorker } from './team-bridge/recovery-worker.js';
import { RecoveryJournal } from './team-bridge/recovery-journal.js';
import { RunJournal } from './team-bridge/run-journal.js';
import { createAgentInstance } from './server/instance.js';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AgentEvent,
  AgentEventType,
  LandingEvent,
  LandingEventType,
  LandingPreviewEvent,
  StitcherEvent,
  TranscriptionEvent,
  TranscriptionEventType
} from '@video-compressor/shared';
import { allowedOrigins, config } from './config.js';
import { EntitlementGate } from './entitlement/entitlement.js';
import { EstimationWorker } from './estimate/worker.js';
import { applicationSupportRoot } from './files/support-dir.js';
import { shutdownNativePickers } from './files/picker.js';
import {
  ffmpegPath,
  ffprobePath,
  MediaToolUnavailableError,
  probeMediaTool
} from './ffmpeg/tools.js';
import { ImageAssetStore } from './images/store.js';
import { VideoAssetStore } from './images/video-store.js';
import { createEndVideoTailFactory } from './compressor/end-video-tail.js';
import { TailPoolSession, createTailPoolDraw } from './compressor/tail-pool.js';
import { TailCopyPreparer } from './compressor/tail-copies-prepare.js';
import { sweepWorkspaces } from './landing/workspace.js';
import { LandingOptimizer } from './landing/optimizer.js';
import { LandingEditor } from './landing-editor/routes.js';
import { LandingPreviewCatalog } from './landing-preview/catalog.js';
import { MediaActionQueue } from './media-actions/queue.js';
import { JobQueue } from './queue/queue.js';
import {
  carryOutCrashResume,
  hasResumeWork,
  noteUnfinishedWork,
  planCrashResume,
  QUIT_MARK_NAME
} from './queue/crash-resume.js';
import { defaultStatePath, loadState, saveState } from './queue/store.js';
import {
  defaultTranscriptionStatePath,
  loadTranscriptionState,
  saveTranscriptionState
} from './queue/transcription-store.js';
import { TranscriptionQueue } from './queue/transcription-queue.js';
import {
  packagedAgentLostLauncher,
  parseLauncherPid,
  processIsAlive
} from './runtime/launcher-watchdog.js';
import { PowerGovernor } from './power/governor.js';
import { KeepAwake } from './power/keep-awake.js';
import { DarkWakeProbe } from './power/dark-wake.js';
import { loadPowerState, savePowerLimit, powerStatePath } from './power/store.js';
import { PowerSampler } from './power/sampler.js';
import { activeThreadBudget, setActiveGovernor } from './power/spawn.js';
import { buildServer } from './server/app.js';
import { hasCapability } from './server/capabilities.js';
import {
  DIAGNOSTICS_FILE_NAME,
  DiagnosticsLog,
  setActiveDiagnosticsLog
} from './server/diagnostics-log.js';
import {
  currentPlatform,
  hostOsRelease,
  nativeUpdateHostConfiguration,
  runtimeArchitecture
} from './platform/platform.js';
import { resolveSessionToken } from './server/session-token.js';
import { ChannelHub, EventChannel, type ShutdownReason } from './server/sse.js';
import { createToolModules } from './server/tools.js';
import { StitchQueue } from './stitcher/queue.js';
import { runStitchAgain } from './stitcher/routes.js';
import { loadStitcherState, saveStitcherState, stitcherStatePath } from './stitcher/store.js';
import { TeamPreviewBridge } from './team-bridge/preview.js';
import { TeamOperationEvents, type TeamOperationEvent } from './team-bridge/events.js';
import { RestitchPrepareBridge } from './team-bridge/restitch-prepare.js';
import { TeamDownloadBridge } from './team-bridge/download.js';
import { TeamLandingRenderBridge } from './team-bridge/landing-gallery.js';
import { createTeamProcessDelegates, TeamProcessBridge } from './team-bridge/process.js';
import { createRestitchDelegate, defaultTailVideos } from './team-bridge/restitch.js';
import { LocalMovieExports } from './inserts/local-export.js';
import { SavedMovies } from './inserts/saved-movies.js';
import {
  UPLOADED_VIDEO_OUTPUT_FOLDER,
  writableUploadedOutputDir
} from './files/output-destination.js';
import { InsertsAnalyzer } from './inserts/analyze.js';
import { ReinsertScanner } from './reinsert/scan.js';
import { InsertsCaptionsStore } from './inserts/captions-store.js';
import { createInsertsDelegate } from './inserts/delegate.js';
import { KeptMovies } from './inserts/kept-movies.js';
import { TeamScreenCache } from './team-bridge/screen-cache.js';
import { TeamPosterBridge } from './team-bridge/poster.js';
import { SpaceDerivativeBridge } from './team-bridge/r2-derivatives.js';
import { CreativeLibraryProcessBridge } from './team-bridge/library.js';
import { fetchSourceRange } from './team-bridge/r2-transfer.js';
import { createCachedSpaceTransfer, TeamTransferClient } from './team-bridge/transfer.js';
import { TeamSourceCache } from './team-bridge/source-cache.js';
import { defaultQualityForInstalledModels, whisperAvailable } from './whisper/tools.js';
import { sweepAbandonedTempDirectories, VIDEO_TEMP_PREFIXES } from './whisper/transcriber.js';
import { pathGrants } from './files/path-grants.js';
import { AgentUpdateCoordinator, AppUpdateError } from './update/coordinator.js';
import { createUpdateHandoff, nextWrite } from './update/handoff.js';
import { NativeAppUpdateService } from './update/service.js';
import { syncUpdateStateFiles } from './update/receipt.js';
import { loginItemServiceFromEnvironment } from './login-item/service.js';
import {
  InterfaceLanguageService,
  systemLanguageFromEnvironment
} from './interface-language/service.js';
import { setAgentLanguage } from './interface-language/words.js';
import { SpaceFolderService } from './space-folder/service.js';

// Persisted across restarts on purpose: a per-boot token silently unpairs
// every browser that already holds one (see server/session-token.ts).
const token = await resolveSessionToken();
const nativeToken = process.env.AGENT_NATIVE_TOKEN?.trim() || null;
const nativeHost = nativeUpdateHostConfiguration();
// Keep updater authority only in this process, never inherited by media/browser children.
delete process.env.AGENT_NATIVE_UPDATE_TOKEN;
const updateHandoffToken = process.env.AGENT_UPDATE_HANDOFF_TOKEN?.trim() || null;
// Distinguishes an intentional update handoff from an unexpected clean exit
// in the native launcher. The launcher then either opens the installed build
// or releases its instance lock for the waiting newer launcher.
const UPDATE_HANDOFF_EXIT_CODE = 76;
// Server-issued account entitlement. Packaged production builds embed the
// public key via the launcher; without it (development) nothing is enforced.
const entitlementGate = new EntitlementGate({
  publicKeyBase64: process.env.AGENT_ENTITLEMENT_PUBLIC_KEY,
  stateFile: path.join(applicationSupportRoot(), 'entitlement.json')
});
await entitlementGate.load();
const { instanceId, startedAt } = createAgentInstance();
// The bounded local journal (031 FR-054). Loaded before anything else can write to it, so
// the sequence continues from the previous boot and its shutdown reason is still on the page;
// installed process-wide so the deep seams (spawn, pickers, drop resolver, streams) reach it.
const diagnosticsLog = new DiagnosticsLog({
  instanceId,
  file: path.join(applicationSupportRoot(), DIAGNOSTICS_FILE_NAME)
});
await diagnosticsLog.load();
setActiveDiagnosticsLog(diagnosticsLog);
// «Запускати Soty під час входу»: the host applies it; the agent reads and relays the choice.
const loginItem = loginItemServiceFromEnvironment(
  applicationSupportRoot(),
  hasCapability('login-item-v1'),
  (state, change) =>
    diagnosticsLog.record('boot', 'login_item_changed', {
      enabled: change.enabled,
      confirmed: change.confirmed,
      status: state.status,
      ...(state.detail ? { detail: state.detail } : {})
    })
);
const loginItemAtBoot = await loginItem.observation();
const interfaceLanguage = new InterfaceLanguageService({
  directory: applicationSupportRoot(),
  supported: hasCapability('interface-language-v1'),
  system: systemLanguageFromEnvironment(),
  onChange: (language, previous) =>
    diagnosticsLog.record('boot', 'interface_language_changed', {
      language,
      previous: previous ?? 'system'
    })
});
setAgentLanguage(() => interfaceLanguage.current);
// A space as a folder: the host has the folders, and the agent carries words between it and the page.
const spaceFolder = new SpaceFolderService({
  directory: path.join(applicationSupportRoot(), 'space-folder'),
  supported: hasCapability('space-folder-v1'),
  base: `${config.backendOrigin}/functions/v1/space-folder`,
  site: config.publicOrigin,
  person: () => (entitlementGate.enforced ? entitlementGate.signedInActorId() : undefined),
  onAsked: (action, outcome) =>
    diagnosticsLog.record('team', 'space_folder_asked', { action, outcome })
});
diagnosticsLog.record('boot', 'started', {
  version: config.version,
  buildId: config.buildId,
  instanceId,
  platform: currentPlatform(),
  // Which system and which processor: the two facts a refused update or a tool that will
  // not start are decided by, and neither was written down anywhere.
  osRelease: hostOsRelease() ?? 'unknown',
  arch: runtimeArchitecture(),
  environment: config.environment,
  // Whether the port is the one every client assumes, or one somebody configured.
  portRole: process.env.AGENT_PORT ? 'configured' : 'default',
  packaged: process.env.PACKAGED_APP === '1',
  entitlementEnforced: entitlementGate.enforced,
  // How this run began (login / manual / update / install / unknown) and whether the system
  // starts Soty at sign-in: the two facts that say if the computer brings Soty back by itself.
  startReason: loginItem.startReason,
  interfaceLanguage: interfaceLanguage.current,
  loginItem: loginItem.supported ? (loginItemAtBoot?.status ?? 'unreported') : 'unsupported'
});
const bootProbes = {
  ffmpeg: await probeMediaTool(ffmpegPath),
  ffprobe: await probeMediaTool(ffprobePath)
};
for (const [tool, probe] of Object.entries(bootProbes)) {
  // Said out loud once, because the alternative is a UI that only knows the
  // engine is unavailable: a bundled binary that is present but refused looks
  // exactly like one that was never installed.
  if (!probe.runnable) console.error(`Bundled ${tool} is not runnable (${probe.failure})`);
}
const tools = {
  ffmpeg: bootProbes.ffmpeg.runnable,
  ffprobe: bootProbes.ffprobe.runnable
};
// The whisper binary is static, so it is probed once at boot; ffmpeg is
// re-checked live and the model presence is computed on demand by the queue.
const transcriptionTools = {
  ffmpeg: tools.ffmpeg,
  whisper: await whisperAvailable()
};
diagnosticsLog.record('boot', 'tools_probed', {
  ffmpeg: tools.ffmpeg,
  ffprobe: tools.ffprobe,
  whisper: transcriptionTools.whisper
});
const imageStore = new ImageAssetStore();
const videoStore = new VideoAssetStore();
const tailPoolSession = new TailPoolSession();
const mediaActions = new MediaActionQueue(() => broadcast());
const teamPreviewBridge = new TeamPreviewBridge();
await teamPreviewBridge.init();
let saveChain = Promise.resolve();
let shuttingDown = false;
let runtimeRestartRequested = false;
let mediaToolsCheckInFlight = false;
let mediaToolsTimer: ReturnType<typeof setInterval> | null = null;
let installedReleaseTimer: ReturnType<typeof setInterval> | null = null;

/**
 * The one live-update fan-out, alongside the seven per-tool endpoints.
 *
 * Both, in this release. A client that has not been updated keeps its seven connections;
 * one that sees the `event-stream` capability opens a single connection instead. Removing
 * the endpoints would make the two halves have to ship together.
 */
const channelHub = new ChannelHub();

const landingEvents = new EventChannel<LandingEvent>(allowedOrigins, () => ({
  type: 'landing:state',
  state: landingOptimizer.state()
}));
const landingOptimizer = new LandingOptimizer(tools, (type: LandingEventType = 'landing:state') =>
  landingEvents.broadcast({ type, state: landingOptimizer.state() })
);
landingEvents.publishOn(channelHub, 'landing');
// Whatever was chosen last time, before the first request can read the settings back.
await landingOptimizer.restoreSettings();
/* And whatever the last run left behind. A working copy is a whole copy of a landing; it is
   cleared when its job goes, which does not happen if this process was killed.
   Awaited: the sweep deletes every `landing-*` directory, and `createWorkspace` makes its
   directories with exactly that prefix — so a drop that arrived while a fire-and-forget sweep
   was still walking could have its working copy removed underneath it. Nothing can arrive
   before the server listens, and this finishes first. */
await sweepWorkspaces();

const landingPreviewCatalog = new LandingPreviewCatalog({
  // Read through the process-wide governor rather than captured here: the
  // governor is constructed further down, and the budget has to be the live one
  // anyway so a limit lowered mid-render reaches the pool (A7).
  threadBudget: activeThreadBudget
});
await landingPreviewCatalog.init();
const landingPreviewEvents = new EventChannel<LandingPreviewEvent>(allowedOrigins, () => ({
  type: 'landing-preview:state',
  state: landingPreviewCatalog.state()
}));
landingPreviewCatalog.setNotify(type =>
  landingPreviewEvents.broadcast({
    type: type ?? 'landing-preview:state',
    state: landingPreviewCatalog.state()
  })
);
landingPreviewEvents.publishOn(channelHub, 'landing-preview');

const transcriptionEvents = new EventChannel<TranscriptionEvent>(allowedOrigins, () => ({
  type: 'transcription:state',
  state: transcriptionQueue.state()
}));
// Read before the first save below rewrites the lists: what a crashed agent left unfinished.
const crashResumeFile = path.join(applicationSupportRoot(), 'crash-resume.json');
const crashResumePlan = await planCrashResume({
  restarted: loginItem.startReason === 'restart',
  hosted: process.env.PACKAGED_APP === '1',
  quitMark: path.join(applicationSupportRoot(), QUIT_MARK_NAME),
  states: {
    compression: defaultStatePath(),
    transcription: defaultTranscriptionStatePath(),
    stitcher: stitcherStatePath()
  },
  memoryFile: crashResumeFile
});
const restoredTranscription = await loadTranscriptionState(undefined, {
  fallbackQuality: defaultQualityForInstalledModels(),
  awaited: crashResumePlan.transcription
});
// Scratch audio a killed process left behind; see the transcriber for why it matters.
void sweepAbandonedTempDirectories().catch(() => {});
// And of videos. A long export writes into its own for hours, so only what is a day old goes.
void sweepAbandonedTempDirectories(undefined, 24 * 60 * 60_000, VIDEO_TEMP_PREFIXES).catch(
  () => {}
);
const transcriptionQueue = new TranscriptionQueue(
  transcriptionTools,
  (type: TranscriptionEventType = 'transcription:state') => {
    // The snapshot is built only when somebody will read it; a run made with every window
    // closed used to serialise the whole state four times a second for nobody.
    if (transcriptionEvents.hasListeners()) {
      transcriptionEvents.broadcast({ type, state: transcriptionQueue.state() });
    }
    // Progress ticks arrive many times a second and change nothing the
    // persisted list needs (job membership, statuses, settings) — skip them.
    if (type !== 'transcription:progress') scheduleTranscriptionPersist();
  },
  restoredTranscription.jobs,
  restoredTranscription.settings
);
transcriptionEvents.publishOn(channelHub, 'transcription');
transcriptionQueue.setInstanceId(instanceId);
// Remove orphaned preview proxies and uploaded copies.
void transcriptionQueue.sweepCaches().catch(() => {});
void transcriptionQueue
  .sweepImports(
    process.env.AGENT_TRANSCRIBE_IMPORT_PATH ??
      path.join(applicationSupportRoot(), 'TranscribeImports')
  )
  .catch(() => {});

const agentEvents = new EventChannel<AgentEvent>(allowedOrigins, () => ({
  type: 'state',
  state: queue.state()
}));
agentEvents.publishOn(channelHub, 'compressor');

/**
 * The stitcher's screens come from the compressor's own image library (FR-003), so the id
 * the browser sends is resolved against the same settings and the same store rather than a
 * second copy of either.
 */
const stitcherEvents = new EventChannel<StitcherEvent>(allowedOrigins, () => ({
  type: 'stitcher:state',
  state: stitchQueue.state()
}));
const restoredStitcher = await loadStitcherState();
/** One resolver, shared by the tool's own queue and by a team delivery. */
const screenImagePath = async (id: string): Promise<string | null> => {
  const embedding = queue.state().settings.imageEmbedding;
  const asset = [...embedding.startImages, ...embedding.endImages].find(
    candidate => candidate.id === id
  );
  if (!asset) return null;
  try {
    return await imageStore.validate(asset);
  } catch {
    return null;
  }
};
/**
 * 086: the video tail of the compressor and of the local stitcher. The reader and the refusal
 * list are the agent's one pair, the same the re-stitch uses, so a broken video is learned once
 * and a read block is kept once.
 */
const endVideoTails = createEndVideoTailFactory({
  videoStore,
  ...defaultTailVideos(),
  drawPool: createTailPoolDraw({
    backendOrigin: config.backendOrigin,
    session: tailPoolSession
  })
});
let stitcherSaveChain = Promise.resolve();
const stitchQueue = new StitchQueue({
  imagePathFor: screenImagePath,
  tailVideos: endVideoTails,
  onChange: () => stitcherEvents.broadcast({ type: 'stitcher:state', state: stitchQueue.state() }),
  settings: restoredStitcher.settings,
  jobs: restoredStitcher.jobs,
  threads: () => activeThreadBudget(),
  save: state => {
    stitcherSaveChain = stitcherSaveChain
      .then(() => saveStitcherState(state, undefined, true))
      .catch(error => logError(error, 'Could not save stitcher state'));
  }
});
stitcherEvents.publishOn(channelHub, 'stitcher');

/**
 * A catalog variant's process may only reach Soty's backend, or Google's upload host with a PUT;
 * anything else is refused before a byte leaves the computer.
 */
function assertProcessDestination(
  input: Parameters<typeof fetch>[0],
  init: RequestInit | undefined
): void {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin === config.backendOrigin) return;
  if (
    url.protocol === 'https:' &&
    ['www.googleapis.com', 'content.googleapis.com'].includes(url.hostname) &&
    !url.port &&
    !url.username &&
    !url.password &&
    !url.hash &&
    init?.method === 'PUT'
  )
    return;
  throw new Error('PERMISSION_DENIED');
}

function broadcast(type: AgentEventType = 'state') {
  agentEvents.broadcast({ type, state: queue.state() });
  void persistQueueState();
}

function persistQueueState() {
  saveChain = saveChain
    .then(() => saveState(queue.persisted()))
    .catch(error => logError(error, 'Could not save local state'));
  return saveChain;
}

// The transcription list persists through its own serialized chain so a slow
// compressor save can never delay (or be delayed by) a transcription save.
let transcriptionSaveChain = Promise.resolve();
function persistTranscriptionState() {
  if (transcriptionPersistTimer) {
    clearTimeout(transcriptionPersistTimer);
    transcriptionPersistTimer = null;
  }
  transcriptionSaveChain = transcriptionSaveChain
    .then(() => saveTranscriptionState(transcriptionQueue.persisted()))
    .catch(error => logError(error, 'Could not save transcription state'));
  return transcriptionSaveChain;
}
/**
 * Saves are coalesced: adding fifty files fires a hundred state changes in under a second,
 * and each one used to rewrite the whole list to disk. The trailing write lands a quarter
 * of a second after the last change; shutdown flushes whatever is still pending.
 */
const TRANSCRIPTION_PERSIST_DELAY_MS = 250;
let transcriptionPersistTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleTranscriptionPersist() {
  if (transcriptionPersistTimer) return;
  transcriptionPersistTimer = setTimeout(() => {
    transcriptionPersistTimer = null;
    void persistTranscriptionState();
  }, TRANSCRIPTION_PERSIST_DELAY_MS);
}

// The server logger only exists after buildServer(); anything logged before
// that (an early failed state save, for example) falls back to the console.
let logError: (error: unknown, message: string) => void = (error, message) =>
  console.error(message, error);

/** Compressions a lost media engine took out of the queue, for the agent that comes next. */
const releasedCompressions: { id: string; running: boolean }[] = [];

function requestRuntimeRestart(
  error: MediaToolUnavailableError,
  released: readonly { id: string; running: boolean }[] = []
) {
  releasedCompressions.push(...released);
  logError(
    { tool: error.tool, causeCode: error.causeCode },
    'Bundled media runtime became unavailable'
  );
  if (process.env.PACKAGED_APP !== '1' || runtimeRestartRequested || shuttingDown) return;
  runtimeRestartRequested = true;
  const timer = setTimeout(() => {
    void saveChain.finally(() => shutdown(75, 'restart'));
  }, 250);
  timer.unref();
}

async function refreshMediaTools() {
  if (mediaToolsCheckInFlight || shuttingDown) return;
  mediaToolsCheckInFlight = true;
  try {
    const [ffmpegProbe, ffprobeProbe] = await Promise.all([
      probeMediaTool(ffmpegPath),
      probeMediaTool(ffprobePath)
    ]);
    const ffmpeg = ffmpegProbe.runnable;
    const ffprobe = ffprobeProbe.runnable;
    queue.setToolAvailability({ ffmpeg, ffprobe });
    transcriptionQueue.setToolAvailability({
      ffmpeg,
      whisper: transcriptionTools.whisper
    });
    // Any tool at work, not only the ones that need ffmpeg: the restart would cut it off.
    if ((!ffmpeg || !ffprobe) && !modules.some(module => module.busy())) {
      const broken = ffmpeg ? ('ffprobe' as const) : ('ffmpeg' as const);
      const failure = (ffmpeg ? ffprobeProbe : ffmpegProbe).failure;
      // A binary that vanished — an update swapping the runtime out from under a
      // running agent — comes back with a fresh one, so the restart is worth its
      // budget. One the system refuses to launch would be refused again after
      // every restart, so the agent stays up and the UI keeps saying the engine
      // is unavailable instead of the launcher burning through its retries.
      if (failure === 'ENOENT') {
        requestRuntimeRestart(new MediaToolUnavailableError(broken, 'HEALTH_CHECK'));
      } else {
        logError({ tool: broken, causeCode: failure }, 'Bundled media runtime cannot be launched');
      }
    }
  } finally {
    mediaToolsCheckInFlight = false;
  }
}

const restored = await loadState(undefined, crashResumePlan.compression);

/**
 * Rebuilds the path ledger from the state it authorises.
 *
 * Not from a grant file. The persisted queue *is* the record of what the user
 * chose — every input path in it got there through a picker or a drop — so
 * deriving authorisation from it means restoration and authorisation cannot
 * disagree. A separate file would be a second answer to the same question, and
 * the day the two differed one of them would be wrong with nothing to say which.
 *
 * Grants restored this way are held rather than left to age: a queued job may
 * sit for days, and expiring the grant under it would turn a resumed queue into
 * a permission error the user can neither understand nor act on.
 */
function restorePathGrants(): void {
  const chosen = new Set<string>();
  for (const job of restored.jobs) {
    if (job.inputPath) chosen.add(job.inputPath);
  }
  for (const job of restoredTranscription.jobs) {
    if (job.inputPath) chosen.add(job.inputPath);
  }
  const outputFolder = restored.settings?.outputFolder;
  for (const candidate of chosen) {
    pathGrants.mint(candidate, { origin: 'restore', referenced: true });
  }
  if (outputFolder) {
    pathGrants.mint(outputFolder, { access: 'write', origin: 'restore', referenced: true });
  }
}

restorePathGrants();

/**
 * The shared local-resource budget. Constructed before any tool because every
 * heavy child process is spawned through it, and because the compressor queue
 * asks it to hold the active encode while prioritized estimates run — the
 * governor is the single owner of suspend state, so nothing else may stop a
 * managed child.
 *
 * `busy` is read lazily so it can reference the module list defined further
 * down; without it a job that is preparing images (no child process yet) would
 * report as idle while the UI shows it running.
 */
let powerSaveChain = Promise.resolve();
/**
 * What power.json holds. The limit and the keep-awake choice share the file, so each save
 * writes the other's stored value back; read when the save runs, not when it was asked for,
 * so two saves in a row cannot undo one another.
 */
let storedPowerLimit: number | undefined;
let storedKeepAwake: boolean | undefined;
const powerGovernor = new PowerGovernor({
  busy: () => modules.some(module => module.busy()),
  onError: (error, message) => logError(error, message),
  persist: limitPercent => {
    powerSaveChain = powerSaveChain
      .catch(() => {})
      .then(async () => {
        await savePowerLimit(limitPercent, undefined, storedKeepAwake);
        storedPowerLimit = limitPercent;
      });
    return powerSaveChain;
  }
});
const restoredPower = await loadPowerState();
if (restoredPower) {
  powerGovernor.adoptPersistedLimit(restoredPower.limitPercent, restoredPower.updatedAt);
  storedPowerLimit = restoredPower.limitPercent;
  storedKeepAwake = restoredPower.keepAwake;
}
// Deep spawn sites resolve the budget through this rather than threading a
// governor through every intermediate signature.
setActiveGovernor(powerGovernor);
/**
 * Holds off idle sleep exactly while a tool reports work (power/keep-awake.ts). Declared here,
 * before the producers that poke it; started below once the tool modules exist.
 * `SOTY_KEEP_AWAKE=0` turns it off for a machine whose owner wants it to sleep regardless.
 */
/** Whether this Mac is in a dark wake; background work starts nothing new then. */
const darkWakeProbe = new DarkWakeProbe();
const keepAwake = new KeepAwake({
  working: () => modules.some(module => (module.working ? module.working() : module.busy())),
  enabled: () => process.env.SOTY_KEEP_AWAKE !== '0',
  chosen: storedKeepAwake,
  persist: enabled => {
    powerSaveChain = powerSaveChain
      .catch(() => {})
      .then(async () => {
        await savePowerLimit(storedPowerLimit ?? powerGovernor.limitPercent(), undefined, enabled);
        storedKeepAwake = enabled;
      });
    return powerSaveChain;
  },
  onChange: () => powerGovernor.keepAwakeChanged(),
  onError: (error, message) => logError(error, message)
});
powerGovernor.setKeepAwake(keepAwake);
const powerSampler = new PowerSampler({
  governor: powerGovernor,
  onError: (error, message) => logError(error, message)
});

const queue = new JobQueue(
  tools,
  broadcast,
  restored.jobs,
  restored.settings,
  restored.batch,
  imageStore,
  undefined,
  undefined,
  videoStore,
  endVideoTails
);
queue.attachPowerGovernor(powerGovernor);
// 19.12: on the administrator's computer, the admin page asks this agent to make the shared
// pool's ready copies; anyone else's session is refused by the database.
const tailCopyPreparer = new TailCopyPreparer({
  backendOrigin: config.backendOrigin,
  session: tailPoolSession,
  reader: defaultTailVideos().reader,
  threads: () => powerGovernor.budget().threadBudget
});
// Files can be removed outside Soty while the app is closed. They are not an
// error state to preserve: restore only cards whose sources still exist.
// Not right after a crash: the drive that fell off may be on its way back, and the work on it
// goes on once it is (carryOutCrashResume).
if (!hasResumeWork(crashResumePlan)) await queue.removeMissingSources();
// The governor is what notices the machine slept; the queue is what knows whether the
// encode it had running is still there (FR-009a).
// It broadcasts on its own when it finds something to interrupt.
powerGovernor.setWakeListener(wake => queue.handleWake(wake));
// Conversions started from the file manager ride the compressor's channel rather than
// opening an eighth one (FR-009b), so they reach the interface wherever its state does.
if (hasCapability('finder-image-conversion')) {
  queue.setMediaActionSource(() => mediaActions.state());
}
await queue.revalidateSettingsImages();
const estimator = new EstimationWorker(
  () => queue.estimationJobs(),
  (id, patch, event) => queue.updateEstimate(id, patch, event),
  () => queue.compressionActive(),
  undefined,
  imageStore
);
queue.attachEstimator({
  schedule: () => estimator.schedule(),
  invalidate: () => estimator.invalidate(),
  resume: () => estimator.resume(),
  runPrioritized: () => estimator.runPrioritized(),
  cancelPrioritized: id => estimator.cancelPrioritized(id)
});
queue.attachRuntimeRecovery(requestRuntimeRestart);
await queue.recoverRuntimeInterruptedJobs();
await persistQueueState();
// Write the migrated transcription list back immediately so interrupted-job
// markers and dropped stale entries survive even a crash right after boot.
await persistTranscriptionState();
await estimator.init();

const teamOperationEvents = new TeamOperationEvents();
// The bounded diagnostic journal survives a restart; the SSE snapshot must not
// leave a known failed child looking active forever after that restart.
let teamHistoryCursor = 0;
const teamHistory = [];
for (;;) {
  const records = diagnosticsLog.since(teamHistoryCursor, 500);
  if (!records.length) break;
  teamHistory.push(...records);
  teamHistoryCursor = records[records.length - 1]!.seq;
}
teamOperationEvents.restoreFailures(teamHistory);
// The runs a killed Soty left open. Their leftovers go once the port is ours.
const teamRunJournal = await RunJournal.open(
  path.join(applicationSupportRoot(), 'Runs', config.environment)
);
teamOperationEvents.restoreRuns({
  done: teamRunJournal.recent('done'),
  interrupted: teamRunJournal.recent('interrupted')
});
const teamEvents = new EventChannel<TeamOperationEvent>(allowedOrigins, () =>
  teamOperationEvents.snapshot()
);
teamEvents.publishOn(channelHub, 'team');
teamOperationEvents.setNotify(event => teamEvents.broadcast(event));
const teamTransfer = new TeamTransferClient();
/*
 * Every variation of a catalog restitch is its own operation over the same video. The source
 * is kept here by Drive's MD5 so variations after the first read it from disk (re-verified)
 * instead of downloading it again.
 */
const teamSourceCache = new TeamSourceCache();
/*
 * R2: the tools and the look-ahead read a video this computer holds from disk, and a tool's
 * output stays where the poster job looks for it (see `createCachedSpaceTransfer`). Pictures
 * and downloads keep `teamTransfer`: a downloaded file is handed to the person, and what they
 * do to it afterwards must never be the cache's copy.
 */
const teamCachedTransfer = createCachedSpaceTransfer({ sourceCache: teamSourceCache });
/*
 * 015 — the delegate a re-stitched download runs.
 *
 * Kept beside the others rather than inside `createTeamProcessDelegates`, because it needs
 * two things the process pipelines do not: the compressor's image library read live (the
 * space stores ids, not pictures) and a way to hand back what it had to discover, so the
 * caller can store it and nobody pays for the same inspection twice.
 */
/* 030 — the space's own pictures, drawn by the server from its Drive pools, live in a cache
   of their own beside the library, never in it. */
const teamScreenCache = new TeamScreenCache({
  transfer: teamTransfer,
  // The server is built further down; the cache only speaks after a delivery, long after.
  log: message => {
    try {
      app.log.info(message);
    } catch {
      /* before the server exists there is nobody to tell */
    }
  }
});
/**
 * Off for everyone. The layout it turns on puts the index of a re-stitched video at the end of
 * the file, and what Facebook makes of such a catalog video has not been seen yet; until it
 * has, only a computer whose owner sets this makes one.
 */
const restitchBodyFirst = () => process.env.SOTY_RESTITCH_BODY_FIRST === '1';
/**
 * Off for everyone, for the same reason: a result whose repeated samples are stored once is a
 * file of an unusual shape, and it is to be seen in Facebook and in a browser before anybody
 * else's computer makes one. The two switches are apart so each can be tried without the other.
 */
const restitchSharedRepeats = () => process.env.SOTY_RESTITCH_SHARED_SAMPLES === '1';
/**
 * Off for everyone: a result is laid out the way release 1.8.1 laid it out. On, the join writes
 * a second of each track to a chunk — the same packets under a smaller index — which has not
 * been seen in Facebook on its own. The two layouts above always get it.
 */
const restitchGroupedChunks = () => process.env.SOTY_RESTITCH_GROUPED_CHUNKS === '1';
const restitchDelegate = createRestitchDelegate({
  embedding: () => queue.state().settings.imageEmbedding,
  imagePathFor: screenImagePath,
  screenCache: teamScreenCache,
  threads: () => activeThreadBudget(),
  bodyFirst: restitchBodyFirst,
  sharedRepeats: restitchSharedRepeats,
  groupSamples: restitchGroupedChunks
});
/* The inserts page (2026-12-12): caption pictures wait here for the export that names them,
   and the voiceover's words are read through the same cached transfer as the run. */
const insertsCaptions = new InsertsCaptionsStore();
const keptMovies = new KeptMovies();
const insertsAnalyzer = new InsertsAnalyzer({ transfer: teamCachedTransfer });
const reinsertScanner = new ReinsertScanner({ transfer: teamCachedTransfer });
const teamDelegates = {
  ...createTeamProcessDelegates({
    compressor: queue,
    transcription: transcriptionQueue,
    landing: landingOptimizer
  }),
  restitch: restitchDelegate,
  inserts: createInsertsDelegate({
    transfer: teamCachedTransfer,
    captions: insertsCaptions,
    kept: keptMovies,
    threads: () => activeThreadBudget()
  })
};
const localMovies = new LocalMovieExports({
  saved: new SavedMovies(),
  ownFolder: () => writableUploadedOutputDir(UPLOADED_VIDEO_OUTPUT_FOLDER),
  render: teamDelegates.inserts,
  stitch: restitchDelegate,
  transfer: teamCachedTransfer,
  actor: () => entitlementGate.currentActorId()
});
entitlementGate.onBeforeActorChange(async () => {
  await localMovies.stop();
});
const teamProcessBridge = new TeamProcessBridge({
  transfer: teamCachedTransfer,
  delegates: teamDelegates,
  events: teamOperationEvents,
  ending: () => shuttingDown,
  journal: teamRunJournal
});
const catalogRuntimeBootId = randomUUID();
const protectedCatalogVariantProcess: NonNullable<
  Parameters<typeof runCatalogVariantRecovery>[0]['protectedProcess']
> = async (
  request,
  enroll,
  upstreamSignal,
  authorizeParent,
  complete,
  cancellationRequested,
  ended
) => {
  if (isRecord(request.options) && typeof request.options.restitchSelectionRootId !== 'string') {
    const authorizedInit = async (
      input: Parameters<typeof fetch>[0],
      init: RequestInit | undefined
    ): Promise<RequestInit> => {
      await authorizeParent();
      upstreamSignal.throwIfAborted();
      assertProcessDestination(input, init);
      return {
        ...init,
        redirect: init?.redirect === 'manual' ? 'manual' : 'error',
        signal: AbortSignal.any([upstreamSignal, ...(init?.signal ? [init.signal] : [])])
      };
    };
    const authorizedFetch: typeof fetch = async (input, init) =>
      fetch(input, await authorizedInit(input, init));
    return settleCatalogVariantProcess({
      operationId: request.operationId,
      signal: upstreamSignal,
      complete,
      cancellationRequested,
      ended,
      run: () =>
        teamProcessBridge.processProtected(request, {
          transfer: new TeamTransferClient({
            fetchImpl: authorizedFetch,
            rangeFetchImpl: async (url, init) =>
              fetchSourceRange(url, await authorizedInit(url, init)),
            sourceCache: teamSourceCache
          }),
          delegate: restitchDelegate,
          signal: upstreamSignal,
          authorize: authorizeParent
        })
    });
  }
  const controller = nativeRestitchController;
  if (!controller || !isRecord(request.options) || typeof request.options.teamId !== 'string')
    throw new Error('AGENT_UPDATE_REQUIRED');
  upstreamSignal.throwIfAborted();
  const enrollment = await controller.prepare(
    { rootOperationId: request.operationId, teamId: request.options.teamId },
    'process'
  );
  await enroll(enrollment);
  await controller.redeem(enrollment.enrollmentId);
  const abort = () =>
    controller.cancelOperation(
      request.operationId,
      upstreamSignal.reason instanceof Error &&
        ['PROCESS_RESULT_UNCERTAIN', 'PERMISSION_DENIED'].includes(upstreamSignal.reason.message)
        ? (upstreamSignal.reason.message as 'PROCESS_RESULT_UNCERTAIN' | 'PERMISSION_DENIED')
        : 'PROCESS_CANCELED'
    );
  upstreamSignal.addEventListener('abort', abort, { once: true });
  try {
    upstreamSignal.throwIfAborted();
    return await controller.process(
      enrollment.enrollmentId,
      request.operationId,
      async ({ provider, context, sourceFetch, authorize, signal }) => {
        const protectedInit = async (
          input: Parameters<typeof fetch>[0],
          init: RequestInit | undefined
        ): Promise<RequestInit> => {
          await authorizeParent();
          await authorize();
          signal.throwIfAborted();
          assertProcessDestination(input, init);
          return {
            ...init,
            redirect: init?.redirect === 'manual' ? 'manual' : 'error',
            signal: AbortSignal.any([signal, ...(init?.signal ? [init.signal] : [])])
          };
        };
        const protectedFetch: typeof fetch = async (input, init) => {
          const url = new URL(input instanceof Request ? input.url : String(input));
          if (url.href === request.transferUrl) {
            await authorizeParent();
            await authorize();
            signal.throwIfAborted();
            return sourceFetch(input, init);
          }
          return fetch(input, await protectedInit(input, init));
        };
        const delegate = createRestitchDelegate({
          embedding: () => queue.state().settings.imageEmbedding,
          imagePathFor: screenImagePath,
          screenCache: teamScreenCache,
          threads: () => activeThreadBudget(),
          bodyFirst: restitchBodyFirst,
          sharedRepeats: restitchSharedRepeats,
          groupSamples: restitchGroupedChunks,
          screenRecovery: async input => {
            if (
              input.sourceChecksum?.toLowerCase() !== context.source.checksum ||
              input.sourceSizeBytes !== context.source.sizeBytes
            )
              throw new ScreenCacheError('SOURCE_CHANGED');
            return provider;
          }
        });
        return settleCatalogVariantProcess({
          operationId: request.operationId,
          signal,
          complete,
          cancellationRequested,
          ended,
          run: () =>
            teamProcessBridge.processProtected(request, {
              transfer: new TeamTransferClient({
                fetchImpl: protectedFetch,
                rangeFetchImpl: async (url, init) =>
                  fetchSourceRange(url, await protectedInit(url, init)),
                sourceCache: teamSourceCache
              }),
              delegate,
              signal,
              authorize
            })
        });
      }
    );
  } finally {
    upstreamSignal.removeEventListener('abort', abort);
  }
};
const teamRecoveryWorker = new TeamRecoveryWorker({
  screenRefusals: teamId => teamScreenCache.refusalHistory(teamId),
  environment: config.environment,
  // Signed in, not «holds a fresh offline token»: the server checks the rights every time.
  currentActorId: () => entitlementGate.signedInActorId(),
  journal: new RecoveryJournal(path.join(applicationSupportRoot(), 'Recovery', config.environment)),
  process: teamProcessBridge,
  allowed: () => entitlementGate.status().entitled || entitlementGate.signedInActorId() !== null,
  catalogVariants: hasCapability('team-background-recovery-actor-bound')
    ? {
        nativeInstanceId: catalogRuntimeBootId,
        enabled: () => Boolean(nativeRestitchController),
        protectedProcess: protectedCatalogVariantProcess
      }
    : undefined,
  // 057 T121: an R2 space's pictures, made here between background claims. The bridge is the
  // page's own (one job at a time across both), declared just below.
  spaceDerivatives: {
    busy: () => spaceDerivativeBridge.busy(),
    run: request => spaceDerivativeBridge.run(request)
  },
  record: (code, props) => diagnosticsLog.record('team', code, props),
  onWorkStarted: () => keepAwake.poke(),
  // Nothing new in a dark wake (power/dark-wake.ts). Not bypassed by the keep-awake hold: its
  // linger can outlast the sleep that froze it, and it does not keep a dark wake up anyway.
  darkWake: () => darkWakeProbe.dark()
});
entitlementGate.onBeforeActorChange(actorId => teamRecoveryWorker.prepareActorChange(actorId));
const teamPosterBridge = new TeamPosterBridge({ transfer: teamTransfer });
// 079 US6.3: the same content cache the re-stitch uploads into, so the poster and thumbnails
// of a fresh output are made from the local file rather than downloaded back from R2.
const spaceDerivativeBridge = new SpaceDerivativeBridge({
  transfer: new TeamTransferClient({ sourceCache: teamSourceCache })
});
const creativeLibraryProcessBridge = new CreativeLibraryProcessBridge({
  process: teamProcessBridge
});
const teamDownloadBridge = new TeamDownloadBridge({
  transfer: teamTransfer,
  delegates: teamDelegates,
  events: teamOperationEvents,
  ending: () => shuttingDown,
  journal: teamRunJournal
});
/**
 * Looking at a space's materials ahead of time, so a download does not have to.
 *
 * Shares the transfer client with every other bridge and publishes the same coarse progress;
 * what it finds is read back over its own route, because the event channel carries no content.
 */
const teamRestitchPrepareBridge = new RestitchPrepareBridge({
  transfer: teamCachedTransfer,
  events: teamOperationEvents
});
const nativeRestitchController = hasCapability('team-background-recovery-actor-bound')
  ? new NativeRestitchController({
      endpoint: `${config.backendOrigin}/functions/v1/drive-ops`,
      environment: config.environment,
      nativeInstanceId: catalogRuntimeBootId,
      currentActorId: () => entitlementGate.signedInActorId(),
      journal: new NativeRestitchJournal(
        path.join(applicationSupportRoot(), 'NativeRestitch', config.environment)
      ),
      cache: teamScreenCache,
      run: async ({
        request,
        provider,
        context,
        sourceFetch,
        authorize,
        reportFailureStage,
        signal
      }) => {
        const delegate = createRestitchDelegate({
          embedding: () => queue.state().settings.imageEmbedding,
          imagePathFor: screenImagePath,
          screenCache: teamScreenCache,
          threads: () => activeThreadBudget(),
          screenRecovery: async input => {
            if (
              input.sourceChecksum?.toLowerCase() !== context.source.checksum ||
              input.sourceSizeBytes !== context.source.sizeBytes
            )
              throw new ScreenCacheError('SOURCE_CHANGED');
            return provider;
          }
        });
        const bridge = new TeamDownloadBridge({
          transfer: new TeamTransferClient({ fetchImpl: sourceFetch }),
          delegates: { restitch: delegate },
          events: teamOperationEvents,
          beforeSave: authorize,
          onFailureStage: reportFailureStage
        });
        const abort = () => bridge.cancel(request.operationId);
        signal.addEventListener('abort', abort, { once: true });
        try {
          if (signal.aborted) throw new Error('PROCESS_CANCELED');
          return await bridge.download({
            ...request,
            compress: null,
            process: {
              tool: 'restitch',
              defaults: context.defaults,
              prepared: null,
              screens: null,
              teamId: context.teamId,
              suffix: request.process?.tool === 'restitch' ? request.process.suffix : undefined
            }
          });
        } finally {
          signal.removeEventListener('abort', abort);
          await bridge.shutdown();
        }
      }
    })
  : undefined;
if (nativeRestitchController)
  entitlementGate.onBeforeActorChange(actor => nativeRestitchController.prepareActorChange(actor));
const catalogForeground = hasCapability('catalog-video-foreground-v1')
  ? new CatalogVideoForegroundController({
      nativeInstanceId: catalogRuntimeBootId,
      currentActorId: () => entitlementGate.currentActorId(),
      allowed: () => entitlementGate.status().entitled,
      vault: new NativeRestitchVaultFile(
        path.join(
          applicationSupportRoot(),
          'NativeRestitch',
          config.environment,
          'catalog-foreground.vault'
        ),
        CATALOG_FOREGROUND_VAULT_ACCOUNT
      ),
      redeem: body => callCatalogForeground('redeem', body),
      awaitBinding: (body, signal) => callCatalogForeground('await', body, undefined, signal),
      reconcileCanceled: async (setId, ticket, enrollmentId, oldExecutionBoot) => {
        if (!nativeRestitchController) return false;
        const call = (action: string, body: Record<string, unknown>) =>
          callCatalogForeground(
            action,
            {
              ...body,
              protocolVersion: 1,
              variantProtocolVersion: 1,
              setId,
              enrollmentId,
              nativeInstanceId: oldExecutionBoot
            },
            ticket
          );
        const snapshot = await call('load', {});
        if (
          snapshot.setId !== setId ||
          !Array.isArray(snapshot.children) ||
          snapshot.children.length < 1 ||
          snapshot.children.length > 400
        )
          return false;
        const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
        let recovered = 0;
        let allClosed = true;
        for (const [index, child] of snapshot.children.entries()) {
          if (
            !isRecord(child) ||
            child.index !== index ||
            typeof child.requestId !== 'string' ||
            !uuid.test(child.requestId) ||
            !['queued', 'working', 'unknown', 'registered'].includes(String(child.state))
          )
            return false;
          if (child.state === 'queued' || child.state === 'registered') continue;
          if (typeof child.operationId !== 'string' || !uuid.test(child.operationId)) return false;
          const original = { index, requestId: child.requestId, operationId: child.operationId };
          // A probe: a restarted agent asking whether a child was cancelled is not
          // the old run's sign of life (it delayed the silence takeover by 2 min).
          const pulse = await call('heartbeat', { ...original, probe: true });
          if (
            pulse.continue !== false ||
            pulse.registered !== false ||
            pulse.reason !== 'canceled'
          ) {
            allClosed = false;
            continue;
          }
          const observation = {
            operationId: setId,
            childOperationId: child.operationId,
            requestId: child.requestId,
            readyCount: snapshot.children.filter(
              value => isRecord(value) && value.state === 'registered'
            ).length,
            requestedCount: snapshot.children.length
          };
          diagnosticsLog.record('team', 'catalog_variant_stage', {
            ...observation,
            stage: 'reconciling'
          });
          const closed = await nativeRestitchController
            .reconcileCatalogCancellation(child.operationId, async () => {
              const result = await call('complete', {
                ...original,
                outcome: 'canceled',
                failureCode: 'PROCESS_CANCELED'
              });
              return (
                result.operationId === original.operationId &&
                result.kind === 'terminal' &&
                result.state === 'canceled'
              );
            })
            .catch(() => false);
          diagnosticsLog.record('team', 'catalog_variant_stage', {
            ...observation,
            stage: closed ? 'canceled' : 'unknown',
            ...(closed ? {} : { errorCode: 'PROCESS_RESULT_UNCERTAIN' })
          });
          if (closed) recovered++;
          else allClosed = false;
        }
        return recovered > 0 && allClosed;
      },
      run: async (setId, ticket, enrollmentId, signal, executionNativeInstanceId) => {
        const call = (action: string, body: Record<string, unknown>) =>
          callCatalogForeground(
            action.replace(/^variant_/u, ''),
            {
              ...body,
              protocolVersion: 1,
              setId,
              enrollmentId,
              nativeInstanceId: executionNativeInstanceId
            },
            ticket
          );
        await runCatalogVariantRecovery({
          functionsBase: `${config.backendOrigin}/functions/v1`,
          initialSetId: setId,
          nativeInstanceId: executionNativeInstanceId,
          call,
          closureCall: call,
          process: teamProcessBridge,
          protectedProcess: protectedCatalogVariantProcess,
          signal
        });
        const value = await call('load', {});
        if (
          value.setId !== setId ||
          !Array.isArray(value.children) ||
          value.children.length < 1 ||
          value.children.some((child: unknown) => !isRecord(child) || child.state !== 'registered')
        )
          throw new Error('PROCESS_RESULT_UNCERTAIN');
      }
    })
  : undefined;
const callCatalogForeground = (
  action: string,
  body: Record<string, unknown>,
  ticket?: string,
  signal?: AbortSignal
) => callCatalogVideoForegroundHttp(config.backendOrigin, action, body, ticket, signal);

const teamLandingRenderBridge = new TeamLandingRenderBridge({
  preview: teamPreviewBridge,
  events: teamOperationEvents
});

const modules = createToolModules({
  finderWorkEntitlement: () => entitlementGate.status(),
  compressor: {
    queue,
    estimator,
    imageStore,
    videoStore,
    tailPool: tailPoolSession,
    tailCopies: tailCopyPreparer,
    events: agentEvents,
    tools
  },
  mediaActions,
  landing: { optimizer: landingOptimizer, events: landingEvents },
  landingPreview: { catalog: landingPreviewCatalog, events: landingPreviewEvents },
  landingEditor: new LandingEditor({ tools: () => tools }),
  transcription: { queue: transcriptionQueue, events: transcriptionEvents },
  stitcher: {
    queue: stitchQueue,
    events: stitcherEvents,
    tools: () => tools,
    embedding: () => queue.state().settings.imageEmbedding
  },
  teamWorkspace: {
    screenCache: teamScreenCache,
    preview: teamPreviewBridge,
    process: teamProcessBridge,
    recovery: teamRecoveryWorker,
    nativeRestitch: nativeRestitchController,
    catalogForeground,
    poster: teamPosterBridge,
    spaceDerivatives: spaceDerivativeBridge,
    download: teamDownloadBridge,
    landings: teamLandingRenderBridge,
    library: creativeLibraryProcessBridge,
    restitch: teamRestitchPrepareBridge,
    trimUpload: restitchDelegate,
    inserts: {
      local: localMovies,
      analyzer: insertsAnalyzer,
      captions: insertsCaptions,
      kept: keptMovies
    },
    reinsert: { scanner: reinsertScanner },
    events: teamEvents
  }
});

keepAwake.start();

// Every background producer is paused through its own admission seam. Existing
// claims continue; the final flush proves their results reached durable storage.
async function flushUpdateWorkload() {
  const state = nextWrite(saveChain, () => saveState(queue.persisted()));
  saveChain = state.chain;
  await state.done;
  if (transcriptionPersistTimer) {
    clearTimeout(transcriptionPersistTimer);
    transcriptionPersistTimer = null;
  }
  const transcripts = nextWrite(transcriptionSaveChain, () =>
    saveTranscriptionState(transcriptionQueue.persisted())
  );
  transcriptionSaveChain = transcripts.chain;
  await transcripts.done;
  const stitches = nextWrite(stitcherSaveChain, () =>
    saveStitcherState(stitchQueue.state(), undefined, true)
  );
  stitcherSaveChain = stitches.chain;
  await stitches.done;
  // Which part refused is recorded: «APP_UPDATE_BUSY» alone left a refused update on
  // the owner's Mac to be diagnosed by elimination (next QA, 2026-11-17).
  const participant = async (name: string, flush: (() => Promise<void>) | undefined) => {
    try {
      await flush?.();
    } catch (error) {
      diagnosticsLog.record('update', 'native_update_flush_refused', {
        participant: name,
        error_code:
          error instanceof Error && /^[A-Z_]{3,64}$/u.test(error.message)
            ? error.message
            : 'unknown'
      });
      throw error;
    }
  };
  await participant('team_recovery', () => teamRecoveryWorker.flushForUpdate());
  await participant(
    'catalog_foreground',
    catalogForeground && (() => catalogForeground.flushForUpdate())
  );
  await participant(
    'native_restitch',
    nativeRestitchController && (() => nativeRestitchController.flushForUpdate())
  );
  for (const module of modules)
    await participant(
      `module_${module.id}`,
      module.flushForUpdate && (() => module.flushForUpdate!())
    );
  await powerSaveChain.catch(() => {});
  await savePowerLimit(powerGovernor.limitPercent(), undefined, storedKeepAwake);
  await diagnosticsLog.flushForUpdate();
  await syncUpdateStateFiles([
    defaultStatePath(),
    defaultTranscriptionStatePath(),
    stitcherStatePath(),
    powerStatePath(),
    path.join(applicationSupportRoot(), DIAGNOSTICS_FILE_NAME)
  ]);
}
const updateBarrier = new AgentUpdateCoordinator(
  {
    busy: () => modules.some(module => module.busy()),
    pauseAdmission: () => {
      queue.holdNewTasksForNativeUpdate(true);
      const resumeRecovery = teamRecoveryWorker.pauseForUpdate();
      const resumeForeground = catalogForeground?.pauseForUpdate();
      return () => {
        queue.holdNewTasksForNativeUpdate(false);
        resumeRecovery();
        resumeForeground?.();
      };
    },
    flush: flushUpdateWorkload
  },
  ms => powerGovernor.scaleTimeout(ms)
);
const nativeUpdates = nativeHost
  ? new NativeAppUpdateService({
      host: nativeHost,
      barrier: updateBarrier,
      power: powerGovernor,
      origins: allowedOrigins,
      hub: channelHub,
      bootId: instanceId,
      buildId: config.buildId,
      sourceRevision: config.sourceRevision,
      toolsReady: () => tools.ffmpeg && tools.ffprobe,
      diagnostics: diagnosticsLog,
      exitForUpdate: () => shutdown(UPDATE_HANDOFF_EXIT_CODE, 'update')
    })
  : undefined;
// Reconcile native receipts BEFORE restored background enrollments can run.
// A promised native host that cannot handshake must keep admission closed.
if (nativeUpdates) {
  try {
    await nativeUpdates.start();
  } catch {
    const epoch = updateBarrier.accepting() ? updateBarrier.acquire(instanceId) : null;
    diagnosticsLog.record('update', 'native_update_stage', {
      stage: 'unknown',
      error_code: 'APP_UPDATE_NATIVE_UNAVAILABLE'
    });
    void retryNativeUpdateHandshake(nativeUpdates, epoch);
  }
} else if (
  process.env.AGENT_NATIVE_UPDATE_STARTUP_FAILED === '1' ||
  process.env.AGENT_NATIVE_UPDATES === '1'
) {
  updateBarrier.acquire(instanceId);
  diagnosticsLog.record('update', 'native_update_stage', {
    stage: 'unknown',
    error_code: 'APP_UPDATE_REPLACEMENT_UNKNOWN'
  });
}

/**
 * A slow host is not a missing one. Under Rosetta the first handshake came after the
 * agent's 15 s request budget, and closing admission for the whole session refused every
 * task until Soty was restarted (1.7.0 qualification). The handshake is retried with
 * backoff; admission stays closed only for a bounded window, then work resumes while the
 * retries continue. A host that answers later reconciles its receipts as on a normal start.
 */
async function retryNativeUpdateHandshake(
  service: NonNullable<typeof nativeUpdates>,
  epoch: string | null
) {
  const reopenAt =
    performance.now() + powerGovernor.scaleTimeout(NATIVE_UPDATE_LIMITS.readinessTimeoutMs);
  let held = epoch;
  // A reconciled receipt may need its own attempt hold, so the startup hold is let go
  // just before each try; the handshake's first step is a native read, not work.
  const release = () => {
    if (held === null) return;
    try {
      updateBarrier.release(instanceId, held);
    } catch {
      /* Already released or superseded. */
    }
    held = null;
  };
  let reopened = false;
  for (let attempt = 0; !shuttingDown; attempt++) {
    await new Promise<void>(resolve => {
      setTimeout(resolve, Math.min(30_000, 2_000 * 2 ** Math.min(attempt, 4))).unref();
    });
    if (shuttingDown) return;
    release();
    try {
      await service.start();
      diagnosticsLog.record('update', 'native_update_handshake', {
        outcome: 'recovered',
        attempts: attempt + 1
      });
      return;
    } catch {
      if (performance.now() < reopenAt) {
        if (updateBarrier.accepting()) held = updateBarrier.acquire(instanceId);
      } else if (!reopened) {
        reopened = true;
        diagnosticsLog.record('update', 'native_update_handshake', {
          outcome: 'admission_reopened_without_host',
          attempts: attempt + 1
        });
      }
    }
  }
}

if (catalogForeground) {
  await catalogForeground
    .load()
    .catch(() => diagnosticsLog.record('team', 'recovery_unavailable', {}));
  entitlementGate.onBeforeActorChange(actor => catalogForeground.prepareActorChange(actor));
}
await teamRecoveryWorker
  .load()
  .catch(() => diagnosticsLog.record('team', 'recovery_unavailable', {}));

/**
 * Stops accepting new work across every tool, then exits only after the
 * canonical module list reports that all current work has settled. This lets a
 * replacement launcher take over without interrupting a user's active task.
 */
const requestUpdateDrain = createUpdateHandoff({
  barrier: updateBarrier,
  queue,
  closing: () => shuttingDown,
  handOver: () => shutdown(UPDATE_HANDOFF_EXIT_CODE, 'update'),
  // A failed flush never becomes exit 76: Soty goes on working.
  failed: error =>
    diagnosticsLog.record('update', 'native_update_stage', {
      stage: 'failed',
      error_code: error instanceof AppUpdateError ? error.code : 'unknown'
    })
});

const here = path.dirname(fileURLToPath(import.meta.url));
const app = await buildServer({
  token,
  nativeToken,
  updateHandoffToken,
  requestUpdateDrain,
  nativeUpdates,
  updateBarrier,
  allowedOrigins,
  entitlementGate,
  recoveryInstallationId: () => teamRecoveryWorker.installationId,
  config,
  instanceId,
  startedAt,
  tools,
  queue,
  modules,
  power: powerGovernor,
  powerSampler,
  loginItem,
  interfaceLanguage,
  spaceFolder,
  channelHub,
  webRoot: path.resolve(here, '../../web/dist'),
  diagnostics: diagnosticsLog
});
logError = (error, message) => app.log.error(error, message);

// Whoever signs in takes the folders of the person before them away. A session that is lost leaves nobody signed in,
// and that takes no folder away.
entitlementGate.onBeforeActorChange(async actorId => spaceFolder.welcome(actorId));
spaceFolder.welcome(entitlementGate.signedInActorId());

if (process.env.PACKAGED_APP === '1') {
  mediaToolsTimer = setInterval(() => void refreshMediaTools(), 10_000);
  mediaToolsTimer.unref();
}
if (config.installedReleasePath) {
  // C21. Unreferenced below: a poller that keeps the event loop alive turns
  // "the agent has nothing left to do" into "the agent never exits", and the
  // symptom is a process the user cannot get rid of.
  installedReleaseTimer = setInterval(() => {
    void readFile(config.installedReleasePath as string, 'utf8')
      .then(raw => JSON.parse(raw) as { buildId?: unknown })
      .then(installed => {
        if (typeof installed.buildId === 'string' && installed.buildId !== config.buildId) {
          requestUpdateDrain(installed.buildId);
        }
      })
      .catch(() => undefined);
  }, 3000);
  installedReleaseTimer.unref();
}

/**
 * How long the server close may take before the process exits regardless.
 *
 * Node's `server.close` waits for every connection to end. The streams are ended first,
 * so ordinarily it returns at once; this is for the connection that does not — a peer
 * that never acknowledges the close, an upload that never finishes. Three seconds is
 * long enough for any reply that was already being written and short enough that the
 * launcher waiting on the exit code is not left guessing.
 */
const CLOSE_DEADLINE_MS = 3000;
/**
 * And how long everything before it may: a tool that never lets go would leave a process that
 * holds the port and takes no work, which no host restarts because it has not exited.
 */
const SHUTDOWN_DEADLINE_MS = 20_000;

async function shutdown(code: number, reason: ShutdownReason) {
  if (shuttingDown) return;
  shuttingDown = true;
  // An update that was not flushed must not be reported as handed over.
  setTimeout(() => process.exit(reason === 'update' ? 1 : code), SHUTDOWN_DEADLINE_MS).unref();
  diagnosticsLog.record('shutdown', 'requested', { reason, code });
  if (mediaToolsTimer) clearInterval(mediaToolsTimer);
  if (installedReleaseTimer) clearInterval(installedReleaseTimer);
  try {
    // First: stopping the queues below rewrites the very rows this is read from.
    await noteUnfinishedWork({
      memoryFile: crashResumeFile,
      jobs: {
        compression: queue.persisted().jobs,
        transcription: transcriptionQueue.persisted().jobs,
        stitcher: stitchQueue.state().jobs
      },
      released: releasedCompressions
    });
    await shutdownNativePickers();
    await saveChain;
    if (transcriptionPersistTimer) await persistTranscriptionState();
    await transcriptionSaveChain;
    for (const module of modules) await module.shutdown();
    keepAwake.stop();
    // Resume anything the duty cycler left stopped before the process exits: a
    // suspended child would outlive the agent and never make progress again.
    await nativeUpdates?.close();
    await powerGovernor.shutdown();
    // The same code whether close returns or not. `unref` so the timer itself never
    // holds a process open that would otherwise have finished.
    setTimeout(() => process.exit(code), CLOSE_DEADLINE_MS).unref();
    // Every open stream is told why and ended *before* close: an open stream is a
    // connection, and close waits for connections. Left open, the process would sit on a
    // port it no longer answers, heartbeating "connected" at an interface showing state
    // that is never going to change, and the launcher would never see the exit code.
    channelHub.closeAll(reason);
    EventChannel.closeAll(reason);
    await app.close();
    diagnosticsLog.record('shutdown', 'completed', { reason, code });
  } catch (error) {
    logError(error, 'Shutdown failed');
    diagnosticsLog.record('shutdown', 'failed', { reason, code });
    if (reason === 'update') code = 1;
  }
  // The last thing before exit, so the reason is on disk for the next boot to serve.
  await diagnosticsLog.close();
  process.exit(code);
}

try {
  await app.listen({ host: config.host, port: config.port });
  app.log.info(`Soty Agent: http://${config.host}:${config.port}`);
  diagnosticsLog.record('boot', 'listening');
  nativeUpdates?.afterListening();
  // Only now: a second copy of the app gets no port, and must not remove what the first one makes.
  void localMovies.clear();
  void keptMovies.sweep();
  setInterval(() => void keptMovies.sweep(), 60 * 60_000).unref();
  void resumeAfterCrash();
  void teamRunJournal.removeLeftovers();
  // Again later: a drive comes back, a scanner lets go. Nothing is read when nothing is left.
  setInterval(() => void teamRunJournal.removeLeftovers(), 60 * 60_000).unref();
} catch (error) {
  app.log.error(error);
  // The port is the usual reason, and it is a category, not a secret.
  diagnosticsLog.record('shutdown', 'listen_failed', {
    reason: 'error',
    code: 1,
    cause: errorCodeClass(error)
  });
  await diagnosticsLog.close();
  process.exit(1);
}

/** Starts again what the previous agent was doing when it stopped by itself. */
async function resumeAfterCrash(): Promise<void> {
  if (!hasResumeWork(crashResumePlan)) return;
  const transcriptionJob = (id: string) =>
    transcriptionQueue.state().jobs.find(candidate => candidate.id === id);
  const stitchJob = (id: string) => stitchQueue.state().jobs.find(candidate => candidate.id === id);
  const present = (paths: (string | undefined)[]) =>
    paths.filter((value): value is string => Boolean(value));
  const outcome = await carryOutCrashResume({
    plan: crashResumePlan,
    memoryFile: crashResumeFile,
    leaving: () => shuttingDown,
    ready: () => {
      const { ffmpeg, ffprobe } = queue.state().tools;
      return ffmpeg && ffprobe && updateBarrier.accepting();
    },
    sources: (tool, ids) => {
      if (tool === 'transcription') return present(ids.map(id => transcriptionJob(id)?.inputPath));
      if (tool === 'stitcher') return present(ids.map(id => stitchJob(id)?.sourcePath));
      const wanted = new Set(ids);
      return queue
        .state()
        .jobs.filter(job => wanted.has(job.id))
        .flatMap(job => [job.inputPath, path.dirname(job.outputPath)]);
    },
    start: {
      compression: ids => queue.resume(ids),
      transcription: async ids => {
        let started = 0;
        for (const id of ids) {
          const job = transcriptionJob(id);
          if (job?.status === 'completed') continue;
          if (job && (await transcriptionQueue.start([id], job.quality, job.requestedLanguage)))
            started += 1;
        }
        return started;
      },
      stitcher: async ids => {
        let started = 0;
        for (const id of ids) {
          const job = stitchJob(id);
          // A run that replaces the original may have done so in its last moment. What is there
          // now is then the result, and a second pass would put the screens in twice.
          if (
            job &&
            job.status !== 'done' &&
            (await sourceUnchanged(job.sourcePath, job.source.sizeBytes)) &&
            runStitchAgain(stitchQueue, job, queue.state().settings.imageEmbedding)
          )
            started += 1;
        }
        return started;
      }
    },
    onError: error => logError(error, 'Could not resume work after a restart')
  });
  if (!outcome) return;
  diagnosticsLog.record('boot', 'work_resumed', {
    compression: crashResumePlan.compression.length,
    transcription: crashResumePlan.transcription.length,
    stitcher: crashResumePlan.stitcher.length,
    refused: outcome.refused
  });
}

/** Zero is a row from an older build, which has no size to compare with. */
async function sourceUnchanged(file: string, sizeBytes: number): Promise<boolean> {
  return stat(file).then(
    ({ size }) => sizeBytes === 0 || size === sizeBytes,
    () => false
  );
}

/** `EADDRINUSE`, `EACCES` or `other`: a closed vocabulary for the journal, never the message. */
function errorCodeClass(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'EADDRINUSE' || code === 'EACCES') return code.toLowerCase();
  return 'other';
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void shutdown(0, 'signal');
  });
}
// A rejection nobody caught used to end the process. The queues fire and forget a great
// deal of work by design — a document write, a preview transcode — and
// a full disk in one of them is a reason to log, not to take the running transcription
// and every open connection down with it.
process.on('unhandledRejection', reason => {
  logError(reason, 'Unhandled rejection');
});
if (process.env.PACKAGED_APP === '1') {
  const parentPid = process.ppid;
  const launcherPid = parseLauncherPid(process.env.AGENT_LAUNCHER_PID);
  const watchdog = setInterval(() => {
    if (
      packagedAgentLostLauncher({
        initialParentPid: parentPid,
        currentParentPid: process.ppid,
        launcherPid,
        isAlive: processIsAlive
      })
    ) {
      clearInterval(watchdog);
      void shutdown(0, 'launcher');
    }
  }, 1000);
  watchdog.unref();
}
