import { AGENT_API_VERSION } from '@video-compressor/shared';
// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The real `AgentProvider`, with the local app, the shared stream and the account check
 * played by hand. What is under test is the owner of the connection state: that a lost
 * stream becomes `disconnected`, that a recovered one is believed only after health and
 * the snapshot were re-read, that a rejected token re-pairs in place, and that an attempt
 * can neither hang nor swallow a second press (032 US1, US2).
 */
const fake = vi.hoisted(() => {
  type Connect = () => Promise<unknown>;
  const state = {
    connect: (async () => {
      throw new Error('CONNECTION_FAILED');
    }) as Connect,
    connectCalls: 0,
    retire: (async () => ({ cleared: true })) as () => Promise<unknown>,
    handshake: (async () => null) as () => Promise<string | null>,
    entitlement: (async () => ({
      enforced: true,
      entitled: true,
      reason: 'active'
    })) as () => Promise<unknown>,
    stream: {
      watchers: [] as Array<
        (status: { open: boolean; reason?: string; shutdownFor?: string }) => void
      >,
      configured: [] as Array<unknown>,
      restarts: 0,
      resumes: 0,
      open: false
    },
    pairing: {
      listeners: [] as Array<() => void>,
      token: 'a'.repeat(64)
    },
    requestFailures: [] as Array<(kind: string) => void>,
    pairingBudget: 2
  };
  return state;
});

vi.mock('../apps/web/src/api/client.js', () => ({
  agentUrl: 'http://127.0.0.1:43120',
  requestBody: () => fake.retire(),
  agentInstallAwaitingPairing: () => false,
  agentKnown: () => true,
  agentProvenAlive: (error: unknown) => Boolean((error as { agentAlive?: boolean })?.agentAlive),
  markAgentSeen: () => {},
  claimAutomaticPairing: () => {
    fake.pairingBudget -= 1;
    return fake.pairingBudget >= 0;
  },
  releaseAutomaticPairing: () => {},
  pairWithAgent: () => {},
  toolEventUrl: () => 'http://127.0.0.1:43120/api/events?token=x',
  connect: () => {
    fake.connectCalls += 1;
    return fake.connect();
  },
  onRequestFailure: (listener: (kind: string) => void) => {
    fake.requestFailures.push(listener);
    return () => {};
  },
  onPairingToken: (listener: () => void) => {
    fake.pairing.listeners.push(listener);
    return () => {};
  }
}));

vi.mock('../apps/web/src/api/pairing-token.js', () => ({
  handshakeForToken: () => fake.handshake(),
  hasPendingPairingToken: () => false,
  pairingToken: () => fake.pairing.token,
  storePairingToken: (value: string) => {
    const changed = value !== fake.pairing.token;
    fake.pairing.token = value;
    if (changed) for (const listener of fake.pairing.listeners) listener();
    return changed;
  },
  verifyPairingToken: async () => false,
  onPairingToken: (listener: () => void) => {
    fake.pairing.listeners.push(listener);
    return () => {};
  }
}));

vi.mock('../apps/web/src/api/stream-client.js', () => ({
  DEFAULT_HEARTBEAT_MS: 15000,
  streamClient: {
    configure: (config: unknown) => fake.stream.configured.push(config),
    subscribe: () => () => {},
    watchConnection: (listener: (status: { open: boolean; reason?: string }) => void) => {
      fake.stream.watchers.push(listener);
      return () => {};
    },
    restart: () => {
      fake.stream.restarts += 1;
    },
    isOpen: () => fake.stream.open,
    isAlive: () => fake.stream.open,
    resume: () => {
      fake.stream.resumes += 1;
    }
  }
}));

vi.mock('../apps/web/src/api/entitlement.js', () => ({
  ensureAgentEntitlement: () => fake.entitlement()
}));

vi.mock('../apps/web/src/release-manifest.js', () => ({
  loadStableReleaseManifest: async () => null,
  installedReleaseStatus: () => 'unknown'
}));

import { AgentProvider, useAgent } from '../apps/web/src/AgentContext.js';
import { onAgentLinked } from '../apps/web/src/api/agent-link.js';
import { analytics } from '../apps/web/src/analytics/service.js';

class PairingRequired extends Error {
  readonly agentAlive = true;
  constructor() {
    super('PAIRING_REQUIRED');
  }
}

function healthy(overrides: Record<string, unknown> = {}) {
  return {
    state: { jobs: [], running: false, revision: 7 },
    version: '1.2.5',
    buildId: 'b1',
    instanceId: 'run-1',
    platform: 'macos',
    channel: 'stable',
    apiVersion: AGENT_API_VERSION,
    capabilities: ['event-stream'],
    toolContracts: { compressor: 1 },
    entitlement: { enforced: true, entitled: true, reason: 'active' },
    heartbeatMs: 15000,
    update: null,
    ...overrides
  };
}

function Probe() {
  const agent = useAgent();
  return (
    <div>
      <span data-testid="connection">{agent.connection}</span>
      <span data-testid="reason">{agent.reason ?? 'none'}</span>
      <span data-testid="attempt">
        {agent.attempt
          ? `${agent.attempt.trigger}:${agent.attempt.joined ? 'joined' : 'solo'}`
          : 'idle'}
      </span>
      <span data-testid="revision">{agent.state.revision ?? 0}</span>
      <span data-testid="instance">{agent.lastKnownAgent?.instanceId ?? 'none'}</span>
      <span data-testid="account">{agent.accountCheckPending ? 'pending' : 'ok'}</span>
      <button onClick={() => agent.reconnect('team_shell')}>reconnect</button>
    </div>
  );
}

const streamStatus = (status: { open: boolean; reason?: string; shutdownFor?: string }) => {
  fake.stream.open = status.open;
  for (const watcher of fake.stream.watchers) watcher(status);
};

const text = (id: string) => screen.getByTestId(id).textContent;

describe('the owner of the connection state', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    fake.retire = async () => ({ cleared: true });
    fake.connectCalls = 0;
    fake.connect = async () => healthy();
    fake.handshake = async () => null;
    fake.entitlement = async () => ({ enforced: true, entitled: true, reason: 'active' });
    fake.stream.watchers.length = 0;
    fake.stream.configured.length = 0;
    fake.stream.restarts = 0;
    fake.stream.open = false;
    fake.pairing.listeners.length = 0;
    fake.pairing.token = 'a'.repeat(64);
    fake.requestFailures.length = 0;
    fake.pairingBudget = 2;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function boot() {
    render(
      <AgentProvider>
        <Probe />
      </AgentProvider>
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(text('connection')).toBe('connected');
    streamStatus({ open: true });
  }

  it('drains stored logout before handing a new signed entitlement to native', async () => {
    const key = 'soty.native-retirement.v1.11111111-1111-4111-8111-111111111111';
    localStorage.setItem(key, '22222222-2222-4222-8222-222222222222');
    const order: string[] = [];
    fake.connect = async () => healthy();
    fake.retire = async () => {
      order.push('retire');
      fake.connect = async () =>
        healthy({ entitlement: { enforced: true, entitled: false, reason: 'missing' } });
      return { cleared: true };
    };
    fake.entitlement = async () => {
      order.push('publish');
      expect(localStorage.getItem(key)).toBeNull();
      fake.connect = async () => healthy();
      return { enforced: true, entitled: true, reason: 'active' };
    };
    await boot();
    expect(order).toEqual(['retire', 'publish']);
  });

  it('retries stored retirement even when reconnect health still says entitled', async () => {
    const key = 'soty.native-retirement.v1.11111111-1111-4111-8111-111111111111';
    localStorage.setItem(key, '22222222-2222-4222-8222-222222222222');
    let calls = 0;
    fake.retire = async () => {
      calls++;
      return { cleared: false };
    };
    await boot();
    expect(calls).toBe(1);
    expect(localStorage.getItem(key)).toBeNull();
  });

  it('gives analytics the agent instance and its own platform after a health read (031 FR-053)', async () => {
    const setAgentContext = vi.spyOn(analytics, 'setAgentContext');
    try {
      await boot();
      expect(setAgentContext).toHaveBeenLastCalledWith(
        expect.objectContaining({ instanceId: 'run-1', platform: 'macos', version: '1.2.5' })
      );
    } finally {
      setAgentContext.mockRestore();
    }
  });

  it('places an agent without a platform field by its capabilities, or not at all', async () => {
    const setAgentContext = vi.spyOn(analytics, 'setAgentContext');
    try {
      fake.connect = async () =>
        healthy({ platform: undefined, capabilities: ['event-stream', 'finder-image-conversion'] });
      await boot();
      expect(setAgentContext).toHaveBeenLastCalledWith(
        expect.objectContaining({ instanceId: 'run-1', platform: 'macos' })
      );
      cleanup();
      setAgentContext.mockClear();
      fake.connect = async () => healthy({ platform: undefined });
      await boot();
      expect(setAgentContext).toHaveBeenLastCalledWith(
        expect.objectContaining({ instanceId: 'run-1', platform: null })
      );
    } finally {
      setAgentContext.mockRestore();
    }
  });

  it('hands the stream a token it reads at every connection', async () => {
    await boot();
    const config = fake.stream.configured.at(-1) as { token: () => string; heartbeatMs: number };
    expect(typeof config.token).toBe('function');
    expect(config.token()).toBe('a'.repeat(64));
    expect(config.heartbeatMs).toBe(15000);
  });

  it('notices a lost stream after the grace, and believes a recovery only after re-reading', async () => {
    await boot();
    fake.connect = async () => {
      throw new Error('CONNECTION_FAILED');
    };
    await act(async () => {
      streamStatus({ open: false, reason: 'network' });
      await vi.advanceTimersByTimeAsync(2_000);
    });
    // Inside the grace nothing is said: a wifi handover is not a lost application.
    expect(text('connection')).toBe('connected');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });
    expect(text('connection')).toBe('disconnected');
    expect(text('reason')).toBe('not_running');

    // The stream client reconnects on its own and reports open; that alone does not make
    // the page "connected" — a socket against a process with a different token or
    // entitlement would look exactly the same. Health and the snapshot decide.
    await act(async () => {
      streamStatus({ open: true });
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(text('connection')).toBe('disconnected');

    fake.connect = async () => healthy({ instanceId: 'run-2', state: { jobs: [], revision: 1 } });
    // The grace (3 s) and then the first retry (4 s): the next check lands healthy.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_100);
    });
    expect(text('connection')).toBe('connected');
    expect(text('reason')).toBe('none');
    // A restarted local app counts from zero: its lower revision is the newer snapshot.
    expect(text('revision')).toBe('1');
    expect(text('instance')).toBe('run-2');
  });

  it('re-pairs in place when the stream is refused for its token, then restarts the stream', async () => {
    await boot();
    fake.connect = async () => {
      throw new PairingRequired();
    };
    // The local app minted a new token; once the handshake has delivered it, the
    // app answers again.
    fake.handshake = async () => {
      fake.connect = async () => healthy({ instanceId: 'run-3' });
      return 'b'.repeat(64);
    };
    await act(async () => {
      streamStatus({ open: false, reason: 'unauthorized' });
      await vi.advanceTimersByTimeAsync(10);
    });
    // Storing the token notifies the listener, which restarts the stream and
    // re-establishes against the new token — in place, with no navigation.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(fake.pairing.token).toBe('b'.repeat(64));
    expect(fake.stream.restarts).toBeGreaterThanOrEqual(1);
    expect(text('connection')).toBe('connected');
    expect(text('instance')).toBe('run-3');
  });

  it('checks again when a token arrives during an attempt that read none (beta cold start)', async () => {
    // The first attempt reads no token and is answered with PAIRING_REQUIRED only
    // after the fragment token has been proven and stored mid-flight. The handshake
    // then hands back that same token, which changes nothing — before the fix nobody
    // asked again and the page said "Looking for Soty…" for good.
    fake.pairing.token = '';
    let release: () => void = () => {};
    fake.connect = () =>
      new Promise((_resolve, reject) => {
        release = () => reject(new PairingRequired());
      });
    fake.handshake = async () => 'c'.repeat(64);
    render(
      <AgentProvider>
        <Probe />
      </AgentProvider>
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(text('attempt')).toBe('boot:solo');
    await act(async () => {
      fake.pairing.token = 'c'.repeat(64);
      fake.connect = async () => healthy({ instanceId: 'run-cold' });
      for (const listener of fake.pairing.listeners) listener();
      release();
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(text('connection')).toBe('connected');
    expect(text('instance')).toBe('run-cold');
  });

  it('never lets an attempt hang, and lets a second press join the first', async () => {
    fake.connect = () => new Promise(() => {});
    render(
      <AgentProvider>
        <Probe />
      </AgentProvider>
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(text('attempt')).toBe('boot:solo');
    await act(async () => {
      screen.getByText('reconnect').click();
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(text('attempt')).toBe('boot:joined');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_100);
    });
    expect(text('attempt')).toBe('idle');
    expect(text('reason')).toBe('timeout');
    // And the next press starts a fresh attempt instead of being swallowed.
    fake.connect = async () => healthy();
    await act(async () => {
      screen.getByText('reconnect').click();
      await vi.advanceTimersByTimeAsync(20);
    });
    expect(text('connection')).toBe('connected');
  });

  it('treats an unreachable account check as pending with a slow retry, not as a verdict', async () => {
    fake.connect = async () =>
      healthy({ entitlement: { enforced: true, entitled: false, reason: 'expired' } });
    fake.entitlement = async () => {
      throw new Error('ENTITLEMENT_UNAVAILABLE');
    };
    render(
      <AgentProvider>
        <Probe />
      </AgentProvider>
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(text('connection')).toBe('entitlement_blocked');
    expect(text('reason')).toBe('account_check_unavailable');
    const calls = fake.connectCalls;
    fake.entitlement = async () => ({ enforced: true, entitled: true, reason: 'active' });
    fake.connect = async () => healthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_100);
    });
    expect(fake.connectCalls).toBeGreaterThan(calls);
    expect(text('connection')).toBe('connected');
  });

  it('re-checks when a request is refused while the page believes it is connected', async () => {
    const track = vi.spyOn(analytics, 'track').mockImplementation(() => {});
    await boot();
    track.mockClear();
    const calls = fake.connectCalls;
    fake.connect = async () => healthy({ instanceId: 'run-4' });
    await act(async () => {
      for (const listener of fake.requestFailures) listener('connection_failed');
      await vi.advanceTimersByTimeAsync(20);
    });
    expect(fake.connectCalls).toBe(calls + 1);
    expect(text('instance')).toBe('run-4');
    expect(track).toHaveBeenCalledWith(
      'link_inconsistency',
      expect.objectContaining({
        flow_id: expect.any(String),
        link_transport: 'request',
        error_code: 'connection_failed',
        link_stream_open: true
      })
    );
    expect(JSON.stringify(track.mock.calls)).not.toContain('a'.repeat(64));
  });

  it('runs the retry that is due at once when a request is refused for its token with the link down', async () => {
    // perf-bench, 2026-12-07: Soty was killed and started again while a batch of catalogs was
    // being made. It answered the page's requests with 401 — the token from before the restart —
    // which is proof that it was back; the page went on waiting for its slow retry, up to
    // fifteen seconds away, and the batch stood still.
    await boot();
    fake.connect = async () => {
      throw new Error('CONNECTION_FAILED');
    };
    await act(async () => {
      streamStatus({ open: false, reason: 'network' });
      // The grace, then the two quick retries: the next one is fifteen seconds away.
      await vi.advanceTimersByTimeAsync(3_100 + 4_100 + 4_100);
    });
    expect(text('connection')).toBe('disconnected');
    const linked = vi.fn();
    const off = onAgentLinked(linked);
    // Soty is back: it answers, and refuses the token it no longer shares with this browser.
    const fresh = 'b'.repeat(64);
    fake.connect = async () => {
      if (fake.pairing.token !== fresh) throw new PairingRequired();
      return healthy({ instanceId: 'run-5' });
    };
    fake.handshake = async () => fresh;
    const calls = fake.connectCalls;
    // A request that reached nobody proves nothing, and starts nothing.
    await act(async () => {
      for (const listener of fake.requestFailures) listener('connection_failed');
      await vi.advanceTimersByTimeAsync(20);
    });
    expect(fake.connectCalls).toBe(calls);
    expect(text('connection')).toBe('disconnected');
    // A 401 is an answer.
    await act(async () => {
      for (const listener of fake.requestFailures) listener('unauthorized');
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(fake.pairing.token).toBe(fresh);
    expect(text('connection')).toBe('connected');
    expect(text('instance')).toBe('run-5');
    // Work that waited for Soty with a wait of its own is told, once.
    expect(linked).toHaveBeenCalledTimes(1);
    // A later check that finds the link as it was says nothing.
    const checked = fake.connectCalls;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
      for (const listener of fake.requestFailures) listener('connection_failed');
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(fake.connectCalls).toBe(checked + 1);
    expect(text('connection')).toBe('connected');
    expect(linked).toHaveBeenCalledTimes(1);
    off();
  });

  it('leaves a refused pairing to the person, however often a request is refused for its token', async () => {
    await boot();
    // Soty refuses the token, and the handshake has no other to give: twice, and the budget
    // for pairing without being asked is spent.
    fake.pairingBudget = 0;
    fake.connect = async () => {
      throw new PairingRequired();
    };
    await act(async () => {
      streamStatus({ open: false, reason: 'unauthorized' });
      await vi.advanceTimersByTimeAsync(3_100);
    });
    expect(text('connection')).toBe('pairing_required');
    const calls = fake.connectCalls;
    await act(async () => {
      for (const listener of fake.requestFailures) listener('unauthorized');
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(fake.connectCalls).toBe(calls);
    expect(text('connection')).toBe('pairing_required');
  });

  it('reports a failing link once while the page keeps retrying, then its recovery', async () => {
    // Backend audit 2026-11-20: a tab open with Soty not running reported the same failed
    // check every fifteen seconds. The reporter is tested on its own in link-analytics; this
    // is the wiring — one reporter for the page, fed by every attempt.
    const track = vi.spyOn(analytics, 'track').mockImplementation(() => {});
    fake.connect = async () => {
      throw new Error('CONNECTION_FAILED');
    };
    render(
      <AgentProvider>
        <Probe />
      </AgentProvider>
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    // Two fast retries and three slow ones.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_100 + 4_100 + 3 * 15_100);
    });
    expect(fake.connectCalls).toBeGreaterThanOrEqual(5);
    const checks = () =>
      track.mock.calls
        .filter(([name]) => String(name).startsWith('link_check_'))
        .map(([name, props]) => {
          const p = props as Record<string, unknown>;
          return `${String(name)}:${String(p.link_trigger ?? p.outcome)}`;
        });
    expect(checks()).toEqual(['link_check_started:boot', 'link_check_completed:failure']);

    fake.connect = async () => healthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_100);
    });
    expect(text('connection')).toBe('connected');
    expect(checks()).toEqual([
      'link_check_started:boot',
      'link_check_completed:failure',
      'link_check_started:retry',
      'link_check_completed:success'
    ]);
    track.mockRestore();
  });

  it('reports the background retry a Reconnect joined, even when it fails like the last one', async () => {
    const track = vi.spyOn(analytics, 'track').mockImplementation(() => {});
    fake.connect = async () => {
      throw new Error('CONNECTION_FAILED');
    };
    render(
      <AgentProvider>
        <Probe />
      </AgentProvider>
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    track.mockClear();
    // The next retry hangs long enough for a press to land on it, then fails as before.
    let fail!: () => void;
    fake.connect = () =>
      new Promise((_resolve, reject) => {
        fail = () => reject(new Error('CONNECTION_FAILED'));
      });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_100);
    });
    expect(text('attempt')).toBe('retry:solo');
    expect(track.mock.calls.filter(([name]) => String(name).startsWith('link_check_'))).toEqual([]);
    await act(async () => {
      screen.getByText('reconnect').click();
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(text('attempt')).toBe('retry:joined');
    await act(async () => {
      fail();
      await vi.advanceTimersByTimeAsync(10);
    });
    const reported = track.mock.calls.filter(([name]) => String(name).startsWith('link_check_'));
    expect(reported.map(([name]) => name)).toEqual(['link_check_started', 'link_check_completed']);
    const clicked = track.mock.calls.find(([name]) => name === 'reconnect_clicked');
    // The click, the start and the answer are one flow.
    expect((reported[0]![1] as { flow_id: string }).flow_id).toBe(
      (clicked![1] as { flow_id: string }).flow_id
    );
    expect((reported[1]![1] as { flow_id: string }).flow_id).toBe(
      (clicked![1] as { flow_id: string }).flow_id
    );
    track.mockRestore();
  });

  /** The breaks analytics was told of, in order. */
  const breaks = (track: { mock: { calls: unknown[][] } }) =>
    track.mock.calls
      .filter(([name]) => name === 'link_lost' || name === 'link_recovered')
      .map(([name, props]) => ({ name, ...(props as Record<string, unknown>) }));

  const refuse = async () => {
    throw new Error('CONNECTION_FAILED');
  };

  it('does not call one refused request a loss when Soty answers the check', async () => {
    const track = vi.spyOn(analytics, 'track').mockImplementation(() => {});
    await boot();
    await act(async () => {
      for (const listener of fake.requestFailures) listener('connection_failed');
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(text('connection')).toBe('connected');
    expect(breaks(track)).toEqual([]);
    track.mockRestore();
  });

  it('keeps the link when a check runs out of time while the stream is being heard', async () => {
    const track = vi.spyOn(analytics, 'track').mockImplementation(() => {});
    await boot();
    fake.connect = async () => {
      throw new Error('TIMEOUT');
    };
    await act(async () => {
      for (const listener of fake.requestFailures) listener('connection_failed');
      await vi.advanceTimersByTimeAsync(9_000);
    });
    expect(text('connection')).toBe('connected');
    expect(breaks(track)).toEqual([]);
    track.mockRestore();
  });

  it('says nothing about a restart that is over within the grace, and starts waiting work', async () => {
    const track = vi.spyOn(analytics, 'track').mockImplementation(() => {});
    await boot();
    const linked = vi.fn();
    const off = onAgentLinked(linked);
    const shown: Array<string | null> = [];
    fake.connect = refuse;
    await act(async () => {
      streamStatus({ open: false, reason: 'network' });
      for (const listener of fake.requestFailures) listener('connection_failed');
      await vi.advanceTimersByTimeAsync(900);
    });
    shown.push(text('connection'));
    // Back, with a token this browser does not have yet.
    const fresh = 'b'.repeat(64);
    fake.connect = async () => {
      if (fake.pairing.token !== fresh) throw new PairingRequired();
      return healthy({ instanceId: 'run-2' });
    };
    fake.handshake = () => new Promise(resolve => setTimeout(() => resolve(fresh), 300));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    shown.push(text('connection'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    shown.push(text('connection'));
    expect(shown).toEqual(['connected', 'connected', 'connected']);
    expect(text('instance')).toBe('run-2');
    expect(breaks(track)).toEqual([]);
    expect(linked).toHaveBeenCalledTimes(1);
    off();
    track.mockRestore();
  });

  it('reports a real break as one pair with one flow, a reason and its whole length', async () => {
    const track = vi.spyOn(analytics, 'track').mockImplementation(() => {});
    await boot();
    fake.connect = refuse;
    await act(async () => {
      streamStatus({ open: false, reason: 'network' });
      await vi.advanceTimersByTimeAsync(500);
      for (const listener of fake.requestFailures) listener('connection_failed');
      await vi.advanceTimersByTimeAsync(9_500);
    });
    expect(text('connection')).toBe('disconnected');
    fake.connect = async () => healthy({ instanceId: 'run-2' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(text('connection')).toBe('connected');
    const seen = breaks(track);
    expect(seen.map(value => value.name)).toEqual(['link_lost', 'link_recovered']);
    const [lost, recovered] = seen as [Record<string, unknown>, Record<string, unknown>];
    expect(lost).toMatchObject({ link_transport: 'stream', link_reason: 'not_running' });
    expect(recovered).toMatchObject({
      flow_id: lost.flow_id,
      link_transport: 'stream',
      link_reason: 'not_running',
      recovery_mode: 'auto',
      instance_changed: true
    });
    expect(recovered.duration_ms).toBeGreaterThanOrEqual(10_000);
    track.mockRestore();
  });

  it('is not disturbed by another tab taking the stream, or by a busy answer', async () => {
    const track = vi.spyOn(analytics, 'track').mockImplementation(() => {});
    await boot();
    for (const reason of ['replaced', 'throttled']) {
      await act(async () => {
        streamStatus({ open: false, reason });
        await vi.advanceTimersByTimeAsync(4_000);
      });
      expect(text('connection')).toBe('connected');
    }
    expect(breaks(track)).toEqual([]);
    track.mockRestore();
  });

  it('says Soty is updating when Soty said so, for as long as an update takes', async () => {
    const track = vi.spyOn(analytics, 'track').mockImplementation(() => {});
    await boot();
    fake.connect = refuse;
    await act(async () => {
      streamStatus({ open: false, reason: 'shutdown', shutdownFor: 'update' });
      await vi.advanceTimersByTimeAsync(8_000);
    });
    expect(text('connection')).toBe('disconnected');
    expect(text('reason')).toBe('update_in_progress');
    expect(breaks(track)).toEqual([
      expect.objectContaining({ name: 'link_lost', link_reason: 'update_in_progress' })
    ]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4 * 60_000);
    });
    expect(text('reason')).toBe('not_running');
    track.mockRestore();
  });

  it('reads Soty again after the tab was put away, although the stream is open again', async () => {
    await boot();
    const linked = vi.fn();
    const off = onAgentLinked(linked);
    await act(async () => {
      streamStatus({ open: false, reason: 'parked' });
      await vi.advanceTimersByTimeAsync(120_000);
    });
    // Restarted meanwhile: its queue counts from zero again.
    fake.connect = async () => healthy({ instanceId: 'run-2', state: { jobs: [], revision: 1 } });
    await act(async () => {
      streamStatus({ open: true });
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pageshow'));
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(text('instance')).toBe('run-2');
    expect(text('revision')).toBe('1');
    expect(linked).toHaveBeenCalledTimes(1);
    off();
  });

  it('comes back as soon as the stream opens, not when the slow retry is due', async () => {
    await boot();
    fake.connect = refuse;
    await act(async () => {
      streamStatus({ open: false, reason: 'network' });
      await vi.advanceTimersByTimeAsync(12_000);
    });
    expect(text('connection')).toBe('disconnected');
    fake.connect = async () => healthy();
    await act(async () => {
      streamStatus({ open: true });
      await vi.advanceTimersByTimeAsync(20);
    });
    expect(text('connection')).toBe('connected');
  });

  it('repairs a token that was refused too often, as one that was refused', async () => {
    await boot();
    const fresh = 'b'.repeat(64);
    fake.connect = async () => {
      if (fake.pairing.token !== fresh)
        throw Object.assign(new Error('TOO_MANY_ATTEMPTS'), { status: 429 });
      return healthy({ instanceId: 'run-2' });
    };
    fake.handshake = async () => fresh;
    await act(async () => {
      for (const listener of fake.requestFailures) listener('connection_failed');
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(text('connection')).toBe('connected');
    expect(text('instance')).toBe('run-2');
  });

  it('waits out the grace for a token another tab is fetching', async () => {
    const track = vi.spyOn(analytics, 'track').mockImplementation(() => {});
    await boot();
    fake.pairingBudget = 0;
    fake.connect = async () => {
      throw new PairingRequired();
    };
    await act(async () => {
      streamStatus({ open: false, reason: 'unauthorized' });
      await vi.advanceTimersByTimeAsync(1_500);
    });
    expect(text('connection')).toBe('connected');
    fake.connect = async () => healthy({ instanceId: 'run-2' });
    await act(async () => {
      fake.pairing.token = 'b'.repeat(64);
      for (const listener of fake.pairing.listeners) listener();
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(text('instance')).toBe('run-2');
    expect(breaks(track)).toEqual([]);
    track.mockRestore();
  });

  it('notices by itself that the Soty it asked to update is updated', async () => {
    fake.connect = async () => healthy({ apiVersion: AGENT_API_VERSION - 1 });
    render(
      <AgentProvider>
        <Probe />
      </AgentProvider>
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(text('connection')).toBe('agent_update_required');
    fake.connect = async () => healthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_100);
    });
    expect(text('connection')).toBe('connected');
  });

  it('checks the link when the tab comes back, but not when it is already live', async () => {
    await boot();
    const calls = fake.connectCalls;
    await act(async () => {
      window.dispatchEvent(new Event('pageshow'));
      await vi.advanceTimersByTimeAsync(600);
    });
    // Connected with an open stream: nothing to do.
    expect(fake.connectCalls).toBe(calls);

    fake.stream.open = false;
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(fake.connectCalls).toBe(calls + 1);
  });
});
