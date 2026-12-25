import type { CatalogVideoForegroundController } from '../team-bridge/catalog-video-foreground.js';
import type { NativeRestitchController } from '../team-bridge/native-restitch-controller.js';
import type { TeamScreenCache } from '../team-bridge/screen-cache.js';
import { registerRecoveryRoutes } from '../team-bridge/recovery-enrollment.js';
import type { TeamRecoveryWorker } from '../team-bridge/recovery-worker.js';
import type { FastifyInstance } from 'fastify';
import {
  COMPRESSION_LIFECYCLE,
  LANDING_JOB_LIFECYCLE,
  LANDING_PREVIEW_ITEM_LIFECYCLE,
  MEDIA_ACTION_LIFECYCLE,
  STITCH_LIFECYCLE,
  TRANSCRIPTION_LIFECYCLE,
  type AgentEntitlementStatus,
  type AnyLifecycle,
  type LandingEvent,
  type ImageEmbeddingSettings,
  type LandingPreviewEvent,
  type StitcherEvent,
  type TranscriptionEvent
} from '@video-compressor/shared';
import { registerCompressorRoutes, type CompressorContext } from '../compressor/routes.js';
import type { LandingOptimizer } from '../landing/optimizer.js';
import type { LandingPreviewCatalog } from '../landing-preview/catalog.js';
import { landingEditorModule, type LandingEditor } from '../landing-editor/routes.js';
import { registerLandingPreviewRoutes } from '../landing-preview/routes.js';
import { registerMediaActionRoutes } from '../media-actions/routes.js';
import type { MediaActionQueue } from '../media-actions/queue.js';
import { NativeActivity } from '../native-activity/activity.js';
import { FinderTranscriptions } from '../native-activity/finder-transcriptions.js';
import { registerNativeActivityRoutes } from '../native-activity/routes.js';
import type { TranscriptionQueue } from '../queue/transcription-queue.js';
import type { TeamOperationEvent } from '../team-bridge/events.js';
import type { TeamDownloadBridge } from '../team-bridge/download.js';
import type { TeamLandingRenderBridge } from '../team-bridge/landing-gallery.js';
import type { CreativeLibraryProcessBridge } from '../team-bridge/library.js';
import type { TeamPreviewBridge } from '../team-bridge/preview.js';
import type { TeamProcessBridge } from '../team-bridge/process.js';
import type { RestitchPrepareBridge } from '../team-bridge/restitch-prepare.js';
import type { TeamPosterBridge } from '../team-bridge/poster.js';
import type { SpaceDerivativeBridge } from '../team-bridge/r2-derivatives.js';
import type { StitchQueue } from '../stitcher/queue.js';
import { registerStitcherRoutes } from '../stitcher/routes.js';
import { registerTeamBridgeRoutes } from '../team-bridge/routes.js';
import { registerInsertsRoutes, type InsertsRoutesDeps } from '../inserts/routes.js';
import { registerReinsertRoutes, type ReinsertRoutesDeps } from '../reinsert/routes.js';
import { registerLandingRoutes } from '../landing/routes.js';
import { DirectoryIntake, registerDirectoryIntakeRoutes } from '../files/directory-intake.js';
import { registerTranscriptionRoutes } from '../transcription/routes.js';
import type { PowerGovernor } from '../power/governor.js';
import type { EventChannel } from './sse.js';

/** Server-wide facilities every tool module may rely on. */
export interface ToolContext {
  allowedOrigins: ReadonlySet<string>;
  /** False while a pending update drains work; tools must refuse new tasks. */
  acceptingNewTasks: () => boolean;
  /**
   * The shared CPU budget. Tools read it for thread counts and timeout scaling,
   * and spawn heavy children through `spawnManaged` so the ceiling covers every
   * tool at once rather than each separately.
   */
  power: PowerGovernor;
}

/**
 * One product tool (compressor, landing optimizer, transcriber, …). Adding a
 * tool means implementing this interface and appending it to the array in
 * `createToolModules` — routes, the /health busy flag, and the shutdown chain
 * all follow from the module list.
 */
export interface ToolModule {
  id: string;
  /**
   * The lifecycle this tool's runs follow, or `null` for a module that owns no runs.
   *
   * Declaring it here is what makes the table and the enforcement the same object. Before
   * this, each queue decided legality from its own `if` chains and the interface decided it
   * again from status literals, and the audit found several places where the two had
   * drifted. `null` is only for the team bridge, which relays operations rather than owning
   * a queue of its own.
   */
  lifecycle: AnyLifecycle | null;
  register(app: FastifyInstance, ctx: ToolContext): void;
  busy(): boolean;
  /**
   * Whether the tool is doing work a sleeping computer would interrupt. Absent means `busy()`;
   * a tool whose `busy()` also counts waiting or asking (it holds an app update, not the
   * computer's sleep) answers this separately — see power/keep-awake.ts.
   */
  working?(): boolean;
  /**
   * Stop one run. Resolves false when there is no such run, or it has already finished.
   *
   * Required rather than optional, so "this tool cannot be stopped" is a compile error
   * rather than something a user discovers. Every tool that can start work can stop it —
   * that is FR-005, and making it structural is the only way it stays true for the tool
   * somebody adds next year.
   */
  cancel(id: string): Promise<boolean>;
  /** Stop everything this tool is running, and report how many runs that was (FR-007). */
  cancelAll(): Promise<number>;
  /** Flush durable state without cancelling work or stopping schedulers. */
  flushForUpdate?(): Promise<void>;
  shutdown(): Promise<void>;
}

export interface ToolModulesDeps {
  compressor: CompressorContext;
  mediaActions: MediaActionQueue;
  landing: { optimizer: LandingOptimizer; events: EventChannel<LandingEvent> };
  landingPreview: {
    catalog: LandingPreviewCatalog;
    events: EventChannel<LandingPreviewEvent>;
  };
  /** The landing editor (097); an agent without it does not announce the capability. */
  landingEditor?: LandingEditor;
  transcription: { queue: TranscriptionQueue; events: EventChannel<TranscriptionEvent> };
  stitcher: {
    queue: StitchQueue;
    events: EventChannel<StitcherEvent>;
    tools: () => { ffmpeg: boolean; ffprobe: boolean };
    /** The compressor's live screen settings — the stitcher keeps no second copy. */
    embedding: () => ImageEmbeddingSettings;
  };
  teamWorkspace: {
    nativeRestitch?: NativeRestitchController;
    catalogForeground?: CatalogVideoForegroundController;
    screenCache?: TeamScreenCache;
    preview: TeamPreviewBridge;
    process: TeamProcessBridge;
    recovery?: TeamRecoveryWorker;
    poster: TeamPosterBridge;
    spaceDerivatives?: SpaceDerivativeBridge;
    download: TeamDownloadBridge;
    landings: TeamLandingRenderBridge;
    library: CreativeLibraryProcessBridge;
    restitch: RestitchPrepareBridge;
    trimUpload?: import('../team-bridge/process.js').TeamProcessDelegate;
    /** The inserts page: reading a voiceover and taking caption pictures before an export. */
    inserts?: Omit<InsertsRoutesDeps, 'acceptingNewTasks'>;
    /** The replace-inserts page (088): finding the old inserts of a finished video. */
    reinsert?: Omit<ReinsertRoutesDeps, 'acceptingNewTasks'>;
    events: EventChannel<TeamOperationEvent>;
  };
  /**
   * Whether the account may start an entitled Finder action (compression, transcription), and
   * why not; entitled when entitlement is not enforced. Asked where Finder work starts, never
   * on the feed.
   * Absent, nothing is gated — as for a host without entitlement.
   */
  finderWorkEntitlement?: () => AgentEntitlementStatus;
}

/**
 * Assembles the tool modules in their canonical order. Shutdown iterates this
 * array as-is, preserving the historical chain: estimator → compressor queue →
 * media actions → landing optimizer → transcription queue.
 */
export function createToolModules(deps: ToolModulesDeps): ToolModule[] {
  const { compressor, mediaActions, landing, landingPreview, transcription, teamWorkspace } = deps;
  const { landingEditor } = deps;
  let trimUploadBusy = () => false;
  const { stitcher } = deps;
  const directoryIntake = new DirectoryIntake();
  // The file-manager bridge spans three tools, so it is assembled here where all three are
  // in hand, and its routes ride on the media-actions module that has always owned
  // `/native/` file actions.
  const finderTranscriptions = new FinderTranscriptions(transcription.queue);
  const nativeActivity = new NativeActivity({
    mediaActions,
    compressor: compressor.queue,
    transcriptions: finderTranscriptions,
    previews: () => teamWorkspace.spaceDerivatives?.progress() ?? null
  });
  /** Everything the team bridge runs on this computer, except the background worker's asking. */
  const teamWorkActive = () =>
    Boolean(teamWorkspace.inserts?.local?.busy()) ||
    Boolean(teamWorkspace.reinsert?.scanner.busy()) ||
    teamWorkspace.preview.busy() ||
    teamWorkspace.process.busy() ||
    teamWorkspace.poster.busy() ||
    Boolean(teamWorkspace.spaceDerivatives?.busy()) ||
    teamWorkspace.download.busy() ||
    teamWorkspace.landings.busy() ||
    teamWorkspace.library.busy() ||
    teamWorkspace.restitch.busy() ||
    trimUploadBusy() ||
    (teamWorkspace.nativeRestitch?.busy() ?? false) ||
    (teamWorkspace.catalogForeground?.busy() ?? false);
  return [
    {
      id: 'files',
      lifecycle: null,
      register: app => registerDirectoryIntakeRoutes(app, directoryIntake),
      busy: () => directoryIntake.busy(),
      cancel: async () => false,
      cancelAll: async () => 0,
      shutdown: async () => directoryIntake.shutdown()
    },
    {
      id: 'compressor',
      lifecycle: COMPRESSION_LIFECYCLE,
      register: app => registerCompressorRoutes(app, compressor),
      busy: () => compressor.queue.workActive(),
      cancel: id => compressor.queue.cancel(id),
      cancelAll: () => compressor.queue.cancelAll(),
      shutdown: async () => {
        await compressor.estimator.shutdown();
        await compressor.queue.shutdown();
      }
    },
    {
      id: 'media-actions',
      lifecycle: MEDIA_ACTION_LIFECYCLE,
      register: (app, ctx) => {
        registerMediaActionRoutes(app, {
          mediaActions,
          acceptingNewTasks: ctx.acceptingNewTasks,
          compressorState: () => compressor.queue.state(),
          onConversionsAccepted: jobs => nativeActivity.trackMediaActions(jobs)
        });
        registerNativeActivityRoutes(app, {
          activity: nativeActivity,
          acceptingNewTasks: ctx.acceptingNewTasks,
          entitlement: deps.finderWorkEntitlement
        });
      },
      busy: () => mediaActions.workActive() || nativeActivity.busy(),
      cancel: id => mediaActions.cancel(id),
      cancelAll: () => mediaActions.cancelAll(),
      shutdown: () => mediaActions.shutdown()
    },
    {
      id: 'landing',
      lifecycle: LANDING_JOB_LIFECYCLE,
      register: (app, ctx) =>
        registerLandingRoutes(app, {
          optimizer: landing.optimizer,
          events: landing.events,
          acceptingNewTasks: ctx.acceptingNewTasks
        }),
      busy: () => landing.optimizer.state().running,
      flushForUpdate: () => landing.optimizer.flushForUpdate(),
      cancel: id => landing.optimizer.cancel(id),
      cancelAll: () => landing.optimizer.cancelAll(),
      shutdown: () => landing.optimizer.shutdown()
    },
    {
      id: 'landing-preview',
      lifecycle: LANDING_PREVIEW_ITEM_LIFECYCLE,
      register: (app, ctx) =>
        registerLandingPreviewRoutes(app, {
          catalog: landingPreview.catalog,
          events: landingPreview.events,
          acceptingNewTasks: ctx.acceptingNewTasks
        }),
      busy: () => landingPreview.catalog.busy(),
      flushForUpdate: () => landingPreview.catalog.flushForUpdate(),
      // A preview run is a single render of the whole catalog, so stopping one item and
      // stopping the run are the same act. Reporting the count keeps `cancelAll` honest
      // about whether anything was actually stopped.
      cancel: async () => landingPreview.catalog.cancel(),
      cancelAll: async () => (landingPreview.catalog.cancel() ? 1 : 0),
      shutdown: () => landingPreview.catalog.shutdown()
    },
    ...(landingEditor ? [landingEditorModule(landingEditor)] : []),
    {
      id: 'transcription',
      lifecycle: TRANSCRIPTION_LIFECYCLE,
      register: (app, ctx) =>
        registerTranscriptionRoutes(app, {
          queue: transcription.queue,
          events: transcription.events,
          acceptingNewTasks: ctx.acceptingNewTasks
        }),
      busy: () => transcription.queue.workActive(),
      cancel: async id => transcription.queue.cancel(id),
      cancelAll: async () => transcription.queue.cancelAll(),
      shutdown: () => transcription.queue.shutdown()
    },
    {
      id: 'stitcher',
      lifecycle: STITCH_LIFECYCLE,
      register: (app, ctx) =>
        registerStitcherRoutes(app, {
          queue: stitcher.queue,
          events: stitcher.events,
          tools: stitcher.tools,
          embedding: stitcher.embedding,
          acceptingNewTasks: ctx.acceptingNewTasks
        }),
      busy: () => stitcher.queue.workActive(),
      cancel: id => stitcher.queue.cancel(id),
      cancelAll: () => stitcher.queue.cancelAll(),
      shutdown: () => stitcher.queue.shutdown()
    },
    {
      id: 'team-workspace',
      // No queue of its own: the bridge relays operations to the tools above, and each of
      // those enforces its own lifecycle. A lifecycle here would be a second, redundant
      // declaration of the same runs.
      lifecycle: null,
      register: (app, ctx) => {
        if (teamWorkspace.recovery)
          registerRecoveryRoutes(app, teamWorkspace.recovery, ctx.acceptingNewTasks);
        trimUploadBusy = registerTeamBridgeRoutes(app, {
          screenCache: teamWorkspace.screenCache,
          nativeRestitch: teamWorkspace.nativeRestitch,
          catalogForeground: teamWorkspace.catalogForeground,
          preview: teamWorkspace.preview,
          process: teamWorkspace.process,
          poster: teamWorkspace.poster,
          spaceDerivatives: teamWorkspace.spaceDerivatives,
          download: teamWorkspace.download,
          landings: teamWorkspace.landings,
          library: teamWorkspace.library,
          restitch: teamWorkspace.restitch,
          trimUpload: teamWorkspace.trimUpload,
          events: teamWorkspace.events,
          acceptingNewTasks: ctx.acceptingNewTasks
        });
        if (teamWorkspace.inserts)
          registerInsertsRoutes(app, {
            ...teamWorkspace.inserts,
            acceptingNewTasks: ctx.acceptingNewTasks
          });
        if (teamWorkspace.reinsert)
          registerReinsertRoutes(app, {
            ...teamWorkspace.reinsert,
            acceptingNewTasks: ctx.acceptingNewTasks
          });
      },
      busy: () => teamWorkActive() || (teamWorkspace.recovery?.busyForUpdate() ?? false),
      // The background worker asks for work every thirty seconds; only a set it is actually
      // running counts as work that sleep would interrupt.
      working: () => teamWorkActive() || (teamWorkspace.recovery?.working() ?? false),
      // Cancellation belongs to whichever tool is doing the work; the bridge holds nothing
      // to stop. Reported as "no such run" rather than pretended away.
      cancel: async id =>
        teamWorkspace.inserts?.local?.cancel(id) ||
        (teamWorkspace.nativeRestitch?.cancelOperation(id) ?? false),
      cancelAll: async () =>
        Number(teamWorkspace.inserts?.local?.cancel() ?? false) +
        ((await teamWorkspace.nativeRestitch?.cancelAll()) ?? 0),
      shutdown: async () => {
        await teamWorkspace.inserts?.local?.stop();
        await teamWorkspace.catalogForeground?.shutdown();
        await teamWorkspace.nativeRestitch?.shutdown();
        await teamWorkspace.recovery?.shutdown();
        await teamWorkspace.restitch.shutdown();
        await teamWorkspace.poster.shutdown();
        await teamWorkspace.spaceDerivatives?.shutdown();
        await teamWorkspace.library.shutdown();
        await teamWorkspace.landings.shutdown();
        await teamWorkspace.download.shutdown();
        await teamWorkspace.process.shutdown();
        await teamWorkspace.preview.shutdown();
      }
    }
  ];
}
