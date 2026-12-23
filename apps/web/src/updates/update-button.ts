import type {
  NativeUpdateAction,
  NativeUpdateSnapshot,
  NativeUpdateStage
} from '@video-compressor/shared';
import type { ConnectionState } from '../connection';
import type { InstalledReleaseStatus } from '../release-manifest';

/**
 * 098 — what the header's update button says, for every app a page can meet.
 *
 * The button never leaves: «is mine the latest one» had no place to be asked, and an offer put
 * away once was gone for good. It is null only where the connection badge beside it already
 * speaks (no Soty was ever seen here, or the browser cannot reach the one that runs) or nothing
 * is known yet (the first look of a page still runs). The badge gives way to `offline` alone.
 */
export type UpdateButtonState =
  | { kind: 'latest'; version: string }
  /** The version is known, the newest one is not: the word «latest» would be a guess. */
  | { kind: 'unverified'; version: string }
  | {
      kind: 'available';
      how: 'native' | 'installer';
      version: string | null;
      /** This Windows app has to be quit from the tray before its installer can work. */
      quitFirst: boolean;
      /** The channel went back: the offered build is older than the installed one. */
      back: boolean;
    }
  /** `fraction` is null until the app knows the size. */
  | { kind: 'downloading'; version: string | null; fraction: number | null }
  /** Pressed already: `waiting` finishes the running work first and may still be put off. */
  | { kind: 'installing'; version: string | null; waiting: boolean; canDefer: boolean }
  /** One press or one opened file away. */
  | {
      kind: 'ready';
      how: 'native' | 'installer';
      version: string | null;
      quitFirst: boolean;
      back: boolean;
    }
  /** Without `canRetry` the updater refuses another press: only the installer is left. */
  | { kind: 'failed'; version: string | null; code: string | null; canRetry: boolean }
  | { kind: 'offline'; version: string | null };

export interface UpdateButtonInput {
  /** The standing answer (`settledConnection`), so a reconnect does not blink the button. */
  connection: ConnectionState;
  installedVersion: string | null;
  /** The last app this computer showed, when none answers now. */
  lastSeen: { version: string | null } | null;
  /** How long no app has answered; 0 while one does. */
  awayMs: number;
  /** The signed channel is still being read for the first time. */
  checking: boolean;
  status: InstalledReleaseStatus;
  /** Production was rolled back and this person is not a tester (051). */
  returnToStable: boolean;
  offeredVersion: string | null;
  /** The native updater: null where this app has none. */
  native: {
    snapshot: NativeUpdateSnapshot | null;
    recovery: boolean;
    /** The signed channel carries a native build for this computer. */
    offered: boolean;
    /** `recovering` has only begun: the Mac may still finish or undo the replacement itself. */
    settling?: boolean;
  } | null;
  /** The installer of the offered build was already downloaded from this browser. */
  installerDownloaded: boolean;
  /** An app before the native updater is replacing itself. */
  legacyInstalling: boolean;
  quitFirst: boolean;
}

const ANSWERS: ReadonlySet<ConnectionState> = new Set<ConnectionState>([
  'connected',
  'agent_update_required',
  'web_update_required',
  'entitlement_blocked'
]);
/** Soty may well be running: the badge says what stands between it and the page. */
const UNREACHED: ReadonlySet<ConnectionState> = new Set<ConnectionState>([
  'pairing_required',
  'connection_blocked'
]);
/** An app answers there, whatever it says. */
export const appAnswers = (connection: ConnectionState) => ANSWERS.has(connection);
/** A replaced app is back within a minute or two; past this it is not coming by itself. */
export const REPLACING_MS = 5 * 60_000;
const FAILED: ReadonlySet<NativeUpdateStage> = new Set<NativeUpdateStage>([
  'failed',
  'unknown',
  'recovering'
]);
const WAITING: ReadonlySet<NativeUpdateStage> = new Set<NativeUpdateStage>([
  'consented',
  'draining',
  'drained'
]);
const INSTALLING: ReadonlySet<NativeUpdateStage> = new Set<NativeUpdateStage>([
  'install_committed',
  'replacement_started',
  'replacement_committed',
  'relaunch_requested',
  'target_started',
  'native_ready'
]);

/** What the native updater itself reports, or null when it has nothing to say. */
function nativeState(
  snapshot: NativeUpdateSnapshot | null,
  recovery: boolean,
  settling: boolean,
  offeredVersion: string | null
): UpdateButtonState | null {
  const version = snapshot?.candidate?.version ?? offeredVersion;
  const can = (action: NativeUpdateAction) => snapshot?.availableActions.includes(action) ?? false;
  const failed: UpdateButtonState = {
    kind: 'failed',
    version,
    code: snapshot?.code ?? null,
    canRetry: can('prepare') || can('accept')
  };
  if (recovery) return failed;
  if (!snapshot) return null;
  // The new app answers and is only waiting to be seen: its version speaks from here on.
  if (snapshot.nativeSuccess) return null;
  // An installer opened over a replacement still in flight would meet it halfway.
  if (snapshot.stage === 'recovering' && settling)
    return { kind: 'installing', version, waiting: false, canDefer: false };
  if (FAILED.has(snapshot.stage)) return failed;
  if (snapshot.stage === 'preparing') {
    const total = snapshot.totalBytes;
    const fraction = total ? Math.min(1, Math.max(0, snapshot.downloadedBytes / total)) : null;
    return { kind: 'downloading', version, fraction };
  }
  if (WAITING.has(snapshot.stage))
    return { kind: 'installing', version, waiting: true, canDefer: can('defer') };
  if (INSTALLING.has(snapshot.stage))
    return { kind: 'installing', version, waiting: false, canDefer: false };
  if (can('accept'))
    return { kind: 'ready', how: 'native', version, quitFirst: false, back: false };
  if (can('prepare'))
    return { kind: 'available', how: 'native', version, quitFirst: false, back: false };
  return null;
}

export function updateButtonState(input: UpdateButtonInput): UpdateButtonState | null {
  const { connection, installedVersion, native, offeredVersion, quitFirst, status } = input;
  if (connection === 'checking' || connection === 'connecting') return null;
  if (UNREACHED.has(connection)) return null;

  // An app that replaces itself is away for a moment. That is the update, not a fault: the
  // last snapshot keeps speaking until the app answers again.
  const own =
    native &&
    nativeState(native.snapshot, native.recovery, native.settling ?? false, offeredVersion);
  if (!ANSWERS.has(connection) || !installedVersion) {
    if (own?.kind === 'installing' && !own.waiting && input.awayMs < REPLACING_MS) return own;
    return input.lastSeen ? { kind: 'offline', version: input.lastSeen.version } : null;
  }

  if (own) return own;
  if (input.legacyInstalling)
    return { kind: 'installing', version: offeredVersion, waiting: false, canDefer: false };
  if (input.checking) return null;
  const kind = input.installerDownloaded ? 'ready' : 'available';
  if (status === 'update_available' || status === 'update_required') {
    // The updater that has not looked yet still updates by itself: the press checks first.
    if (native?.offered)
      return {
        kind: 'available',
        how: 'native',
        version: offeredVersion,
        quitFirst: false,
        back: false
      };
    return { kind, how: 'installer', version: offeredVersion, quitFirst, back: false };
  }
  // Going back is a download on every system: no updater installs an older build.
  if (status === 'newer' && input.returnToStable)
    return { kind, how: 'installer', version: offeredVersion, quitFirst, back: true };
  // Otherwise a build newer than the channel is a tester's: there is nothing newer to take.
  if (status === 'latest' || status === 'newer')
    return { kind: 'latest', version: installedVersion };
  return { kind: 'unverified', version: installedVersion };
}
