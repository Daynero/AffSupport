import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  releaseArtifactName,
  type NativeUpdateAction,
  type ReleasePlatform
} from '@video-compressor/shared';
import { useAgent } from '../AgentContext';
import { analytics } from '../analytics/service';
import { InstallerDownload } from '../components/InstallerDownload';
import { siteChannel } from '../lib/config';
import { currentBrowserPlatform, platformFromAgentCapabilities } from '../lib/platform';
import { behaviourFlag } from '../lib/feature-flags';
import { useReleaseTester } from '../lib/release-tester';
import { getSupabaseClient } from '../lib/supabase';
import { fetchUpdatePolicy } from '../lib/update-policy';
import { installedReleaseStatus, localizedReleaseSummary } from '../release-manifest';
import { abilitiesGained, updateBrings } from './app-abilities';
import { OPEN_NATIVE_APP_UPDATE } from './openNativeAppUpdate';
import {
  appAnswers,
  REPLACING_MS,
  updateButtonState,
  type UpdateButtonState
} from './update-button';
import {
  claimReminder,
  keepInstaller,
  keepOutdated,
  keepSeenApp,
  readInstaller,
  readOutdated,
  readSeenApp,
  reminderShownOn,
  type Os
} from './update-memory';
import {
  DEFAULT_UPDATE_POLICY,
  localDay,
  outdatedSince,
  reminderDue,
  updateLevel,
  type UpdatePolicy
} from './update-reminder';
import type { UpdateCenterValue, UpdateEngineProps, UpdateSubject } from './UpdateCenter';
import { UpdateDialog, type AskedAct } from './UpdateDialog';
import { updateFace } from './update-face';
import { useUpdateWords } from './update-words';
import { useNativeAppUpdate } from './useNativeAppUpdate';
import { windowsNeedsManualUpdate } from './windows-manual-update';
import { pageBusy } from './webAutoReload';
import { newsVersion } from './whats-new/news-version';
import { openWhatsNew } from './whats-new/open';

/** How often a tab with a reminder due looks for a quiet moment. */
export const REMINDER_LOOK_MS = 3_000;
/** The download starts first, then the window turns to how the file is opened. */
const STEPS_AFTER_MS = 300;

const osOf = (platform: string | null | undefined): Os | null =>
  platform === 'macos' || platform === 'windows' ? platform : null;
/** States in which the app itself can be told apart from the newest one and acted upon. */
const ANSWERED_BY_UPDATE: ReadonlySet<UpdateButtonState['kind']> = new Set<
  UpdateButtonState['kind']
>(['available', 'ready', 'downloading', 'installing', 'failed']);
const REMINDED: ReadonlySet<UpdateButtonState['kind']> = new Set<UpdateButtonState['kind']>([
  'available',
  'ready',
  'failed'
]);

/**
 * Everything behind the header's update button (098): the one owner of the native updater's
 * stream, the window, and the daily reminder. Mounted by `UpdateCenter` alone.
 */
export default function UpdateEngine({ publish }: UpdateEngineProps) {
  const agent = useAgent();
  const { t, language } = useUpdateWords();
  const connection = agent.settledConnection ?? agent.connection;
  const answers = appAnswers(connection);
  const { agentRuntime, agentVersion, capabilities, refreshRelease, releaseManifest } = agent;

  const manifest = releaseManifest.status === 'ready' ? releaseManifest.manifest : null;
  const offered = manifest?.version ?? null;
  const status = installedReleaseStatus({
    manifest,
    installedVersion: agentVersion,
    installedChannel: agent.agentChannel,
    compatible: agent.toolAvailable('compressor')
  });
  // 051: production went back to an older build; a tester keeps the candidate on purpose.
  const newerOnMainSite = siteChannel() === 'production' && status === 'newer';
  const tester = useReleaseTester(newerOnMainSite);
  const returnToStable = newerOnMainSite && tester === 'not_tester';

  const updater = useNativeAppUpdate(
    capabilities.includes('native-app-updates-v1'),
    // A live app can be too old for the page while its updater still works.
    agent.connection === 'connected' || agent.connection === 'agent_update_required',
    agent.agentBuildId
  );
  const { refresh, state: snapshot } = updater;
  const recovery = agentRuntime?.nativeAppUpdateStatus === 'recovery_required';
  const target = agentRuntime?.packageTarget;
  const nativeOffered =
    (target === 'macos-arm64' || target === 'macos-x64') &&
    Boolean(manifest?.nativeUpdates?.[target]);

  // What this computer had, for the day its Soty does not answer.
  const [remembered] = useState(readSeenApp);
  const os: Os =
    osOf(agentRuntime?.platform) ??
    osOf(platformFromAgentCapabilities(capabilities)) ??
    remembered?.os ??
    (currentBrowserPlatform() === 'windows' ? 'windows' : 'macos');
  useEffect(() => {
    if (answers && agentVersion) keepSeenApp({ version: agentVersion, os });
  }, [agentVersion, answers, os]);
  const lastSeen = useMemo(
    () => (agentVersion ? { version: agentVersion } : remembered),
    [agentVersion, remembered]
  );

  const [awayMs, setAwayMs] = useState(0);
  useEffect(() => {
    setAwayMs(0);
    if (answers) return;
    const timer = window.setTimeout(() => setAwayMs(REPLACING_MS), REPLACING_MS);
    return () => window.clearTimeout(timer);
  }, [answers]);

  const recovering = snapshot?.stage === 'recovering' && !recovery;
  const [unsettled, setUnsettled] = useState(false);
  useEffect(() => {
    setUnsettled(false);
    if (!recovering) return;
    const timer = window.setTimeout(() => setUnsettled(true), REPLACING_MS);
    return () => window.clearTimeout(timer);
  }, [recovering]);

  const [installer, setInstaller] = useState(readInstaller);
  useEffect(() => {
    // Downloaded in another tab: this one stops offering the same file.
    const kept = () => setInstaller(readInstaller());
    window.addEventListener('storage', kept);
    return () => window.removeEventListener('storage', kept);
  }, []);
  const installerDownloaded = offered !== null && installer?.version === offered;

  /** A press the updater has not answered yet, and how many it refused in a row. */
  const [starting, setStarting] = useState<'download' | 'install' | null>(null);
  const [refused, setRefused] = useState(0);
  const reported = updateButtonState({
    connection,
    installedVersion: agentVersion,
    lastSeen,
    awayMs,
    checking: releaseManifest.status === 'checking',
    status,
    returnToStable,
    offeredVersion: offered,
    native:
      capabilities.includes('native-app-updates-v1') || recovery
        ? { snapshot, recovery, offered: nativeOffered, settling: recovering && !unsettled }
        : null,
    installerDownloaded,
    legacyInstalling:
      agent.state.update?.state === 'pending' || agent.state.update?.state === 'draining',
    quitFirst: windowsNeedsManualUpdate(agentRuntime?.platform, agentVersion)
  });
  const drawn = ((): UpdateButtonState | null => {
    if (!reported) return null;
    // An updater that gave up has nothing to add once its installer lies in Downloads.
    if (reported.kind === 'failed' && installerDownloaded)
      return {
        kind: 'ready',
        how: 'installer',
        version: offered,
        quitFirst: false,
        back: false
      };
    const native = 'how' in reported && reported.how === 'native';
    if (starting && (native || reported.kind === 'failed'))
      return starting === 'download'
        ? { kind: 'downloading', version: reported.version, fraction: null }
        : { kind: 'installing', version: reported.version, waiting: false, canDefer: false };
    // Refused twice, another press will not help: the installer is what is left.
    if (refused > 0 && native)
      return { kind: 'failed', version: reported.version, code: null, canRetry: refused < 2 };
    if (refused > 1 && reported.kind === 'failed') return { ...reported, canRetry: false };
    if (reported.kind === 'downloading' && reported.fraction !== null)
      return { ...reported, fraction: Math.round(reported.fraction * 100) / 100 };
    return reported;
  })();
  // The same answer keeps its identity: readers of the center are drawn when it changes.
  const key = JSON.stringify(drawn);
  const state = useMemo(() => JSON.parse(key) as UpdateButtonState | null, [key]);
  const kind = state?.kind ?? null;
  const goingBack = state !== null && 'back' in state && state.back;

  // Another build, or an updater that moved on, starts the count over.
  useEffect(() => setRefused(0), [agent.agentBuildId, offered, snapshot?.stage]);

  const installedApp = useMemo(
    () => ({
      platform: os,
      capabilities,
      toolContracts: answers && agentVersion ? agent.toolContracts : null
    }),
    [agent.toolContracts, agentVersion, answers, capabilities, os]
  );
  const missing = useMemo(() => abilitiesGained(installedApp, offered), [installedApp, offered]);

  // --- The window ---------------------------------------------------------------------------
  const [open, setOpen] = useState<{ asked: AskedAct | null } | null>(null);
  const close = useCallback(() => setOpen(null), []);
  const show = useCallback((asked: AskedAct | null = null) => setOpen({ asked }), []);
  useEffect(() => {
    // Nothing to say any more: the window does not come back by itself when there is.
    if (!kind) setOpen(null);
  }, [kind]);
  // Whoever opened the window has heard of the update today, whatever they answered.
  const heard = open !== null && kind !== null && ANSWERED_BY_UPDATE.has(kind);
  useEffect(() => {
    if (heard) void claimReminder(localDay(Date.now()));
  }, [heard]);

  const counted = useRef(new Set<string>());
  useEffect(() => {
    if (kind !== 'available' || goingBack || !offered || counted.current.has(offered)) return;
    counted.current.add(offered);
    analytics.track('update_available', {});
  }, [goingBack, kind, offered]);
  const offering = open !== null && kind === 'available';
  useEffect(() => {
    if (offering) analytics.track('update_prompt_shown', {});
  }, [offering]);

  // --- What the window and the button do ----------------------------------------------------
  const pressed = useRef(false);
  /** One press at a time; whatever the updater refuses is said by the button. */
  const drive = async (work: () => Promise<boolean>) => {
    if (pressed.current) return;
    pressed.current = true;
    let done = false;
    try {
      done = await work();
    } finally {
      pressed.current = false;
      setStarting(null);
      setRefused(count => (done ? 0 : count + 1));
    }
  };
  const can = (action: NativeUpdateAction) =>
    updater.peek()?.availableActions.includes(action) ?? false;
  const underway = () => updater.peek()?.stage === 'preparing' || can('accept');
  const start = () => {
    close();
    setStarting('download');
    void drive(async () => {
      if (!updater.peek()) await refresh();
      if (!can('prepare') && can('check')) await updater.act('check');
      // The check may have begun the download itself.
      if (underway()) return true;
      return (can('prepare') && (await updater.act('prepare'))) || underway();
    });
  };
  const install = () => {
    close();
    setStarting('install');
    void drive(() => updater.act('accept'));
  };
  const giveUp = (action: 'cancel' | 'defer') => {
    close();
    void updater.act(action);
  };

  /** «Перевірити ще раз»: which state was asked about, until it answers. */
  const [asking, setAsking] = useState<'offline' | 'unverified' | null>(null);
  const linking =
    agent.attempt !== null || agent.connection === 'checking' || agent.connection === 'connecting';
  useEffect(() => {
    if (!linking) setAsking(current => (current === 'offline' ? null : current));
  }, [linking]);
  useEffect(() => {
    if (!asking || kind === asking) return;
    setAsking(null);
    setOpen(null);
  }, [asking, kind]);
  const check = () => {
    if (kind === 'offline') {
      setAsking('offline');
      agent.reconnect('header_badge');
      return;
    }
    if (!refreshRelease) return;
    setAsking('unverified');
    void refreshRelease().finally(() =>
      setAsking(current => (current === 'unverified' ? null : current))
    );
  };

  const stepsTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(stepsTimer.current), []);
  const downloaded = (url: string) => {
    const version = offered ?? (state && 'version' in state ? state.version : null);
    close();
    if (!version) return;
    const file = decodeURIComponent(new URL(url, window.location.href).pathname.split('/').pop()!);
    const kept = { version, day: localDay(Date.now()), file: file || null };
    keepInstaller(kept);
    setInstaller(kept);
    stepsTimer.current = window.setTimeout(() => show(), STEPS_AFTER_MS);
  };
  const platform: ReleasePlatform =
    target === 'macos-arm64' || target === 'macos-x64' || target === 'windows-x64'
      ? target
      : os === 'windows'
        ? 'windows-x64'
        : 'macos-arm64';
  const file =
    (installerDownloaded && installer?.file) || releaseArtifactName(platform, offered ?? undefined);

  // --- The center other parts of the page talk to -------------------------------------------
  const press = () => {
    if (state?.kind === 'ready' && state.how === 'native') install();
    else show();
  };
  const explain = ({ subject, ability }: UpdateSubject): boolean => {
    if (!state || !ANSWERED_BY_UPDATE.has(state.kind) || goingBack) return false;
    const brought = ability ? updateBrings(ability, installedApp, offered) : null;
    if (ability && !brought) return false;
    const text = subject ?? brought?.[language];
    show(text ? { text, id: ability } : null);
    return true;
  };
  const latest = useRef({ press, explain });
  useEffect(() => {
    latest.current = { press, explain };
  });
  const value = useMemo<UpdateCenterValue>(
    () => ({
      state,
      face: state && updateFace(state, t),
      press: () => latest.current.press(),
      explain: what => latest.current.explain(what)
    }),
    [state, t]
  );
  useEffect(() => publish(value), [publish, value]);
  useEffect(() => () => publish(null), [publish]);
  useEffect(() => {
    // The menu, the badge and the app's own windows ask for the update by this one event.
    const asked = () => {
      if (!kind) return;
      show();
      void refresh();
    };
    window.addEventListener(OPEN_NATIVE_APP_UPDATE, asked);
    return () => window.removeEventListener(OPEN_NATIVE_APP_UPDATE, asked);
  }, [kind, refresh, show]);

  // --- Once a day ---------------------------------------------------------------------------
  const behind = answers && (status === 'update_available' || status === 'update_required');
  const [policy, setPolicy] = useState<UpdatePolicy | null>(null);
  useEffect(() => {
    if (!behind || policy) return;
    const supabase = getSupabaseClient();
    if (!supabase) {
      setPolicy(DEFAULT_UPDATE_POLICY);
      return;
    }
    let live = true;
    void fetchUpdatePolicy(name => supabase.rpc(name)).then(next => {
      if (live) setPolicy(next);
    });
    return () => {
      live = false;
    };
  }, [behind, policy]);
  const publishedAt = manifest?.publishedAt ?? null;
  const [since, setSince] = useState<number | null>(null);
  useEffect(() => {
    if (!behind || !agentVersion) return;
    const mark = outdatedSince(readOutdated(), agentVersion, publishedAt, Date.now());
    keepOutdated(mark);
    setSince(mark.since);
  }, [agentVersion, behind, publishedAt]);
  const missesCore = missing.some(ability => ability.core);
  const reminds = behind && policy !== null && kind !== null && REMINDED.has(kind);
  const fetchedOn = installerDownloaded ? installer?.day : null;
  useEffect(() => {
    if (!reminds || !policy) return;
    const look = async () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      const today = localDay(now);
      const due = reminderDue({
        level: updateLevel({
          status,
          installedVersion: agentVersion,
          since,
          missesCore,
          policy,
          now
        }),
        shownOn: reminderShownOn(),
        busy: pageBusy(),
        underway: fetchedOn === today,
        now
      });
      if (due && (await claimReminder(today))) show();
    };
    const timer = window.setInterval(() => void look(), REMINDER_LOOK_MS);
    return () => window.clearInterval(timer);
  }, [agentVersion, fetchedOn, missesCore, policy, reminds, show, since, status]);

  if (!open || !state) return null;
  const hasNews =
    behaviourFlag('whatsNew') &&
    (state.kind === 'available' || state.kind === 'latest') &&
    !goingBack &&
    state.version === newsVersion();
  return (
    <UpdateDialog
      state={state}
      os={os}
      installed={agentVersion}
      missing={missing}
      asked={state.kind === 'available' || state.kind === 'ready' ? open.asked : null}
      summary={localizedReleaseSummary(manifest, language)}
      file={file}
      checking={asking !== null}
      download={(label, quiet) => (
        <InstallerDownload intent="update" quiet={quiet} onDownload={downloaded}>
          {label}
        </InstallerDownload>
      )}
      act={{
        start,
        install,
        retry: () => (can('prepare') || !can('accept') ? start() : install()),
        check,
        cancel: () => giveUp('cancel'),
        defer: () => giveUp('defer')
      }}
      onLater={() => {
        analytics.track('update_dismissed', {});
        close();
      }}
      onNews={
        hasNews
          ? () => {
              close();
              openWhatsNew('window');
            }
          : undefined
      }
      onClose={close}
    />
  );
}
