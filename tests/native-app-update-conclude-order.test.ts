/**
 * The end of an update attempt and the admission of new work.
 *
 * A page that reads «failed», «deferred» or «cancelled» may ask for work in the same
 * instant. The qualification of 08.12.2026 (tampered-archive, a hosted Mac under load) sent
 * an upload 25 ms after «failed» and got UPDATE_PENDING: the agent had published the state
 * and was still writing the receipt that lifts its hold on new work.
 *
 * Each test parks the step that sat between the two and looks from the outside, the way a
 * page does: what `/api/app-update` says, whether a request for work is admitted, and what
 * the stream was told.
 */
import Fastify from 'fastify';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NativeAppUpdateService } from '../apps/agent/src/update/service';
import { AgentUpdateCoordinator, AppUpdateError } from '../apps/agent/src/update/coordinator';
import { ChannelHub } from '../apps/agent/src/server/sse';
import { DiagnosticsLog } from '../apps/agent/src/server/diagnostics-log';
import { PowerGovernor } from '../apps/agent/src/power/governor';
import {
  PRODUCTION_SITE_ORIGIN,
  releaseManifestSigningPayload
} from '../packages/shared/src/release';
import type { NativeUpdateSnapshot } from '../packages/shared/src/native-app-updates';
import { nativeSnapshot } from './support/native-app-updates';
import { removeTemporaryDirectory } from './support/temp-dir';
import { waitFor } from './support/wait';

const native = vi.hoisted(() => ({
  request: vi.fn(),
  /** Runs before the receipt of a release is written. */
  beforeRelease: null as null | (() => Promise<void>)
}));
vi.mock('../apps/agent/src/update/native-bridge', () => ({
  NativeUpdateBridge: class {
    request(...args: unknown[]) {
      return native.request(...args);
    }
  }
}));
vi.mock('../apps/agent/src/update/receipt', async importOriginal => {
  const real = await importOriginal<typeof import('../apps/agent/src/update/receipt')>();
  return {
    ...real,
    writeUpdateReceipt: async (...args: Parameters<typeof real.writeUpdateReceipt>) => {
      if (args[1].stage === 'released') await native.beforeRelease?.();
      return real.writeUpdateReceipt(...args);
    }
  };
});

// The readback of a committed install lists the updater's helper processes with `ps`; how
// long that takes on a loaded Mac is not what these tests are about.
vi.mock('../apps/agent/src/platform/platform', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/agent/src/platform/platform')>()),
  nativeUpdateHelperPids: async () => []
}));

/** A step the test holds still: whoever calls `park` waits there until `release`. */
function parked() {
  let release!: () => void;
  const released = new Promise<void>(done => {
    release = done;
  });
  const step = {
    reached: false,
    release,
    park: async () => {
      step.reached = true;
      await released;
    }
  };
  return step;
}

/** The stream, as a subscribed page hears it: each stage, and whether work was admitted then. */
class ToldHub extends ChannelHub {
  readonly told: Array<{ stage: string; admitting: boolean }> = [];
  constructor(private readonly admitting: () => boolean) {
    super();
  }
  override hasListeners() {
    return true;
  }
  override publish(_name: string, event: unknown) {
    const state = (event as { state?: NativeUpdateSnapshot | null }).state;
    if (state) this.told.push({ stage: state.stage, admitting: this.admitting() });
  }
}

async function stand() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'soty-conclude-order-'));
  const power = new PowerGovernor();
  const control = {
    /** Work that keeps the attempt draining, so its hold stays uncommitted. */
    busy: false,
    /** The reply to «drained» never arrives: the attempt fails before its commit. */
    loseDrained: false,
    /** The native side takes a defer and its answer never arrives. */
    loseDeferReply: false,
    /** The native side cannot start its updater: nothing is handed to the installer. */
    refuseInstall: false,
    /** Runs after the native side has failed the attempt and before it answers. */
    beforeFailedReply: null as null | (() => Promise<void>),
    /** Runs before the manifest of the freshness read arrives (every read after the first). */
    beforeFreshRead: null as null | (() => Promise<void>),
    readbacks: 0,
    offers: 0
  };
  const barrier = new AgentUpdateCoordinator(
    { busy: () => control.busy, flush: async () => {}, pauseAdmission: () => () => {} },
    ms => ms
  );
  const hub = new ToldHub(() => barrier.accepting());
  let state = nativeSnapshot();
  state.candidate!.archive.sha256 = createHash('sha256').update('hello').digest('hex');
  state.candidateId = `${state.candidate!.target}:${state.candidate!.archive.sha256}`;
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const manifest = {
    schemaVersion: 1,
    channel: 'stable',
    version: '9.0.0',
    buildNumber: '999',
    buildId: '9.0.0+999',
    nativeUpdates: { 'macos-arm64': state.candidate },
    signature: ''
  };
  manifest.signature = sign('sha256', Buffer.from(releaseManifestSigningPayload(manifest)), {
    key: keys.privateKey,
    dsaEncoding: 'ieee-p1363'
  }).toString('base64url');
  let reads = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      if (++reads > 1) await control.beforeFreshRead?.();
      return new Response(JSON.stringify(manifest));
    })
  );
  const step = (change: Partial<NativeUpdateSnapshot>) => {
    state = { ...state, revision: state.revision + 1, ...change };
    return state;
  };
  native.request.mockImplementation(
    async (action: string, payload: Record<string, unknown> = {}) => {
      if (action === 'hello')
        return {
          state,
          manifestURL: `${PRODUCTION_SITE_ORIGIN}/.well-known/wishly/stable.json`,
          publicKey: keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
          channel: 'stable',
          target: 'macos-arm64'
        };
      if (action === 'receipts') return { records: [] };
      if (action === 'pending') {
        control.readbacks++;
        return { state, installerReady: false, handoffStarted: false };
      }
      if (action === 'offer') control.offers++;
      if (action === 'command') {
        const answer = step({ stage: payload.action === 'accept' ? 'consented' : 'deferred' });
        if (payload.action === 'defer' && control.loseDeferReply)
          throw new AppUpdateError('APP_UPDATE_NATIVE_UNAVAILABLE');
        return answer;
      }
      if (action === 'draining') return step({ stage: 'draining', lastProvenStage: 'draining' });
      if (action === 'drained') {
        if (control.loseDrained) throw new AppUpdateError('APP_UPDATE_NATIVE_UNAVAILABLE');
        return step({ stage: 'drained', lastProvenStage: 'drained' });
      }
      if (action === 'install') {
        if (control.refuseInstall) {
          step({ stage: 'failed', code: 'APP_UPDATE_INSTALL_FAILED' });
          throw new AppUpdateError('APP_UPDATE_INSTALL_FAILED');
        }
        return step({ stage: 'install_committed' });
      }
      if (action === 'failed') {
        const failed = step({
          stage: 'failed',
          code: payload.code as NativeUpdateSnapshot['code']
        });
        await control.beforeFailedReply?.();
        return failed;
      }
      return state;
    }
  );
  const service = new NativeAppUpdateService({
    host: {
      socketPath: path.join(directory, 'host.sock'),
      receiptDirectory: directory,
      token: 'private',
      launcherPid: 1,
      bundleRoot: '/Soty.app'
    },
    barrier,
    power,
    hub,
    origins: new Set(),
    bootId: '10000000-0000-4000-8000-000000000010',
    buildId: '8.0.0+998',
    sourceRevision: 'b'.repeat(40),
    toolsReady: () => true,
    diagnostics: new DiagnosticsLog(),
    exitForUpdate: async () => {
      throw new Error('must not exit');
    }
  });
  const app = Fastify();
  service.register(app);
  // Any tool's request for new work: a mutation under /api, behind the same admission.
  app.post('/api/work', async () => ({ admitted: true }));
  await service.start();
  const stage = async () =>
    (await app.inject({ url: '/api/app-update' })).json<NativeUpdateSnapshot>().stage;
  return {
    control,
    stage,
    work: async () => (await app.inject({ method: 'POST', url: '/api/work' })).statusCode,
    command: (action: 'accept' | 'defer') =>
      app.inject({
        method: 'POST',
        url: `/api/app-update/${action}`,
        payload: {
          schemaVersion: 1,
          idempotencyKey: randomUUID(),
          expectedRevision: state.revision,
          candidateId: state.candidateId
        }
      }),
    reaches: (wanted: string) =>
      waitFor(async () => (await stage()) === wanted, {
        timeoutMs: 3000,
        describe: `the stage «${wanted}»`
      }),
    /** One whole readback made after this call: what it had to say, it has said. */
    async readback() {
      const before = control.readbacks;
      await waitFor(() => control.readbacks > before, {
        timeoutMs: 3000,
        describe: 'a readback of the native state'
      });
    },
    /** The native side changes its state on its own, as Sparkle does. */
    native(change: Partial<NativeUpdateSnapshot>) {
      step(change);
    },
    told: (wanted: string) => hub.told.filter(entry => entry.stage === wanted),
    async close() {
      await service.close();
      await power.shutdown();
      await app.close();
      await removeTemporaryDirectory(directory);
    }
  };
}

afterEach(() => {
  native.beforeRelease = null;
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('the end of an update attempt is shown after its hold on new work is gone', () => {
  it('admits work from the first request after an install the updater refused', async () => {
    const page = await stand();
    try {
      expect((await page.command('accept')).statusCode).toBe(202);
      await page.reaches('install_committed');
      expect(await page.work()).toBe(409);

      const receipt = parked();
      native.beforeRelease = receipt.park;
      // Sparkle refuses the archive and hands nothing to the installer.
      page.native({ stage: 'failed', code: 'APP_UPDATE_INSTALL_FAILED' });
      await waitFor(() => receipt.reached, {
        timeoutMs: 3000,
        describe: 'the receipt of the release'
      });
      // The receipt is still being written and the hold is on: nobody may read «failed» yet.
      expect(await page.stage()).toBe('install_committed');
      expect(await page.work()).toBe(409);

      receipt.release();
      await page.reaches('failed');
      expect(await page.work()).toBe(200);
      expect(page.told('failed')).toEqual([{ stage: 'failed', admitting: true }]);
    } finally {
      await page.close();
    }
  });

  it('does not hide a refused install when the receipt of the release cannot be written', async () => {
    const page = await stand();
    try {
      expect((await page.command('accept')).statusCode).toBe(202);
      await page.reaches('install_committed');

      let refusals = 1;
      native.beforeRelease = async () => {
        if (refusals-- > 0) throw new Error('ENOSPC');
      };
      page.native({ stage: 'failed', code: 'APP_UPDATE_INSTALL_FAILED' });
      // Without a receipt the hold stays, and the page is still told what happened.
      await page.reaches('failed');
      expect(page.told('failed')).toEqual([{ stage: 'failed', admitting: false }]);
      // The next readback writes the receipt and lifts the hold.
      await waitFor(async () => (await page.work()) === 200, {
        timeoutMs: 3000,
        describe: 'work admitted once the receipt was written'
      });
    } finally {
      await page.close();
    }
  });

  it('admits work from the first request after an install the native side could not start', async () => {
    const page = await stand();
    try {
      page.control.refuseInstall = true;
      expect((await page.command('accept')).statusCode).toBe(202);
      await page.reaches('failed');
      expect(await page.work()).toBe(200);
      // The proof read and the failure report both say «failed»: never with the hold on.
      expect(page.told('failed').map(entry => entry.admitting)).not.toContain(false);
    } finally {
      await page.close();
    }
  });

  it('admits work from the first request after a defer', async () => {
    const page = await stand();
    try {
      page.control.busy = true;
      expect((await page.command('accept')).statusCode).toBe(202);
      await page.reaches('draining');
      expect(await page.work()).toBe(409);

      const receipt = parked();
      native.beforeRelease = receipt.park;
      const answered = page.command('defer');
      await waitFor(() => receipt.reached, { describe: 'the receipt of the release' });
      // The native side already says so, and a readback hears it while the hold is on.
      await page.readback();
      expect(await page.stage()).toBe('draining');
      expect(await page.work()).toBe(409);

      receipt.release();
      expect((await answered).statusCode).toBe(202);
      expect(await page.stage()).toBe('deferred');
      expect(await page.work()).toBe(200);
      expect(page.told('deferred')).toEqual([{ stage: 'deferred', admitting: true }]);
    } finally {
      await page.close();
    }
  });

  it('keeps a defer unseen while the freshness read of its attempt comes back', async () => {
    const page = await stand();
    try {
      const fresh = parked();
      page.control.beforeFreshRead = fresh.park;
      expect((await page.command('accept')).statusCode).toBe(202);
      await waitFor(() => fresh.reached, { describe: 'the freshness read before the commit' });
      expect(await page.stage()).toBe('drained');

      const receipt = parked();
      native.beforeRelease = receipt.park;
      const answered = page.command('defer');
      await waitFor(() => receipt.reached, { describe: 'the receipt of the release' });
      // The freshness read ends now and asks the native side, which answers «deferred».
      const offers = page.control.offers;
      fresh.release();
      await waitFor(() => page.control.offers > offers, {
        describe: 'the offer of the freshness read'
      });
      expect(await page.stage()).toBe('drained');
      expect(await page.work()).toBe(409);

      receipt.release();
      expect((await answered).statusCode).toBe(202);
      expect(await page.stage()).toBe('deferred');
      expect(await page.work()).toBe(200);
      expect(page.told('deferred')).toEqual([{ stage: 'deferred', admitting: true }]);
    } finally {
      await page.close();
    }
  });

  it('lifts the hold of a defer whose answer never reached the agent', async () => {
    const page = await stand();
    try {
      page.control.busy = true;
      expect((await page.command('accept')).statusCode).toBe(202);
      await page.reaches('draining');

      page.control.loseDeferReply = true;
      expect((await page.command('defer')).statusCode).toBe(409);
      // The attempt is over on the native side; the readback hears it and ends it here too.
      await page.reaches('deferred');
      expect(await page.work()).toBe(200);
      expect(page.told('deferred')).toEqual([{ stage: 'deferred', admitting: true }]);
    } finally {
      await page.close();
    }
  });

  it('admits work from the first request after an attempt that failed before its commit', async () => {
    const page = await stand();
    try {
      page.control.loseDrained = true;
      const reply = parked();
      page.control.beforeFailedReply = reply.park;
      expect((await page.command('accept')).statusCode).toBe(202);
      await waitFor(() => reply.reached, { describe: 'the failure recorded by the native side' });
      // The native side has failed the attempt; its answer to the agent is still on the way,
      // and the readback is the first to hear of it.
      await page.readback();
      expect(await page.stage()).toBe('draining');
      expect(await page.work()).toBe(409);

      reply.release();
      await page.reaches('failed');
      expect(await page.work()).toBe(200);
      expect(page.told('failed')).toEqual([{ stage: 'failed', admitting: true }]);
    } finally {
      await page.close();
    }
  });
});
