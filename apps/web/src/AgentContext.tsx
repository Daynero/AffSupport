import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useMemo
} from 'react';
import {
  DEFAULT_CRF,
  DEFAULT_VIDEO_BITRATE_KBPS,
  defaultImageEmbeddingSettings,
  isNewerSnapshot,
  toolContractCompatible,
  type AgentEntitlementStatus,
  type AgentEvent,
  type QueueState,
  type ToolContracts,
  type SotyToolId
} from '@video-compressor/shared';
import {
  agentInstallAwaitingPairing,
  agentKnown,
  agentProvenAlive,
  agentUrl,
  markAgentSeen,
  claimAutomaticPairing,
  connect,
  onRequestFailure,
  toolEventUrl,
  onPairingToken,
  pairWithAgent,
  releaseAutomaticPairing,
  type RequestFailureKind
} from './api/client';
import { reportAgentLinked } from './api/agent-link';
import { ensureAgentEntitlement } from './api/entitlement';
import { flushAgentRetirements } from './api/entitlement-retirement';
import {
  handshakeForToken,
  hasPendingPairingToken,
  pairingToken,
  storePairingToken,
  verifyPairingToken
} from './api/pairing-token';
import { DEFAULT_HEARTBEAT_MS, streamClient } from './api/stream-client';
import { useAgentEventStream } from './api/useAgentEventStream';
import { failureState, type ConnectionState, type LinkReason, versionState } from './connection';
import { analytics } from './analytics/service';
import {
  createLinkCheckReporter,
  type LinkCheckReport,
  trackBlockedByBrowser,
  trackLinkInconsistency,
  trackLinkLost,
  trackLinkRecovered,
  trackPairing,
  trackReconnectClicked,
  type LinkReasonProp,
  type LinkStage,
  type LinkTrigger,
  type ReconnectSurface
} from './analytics/link';
import { servedByAgent } from './lib/config';
import { platformFromAgentCapabilities } from './lib/platform';
import {
  installedReleaseStatus,
  loadStableReleaseManifest,
  type ReleaseManifestState
} from './release-manifest';
import { reconcileQueue } from './api/reconcile-queue';
import { createLinkLoss, LINK_DOUBT_RETRY_MS } from './lib/link-loss';

const emptyState: QueueState = {
  jobs: [],
  running: false,
  tools: { ffmpeg: false, ffprobe: false },
  settings: {
    mode: 'optimal',
    outputMode: 'next-to-originals',
    outputFolder: null,
    outputSuffix: null,
    stripMetadata: true,
    frameRate: null,
    resolutionLimit: null,
    rateControl: 'crf',
    crf: DEFAULT_CRF,
    videoBitrateKbps: DEFAULT_VIDEO_BITRATE_KBPS,
    imageEmbedding: defaultImageEmbeddingSettings()
  },
  batch: null,
  warning: null
};

/**
 * Whether a tool can be used right now, and if not, which of the reasons it is (032 FR-013).
 *
 * The booleans this replaces were false for two very different situations — an agent that
 * is not there and an agent that is too old for the job — and every surface that read one
 * had to guess which sentence to show. Most guessed "update".
 */
export type Availability = 'ready' | 'disconnected' | 'too_old' | 'blocked' | 'account';

/** One connection attempt, from trigger to outcome. */
export interface LinkAttempt {
  id: string;
  startedAt: number;
  trigger: LinkTrigger;
  stage: LinkStage;
  /** A manual "Reconnect" pressed while this attempt was already running. */
  joined: boolean;
}

/** The last agent this page talked to, kept across a loss so screens can say "last seen". */
export interface LastKnownAgent {
  version: string | null;
  buildId: string | null;
  instanceId: string | null;
  channel: string | null;
  capabilities: string[];
  toolContracts: ToolContracts;
  seenAt: number;
}

export interface AgentContextValue {
  connection: ConnectionState;
  /** Why the connection is not simply `connected`; null while it is, or is being checked. */
  reason: LinkReason | null;
  /** The attempt in flight, if any. */
  attempt: LinkAttempt | null;
  lastKnownAgent: LastKnownAgent | null;
  /** The online account check failed but the agent is still inside its grace window. */
  accountCheckPending: boolean;
  state: QueueState;
  setState: Dispatch<SetStateAction<QueueState>>;
  connectedOnce: boolean;
  /**
   * The last answer a connection attempt actually gave (077).
   *
   * `connection` passes through `checking` and `connecting` on every attempt, and a surface
   * that draws from it changes its mind twice per reconnect: the chip left, the space said
   * "all good", the chip came back. What a person is shown is this — the standing answer —
   * until the attempt in flight has one of its own. `checking` until the first answer.
   */
  settledConnection?: ConnectionState;
  agentVersion: string | null;
  agentRuntime?: {
    platform?: string | null;
    architecture?: string | null;
    packageTarget?: string | null;
    nativeStartupId?: string | null;
    nativeAppUpdateStatus?: 'available' | 'recovery_required' | 'unsupported';
  };
  agentBuildId: string | null;
  agentChannel: string | null;
  agentApiVersion: number | null;
  capabilities: string[];
  toolContracts: ToolContracts;
  releaseManifest: ReleaseManifestState;
  /** Reads the signed channel again now; resolves once it answered or did not. */
  refreshRelease?: () => Promise<void>;
  /** True when the signed manifest says this installed version is unsupported. */
  releaseBlocked: boolean;
  toolAvailable: (tool: SotyToolId) => boolean;
  toolAvailability: (tool: SotyToolId) => Availability;
  teamWorkspaceAvailable?: boolean;
  teamWorkspaceAvailability: Availability;
  reconnect: (surface?: ReconnectSurface) => void;
}

const AgentContext = createContext<AgentContextValue | null>(null);

/**
 * The queue snapshot, kept in a context of its own.
 *
 * Everything else here — the connection state, the agent's version, its
 * capabilities — changes a handful of times in a session. The snapshot changes
 * several times a second while an encode runs, and it used to share one context
 * object with the rest, so a progress tick re-rendered every component that had
 * only ever asked whether the agent was connected.
 *
 * `useAgent` still returns both, because most callers genuinely want both and
 * rewriting every one of them would be a larger change than the problem
 * justifies. What this buys is that a component *can* subscribe to just the
 * status, and the ones that sit above the whole page now do.
 */
const AgentStatusContext = createContext<Omit<AgentContextValue, 'state' | 'setState'> | null>(
  null
);

/** How long one attempt may take, all stages included (032 FR-009). */
const ATTEMPT_TIMEOUT_MS = 8_000;
/** The probe inside an attempt: the agent answers loopback in milliseconds or not at all. */
const PROBE_TIMEOUT_MS = 2_200;
/** Automatic retries: twice quickly, then slowly (032 FR-008). */
const RETRY_FAST_MS = 4_000;
const RETRY_SLOW_MS = 15_000;
const RETRY_FAST_COUNT = 2;
/** Account-check retries while the agent still refuses: 30 s, doubling to 5 min. */
const ACCOUNT_RETRY_MIN_MS = 30_000;
const ACCOUNT_RETRY_MAX_MS = 5 * 60_000;
/** A visibility, page-show or online event is checked after a short debounce. */
const WAKE_DEBOUNCE_MS = 500;
/** A dropped stream is re-checked over HTTP once the interface's grace has passed. */
const STREAM_RECHECK_MS = 3_000;
/** Not every refused request may restart a check; one per this interval is enough. */
const INCONSISTENCY_INTERVAL_MS = 5_000;
/** How many times a held fragment token is re-verified while the agent is unreachable. */
const PENDING_TOKEN_RETRIES = 3;
const PENDING_TOKEN_RETRY_MS = 10_000;

function reasonForState(state: ConnectionState): LinkReason | null {
  switch (state) {
    case 'agent_update_required':
      return 'agent_too_old';
    case 'web_update_required':
      return 'web_too_old';
    case 'connection_blocked':
      return 'blocked_by_browser';
    case 'pairing_required':
      return 'pairing_rejected';
    case 'entitlement_blocked':
      return 'account_check_required';
    case 'not_installed_or_not_running':
      return agentKnown() ? 'not_running' : 'not_installed';
    case 'disconnected':
      return 'not_running';
    default:
      return null;
  }
}

function toReasonProp(reason: LinkReason | null): LinkReasonProp {
  return reason ?? 'unknown';
}

export function AgentProvider({ children }: { children: ReactNode }) {
  const [connection, setConnection] = useState<ConnectionState>('checking');
  const [reason, setReason] = useState<LinkReason | null>(null);
  const [attempt, setAttempt] = useState<LinkAttempt | null>(null);
  const [lastKnownAgent, setLastKnownAgent] = useState<LastKnownAgent | null>(null);
  const [accountCheckPending, setAccountCheckPending] = useState(false);
  const [state, setState] = useState<QueueState>(emptyState);
  /**
   * The last revision shown, so a snapshot that lost a race cannot win.
   *
   * A request in flight when an event fires resolves *after* it and overwrites
   * a newer snapshot with an older one — the interface then shows a job as
   * running that has already finished, and nothing corrects it until the next
   * event. Held in a ref rather than derived from `state` so the comparison
   * does not depend on when React re-renders.
   */
  const shownRevision = useRef(0);
  /** Which local-app run the shown revision belongs to. */
  const knownInstance = useRef<string | null>(null);
  const [connectedOnce, setConnectedOnce] = useState(false);
  const [agentRuntime, setAgentRuntime] = useState<NonNullable<AgentContextValue['agentRuntime']>>(
    {}
  );
  const [agentVersion, setAgentVersion] = useState<string | null>(null);
  const [agentBuildId, setAgentBuildId] = useState<string | null>(null);
  const [agentChannel, setAgentChannel] = useState<string | null>(null);
  const [agentApiVersion, setAgentApiVersion] = useState<number | null>(null);
  const [capabilities, setCapabilities] = useState<string[]>([]);
  const [toolContracts, setToolContracts] = useState<ToolContracts>({});
  const [heartbeatMs, setHeartbeatMs] = useState(DEFAULT_HEARTBEAT_MS);
  const [releaseManifest, setReleaseManifest] = useState<ReleaseManifestState>({
    status: 'checking',
    manifest: null
  });
  const [entitlement, setEntitlement] = useState<AgentEntitlementStatus | null>(null);
  const connectedOnceRef = useRef(false);
  const connectionRef = useRef<ConnectionState>('checking');
  connectionRef.current = connection;
  /** The attempt in flight, readable without a render. */
  const attemptRef = useRef<LinkAttempt | null>(null);
  /** A new token arrived while an attempt was running; check again when it ends. */
  const rerunAfterAttempt = useRef(false);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const accountRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const accountRetryDelay = useRef(ACCOUNT_RETRY_MIN_MS);
  const consecutiveFailures = useRef(0);
  // One per page: it remembers which failure the current streak has already reported.
  const [linkChecks] = useState(() => createLinkCheckReporter());
  // The report of the attempt in flight, so a request that arrives meanwhile can claim it.
  const runningLinkCheck = useRef<LinkCheckReport | null>(null);
  const mounted = useRef(true);
  /** The doubt about the link, from its first sign to the check that settles it. */
  const [linkLoss] = useState(() => createLinkLoss());
  /**
   * Whether the page holds a link that a check has proved and none has disproved.
   *
   * Not the same as `connection === 'connected'`: a press of Reconnect shows "connecting" over a
   * link that is still good, and a doubt that has not outlived its grace changes neither.
   */
  const linked = useRef(false);
  const repairTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The stream was put away with the tab: Soty may have been another one since. */
  const wasParked = useRef(false);
  /** How the loss will have been recovered: by hand or on its own. */
  const recoveryMode = useRef<'auto' | 'manual'>('auto');
  const lastInconsistencyAt = useRef(0);
  const pendingTokenRetries = useRef(0);
  const streamRecheck = useRef<ReturnType<typeof setTimeout> | null>(null);

  const setConnectionAndReason = useCallback((next: ConnectionState) => {
    setConnection(next);
    setReason(reasonForState(next));
  }, []);

  /**
   * The one place a queue snapshot is written.
   *
   * Every other writer goes through here, so "newer wins" is a property of the
   * context rather than a rule each caller has to remember. An equal revision
   * is allowed through: a re-fetch of the same state is harmless, and refusing
   * it would make a manual refresh appear to do nothing.
   */
  const applyState = useCallback(
    (
      next: SetStateAction<QueueState>,
      options: { freshConnect?: boolean; instance?: string | null } = {}
    ) => {
      // An updater function is a local edit — the caller is deriving the next
      // state from the one already shown, so there is no race to arbitrate and
      // nothing to compare against.
      if (typeof next === 'function') {
        setState(next);
        return;
      }
      const instanceChanged =
        options.instance !== undefined && options.instance !== knownInstance.current;
      if (options.freshConnect && instanceChanged) {
        knownInstance.current = options.instance ?? null;
        shownRevision.current = next.revision ?? 0;
        setState(current => reconcileQueue(current, next));
        return;
      }
      if (!isNewerSnapshot(next, { revision: shownRevision.current })) return;
      shownRevision.current = next.revision ?? 0;
      // Reconciled in the writer, so every consumer benefits and no component
      // has to know that a snapshot arrives as fresh objects each time.
      setState(current => reconcileQueue(current, next));
    },
    []
  );

  /** The link was held and a check has now disproved it: said once, whatever noticed it. */
  const declareLost = useCallback(
    (verdict: LinkReasonProp) => {
      linked.current = false;
      const loss = linkLoss.announce(verdict);
      if (!loss) return;
      recoveryMode.current = 'auto';
      trackLinkLost({ flowId: loss.flowId, transport: loss.transport, reason: loss.reason });
    },
    [linkLoss]
  );

  const scheduleRetry = useCallback((run: (trigger: LinkTrigger) => void) => {
    if (retryTimer.current) clearTimeout(retryTimer.current);
    const delay = consecutiveFailures.current < RETRY_FAST_COUNT ? RETRY_FAST_MS : RETRY_SLOW_MS;
    consecutiveFailures.current += 1;
    retryTimer.current = setTimeout(() => {
      retryTimer.current = null;
      run('retry');
    }, delay);
  }, []);

  /**
   * Asks again while the link is still only in doubt: a restart looks exactly like a loss at
   * first. Sooner than the ordinary retry and without using one up. False once the grace is over.
   */
  const askAgainWithinGrace = useCallback((): boolean => {
    const left = linked.current ? linkLoss.graceLeft() : 0;
    if (left <= 0) return false;
    if (retryTimer.current) clearTimeout(retryTimer.current);
    retryTimer.current = setTimeout(
      () => {
        retryTimer.current = null;
        void establishRef.current('retry');
      },
      Math.min(LINK_DOUBT_RETRY_MS, left)
    );
    return true;
  }, [linkLoss]);

  /** Soty was found: the doubt is over, and a loss that was announced is reported as ended. */
  const settleLink = useCallback(
    (instanceChanged: boolean, tokenChanged: boolean) => {
      const loss = linkLoss.settle();
      if (loss) {
        trackLinkRecovered({
          flowId: loss.flowId,
          durationMs: Date.now() - loss.since,
          mode: recoveryMode.current,
          instanceChanged,
          tokenChanged,
          reason: loss.reason,
          transport: loss.transport
        });
      }
      recoveryMode.current = 'auto';
    },
    [linkLoss]
  );

  const establishRef = useRef<(trigger: LinkTrigger) => Promise<void>>(async () => {});

  const establish = useCallback(
    async (trigger: LinkTrigger) => {
      // One attempt at a time. A second ask joins the one in flight rather than being
      // dropped on the floor: the button the user pressed must visibly do something, and
      // the attempt that is running will answer it (032 FR-009).
      const running = attemptRef.current;
      if (running) {
        // Whoever asks now gets the answer of the attempt already running — so that attempt
        // is one somebody asked for, even if it began as a silent background retry.
        if (trigger !== 'retry') runningLinkCheck.current?.asked();
        if (trigger === 'manual' && !running.joined) {
          running.joined = true;
          setAttempt({ ...running });
        }
        // A token that arrived mid-attempt was not the one that attempt read. Joining
        // would let it fail on the old token, and a handshake that hands back the
        // token this browser already holds changes nothing, so nobody would ever ask
        // again — "Looking for Soty…" for good. Run once more when it is over.
        if (trigger === 'token_changed') rerunAfterAttempt.current = true;
        return;
      }
      if (retryTimer.current) clearTimeout(retryTimer.current);
      retryTimer.current = null;
      const current: LinkAttempt = {
        id: crypto.randomUUID(),
        startedAt: Date.now(),
        trigger,
        stage: 'probe',
        joined: false
      };
      attemptRef.current = current;
      setAttempt(current);
      const linkCheck = linkChecks.begin({ flowId: current.id, trigger });
      runningLinkCheck.current = linkCheck;
      const setStage = (stage: LinkStage) => {
        current.stage = stage;
        if (mounted.current) setAttempt({ ...current });
      };
      // A background retry keeps the current panel and only pulses a small inline
      // indicator. Flipping to the full "connecting" state on every attempt made
      // the home page blink between the spinner and the onboarding panel.
      if (trigger === 'boot') setConnectionAndReason('checking');
      // A token that changed under a link the page holds is Soty restarting: the repair takes
      // a moment and is given the same grace as any other doubt.
      else if (trigger === 'manual' || (trigger === 'token_changed' && !linked.current))
        setConnectionAndReason('connecting');

      const controller = new AbortController();
      // The deadline both aborts the stages that listen and ends the attempt for the
      // ones that do not: an attempt is over at the deadline whatever is still pending,
      // so a "Reconnect" can never be swallowed by a check that hung (032 FR-009).
      let expireAttempt: () => void = () => {};
      const expired = new Promise<never>((_resolve, reject) => {
        expireAttempt = () => reject(new Error('TIMEOUT'));
      });
      const deadline = window.setTimeout(() => {
        controller.abort();
        expireAttempt();
      }, ATTEMPT_TIMEOUT_MS);
      const stillCurrent = () => attemptRef.current === current;
      const probeSignal = () => {
        const probe = new AbortController();
        const timer = window.setTimeout(() => probe.abort(), PROBE_TIMEOUT_MS);
        const onDeadline = () => probe.abort();
        controller.signal.addEventListener('abort', onDeadline, { once: true });
        return {
          signal: probe.signal,
          done: () => {
            window.clearTimeout(timer);
            controller.signal.removeEventListener('abort', onDeadline);
          }
        };
      };

      const finish = (
        outcome: 'success' | 'failure' | 'blocked',
        nextReason: LinkReason | null
      ) => {
        linkCheck.complete({
          outcome,
          reason: outcome === 'success' ? undefined : toReasonProp(nextReason),
          stage: current.stage,
          durationMs: Date.now() - current.startedAt
        });
      };

      const read = async () => {
        setStage('health');
        const first = probeSignal();
        let result: Awaited<ReturnType<typeof connect>>;
        try {
          result = await connect(first.signal);
        } finally {
          first.done();
        }
        // Retire a previous browser actor before any new native identity is published,
        // including reconnect while the browser itself is already signed out.
        if (versionState(result.apiVersion) === 'connected') {
          if (await flushAgentRetirements(controller.signal)) {
            // Retirement may have cleared the entitlement reported by the first health read.
            const refreshed = probeSignal();
            try {
              result = await connect(refreshed.signal);
            } finally {
              refreshed.done();
            }
          }
        }
        // An enforced agent without a fresh token refuses tool routes: exchange
        // the Supabase session for a signed entitlement token, then reconnect.
        if (
          versionState(result.apiVersion) === 'connected' &&
          result.entitlement?.enforced &&
          !result.entitlement.entitled
        ) {
          setStage('entitlement');
          await ensureAgentEntitlement(controller.signal);
          setStage('snapshot');
          const second = probeSignal();
          try {
            result = await connect(second.signal);
          } finally {
            second.done();
          }
        }
        return result;
      };

      try {
        const result = await Promise.race([read(), expired]);
        if (!mounted.current || !stillCurrent()) return;
        // The Agent answered, whatever it answered. Remembered here rather than
        // only on a full connection, because a version mismatch or a failed
        // entitlement check still proves Soty is installed — and those are the
        // states whose screens have to choose between "open" and "download".
        markAgentSeen();
        setEntitlement(result.entitlement);
        const next = versionState(result.apiVersion);
        const previousInstance = knownInstance.current;
        setAgentVersion(result.version || null);
        setAgentRuntime({
          platform: result.platform,
          nativeStartupId: result.nativeStartupId,
          nativeAppUpdateStatus: result.nativeAppUpdateStatus,
          architecture: result.architecture,
          packageTarget: result.packageTarget
        });
        setAgentBuildId(result.buildId || null);
        setAgentChannel(result.channel || null);
        setAgentApiVersion(result.apiVersion);
        setCapabilities(result.capabilities);
        setToolContracts(result.toolContracts);
        if (result.heartbeatMs) setHeartbeatMs(result.heartbeatMs);
        setLastKnownAgent({
          version: result.version || null,
          buildId: result.buildId || null,
          instanceId: result.instanceId || null,
          channel: result.channel || null,
          capabilities: result.capabilities,
          toolContracts: result.toolContracts,
          seenAt: Date.now()
        });
        // 031 FR-053: the Agent's per-boot id and its own word on the host OS; an agent
        // older than the `platform` field is placed by its capabilities, which only ever
        // establish macOS — anything else stays unknown rather than guessed.
        const agentPlatform = result.platform ?? platformFromAgentCapabilities(result.capabilities);
        analytics.setAgentContext({
          version: result.version || null,
          buildId: result.buildId || null,
          channel: result.channel || null,
          nativeStartupId: result.nativeStartupId,
          architecture: result.architecture,
          packageTarget: result.packageTarget,
          apiVersion: result.apiVersion,
          toolContracts: result.toolContracts,
          instanceId: result.instanceId || null,
          platform: agentPlatform === 'macos' || agentPlatform === 'windows' ? agentPlatform : null
        });
        if (repairTimer.current) clearTimeout(repairTimer.current);
        repairTimer.current = null;
        if (next !== 'connected') {
          // Soty is there and of another version: the break is over, and nothing is held.
          settleLink(true, trigger === 'token_changed');
          linked.current = false;
          setConnectionAndReason(next);
          finish('failure', reasonForState(next));
          // Updating it is what this screen asks for; the page notices when that is done.
          scheduleRetry(t => void establishRef.current(t));
          return;
        }
        consecutiveFailures.current = 0;
        if (!result.state) throw new Error('AGENT_STATE_MISSING');
        setStage('snapshot');
        // The documented bypass. A restarted local app resets its counter to
        // zero, so the first snapshot of a new run looks stale by number and is
        // not: keyed on identity — the build the agent reports — rather than on
        // the number, because treating a lower revision as stale here would
        // freeze the interface on the previous run's last state forever.
        const instance = result.instanceId || result.buildId || null;
        applyState(result.state, { freshConnect: true, instance });
        const linkedBefore = connectionRef.current === 'connected';
        setConnection('connected');
        setReason(result.update && result.update.state !== 'none' ? 'update_in_progress' : null);
        setAccountCheckPending(false);
        accountRetryDelay.current = ACCOUNT_RETRY_MIN_MS;
        setConnectedOnce(true);
        connectedOnceRef.current = true;
        releaseAutomaticPairing();
        setStage('stream');
        linked.current = true;
        wasParked.current = false;
        const restarted = previousInstance !== null && previousInstance !== instance;
        settleLink(restarted, trigger === 'token_changed');
        finish('success', null);
        streamClient.resume();
        // Work that waited for Soty with a wait of its own starts now, not at its next look.
        // A restart too short to be shown as a loss interrupted that work all the same.
        if (!linkedBefore || restarted) reportAgentLinked();
      } catch (error) {
        window.clearTimeout(deadline);
        if (!mounted.current || !stillCurrent()) return;
        // A check that failed under a link the page holds: in doubt since this check began,
        // unless something raised the doubt earlier.
        if (linked.current)
          linkLoss.suspect({
            transport: 'request',
            flowId: current.id,
            since: current.startedAt
          });
        const code = error instanceof Error ? error.message : '';
        // The same wrong token presented too often is refused with 429 instead of 401. Soty
        // says it to no request that carries the right one, so the repair is the same.
        const tokenRefused = code === 'TOO_MANY_ATTEMPTS';
        if (code === 'PAIRING_REQUIRED' || tokenRefused) {
          setStage('token');
          // Re-pair without asking whenever the Agent has proved it is running:
          // it answered 401 with a token this browser no longer shares, or it
          // served this very page. Making the user hunt for a "find the agent"
          // button after every Agent restart was the single most common way to
          // get stuck, and the budget keeps a rejected token from spinning.
          if (agentProvenAlive(error)) markAgentSeen();
          const canPairSilently =
            trigger === 'manual' ||
            trigger === 'boot' ||
            tokenRefused ||
            agentProvenAlive(error) ||
            agentInstallAwaitingPairing();
          if (canPairSilently && claimAutomaticPairing()) {
            if (linked.current) {
              // Soty restarted and minted a new token. The exchange takes a moment; it is
              // shown, and counted as a loss, only if it outlives the grace.
              if (repairTimer.current) clearTimeout(repairTimer.current);
              repairTimer.current = setTimeout(() => {
                repairTimer.current = null;
                if (!linked.current || !linkLoss.inDoubt()) return;
                declareLost('pairing_rejected');
                setConnectionAndReason('connecting');
              }, linkLoss.graceLeft());
            } else setConnectionAndReason('connecting');
            finish('failure', 'pairing_rejected');
            trackPairing('started', { flowId: current.id, method: 'handshake' });
            // In-page first (FR-038). The navigation below works and takes the
            // whole page with it — an editable transcript, a half-filled form,
            // an open dialog — to deliver a string. The handshake asks for the
            // same string without moving anyone, and falls back to the old path
            // on timeout, so this is never worse than it was.
            void handshakeForToken(agentUrl).then(handshakeToken => {
              if (!mounted.current) return;
              if (handshakeToken) {
                trackPairing('completed', { flowId: current.id, method: 'handshake' });
                // Storing notifies the token listener, which restarts the stream and
                // re-establishes with `token_changed`. The same token coming back means
                // the agent did not reject it for being stale — a retry later, not now —
                // unless a run that started meanwhile has already connected on it.
                if (
                  !storePairingToken(handshakeToken) &&
                  (linkLoss.inDoubt() || connectionRef.current !== 'connected')
                ) {
                  scheduleRetry(t => void establishRef.current(t));
                }
                return;
              }
              trackPairing('failed', { flowId: current.id, method: 'handshake' });
              // Another exchange got through while this one waited for its answer: leaving
              // the page now would take what is on it for nothing.
              if (linked.current && !linkLoss.inDoubt()) return;
              trackPairing('started', { flowId: current.id, method: 'navigation' });
              pairWithAgent();
            });
          } else if (askAgainWithinGrace()) {
            // The browser's budget for silent pairing is shared, and another tab has just used
            // it for this very restart: its token is about to arrive here too.
            finish('failure', 'pairing_rejected');
          } else {
            // Not a dead end: the Agent may still be starting, so keep looking.
            if (linked.current) declareLost('pairing_rejected');
            setConnectionAndReason('pairing_required');
            finish('failure', 'pairing_rejected');
            scheduleRetry(t => void establishRef.current(t));
          }
        } else if (error instanceof Error && error.message.startsWith('ENTITLEMENT')) {
          // The agent refuses tool routes until the account check succeeds. A server
          // that said no (401/403) needs the user; a server that could not be reached
          // is retried on its own, slowly, because the fix may simply be the network
          // coming back (032 FR-015).
          const unavailable = error.message === 'ENTITLEMENT_UNAVAILABLE';
          if (unavailable && askAgainWithinGrace()) {
            finish('failure', 'account_check_unavailable');
            return;
          }
          if (linked.current)
            declareLost(unavailable ? 'account_check_unavailable' : 'account_check_required');
          setConnection('entitlement_blocked');
          setReason(unavailable ? 'account_check_unavailable' : 'account_check_required');
          finish('failure', unavailable ? 'account_check_unavailable' : 'account_check_required');
          if (unavailable) {
            if (accountRetryTimer.current) clearTimeout(accountRetryTimer.current);
            const delay = accountRetryDelay.current;
            accountRetryDelay.current = Math.min(ACCOUNT_RETRY_MAX_MS, delay * 2);
            accountRetryTimer.current = setTimeout(() => {
              accountRetryTimer.current = null;
              void establishRef.current('retry');
            }, delay);
          }
        } else if (linked.current) {
          const timedOut = error instanceof Error && error.message === 'TIMEOUT';
          const verdict = timedOut ? 'timeout' : 'not_running';
          finish('failure', verdict);
          const throttled = (error as { status?: unknown } | null)?.status === 429;
          if (throttled || (timedOut && streamClient.isAlive())) {
            // Soty is there: it said "not so often", or it is being heard on the stream while
            // this check waits its turn. Nothing to tell anyone; look again later.
            linkLoss.settle();
            if (trigger === 'manual') setConnectionAndReason('connected');
            scheduleRetry(t => void establishRef.current(t));
          } else if (!askAgainWithinGrace()) {
            declareLost(verdict);
            setConnection('disconnected');
            setReason(linkLoss.reasonFor(verdict));
            scheduleRetry(t => void establishRef.current(t));
          }
        } else if (error instanceof Error && error.message === 'TIMEOUT') {
          setConnection(connectedOnceRef.current ? 'disconnected' : 'checking');
          setReason(linkLoss.reasonFor('timeout'));
          finish('failure', 'timeout');
          scheduleRetry(t => void establishRef.current(t));
        } else {
          const next = connectedOnceRef.current
            ? 'disconnected'
            : await failureState({ hosted: !servedByAgent(), agentKnown: agentKnown() });
          if (!mounted.current) return;
          setConnectionAndReason(next);
          if (next === 'disconnected') setReason(linkLoss.reasonFor('not_running'));
          if (next === 'connection_blocked') trackBlockedByBrowser();
          finish(next === 'connection_blocked' ? 'blocked' : 'failure', reasonForState(next));
          // A browser that blocks loopback blocks it every time; polling it changes nothing.
          if (next !== 'connection_blocked') scheduleRetry(t => void establishRef.current(t));
        }
      } finally {
        window.clearTimeout(deadline);
        attemptRef.current = null;
        if (runningLinkCheck.current === linkCheck) runningLinkCheck.current = null;
        if (mounted.current) setAttempt(null);
        if (rerunAfterAttempt.current) {
          rerunAfterAttempt.current = false;
          if (mounted.current) void establishRef.current('token_changed');
        }
      }
    },
    [
      applyState,
      askAgainWithinGrace,
      declareLost,
      linkChecks,
      linkLoss,
      scheduleRetry,
      setConnectionAndReason,
      settleLink
    ]
  );
  establishRef.current = establish;

  // One connection for every tool, when the agent offers one. The seven per-tool endpoints
  // remain the fallback, so an agent and an interface can be upgraded independently.
  const multiplexed = capabilities.includes('event-stream');

  const speaksChosenLanguage =
    connection === 'connected' && capabilities.includes('interface-language-v1');
  useEffect(() => {
    if (!speaksChosenLanguage) return;
    let stop: (() => void) | null = null;
    let gone = false;
    import('./api/interface-language').then(
      ({ keepLocalAppLanguage }) => {
        if (!gone) stop = keepLocalAppLanguage();
      },
      // The menu keeps its language until the next connection; the page has nothing to say.
      () => undefined
    );
    return () => {
      gone = true;
      stop?.();
    };
  }, [speaksChosenLanguage]);

  useEffect(() => {
    if (!connectedOnce || !multiplexed) {
      streamClient.configure(null);
      return;
    }
    // The token is a function: read at every connection, so a re-pair is picked up by
    // the next attempt rather than retried against forever (032 W2).
    streamClient.configure({ agentUrl, token: () => pairingToken(), heartbeatMs });
    return () => streamClient.configure(null);
  }, [connectedOnce, multiplexed, heartbeatMs]);

  useAgentEventStream<AgentEvent>({
    url: connectedOnce ? toolEventUrl('compressor') : null,
    channel: 'compressor',
    multiplexed,
    enabled: connectedOnce,
    onMessage: update => {
      applyState(update.state);
      // A live frame proves the stream, not the API: `connected` is only restored by an
      // attempt that read health, so a revoked token cannot look like a working link.
    },
    onParked: () => {
      wasParked.current = true;
    },
    onOpen: () => {
      // Soty answers the stream before the retry that is due, which may be fifteen seconds away.
      if (!linked.current) void establish('retry');
    },
    onDisconnect: streamReason => {
      // The stream has been gone for the whole grace. That is still only the stream — another
      // tab may have taken its place, or a proxy cut it — so Soty itself is asked, now.
      // A refused token or entitlement has had its own repair running since the first moment.
      if (streamReason === 'unauthorized' || streamReason === 'forbidden') return;
      if (streamRecheck.current) clearTimeout(streamRecheck.current);
      streamRecheck.current = null;
      void establish('stream_lost');
    },
    onReconnect: (streamReason, shutdownFor) => {
      // The shared client retries the socket by itself; what it cannot do is decide what
      // the failure meant. A rejected token needs re-pairing, a refused entitlement needs
      // the account check, and anything else needs health re-read before "connected" is
      // believed again. The re-read waits out the grace: a local app restarting answers
      // nothing for a second, and a probe that fails inside the grace would turn a blip
      // into a banner the grace exists to prevent (032 FR-002).
      // "Another tab took this place" and "not so often" are answers: Soty is running.
      if (linked.current && streamReason !== 'replaced' && streamReason !== 'throttled')
        linkLoss.suspect({
          transport: streamReason === 'watchdog' ? 'watchdog' : 'stream',
          flowId: attemptRef.current?.id ?? crypto.randomUUID(),
          updating: shutdownFor === 'update'
        });
      if (streamReason === 'unauthorized' || streamReason === 'forbidden') {
        void establish('token_changed');
        return;
      }
      if (streamRecheck.current) return;
      streamRecheck.current = setTimeout(() => {
        streamRecheck.current = null;
        void establish('stream_lost');
      }, STREAM_RECHECK_MS);
    }
  });

  // The signed token lives 12h and the agent adds a 7-day offline grace, so a
  // long-running session only needs an occasional silent top-up. Failures mark the
  // check as pending rather than blocking anything: the grace window keeps the agent
  // entitled until the next success.
  useEffect(() => {
    if (connection !== 'connected' || !entitlement?.enforced) return;
    const topUp = () =>
      void ensureAgentEntitlement()
        .then(next => {
          setEntitlement(next);
          setAccountCheckPending(false);
        })
        .catch(() => setAccountCheckPending(true));
    if (entitlement.reason === 'grace') topUp();
    const interval = window.setInterval(topUp, 6 * 60 * 60_000);
    return () => window.clearInterval(interval);
  }, [connection, entitlement?.enforced, entitlement?.reason]);

  const previousConnection = useRef<ConnectionState>('checking');
  useEffect(() => {
    const previous = previousConnection.current;
    if (connection === 'connected' && previous !== 'connected')
      analytics.track('agent_connected', {});
    if (connection === 'disconnected' && previous === 'connected')
      analytics.track('agent_disconnected', { error_category: 'agent_disconnected' });
    if (connection === 'agent_update_required' && previous !== 'agent_update_required')
      analytics.track('agent_update_required', {});
    previousConnection.current = connection;
  }, [connection]);

  useEffect(() => {
    mounted.current = true;
    // A token from the fragment was taken out of the URL at start-up but not
    // believed. Prove it against the local app first: adopting an unverified
    // one replaces the working token in every open tab, and the session then
    // stops working for reasons nothing on screen explains. When the local app
    // cannot be reached yet, the token is held and asked about again (FR-019).
    const verify = async () => {
      const adopted = await verifyPairingToken(agentUrl);
      if (!mounted.current) return;
      if (adopted) trackPairing('completed', { flowId: crypto.randomUUID(), method: 'fragment' });
      if (
        !adopted &&
        hasPendingPairingToken() &&
        pendingTokenRetries.current < PENDING_TOKEN_RETRIES
      ) {
        pendingTokenRetries.current += 1;
        retryTimer.current = setTimeout(() => {
          retryTimer.current = null;
          void verify();
        }, PENDING_TOKEN_RETRY_MS);
      }
    };
    void verify().finally(() => {
      if (mounted.current) void establish('boot');
    });
    // The token changed — by this tab's handshake, by another tab's, or by the fragment.
    // The stream must carry the new one and the state must be re-read against it.
    const removePairingListener = onPairingToken(() => {
      streamClient.restart();
      void establish('token_changed');
    });
    return () => {
      mounted.current = false;
      removePairingListener();
      if (retryTimer.current) clearTimeout(retryTimer.current);
      if (accountRetryTimer.current) clearTimeout(accountRetryTimer.current);
      if (streamRecheck.current) clearTimeout(streamRecheck.current);
      if (repairTimer.current) clearTimeout(repairTimer.current);
    };
  }, [establish]);

  // Coming back — to the tab, to the page, to the network — is checked at once rather
  // than on the next timer. A machine that slept has a dead socket and no error to show
  // for it; the person looking at it should not wait for a retry schedule (032 FR-004).
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const wake = (trigger: LinkTrigger) => {
      if (document.visibilityState !== 'visible') return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        // A stream that opened again after the tab was away proves that Soty runs, not that it
        // is the one this page knows: its version, its tools and its queue are read again.
        if (connectionRef.current === 'connected' && streamClient.isAlive() && !wasParked.current)
          return;
        if (connectionRef.current === 'connection_blocked' && trigger !== 'online') return;
        void establish(trigger);
      }, WAKE_DEBOUNCE_MS);
    };
    const onVisibility = () => wake('visibility');
    const onPageShow = () => wake('pageshow');
    const onOnline = () => wake('online');
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('online', onOnline);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('online', onOnline);
    };
  }, [establish]);

  // A request refused while the page believes it is connected is the one signal that the
  // stream and the API have come apart (032 FR-026). Re-check, at most once per interval.
  // A request refused for its token while the page knows the link is down says the opposite:
  // Soty is back.
  useEffect(
    () =>
      onRequestFailure((kind: RequestFailureKind) => {
        if (connectionRef.current !== 'connected') {
          // A 401 is an answer: Soty is running again — it restarted and minted a new token —
          // and a request found that out before the retry that is due, which may be fifteen
          // seconds away. The page's work stood still for those seconds after every restart
          // (perf-bench, 2026-12-07), so that retry is run now. Not while pairing is refused:
          // that needs the person, and asking faster changes nothing.
          if (
            kind !== 'unauthorized' ||
            !retryTimer.current ||
            connectionRef.current === 'pairing_required'
          )
            return;
          const at = Date.now();
          if (at - lastInconsistencyAt.current < INCONSISTENCY_INTERVAL_MS) return;
          lastInconsistencyAt.current = at;
          void establish('retry');
          return;
        }
        // A check is running: this is its own request failing, or one that failed beside it.
        // Its answer settles both.
        if (attemptRef.current) return;
        const now = Date.now();
        if (now - lastInconsistencyAt.current < INCONSISTENCY_INTERVAL_MS) return;
        lastInconsistencyAt.current = now;
        const flowId = crypto.randomUUID();
        trackLinkInconsistency({ flowId, errorCode: kind, streamOpen: streamClient.isOpen() });
        // One refused request is a reason to look, not a loss.
        if (linked.current) linkLoss.suspect({ transport: 'request', flowId });
        void establish(kind === 'unauthorized' ? 'token_changed' : 'request_failed');
      }),
    [establish, linkLoss]
  );

  const readRelease = useRef<() => Promise<void>>(async () => {});
  const refreshRelease = useCallback(() => readRelease.current(), []);
  useEffect(() => {
    let active = true;
    let loading = false;
    let lastFetchedAt = 0;
    /**
     * The floor between manifest fetches.
     *
     * The interval alone was fine; the two event listeners were not. Focus and
     * visibility both fire when a user alt-tabs back, so a person moving
     * between windows re-fetched the release manifest on every switch — several
     * times a minute for anyone working across two applications, for a file
     * that changes at most on a release day.
     */
    const MIN_INTERVAL_MS = 60_000;
    const refresh = async (options: { force?: boolean } = {}) => {
      if (loading) return;
      if (!options.force && Date.now() - lastFetchedAt < MIN_INTERVAL_MS) return;
      lastFetchedAt = Date.now();
      loading = true;
      try {
        const manifest = await loadStableReleaseManifest();
        if (active) setReleaseManifest({ status: 'ready', manifest });
      } catch {
        if (active) {
          setReleaseManifest(current =>
            current.status === 'ready' ? current : { status: 'unavailable', manifest: null }
          );
        }
      } finally {
        loading = false;
      }
    };
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    readRelease.current = () => refresh({ force: true });
    // The first load is forced: the floor exists to damp repeated triggers,
    // not to delay the initial fetch.
    void refresh({ force: true });
    const interval = window.setInterval(() => void refresh({ force: true }), 15 * 60_000);
    window.addEventListener('focus', refreshWhenVisible);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener('focus', refreshWhenVisible);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, []);

  /**
   * The half of the context that rarely changes.
   *
   * Memoised so a queue snapshot arriving four times a second does not hand
   * every status consumer a new object to compare against.
   */
  const settledConnectionRef = useRef<ConnectionState>('checking');
  if (connection !== 'checking' && connection !== 'connecting')
    settledConnectionRef.current = connection;
  const settledConnection = settledConnectionRef.current;

  const status = useMemo(() => {
    const connected = connection === 'connected';
    const availability = (compatible: boolean): Availability => {
      if (connection === 'connection_blocked') return 'blocked';
      if (connection === 'entitlement_blocked') return 'account';
      if (!connected) return 'disconnected';
      return compatible ? 'ready' : 'too_old';
    };
    return {
      connection,
      reason,
      attempt,
      lastKnownAgent,
      accountCheckPending,
      connectedOnce,
      settledConnection,
      agentVersion,
      agentRuntime,
      agentBuildId,
      agentChannel,
      agentApiVersion,
      capabilities,
      toolContracts,
      releaseManifest,
      refreshRelease,
      /**
       * A version the signed manifest says is no longer supported.
       *
       * Kept as a derived value rather than folded into `connection`: the
       * manifest arrives on its own schedule, and a probe result must not be
       * overwritten by a network read that had not finished yet. The tool gate
       * re-reads this the moment the manifest lands. Only meaningful while the
       * agent is connected: a lost link is not an old agent (032 FR-014).
       */
      releaseBlocked:
        connected &&
        releaseManifest.status === 'ready' &&
        installedReleaseStatus({
          manifest: releaseManifest.manifest,
          installedVersion: agentVersion,
          installedChannel: agentChannel,
          compatible: toolContractCompatible('compressor', toolContracts)
        }) === 'update_required',
      toolAvailable: (tool: SotyToolId) => toolContractCompatible(tool, toolContracts),
      toolAvailability: (tool: SotyToolId) =>
        availability(toolContractCompatible(tool, toolContracts)),
      teamWorkspaceAvailable: connected && toolContractCompatible('teamWorkspace', toolContracts),
      teamWorkspaceAvailability: availability(
        toolContractCompatible('teamWorkspace', toolContracts)
      ),
      reconnect: (surface?: ReconnectSurface) => {
        // A tool page that lost a request asks for a check by itself. Nobody pressed anything:
        // shown as a press it made a working page say "connecting", and its recovery was
        // counted as one somebody had to make by hand.
        if (!surface) {
          void establish('request_failed');
          return;
        }
        // An explicit ask is never held back by the automatic budget: that
        // budget exists to stop the page navigating in a loop on its own, not
        // to stop the user from trying again.
        releaseAutomaticPairing();
        recoveryMode.current = 'manual';
        trackReconnectClicked({
          flowId: attemptRef.current?.id ?? crypto.randomUUID(),
          surface
        });
        void establish('manual');
      }
    };
  }, [
    connection,
    reason,
    attempt,
    lastKnownAgent,
    accountCheckPending,
    connectedOnce,
    settledConnection,
    agentVersion,
    agentRuntime,
    agentBuildId,
    agentChannel,
    agentApiVersion,
    capabilities,
    toolContracts,
    releaseManifest,
    refreshRelease,
    establish
  ]);

  // One object while nothing in it changed: this provider renders with every address, and a
  // fresh literal here re-drew every reader of the agent — the hidden Files board among them —
  // on each tab press (092, W1C).
  const value = useMemo(
    () => ({ ...status, state, setState: applyState }),
    [status, state, applyState]
  );

  return (
    <AgentStatusContext.Provider value={status}>
      <AgentContext.Provider value={value}>{children}</AgentContext.Provider>
    </AgentStatusContext.Provider>
  );
}

export function useAgent() {
  const value = useContext(AgentContext);
  if (!value) throw new Error('useAgent must be used inside AgentProvider');
  return value;
}

/**
 * Everything except the queue snapshot.
 *
 * For components that only need to know whether the agent is there — a header,
 * a route guard, a badge. They re-render when the connection changes, and not
 * when a progress bar moves.
 */
export function useAgentStatus() {
  const value = useContext(AgentStatusContext);
  if (!value) throw new Error('useAgentStatus must be used inside AgentProvider');
  return value;
}

/** The agent status where a component may also render outside the provider. */
export function useOptionalAgentStatus() {
  return useContext(AgentStatusContext);
}

export function useOptionalAgent() {
  return useContext(AgentContext);
}

export function AgentContextOverride({
  value,
  children
}: {
  value: AgentContextValue;
  children: ReactNode;
}) {
  return (
    <AgentStatusContext.Provider value={value}>
      <AgentContext.Provider value={value}>{children}</AgentContext.Provider>
    </AgentStatusContext.Provider>
  );
}
