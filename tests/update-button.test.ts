import { describe, expect, it } from 'vitest';
import type { NativeUpdateSnapshot, NativeUpdateStage } from '@video-compressor/shared';
import { fetchUpdatePolicy } from '../apps/web/src/lib/update-policy';
import { updateBrings } from '../apps/web/src/updates/app-abilities';
import { updateButtonState, type UpdateButtonInput } from '../apps/web/src/updates/update-button';
import { DEFAULT_UPDATE_POLICY } from '../apps/web/src/updates/update-reminder';

const base: UpdateButtonInput = {
  connection: 'connected',
  installedVersion: '1.8.2',
  lastSeen: null,
  status: 'update_available',
  offeredVersion: '1.8.5',
  native: null,
  installerDownloaded: false,
  legacyInstalling: false,
  quitFirst: false
};
const state = (input: Partial<UpdateButtonInput>) => updateButtonState({ ...base, ...input });

function snapshot(
  stage: NativeUpdateStage,
  extra: Partial<NativeUpdateSnapshot> = {}
): NativeUpdateSnapshot {
  return {
    schemaVersion: 1,
    installationId: 'installation',
    revision: 1,
    operationId: null,
    attemptId: null,
    candidateId: null,
    candidate: null,
    stage,
    lastProvenStage: stage,
    code: null,
    downloadedBytes: 0,
    totalBytes: null,
    nativeSuccess: false,
    uiSuccess: false,
    availableActions: [],
    automaticDownload: false,
    ...extra
  };
}
const mac = (
  stage: NativeUpdateStage,
  extra?: Partial<NativeUpdateSnapshot>,
  input: Partial<UpdateButtonInput> = {}
) =>
  state({ native: { snapshot: snapshot(stage, extra), recovery: false, offered: true }, ...input });

describe('the update button on any app (098)', () => {
  it('says the version is the latest one only when the channel was read', () => {
    expect(state({ status: 'latest', installedVersion: '1.8.5' })).toEqual({
      kind: 'latest',
      version: '1.8.5'
    });
    expect(state({ status: 'newer', installedVersion: '1.8.6' })?.kind).toBe('latest');
    expect(state({ status: 'unknown' })).toEqual({ kind: 'unverified', version: '1.8.2' });
    expect(state({ status: 'development' })?.kind).toBe('unverified');
  });

  it('offers Windows a file, then its opening, and says to quit the old app first', () => {
    expect(state({ quitFirst: true })).toEqual({
      kind: 'available',
      how: 'installer',
      version: '1.8.5',
      quitFirst: true
    });
    expect(state({ installerDownloaded: true })).toMatchObject({ kind: 'ready', how: 'installer' });
  });

  it('follows the Mac updater from the offer to the restart', () => {
    expect(mac('idle')).toMatchObject({ kind: 'available', how: 'native' });
    expect(mac('offered', { availableActions: ['prepare'] })).toMatchObject({ kind: 'available' });
    expect(mac('preparing')).toMatchObject({ kind: 'downloading', fraction: null });
    expect(mac('preparing', { downloadedBytes: 42, totalBytes: 100 })).toMatchObject({
      kind: 'downloading',
      fraction: 0.42
    });
    expect(mac('prepared', { availableActions: ['accept', 'defer'] })).toMatchObject({
      kind: 'ready',
      how: 'native'
    });
    expect(mac('draining')).toMatchObject({ kind: 'installing', waiting: true });
    expect(mac('replacement_started')).toMatchObject({ kind: 'installing', waiting: false });
  });

  it('names a failure with its code, also when the updater itself is broken', () => {
    expect(mac('failed', { code: 'APP_UPDATE_DISK_FULL' })).toMatchObject({
      kind: 'failed',
      code: 'APP_UPDATE_DISK_FULL'
    });
    expect(state({ native: { snapshot: null, recovery: true, offered: true } })).toMatchObject({
      kind: 'failed',
      version: '1.8.5'
    });
  });

  it('lets the new version speak once it answers', () => {
    expect(
      mac('native_ready', { nativeSuccess: true }, { status: 'latest', installedVersion: '1.8.5' })
    ).toEqual({ kind: 'latest', version: '1.8.5' });
  });

  it('keeps «installing» while the app is away replacing itself', () => {
    expect(mac('replacement_started', {}, { connection: 'disconnected' })).toMatchObject({
      kind: 'installing'
    });
    // Asked, but not yet replaced: an app that vanished now is simply not running.
    expect(
      mac('draining', {}, { connection: 'disconnected', lastSeen: { version: '1.8.2' } })
    ).toEqual({ kind: 'offline', version: '1.8.2' });
  });

  it('says «not running» only on a computer that has had Soty', () => {
    const gone = { connection: 'not_installed_or_not_running', installedVersion: null } as const;
    expect(state({ ...gone, lastSeen: { version: '1.8.2' } })).toEqual({
      kind: 'offline',
      version: '1.8.2'
    });
    expect(state(gone)).toBeNull();
    expect(state({ connection: 'checking' })).toBeNull();
  });

  it('still offers the update to an app too old for this page', () => {
    expect(state({ connection: 'agent_update_required', status: 'update_required' })?.kind).toBe(
      'available'
    );
  });
});

describe('the reason at the moment of an action (098)', () => {
  const old = { platform: 'windows', capabilities: [], toolContracts: { teamWorkspace: 2 } };
  it('says «update» only when the offered version really brings the ability', () => {
    expect(updateBrings('space-storage', old, '1.8.5')?.id).toBe('space-storage');
    expect(updateBrings('reinsert', old, '1.8.5')).toBeNull();
    expect(updateBrings('finder-actions', old, '1.8.5')).toBeNull();
  });
});

describe('the reminder policy from the server (098)', () => {
  it('reads the row, and reminds by the defaults when there is none to read', async () => {
    const answer = (data: unknown, error: unknown = null) =>
      fetchUpdatePolicy(() => Promise.resolve({ data, error }));
    expect(await answer({ remindBelow: '1.8.0', remindAfterDays: 7 })).toEqual({
      remindBelow: '1.8.0',
      remindAfterDays: 7
    });
    expect(await answer(null, { code: 'PGRST202' })).toEqual(DEFAULT_UPDATE_POLICY);
    expect(await answer(null)).toEqual(DEFAULT_UPDATE_POLICY);
    expect(await fetchUpdatePolicy(() => Promise.reject(new Error('offline')))).toEqual(
      DEFAULT_UPDATE_POLICY
    );
  });
});
