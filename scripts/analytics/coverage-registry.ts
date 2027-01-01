/**
 * 031 — Capability coverage registry: the single source of truth for what the
 * analytics CLI expects every product capability to emit, and whether a
 * producer for each signal exists today.
 *
 * `audit` compares this registry with the events observed in a period;
 * `inspect` reconstructs one attempt's stages from it; the aggregate commands
 * (`friction`, `updates`, `onboarding`, `features`, `cohorts`) read it to know
 * which signals they may compute from and which they must report as
 * `unsupported_by_producer`.
 *
 * Producer status vocabulary:
 * - `emitted`: a call site in `apps/web/src` (or `packages/shared`) tracks the event today.
 * - `pending_producer`: a producer is planned but has not landed (031's own T005/T008/
 *   T009/T010 producers have). The CLI must not compute from it until it lands.
 * - `unsupported_by_producer`: the name is declared in the event contract but nothing
 *   emits it and nothing is planned (legacy onboarding/pairing names, agent-side update
 *   stages the browser cannot observe, metadata-only team surfaces).
 *
 * Shape follows `specs/031-platform-autoanalytics/data-model.md` ("Coverage registry"),
 * extended with `stageEvents` (which events prove which stage — `inspect` needs it) and
 * per-signal `producerStatus` overrides. Nothing here touches the database.
 */
import type { AnalyticsEventName } from '../../apps/web/src/analytics/events.js';
import { RECOVERY_RETIREMENT_STAGES } from '../../packages/shared/src/team/recovery.js';

/**
 * Event names this registry references before `apps/web/src/analytics/events.ts`
 * declares them (the producer work is concurrent). The registry test lets exactly
 * these names be absent from `analyticsEventNames`. Empty since 031 T008/T009 landed
 * `tool_ready`, `analytics_delivery_report` and `stitch_completed|failed`.
 */
export const PENDING_PRODUCER_EVENTS = [] as const;
export type PendingProducerEvent = (typeof PENDING_PRODUCER_EVENTS)[number];

export type RegistryEventName = AnalyticsEventName | PendingProducerEvent;

export type ProducerStatus = 'emitted' | 'pending_producer' | 'unsupported_by_producer';
export type Correlation = 'run_id' | 'flow_id' | 'attempt_id' | 'workflow_id' | 'none';
export type CapabilityTool =
  | 'compressor'
  | 'stitcher'
  | 'transcription'
  | 'landing-optimizer'
  | 'landing-preview'
  | 'two-factor'
  | 'landing-editor'
  | 'team'
  | 'link'
  | 'update'
  | 'onboarding'
  | 'analytics'
  | 'navigation';
export type CapabilityPlatform = 'macos' | 'windows';

export interface CapabilitySignal {
  event: RegistryEventName;
  /** Which identifier correlates this signal with the rest of the attempt. */
  correlate: Correlation;
  /** Overrides the capability's `producerStatus` for this one signal. */
  producerStatus?: ProducerStatus;
  /** Optional `properties` discriminator when one event name serves several capabilities. */
  outcome?: string;
  /** Closed discriminator for a capability sharing generic 031 operation events. */
  flowStep?:
    | `workspace_${'task_copy' | 'task_detach' | 'task_cleanup' | 'bulk_trash' | 'restore'}`
    | `landing_editor_${'open' | 'analyze' | 'forms' | 'translate' | 'pictures' | 'media' | 'export'}`
    | `studio_${'analysis' | 'plan' | 'find' | 'restore' | 'space' | 'local' | 'draft' | 'edit'}`
    | 'theme'
    | 'catalog_image_prompt'
    | 'catalog_image_pool'
    | 'recovery_retirement_ack'
    | 'auth_session_sdk_logout'
    | 'auth_profile_refresh'
    | 'auth_profile_update'
    | `launch_defaults_${'read' | 'save' | 'apply'}_${'offer' | 'workspace'}`
    | `launch_defaults_${'read' | 'save'}_workspace_names`
    | `launch_copy_marks_${'read' | 'write'}`
    | 'launch_notes_copy'
    | 'launch_account_picker'
    | 'launch_settings_editor'
    | 'launch_detail_session'
    | 'launch_batch_admission'
    | 'transcript_translation'
    | `launch_assistant_${'send' | 'launch' | 'open'}`
    | 'launch_batch_loading'
    | 'background_retry'
    | `background_setup_${'ownership' | 'enroll' | 'delegate' | 'confirm' | 'ready'}`
    | `meta_${'options' | 'link' | 'businesses' | 'connect' | 'disconnect' | 'create' | 'status'}`
    | 'members_list'
    | 'assignees_list'
    | `task_${'create' | 'list' | 'read' | 'update' | 'editor_refresh' | 'editor_preserve_draft'}`
    | 'member_permissions_save'
    | 'member_remove'
    | 'member_access_refresh'
    | `catalog_manager_${'list' | 'filter' | 'profile' | 'bulk' | 'template' | 'run' | 'retry' | 'stop' | 'restitch_claim' | 'publication' | 'video_create' | 'replace_video' | 'content' | 'search' | 'copy_link' | 'menu' | 'card' | 'history' | 'create'}`
    | `material_link_${'get_link' | 'share' | 'confirm' | 'readback' | 'clipboard' | 'close'}`
    | `space_folder_${'turn_on' | 'renew' | 'turn_off' | 'sign_out' | 'answer' | 'command' | 'file'}`;
}

export interface Capability {
  currentLifecycle?:
    | { retiredSinceApiVersion: 6; historicalCoverage: 'unknown' }
    | {
        retiredSinceContentPolicyVersion: 1;
        basis: 'source_policy';
        historicalCoverage: 'unknown';
      };
  /** `tool.operation`, e.g. `compressor.run`. */
  id: string;
  tool: CapabilityTool;
  /** Human title for tables. */
  title: string;
  /** Ordered stages of the journey; the last one is the terminal stage. */
  stages: string[];
  /** Which events prove a stage. A stage with no entry is unobservable or informational. */
  stageEvents: Partial<Record<string, RegistryEventName[]>>;
  start: CapabilitySignal[];
  terminal: CapabilitySignal[];
  readiness?: CapabilitySignal;
  error?: CapabilitySignal;
  platforms: CapabilityPlatform[];
  /** Stages that cannot be observed from analytics by design; said out loud, never counted. */
  unobservable: string[];
  /** Default producer status for every signal of this capability. */
  producerStatus: ProducerStatus;
  /** Where the truth lives. `authoritative_table` means a database view, not the event stream. */
  source: 'events' | 'authoritative_table';
  /** First web build that emits the signals, when known. */
  sinceWebBuild?: string;
  /** When `tool` is a column filter (events shared by several tools), the `tool` column value. */
  toolColumn?: string;
  note?: string;
}

const BOTH: CapabilityPlatform[] = ['macos', 'windows'];

/** Web build that shipped the 032 link lifecycle; the current PRODUCT_VERSION at that time. */
const LINK_SINCE_WEB_BUILD = '1.2.5';

export const COVERAGE_REGISTRY: readonly Capability[] = [
  {
    id: 'team.hevc_compatibility',
    tool: 'team',
    title: 'Native HEVC catalog compatibility',
    stages: [
      'started',
      'cache_check',
      'converting',
      'verifying',
      'compatible_source_ready',
      'catalog_published',
      'result_visible'
    ],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    source: 'authoritative_table',
    producerStatus: 'emitted',
    unobservable: [
      'Local preparation does not prove catalog publication or visible browser delivery. Missing, delayed or retained-away native journals leave interruption and recovery unknown.'
    ],
    note: 'inspect reads bounded operation/shared normalization IDs from forwarded stitcher/hevc_normalization_* journal records; investigate diagnoses the subject-scoped journal. Independent consumers retain their own outcome when a shared conversion continues. A digest/policy-verified cache hit is local readiness, never delivery. Only opaque IDs, closed stages/causes, recipe version and duration buckets are forwarded, without names, paths, hashes, media or provider payloads. Real SDR/Main10/PQ/HLG/VFR/rotation/native-delegate tests, concurrent consumer cancellation and producer-to-ingest-to-SELECT-only diagnosis qualify this path; platform hardware playback is separate.'
  },

  ...(['options', 'link', 'businesses', 'connect', 'disconnect', 'create', 'status'] as const).map(
    (action): Capability => ({
      id: 'team.meta_' + action,
      tool: 'team',
      title: 'Meta catalog ' + action,
      stages: ['requested', 'response'],
      stageEvents: {
        requested: ['operation_started'],
        response: ['operation_completed', 'operation_failed']
      },
      start: [{ event: 'operation_started', correlate: 'flow_id', flowStep: `meta_${action}` }],
      terminal: (['operation_completed', 'operation_failed'] as const).map(event => ({
        event,
        correlate: 'flow_id',
        flowStep: `meta_${action}`
      })),
      platforms: BOTH,
      producerStatus: 'emitted',
      source: 'events',
      unobservable: [
        'Missing response or delayed delivery leaves the remote write unknown. Re-read the stored receipt. A linked feed does not prove product import.'
      ],
      note: 'One opaque flow per request. action_identifier distinguishes feed linkage, partial catalog and observed products. No provider IDs or tokens.'
    })
  ),
  {
    id: 'team.background_setup',
    tool: 'team',
    title: 'Automatic background ownership setup',
    stages: ['ownership', 'enroll', 'delegate', 'confirm', 'ready'],
    stageEvents: {},
    start: ['ownership', 'enroll', 'delegate', 'confirm'].map(stage => ({
      event: 'operation_started' as const,
      correlate: 'flow_id' as const,
      flowStep: `background_setup_${stage}` as CapabilitySignal['flowStep']
    })),
    terminal: [
      { event: 'operation_completed', correlate: 'flow_id', flowStep: 'background_setup_ready' },
      ...(['ownership', 'enroll', 'delegate', 'confirm', 'ready'] as const).flatMap(stage => [
        {
          event: 'operation_failed' as const,
          correlate: 'flow_id' as const,
          flowStep: `background_setup_${stage}` as const
        },
        {
          event: 'operation_cancelled' as const,
          correlate: 'flow_id' as const,
          flowStep: `background_setup_${stage}` as const
        }
      ])
    ],
    platforms: BOTH,
    producerStatus: 'emitted',
    source: 'events',
    unobservable: [
      'Missing or delayed browser signals leave enrollment or readiness unknown. Protected native status and recovery journal are fallback evidence; setup success does not prove media generation or visible result delivery.'
    ],
    note: 'Automatic authenticated setup reuses secure native enrollment, exact ticket replay and actor/session fences. inspect reconstructs each closed stage independently; a completed enrollment stage is not a completed setup. Only opaque flow IDs, closed stages/outcomes/error codes are collected, never tickets, paths, provider payloads or names.'
  },

  {
    id: 'team.background_retry',
    tool: 'team',
    title: 'Retry background work on this computer',
    stages: ['retry_requested', 'retry_status_read'],
    stageEvents: {
      retry_requested: ['operation_started'],
      retry_status_read: ['operation_completed']
    },
    start: [{ event: 'operation_started', correlate: 'flow_id', flowStep: 'background_retry' }],
    terminal: [
      { event: 'operation_completed', correlate: 'flow_id', flowStep: 'background_retry' },
      { event: 'operation_failed', correlate: 'flow_id', flowStep: 'background_retry' }
    ],
    platforms: BOTH,
    producerStatus: 'emitted',
    source: 'events',
    unobservable: [
      'A retry acceptance and status read do not prove work ran or video became visible. Missing browser or native journal records leave the outcome or server-limited action unknown. A legacy blocked status may omit its error code.'
    ],
    note: 'The native recovery_state journal correlates explicit retry_requested and retry_accepted by flow_id, request_id and delegation_id. Server rate waits/resumes name probe, claim or rotate in reason, retain RATE_LIMITED, and do not consume retry budget. A successful probe confirms admission only; reconcile request and catalog delivery separately. No credentials, paths or user content.'
  },

  {
    id: 'team.catalog_global_images',
    tool: 'team',
    title: 'Global catalog image pool',
    stages: [
      'import_collecting',
      'import_sealed',
      'validating',
      'publishing',
      'serving_probe',
      'allocated',
      'confirmed',
      'activated',
      'retirement_pending',
      'retirement_verified',
      'external_untouched'
    ],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    producerStatus: 'emitted',
    source: 'authoritative_table',
    unobservable: [
      'HTTP proof does not establish browser delivery, provider cache fanout or Meta ingestion.',
      'Missing, delayed or expired journal stages remain unknown. Counters are current confirmed catalog+image pairs, never ad impressions.',
      'Activation, compatible rollback builds, exact-source installed platform acceptance and provider retirement remain release prerequisites.'
    ],
    note: '052 global-images reads narrowly granted policy/image/cleanup projections in one SQL snapshot. Immutable flow/attempt journal and exact pair receipts are independent of client telemetry. Legacy private settings become retired at the global policy epoch; absence after activation is expected. External originals and permissions are never deleted.'
  },
  {
    id: 'team.restitch_tail_video',
    tool: 'team',
    title: 'Restitch · tail video pool and what the tail was made from',
    stages: ['pool_state', 'tail_recorded'],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    producerStatus: 'emitted',
    source: 'authoritative_table',
    unobservable: [
      'Only a space or catalog that chose a video tail writes a record: image tails are not counted, and an agent whose journal never reached the database is absent, so run counts are a lower bound.',
      'issued_count is candidates handed out, not tails cut. The pool is current state; --as-of does not reconstruct it.'
    ],
    note: '086 tail-videos reads public.analytics_restitch_global_videos (state, duration, size, issued_count; no object key or checksum) and the agent journal record stitcher/restitch_tail (tailKind, tailSource, tailFailures, tailPrepareMs, tailFitCacheHit, tailFitSource), unsupported (not zero) when either source is absent. The server-side draw (options.tailDraw) is not projected.'
  },
  {
    id: 'team.restitch_selection',
    tool: 'team',
    title: 'Restitch · bounded selection storage',
    stages: [
      'context_observed',
      'candidate_recorded',
      'range_reserved',
      'range_accounted',
      'screen_validation_recorded',
      'video_processed',
      'result_visible'
    ],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    producerStatus: 'pending_producer',
    source: 'authoritative_table',
    unobservable: [
      'No public root initializer or product path is enabled in this storage foundation.',
      'A held reservation is not proof of upstream execution or nonexecution. Dedicated issued/consumed/abandoned authority counters are current bookkeeping only; consumption is not provider I/O. Screen validation is not video creation or delivery.',
      'Rejection causes, accepted automated recipes, executor aliases and product wiring of protected upstream measurement remain unimplemented. Current rows do not reconstruct historical state.'
    ],
    note: 'Service-only immutable scope, canonical CAS and exact late bookkeeping are verified independently. Internal manual admission and owned executor epochs preserve bounded pool observations and historical claims. Native control, observed quiescence, session binding and the complete product producer remain pending; this entry is not advertised executor support.'
  },

  {
    id: 'onboarding.macos_architecture',
    tool: 'onboarding',
    title: 'Mac · architecture-specific installer and native readiness',
    stages: ['choice', 'download_requested', 'native_boot', 'link_ready', 'result_visible'],
    stageEvents: {
      download_requested: ['install_download_clicked'],
      link_ready: ['agent_connected']
    },
    start: [{ event: 'install_download_clicked', correlate: 'none' }],
    terminal: [],
    platforms: ['macos'],
    unobservable: [
      'download_bytes',
      'install',
      'native_boot',
      'physical_host_architecture',
      'result_visible'
    ],
    producerStatus: 'emitted',
    source: 'events',
    note: 'Native runtime architecture and package_target are closed properties separate from browser architecture and installer_target request intent. Requested installer targets do not establish native installation; disabled-option intent remains unobserved. A click does not prove installer bytes, boot or delivery; there is no supported cross-device download→boot join. Legacy records remain unknown. Bounded pre-server startup records are available locally through diagnostics and the startup CLI; native_startup_id joins subsequent signals when collection is enabled. Intel qualification follows owner-ratified intel-user-feedback-v1: static checks precede release without an Intel host; native runtime confirmation is first-user feedback and remains unverified until observed. Apple public trust and other required release evidence remain independent gates.'
  },
  {
    id: 'onboarding.windows_launcher',
    tool: 'onboarding',
    title: 'Windows · native launcher readiness and shutdown',
    stages: [
      'spawn_requested',
      'spawned',
      'probe',
      'ready',
      'timeout',
      'dialog_closed',
      'child_stopped'
    ],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: ['windows'],
    source: 'events',
    producerStatus: 'pending_producer',
    unobservable: [
      'Native launcher probes and dialog-driven termination are not collected. Agent boot records and browser connection success do not prove launcher readiness.',
      'A failure before the agent starts needs bounded durable launcher evidence and delivery on a later authenticated connection; missing delivery remains unknown.'
    ],
    note: 'Incident 2026-10-26, build 1.2.8+73: the Windows readiness dialog can coexist with a working browser connection. Track T027 in platform analytics tasks; do not infer a proxy, timeout cause or resolution from agent listening alone.'
  },
  {
    id: 'team.process_output_cleanup',
    tool: 'team',
    title: 'Team · canceled process output reconciliation',
    stages: [
      'reserved',
      'upload_started',
      'published',
      'cleanup_pending',
      'trash_confirmed',
      'attention'
    ],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    producerStatus: 'pending_producer',
    source: 'authoritative_table',
    unobservable: [
      'A settled local request or provider 404 does not prove that a late upload cannot commit.',
      'Legacy operations without captured ownership remain unknown. The current projection omits rows changed after as-of instead of reconstructing history.',
      'Database state and provider readback do not prove browser delivery. Producer and worker integration is implemented but full real-agent and scheduled-provider acceptance is not yet verified.'
    ],
    note: 'The private ownership ledger and restricted workspace projection record exact operation identity, grant expiry, bounded leases and cleanup outcomes without exposing provider identifiers or content. investigate reads the projection and points uncertainty at the ownership code map. Keep pending_producer until the real agent, Edge start/finalize and cleanup worker are wired and verified.'
  },
  {
    id: 'members.access_refresh',
    tool: 'team',
    title: 'Membership signal and authoritative access reread',
    stages: ['requested', 'terminal'],
    stageEvents: {
      requested: ['operation_started'],
      terminal: ['operation_completed', 'operation_failed']
    },
    start: [
      { event: 'operation_started', correlate: 'attempt_id', flowStep: 'member_access_refresh' }
    ],
    terminal: [
      { event: 'operation_completed', correlate: 'attempt_id', flowStep: 'member_access_refresh' },
      { event: 'operation_failed', correlate: 'attempt_id', flowStep: 'member_access_refresh' }
    ],
    error: { event: 'error_occurred', correlate: 'attempt_id', flowStep: 'member_access_refresh' },
    platforms: BOTH,
    producerStatus: 'emitted',
    source: 'events',
    unobservable: [
      'A signal never delivered to a disconnected browser cannot emit a refresh attempt. Inspect the durable own-row revision and current membership.',
      'Completion proves an authoritative access reread, not a visible DOM commit. Browser interruption or absent terminal remains unknown.',
      'The separate invitation/seat read is not proved by access or member-list completion. Compare the current protected tariff/invitation snapshot and native counts; absent evidence remains unknown.'
    ],
    note: '036: role changes and removal invalidate the affected client; membership and invitation changes also invalidate current managers through their own content-free rows. Members and pending seats reread the shared workspace revision. Reconnect/foreground still reread authoritatively. Opaque attempt/flow IDs only; no target identity, role or permission values. Synthetic local capture is separate from ordinary disabled beta analytics. Authoritative view=false also unmounts retained workspace content and media (036 T133); a successful access-refresh attempt proves the reread, while browser removal/restoration needs separate UI evidence. No permission values or content are emitted.'
  },

  {
    id: 'members.assignees',
    tool: 'team',
    title: 'Safe assignee directory read',
    stages: ['requested', 'terminal'],
    stageEvents: {
      requested: ['operation_started'],
      terminal: ['operation_completed', 'operation_failed']
    },
    start: [{ event: 'operation_started', correlate: 'attempt_id', flowStep: 'assignees_list' }],
    terminal: [
      { event: 'operation_completed', correlate: 'attempt_id', flowStep: 'assignees_list' },
      { event: 'operation_failed', correlate: 'attempt_id', flowStep: 'assignees_list' }
    ],
    error: { event: 'error_occurred', correlate: 'attempt_id', flowStep: 'assignees_list' },
    platforms: BOTH,
    producerStatus: 'emitted',
    source: 'events',
    unobservable: [
      'Completion proves a validated view-authorized directory response, not a visible selected option. Native browser evidence is separate.',
      'A missing terminal or unavailable directory remains unknown; the stored task assignee snapshot is a safe display fallback.'
    ],
    note: 'Tasks and Launches reuse the existing narrow projection. No assignee identity, label, email, role or permission values enter events. Full member-management reads stay restricted.'
  },

  ...(['members_list', 'member_permissions_save', 'member_remove'] as const).map(
    (step): Capability => ({
      id:
        step === 'members_list'
          ? 'members.list'
          : step === 'member_permissions_save'
            ? 'members.permissions'
            : 'members.remove',
      tool: 'team',
      title:
        step === 'members_list'
          ? 'Members list delivery'
          : step === 'member_permissions_save'
            ? 'Member permissions save and delivery'
            : 'Member removal and delivery',
      stages: ['requested', ...(step === 'members_list' ? [] : ['accepted']), 'terminal'],
      stageEvents: {
        requested: ['operation_started'],
        ...(step === 'members_list' ? {} : { accepted: ['operation_stage_completed' as const] }),
        terminal: [
          'operation_completed',
          'operation_failed',
          ...(step === 'members_list' ? ['operation_cancelled' as const] : [])
        ]
      },
      start: [{ event: 'operation_started', correlate: 'attempt_id', flowStep: step }],
      terminal: [
        { event: 'operation_completed', correlate: 'attempt_id', flowStep: step },
        { event: 'operation_failed', correlate: 'attempt_id', flowStep: step },
        ...(step === 'members_list'
          ? [
              {
                event: 'operation_cancelled' as const,
                correlate: 'attempt_id' as const,
                flowStep: step
              }
            ]
          : [])
      ],
      error: { event: 'error_occurred', correlate: 'attempt_id', flowStep: step },
      platforms: BOTH,
      unobservable: [
        'Unsaved permission values and draft gestures are deliberately uncollected.',
        'A lost mutation reply or browser interruption cannot prove whether the server committed. Check the existing protected membership audit and read current permissions before retrying.'
      ],
      producerStatus: 'emitted',
      source: 'events',
      note: 'Only opaque flow and attempt IDs and closed failure codes are collected. List requests cancel when obsolete. Mutation acceptance proves a valid server response; completion follows React commit of the member list and success feedback. An absent terminal remains unknown, never success or a proved cancellation. Beta analytics is disabled; producer and CLI regressions provide local evidence. Existing membership.updated and membership.removed server audits remain authoritative. No new SQL or production writes.'
    })
  ),
  ...(['task_copy', 'task_detach', 'task_cleanup', 'bulk_trash', 'restore'] as const).map(
    action => ({
      id: `team.workspace_${action}`,
      tool: 'team' as const,
      title: `Workspace · ${action}`,
      stages: ['requested', 'observed_stage', 'terminal'],
      stageEvents: {
        requested: ['operation_started' as const],
        observed_stage: ['operation_stage_completed' as const],
        terminal: ['operation_completed' as const, 'operation_failed' as const]
      },
      start: [
        {
          event: 'operation_started' as const,
          correlate: 'attempt_id' as const,
          flowStep: `workspace_${action}` as const
        }
      ],
      terminal: (['operation_completed', 'operation_failed'] as const).map(event => ({
        event,
        correlate: 'attempt_id' as const,
        flowStep: `workspace_${action}` as const
      })),
      platforms: BOTH,
      producerStatus: 'emitted' as const,
      source: 'events' as const,
      unobservable: [
        'Missing visible completion is unknown. A retained cleanup is an observed retention outcome, never proof that a file was trashed.',
        'A browser interrupted before rendering leaves its request unfinished; server receipts remain authoritative. Beta disables analytics.',
        'Restore includes receipt-bound restore_request diagnostics and records visible delivery after feedback commits. A pending or running reply is not restoration. Unknown restore and bulk acceptance identities survive remount in bounded actor and team scoped browser storage. A local waiting deadline does not cancel hosted work; missing storage or receipt evidence remains unknown. Browser storage alone is not a cross-tab lease.',
        'Bulk trash item diagnostics distinguish trash_prepare, trash_mark_request, trash_request, trash_reconcile, trash_refresh, trash_overlap and trash_start via source_kind with a closed error_code. They do not prove which provider substep failed or that a write did not apply; historical events without source_kind remain ambiguous. No names, paths or provider payloads are collected.',
        'The SELECT-only material-group execution projection distinguishes legacy unknown, executor reservation, unconfirmed member dispatch, verified members and registration. Fenced operations expose their current claim protocol and epoch; legacy or missing ownership stays unknown. Epochs do not reconstruct earlier claims or individual lost replies. inspect and investigate retain missing, delayed and unavailable-source gaps; a reservation or server receipt does not prove browser delivery.',
        'Bulk trash refusal before Soty authorization can create no operation receipt. R2 confirms a requested item only after its same-space material becomes trashed; the confirmation survives a later restore. Receipt proves the recorded postcondition while delivery remains separate. Revoked access and older unknown requests remain unproven; a client permission error alone cannot establish no provider write.'
      ],
      note: 'Typed workspace operation flows contain only opaque IDs, bounded counts and closed stage/reason values. investigate joins the restricted analytics_workspace_operations projection, including card duplication and native clipboard paste through the same task_copy lifecycle and idempotency receipt, copy replay, cleanup provenance/refusal/worker recovery and per-item trash receipts. Fresh bulk trash preflight denial is recorded through a service-only pending-operation fence before any provider write. The same operation row lock prevents late denial from failing a replay that advanced to running; existing lifecycle intents remain reconciling. A current projection cannot reconstruct state after as-of; that limitation and absent views stay explicit. New references are fenced while a cleanup provider result is unknown. All discovered consumer tables, including Launch offer defaults, must retain an enabled reference guard. Missing coverage leaves the file waiting; an existing reference remains cleanup_referenced. `npm run analytics -- task-cleanup` shows the background search (public.analytics_task_cleanup_search): who waits, the last pass and the tables that stop it. These receipts prove retention, not provider deletion. Neither a toast nor an emitted event substitutes for provider readback.'
    })
  ),
  ...(['analysis', 'plan', 'find', 'restore', 'space', 'local', 'draft', 'edit'] as const).map(
    action => ({
      id: `team.studio_${action}`,
      tool: 'team' as const,
      title: `Studio · ${action}`,
      stages: ['requested', 'observed_stage', 'terminal'],
      stageEvents: {
        requested: ['operation_started' as const],
        observed_stage: ['operation_stage_completed' as const],
        terminal: [
          'operation_completed' as const,
          'operation_failed' as const,
          'operation_cancelled' as const
        ]
      },
      start: [
        {
          event: 'operation_started' as const,
          correlate: 'attempt_id' as const,
          flowStep: `studio_${action}` as const
        }
      ],
      terminal: (['operation_completed', 'operation_failed', 'operation_cancelled'] as const).map(
        event => ({
          event,
          correlate: 'attempt_id' as const,
          flowStep: `studio_${action}` as const
        })
      ),
      platforms: BOTH,
      producerStatus: 'emitted' as const,
      source: 'events' as const,
      unobservable: [
        'Playback outside Soty, exact file contents, paths and transcript. Missing terminal or native receipt leaves delivery unknown.'
      ],
      note: 'Actor-bound operations distinguish analysis, plan reuse, restoration and both export targets. Inspect attempt_id for the observed stages. A saved receipt is separate from an explicit result open. Beta disables delivery.'
    })
  ),
  ...(['get_link', 'share', 'confirm', 'readback', 'clipboard', 'close'] as const).map(action => ({
    id: `team.material_link_${action}`,
    tool: 'team' as const,
    title: `File link · ${action}`,
    stages: ['requested', 'observed_stage', 'terminal'],
    stageEvents: {
      requested: ['operation_started' as const],
      observed_stage: ['operation_stage_completed' as const],
      terminal: [
        'operation_completed' as const,
        'operation_failed' as const,
        'operation_cancelled' as const
      ]
    },
    start: [
      {
        event: 'operation_started' as const,
        correlate: 'attempt_id' as const,
        flowStep: `material_link_${action}` as const
      }
    ],
    terminal: (['operation_completed', 'operation_failed', 'operation_cancelled'] as const).map(
      event => ({
        event,
        correlate: 'attempt_id' as const,
        flowStep: `material_link_${action}` as const
      })
    ),
    platforms: BOTH,
    producerStatus: 'emitted' as const,
    source: 'events' as const,
    unobservable: [
      'Clipboard contents and use in another application; access changes outside Soty after a provider observation.',
      'A consumed write permit without a valid acknowledgement does not prove that a provider POST ran.',
      'Beta disables event delivery; a manual walkthrough is fallback evidence, not a production telemetry proof.'
    ],
    note: 'Typed material-link flows distinguish URL availability, visibility, explicit/remembered consent, permission observation, preference persistence and clipboard outcome. Close is one press on a file, a folder or a selection: links_closed when the server closed all it was asked to, links_partly_closed on a failure after some were. Get-link never creates permission or saves consent. Permission uncertainty retains its immutable request and a per-file hold; Check is read-only. A URL-visible stage does not prove public access or clipboard success. The restricted analytics_material_share_intents projection adds server evidence without provider IDs, URLs or content. Its current state is not reconstructed history. UI producer-to-ingestion-to-SELECT-only diagnosis is verified separately from manual provider acceptance.'
  })),
  ...(['turn_on', 'renew', 'turn_off', 'sign_out', 'answer'] as const).map(step => ({
    id: `team.space_folder_${step}`,
    tool: 'team' as const,
    title: `Space as a Mac folder · ${step}`,
    stages: ['requested', 'observed_stage', 'terminal'],
    stageEvents: {
      requested: ['operation_started' as const],
      observed_stage: ['operation_stage_completed' as const],
      terminal: [
        'operation_completed' as const,
        'operation_failed' as const,
        'operation_cancelled' as const
      ]
    },
    start: [
      {
        event: 'operation_started' as const,
        correlate: 'attempt_id' as const,
        flowStep: `space_folder_${step}` as const
      }
    ],
    terminal: (['operation_completed', 'operation_failed', 'operation_cancelled'] as const).map(
      event => ({
        event,
        correlate: 'attempt_id' as const,
        flowStep: `space_folder_${step}` as const
      })
    ),
    platforms: ['macos' as const],
    producerStatus: 'emitted' as const,
    source: 'events' as const,
    unobservable: [
      'What a person does with files in Finder itself, and anything while no page of the space is open.',
      'A folder that waits for its files before it is switched off may finish after the page has closed; that attempt has no terminal event.',
      'Beta disables event delivery; a manual walkthrough is fallback evidence, not a production telemetry proof.'
    ],
    note: 'Turning on passes requested, prepared, allowed, connected (the page), then enable and listing (the state the program tells), and ends as working; already_here is a folder whose pass still works; window_closed only marks the moment the window was shut. Cancelled means the page was left or the folder vanished before it worked. renew is the page asking for a new pass by itself; a row of failures is told once. turn_off and sign_out carry file_count, the files not sent yet, and the choice made: when_sent, files_aside or called_off. answer is the question about files that left the folder: file_count and delete or put_back. No file, folder or space is ever named.'
  })),
  {
    id: 'team.space_folder_problems',
    tool: 'team',
    title: 'Space as a Mac folder · files and commands that failed',
    stages: ['reported'],
    stageEvents: { reported: ['error_occurred'] },
    start: [],
    terminal: [],
    error: { event: 'error_occurred', correlate: 'none', flowStep: 'space_folder_file' },
    platforms: ['macos'],
    producerStatus: 'emitted',
    source: 'events',
    unobservable: [
      'A problem that came and went while no page of the space was open.',
      'Files past the first fifty the program names.'
    ],
    note: 'flow_step space_folder_file: error_code is the refusal of the server for a file, file_count how many files met it; each file with its problem is told once in the life of a page. flow_step space_folder_command: action_identifier is the command the program did not take.'
  },
  {
    id: 'team.material_sharing',
    tool: 'team',
    title: 'File sharing · durable permission intent',
    stages: ['request_recorded', 'permission_observed', 'browser_result'],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    producerStatus: 'emitted',
    source: 'authoritative_table',
    unobservable: [
      'Provider dispatch before acknowledgement; browser visibility without its UI event; historical target after completed receipt compaction.'
    ],
    note: 'Service-only immutable share receipts and opaque per-file versions fence replay and stale preflight. Unknown permits are retained. Completed receipts keep hashes instead of material/provider pointers; a server confirmation proves a public-access observation, never clipboard delivery. Current projection and missing/expired evidence stay explicit.'
  },
  ...(
    [
      'list',
      'filter',
      'profile',
      'bulk',
      'template',
      'run',
      'retry',
      'stop',
      'restitch_claim',
      'publication',
      'video_create',
      'replace_video',
      'content',
      'search',
      'copy_link',
      'menu',
      'card',
      'history',
      'create'
    ] as const
  ).map(action => ({
    id: `team.catalog_manager_${action}`,
    tool: 'team' as const,
    title: `Catalog manager · ${action}`,
    stages: ['requested', 'observed_stage', 'terminal'],
    stageEvents: {
      requested: ['operation_started' as const],
      observed_stage: ['operation_stage_completed' as const],
      terminal: [
        'operation_completed' as const,
        'operation_failed' as const,
        'operation_cancelled' as const
      ]
    },
    start: [
      {
        event: 'operation_started' as const,
        correlate: 'attempt_id' as const,
        flowStep: `catalog_manager_${action}` as const
      }
    ],
    terminal: (['operation_completed', 'operation_failed', 'operation_cancelled'] as const).map(
      event => ({
        event,
        correlate: 'attempt_id' as const,
        flowStep: `catalog_manager_${action}` as const
      })
    ),
    platforms: BOTH,
    unobservable: [
      'The persistent header entry opens the same catalog manager list flow with or without scheduled work; list completion proves rendered delivery, not that the entry was noticed. Missing browser completion means visible delivery is unknown, even when the authoritative mutation succeeded.',
      'Unsaved field values, search text and visual comprehension are intentionally unobserved. Beta disables analytics. Catalog settings editors reuse template flows. The catalog creation restitch-defaults read uses setting_name=restitch, readback_requested, a closed cause, one automatic transient retry and distinct manual retry attempt IDs within the same flow. Each read is bounded and aborted on scope exit; late answers cannot enable Create. Completion follows the rendered settings state and proves neither catalog admission nor native video execution. Other template signals do not identify which content field changed. Server settings journal remains separate evidence.',
      ...(action === 'restitch_claim'
        ? [
            'A browser probe and claim acknowledgement prove neither native execution nor video delivery. Idle claims have no job; the native background recovery path has separate evidence. Missing or disabled browser analytics leaves this pre-claim stage unknown.'
          ]
        : []),
      ...(action === 'stop'
        ? [
            'Stop has its own flow_id, an observed target in parent_flow_id and an optional original request in workflow_id for read-only Check. catalog_stops keeps browser replies, readback and visible feedback separate from current target state; no causal server Stop receipt, native child termination or provider quiescence is inferred.'
          ]
        : []),
      ...(action === 'content'
        ? [
            '«Change content» (091, wave 5) records the window opening (source_kind menu, selection or card; item_count is the catalogs), preview_ready once, and a cancel when it closes without a change. Each queue that ends, a change or its revert, is a flow of its own: item_count is the catalogs changed, file_count the skipped ones, save_requested and save_confirmed, or undo_requested and undo_confirmed (a revert from the history line is a flow of its own, with the same stages), and one conflict stage for each closed cause. A preview that failed records preview_failed. A price, a text or a find → replace change (wave 5b) is the same flow with setting_name contentPrice, contentText or contentFind on the queue flows and on a revert from the history line; the values (prices, percentages, find, replace, added text) never enter telemetry. Links, names, find or replace text never enter telemetry. The server journal catalog_content_changes holds the authoritative outcome; a queue that ends after the page is closed has no UI completion.'
          ]
        : []),
      ...(action === 'list'
        ? [
            'source_kind says how the manager was asked for: header (the persistent button), address (a catalog= link) or other; duration_ms is the time to the first rendered list and item_count its catalogs.'
          ]
        : []),
      ...(['filter', 'search', 'copy_link', 'menu', 'card', 'history'].includes(action)
        ? [
            'One press or settled choice, started and completed together; it counts use, not what followed. filter names the chip or sort (setting_name status_*, sort_*, createdAt); search records once per paused query its length band and visible count, never the text; copy_link records the surface (row, card, menu, video_catalogs, create) and whether the clipboard took it, never the address; menu records the item id; card and history record what opened them, history also the state word pressed. Links copied from the content window are not addresses and are not counted.'
          ]
        : []),
      ...(action === 'create'
        ? [
            'The window that makes catalogs (quick catalogs, the main way since 1.8.5): started as it opens for a new batch, save_requested with item_count catalogs, setting_name the update toggles that are on joined by a colon (none when all are off), setting_value the schedule (off without one) and source_kind changed or remembered; then save_confirmed, or conflict with the closed cause and the form open again; cancelled when closed with nothing sent. The three settings are absent where the choice was not offered or not read. A send with no answer stays open: unknown, never cancelled. Whether the catalogs came out is launches.quick_catalogs; video_create is only the older single-catalog dialog. Links, names and creatives never enter telemetry.'
          ]
        : []),
      ...(action === 'replace_video'
        ? [
            'The safe catalog_video_replacements projection correlates request, publication and conditional move outcomes through inspect/investigate. Confirmed means verified cells, placement and binding; it does not prove browser delivery. UI completion requires the confirmed receipt rendered in an open dialog. Reopened checks create separate correlated attempts. Provider changes outside Soty between observations, missing browser signals, beta-disabled collection and mutable state after an as-of boundary remain unknown. Names, provider IDs, links, parent paths and source content are excluded.',
            '«Replace inserts» and «Swap video» record their ways out under the same flow step with setting_name: inserts_cancel is one press of «Cancel» on a version being made; inserts_undo («Back as it was») and swap_cancel are a flow of undo_requested, then undo_confirmed and completed, or failed with CONFLICT when a catalog of the video waits for something, or with the closed cause of the space. undo_confirmed is the server taking the way back, not the tables written: that is catalog_reinsert_candidates and catalog_video_swaps on the server.'
          ]
        : [])
    ],
    producerStatus: 'emitted' as const,
    source: 'events' as const,
    note:
      action === 'restitch_claim'
        ? 'Browser pre-claim probe uses the installed tool contracts before requesting a cloud job. executor_checked and claim_requested precede idle or accepted acknowledgements; claim_refused retains the closed cause. The optional run ID joins an accepted job. Every outcome has production_completed=false and proves neither native execution nor visible video delivery. The native background executor has separate diagnostics. Missing, disabled or delayed browser signals remain unknown.'
        : 'Current catalog claim eligibility reuses the exact server predicates and exposes bounded native claimant blockers through catalog and investigate (owned teams only). Missing projections and historical decisions remain unknown. Native executor refusals retain a closed error_code and installed protocol on recovery_state; actual worker assertions, SQL ingestion and a SELECT-only role journal read verify the composed path. Older producers may omit these fields, so a generic needs_agent_setup checkpoint does not prove an outdated binary. Known pre-lease incompatibility closes only a no-job claim receipt; unknown transport and missing bookkeeping acknowledgement remain fenced. Empty native claims are sampled once per five minutes and survive the journal privacy fence, ingestion and CLI (team-recovery-worker and agent-journal-ingest tests). Durable handoff expiry and output receipts survive Stop and copy cleanup; uncertain execution and uploads remain fenced. Classified pre-upload browser media failures settle their operation and revoke grants with the matching job lease; unknown replies, native execution fences and provider uploads remain blocked. Specific media codes survive the delegate, pipeline_failed journal and catalog diagnosis (including retry_blocked_by_open_operation and code locations). Tests cover another member retrying, invalid tokens and protected uncertain execution. Hover/focus/selection preserve row progress; pointer observation is intentionally untracked. Expired browser video handoffs record operation.failed/LEASE_EXPIRED before revoking transfer grants and permitting a new claim; execution reservations and provider upload receipts stay fenced. tests/team-catalog-restitch-sql.test.ts verifies these boundaries. catalog team discovers bounded current queue/lease evidence without names; it does not prove historical native execution or visible delivery. Transient local ownership reads are retried without guessing executor authority (tests/recovery-browser-ownership.test.tsx). Generic operation lifecycle is isolated by flow_step and correlated by flow_id/attempt_id. action_identifier is a closed UI stage; save_confirmed precedes result_visible. inspect reconstructs the UI observation separately from catalog update receipts. Creation-period filtering records setting_name=createdAt and visible result count, never date bounds; cleared ranges use the same filter lifecycle. Inline changes include only a closed setting_name field; undo_requested and readback_requested expose recovery attempts. Bulk settings Undo records undo_requested, save_requested, readback_requested, save_confirmed and result_visible through the same bounded lifecycle. Only version-checked confirmed rows are restored; unknown inverse writes are checked read-only. Conflict stages retain closed CONFLICT causes through sanitization, SQL ingestion and the read-only CLI (catalog-diagnostics-ingestion). Bulk stage counts do not identify individual catalog rows; per-item command/receipt attribution remains a diagnostic gap. A stalled settings acknowledgement is bounded, but timeout never proves the write was cancelled; unchanged old-version reads retain UNKNOWN and block another write. Runtime status is read independently of profile version. Launch-linked catalogs use the same explicit schedule/manual-run path as other catalogs. tests/launch-state.test.ts verifies worker delivery, unchanged Launch snapshots, names-only reuse after product growth, restitch replacement with retained historical video and URL-only reuse, and getCatalogUpdateDiagnosis receipts with a synthetic Google transport; those tests do not prove live Google delivery or browser visibility. Typed schedule rejections reach the inline row, picker and correlated error_code without being replaced by an unclassified error. tests/catalog-inline-changes.test.tsx covers the hook producer; tests/catalog-ui-diagnosis.test.ts persists the produced lifecycle and reads its exact cause through getInspect. Transport uncertainty remains UNKNOWN until authoritative readback. Calendar validation resolves only the selected bounded IANA/UTC name rather than enumerating tzdata on every save; team-catalog-updater-sql verifies the name fence, DST and atomic schedule writes. Source-beta full save timing and browser acceptance are fallback evidence; no timing or timezone content is added to telemetry. The catalog-trends read-only command separately projects authoritative committed schedule/option history, baseline observation, actor attribution, transitions and as-of state into JSON/offline charts; private journal event IDs and transaction IDs identify server evidence. Legacy/bulk/undo writers are covered at the DB boundary. Baselines do not prove historical choices, missing client completion remains unknown, and bounded user/timeline samples declare truncation. Counts contain no catalog names, queries or provider content. Completion is only emitted after visible UI commit; silence is unknown, never success.'
  })),
  {
    id: 'team.catalog_video_variants',
    tool: 'team',
    title: 'Catalog generated video variants',
    stages: ['accepted', 'processing', 'registered', 'catalog_verified', 'ui_visible'],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    producerStatus: 'pending_producer',
    source: 'events',
    unobservable: [
      'Restricted current set/child projections are joined by inspect and generation investigation. They do not reconstruct transitions or prove browser delivery.',
      'Aggregate audit correlation of native variant journals remains unverified; missing source or historical state stays unknown.'
    ],
    note: 'Original child request UUID and actual server process UUID remain distinct. Registered K/N is output evidence, not a published catalog. Private source snapshots, names, URLs, grants and image contents are excluded.'
  },
  {
    id: 'team.launch_multi_creative',
    tool: 'team',
    title: 'Catalog Launch · several creatives and image creatives',
    stages: [
      'configuration_accepted',
      'creative_image.accepted',
      'creative_image.published',
      'creative_image.verified',
      'creative_image.failed',
      'catalog_verified',
      'ui_visible'
    ],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    producerStatus: 'emitted',
    source: 'authoritative_table',
    unobservable: [
      "The producer is the generation checkpoint creativeDiagnostics (creativeKind, creativeCount, productCount, variationCount, customDistribution, each image creative's last stage with creativeOrdinal and its publication attempt, failedOrdinal of an unprovable set), written through the fenced checkpoint RPC and read by inspect from analytics_catalog_generations.creative_diagnostics. Only the last stage per image is kept, not a transition history.",
      'Browser-side typed launch properties (creative_kind, creative_count, product_count, variation_count, custom_distribution) depend on the web emitting them; a missing property is unknown, never a single video.',
      'A stage record lost with its checkpoint leaves that image unknown, never published; a catalog that registered proves every image verified.'
    ],
    note: 'Bounded props only: kinds, counts, ordinals and a random attempt UUID. Never names, aliases, material IDs or links.'
  },
  {
    id: 'team.catalog_publication',
    tool: 'team',
    title: 'Catalog video publication',
    stages: ['configuration_accepted', 'provider_verified', 'ui_visible'],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    producerStatus: 'pending_producer',
    source: 'events',
    unobservable: [
      'inspect joins bounded publication and baseline authority when its restricted views are readable. Configuration feedback is not provider delivery.',
      'Aggregate publication audit and complete worker delivery signal acceptance are pending; source absence and missing browser visibility remain unknown.',
      'Current policy and active delivery are current observations, not reconstructed historical settings. Immutable job verification is bounded by the requested observation instant.'
    ],
    note: 'Do not infer publication coverage from unrelated catalog sync jobs or from a configured source URL. Immediate creation with no job or delivery receipt does not surface a pending job in the created card. Coverage for feed delivery in this case requires fetching the existing feed and checking its video URLs.'
  },
  {
    id: 'team.catalog_text_schedule',
    tool: 'team',
    title: 'Team · historical catalog text replacement',
    currentLifecycle: {
      retiredSinceContentPolicyVersion: 1,
      basis: 'source_policy',
      historicalCoverage: 'unknown'
    },
    stages: ['configured', 'claimed', 'committed'],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    producerStatus: 'emitted',
    source: 'authoritative_table',
    unobservable: [
      'Database commit does not prove browser visibility or updating existing catalogs.',
      'An active cron entry does not prove worker transport or deployment; before a claim receipt, dispatch failure remains unobserved.'
    ],
    note: 'Current source policy retires weekly replacement in favor of per-image automatic content. This does not prove the deployed worker version or historical success. Retained failures stay queryable. Content-free schedule and immutable run journal explain enabled state, next due time, claims, lease recovery, fenced atomic commit, failure and cancellation. catalog-texts reads this evidence with bounded period/as-of queries; missing capture is explicit.'
  },
  {
    id: 'team.vady_detector',
    tool: 'team',
    title: 'Vady · detector of silent failures in background work',
    stages: ['detected', 'status', 'healed', 'cleared'],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    producerStatus: 'emitted',
    source: 'authoritative_table',
    unobservable: [
      'Background work without a class in private.vady_classes is not watched: its failures stay unseen until a check is written for it.',
      'A check sees the database every five minutes: a subject that was wrong and mended between two passes leaves no finding, and whether a user saw the failure is not recorded.',
      'A pass that ends in the statement timeout rolls back its own record; only the heartbeat (vady.detector_stale, from cron.job_run_details and the gap since the last pass) shows it, without naming the slow check.'
    ],
    note: 'Phase 1 (20261231920000–922000). pg_cron runs private.vady_run_checks every 5 minutes: each enabled class is one SQL check returning the subjects wrong now; a finding is class + cause, deduplicated by fingerprint, with subjects, a journal (private.vady_events) and a record of every pass (private.vady_runs). A failing check is the finding vady.check_broken; a silent detector is vady.detector_stale, written by a separate job. `npm run analytics -- vady [--approved] [--status s] [--id uuid]` reads public.analytics_vady_* (findings, subjects, journal kinds without chat or token data, runs, classes) and reports `unsupported`, never an empty list, before those views exist. Statuses change only through private.vady_set_status; the CLI never writes. Telegram delivery, the written report and the admin tab are later phases: until then notify_reason shows who is still to be told.'
  },
  {
    id: 'team.support_bot',
    tool: 'team',
    title: 'Support · the Telegram bot: questions, answers and handing over to a person',
    stages: ['counting', 'answered', 'handed_over', 'taken', 'closed'],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    producerStatus: 'emitted',
    source: 'authoritative_table',
    unobservable: [
      'Whether the person read an answer: Telegram only says that it took the message.',
      'What was written: the projection has figures and times, the words are only in the topic of the support group.',
      'Which Soty account a person has: the bot knows a Telegram chat and nothing else.'
    ],
    note: 'private.support_conversations, support_outbox, support_usage and support_counters (20270402100000). `npm run analytics -- support-bot` reads public.analytics_support_state, _days and _conversations: on or off, the month’s money, the day figures, countdowns that are late, messages that wait to be sent, people who wait for support over a day. It reports `unsupported`, never an empty list, before the views exist. Conversations are erased after the retention days; the day figures stay.'
  },
  {
    id: 'team.space_removal',
    tool: 'team',
    title: 'Team · a deleted space, its seven days and its erasing',
    stages: ['waiting', 'due', 'erasing', 'erased', 'restored'],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    producerStatus: 'emitted',
    source: 'authoritative_table',
    unobservable: [
      'Opening the window or letting go of the button before the five seconds are over leaves no row: only a deletion that happened is known.',
      'A space deleted before 20270309100000 has no row and is never erased on its own.',
      'Erased rows do not prove the files left R2; the tombstone in space-storage and the purge queues do.'
    ],
    note: 'private.space_removals holds one content-free row per deleted space: when, until when, brought back, erasing begun, erased, how many rows went and which table refused with which code. The journal of attempts is private.settle_row_failures, scope space_erase. `npm run analytics -- space-removals [team-id]` reads public.analytics_space_removals and reports `unsupported`, never an empty list, before it exists. The space itself keeps team.deleted and team.restored in its own history until it is erased.'
  },
  {
    id: 'team.space_storage',
    tool: 'team',
    title: 'Team · Soty space storage on R2',
    stages: [
      'create',
      'admit',
      'parts',
      'complete',
      'commit',
      'abort',
      'mutate',
      'trash_empty',
      'read_grant',
      'derivative',
      'purge',
      'reconcile'
    ],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    producerStatus: 'pending_producer',
    source: 'authoritative_table',
    unobservable: [
      'A committed upload in the journal does not prove the browser saw the new material: Realtime signal delivery and the client cache are not journaled.',
      'Reads through the space-read Worker are not journaled per request; only grant issuance is. A lost journal row is a blind spot, never a failed operation.',
      'Local beta reads require identity encoding for byte counts. A grant does not prove full download or a provider response. The local route regression and a bounded provider header read cover the encoding failure without recording URLs or grants.',
      'Bytes a member already downloaded, or a copy in their browser cache, cannot be observed or revoked.',
      'Agent R2 source ranges retry peer disconnects without moving the confirmed byte offset. Only the bounded transfer failure or existing operation terminal is available to diagnostics; individual socket retries and an abrupt process exit are not remote terminal evidence.'
    ],
    note: '057 M1. private.space_storage_journal holds one content-free row per stage: operation, attempt, closed stage, outcome and code, exact bytes, space, ingress and client kind with version. Names, paths, bucket keys, URLs and grants are refused by the writer. The space-storage edge function journals the create stage (T015); the space-storage-sweeper journals purge (each deleted object, a deleted space emptied) and reconcile (missing objects as NOT_FOUND) from the database (T059); the other stages land with their routes, so the capability stays pending until then. The `space-storage` command reads public.analytics_space_storage (T061): ledger, purge delay, last reconciliation, orphans, derivative queue and the server side of commit → signal, unsupported (not zero) before that projection exists. Without a space it also answers `public_links` from public.analytics_space_share_files: how many files of public links still wait for their check or clean copy, why, and how much the copies take. With a space it answers `team_pool` from public.analytics_team_pools (20270331120000): the share, room, promised catalogs and seats of each buyer, open asks and the last 30 entries of who gave what, by ids and numbers only; without that projection it says so. A catalog refused for room before it starts leaves no row: only the refusals of a quick batch row or a launch in a batch are kept, as their error code.'
  },
  {
    id: 'team.catalog_video_r2',
    tool: 'team',
    title: 'Team · resumable R2 video publication',
    stages: [
      'planned',
      'uploading',
      'part_verified',
      'verifying',
      'ready',
      'confirmed',
      'retiring',
      'deleted'
    ],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    producerStatus: 'emitted',
    source: 'authoritative_table',
    unobservable: [
      'A ready database receipt cannot establish acknowledgement delivery to the worker or visibility in a browser. Pending staging cleanup may follow a lost ready reply or a cleanup outage; the exact cause remains unknown.',
      'Current verification prefixes and cleanup obligations are not historical as-of evidence. Old copies may have only part/probe proof; full_hash_verified preserves that limit.',
      'Public probes establish availability at verification time, not advertising-platform ingestion, viewer caches or provider billing.'
    ],
    note: 'catalog-video-r2 reads the immutable stage journal plus service-only checkpoint projections: verified prefix, total parts, full source proof and staging-only cleanup. catalog-video-r2-verification tests the actual producer RPCs through the restricted view and read-only CLI, including missing/historical evidence and privacy. worker regressions cover source replacement, bounded resume, lost replies, source deletion after staging and stale object identity; database guards reject expired fences, skipped/replayed prefixes, changed manifests and incomplete ready claims. Hash state, checksums, provider keys and media remain private.'
  },
  {
    id: 'team.catalog_images',
    tool: 'team',
    title: 'Team · R2 catalog image publication',
    stages: [
      'waiting_source',
      'staged',
      'validating',
      'optimizing',
      'optimized',
      'deduplicating',
      'publishing',
      'verifying_origin',
      'verifying_public',
      'committing',
      'ready'
    ],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    unobservable: [
      'External generation, visual truth, browser visibility, advertising-platform ingestion and provider billing/cache remain unknown without independent evidence.',
      'Browser IMAGE_WRITE_UNCERTAIN does not distinguish CSP refusal, CORS, network loss or an HTTP rejection. Confirm the affected session origin, deployed CSP and provider preflight independently. tests/csp-smoke.test.ts enforces the shipped policy for synthetic uploads and public pictures; it does not prove a user upload succeeded.',
      'Cleanup completion does not prove successor dispatch or browser upload delivery. Later staged/validation/publication receipts are the fallback evidence; catalog-image-worker regressions require dispatch after cleanup with imports enabled or paused. Missing dispatch failure and browser CORS evidence remain explicit blind spots.'
    ],
    producerStatus: 'emitted',
    source: 'authoritative_table',
    note: 'Content-free immutable journal and capture-health projection separate normalization, publication, dictionary and issued-use receipts. The optimization projection distinguishes source and canonical sizes/version without hashes or content. Current account storage includes retained, reserved and uncertain objects; pending cleanup is not credited, and shared owners are counted once across workspaces. Pool removal preserves bytes; inactive library images remain manageable. Missing projections/stages are explicit, never zero. classify=unclassified is an allowed random mode. Audit requires the correlated stage chain and healthy triggers; historical quota and provider bills are not reconstructed. catalog-image-import-ui verifies immediate live status, measured transfer versus ready counts, retained sources after uncertainty and same-import completion readback without re-upload. Existing input lifecycle and immutable publication receipts remain separate; a browser transfer alone is never publication success.'
  },
  {
    id: 'team.catalog_image_pool',
    tool: 'team',
    title: 'Team · remove or revoke catalog image',
    stages: ['requested', 'accepted', 'result_visible'],
    stageEvents: {
      requested: ['operation_started'],
      accepted: ['operation_stage_completed'],
      result_visible: ['operation_completed']
    },
    start: [{ event: 'operation_started', correlate: 'flow_id', flowStep: 'catalog_image_pool' }],
    terminal: [
      { event: 'operation_completed', correlate: 'flow_id', flowStep: 'catalog_image_pool' },
      { event: 'operation_failed', correlate: 'flow_id', flowStep: 'catalog_image_pool' }
    ],
    platforms: BOTH,
    producerStatus: 'emitted',
    source: 'events',
    unobservable: [
      'Missing React completion means browser-visible delivery is unknown. A visible revocation request does not prove object deletion or external cache erasure.'
    ],
    note: 'Publication UUID correlates browser intent, server acceptance, failure and React-committed pool result. Batch actions retain a separate flow: requested file_count is selection size, accepted/result_visible file_count is accepted count, and a failure outcome means execution stopped on an unconfirmed item; the rest were not attempted. No image names, URLs or content are collected. Authoritative pool_removed and publication or purge stages explain retained bytes and actual revocation separately.'
  },
  {
    id: 'team.catalog_image_prompt',
    tool: 'team',
    title: 'Team · copy image generation prompt',
    stages: ['requested', 'terminal'],
    stageEvents: {
      requested: ['operation_started'],
      terminal: ['operation_completed', 'operation_failed']
    },
    start: [{ event: 'operation_started', correlate: 'flow_id', flowStep: 'catalog_image_prompt' }],
    terminal: [
      { event: 'operation_completed', correlate: 'flow_id', flowStep: 'catalog_image_prompt' },
      { event: 'operation_failed', correlate: 'flow_id', flowStep: 'catalog_image_prompt' }
    ],
    platforms: BOTH,
    unobservable: [
      'Copied prompt does not prove external generation or later import. Clipboard contents are never collected.'
    ],
    producerStatus: 'emitted',
    source: 'events',
    note: 'Only a fixed prompt version and outcome are emitted. Denied clipboard offers actual manual text and does not claim copy success.'
  },
  {
    id: 'team.catalog_settings',
    tool: 'team',
    title: 'Team · committed catalog settings',
    stages: ['observed_baseline', 'committed_change'],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    unobservable: [
      'Settings before the installation/first-observation boundary are unknown; baselines are not user choices.',
      'A nullable actor is explicitly system_unknown; a creator is not necessarily the editor or workspace owner.',
      'The journal proves committed settings, not browser delivery or downstream advertising results.'
    ],
    producerStatus: 'emitted',
    source: 'authoritative_table',
    note: 'Deferred database triggers observe final interval, civil schedule and five content switches across profile/legacy/bulk/undo writers. analytics_catalog_settings_history/current/coverage provide source-specific evidence; capture health checks all five profile/item/catalog/material lifecycle triggers. Samples include baseline observations, not only edits. catalog-trends separates actions, baselines, active/archived state and as-of coverage without names, content or credentials.'
  },
  {
    id: 'team.catalog_update',
    tool: 'team',
    title: 'Team · product catalog update',
    stages: [
      'requested',
      'claimed',
      'preparing',
      'refreshing',
      'building',
      'uploading',
      'verifying',
      'finalizing',
      'terminal'
    ],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    unobservable: [
      'Video preparation before a worker claim is not in the sheet stage history.',
      'An unknown terminal has no delivery proof; external ad-platform ingestion is not observable.'
    ],
    producerStatus: 'emitted',
    source: 'authoritative_table',
    note: 'Native screen preparation failures are durably reported through the scoped recovery execute credential before settlement; the closed screen code reaches analytics_catalog_updates and catalog diagnosis without clearing execution/upload fences. team-recovery-worker, team-recovery-handler and team-recovery-delegation cover restart, lost reports and pre-upload authority. screen_fetch_failed journal reasons distinguish transfer, checksum and cache-write failures without image identifiers or provider content; historical missing reasons remain unknown. Catalog and attempt IDs, profile version, trigger, result, safe code and readback confirmation are available through analytics_catalog_updates and the read-only catalog <id> command. Image refresh uses the current space single-image fallback when the live pool is empty, retaining historical rows only if no current source exists. A failed pool read records retry rather than a successful refresh. Worker regressions verify XLSX, the staged snapshot and imagesRefreshed; image URLs stay out of telemetry. Delivery proof means Drive readback of the stable sheet ID and version, not downstream ad ingestion. The video toggle projects current leased heartbeat progress before a round is due and usable-spare readiness; expired measurements remain unknown and 100 percent requires ready. No per-tick events are collected. SQL, registry refresh and catalog-video-readiness regressions verify this projection. Job/operation and usable-spare receipts are fallback evidence; rendering or viewing the readiness icon is not independently observed and does not prove sheet delivery.'
  },
  {
    id: 'launches.quick_catalogs',
    tool: 'team',
    title: 'Quick catalog batch admission and results',
    stages: ['batch_committed', 'worker_claimed', 'catalog_registered', 'result_visible'],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    producerStatus: 'emitted',
    source: 'authoritative_table',
    unobservable: [
      'Current row states do not reconstruct previous transitions.',
      'A catalog receipt cannot prove delivery to the browser or feed consumption.'
    ],
    note: 'Inspect accepts the opaque attempt, child or catalog UUID. The restricted projection exposes durable states, safe codes, claims and timestamps. Tracking URLs, catalog names and creative choices are excluded.'
  },
  ...(['read', 'save', 'apply'] as const).map((action): Capability => {
    const steps = [
      `launch_defaults_${action}_offer`,
      `launch_defaults_${action}_workspace`
    ] as const;
    const flowSteps =
      action === 'apply' ? steps : [...steps, `launch_defaults_${action}_workspace_names` as const];
    return {
      id: `launches.defaults.${action}`,
      tool: 'team' as const,
      title: `Launch default settings ${action}`,
      stages: ['requested', 'terminal'],
      stageEvents: {
        requested: ['operation_started'],
        terminal: ['operation_completed', 'operation_failed', 'operation_cancelled']
      },
      start: flowSteps.map(flowStep => ({
        event: 'operation_started',
        correlate: 'attempt_id' as const,
        flowStep
      })),
      terminal: flowSteps.flatMap(flowStep =>
        (['operation_completed', 'operation_failed', 'operation_cancelled'] as const).map(
          event => ({
            event,
            correlate: 'attempt_id' as const,
            flowStep
          })
        )
      ),
      platforms: BOTH,
      producerStatus: 'emitted' as const,
      source: 'events' as const,
      unobservable: [
        'A lost save response may have committed. Missing browser delivery or an unfinished attempt remains unknown; retry the frozen request key or read the protected profile.'
      ],
      note: 'Closed action/scope flow_step and opaque flow/attempt IDs only. Read completion proves the RPC returned, apply completion follows the matching draft commit, and save completion follows rendered feedback. Failure proves request failure, not absence of a database commit. Profile values, offer names, buyer IDs, URLs and creative content are excluded. Scope versions and idempotency receipts guard writes. Selection replacement cancels obsolete reads. The explicit apply dialog preserves these seams, including complete age/date/URL/notes restoration and focus return without reopening the offer list: no profile or identical values offer no apply action; keeping manual values and opening profile help are intentionally unobserved, never inferred as an apply or save. Beta disables delivery; producer, SQL, UI, sanitizer and CLI regressions verify the path.'
    };
  }),
  ...(['read', 'write'] as const).map((action): Capability => ({
    id: `launches.copy-marks.${action}`,
    tool: 'team' as const,
    title: `Personal Launch copy marks ${action}`,
    stages: ['requested', 'terminal'],
    stageEvents: {
      requested: ['operation_started'],
      terminal: ['operation_completed', 'operation_failed']
    },
    start: [
      {
        event: 'operation_started' as const,
        correlate: 'attempt_id' as const,
        flowStep: `launch_copy_marks_${action}` as const
      }
    ],
    terminal: [
      {
        event: 'operation_completed' as const,
        correlate: 'attempt_id' as const,
        flowStep: `launch_copy_marks_${action}` as const
      },
      {
        event: 'operation_failed' as const,
        correlate: 'attempt_id' as const,
        flowStep: `launch_copy_marks_${action}` as const
      }
    ],
    platforms: BOTH,
    producerStatus: 'emitted' as const,
    source: 'events' as const,
    unobservable: [
      'Clipboard delivery is separate. Missing diagnostics or a lost RPC reply does not prove receipt persistence.'
    ],
    note: 'Personal HMAC receipts are written only after clipboard success or explicit marker undo; reset clears only the current actor. No values, hashes, note IDs, keys or URLs enter telemetry/browser storage. Read failure is unknown, write failure retains tab-local proof and offers retry. Protected RPC ACL, baseline/value matching, actor swap fences, manual-save lineage, new generations, notes title/body changes, reset/undo and late-read regressions verify the journey.'
  })),
  {
    id: 'launches.notes-copy',
    tool: 'team',
    title: 'Launch note clipboard copy',
    stages: ['requested', 'terminal'],
    stageEvents: {
      requested: ['operation_started'],
      terminal: ['operation_completed', 'operation_failed']
    },
    start: [{ event: 'operation_started', correlate: 'attempt_id', flowStep: 'launch_notes_copy' }],
    terminal: [
      { event: 'operation_completed', correlate: 'attempt_id', flowStep: 'launch_notes_copy' },
      { event: 'operation_failed', correlate: 'attempt_id', flowStep: 'launch_notes_copy' }
    ],
    platforms: BOTH,
    producerStatus: 'emitted',
    source: 'events',
    unobservable: [
      'Browser termination or missing delivery leaves an unmatched attempt. Clipboard rejection does not identify OS policy.'
    ],
    note: 'Completion follows the clipboard promise; failure is explicit and the user can retry. Note IDs, titles and text are never telemetry. Editing, removal and unsaved cells are intentionally unobserved; the protected versioned draft save receipt and revision snapshot are fallback evidence. Notes render neutrally, including historical color metadata; only confirmed clipboard success gets a copied mark. Historical color metadata remains readable in immutable snapshots but is no longer offered as a palette or rendered as a success-like tint. launch-notes covers neutral legacy presentation and copied-success separation. Notes may persist in protected launch profiles and revision snapshots, never in telemetry or provider payloads. Delivery of a result and clipboard success remain distinct.'
  },
  {
    id: 'launches.account-picker',
    tool: 'team',
    title: 'Launch account browser selection',
    stages: ['requested', 'terminal'],
    stageEvents: {
      requested: ['operation_started'],
      terminal: ['operation_completed', 'operation_cancelled']
    },
    start: [
      { event: 'operation_started', correlate: 'attempt_id', flowStep: 'launch_account_picker' }
    ],
    terminal: [
      { event: 'operation_completed', correlate: 'attempt_id', flowStep: 'launch_account_picker' },
      { event: 'operation_cancelled', correlate: 'attempt_id', flowStep: 'launch_account_picker' }
    ],
    platforms: BOTH,
    producerStatus: 'emitted',
    source: 'events',
    unobservable: [
      'Unexpected browser termination or missing delivery leaves an unmatched attempt; no selection is inferred.'
    ],
    note: 'A single existing-account trigger opens the browser; selection and cancellation share the launch_account_picker attempt lifecycle. Completion follows the parent selection callback. Closing, Escape and permission loss cancel. launch-account-selector regressions cover the single trigger, keyboard focus return, actual row identity and no free-form creation. No search text, names, IDs or run content is collected. Selection does not prove a launch was saved or generated.'
  },
  {
    id: 'launches.editor',
    tool: 'team',
    title: 'Launch settings editor loading',
    stages: ['requested', 'terminal'],
    stageEvents: {
      requested: ['operation_started'],
      terminal: ['operation_completed', 'operation_failed', 'operation_cancelled']
    },
    start: [
      { event: 'operation_started', correlate: 'attempt_id', flowStep: 'launch_settings_editor' }
    ],
    terminal: [
      { event: 'operation_completed', correlate: 'attempt_id', flowStep: 'launch_settings_editor' },
      { event: 'operation_failed', correlate: 'attempt_id', flowStep: 'launch_settings_editor' },
      { event: 'operation_cancelled', correlate: 'attempt_id', flowStep: 'launch_settings_editor' }
    ],
    error: { event: 'error_occurred', correlate: 'attempt_id', flowStep: 'launch_settings_editor' },
    platforms: BOTH,
    producerStatus: 'emitted',
    source: 'events',
    unobservable: [
      'Browser network/provider root cause; raw import errors and URLs are never collected.'
    ],
    note: 'flow_step=launch_settings_editor bounds generic operations to this capability. Completion proves the editor DOM committed, pending close cancels, retry keeps its flow and creates a new attempt; failure uses team:library:LAUNCH_EDITOR_LOAD_FAILED. A missing terminal remains unknown.'
  },
  {
    id: 'launches.batch_loading',
    tool: 'team',
    title: 'Launch batch module loading',
    stages: ['requested', 'loaded'],
    stageEvents: { requested: ['operation_started'], loaded: ['operation_completed'] },
    start: [{ event: 'operation_started', correlate: 'flow_id', flowStep: 'launch_batch_loading' }],
    terminal: [
      { event: 'operation_completed', correlate: 'flow_id', flowStep: 'launch_batch_loading' },
      { event: 'operation_failed', correlate: 'flow_id', flowStep: 'launch_batch_loading' },
      { event: 'operation_cancelled', correlate: 'flow_id', flowStep: 'launch_batch_loading' }
    ],
    platforms: BOTH,
    producerStatus: 'emitted',
    source: 'events',
    unobservable: ['Browser closure before import settles', 'Missing or delayed telemetry'],
    note: 'The requested batch module is downloaded only after Generate. Loaded means the code is available, not that a launch was admitted or delivered. inspect reports loading separately and keeps batch terminal null; permission loss before import completion prevents dispatch. Import exceptions and URLs are never collected.'
  },
  {
    id: 'launches.batch_admission',
    tool: 'team',
    title: 'Launch batch admission',
    stages: ['selected', 'admission', 'accepted'],
    stageEvents: { admission: ['operation_started'], accepted: ['operation_completed'] },
    start: [
      { event: 'operation_started', correlate: 'attempt_id', flowStep: 'launch_batch_admission' }
    ],
    terminal: [
      { event: 'operation_completed', correlate: 'attempt_id', flowStep: 'launch_batch_admission' },
      { event: 'operation_failed', correlate: 'attempt_id', flowStep: 'launch_batch_admission' },
      { event: 'operation_cancelled', correlate: 'attempt_id', flowStep: 'launch_batch_admission' }
    ],
    platforms: BOTH,
    producerStatus: 'emitted',
    source: 'events',
    unobservable: [
      'Command not committed before browser closure or complete infrastructure outage',
      'Current snapshots cannot reconstruct historical admission transitions',
      'Missing browser delivery evidence remains unknown'
    ],
    note: 'flow_id groups batch intent and attempt_id preserves each child launch flow; private immutable command/member identities survive a lost HTTP reply and browser closure. inspect matches batch/request/member/generation IDs through the SELECT-only analytics_launch_batches view and reports bounded accepted, refused or pending admission, durable retry attempt/due time, independent cancellation and exact canonical generation/video state without names, config, URLs or secrets. Transient metadata and missing automatic native setup remain pending under a 60-second lease; the existing worker admits at most three due members per pass with original CAS/child keys/executor and 30-second to 15-minute backoff. No count cutoff converts a temporary outage into permanent refusal. Changed/deleted drafts and revoked actor authority refuse only the affected pending item; stop fences late preparation. Accepted Other children require current leased source proof before any publication path, and Google/source faults remain isolated. Current snapshots after an as-of cutoff are unknown, not reconstructed history. Admission completion does not prove final media or browser delivery. launch-durable-batch-storage/catalog/contract and diagnostic ingestion tests cover mixed admission, lost reply, setup recovery, source failure, stale owner, stop/delete/edit, fair native claims and guarded restart. Body-cache reuse remains verified separately; no universal speedup or physical-platform acceptance is claimed.'
  },
  {
    id: 'launches.session',
    tool: 'team',
    title: 'Launch detail session loading',
    stages: ['requested', 'terminal'],
    stageEvents: {
      requested: ['operation_started'],
      terminal: ['operation_completed', 'operation_failed', 'operation_cancelled']
    },
    start: [
      { event: 'operation_started', correlate: 'attempt_id', flowStep: 'launch_detail_session' }
    ],
    terminal: [
      { event: 'operation_completed', correlate: 'attempt_id', flowStep: 'launch_detail_session' },
      { event: 'operation_failed', correlate: 'attempt_id', flowStep: 'launch_detail_session' },
      { event: 'operation_cancelled', correlate: 'attempt_id', flowStep: 'launch_detail_session' }
    ],
    error: { event: 'error_occurred', correlate: 'attempt_id', flowStep: 'launch_detail_session' },
    platforms: BOTH,
    producerStatus: 'emitted',
    source: 'events',
    unobservable: [
      'Browser network/provider root cause; raw import errors and URLs are never collected.'
    ],
    note: 'flow_step=launch_detail_session bounds generic operations to this capability. Completion proves the session DOM committed, pending close cancels, retry keeps its flow and creates a new attempt; failure uses team:library:LAUNCH_SESSION_LOAD_FAILED. A missing terminal remains unknown.'
  },
  ...(
    [
      'overview',
      'reorder',
      'lifecycle',
      'decoration',
      'finance_edit',
      'topup_copy',
      'retained_action'
    ] as const
  ).map(action => ({
    id: `accounts.${action}`,
    tool: 'team' as const,
    title: `Accounts · ${action}`,
    stages: ['requested', 'accepted', 'applied'],
    stageEvents: {
      requested: ['team_account_stage' as const],
      accepted: ['team_account_terminal' as const],
      applied: ['team_account_visible' as const]
    },
    start: [
      {
        event: 'team_account_stage' as const,
        correlate: action === 'finance_edit' ? ('attempt_id' as const) : ('flow_id' as const)
      }
    ],
    terminal: [
      {
        event: 'team_account_terminal' as const,
        correlate: action === 'finance_edit' ? ('attempt_id' as const) : ('flow_id' as const)
      }
    ],
    readiness: {
      event: 'team_account_visible' as const,
      correlate: action === 'finance_edit' ? ('attempt_id' as const) : ('flow_id' as const)
    },
    platforms: BOTH,
    unobservable: [
      'A browser crash before collection is unobservable; absent events never prove success.',
      'Commit acceptance does not prove browser visibility; external clipboard delivery is unobservable.',
      'Local pre-request cancellations are session aggregates, not individual write attempts.',
      ...(action === 'finance_edit'
        ? [
            'Older producers without attempt IDs cannot prove per-cell correlation; missing attempt evidence is unknown, never zero failures.'
          ]
        : [])
    ],
    producerStatus: 'emitted' as const,
    source: 'events' as const,
    note: 'Only independent diagnostic flow IDs and closed enums are collected. Creation retains the safe account_day bucket through requested/accepted/applied or failure, distinguishing selected-day creation without literal dates. Finance values, account IDs, preferences and clipboard contents are never read by diagnostics. Signal counts are transitions rather than unique actions; correlation proves an attempt. Permanent deletion of active/archived socials and ad accounts retains the existing deleteAccount/deleteAccountAgent operations. The three-second hold cancels locally without a request; accepted archive-drawer deletion is visible only after canonical archive reread. Financial history is removed atomically, while content-free idempotency tombstones prevent replay. Uncompleted holds and pre-request browser closure remain unobservable. The account table retains current nonarchived inventory independently of finance dates; archived rows need explicit selected-period fields, including zero. account-lifecycle-applied verifies authoritative-version and DOM-bound hidden_no_period_data/retained_period_data; team-account-period-inventory and team-accounts-live-finance cover empty active socials, ranges and missing snapshots. Date-only navigation has no per-row observation event: without matching UI scope its visibility reason is unknown, not proof of missing data. Finance report columns and export totals remain historical. Overview reads are serialized per mounted query scope, defer automatic work in hidden tabs and use the closed WORKSPACE_READ_TIMEOUT account code at a 15-second browser deadline. A skipped snapshot that spans a confirmed local write requests one follow-up. team-account-read-coordination verifies bounded fanout, recovery, cancellation and canonical refetch settlement; the deadline does not prove server cancellation or cloud capacity. Finance snapshots use the same bounded deadline and caller cancellation, defer automatic hidden-tab reads and retain explicit period preparation; team-finance-read-visibility covers timeout recovery and foreground catch-up.'
  })),
  {
    id: 'team.launches',
    tool: 'team',
    title: 'Launches · prepare an advertising launch',
    stages: ['intent', 'accepted', 'generation', 'terminal', 'result_visible'],
    stageEvents: {
      intent: ['team_launch_intent'],
      accepted: ['team_launch_action'],
      terminal: ['team_launch_terminal'],
      result_visible: ['team_launch_visible']
    },
    start: [{ event: 'team_launch_intent', correlate: 'flow_id' }],
    terminal: [{ event: 'team_launch_terminal', correlate: 'run_id' }],
    platforms: BOTH,
    unobservable: [
      'Browser visibility when its signal is absent; authoritative commit is separate evidence.',
      'Browser storage can reject analytics enqueue before delivery; a missing client event does not negate an authoritative Launch commit.',
      'A successful draft save or copy receipt proves its own commit only; native generation and browser visibility need their separate correlated evidence.',
      'External Ads Manager use and tracking-platform interpretation.',
      'A missing native quiescence receipt or incomplete Drive lookup cannot prove that a canceled video upload is safe to clean; cleanup_pending remains explicit.',
      'A source-video or image grant with an unknown create reply or unprovable competing use keeps cancellation in cleanup_pending; exact known grants are reconciled by fenced provider lookup.'
    ],
    producerStatus: 'emitted',
    source: 'authoritative_table',
    note: 'Current Launch assignments reuse typed assign_account/release_account intent, acceptance and visible events, independent flow IDs, CAS and durable actor-scoped receipts. inspect/investigate read the bounded content-free analytics_launch_assignments view; missing snapshots, browser delivery and as-of history remain unknown. Availability is independent of financial dates, display truncation and generation state. Settings-editor loading uses generic 031 operation_started/completed/failed/cancelled with flow_step=launch_settings_editor, stable flow and distinct retry attempt IDs. Completion follows the committed editor subtree; pending close cancels. LAUNCH_EDITOR_LOAD_FAILED maps to team/library without collecting raw import messages or URLs. The launches.editor capability isolates these generic events by their closed flow_step discriminator in audit and inspect. inspect joins the restricted Launch diagnostic projection. Server stages remain authoritative; missing browser events and unsettled child cleanup are not inferred as success. Launch creative preview reuses team.preview attempt correlation, safe error codes and protected media access; aliases, names and signed media URLs are never telemetry. Dictionary rename/archive/restore use closed action names and flow IDs without names or search content; permission, conflict and replay receipts prove commit, while missing UI delivery remains unknown. One persistent edit-status row exposes pending save and preparation state; Generate keeps its caption and links to this status, while copy waits for confirmed changes; indicator visibility is not commit evidence and URL content is never collected. The compact update review lists affected outputs and retains existing generate/abandon correlation; viewing it is not evidence that processing started, and no configuration content is collected. Autosave reuses save_draft action correlation and protected authoritative versions; retry reuses its request key, conflicts stop writes, and unacknowledged RAM edits remain an explicit reload blind spot. Literal SUB aliases sub1/sub_1 through sub3/sub_3 share the same detection and lossless patching; no URL content or credentials are added to diagnostics. Date shortcuts resolve in the launch timezone and use the existing saved revision, validation and generation lifecycle; unsaved date clicks are intentionally unobserved. Budget bounds share the typed preview and server validator; invalid or too narrow integer ranges stop at validation with LAUNCH_BUDGET_INVALID. Single per-campaign budgets reuse the same save_draft/profile and generation/batch flow identities, authoritative versions and delivery evidence. Mode switches, amounts and resolved SUB previews are intentionally not collected. launch-budget-bounds, launch-budget-editing, launch-offer-defaults, launch-copy-archive and launch-durable-batch-contract regressions verify persistence and equal-amount planning; missing browser validation/delivery signals remain unknown, and these synthetic checks do not prove production delivery. Saved revisions prove the chosen bounds; unsaved field edits are intentionally unobserved. Unified Launch progress uses current-attempt durable receipts and matching native snapshots, never timer-estimated stage completion. Bounded workspace reads report the closed WORKSPACE_READ_TIMEOUT fingerprint without content; it proves a browser deadline, not server cancellation, domain identity or a failed mutation. Coalescing and hidden-tab cancellation are verified by synthetic regressions; remote per-domain in-flight counters remain unavailable. A manual confirmation settles after its own fresh read instead of waiting for unrelated future invalidations; same-scope snapshots invalidated by a local write defer confirmation until a replacement actually applies. core and explorer regressions cover continued indexing, replacement, real failure and unmount without claiming remote browser paint. Catalog cache invalidation is separate from connection health; a stale observation preserves confirmed fill without declaring failure or completion. Older generation versions are rejected, and observed fill resets for another attempt. Visual stability is verified by progress and workspace regressions, not inferred from telemetry. Recovery actions share the progress card. Repeat reconciles a lost acceptance reply before choosing the same generation retry, and a discovered terminal restitch child is bound before settlement. A stale waiting snapshot is settled before retry selection; cancellation and successful completion never authorize replacement. Hook and runner regressions cover Drive failure, lost replies, retained retry keys and same-click recovery. Retry acceptance is not result delivery; the protected generation/child receipt plus existing terminal and visible signals remain separate evidence. A red error notice distinguishes confirmed stopped execution from a lost response; disconnected observation remains warning/unknown. Presentation never emits an invented terminal or changes retry keys. Quiet/disconnected observations trigger one bounded status read and remain last-confirmed/unknown; native media work has no network-reply deadline. Lost mutation replies keep their exact keys with LAUNCH_RESULT_UNCERTAIN, and authoritative terminal receipts release old UI waits without replaying processing. Scroll gestures and quiet-time notices are not independent executor evidence. Launches without saved restitch settings freeze automatic source-frame mode; automatic_frame_started/completed/failed journal records correlate to the child operation without media content. Frame completion does not prove video or catalog delivery; existing finalized-material and registered-catalog receipts remain authoritative. Launch generation can recover an explicit 401 AUTH_REQUIRED once within the original session and request key. A final browser auth refusal emits launches:generate:AUTH_REQUIRED with its existing flow and draft identifiers; the upstream reason remains unknown. A pre-acceptance RESTITCH_INVALID refusal records generate/failure with the flow and saved launch IDs, releases the pending request and preserves the draft for correction; there is no accepted run to infer. Beta disables analytics, so hook regressions and local UI checks provide evidence for this path. Reuse provenance is projected as opaque video operation and origin generation IDs plus the source catalog revision; launch-state exercises actual SQL receipts through the read-only CLI, while launch-analytics covers unavailable and malformed evidence. Historical duration reuse is rejected against the original processing revision. A receipt proves origin, not browser visibility or the reason for an absent child. Duration bounds are validated configuration; a random duration is drawn once into durable restitch preparation and reused on retry. Missing Launch images retain RESTITCH_POOL_EMPTY at restitch_preparing in the diagnostic projection; tests/launch-state.test.ts covers shared, inherited, personal and truly empty pools. Image recovery links consume that same closed code. Parallel grant reads do not claim a measured end-to-end speedup; bounded coordination timeouts remain LAUNCH_RESULT_UNCERTAIN, and late replies cannot start obsolete native work. Pre-acceptance generate clicks during upload, source refresh or dictionary save finish the existing flow as blocked/WRONG_STATE with visible preparation feedback; unexpected preflight failures surface through the same blocked seam. launch-workspace-ui verifies the correlated blocked signal and absence of a generation request. Unsaved budget keystrokes/focus are intentionally unobserved; launch-budget-editing verifies retained focus and deferred validation. Missing browser delivery remains unknown; a blocked client intent does not imply an accepted server run. Pointer gestures and unsaved duration edits are intentionally unobserved; validation regressions and saved revision/preparation evidence cover the outcome without collecting pointer telemetry. Versioned catalog SUBs stay pending in the editor; catalog_planning binds the durable name reservation, and catalog_registering commits the resolved URL only with a matching registered catalog. The intent checkpoint and revision baseline are fallback evidence; names and SUB contents are never telemetry. Missing registration cannot prove resolution reached the user. Restitched catalog registration validates its staged SUB binding before publication; launch-state covers the combined restitch/versioned-name path through SQL and getLaunchEvidence, rejecting absent bindings and stale URLs without collecting their values. Ad-account selection keeps stable row IDs and the existing source-refresh, save_draft and generation diagnostic path. Local search text, full advertising IDs and social names are never telemetry. Searching or abandoning a search is not a saved choice; missing/archived options remain explicit in the UI and source validation. Unsubmitted selection is an intentional blind spot; a protected draft/source snapshot plus its save receipt is the fallback evidence. Account-selector regressions cover colliding suffixes, exact full-ID selection, keyboard commit, abandoned search, revoked rows and disabled input. Defaults reads replayed on opening an existing Launch never propose replacing its inputs; generation/retry locks discard stale decisions, including responses arriving after unlock. launch-offer-defaults-ui and launch-defaults-actions verify the race without emitting apply success or collecting profile values. Save-before-leave reuses protected save_draft attempts and retains the editor on failure; outside/Back/section exits and in-flight saves are covered in launch-workspace-ui. Copy completion retains copy_launch receipts and a dated notice with a read-only reopen action; notification failure cannot repeat a confirmed copy. Local filter/search persistence and warning suppression do not collect their values or pointer activity. Missing save acknowledgment, UI delivery or an interrupted browser remains unknown, independently of server commit. Optional RK assignment reuses assign_account/release_account CAS receipts and visible confirmation; no reservation is required for generation or copying. Native team:process_terminal journal records correlate operationId, last stage and a closed error code; unavailable or delayed forwarding remains unknown. A proved SOURCE_CHANGED finalize rejection persists a failed child for settlement and explicit retry; transport/commit uncertainty never authorizes replacement. tests/process-finalize.test.ts, process-output-ownership-sql and launch-generation-hook cover metadata-only revisions, changed or unknown bytes, a legacy failed native child, and cancellation without waiting for native acknowledgment. Cancellation acceptance and cleanup completion remain separate outcomes; a receipt includes authoritative readback, not proof that the cleanup or result reached the browser. The leased cleanup worker can recover a lost agent acknowledgment from a complete exact marked binary; registered outputs are retained and incomplete proof stays unknown. analytics_launch_cleanup exposes only phase and receipt booleans with generation/operation IDs through inspect/investigate. Older servers explicitly report the missing projection; no missing receipt is treated as no side effect. launch-state verifies this path from actual SQL through getLaunchEvidence. The strip now retains confirmed phase receipts through partial/stale reads and disconnection without emitting new completion signals. Parent attemptNo, phase-specific step attempts and native child identity fence resets; launch-progress-memory, launch-progress and launch-operation-observation cover these transitions. Retained UI evidence never replaces the server terminal or browser visibility signal. Visible active launches reconcile parent and child automatically with bounded nonoverlapping reads; the persistent attempt clock is independent of stages and is not progress evidence. Original-video recovery uses the existing correlated cancel/save/generate seams and commits restitchEnabled=false for later catalog updates; launch-original-video covers confirmed cancellation, bounded cleanup waiting and changed-generation/draft fences. Uncommitted recovery selection and never-observed historical duration remain unknown. team-operation-recovery verifies failed/canceled process_terminal replay into the initial native SSE snapshot across restart, with original timestamp and safe code; absent or evicted records stay unknown. team-bridge preserves the existing closed media refusal reasons, with analytics-code-map lookup coverage. No timer tick is telemetry. Retained finalized-video receipts normalize an accepted retry to the catalog phase without rewriting the server stage. A request-level lease conflict while the generation is active remains reconciliation, with automatic reads and no claim of another device or terminal failure; launch-progress and launch-progress-memory verify that authoritative failure still stops progress. Missing native executor before catalog-video admission is the existing nonretryable AGENT_REQUIRED outcome, distinct from actual transport failure; launch-catalog-video-admission verifies no generation is accepted, READY reuse and source-only work remain available. The original attempt keys stay separate from an older successful generation, and known setup refusal releases only the unaccepted UI intent. Automatic authenticated background setup has its own correlated closed-stage lifecycle and protected native ownership checks; no background opt-in is exposed. Accepted R2 launches without restitch wake the existing fenced worker immediately and retain scheduled recovery. Generation acceptance and result timestamps measure durable completion. The active R2 progress view reads early if no new status arrives and retains the Result tab while the accepted generation is being read. Browser click-to-visible latency is not derived from the durable timestamps. R2 launches without restitch resolve all publication links in one request. Missing public copies use existing copy journal states and a paced release of the catalog-planning lease. A ready copy proves availability to the catalog builder; it does not prove feed registration or user visibility. Durable batch admission separately persists transient setup-dependent members for paced retry. Without delivered browser failure evidence, a pre-admission refusal has no authoritative generation row and its cause remains unobserved.'
  },
  /* --------------------------------------------------------------------- *
   * Local tools
   * --------------------------------------------------------------------- */
  {
    id: 'compressor.run',
    tool: 'compressor',
    toolColumn: 'compressor',
    title: 'Compressor · compress a batch',
    stages: ['open', 'ready', 'input_add', 'estimate', 'start', 'terminal', 'result_visible'],
    stageEvents: {
      open: ['tool_opened'],
      ready: ['tool_ready'],
      input_add: ['videos_added'],
      estimate: ['estimate_started', 'estimate_completed', 'estimate_failed'],
      start: ['compression_batch_started', 'compression_started'],
      terminal: ['compression_completed', 'compression_failed', 'operation_cancelled']
    },
    start: [{ event: 'compression_started', correlate: 'run_id' }],
    terminal: [
      { event: 'compression_completed', correlate: 'run_id' },
      { event: 'compression_failed', correlate: 'run_id' },
      { event: 'operation_cancelled', correlate: 'run_id' }
    ],
    readiness: { event: 'tool_ready', correlate: 'none' },
    error: { event: 'error_occurred', correlate: 'run_id' },
    platforms: BOTH,
    unobservable: [
      'result file opened outside Soty',
      'static-edge cache hits and per-filter compression timings'
    ],
    producerStatus: 'emitted',
    source: 'events',
    note: 'Explicit image jobs retain frozen start/end selection-mode booleans in correlated compression run events, without asset identifiers or content. Historical jobs lacking those flags remain unknown. IMAGE_UNAVAILABLE rejects stale explicit choices before native work; a missing run start is not proof of execution. Preparation caching and frame-rate filter ordering retain the existing run_id start/terminal signals. Local benchmarks prove measured cases only; production speedup cannot be attributed to either optimization from these events.'
  },
  {
    id: 'compressor.estimate',
    tool: 'compressor',
    toolColumn: 'compressor',
    title: 'Compressor · size estimate',
    stages: ['start', 'terminal'],
    stageEvents: {
      start: ['estimate_started'],
      terminal: ['estimate_completed', 'estimate_failed']
    },
    start: [{ event: 'estimate_started', correlate: 'run_id' }],
    terminal: [
      { event: 'estimate_completed', correlate: 'run_id' },
      { event: 'estimate_failed', correlate: 'run_id' }
    ],
    platforms: BOTH,
    unobservable: [],
    producerStatus: 'emitted',
    source: 'events',
    note: 'estimate_failed carries error_code only when the agent message already is a code; otherwise `unknown`.'
  },
  {
    id: 'stitcher.input',
    tool: 'stitcher',
    toolColumn: 'stitcher',
    title: 'Stitcher · add inputs (picker, drop, upload)',
    stages: ['open', 'ready', 'picker_or_drop', 'input_add'],
    stageEvents: {
      open: ['tool_opened'],
      ready: ['tool_ready'],
      picker_or_drop: ['operation_stage_started', 'operation_stage_completed'],
      input_add: ['input_add_completed']
    },
    start: [{ event: 'operation_stage_started', correlate: 'flow_id' }],
    terminal: [
      { event: 'operation_stage_completed', correlate: 'flow_id' },
      { event: 'input_add_completed', correlate: 'none' }
    ],
    readiness: { event: 'tool_ready', correlate: 'none' },
    error: { event: 'error_occurred', correlate: 'flow_id' },
    platforms: BOTH,
    unobservable: ['native picker dialog visibility (hidden/foreground)'],
    producerStatus: 'emitted',
    source: 'events'
  },
  {
    id: 'stitcher.run',
    tool: 'stitcher',
    toolColumn: 'stitcher',
    title: 'Stitcher · stitch a job',
    stages: ['open', 'ready', 'input_add', 'start', 'terminal'],
    stageEvents: {
      open: ['tool_opened'],
      ready: ['tool_ready'],
      input_add: ['input_add_completed'],
      start: ['stitch_started', 'operation_started'],
      terminal: [
        'stitch_completed',
        'stitch_failed',
        'operation_completed',
        'operation_failed',
        'operation_cancelled'
      ]
    },
    start: [
      { event: 'stitch_started', correlate: 'run_id' },
      { event: 'operation_started', correlate: 'run_id' }
    ],
    terminal: [
      { event: 'stitch_completed', correlate: 'run_id' },
      { event: 'stitch_failed', correlate: 'run_id' },
      { event: 'operation_completed', correlate: 'run_id' },
      { event: 'operation_failed', correlate: 'run_id' },
      { event: 'operation_cancelled', correlate: 'run_id' }
    ],
    readiness: { event: 'tool_ready', correlate: 'none' },
    error: { event: 'error_occurred', correlate: 'run_id' },
    platforms: BOTH,
    unobservable: ['stitched file opened outside Soty'],
    producerStatus: 'emitted',
    source: 'events',
    note: 'stitch_started is one per accepted job; stitch_* and operation_* share the job id as run_id (031 T008). stitcher:pipeline_stage_started/completed records carry runId, stage, durationBucket and body fromCache; tests/stitch-first-frame.test.ts verifies production and tests/agent-journal-ingest.test.ts verifies ingestion. Team restitch uses its operationId as runId. A copied-body timing or audio defect emits stitcher:body_recovery_* with the same runId and a bounded reason. A missing completion can be interruption or missing delivery, not proof of a slow stage; older agents without journal delivery leave the cause unknown. Media phase timings exclude source inspection, network transfer and final installation.'
  },
  {
    id: 'transcription.run',
    tool: 'transcription',
    toolColumn: 'transcription',
    title: 'Transcription · transcribe files',
    stages: ['open', 'ready', 'input_add', 'start', 'terminal', 'visible'],
    stageEvents: {
      open: ['tool_opened'],
      ready: ['tool_ready'],
      input_add: ['input_add_completed'],
      start: ['operation_started'],
      terminal: ['operation_completed', 'operation_failed', 'operation_cancelled'],
      visible: ['result_opened']
    },
    start: [{ event: 'operation_started', correlate: 'run_id' }],
    terminal: [
      { event: 'operation_completed', correlate: 'run_id' },
      { event: 'operation_failed', correlate: 'run_id' },
      { event: 'operation_cancelled', correlate: 'run_id' }
    ],
    readiness: { event: 'tool_ready', correlate: 'none' },
    error: { event: 'error_occurred', correlate: 'run_id' },
    platforms: BOTH,
    unobservable: ['transcript text (never collected)'],
    producerStatus: 'emitted',
    source: 'events',
    note: 'operation_* keeps the existing job run_id and adds distinct API6 attempt_id with transcription_original. The API6 native journal records accepted/stages/saved/terminal, bounded at12 per attempt with omission count; inspect and investigate read this evidence when browser events are missing. result_opened/transcription_result_visible follows document commit and is separate from saved or completed. Library stage receipts use library_original_processing and never count local compute as registration. Original text variants carry an optional opaque accepted attempt; result_opened/visible follows rendered text and copied follows clipboard success. Companion-only historical files have no processing provenance and do not fabricate it. Old producers and absent/delayed terminal or visibility remain unknown; beta does not prove analytics delivery.'
  },
  {
    id: 'transcription.translate',
    currentLifecycle: { retiredSinceApiVersion: 6, historicalCoverage: 'unknown' },
    tool: 'transcription',
    toolColumn: 'transcription',
    title: 'Transcription · translate a transcript',
    stages: ['start', 'terminal'],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    unobservable: ['translation request and result'],
    producerStatus: 'unsupported_by_producer',
    source: 'events',
    note: 'Retired for API6; earlier or unknown producers have unknown historical coverage. No cutover date is inferred.'
  },
  {
    id: 'translation.transcript',
    tool: 'transcription',
    toolColumn: 'transcription',
    title: 'Translate a transcript through Claude (063)',
    stages: ['requested', 'started', 'terminal'],
    stageEvents: {
      requested: ['operation_stage_completed'],
      started: ['operation_started'],
      terminal: ['operation_completed', 'operation_failed']
    },
    start: [
      { event: 'operation_started', correlate: 'attempt_id', flowStep: 'transcript_translation' }
    ],
    terminal: [
      { event: 'operation_completed', correlate: 'attempt_id', flowStep: 'transcript_translation' },
      { event: 'operation_failed', correlate: 'attempt_id', flowStep: 'transcript_translation' }
    ],
    platforms: BOTH,
    unobservable: [
      'transcript and translation text (never collected)',
      'a translation finished while no page watched it (the server row is the authority: ai-usage)'
    ],
    producerStatus: 'emitted',
    source: 'events',
    note: 'attempt_id is the translation id. requested/blocked/reused are operation_stage_completed with action_identifier; blocked carries error_code (TRANSLATION_ALLOWANCE_EXCEEDED and the rest). The server rows (analytics_transcript_translations) and the model-call ledger (analytics_ai_usage_daily) are authoritative for completion, failure codes and cost: `npm run analytics -- ai-usage`.'
  },
  {
    id: 'agent_access.call',
    tool: 'team',
    title: 'A person’s own agent works in Soty through an access key (soty-mcp)',
    stages: ['access_made', 'call_started', 'call_ended', 'access_ended'],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    source: 'authoritative_table',
    producerStatus: 'emitted',
    unobservable: [
      'requests with an unknown key and calls over the rate limit (they leave no row)',
      'arguments, names and answers (never collected)',
      'what the agent did with an answer'
    ],
    note: '`npm run analytics -- agent-access <email|access-id|call-id> --json` reads analytics_agent_accesses and analytics_agent_access_calls: which tool, the client, how it ended and with which code; without a subject it gives keys, tools, refusals and clients of the period. What a write changed is in the space history (details.via = agent).'
  },
  {
    id: 'assistant.launch',
    tool: 'team',
    title: 'Launch assistant: a message to drafts, review and «Запустити N» (064)',
    stages: ['started', 'terminal'],
    stageEvents: {
      started: ['operation_started'],
      terminal: ['operation_completed', 'operation_failed', 'operation_cancelled']
    },
    start: [
      { event: 'operation_started', correlate: 'attempt_id', flowStep: 'launch_assistant_send' },
      { event: 'operation_started', correlate: 'attempt_id', flowStep: 'launch_assistant_launch' }
    ],
    terminal: [
      { event: 'operation_completed', correlate: 'attempt_id', flowStep: 'launch_assistant_send' },
      { event: 'operation_failed', correlate: 'attempt_id', flowStep: 'launch_assistant_send' },
      {
        event: 'operation_completed',
        correlate: 'attempt_id',
        flowStep: 'launch_assistant_launch'
      },
      { event: 'operation_failed', correlate: 'attempt_id', flowStep: 'launch_assistant_launch' }
    ],
    platforms: BOTH,
    unobservable: [
      'message text, plans, card contents and links (never collected)',
      'whether a card was read on screen (only the browser trail exists)'
    ],
    producerStatus: 'emitted',
    source: 'events',
    note: "The server command row is the authority: `npm run analytics -- assistant <command-id> --json` gives status, reason code, model calls with tokens and cost, the credit debit/refund and the month hold; `assistant --period 7d` gives refusals by code and credits by feature. Generation after «Запустити N» is the 053 batch keyed by the card's batch key."
  },
  {
    id: 'landing_optimizer.run',
    tool: 'landing-optimizer',
    toolColumn: 'landing-optimizer',
    title: 'Landing optimizer · optimize a landing',
    stages: ['open', 'ready', 'loaded', 'start', 'terminal'],
    stageEvents: {
      open: ['tool_opened'],
      ready: ['tool_ready'],
      loaded: ['landing_loaded'],
      start: ['landing_optimization_started', 'operation_started'],
      terminal: [
        'landing_optimization_completed',
        'landing_optimization_failed',
        'operation_completed',
        'operation_failed',
        'operation_cancelled'
      ]
    },
    start: [
      { event: 'landing_optimization_started', correlate: 'run_id' },
      { event: 'operation_started', correlate: 'run_id' }
    ],
    terminal: [
      { event: 'landing_optimization_completed', correlate: 'run_id' },
      { event: 'landing_optimization_failed', correlate: 'run_id' },
      { event: 'operation_completed', correlate: 'run_id' },
      { event: 'operation_failed', correlate: 'run_id' },
      { event: 'operation_cancelled', correlate: 'run_id' }
    ],
    readiness: { event: 'tool_ready', correlate: 'none' },
    error: { event: 'error_occurred', correlate: 'run_id' },
    platforms: BOTH,
    unobservable: ['landing archive content'],
    producerStatus: 'emitted',
    source: 'events',
    note: '036 T135 verifies web ZIP packaging with synthetic fixtures: no macOS AppleDouble/resource metadata and no transport-only source.bin folder name. Lifecycle events prove processing outcomes, not archive contents or size savings; inspect the synthetic archive and browser render separately. No filenames, paths or archive content are added to diagnostics.'
  },
  {
    id: 'landing_preview.open',
    tool: 'landing-preview',
    toolColumn: 'landing-preview',
    title: 'Landing preview · open a landing',
    stages: ['open', 'ready', 'input_add', 'start', 'terminal'],
    stageEvents: {
      open: ['tool_opened'],
      ready: ['tool_ready'],
      input_add: ['input_add_completed'],
      start: ['operation_started'],
      terminal: ['operation_completed', 'operation_failed']
    },
    start: [{ event: 'operation_started', correlate: 'run_id' }],
    terminal: [
      { event: 'operation_completed', correlate: 'run_id' },
      { event: 'operation_failed', correlate: 'run_id' }
    ],
    readiness: { event: 'tool_ready', correlate: 'none' },
    error: { event: 'error_occurred', correlate: 'run_id' },
    platforms: BOTH,
    unobservable: ['what the person saw in the rendered page'],
    producerStatus: 'emitted',
    source: 'events'
  },
  {
    id: 'landing_preview.render',
    tool: 'team',
    title: 'Landing preview · team landing tile render',
    stages: ['gallery_view', 'open', 'render'],
    stageEvents: {
      gallery_view: ['team_landing_gallery_view'],
      open: ['team_landing_open'],
      render: ['team_landing_render']
    },
    start: [
      {
        event: 'team_landing_gallery_view',
        correlate: 'attempt_id',
        producerStatus: 'unsupported_by_producer'
      },
      {
        event: 'team_landing_open',
        correlate: 'attempt_id',
        producerStatus: 'unsupported_by_producer'
      }
    ],
    terminal: [{ event: 'team_landing_render', correlate: 'attempt_id' }],
    platforms: BOTH,
    unobservable: [],
    producerStatus: 'emitted',
    source: 'events',
    note: 'Only team_landing_render has a call site; gallery_view/open helpers exist but nothing calls them.'
  },
  {
    id: 'two_factor.notebook',
    tool: 'two-factor',
    toolColumn: 'two-factor',
    title: '2FA code on the home page (browser-only)',
    stages: ['use'],
    stageEvents: { use: ['feature_enabled'] },
    start: [{ event: 'feature_enabled', correlate: 'none' }],
    terminal: [],
    platforms: BOTH,
    unobservable: ['codes and secrets (never collected)'],
    producerStatus: 'emitted',
    source: 'events',
    note: 'feature_enabled `home-code` is the first copied code of a key on the home page, which has no open of its own. No operation to terminate, so the capability is at best partial.'
  },

  {
    id: 'landing_editor.open',
    tool: 'landing-editor',
    toolColumn: 'landing-editor',
    title: 'Landing editor · open a landing',
    stages: ['start', 'terminal'],
    stageEvents: {
      start: ['operation_started'],
      terminal: ['operation_completed', 'operation_failed', 'operation_cancelled']
    },
    start: [{ event: 'operation_started', correlate: 'flow_id', flowStep: 'landing_editor_open' }],
    terminal: [
      { event: 'operation_completed', correlate: 'flow_id', flowStep: 'landing_editor_open' },
      { event: 'operation_failed', correlate: 'flow_id', flowStep: 'landing_editor_open' },
      { event: 'operation_cancelled', correlate: 'flow_id', flowStep: 'landing_editor_open' }
    ],
    readiness: { event: 'tool_ready', correlate: 'none' },
    error: { event: 'error_occurred', correlate: 'flow_id' },
    platforms: BOTH,
    unobservable: ['what the landing looks like'],
    producerStatus: 'emitted',
    source: 'events',
    note: 'No text of the landing, name of a file or path is ever sent. Closing the system picker is a cancellation.'
  },
  {
    id: 'landing_editor.analyze',
    tool: 'landing-editor',
    toolColumn: 'landing-editor',
    title: 'Landing editor · find names and prices',
    stages: ['start', 'terminal'],
    stageEvents: {
      start: ['operation_started'],
      terminal: ['operation_completed', 'operation_failed', 'operation_cancelled']
    },
    start: [
      { event: 'operation_started', correlate: 'flow_id', flowStep: 'landing_editor_analyze' }
    ],
    terminal: [
      { event: 'operation_completed', correlate: 'flow_id', flowStep: 'landing_editor_analyze' },
      { event: 'operation_failed', correlate: 'flow_id', flowStep: 'landing_editor_analyze' },
      { event: 'operation_cancelled', correlate: 'flow_id', flowStep: 'landing_editor_analyze' }
    ],
    readiness: { event: 'tool_ready', correlate: 'none' },
    error: { event: 'error_occurred', correlate: 'flow_id' },
    platforms: BOTH,
    unobservable: ['whether the right names were found'],
    producerStatus: 'emitted',
    source: 'events',
    note: 'No text of the landing, name of a file or path is ever sent. The paid step itself is in the credits ledger (landing_analyze).'
  },
  {
    id: 'landing_editor.forms',
    tool: 'landing-editor',
    toolColumn: 'landing-editor',
    title: 'Landing editor · replace a name with its case forms',
    stages: ['start', 'terminal'],
    stageEvents: {
      start: ['operation_started'],
      terminal: ['operation_completed', 'operation_failed', 'operation_cancelled']
    },
    start: [{ event: 'operation_started', correlate: 'flow_id', flowStep: 'landing_editor_forms' }],
    terminal: [
      { event: 'operation_completed', correlate: 'flow_id', flowStep: 'landing_editor_forms' },
      { event: 'operation_failed', correlate: 'flow_id', flowStep: 'landing_editor_forms' },
      { event: 'operation_cancelled', correlate: 'flow_id', flowStep: 'landing_editor_forms' }
    ],
    readiness: { event: 'tool_ready', correlate: 'none' },
    error: { event: 'error_occurred', correlate: 'flow_id' },
    platforms: BOTH,
    unobservable: ['whether the forms read well'],
    producerStatus: 'emitted',
    source: 'events',
    note: 'No text of the landing, name of a file or path is ever sent.'
  },
  {
    id: 'landing_editor.pictures',
    tool: 'landing-editor',
    toolColumn: 'landing-editor',
    title: 'Landing editor · find words drawn on pictures',
    stages: ['start', 'terminal'],
    stageEvents: {
      start: ['operation_started'],
      terminal: ['operation_completed', 'operation_failed', 'operation_cancelled']
    },
    start: [
      { event: 'operation_started', correlate: 'flow_id', flowStep: 'landing_editor_pictures' }
    ],
    terminal: [
      { event: 'operation_completed', correlate: 'flow_id', flowStep: 'landing_editor_pictures' },
      { event: 'operation_failed', correlate: 'flow_id', flowStep: 'landing_editor_pictures' },
      { event: 'operation_cancelled', correlate: 'flow_id', flowStep: 'landing_editor_pictures' }
    ],
    readiness: { event: 'tool_ready', correlate: 'none' },
    error: { event: 'error_occurred', correlate: 'flow_id' },
    platforms: BOTH,
    unobservable: ['whether every such picture was found'],
    producerStatus: 'emitted',
    source: 'events',
    note: 'No text of the landing, name of a file or path is ever sent.'
  },
  {
    id: 'landing_editor.translate',
    tool: 'landing-editor',
    toolColumn: 'landing-editor',
    title: 'Landing editor · translate into one language',
    stages: ['start', 'terminal'],
    stageEvents: {
      start: ['operation_started'],
      terminal: ['operation_completed', 'operation_failed', 'operation_cancelled']
    },
    start: [
      { event: 'operation_started', correlate: 'flow_id', flowStep: 'landing_editor_translate' }
    ],
    terminal: [
      { event: 'operation_completed', correlate: 'flow_id', flowStep: 'landing_editor_translate' },
      { event: 'operation_failed', correlate: 'flow_id', flowStep: 'landing_editor_translate' },
      { event: 'operation_cancelled', correlate: 'flow_id', flowStep: 'landing_editor_translate' }
    ],
    readiness: { event: 'tool_ready', correlate: 'none' },
    error: { event: 'error_occurred', correlate: 'flow_id' },
    platforms: BOTH,
    unobservable: ['quality of the translation'],
    producerStatus: 'emitted',
    source: 'events',
    note: 'No text of the landing, name of a file or path is ever sent. One attempt is one press, however many parts it had; a failed part leaves the others in place.'
  },
  {
    id: 'landing_editor.media',
    tool: 'landing-editor',
    toolColumn: 'landing-editor',
    title: 'Landing editor · replace a picture or a video',
    stages: ['start', 'terminal'],
    stageEvents: {
      start: ['operation_started'],
      terminal: ['operation_completed', 'operation_failed', 'operation_cancelled']
    },
    start: [{ event: 'operation_started', correlate: 'flow_id', flowStep: 'landing_editor_media' }],
    terminal: [
      { event: 'operation_completed', correlate: 'flow_id', flowStep: 'landing_editor_media' },
      { event: 'operation_failed', correlate: 'flow_id', flowStep: 'landing_editor_media' },
      { event: 'operation_cancelled', correlate: 'flow_id', flowStep: 'landing_editor_media' }
    ],
    readiness: { event: 'tool_ready', correlate: 'none' },
    error: { event: 'error_occurred', correlate: 'flow_id' },
    platforms: BOTH,
    unobservable: ['how the new file looks on the page'],
    producerStatus: 'emitted',
    source: 'events',
    note: 'No text of the landing, name of a file or path is ever sent.'
  },
  {
    id: 'landing_editor.export',
    tool: 'landing-editor',
    toolColumn: 'landing-editor',
    title: 'Landing editor · export the landing',
    stages: ['start', 'terminal'],
    stageEvents: {
      start: ['operation_started'],
      terminal: ['operation_completed', 'operation_failed', 'operation_cancelled']
    },
    start: [
      { event: 'operation_started', correlate: 'flow_id', flowStep: 'landing_editor_export' }
    ],
    terminal: [
      { event: 'operation_completed', correlate: 'flow_id', flowStep: 'landing_editor_export' },
      { event: 'operation_failed', correlate: 'flow_id', flowStep: 'landing_editor_export' },
      { event: 'operation_cancelled', correlate: 'flow_id', flowStep: 'landing_editor_export' }
    ],
    readiness: { event: 'tool_ready', correlate: 'none' },
    error: { event: 'error_occurred', correlate: 'flow_id' },
    platforms: BOTH,
    unobservable: ['the exported archive itself'],
    producerStatus: 'emitted',
    source: 'events',
    note: 'No text of the landing, name of a file or path is ever sent. item_count is the number of languages written.'
  },

  /* --------------------------------------------------------------------- *
   * Team workspace
   * --------------------------------------------------------------------- */
  {
    id: 'team.storage_connect',
    tool: 'team',
    title: 'Team · connect storage',
    note: 'Owners can enter root_missing spaces from the lobby to reach storage recovery. team_storage_attention proves observed health, and sync reports current connection state; neither proves that lobby entry or the recovery action reached the user.',
    stages: ['connect', 'attention'],
    stageEvents: {
      connect: ['team_storage_connected'],
      attention: ['team_storage_attention']
    },
    start: [{ event: 'team_storage_connected', correlate: 'none' }],
    terminal: [{ event: 'team_storage_connected', correlate: 'none' }],
    error: { event: 'team_storage_attention', correlate: 'none' },
    platforms: BOTH,
    unobservable: ['Google consent screen'],
    producerStatus: 'emitted',
    source: 'events'
  },
  {
    id: 'team.index',
    tool: 'team',
    title: 'Team · index storage and prepare previews',
    stages: ['index', 'previews'],
    stageEvents: {
      index: ['team_index_completed'],
      previews: ['team_previews_ready']
    },
    start: [{ event: 'team_index_completed', correlate: 'none' }],
    terminal: [{ event: 'team_previews_ready', correlate: 'none' }],
    platforms: BOTH,
    unobservable: ['per-folder scan progress (see `sync`)'],
    producerStatus: 'emitted',
    source: 'events'
  },
  {
    id: 'team.sync',
    tool: 'team',
    title: 'Team · catalog sync jobs',
    stages: ['queued', 'running', 'terminal'],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    unobservable: [],
    producerStatus: 'emitted',
    source: 'authoritative_table',
    note: 'Authoritative in the view analytics_catalog_sync_jobs (`sync <team|owner>`), not in the event stream.'
  },
  {
    id: 'team.transfer_retention',
    tool: 'team',
    title: 'Team · transfer ticket lifecycle and database pressure',
    stages: ['issued', 'consumed', 'expired', 'retained'],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    unobservable: ['historical Disk I/O budget and HTTP failures before analytics delivery'],
    producerStatus: 'emitted',
    source: 'authoritative_table',
    note: 'database-health reports purpose, producer and unused/expired/cleanup-eligible counts; --management is required for private aggregates. database-retention probes job outcomes, reuse/expiry indexes, cumulative inserts/deletes/index lookups and current Auth/REST health without scanning user tables. Timed snapshots measure activation and churn; historical I/O causality remains unobserved.'
  },
  {
    id: 'team.file_ops',
    tool: 'team',
    title: 'Team · upload/download/move/rename/delete/share a file',
    stages: ['start', 'terminal'],
    stageEvents: {
      start: ['team_file_attempt_started'],
      terminal: ['team_file_attempt_completed']
    },
    start: [{ event: 'team_file_attempt_started', correlate: 'attempt_id' }],
    terminal: [{ event: 'team_file_attempt_completed', correlate: 'attempt_id' }],
    platforms: BOTH,
    unobservable: [
      'browser save-to-disk after download handoff; native destination names and folder hierarchy are never collected; clipboard contents after copying and link use in another application',
      'Delete from a Soty-storage space (files, folders, catalogs; 20270221110000): events do not say whether a delete for good erased the file or left it in the trash (a catalog nobody named, or one still using it), which catalogs went along, or whether the toast’s Undo restored them. The safe evidence is the server’s answer (deleted, held, remaining, untoldCatalogs), which reaches only that browser, and the state of the material rows in the database. A selected delete action is not proof of erasure; no file or catalog names are collected.'
    ],
    producerStatus: 'emitted',
    source: 'events',
    note: 'Launch creative uploads begin a correlated file attempt before resolving their destination. A finding-stage failure therefore remains diagnosable even without an upload operation. Finalizing success proves the picker accepted the material; later draft persistence is a separate launch save. Leaving the picker records skipped observation, never a false cancellation of accepted provider work. Late actor results are fenced; absent browser delivery remains unknown. tests/launch-creative-picker verifies producer-to-inspect reconstruction and privacy. Ordinary file rename rebinds cached thumbnails only after its committed result and equal checksum, size and MIME; thumbnail_ready remains version-fenced evidence, not proof the browser displayed it. Browser downloads use a separate browsing context; handoff still proves neither disk delivery nor a concurrent transcription outcome. Manager and explorer share file action lifecycle; unavailable storage metadata is emitted explicitly as unknown. Share completes after its selectable URL commits; clipboard denial retains it. Native terminals join exact operation IDs without claiming browser delivery. Canonical catalog rename correlates a stable opaque UUID request flow across distinct observation attempts. inspect reads bounded analytics_catalog_renames receipts, including provider reconciliation and absence tombstones; browser absence, missing signals and historical --as-of state remain unknown. tests/catalog-rename-analytics verifies producer, ingestion, SELECT-only diagnosis and privacy. 079: a confirmed rename reports name_kept (old name kept because it is used, or a full rename), and analytics_catalog_kept_names lists each kept name with its path (rename_command or direct R2/sync rename) and its current closed places (campaign, link, sub), never the name. Places are current usage, not usage at rename time; a kept name with no places is no longer used.'
  },
  {
    id: 'team.browser_folder_upload',
    tool: 'team',
    title: 'Team · browser file and folder intake',
    stages: ['intake', 'enumeration', 'folders', 'upload', 'confirmation', 'terminal'],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    producerStatus: 'unsupported_by_producer',
    source: 'events',
    unobservable: [
      'Dropped item selection, browser directory enumeration, accepted upload groups and per-item outcomes are not forwarded to product analytics.',
      'Local trimming precedes cloud admission. Grouped preparation failures retain a bounded PROCESS_FAILED item code in the browser-local journal. The progress bar uses confirmed items while transferring. Neither pre-admission failures for loose files nor the hover frame shown are remotely observable.',
      'The local workspace journal and group UI contain retry and receipt state; the read-only analytics CLI cannot inspect that browser-local journal. No remote upload event is not proof of no upload attempt.',
      'Storage index counts and current removed totals do not identify which selected files were omitted, uploaded, moved or trashed. Protected operation receipts and the local group result are separate evidence.'
    ],
    note: 'Mixed directory and file drops preserve each readable item independently. tests/team-explorer-folder-upload.test.tsx covers null entry fallback and tests/local-manifest.test.ts exhausts directory reader batches. These regressions do not establish which files a production user selected or whether results reached that browser. A single-file R2 upload surfaces the existing-material receipt as content reuse. R2 un-stitch submits a separate correlated processing run after the upload, retaining the source; a successful upload alone does not prove the trim completed. The space-storage journal is evidence of reuse when correlated, and the browser notice is not recorded in product analytics.'
  },
  {
    id: 'team.product_catalog',
    tool: 'team',
    title: 'Team · product catalog creation and scheduled updates',
    stages: ['accepted', 'refreshing', 'building', 'uploading', 'finalizing', 'terminal'],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    unobservable: [
      'Standalone catalog creation exposes current durable intent snapshots through investigate.catalog_generations when its restricted analytics view is installed. Intermediate transition timings, full attempt history and browser delivery remain unobserved. Scheduled updater lifecycle remains separate.',
      'Creation has no saved title, description or price prerequisite under content policy 1. Historical settings reads are not inferred from a current automatic-content receipt.',
      'Per-attempt restricted scalar receipts expose policy selection versus frozen recipes and planned, newly automatic and retained row counts. Legacy or missing columns remain unavailable; invalid receipts affect evidence quality only. Exact intent or operation inspection preserves browser delivery as unknown. No text, prices, image facts, URLs or frozen recipes enter diagnostics.',
      'Accepted durable catalog attempts expose bounded per-boundary duration aggregates via investigate.catalog_generations.performance after the performance migration. Missing receipts, pre-acceptance time, the final checkpoint acknowledgement, full transition history and browser delivery remain unobserved; nested durations must not be summed.',
      'Personal catalog duration preferences are device-local and not emitted: remote diagnosis cannot prove storage writes or restoration. Safe fallback is the rendered control after reopening; tests/catalog-duration-preference.test.ts and tests/product-catalog-dialog.test.tsx cover corruption, blocked storage, isolation and exact/range restoration without exposing stored values.'
    ],
    producerStatus: 'unsupported_by_producer',
    source: 'events',
    note: 'Launch catalog intents have separate authoritative evidence through team.launches. Standalone duration selection is intentionally unobserved and adds no values to telemetry. Explicit bounds are frozen to exact seconds at the existing restitch operation boundary; the operation ID, agent workflow terminal and protected processing receipt are fallback evidence, never proof that the final catalog reached the user. tests/catalog-orchestration.test.ts covers invalid bounds before IO, range-sensitive receipt reuse and exact agent handoff. Updater progress/retry and catalog permission receipts remain operational evidence, not a measured speedup. tests/catalog-image-sharing.test.ts models 100 images; handler and worker regressions verify terminal ordering. The restricted catalog snapshot now receives closed failure receipts from the actual durable producer through its fenced checkpoint RPC. SOURCE_CHANGED covers a selected live parent or media-category mismatch before sharing or catalog creation; it does not require the full scan to finish. catalog-generation-diagnostic-producer verifies producer, canonical SQL, restricted view and read-only diagnosis; investigate returns a fact with code locations for a recorded cause and insufficient for legacy missing causes. A recovered current state does not retain a stale error. Failed checkpoint acknowledgement, exact changed attributes, transition history and browser delivery remain unobserved; private request and provider payloads are excluded. Catalog creation now observes its restitch child through the existing protected operation snapshots and agent stream before awaiting the local request. catalog-restitch-progress and product-catalog-dialog regressions cover immediate unknown feedback, measured cloud/local stages, unrelated/late replies, disconnect/reconnect and ordered video-to-sheet delivery; catalog-orchestration verifies ID-only notification before the long request. Catalog creation performance uses request-scoped Drive/OAuth reuse, ancestor-only memoization with fresh targets, bounded prefix conflict discovery, a batched R2 draw preserving exhaustion/retry semantics, and atomic parent progress plus child checkpoints. Empty checkpoint patches avoid reserializing frozen rows. tests/catalog-creation-performance and catalog-generation-diagnostic-producer cover the producer, private numeric projection and CLI; legacy/missing timings remain unknown. The standalone pending indicator no longer fabricates provider stages. The local-beta native Sheets experiment freezes its writer, provider marker, sheet ID and exact rows; sheet_write timings and native acknowledgement flags distinguish incomplete cell delivery without exposing provider IDs or cells. Missing acknowledgement remains an unknown write outcome. catalog-native-sheet, launch-catalog native recovery, and catalog-hot-path SQL regressions cover the boundary. No per-frame telemetry is added. Operation/journal evidence can explain a failed video, but does not prove rendered progress or spreadsheet delivery; source-beta synthetic previews are fallback UI evidence, not live provider acceptance.'
  },
  {
    id: 'team.process',
    tool: 'team',
    title: 'Team · process a material (workflow)',
    stages: ['start', 'terminal'],
    stageEvents: {
      start: ['team_workflow_started'],
      terminal: ['team_workflow_completed']
    },
    start: [{ event: 'team_workflow_started', correlate: 'workflow_id' }],
    terminal: [{ event: 'team_workflow_completed', correlate: 'workflow_id' }],
    error: { event: 'error_occurred', correlate: 'workflow_id' },
    platforms: BOTH,
    unobservable: ['material content'],
    producerStatus: 'emitted',
    source: 'events',
    note: 'Catalog restitch processing includes a Drive result upload. Explorer queue jobs also emit workflow start/terminal before requesting a grant; a late cloud receipt canceled before agent dispatch retains its run_id and workflow_id. tests/agent-queue-cancel.test.tsx covers early cancellation, local grant cancellation, fresh queued work and durable cancellation. A canceled pre-grant workflow has no operation id; final file delivery and provider cleanup remain separate evidence. Local acknowledged-byte progress is covered by tests/team-transfer-upload.test.ts and partial acknowledgements/terminal states by tests/team-bridge.test.ts. Workflow lifecycle events do not establish per-request latency or a measured upload speedup. Native source downloads validate advertised binary MD5 against actual complete-range bytes before tool dispatch, discarding interrupted prefixes from the digest. The process terminal carries only a safe sourceIntegrityReason; the journal sanitizer, real ingestion and SELECT-only inspect retain it. No checksums, paths or bytes are collected. A missing checksum remains unverified legacy input; absent forwarded terminal or reason remains a blind spot. This does not establish frozen-root authority or native restitch capability.'
  },
  {
    id: 'team.restitch',
    tool: 'team',
    title: 'Team · restitch delivery',
    stages: ['start', 'terminal'],
    stageEvents: {
      start: ['team_workflow_started'],
      terminal: ['team_workflow_completed']
    },
    start: [{ event: 'team_workflow_started', correlate: 'workflow_id' }],
    terminal: [{ event: 'team_workflow_completed', correlate: 'workflow_id' }],
    error: { event: 'error_occurred', correlate: 'workflow_id' },
    platforms: BOTH,
    unobservable: [],
    producerStatus: 'emitted',
    source: 'events',
    note: 'Shares the workflow lifecycle with team.process; `category` tells them apart. Drive-screen downloads require teamRestitchSources revision 2: revision 1 dropped screens in the HTTP route. For historical 1.2.6 failures without a forwarded agent journal, intermediate transfer/cache stages remain unknown. 036 T134 registers destination selection as active before opening the native picker and passes per-waiter cancellation through macOS/Windows. The picker journal records bounded interrupted/chosen outcomes, never paths. DOWNLOAD_CANCELED finishes the delivery workflow as cancelled; the browser stays in choosing until actual agent progress. A missing picker exit or missing workflow terminal remains unknown; native visibility and saved-file delivery still need browser/filesystem evidence. R2 bulk preparation reuses the workflow start/terminal contract. Success requires confirmed preparation for all selected inputs, and refusals or missing writes produce a failure outcome. The workflow events do not identify individual lease owners, cache-write failures, or why a client vanished. The protected preparation read is needed to confirm availability to teammates. Whose files go in (102) is a setting, not a stage: setting_changed carries setting_name restitch_pool_choice (setting_value start_ or end_ with own, both or shared), restitch_pool_file (on or off, for the presser alone) and crew_restitch_sources (setting_value the slot, file_count the sources kept by the team), each after the server kept it; file names and contents never enter telemetry. What a draw really takes is public.restitch_pools for that person; an Explorer delivery in an R2 space draws through draw_restitch_pool_screens and leaves an end video out, which its notice says.'
  },
  {
    id: 'team.find',
    tool: 'team',
    title: 'Team · find a material (SC-005 study)',
    stages: ['start', 'terminal'],
    stageEvents: {
      start: ['team_find_started'],
      terminal: ['team_find_completed']
    },
    start: [{ event: 'team_find_started', correlate: 'attempt_id' }],
    terminal: [{ event: 'team_find_completed', correlate: 'attempt_id' }],
    platforms: BOTH,
    unobservable: ['search query text (never collected)'],
    producerStatus: 'emitted',
    source: 'events',
    note: 'Cache subtrees (Soty Cache and legacy .soty) are excluded server-side before totals, facets and pagination in every scope. tests/material-search-sql.test.ts verifies nested and direct cached files with real SQL. Existing find attempt correlation remains unchanged; individual excluded names, paths and query text are never collected. Missing indexed ancestry or renamed cache roots cannot be diagnosed from find events; protected current index evidence is required, and a terminal event alone does not prove browser delivery. R2 search reads committed materials without a Drive sync stage. space-storage-access verifies filename and folder-scope results, permissions, and empty-result freshness. Existing find outcomes identify the attempt, but do not identify its storage backend. Authorized workspace readback is needed when the presence of a specific file is in doubt.'
  },
  {
    id: 'team.preview',
    tool: 'team',
    title: 'Team · preview a material',
    stages: ['start', 'terminal'],
    stageEvents: {
      start: ['team_preview_started'],
      terminal: ['team_preview_completed']
    },
    start: [{ event: 'team_preview_started', correlate: 'attempt_id' }],
    terminal: [{ event: 'team_preview_completed', correlate: 'attempt_id' }],
    platforms: BOTH,
    unobservable: [],
    producerStatus: 'emitted',
    source: 'events',
    note: 'Emitted by MaterialPreview (033 FR-009); a failure adds error_occurred on the same attempt_id.'
  },
  {
    id: 'team.library',
    tool: 'team',
    title: 'Team · creative library contributions',
    stages: ['batch', 'processing'],
    stageEvents: {
      batch: ['team_library_batch_completed'],
      processing: ['team_library_processing_completed']
    },
    start: [],
    terminal: [
      { event: 'team_library_batch_completed', correlate: 'none' },
      { event: 'team_library_processing_completed', correlate: 'none' }
    ],
    platforms: BOTH,
    unobservable: ['library scores and content'],
    producerStatus: 'unsupported_by_producer',
    source: 'events',
    note: 'trackCreativeLibraryContribution exists but nothing calls it; contributions live in Postgres.'
  },
  {
    id: 'team.tasks',
    tool: 'team',
    title: 'Team · tasks',
    stages: ['create', 'complete'],
    stageEvents: { create: ['team_task_created'], complete: ['team_task_completed'] },
    start: [{ event: 'team_task_created', correlate: 'none' }],
    terminal: [{ event: 'team_task_completed', correlate: 'none' }],
    platforms: BOTH,
    unobservable: ['task text and attachments'],
    producerStatus: 'emitted',
    source: 'events',
    note: '089: team_task_created (source_kind: where it was made), team_task_assigned (self/other/cleared), team_task_completed (who closed: assignee/author/other), team_task_brief_copied (chip/paragraph), team_task_view_changed (cards/list) and team_task_filter_person (mine/member/unassigned/all) carry one closed word and no text. They count usage; they do not reconstruct a task journey. Current036 API and visible editor attempts are inventoried separately under team.tasks.create/list/read/update/editor_refresh/editor_preserve_draft.'
  },
  {
    id: 'team.not_found',
    tool: 'team',
    title: 'Team · link to something that is gone',
    stages: ['show'],
    stageEvents: { show: ['team_not_found'] },
    start: [{ event: 'team_not_found', correlate: 'none' }],
    terminal: [{ event: 'team_not_found', correlate: 'none' }],
    platforms: BOTH,
    unobservable: [
      'which file, folder, task, launch, montage or account it was; who sent the link'
    ],
    producerStatus: 'emitted',
    source: 'events',
    note: '092: one team_not_found per address that names something that is gone, once per kind and address in a session. source_kind = file, folder, task, launch, studio_project or account. Counts dead links; it does not say why the thing is gone.'
  },
  {
    id: 'team.palette',
    tool: 'team',
    title: 'Team · ⌘K palette',
    stages: ['open', 'choose'],
    stageEvents: { open: ['team_palette_opened'], choose: ['team_palette_chosen'] },
    start: [{ event: 'team_palette_opened', correlate: 'none' }],
    terminal: [{ event: 'team_palette_chosen', correlate: 'none' }],
    platforms: BOTH,
    unobservable: [
      'the words typed and the thing chosen (never sent); a palette closed without a choice is an open with no choose after it in the same session'
    ],
    producerStatus: 'emitted',
    source: 'events',
    note: '092: team_palette_opened (source_kind = key, button or address) once per opening; team_palette_chosen (source_kind = section, surface, action, folder, file, task, launch, montage, account or member; result_position = its place from 1; input_method = typed or empty) once per row chosen. Counts how the palette is used and what people go to; it does not say what they searched for.'
  },
  {
    id: 'team.section_shortcut',
    tool: 'team',
    title: 'Team · section keys (G then a letter)',
    stages: ['go'],
    stageEvents: { go: ['team_section_shortcut'] },
    start: [{ event: 'team_section_shortcut', correlate: 'none' }],
    terminal: [{ event: 'team_section_shortcut', correlate: 'none' }],
    platforms: BOTH,
    unobservable: [
      'a G pressed without a second key; a sequence refused in a field or under a dialog'
    ],
    producerStatus: 'emitted',
    source: 'events',
    note: '092: one team_section_shortcut per section opened by G then its letter; source_kind = explorer, tasks, launches, studio, accounts or members. The arrival itself is navigation_attempt_finished (nav_to_screen), as for a tab.'
  },
  {
    id: 'onboarding.knowledge_pin',
    tool: 'onboarding',
    title: 'Knowledge guide · a pin and its video',
    stages: ['show', 'open', 'play', 'finish'],
    stageEvents: {
      show: ['knowledge_guide_shown'],
      open: ['knowledge_guide_opened'],
      play: ['knowledge_video_started'],
      finish: ['knowledge_video_completed']
    },
    start: [{ event: 'knowledge_guide_shown', correlate: 'none' }],
    terminal: [{ event: 'knowledge_video_completed', correlate: 'none' }],
    platforms: BOTH,
    unobservable: [
      'how much of a video was watched before it was left; a video watched on YouTube from the fallback link'
    ],
    producerStatus: 'emitted',
    source: 'events',
    note: "094: knowledge_guide_shown once per place a session (source_kind = section or window), knowledge_guide_opened per popover (source_kind = mark), knowledge_video_started and knowledge_video_completed per video (source_kind = popover or atlas; duration_ms = time from start to end; result_position = the video's number in the article's list, absent in the popover and while the list is unread). The place is feature_identifier, always a KnowledgePlaceId from the code's own list. knowledge_video_completed = the player reached the end, also after a jump; whether it counted as watched and paid чарунки is in private.knowledge_video_views and private.knowledge_video_rewards, no event says it."
  },
  {
    id: 'onboarding.knowledge_atlas',
    tool: 'onboarding',
    title: 'Knowledge guide · the atlas and the switch',
    stages: ['open', 'toggle'],
    stageEvents: {
      open: ['knowledge_almanac_opened'],
      toggle: ['knowledge_guides_toggled']
    },
    start: [{ event: 'knowledge_almanac_opened', correlate: 'none' }],
    terminal: [{ event: 'knowledge_almanac_opened', correlate: 'none' }],
    platforms: BOTH,
    unobservable: ['an atlas opened from a pasted address (no event); which articles were read'],
    producerStatus: 'emitted',
    source: 'events',
    note: '094: knowledge_almanac_opened per opening (source_kind = menu, popover, palette, help or link; feature_identifier = the place it opened on, when one). knowledge_guides_toggled when the account switch is turned (success = the new state).'
  },
  {
    id: 'onboarding.whats_new',
    tool: 'onboarding',
    title: 'What’s new · the news of a release',
    stages: ['show', 'try', 'close'],
    stageEvents: {
      show: ['whats_new_shown'],
      try: ['whats_new_tried'],
      close: ['whats_new_closed']
    },
    start: [{ event: 'whats_new_shown', correlate: 'none' }],
    terminal: [{ event: 'whats_new_closed', correlate: 'none' }],
    platforms: BOTH,
    unobservable: [
      'which scenes were watched; a screen left by closing the tab (no close event); news not shown because the page was never free'
    ],
    producerStatus: 'emitted',
    source: 'events',
    note: 'whats_new_shown once per opening (source_kind = update when it opened by itself, menu or window). whats_new_tried when «Try it» leads to a feature (feature_identifier = the news id, a closed list in the code), always followed by whats_new_closed (duration_ms = the time the screen stood).'
  },
  {
    id: 'team.explorer.actions',
    tool: 'team',
    title: 'Team · explorer · action chosen',
    stages: ['choose'],
    stageEvents: { choose: ['team_material_action'] },
    start: [{ event: 'team_material_action', correlate: 'none' }],
    terminal: [{ event: 'team_material_action', correlate: 'none' }],
    platforms: BOTH,
    unobservable: [
      'file names, paths and ids',
      "whether the chosen action then succeeded (the feature's own events say that)",
      "the file preview window, the launch button on a file's pane, dropping files from the computer and the toolbar's own buttons"
    ],
    producerStatus: 'emitted',
    source: 'events',
    note: '090: one team_material_action per choice of an action over a file or folder. action_identifier = which action (registry id, or new_folder/upload_files/upload_folder/paste/select_all/move_drag/upload_drop/upload_original/upload_trim), screen_identifier = which surface (row_menu/context_menu/inline/selection_bar/selection_menu/detail_pane/keyboard/drag/background_menu/search_result/task_attachment/updater_row/toolbar/preview), input_method = how many things (1, 2_5, 6_20, 21_plus), source_kind = r2|drive, outcome=blocked when the press only opened the explanation of a lock. Counts usage; it does not prove the action worked. Read with `npm run analytics -- actions`.'
  },
  ...(['create', 'list', 'read', 'update', 'editor_refresh', 'editor_preserve_draft'] as const).map(
    action => ({
      id: `team.tasks.${action}`,
      tool: 'team' as const,
      title: `Task ${action}`,
      stages: ['requested', 'accepted', 'terminal'],
      stageEvents: {
        requested: ['operation_started' as const],
        accepted: ['operation_stage_completed' as const],
        terminal: [
          'operation_completed' as const,
          'operation_failed' as const,
          'operation_cancelled' as const
        ]
      },
      start: [
        {
          event: 'operation_started' as const,
          correlate: 'attempt_id' as const,
          flowStep: `task_${action}` as const
        }
      ],
      terminal: [
        {
          event: 'operation_completed' as const,
          correlate: 'attempt_id' as const,
          flowStep: `task_${action}` as const
        },
        {
          event: 'operation_failed' as const,
          correlate: 'attempt_id' as const,
          flowStep: `task_${action}` as const
        },
        {
          event: 'operation_cancelled' as const,
          correlate: 'attempt_id' as const,
          flowStep: `task_${action}` as const
        }
      ],
      error: {
        event: 'error_occurred' as const,
        correlate: 'attempt_id' as const,
        flowStep: `task_${action}` as const
      },
      platforms: BOTH,
      producerStatus: 'emitted' as const,
      source: 'events' as const,
      unobservable: [
        'No title, description, attachment, assignee identity, account tag or task content is collected.',
        'RPC completion proves a validated server response, not a visible board, editor or another user’s delivery.',
        'Editor refresh completion follows a committed render in a visible document; it is not proof of user attention or pixels. Implicit preserve-draft retains local fields and their original conflict version. Explicit Keep mine selects the reviewed version and still rejects any further change; Take their version applies the newest confirmed snapshot for the same task.',
        'Missing terminal after browser interruption remains unknown. An absent refresh cannot prove no server update; inspect the protected current task and version before retrying.',
        'A list response covers its server page, not visibility of each row. In-memory reply correlation can be lost across transformed objects or reload; only observed flow links may be joined.'
      ],
      note: '036 T106: separate attempts for API create/list/read/update, clean editor refresh and local-draft preservation. Opaque flow/attempt IDs only. Task-object UUID may correlate later edits and refreshes without content. Closed failures map to authority and UI sources; raw exception messages are never recorded. Historical task events remain unsupported and cannot be reconstructed.'
    })
  ),
  {
    id: 'team.accounts_finance',
    tool: 'team',
    title: 'Team · accounts and finance metadata',
    stages: ['view', 'edit'],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    unobservable: [
      'Full aggregate proof requires all accounts sub-capabilities and separate visible evidence; old builds and missing browser evidence stay unknown. Closed parent history can outlive deleted legacy identities; v2 RPC/parser regressions retain that evidence without inventing current entities. Unknown live references still reject the snapshot. Short-viewport geometry remains UI evidence, not remote telemetry.'
    ],
    producerStatus: 'pending_producer',
    source: 'events'
  },
  {
    id: 'team.onboarding',
    tool: 'team',
    title: 'Team · create a space (SC-001 onboarding)',
    stages: ['start', 'terminal'],
    stageEvents: {
      start: ['team_onboarding_started'],
      terminal: ['team_onboarding_completed']
    },
    start: [{ event: 'team_onboarding_started', correlate: 'flow_id' }],
    terminal: [{ event: 'team_onboarding_completed', correlate: 'flow_id' }],
    platforms: BOTH,
    unobservable: [],
    producerStatus: 'emitted',
    source: 'events'
  },
  {
    id: 'team.session',
    tool: 'team',
    title: 'Team · authenticated workspace session',
    stages: ['session'],
    stageEvents: { session: ['team_workspace_session'] },
    start: [{ event: 'team_workspace_session', correlate: 'none' }],
    terminal: [{ event: 'team_workspace_session', correlate: 'none' }],
    platforms: BOTH,
    unobservable: [],
    producerStatus: 'emitted',
    source: 'events'
  },

  /* --------------------------------------------------------------------- *
   * Browser ↔ Agent link (032), updates, onboarding
   * --------------------------------------------------------------------- */
  {
    id: 'link.check',
    tool: 'link',
    title: 'Link · check the Agent',
    stages: ['start', 'terminal'],
    stageEvents: {
      start: ['link_check_started'],
      terminal: ['link_check_completed']
    },
    start: [{ event: 'link_check_started', correlate: 'flow_id' }],
    terminal: [{ event: 'link_check_completed', correlate: 'flow_id' }],
    platforms: BOTH,
    unobservable: ['browser private-network policy decisions'],
    producerStatus: 'emitted',
    source: 'events',
    sinceWebBuild: LINK_SINCE_WEB_BUILD
  },
  {
    id: 'link.lost',
    tool: 'link',
    title: 'Link · lost and recovered',
    stages: ['lost', 'reconnect_clicked', 'recovered'],
    stageEvents: {
      lost: ['link_lost'],
      reconnect_clicked: ['reconnect_clicked'],
      recovered: ['link_recovered']
    },
    start: [{ event: 'link_lost', correlate: 'flow_id' }],
    terminal: [{ event: 'link_recovered', correlate: 'flow_id' }],
    error: { event: 'link_inconsistency', correlate: 'flow_id' },
    platforms: BOTH,
    unobservable: ['why the OS dropped the socket'],
    producerStatus: 'emitted',
    source: 'events',
    sinceWebBuild: LINK_SINCE_WEB_BUILD,
    note: 'API calls and subresource ticket requests share api/request-failures.ts. Current ticket 401/403 and transport failures reach the existing AgentProvider inconsistency/loss/recheck flow; stale replies from a replaced origin/session are discarded without blaming the new link. subresource-tickets, subresource-request-failures, subresource-repair, link-owner and analytics-connection-command regressions cover the producer, observer, recovery owner and read-only diagnosis. Legacy clients can emit link events without the ticket producer, so absent ticket failures are not proof of zero failures. Other HTTP/protocol failures remain unknown from these link events. A confirmed ticket or repaired URL is not image/media visibility; native display/output evidence is still needed.'
  },
  {
    id: 'link.blocked',
    tool: 'link',
    title: 'Link · blocked by the browser',
    stages: ['detected'],
    stageEvents: { detected: ['blocked_by_browser_detected'] },
    start: [{ event: 'blocked_by_browser_detected', correlate: 'none' }],
    terminal: [{ event: 'blocked_by_browser_detected', correlate: 'none' }],
    platforms: BOTH,
    unobservable: [],
    producerStatus: 'emitted',
    source: 'events',
    sinceWebBuild: LINK_SINCE_WEB_BUILD
  },
  {
    id: 'link.pairing',
    tool: 'link',
    title: 'Link · pairing (legacy names)',
    stages: ['start', 'terminal'],
    stageEvents: {
      start: ['pairing_started'],
      terminal: ['pairing_completed', 'pairing_failed']
    },
    start: [{ event: 'pairing_started', correlate: 'flow_id' }],
    terminal: [
      { event: 'pairing_completed', correlate: 'flow_id' },
      { event: 'pairing_failed', correlate: 'flow_id' }
    ],
    platforms: BOTH,
    unobservable: [],
    producerStatus: 'unsupported_by_producer',
    source: 'events',
    note: 'Pairing is observed through link_check_* with pairing_method since 032; the pairing_* names have no producer.'
  },
  {
    id: 'agent.session',
    tool: 'link',
    title: 'Agent · connected / disconnected',
    stages: ['connected', 'disconnected'],
    stageEvents: {
      connected: ['agent_connected'],
      disconnected: ['agent_disconnected']
    },
    start: [{ event: 'agent_connected', correlate: 'none' }],
    terminal: [{ event: 'agent_disconnected', correlate: 'none' }],
    platforms: BOTH,
    unobservable: [],
    producerStatus: 'emitted',
    source: 'events'
  },
  {
    id: 'update.run',
    tool: 'update',
    title: 'Update · discover, start, complete',
    stages: [
      'available',
      'prompt',
      'start',
      'download',
      'drain',
      'restart',
      'terminal',
      'dismissed'
    ],
    stageEvents: {
      available: ['update_available', 'agent_update_required'],
      prompt: ['update_prompt_shown'],
      start: ['update_started'],
      download: ['update_download_completed', 'update_verification_failed'],
      drain: ['update_deferred_busy', 'update_draining_started'],
      restart: ['update_restart_started'],
      terminal: ['update_completed', 'update_failed'],
      dismissed: ['update_dismissed']
    },
    start: [{ event: 'update_started', correlate: 'none' }],
    terminal: [
      { event: 'update_completed', correlate: 'none', producerStatus: 'unsupported_by_producer' },
      { event: 'update_failed', correlate: 'none', producerStatus: 'unsupported_by_producer' }
    ],
    platforms: BOTH,
    unobservable: [
      'agent-side download, verification, drain and restart (the browser loses the Agent while it restarts)'
    ],
    producerStatus: 'emitted',
    source: 'events',
    note: 'The browser emits available/prompt/started/dismissed; every stage after update_started has no producer. A later agent_connected with a newer local_app_version is the only evidence of completion.'
  },
  {
    id: 'update.native_app',
    tool: 'update',
    title: 'macOS native update · durable receipts',
    stages: [
      'offered',
      'prepared',
      'consented',
      'draining',
      'drained',
      'install_committed',
      'replacement_started',
      'replacement_committed',
      'relaunch_requested',
      'target_started',
      'native_ready',
      'ui_visible'
    ],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: ['macos'],
    unobservable: [
      'Offline native receipts are bounded and require later browser journal forwarding; missing/late/retained-away stages stay unknown.',
      'Physical hardware, OS authorization content and SDK internals are not collected.'
    ],
    producerStatus: 'emitted',
    source: 'authoritative_table',
    note: 'updates.native_app_updates and inspect/investigate read update/native_update_stage journal projections. Native-ready and UI-visible are distinct. Implementation is awaiting packaged fault, workload and producer-to-CLI qualification; this inventory does not claim acceptance.'
  },
  {
    id: 'update.web_release',
    tool: 'update',
    title: 'Web-only release · local operator evidence',
    stages: [
      'eligibility',
      'verification',
      'db-rehearsal',
      'db-apply',
      'publication',
      'readback',
      'recovery'
    ],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    unobservable: [
      'operator release stages have no central event producer; inspect release:web -- --report and unresolved web/DB publication records'
    ],
    producerStatus: 'unsupported_by_producer',
    source: 'events',
    note: 'Local web-only report correlates runId, sourceSha, independent webBuildId, bundle digest, stages and bounded error. Optional DB evidence adds plan/rehearsal digests, before/after history/catalog digests and prepared/applied/aborted/unknown state; unresolved writes block publication and require read-only reconciliation. No SQL, credentials or row content is reported. Browser events retain web_build_id independently of unchanged local_app_version. Missing operator events are unknown, never zero; exact live bytes, candidate runtime receipt and pinned DB evidence are fallback evidence.'
  },
  {
    id: 'update.agent_stages',
    tool: 'update',
    title: 'Update · agent-side stages (no producer)',
    stages: ['download', 'verify', 'defer', 'drain', 'restart'],
    stageEvents: {
      download: ['update_download_completed'],
      verify: ['update_verification_failed'],
      defer: ['update_deferred_busy'],
      drain: ['update_draining_started'],
      restart: ['update_restart_started']
    },
    start: [],
    terminal: [],
    platforms: BOTH,
    unobservable: ['everything: the Agent has no analytics client'],
    producerStatus: 'unsupported_by_producer',
    source: 'events'
  },
  {
    id: 'onboarding.local_app',
    tool: 'onboarding',
    title: 'Onboarding · install the local app',
    stages: ['prompt', 'download_clicked', 'blocked', 'install_detected', 'launch'],
    stageEvents: {
      prompt: ['setup_prompt_shown'],
      download_clicked: ['install_download_clicked'],
      blocked: ['blocked_action_attempted'],
      install_detected: ['install_detected'],
      launch: ['local_app_launch_clicked']
    },
    start: [{ event: 'setup_prompt_shown', correlate: 'none' }],
    terminal: [
      { event: 'install_detected', correlate: 'none', producerStatus: 'unsupported_by_producer' },
      {
        event: 'local_app_launch_clicked',
        correlate: 'none',
        producerStatus: 'unsupported_by_producer'
      }
    ],
    platforms: BOTH,
    unobservable: ['the installer running outside the browser'],
    producerStatus: 'emitted',
    source: 'events',
    note: 'The prompt and the download click are emitted; detection of the installed app is proven only by a later agent_connected.'
  },
  {
    id: 'onboarding.legacy',
    tool: 'onboarding',
    title: 'Onboarding · legacy funnel names (no producer)',
    stages: ['check', 'start', 'step', 'skip', 'complete'],
    stageEvents: {
      check: ['local_app_check_started', 'local_app_check_completed'],
      start: ['onboarding_started'],
      step: ['onboarding_step_completed'],
      skip: ['onboarding_skipped'],
      complete: ['onboarding_completed']
    },
    start: [{ event: 'onboarding_started', correlate: 'none' }],
    terminal: [
      { event: 'onboarding_completed', correlate: 'none', producerStatus: 'emitted' },
      { event: 'onboarding_skipped', correlate: 'none' }
    ],
    platforms: BOTH,
    unobservable: [],
    producerStatus: 'unsupported_by_producer',
    source: 'events',
    note: 'Only onboarding_completed is emitted (AuthContext, after sign-up); the rest are names without a producer.'
  },
  {
    id: 'account.session_logout',
    tool: 'onboarding',
    title: 'Account · coordinated SDK logout',
    stages: ['requested', 'lane_acquired', 'terminal'],
    stageEvents: {
      requested: ['operation_started'],
      lane_acquired: ['operation_stage_started'],
      terminal: ['operation_completed', 'operation_failed', 'operation_cancelled']
    },
    start: [
      { event: 'operation_started', correlate: 'attempt_id', flowStep: 'auth_session_sdk_logout' }
    ],
    terminal: [
      {
        event: 'operation_completed',
        correlate: 'attempt_id',
        flowStep: 'auth_session_sdk_logout'
      },
      { event: 'operation_failed', correlate: 'attempt_id', flowStep: 'auth_session_sdk_logout' },
      { event: 'operation_cancelled', correlate: 'attempt_id', flowStep: 'auth_session_sdk_logout' }
    ],
    platforms: BOTH,
    source: 'events',
    producerStatus: 'emitted',
    unobservable: [
      'Anonymous or already-lost sessions cannot emit actor-attributed diagnostics. Never inherit the current replacement actor.',
      'SDK signout can clear analytics identity before acquisition or terminal delivery; missing evidence remains unknown, including a still-running SDK request.',
      'A completed SDK boundary does not prove browser UI settlement, committed recovery retirement or native protected-key cleanup.',
      'Older tabs not participating in the session lane and physical-browser ordering require separate compatibility acceptance.'
    ],
    note: 'One attempt joins requested, lane acquisition and the SDK outcome using the same actor. Only closed failure codes are collected. Superseded means the old logout was abandoned. Acquisition waits expire after10seconds; an acquired SDK operation is never released early by that timer. Missing terminal remains a coverage gap, never a fabricated success. Interactive session writers persist one opaque pending intent before SDK work and retire it on completion inside the exclusive lane. Token-rejection retry refuses pending or changed intents and cancellation, including a completion-storage failure that leaves the pending marker. No session or credential is persisted in this marker. PostgREST replay pins the refreshed credential before asynchronous SDK session acquisition; native HTTP retry must explicitly use the supplied token. A retry response observed after ownership changes is withheld. These local retry refusals preserve the original API failure; they do not fabricate a new operation terminal. Real typed producer, session ownership and read-only command regressions are separate from automatic beta collection.'
  },
  {
    id: 'account.profile_refresh',
    tool: 'onboarding',
    title: 'Account · profile refresh',
    stages: ['requested', 'terminal'],
    stageEvents: {
      requested: ['operation_started'],
      terminal: ['operation_completed', 'operation_failed', 'operation_cancelled']
    },
    start: [
      { event: 'operation_started', correlate: 'attempt_id', flowStep: 'auth_profile_refresh' }
    ],
    terminal: [
      { event: 'operation_completed', correlate: 'attempt_id', flowStep: 'auth_profile_refresh' },
      { event: 'operation_failed', correlate: 'attempt_id', flowStep: 'auth_profile_refresh' },
      { event: 'operation_cancelled', correlate: 'attempt_id', flowStep: 'auth_profile_refresh' }
    ],
    platforms: BOTH,
    source: 'events',
    producerStatus: 'emitted',
    unobservable: [
      'A terminal proves profile state publication or a closed read/write failure, not browser paint or delivery to every sibling tab.',
      'Closed, frozen, offline or storage-restricted tabs may not observe an invalidation until activation; no active-tab inventory is collected.',
      'Identity replacement suppresses late old-actor diagnostics. Missing terminal or delivery stays unknown rather than borrowing another actor outcome.'
    ],
    note: 'Opaque project-scoped invalidation triggers an authenticated read of the recipient own profile. Reads are bounded to10seconds, coalesced and retried on activation; late responses are fenced by identity/load/write revisions. No profile values, names, emails or credentials are collected. Update attempts and recipient refresh attempts are separate: there is no claim of end-to-end message acknowledgement.'
  },
  {
    id: 'account.profile_update',
    tool: 'onboarding',
    title: 'Account · profile update',
    stages: ['requested', 'terminal'],
    stageEvents: {
      requested: ['operation_started'],
      terminal: ['operation_completed', 'operation_failed', 'operation_cancelled']
    },
    start: [
      { event: 'operation_started', correlate: 'attempt_id', flowStep: 'auth_profile_update' }
    ],
    terminal: [
      { event: 'operation_completed', correlate: 'attempt_id', flowStep: 'auth_profile_update' },
      { event: 'operation_failed', correlate: 'attempt_id', flowStep: 'auth_profile_update' },
      { event: 'operation_cancelled', correlate: 'attempt_id', flowStep: 'auth_profile_update' }
    ],
    platforms: BOTH,
    source: 'events',
    producerStatus: 'emitted',
    unobservable: [
      'A terminal proves profile state publication or a closed read/write failure, not browser paint or delivery to every sibling tab.',
      'Closed, frozen, offline or storage-restricted tabs may not observe an invalidation until activation; no active-tab inventory is collected.',
      'Identity replacement suppresses late old-actor diagnostics. Missing terminal or delivery stays unknown rather than borrowing another actor outcome.'
    ],
    note: 'Opaque project-scoped invalidation triggers an authenticated read of the recipient own profile. Reads are bounded to10seconds, coalesced and retried on activation; late responses are fenced by identity/load/write revisions. No profile values, names, emails or credentials are collected. Update attempts and recipient refresh attempts are separate: there is no claim of end-to-end message acknowledgement.'
  },
  {
    id: 'account.auth',
    tool: 'onboarding',
    title: 'Account · sign in / sign out',
    stages: ['signed_in', 'signed_out'],
    stageEvents: { signed_in: ['user_signed_in'], signed_out: ['user_signed_out'] },
    start: [{ event: 'user_signed_in', correlate: 'none' }],
    terminal: [{ event: 'user_signed_out', correlate: 'none' }],
    platforms: BOTH,
    unobservable: [],
    producerStatus: 'emitted',
    source: 'events'
  },
  {
    id: 'home.discovery',
    tool: 'onboarding',
    title: 'Home · tool tiles seen and opened',
    stages: ['home', 'impression', 'click', 'open'],
    stageEvents: {
      home: ['home_viewed'],
      impression: ['tool_impression'],
      click: ['tool_open_clicked', 'tool_blocked_incompatible'],
      open: ['tool_opened']
    },
    start: [{ event: 'tool_open_clicked', correlate: 'none' }],
    terminal: [{ event: 'tool_opened', correlate: 'none' }],
    platforms: BOTH,
    unobservable: [],
    producerStatus: 'emitted',
    source: 'events'
  },
  {
    id: 'features.discovery',
    tool: 'onboarding',
    title: 'Features · seen, enabled, helped',
    stages: ['impression', 'interaction'],
    stageEvents: {
      impression: ['feature_impression'],
      interaction: ['feature_enabled', 'setting_changed', 'feature_help_opened', 'feature_disabled']
    },
    start: [{ event: 'feature_impression', correlate: 'none' }],
    terminal: [
      { event: 'feature_enabled', correlate: 'none' },
      { event: 'setting_changed', correlate: 'none' },
      // 093: emitted by the referral rules window (`feature_identifier` = referral-rules).
      { event: 'feature_help_opened', correlate: 'none' },
      { event: 'feature_disabled', correlate: 'none', producerStatus: 'unsupported_by_producer' }
    ],
    platforms: BOTH,
    unobservable: [],
    producerStatus: 'emitted',
    source: 'events'
  },
  {
    id: 'ui.blocked',
    tool: 'onboarding',
    title: 'UI · blocked actions and validation',
    stages: ['blocked', 'validation'],
    stageEvents: {
      blocked: ['blocked_action_attempted'],
      validation: ['validation_message_shown']
    },
    start: [{ event: 'blocked_action_attempted', correlate: 'none' }],
    terminal: [
      {
        event: 'validation_message_shown',
        correlate: 'none',
        producerStatus: 'unsupported_by_producer'
      }
    ],
    platforms: BOTH,
    unobservable: [],
    producerStatus: 'emitted',
    source: 'events'
  },
  {
    id: 'support.diagnostics',
    tool: 'analytics',
    title: 'Support · diagnostics bundle copied',
    stages: ['opened', 'copied'],
    stageEvents: { opened: ['support_opened'], copied: ['diagnostics_copied'] },
    start: [{ event: 'support_opened', correlate: 'none' }],
    terminal: [{ event: 'diagnostics_copied', correlate: 'none' }],
    platforms: BOTH,
    unobservable: ['the bundle text itself'],
    producerStatus: 'emitted',
    source: 'events'
  },
  {
    id: 'team.recovery_retirement_ack',
    tool: 'team',
    title: 'Browser recovery retirement acknowledgement',
    stages: ['requested', 'terminal'],
    stageEvents: {
      requested: ['operation_started'],
      terminal: ['operation_completed', 'operation_failed']
    },
    start: [
      { event: 'operation_started', correlate: 'attempt_id', flowStep: 'recovery_retirement_ack' }
    ],
    terminal: [
      {
        event: 'operation_completed',
        correlate: 'attempt_id',
        flowStep: 'recovery_retirement_ack'
      },
      { event: 'operation_failed', correlate: 'attempt_id', flowStep: 'recovery_retirement_ack' }
    ],
    platforms: BOTH,
    producerStatus: 'emitted',
    source: 'events',
    unobservable: [
      'Missing browser session or delivery can prevent these events reaching the collector. Missing evidence never proves server revocation.',
      'An acknowledgement failure can follow a committed server action; protected-key cleanup requires separate native evidence.'
    ],
    note: 'The exact attempt is also the observed server-RPC key. Closed acknowledgement categories carry no credentials or provider text. Old-actor callbacks are dropped when the current analytics actor differs. Server receipts remain authoritative, and generic event coverage here proves browser acknowledgement observability only.'
  },
  {
    id: 'team.recovery_retirement',
    tool: 'team',
    title: 'Team · native recovery retirement',
    stages: [...RECOVERY_RETIREMENT_STAGES],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    source: 'authoritative_table',
    producerStatus: 'emitted',
    unobservable: [
      'Native observations reach the server only when the browser forwards the bounded journal. Missing delivery never proves retirement.',
      'Browser server receipts and acknowledgements are diagnosed separately. Without a usable matching session, delivery may be absent; neither receipt nor acknowledgement proves native protected-key cleanup.',
      'One native instance observation is not a live status check and cannot order different boots by wall clock alone.'
    ],
    note: 'The worker emits only a closed phase and opaque delegation ID, after durable local preparation or acknowledgement commits. investigate distinguishes pending server, confirmed server with unfinished protected-key cleanup and observed local completion. audit reads matching journal groups by per-instance sequence, not unrelated sync jobs. Browser server outcome can be proven by the separate committed receipt; native cleanup and original-actor attribution still require their own evidence and keep this capability partial.'
  },
  {
    id: 'team.tariff_recovery',
    tool: 'team',
    title: 'Team · tariff pause and recovery',
    stages: ['registered', 'queued', 'claimed', 'started', 'terminal', 'delivered'],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    source: 'authoritative_table',
    producerStatus: 'emitted',
    unobservable: [
      'A queued schedule is not a worker start.',
      'A server terminal without a correlated output observation has unknown user delivery.',
      'Eligible terminal lifecycle histories older than 30 days can be pruned; absence is not proof of successful recovery.'
    ],
    note: 'Durable pause provenance, actor checks, original attempts and recovery items are read through analytics_workspace_recovery. inspect and investigate expose safe reasons and last proven stages; audit refuses unrelated sync rows as recovery proof. The separate immutable execution reservation is read through analytics_recovery_execution even without a tariff recovery item. A reservation forbids replay but proves neither native start nor delivery. The reader bounds and scopes reservations by actor, team or operation and excludes future reservations at as-of; an older database leaves an explicit projection gap. Lifecycle cleanup retains unresolved dependencies and at least 30 days of terminal history; each retention class and lifecycle-root deletion is bounded to 100 candidates per sweep, with locked candidates skipped. Cascaded descendant counts and overall dispatch time are not a fixed bound. Current complete acceptance and LOAD resource measurements remain required.'
  },
  {
    id: 'team.tariff',
    tool: 'team',
    title: 'Team · space tariff (showcase → contact → granted)',
    stages: ['showcase', 'contact', 'granted'],
    stageEvents: {
      showcase: ['space_showcase_viewed'],
      contact: ['space_contact_clicked'],
      granted: ['space_tariff_granted']
    },
    start: [{ event: 'space_showcase_viewed', correlate: 'none' }],
    terminal: [{ event: 'space_tariff_granted', correlate: 'none' }],
    platforms: BOTH,
    unobservable: [
      'unsent plan selection; external message sending, delivery and conversation (Telegram, mail)',
      'payment by hand (a transfer agreed with the administrator); payments inside the product are team.billing',
      'Google project allowlist/quota are external; OAuth operation_started and callback terminal use opaque tab-scoped identifiers (overlapping same-tab redirects remain best-effort), while absent callback, consent cancellation and local pending-command delivery remain unknown. investigate.commercial_access reads privacy-safe committed approval states, migration over-capacity observations and tariff operation receipts; these prove server commit, not payment, current seats, browser acknowledgement or successful Google consent. Private email and principal details are never exposed by this projection.',
      'first-period bonus edits before grant and the separate bonus amount; the saved grant journal records the authoritative endsOn, not a bonus breakdown',
      'Tariff recovery is incomplete: recurring schedules restore server-side, but a restored interval does not prove first worker start, output or browser delivery. One-off checkpoints, background agent delegation and correlated recovery diagnosis remain unverified (034 T033–T038 / 036).'
    ],
    producerStatus: 'emitted',
    source: 'events',
    note: 'Before the workspace announcement, the public entry emits screen_viewed with screen_identifier=space_coming_soon instead of space_showcase_viewed; no contact or grant is expected from that screen. Missing screen delivery remains unknown. The grant is emitted by the administrator’s browser, not the owner’s; the authoritative record is space_tariffs / space_tariff_events. Local acceptance mail capture reports its own claim, capture and database-commit result. A skipped notice and a matching redacted local artifact prove neither provider delivery nor user receipt; an unconfirmed commit and absent artifact remain explicit. This tooling evidence is separate from production mail diagnostics.'
  },
  {
    id: 'team.billing_screens',
    tool: 'team',
    title: 'Team · screens of paying (space, plans, order, invoice)',
    stages: ['viewed'],
    stageEvents: { viewed: ['billing_screen_viewed'] },
    start: [{ event: 'billing_screen_viewed', correlate: 'none' }],
    terminal: [{ event: 'billing_screen_viewed', correlate: 'none' }],
    platforms: BOTH,
    unobservable: [
      'the plan, people and storage a person was looking at; an order says it once made'
    ],
    producerStatus: 'emitted',
    source: 'events',
    note: '099: screen_identifier = home (what a space has; the plans, when it has none) | plans | order | invoice, one per arrival. While paying is open the showcase leads here instead of to the administrator, so a missing space_contact_clicked after space_showcase_viewed is expected. Whether money moved is team.billing.'
  },
  {
    id: 'team.billing',
    tool: 'team',
    title: 'Team · payment (invoice → page → money → plan)',
    stages: ['invoice', 'page', 'money', 'granted', 'returned'],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    source: 'authoritative_table',
    producerStatus: 'emitted',
    unobservable: [
      'What happens on the provider’s page: opening it, a refused card or wallet, leaving it. Only the provider’s own events are known.',
      'A webhook with a wrong signature and an event the database could not record: the edge function log only (BILLING_WEBHOOK_REFUSED, BILLING_EVENT_NOT_RECORDED).',
      'What was chosen on the way to an invoice that was never made: only the screens are known (team.billing_screens).'
    ],
    note: '099, switched off (private.billing_settings.enabled = false), so no rows is the expected answer until it is opened. Every step is a row the database wrote in the transaction that moved the money: `billing --json` for the sums, attention and events without an invoice, `billing <invoice-id> --json` for one story. Views public.analytics_billing_invoices and analytics_billing_journal carry no person, space, page address, provider reference or payment id. An absent view is unknown, not zero. 101: a head on the trial of the «Team» plan pays with a press; those invoices carry `trial`, are counted apart in data.trial and are in no sum of money. The team of spaces such a plan carries: `space-storage <space> --json` → data.crew (`stays`: a plan with no last day; `waits`: places whose link nobody has answered). An invitation into a team: screen_viewed with screen_identifier=crew_place says what the link showed (sign-in, app-browser, ask, other-account, closed, unread), setting_changed with setting_name=crew_invitation that the server kept the answer (in, waits, declined), blocked_action_attempted with crew_join or crew_decline why it did not. The record of joining is the space in data.crew; a link that was never opened, and a sign-in Google refused, leave nothing.'
  },
  {
    id: 'team.referral_cash',
    tool: 'team',
    title: 'Team · referral money (code → payment → share → payout)',
    stages: ['bound', 'accrued', 'requested', 'told', 'decided'],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    source: 'authoritative_table',
    producerStatus: 'emitted',
    unobservable: [
      'A code typed on the payment screen and refused, or typed and then not paid for: only wrong codes are counted, per person and for a day, and not shown here.',
      'That a payout reached the wallet: the transfer is made by hand, and the hash an administrator enters is the only trace.',
      'Why Telegram or the mail provider refused a message: the state here (sent | skipped | failed), the reason in private.referral_notices.last_error.'
    ],
    note: '099, switched off (referral_settings.cash_open = false), so zero requests is the expected answer until it is opened. `billing --json` → data.referral: totals (partners, codes, people by source, late and failed messages), requests of the period by status, and every request that waits with the state of its Telegram message and letter. telegram = skipped means the bot’s token or chat is not set; the request is in the administrator’s list all the same. Views public.analytics_referral_requests and analytics_referral_totals carry no person, address, wallet, hash or code. An absent view is unknown, not zero.'
  },
  {
    id: 'team.creative_rank_demote',
    tool: 'team',
    title: 'Team · creative rank demotion (reason → server answer)',
    stages: ['started', 'finished'],
    stageEvents: {
      started: ['creative_rank_demote_started'],
      finished: ['creative_rank_demote_finished']
    },
    start: [{ event: 'creative_rank_demote_started', correlate: 'flow_id' }],
    terminal: [{ event: 'creative_rank_demote_finished', correlate: 'flow_id' }],
    platforms: BOTH,
    unobservable: [
      'Opening the menu without choosing a reason is not recorded.',
      'A demotion whose finished event was lost is still provable from team_creative_ranks (demote_reason, demoted_at) via `analytics creative-rank <material-id>`.'
    ],
    producerStatus: 'emitted',
    source: 'events',
    sinceWebBuild: '1.5.7',
    note: 'Owner only. feature_identifier=creative-rank; action_identifier=reason (disappointed | never-launched); source_kind / input_method = league before / after; outcome success | failure | blocked with error_code applied | rank-conflict | rank-not-lower | permission-denied | failed. The flow id is also the server request key, so a retried press is one demotion. A failed page read of ranks is creative_rank_read_failed (item_count, error_code).'
  },
  {
    id: 'team.creative_rank_promote',
    tool: 'team',
    title: 'Team · creative rank raised back (press → server answer)',
    stages: ['started', 'finished'],
    stageEvents: {
      started: ['creative_rank_promote_started'],
      finished: ['creative_rank_promote_finished']
    },
    start: [{ event: 'creative_rank_promote_started', correlate: 'flow_id' }],
    terminal: [{ event: 'creative_rank_promote_finished', correlate: 'flow_id' }],
    platforms: BOTH,
    unobservable: [
      'A raise whose finished event was lost is still provable from team_creative_ranks (promoted_at, promoted_by).'
    ],
    producerStatus: 'emitted',
    source: 'events',
    sinceWebBuild: '1.5.7',
    note: 'Owner only: undoing a mistaken demotion, one league per press, never past the league the launch count earned (the server refuses with RANK_NOT_HIGHER). feature_identifier=creative-rank; action_identifier=undo; source_kind / input_method = league before / after (unranked below Wax); outcome success | failure | blocked with error_code applied | rank-conflict | rank-not-higher | permission-denied | failed. The flow id is also the server request key.'
  },
  {
    id: 'team.creative_rank_credit',
    tool: 'team',
    title: 'Team · creative launch credited (Launch success / direct catalog)',
    stages: ['credited'],
    stageEvents: {},
    start: [],
    terminal: [],
    platforms: BOTH,
    source: 'authoritative_table',
    producerStatus: 'emitted',
    unobservable: [
      'Soty does not see Facebook: a credit proves a first successful Launch generation or a created catalog, not a live ad.',
      'Browser delivery of the realtime rank invalidation (team_catalog_events kind creative_rank) is not recorded; a stale tile is fixed by the next page read.'
    ],
    note: 'Written by deferred database triggers inside the committing transaction (team_launch_generations → succeeded, team_product_catalogs insert); ledger team_creative_launch_events keyed by source, projection team_creative_ranks. `analytics creative-rank <material|launch|catalog|team id>` explains each count: credited vs paired (a Launch and the catalog it made count once), backfilled history, demotions.'
  },
  {
    id: 'analytics.delivery',
    tool: 'analytics',
    title: 'Analytics · delivery report (rejected / evicted / expired)',
    stages: ['report'],
    stageEvents: { report: ['analytics_delivery_report'] },
    start: [{ event: 'analytics_delivery_report', correlate: 'none' }],
    terminal: [{ event: 'analytics_delivery_report', correlate: 'none' }],
    platforms: BOTH,
    unobservable: ['events lost before the client could count them'],
    producerStatus: 'emitted',
    source: 'events',
    note: 'Emitted by the client queue (T005) once per session and on the next delivery after a loss.'
  },
  {
    id: 'settings.opened',
    tool: 'analytics',
    title: 'Settings opened — a space’s or my own',
    stages: ['open'],
    stageEvents: { open: ['settings_section_opened'] },
    start: [{ event: 'settings_section_opened', correlate: 'none' }],
    terminal: [{ event: 'settings_section_opened', correlate: 'none' }],
    platforms: BOTH,
    unobservable: ['which tab was looked at, and for how long; a tab change is not an opening'],
    producerStatus: 'emitted',
    source: 'events',
    note: '092: screen_identifier = space (the space settings dialog, whichever way in: the space menu, ⌘K, an address) or me (/account). One per opening.'
  },
  {
    id: 'settings.theme',
    tool: 'analytics',
    title: 'Display theme preference',
    stages: ['theme_observed'],
    stageEvents: { theme_observed: ['setting_changed'] },
    start: [{ event: 'setting_changed', correlate: 'none', flowStep: 'theme' }],
    terminal: [],
    platforms: BOTH,
    unobservable: [
      'Users on builds predating this signal and users who do not open the app during the period have no observed preference.',
      'Only the latest received signal in a period is counted; an absent signal is unknown.',
      'Since 092 the signal is sent once per person and browser while the theme stays the same (and on every change): a person whose theme was reported before the period and never changed has no signal in it.'
    ],
    producerStatus: 'emitted',
    source: 'events',
    note: "Isolated by flow_step='theme' and setting_name='theme'; setting_value is light or dark. The `themes` command groups users by their latest signal in the period."
  },
  {
    // 058 — one event per route change. The attempt opens at the request and
    // ends settled (content ready, then two seconds of layout watched),
    // superseded, cancelled or with a chunk that did not load.
    id: 'navigation.route',
    tool: 'navigation',
    title: 'Navigation · move between screens smoothly',
    stages: ['terminal'],
    stageEvents: {
      terminal: ['navigation_attempt_finished']
    },
    start: [{ event: 'navigation_attempt_finished', correlate: 'flow_id' }],
    terminal: [{ event: 'navigation_attempt_finished', correlate: 'flow_id' }],
    platforms: BOTH,
    unobservable: [
      'a single flashed frame inside the compositor (the frame-by-frame smoke test is the evidence)',
      'attempts in a tab closed before its queue was sent (read as unknown, not as failure)',
      'public pages before sign-in (analytics needs an account)',
      'ordinary attempts outside the 10% sample (anomalies are always sent)'
    ],
    producerStatus: 'emitted',
    source: 'events',
    note: 'Sampled: every attempt with a skeleton, a skipped or degraded motion, a non-settled final, layout shift above 0.05 or a long frame; 10% of the rest; at most 60 per analytics session.'
  }
];

/* -------------------------------------------------------------------------
 * Helpers used by the queries, `audit` and `inspect`.
 * ---------------------------------------------------------------------- */

export function signalStatus(capability: Capability, signal: CapabilitySignal): ProducerStatus {
  return signal.producerStatus ?? capability.producerStatus;
}

export function capabilitySignals(capability: Capability): CapabilitySignal[] {
  const list: CapabilitySignal[] = [...capability.start, ...capability.terminal];
  if (capability.readiness) list.push(capability.readiness);
  if (capability.error) list.push(capability.error);
  return list;
}

const STATUS_RANK: Record<ProducerStatus, number> = {
  emitted: 2,
  pending_producer: 1,
  unsupported_by_producer: 0
};

/**
 * Every event the registry knows with one producer status. A signal takes the
 * strongest status any capability gives it (an `error_occurred` emitted by one
 * tool is emitted). An event that is only stage evidence takes the weakest
 * status of the capabilities listing it, so an agent-side update stage shared
 * by `update.run` (emitted) and `update.agent_stages` (unsupported) stays
 * unsupported.
 */
export function registryEventStatuses(): Map<string, ProducerStatus> {
  const signals = new Map<string, ProducerStatus>();
  const stagesOnly = new Map<string, ProducerStatus>();
  for (const capability of COVERAGE_REGISTRY) {
    for (const signal of capabilitySignals(capability)) {
      const status = signalStatus(capability, signal);
      const current = signals.get(signal.event);
      if (!current || STATUS_RANK[status] > STATUS_RANK[current]) signals.set(signal.event, status);
    }
    for (const events of Object.values(capability.stageEvents)) {
      for (const event of events ?? []) {
        const current = stagesOnly.get(event);
        if (!current || STATUS_RANK[capability.producerStatus] < STATUS_RANK[current]) {
          stagesOnly.set(event, capability.producerStatus);
        }
      }
    }
  }
  const out = new Map<string, ProducerStatus>(signals);
  for (const [event, status] of stagesOnly) if (!out.has(event)) out.set(event, status);
  return out;
}

export function producerStatusOf(event: string): ProducerStatus | null {
  return registryEventStatuses().get(event) ?? null;
}

export function isEmitted(event: string): boolean {
  return producerStatusOf(event) === 'emitted';
}

/** Keep only the events a producer emits today — what SQL may compute from. */
export function emittedOnly<T extends string>(events: readonly T[]): T[] {
  return events.filter(event => isEmitted(event));
}

/** The complement: events the CLI must report as `unsupported_by_producer`. */
export function notEmitted<T extends string>(events: readonly T[]): T[] {
  return events.filter(event => !isEmitted(event));
}

export function capabilityById(id: string): Capability | undefined {
  return COVERAGE_REGISTRY.find(capability => capability.id === id);
}

/** Every event name the registry mentions anywhere (signals and stage evidence). */
export function registryEventNames(): string[] {
  return [...registryEventStatuses().keys()].sort();
}
