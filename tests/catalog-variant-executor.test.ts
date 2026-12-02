import { expect, it, vi } from 'vitest';
import {
  CatalogVariantExecutor,
  type CatalogVariantSnapshot,
  type CatalogVariantAuthority,
  type CatalogVariantObservation
} from '../apps/agent/src/team-bridge/catalog-variant-executor';
const id = (n: number) => '47000000-0000-4000-8000-' + String(n).padStart(12, '0');
function fixture(count = 5) {
  let stored: CatalogVariantSnapshot = {
    setId: id(1),
    revision: 0,
    children: Array.from({ length: count }, (_, index) => ({
      index,
      requestId: id(10 + index),
      operationId: null,
      state: 'queued',
      outputId: null
    }))
  };
  const authority: CatalogVariantAuthority = {
    load: vi.fn(async () => structuredClone(stored)),
    save: vi.fn(async (rev, next) => {
      if (rev !== stored.revision) return false;
      stored = structuredClone(next);
      return true;
    }),
    reconcile: vi.fn(async () => ({ kind: 'unknown' as const })),
    admit: vi.fn(async c => ({ operationId: id(50 + c.index) })),
    execute: vi.fn(async c => ({ outputId: id(100 + c.index) }))
  };
  return { authority, read: () => stored, executor: new CatalogVariantExecutor(authority) };
}
it('registers five distinct outputs sequentially with persisted original identities and monotonic K/N', async () => {
  const x = fixture(),
    progress: number[] = [];
  const result = await x.executor.run(new AbortController().signal, k => progress.push(k));
  expect(result.children.map(c => c.outputId)).toEqual([100, 101, 102, 103, 104].map(id));
  expect(progress).toEqual([0, 1, 2, 3, 4, 5]);
  expect(x.authority.execute).toHaveBeenCalledTimes(5);
  await x.executor.run(new AbortController().signal);
  expect(x.authority.execute).toHaveBeenCalledTimes(5);
});
it('reconciles an unknown upload after restart without executing another copy', async () => {
  const x = fixture(1);
  vi.mocked(x.authority.execute).mockRejectedValueOnce(Error('lost reply'));
  await expect(x.executor.run(new AbortController().signal)).rejects.toThrow('lost reply');
  expect(x.read().children[0]!.state).toBe('unknown');
  vi.mocked(x.authority.reconcile).mockResolvedValueOnce({
    kind: 'registered',
    outputId: id(100),
    operationId: id(50)
  });
  const restarted = new CatalogVariantExecutor(x.authority);
  expect((await restarted.run(new AbortController().signal)).children[0]!.state).toBe('registered');
  expect(x.authority.execute).toHaveBeenCalledTimes(1);
});
it('does not restart an unknown upload without authoritative absence', async () => {
  const x = fixture(1);
  vi.mocked(x.authority.execute).mockRejectedValueOnce(Error('lost reply'));
  await expect(x.executor.run(new AbortController().signal)).rejects.toThrow();
  await expect(x.executor.run(new AbortController().signal)).rejects.toThrow(
    'PROCESS_RESULT_UNCERTAIN'
  );
  expect(x.authority.execute).toHaveBeenCalledTimes(1);
});
it('refuses work after a failed revision CAS', async () => {
  const x = fixture();
  vi.mocked(x.authority.save).mockResolvedValueOnce(false);
  await expect(x.executor.run(new AbortController().signal)).rejects.toThrow(
    'PROCESS_RESULT_UNCERTAIN'
  );
  expect(x.authority.execute).not.toHaveBeenCalled();
});
it('retains registered output when cancellation races with registration and starts no next child', async () => {
  const x = fixture(),
    controller = new AbortController();
  vi.mocked(x.authority.execute).mockImplementationOnce(async () => {
    controller.abort();
    return { outputId: id(100) };
  });
  await expect(x.executor.run(controller.signal)).rejects.toThrow('PROCESS_CANCELED');
  expect(x.read().children[0]!.state).toBe('registered');
  expect(x.authority.execute).toHaveBeenCalledTimes(1);
});
it('reports bounded registered progress without claiming catalog publication and ignores observer failure', async () => {
  const x = fixture(1),
    events: unknown[] = [];
  const executor = new CatalogVariantExecutor(x.authority, event => {
    events.push(event);
    if (event.stage === 'processing') throw Error('observer failed');
  });
  await executor.run(new AbortController().signal);
  expect(events).toContainEqual({
    setId: id(1),
    childRequestId: id(10),
    childOperationId: id(50),
    stage: 'registered',
    ready: 1,
    total: 1
  });
  expect(events).toContainEqual({ setId: id(1), stage: 'ready', ready: 1, total: 1 });
});
it('reads a lost admission acknowledgement by original request identity before any new process is started', async () => {
  const x = fixture(1);
  vi.mocked(x.authority.admit).mockRejectedValueOnce(Error('lost admission'));
  await expect(x.executor.run(new AbortController().signal)).rejects.toThrow('lost admission');
  expect(x.authority.execute).not.toHaveBeenCalled();
  vi.mocked(x.authority.reconcile).mockResolvedValueOnce({
    kind: 'registered',
    operationId: id(50),
    outputId: id(100)
  });
  await x.executor.run(new AbortController().signal);
  expect(x.authority.admit).toHaveBeenCalledTimes(1);
  expect(x.authority.execute).not.toHaveBeenCalled();
});

it('keeps unknown diagnostic causes bounded and separates request from admitted operation', async () => {
  const x = fixture(1),
    events: unknown[] = [];
  vi.mocked(x.authority.execute).mockRejectedValueOnce(
    Error('https://private-provider/path?token=secret')
  );
  const executor = new CatalogVariantExecutor(x.authority, event => events.push(event));
  await expect(executor.run(new AbortController().signal)).rejects.toThrow();
  expect(events).toContainEqual(
    expect.objectContaining({
      stage: 'unknown',
      childRequestId: id(10),
      childOperationId: id(50),
      errorCode: 'PROCESS_RESULT_UNCERTAIN'
    })
  );
  expect(JSON.stringify(events)).not.toContain('private-provider');
});
it('says which step of a variant failed: the admission, the process or the checkpoint', async () => {
  // Production 2026-11-26: the journal said PROCESS_RESULT_UNCERTAIN for a request with no
  // operation and nothing else; that the server had refused the admission took its own logs.
  const observed = async (arrange: (x: ReturnType<typeof fixture>) => void) => {
    const x = fixture(1),
      events: CatalogVariantObservation[] = [];
    arrange(x);
    const executor = new CatalogVariantExecutor(x.authority, event => events.push(event), [0]);
    await expect(executor.run(new AbortController().signal)).rejects.toThrow();
    return events.find(event => event.stage === 'unknown')!;
  };
  const admit = await observed(x =>
    vi.mocked(x.authority.admit).mockRejectedValueOnce(Error('PROCESS_RESULT_UNCERTAIN'))
  );
  expect(admit).toMatchObject({ step: 'admit', errorCode: 'PROCESS_RESULT_UNCERTAIN' });
  expect(admit.childOperationId).toBeUndefined();
  expect(
    await observed(x =>
      vi.mocked(x.authority.execute).mockRejectedValueOnce(Error('SOURCE_CHANGED'))
    )
  ).toMatchObject({ step: 'process', errorCode: 'SOURCE_CHANGED', childOperationId: id(50) });
  // The process succeeded and the save of its registration was refused.
  expect(
    await observed(x => {
      const save = vi.mocked(x.authority.save).getMockImplementation()!;
      let calls = 0;
      vi.mocked(x.authority.save).mockImplementation(async (revision, next) =>
        ++calls === 3 ? false : save(revision, next)
      );
    })
  ).toMatchObject({ step: 'checkpoint', errorCode: 'PROCESS_RESULT_UNCERTAIN' });
  // A variant that went through carries no step.
  const x = fixture(1),
    events: CatalogVariantObservation[] = [];
  await new CatalogVariantExecutor(x.authority, event => events.push(event)).run(
    new AbortController().signal
  );
  expect(events.some(event => 'step' in event)).toBe(false);
});
it('re-runs a variant the server requeued after a proven failure, under its new identity', async () => {
  // 1.4.3: a failed video used to stay unknown forever and bury the whole set.
  let stored: CatalogVariantSnapshot = {
    setId: id(1),
    revision: 4,
    children: [
      { index: 0, requestId: id(10), operationId: id(50), state: 'registered', outputId: id(100) },
      { index: 1, requestId: id(11), operationId: id(51), state: 'unknown', outputId: null }
    ]
  };
  const events: CatalogVariantObservation[] = [];
  const authority: CatalogVariantAuthority = {
    load: vi.fn(async () => structuredClone(stored)),
    save: vi.fn(async (rev, next) => {
      if (rev !== stored.revision) return false;
      stored = structuredClone(next);
      return true;
    }),
    reconcile: vi.fn(async () => {
      // The server retired the failed identity and requeued the variant.
      stored = {
        ...stored,
        revision: stored.revision + 1,
        children: [
          stored.children[0]!,
          { index: 1, requestId: id(21), operationId: null, state: 'queued', outputId: null }
        ]
      };
      return { kind: 'unknown' as const, retry: { attempt: 1 } };
    }),
    admit: vi.fn(async () => ({ operationId: id(61) })),
    execute: vi.fn(async () => ({ outputId: id(101) }))
  };
  const result = await new CatalogVariantExecutor(authority, event => events.push(event)).run(
    new AbortController().signal
  );
  expect(result.children[1]).toEqual({
    index: 1,
    requestId: id(21),
    operationId: id(61),
    state: 'registered',
    outputId: id(101)
  });
  expect(vi.mocked(authority.admit).mock.calls[0]![0]).toMatchObject({
    requestId: id(21),
    operationId: null
  });
  expect(authority.execute).toHaveBeenCalledTimes(1);
  expect(events.find(event => event.stage === 'retrying')).toMatchObject({
    childRequestId: id(21),
    retryAttempt: 1
  });
});
it('stays unknown when a claimed retry is not what the authority snapshot shows', async () => {
  const x = fixture(1);
  vi.mocked(x.authority.execute).mockRejectedValueOnce(Error('lost reply'));
  await expect(x.executor.run(new AbortController().signal)).rejects.toThrow('lost reply');
  // The reply says "retry", but the stored variant still carries its old operation.
  vi.mocked(x.authority.reconcile).mockResolvedValueOnce({
    kind: 'unknown',
    retry: { attempt: 1 }
  });
  await expect(
    new CatalogVariantExecutor(x.authority).run(new AbortController().signal)
  ).rejects.toThrow('PROCESS_RESULT_UNCERTAIN');
  expect(x.authority.execute).toHaveBeenCalledTimes(1);
});

// Production 2026-11-26..12-03: 229 variants were admitted on the server while the computer
// read «no answer», left the set, and the server gave each up as silent fifteen minutes later.
const NO_WAIT = [0, 0, 0, 0, 0];
function recovering(count = 1) {
  const x = fixture(count),
    events: CatalogVariantObservation[] = [],
    order: string[] = [];
  for (const name of ['admit', 'reconcile', 'execute'] as const) {
    const original = vi.mocked(x.authority[name]).getMockImplementation()!;
    vi.mocked(x.authority[name]).mockImplementation((async (...args: unknown[]) => {
      order.push(name);
      return (original as (...a: unknown[]) => unknown)(...args);
    }) as never);
  }
  const executor = new CatalogVariantExecutor(x.authority, event => events.push(event), NO_WAIT);
  const lose = (name: 'admit' | 'reconcile', code: string, times = 1) => {
    const base = vi.mocked(x.authority[name]).getMockImplementation()!;
    let left = times;
    vi.mocked(x.authority[name]).mockImplementation((async (...args: unknown[]) => {
      if (left > 0) {
        left -= 1;
        order.push(name);
        throw Error(code);
      }
      return (base as (...a: unknown[]) => unknown)(...args);
    }) as never);
  };
  return { ...x, events, order, executor, lose };
}
it.each(['BACKEND_UNREACHABLE', 'PROCESS_RESULT_UNCERTAIN', 'DRIVE_UNAVAILABLE'])(
  'continues the operation the server already holds when the admission reply was lost (%s)',
  async code => {
    const x = recovering();
    x.lose('admit', code);
    vi.mocked(x.authority.reconcile).mockImplementationOnce(async () => {
      x.order.push('reconcile');
      return { kind: 'admitted', operationId: id(77) };
    });
    const result = await x.executor.run(new AbortController().signal);
    // The server is asked what it holds before anything else, and no second admission is made.
    expect(x.order).toEqual(['admit', 'reconcile', 'execute']);
    expect(vi.mocked(x.authority.execute).mock.calls[0]![0]).toMatchObject({
      requestId: id(10),
      operationId: id(77)
    });
    expect(result.children[0]).toMatchObject({ state: 'registered', operationId: id(77) });
    expect(x.events.some(event => event.stage === 'unknown')).toBe(false);
  }
);
it('admits again under the same request only after the server says it holds nothing', async () => {
  const x = recovering();
  x.lose('admit', 'BACKEND_UNREACHABLE');
  vi.mocked(x.authority.reconcile).mockImplementationOnce(async () => {
    x.order.push('reconcile');
    return { kind: 'absent' };
  });
  await x.executor.run(new AbortController().signal);
  expect(x.order).toEqual(['admit', 'reconcile', 'admit', 'execute']);
  const admissions = vi.mocked(x.authority.admit).mock.calls.map(([child]) => child.requestId);
  expect(admissions).toEqual([id(10), id(10)]);
});
it('keeps asking what the server holds, never admitting again, while the server stays silent', async () => {
  const x = recovering();
  x.lose('admit', 'BACKEND_UNREACHABLE');
  x.lose('reconcile', 'BACKEND_UNREACHABLE', 99);
  await expect(x.executor.run(new AbortController().signal)).rejects.toThrow('BACKEND_UNREACHABLE');
  // Bounded: one question per pause, then the run ends as it always did.
  expect(x.order).toEqual(['admit', ...NO_WAIT.map(() => 'reconcile')]);
  expect(x.authority.execute).not.toHaveBeenCalled();
  expect(x.read().children[0]).toMatchObject({ state: 'unknown', operationId: null });
  expect(x.events.find(event => event.stage === 'unknown')).toMatchObject({
    step: 'admit',
    errorCode: 'BACKEND_UNREACHABLE'
  });
  // The network came back: the next run starts with the same question, and continues.
  vi.mocked(x.authority.reconcile).mockImplementation(async () => {
    x.order.push('reconcile');
    return { kind: 'admitted', operationId: id(77) };
  });
  x.order.length = 0;
  await new CatalogVariantExecutor(x.authority, undefined, NO_WAIT).run(
    new AbortController().signal
  );
  expect(x.order).toEqual(['reconcile', 'execute']);
});
it('takes a registration the lost reply hid, without running the variant again', async () => {
  const x = recovering(2);
  x.lose('admit', 'BACKEND_UNREACHABLE');
  vi.mocked(x.authority.reconcile).mockImplementationOnce(async () => {
    x.order.push('reconcile');
    return { kind: 'registered', operationId: id(77), outputId: id(177) };
  });
  const result = await x.executor.run(new AbortController().signal);
  expect(result.children[0]).toMatchObject({
    state: 'registered',
    operationId: id(77),
    outputId: id(177)
  });
  // The second variant runs as usual; the first never did.
  expect(x.authority.execute).toHaveBeenCalledTimes(1);
  expect(vi.mocked(x.authority.execute).mock.calls[0]![0].index).toBe(1);
});
it('does not ask again when the admission was definitely refused', async () => {
  const x = recovering();
  x.lose('admit', 'SOURCE_CHANGED');
  await expect(x.executor.run(new AbortController().signal)).rejects.toThrow('SOURCE_CHANGED');
  expect(x.order).toEqual(['admit']);
});
it('keeps the name of a definite refusal that answers the second admission', async () => {
  const x = recovering();
  x.lose('admit', 'BACKEND_UNREACHABLE');
  vi.mocked(x.authority.reconcile).mockImplementationOnce(async () => {
    x.order.push('reconcile');
    x.lose('admit', 'SOURCE_CHANGED');
    return { kind: 'absent' };
  });
  await expect(x.executor.run(new AbortController().signal)).rejects.toThrow('SOURCE_CHANGED');
  expect(x.order).toEqual(['admit', 'reconcile', 'admit']);
});
it.each(['PERMISSION_DENIED', 'WRONG_STATE', 'INVALID_RESPONSE'])(
  'reports the admission’s own failure when the question is refused (%s)',
  async refusal => {
    // A cancelled set refuses the question with its own code; the caller recognises the
    // cancellation by the admission's, and a refusal here must never read as a revoked
    // permission of this computer.
    const x = recovering();
    x.lose('admit', 'PROCESS_RESULT_UNCERTAIN');
    x.lose('reconcile', refusal);
    await expect(x.executor.run(new AbortController().signal)).rejects.toThrow(
      'PROCESS_RESULT_UNCERTAIN'
    );
    expect(x.order).toEqual(['admit', 'reconcile']);
  }
);
it('ends as before when the server itself does not know what became of the admission', async () => {
  const x = recovering();
  x.lose('admit', 'BACKEND_UNREACHABLE');
  // The fixture's reconcile answers `unknown`.
  await expect(x.executor.run(new AbortController().signal)).rejects.toThrow('BACKEND_UNREACHABLE');
  expect(x.order).toEqual(['admit', 'reconcile']);
  expect(x.read().children[0]!.state).toBe('unknown');
});
it('admits at most three times when every reply is lost and the server holds nothing', async () => {
  const x = recovering();
  x.lose('admit', 'BACKEND_UNREACHABLE', 99);
  vi.mocked(x.authority.reconcile).mockImplementation(async () => {
    x.order.push('reconcile');
    return { kind: 'absent' };
  });
  await expect(x.executor.run(new AbortController().signal)).rejects.toThrow('BACKEND_UNREACHABLE');
  expect(x.order).toEqual(['admit', 'reconcile', 'admit', 'reconcile', 'admit']);
});
it('stops the recovery at once when the run is stopped during a pause', async () => {
  const x = fixture(1),
    controller = new AbortController();
  vi.mocked(x.authority.admit).mockImplementationOnce(async () => {
    setTimeout(() => controller.abort(), 5);
    throw Error('BACKEND_UNREACHABLE');
  });
  const executor = new CatalogVariantExecutor(x.authority, () => {}, [60_000]);
  const started = Date.now();
  await expect(executor.run(controller.signal)).rejects.toThrow('PROCESS_CANCELED');
  expect(Date.now() - started).toBeLessThan(5_000);
  expect(x.authority.reconcile).not.toHaveBeenCalled();
  expect(x.authority.admit).toHaveBeenCalledTimes(1);
});
