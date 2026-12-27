import type {
  NativeUpdateAction,
  NativeUpdateSnapshot,
  NativeUpdateStage
} from '@video-compressor/shared';
import { compareProductVersions } from '@video-compressor/shared';
import { APP_ABILITIES, abilitiesGained, type AppAbility } from '../../updates/app-abilities';
import { updateButtonState, type UpdateButtonState } from '../../updates/update-button';
import { updateLevel, type UpdateLevel, type UpdatePolicy } from '../../updates/update-reminder';

/**
 * The world of the update mock (098): a pretend computer, a pretend release and a calendar.
 * What the button says, how loud it is and why comes from the product's own functions; only
 * their inputs are invented here.
 */
export const OFFERED = '1.8.6';
export const DAY_MS = 24 * 60 * 60_000;
const TODAY = new Date(2026, 11, 23, 11).getTime();

export type Os = 'macos' | 'windows';
export type Version = '1.7.2' | '1.8.2' | '1.8.5' | '1.8.6';
export type Step =
  'rest' | 'downloading' | 'prepared' | 'waiting' | 'installing' | 'failed' | 'broken';

export interface World {
  os: Os;
  version: Version;
  running: boolean;
  /** Soty was never on this computer. */
  never: boolean;
  manifestRead: boolean;
  step: Step;
  fraction: number;
  /** The day of the calendar below the installer was downloaded on. */
  downloadedOn: number | null;
  /** The Mac app has its own updater. */
  native: boolean;
  /** Production went back to the build before this one. */
  rolledBack: boolean;
  /** Days this app has been behind. */
  behind: number;
  /** Days the person has moved through in the mock. */
  day: number;
}

export const START: World = {
  os: 'macos',
  version: '1.8.2',
  running: true,
  never: false,
  manifestRead: true,
  step: 'rest',
  fraction: 0,
  downloadedOn: null,
  native: true,
  rolledBack: false,
  behind: 2,
  day: 0
};

const V182 = {
  teamWorkspace: 3,
  teamCleanDelivery: 1,
  teamFolderDelivery: 1,
  teamUploadTrim: 1,
  teamRestitchParallel: 1
};
/** What each published app announced, read from its release tag. */
const CONTRACTS: Record<Version, Record<string, number>> = {
  '1.7.2': { teamWorkspace: 2, teamCleanDelivery: 1 },
  '1.8.2': V182,
  '1.8.5': V182,
  '1.8.6': { ...V182, reinsert: 1, inserts: 1, insertBlur: 1 }
};

/** The mock's release brings what the line has and no published version does yet. */
const ABILITIES: readonly AppAbility[] = APP_ABILITIES.map(ability =>
  ability.since === null ? { ...ability, since: OFFERED } : ability
);

function capabilities(world: World): string[] {
  const list = ['native-app-updates-v1'];
  if (world.os === 'macos' && compareProductVersions(world.version, '1.8.4') !== -1)
    list.push('finder-compression');
  if (world.version === OFFERED) list.push('compressor-end-video-v1');
  return list;
}

export const now = (world: World) => TODAY + world.day * DAY_MS;

export function missing(world: World): AppAbility[] {
  return abilitiesGained(
    {
      platform: world.os,
      capabilities: capabilities(world),
      toolContracts: CONTRACTS[world.version]
    },
    OFFERED,
    ABILITIES
  );
}

const STAGES: Record<Step, NativeUpdateStage> = {
  rest: 'offered',
  downloading: 'preparing',
  prepared: 'prepared',
  waiting: 'draining',
  installing: 'replacement_started',
  failed: 'failed',
  broken: 'unknown'
};

/** What the Mac app answers at each step (`Coordinator.swift`). */
const ACTIONS: Record<Step, NativeUpdateAction[]> = {
  rest: ['prepare'],
  downloading: ['cancel'],
  prepared: ['accept', 'defer'],
  waiting: ['defer'],
  installing: [],
  failed: ['prepare'],
  broken: []
};

function snapshot(world: World): NativeUpdateSnapshot | null {
  if (world.version === OFFERED) return null;
  const stage = STAGES[world.step];
  return {
    schemaVersion: 1,
    installationId: 'mock',
    revision: 1,
    operationId: null,
    attemptId: null,
    candidateId: null,
    candidate: null,
    stage,
    lastProvenStage: stage,
    code: world.step === 'failed' ? 'APP_UPDATE_DISK_FULL' : null,
    downloadedBytes: Math.round(world.fraction * 100),
    totalBytes: 100,
    nativeSuccess: false,
    uiSuccess: false,
    availableActions: ACTIONS[world.step],
    automaticDownload: false
  };
}

const installed = (world: World) => world.running && !world.never;

export const quitFirst = (world: World) =>
  world.os === 'windows' && compareProductVersions(world.version, '1.8.5') === -1;

function status(world: World) {
  if (!world.manifestRead) return 'unknown' as const;
  if (world.rolledBack) return 'newer' as const;
  return world.version === OFFERED ? ('latest' as const) : ('update_available' as const);
}

export function buttonOf(world: World): UpdateButtonState | null {
  return updateButtonState({
    connection: installed(world) ? 'connected' : 'not_installed_or_not_running',
    installedVersion: installed(world) ? world.version : null,
    lastSeen: world.never ? null : { version: world.version },
    awayMs: 0,
    checking: false,
    returnToStable: world.rolledBack,
    status: status(world),
    offeredVersion: !world.manifestRead ? null : world.rolledBack ? '1.8.5' : OFFERED,
    native:
      world.os === 'macos' && world.native && world.manifestRead
        ? { snapshot: snapshot(world), recovery: false, offered: true }
        : null,
    installerDownloaded: world.downloadedOn !== null,
    legacyInstalling: world.os === 'windows' && world.step === 'installing',
    quitFirst: quitFirst(world)
  });
}

export function levelOf(world: World, policy: UpdatePolicy): UpdateLevel {
  if (!installed(world)) return 'none';
  return updateLevel({
    status: status(world),
    installedVersion: world.version,
    since: TODAY - world.behind * DAY_MS,
    missesCore: missing(world).some(ability => ability.core),
    policy,
    now: now(world)
  });
}
