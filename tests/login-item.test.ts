import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { LoginItemService } from '../apps/agent/src/login-item/service.js';
import { registerLoginItemRoutes } from '../apps/agent/src/login-item/routes.js';
import { advertisedCapabilities } from '../apps/agent/src/server/capabilities.js';
import type { PlatformCapabilities } from '../apps/agent/src/platform/platform.js';
import {
  LOGIN_ITEM_PREFERENCE_FILE_NAME,
  LOGIN_ITEM_STATE_FILE_NAME,
  parseAgentStartReason,
  parseLoginItemObservation,
  parseLoginItemPreference,
  parseLoginItemRequest,
  parseLoginItemState
} from '../packages/shared/src/types.js';

/**
 * «Запускати Soty під час входу»: the agent never touches the OS, it relays the person's
 * choice to the native host through `login-item.json` and reports what the host observed in
 * `login-item-state.json`. A fake host here plays the Windows tray host / macOS launcher.
 */

const directories: string[] = [];
const apps: FastifyInstance[] = [];

beforeAll(async () => {
  await Fastify({ logger: false }).close();
}, 60_000);

afterEach(async () => {
  while (apps.length) await apps.pop()?.close();
  while (directories.length) await rm(directories.pop()!, { recursive: true, force: true });
});

async function supportDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'login-item-'));
  directories.push(directory);
  return directory;
}

async function hostWrites(
  directory: string,
  status: string,
  appliedRequestId: string | null,
  detail: string | null = null
) {
  await writeFile(
    path.join(directory, LOGIN_ITEM_STATE_FILE_NAME),
    JSON.stringify({
      version: 1,
      status,
      detail,
      appliedRequestId,
      observedAt: '2026-12-21T10:00:00.000Z'
    })
  );
}

async function preferenceOn(directory: string) {
  return JSON.parse(
    await readFile(path.join(directory, LOGIN_ITEM_PREFERENCE_FILE_NAME), 'utf8')
  ) as Record<string, unknown>;
}

function service(
  directory: string,
  overrides: Partial<ConstructorParameters<typeof LoginItemService>[0]> = {}
) {
  return new LoginItemService({
    directory,
    supported: true,
    startReason: 'login',
    confirmTimeoutMs: 1_000,
    pollIntervalMs: 10,
    newRequestId: () => 'request-0001',
    ...overrides
  });
}

describe('the agent side of start-at-sign-in', () => {
  it('says unsupported, with no position, where no host serves it', async () => {
    const state = await service(await supportDirectory(), { supported: false }).state();
    expect(state).toEqual({
      supported: false,
      enabled: false,
      status: 'unsupported',
      detail: null,
      pending: false,
      startReason: 'login'
    });
  });

  it('shows what the system says, not the choice, once the host applied it', async () => {
    const directory = await supportDirectory();
    await writeFile(
      path.join(directory, LOGIN_ITEM_PREFERENCE_FILE_NAME),
      JSON.stringify({ version: 1, enabled: true, requestId: 'request-0001', changedBy: 'default' })
    );
    // Turned off in Task Manager after Soty registered itself: the switch is off, and why.
    await hostWrites(directory, 'blocked', 'request-0001', 'task-manager');
    const state = await service(directory).state();
    expect(state).toMatchObject({
      enabled: false,
      status: 'blocked',
      detail: 'task-manager',
      pending: false
    });
  });

  it('writes the choice for the host and answers once the host confirmed it', async () => {
    const directory = await supportDirectory();
    await hostWrites(directory, 'enabled', null);
    const changes: Array<{ enabled: boolean; confirmed: boolean }> = [];
    let ticks = 0;
    const subject = service(directory, {
      onChange: (_state, change) => changes.push(change),
      // The host's tick: it applies the choice on the third look.
      sleep: async () => {
        ticks += 1;
        if (ticks === 3) await hostWrites(directory, 'disabled', 'request-0001');
      }
    });
    const state = await subject.setEnabled(false);
    expect(await preferenceOn(directory)).toMatchObject({
      version: 1,
      enabled: false,
      requestId: 'request-0001',
      changedBy: 'web'
    });
    expect(state).toMatchObject({ enabled: false, status: 'disabled', pending: false });
    expect(changes).toEqual([{ enabled: false, confirmed: true }]);
  });

  it('answers pending, in the chosen position, when the host is slow', async () => {
    const directory = await supportDirectory();
    await hostWrites(directory, 'disabled', null);
    const subject = service(directory, { sleep: async () => undefined });
    const state = await subject.setEnabled(true);
    expect(state).toMatchObject({ enabled: true, status: 'disabled', pending: true });
  });

  it('treats a state file from before the host wrote one as unconfirmed', async () => {
    const directory = await supportDirectory();
    const state = await service(directory).state();
    expect(state).toMatchObject({ supported: true, pending: true });
  });
});

describe('the routes', () => {
  async function app(subject: LoginItemService) {
    const instance = Fastify({ logger: false });
    apps.push(instance);
    registerLoginItemRoutes(instance, { service: subject });
    await instance.ready();
    return instance;
  }

  it('refuses a body that carries no boolean', async () => {
    const instance = await app(service(await supportDirectory()));
    const response = await instance.inject({
      method: 'POST',
      url: '/api/login-item',
      payload: { enabled: 'true' }
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: 'LOGIN_ITEM_INVALID' });
  });

  it('says 501 rather than storing a choice nobody will apply', async () => {
    const directory = await supportDirectory();
    const instance = await app(service(directory, { supported: false }));
    const response = await instance.inject({
      method: 'POST',
      url: '/api/login-item',
      payload: { enabled: true }
    });
    expect(response.statusCode).toBe(501);
    await expect(
      readFile(path.join(directory, LOGIN_ITEM_PREFERENCE_FILE_NAME), 'utf8')
    ).rejects.toThrow();
  });

  it('serves the state the page draws its switch from', async () => {
    const directory = await supportDirectory();
    await hostWrites(directory, 'enabled', null);
    const instance = await app(service(directory));
    const response = await instance.inject({ method: 'GET', url: '/api/login-item' });
    expect(parseLoginItemState(response.json())).toMatchObject({
      supported: true,
      enabled: true,
      status: 'enabled',
      startReason: 'login'
    });
  });
});

describe('the shared vocabulary', () => {
  it('parses only what the hosts write', () => {
    expect(parseLoginItemRequest({ enabled: true })).toEqual({
      ok: true,
      value: { enabled: true }
    });
    expect(parseLoginItemRequest([])).toEqual({ ok: false, error: 'LOGIN_ITEM_INVALID' });
    expect(parseLoginItemPreference({ version: 1, enabled: true, requestId: 'x' })).toBeNull();
    expect(
      parseLoginItemPreference({
        version: 2,
        enabled: true,
        requestId: 'abcdefgh',
        changedBy: 'web'
      })
    ).toBeNull();
    expect(
      parseLoginItemObservation({ version: 1, status: 'enabled', detail: 'something-new' })
    ).toMatchObject({ status: 'enabled', detail: 'unknown', appliedRequestId: null });
    expect(parseLoginItemObservation({ version: 1, status: 'maybe' })).toBeNull();
    expect(parseAgentStartReason('login')).toBe('login');
    expect(parseAgentStartReason('C:\\Windows')).toBe('unknown');
  });

  it('advertises login-item-v1 only under a host that serves it', () => {
    const base: PlatformCapabilities = {
      nativeFilePicker: true,
      directoryIntake: true,
      revealInFileManager: true,
      indexedFileSearch: true,
      shellContextMenuIntegration: false,
      processPause: true
    };
    expect(advertisedCapabilities(base)).not.toContain('login-item-v1');
    expect(advertisedCapabilities({ ...base, loginItem: false })).not.toContain('login-item-v1');
    expect(advertisedCapabilities({ ...base, loginItem: true })).toContain('login-item-v1');
  });
});

describe('the macOS launcher registers itself as a login item', () => {
  it('uses SMAppService.mainApp, applies only Soty-made choices, and is on by default only for releases', async () => {
    const controller = await readFile('packaging/MenuBar/LoginItem.swift', 'utf8');
    const launcher = await readFile('packaging/Launcher.swift', 'utf8');
    expect(controller).toContain('import ServiceManagement');
    expect(controller).toContain('SMAppService.mainApp');
    // A removal in System Settings stays removed: at start only an unapplied choice is applied.
    expect(controller).toContain(
      'if preference.requestId != readAppliedRequestId() { apply(preference) } else { observe(preference.requestId) }'
    );
    expect(controller).toContain('case .requiresApproval:');
    expect(controller).toContain('keyAELaunchedAsLogInItem');
    expect(launcher).toContain(
      'enabledByDefault: releaseChannel == "stable" && effectiveSupportDirectoryName == supportDirectoryName'
    );
    expect(launcher).toContain('"AGENT_LOGIN_ITEM": loginItem == nil ? "0" : "1"');
    expect(launcher).toContain('"AGENT_START_REASON": restartingAgent ? "restart" : startReason');
    expect(launcher).toContain(
      'if let self, self.lockFD >= 0, !self.isTerminating { self.loginItem?.poll() }'
    );
    // The file names the agent reads are the ones the launcher writes.
    expect(controller).toContain(
      `static let preferenceFileName = "${LOGIN_ITEM_PREFERENCE_FILE_NAME}"`
    );
    expect(controller).toContain(`static let stateFileName = "${LOGIN_ITEM_STATE_FILE_NAME}"`);
    const windows = await readFile('packaging/windows/SotyAgentHost/LoginItem.cs', 'utf8');
    expect(windows).toContain(`PreferenceFileName = "${LOGIN_ITEM_PREFERENCE_FILE_NAME}"`);
    expect(windows).toContain(`StateFileName = "${LOGIN_ITEM_STATE_FILE_NAME}"`);
  });
});
