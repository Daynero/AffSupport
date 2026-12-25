// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentContextOverride, type AgentContextValue } from '../apps/web/src/AgentContext';
import { usePublishStudioActivity } from '../apps/web/src/studio/activity';
import { AutoReload } from '../apps/web/src/updates/AutoReload';
import { useNativeAppUpdate } from '../apps/web/src/updates/useNativeAppUpdate';
import {
  FAILED_CONFIRM_MS,
  IDLE_MS,
  RETRY_MS,
  WEB_CHECK_MS,
  claimReload,
  isSafeToReload,
  noteUpdateRequested,
  pageHoldsWork,
  watchForUpdates,
  type PageFacts
} from '../apps/web/src/updates/webAutoReload';
import { fakeAgentValue } from './support/fake-agent';
import { nativeSnapshot } from './support/native-app-updates';

const native = vi.hoisted(() => ({ read: vi.fn(), command: vi.fn() }));
vi.mock('../apps/web/src/api/native-app-updates', () => ({
  readNativeAppUpdate: native.read,
  commandNativeAppUpdate: native.command
}));
vi.mock('../apps/web/src/api/useAgentEventStream', () => ({ useAgentEventStream: vi.fn() }));

const page = (entry: string) =>
  `<!doctype html><html><head><link rel="stylesheet" href="/assets/app.css">` +
  `<script type="module" src="${entry}"></script></head><body></body></html>`;

/** The host: one served page, and files that answer as themselves unless said otherwise. */
function host(entry = '/assets/index-new.js') {
  const served = { entry, broken: new Set<string>() };
  const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input);
    const html = path === '/' || served.broken.has(path);
    return new Response(path === '/' ? page(served.entry) : 'x', {
      headers: { 'content-type': html ? 'text/html; charset=utf-8' : 'text/javascript' }
    });
  }) as unknown as typeof fetch;
  return { served, fetchImpl };
}

function running(entry: string) {
  document.head.innerHTML = `<script type="module" src="${entry}"></script>`;
}

const run = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
let stops: Array<() => void> = [];
function watch(options: Parameters<typeof watchForUpdates>[0]) {
  const watcher = watchForUpdates(options);
  stops.push(watcher.stop);
  return watcher;
}

beforeEach(() => {
  vi.useFakeTimers();
  sessionStorage.clear();
  noteUpdateRequested(false);
  running('/assets/index-old.js');
});
afterEach(() => {
  cleanup();
  stops.forEach(stop => stop());
  stops = [];
  document.head.innerHTML = '';
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the safe moment', () => {
  const quiet: PageFacts = {
    dialog: false,
    typed: false,
    dragging: false,
    working: false,
    leaveGuarded: false,
    hidden: false,
    idleMs: IDLE_MS
  };

  it.each(['dialog', 'typed', 'dragging', 'working', 'leaveGuarded'] as const)(
    'holds the reload while %s, asked for or not',
    fact => {
      expect(isSafeToReload({ ...quiet, [fact]: true }, false)).toBe(false);
      expect(isSafeToReload({ ...quiet, [fact]: true }, true)).toBe(false);
    }
  );

  it('waits for a quiet or hidden tab only when nobody asked', () => {
    const busyHands = { ...quiet, idleMs: 0 };
    expect(isSafeToReload(busyHands, false)).toBe(false);
    expect(isSafeToReload(busyHands, true)).toBe(true);
    expect(isSafeToReload({ ...busyHands, hidden: true }, false)).toBe(true);
    expect(isSafeToReload(quiet, false)).toBe(true);
  });
});

describe('a whole screen that opens by itself', () => {
  it('never covers a dialog, typed text, a fresh touch or a tab nobody watches', async () => {
    watch({ fetchImpl: host().fetchImpl });
    await run(5_000);
    expect(pageHoldsWork()).toBe(false);

    document.body.innerHTML = '<div role="dialog">x</div>';
    expect(pageHoldsWork()).toBe(true);

    document.body.innerHTML = '<aside class="ui-side-panel">a task</aside>';
    expect(pageHoldsWork(), 'a task is open').toBe(true);

    document.body.innerHTML = '<input value="Summer">';
    const field = document.querySelector('input')!;
    field.focus();
    expect(pageHoldsWork(), 'the person stands in a filled field').toBe(true);
    field.blur();
    document.body.innerHTML = '';
    expect(pageHoldsWork()).toBe(false);

    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    document.body.dispatchEvent(new Event('pointerup', { bubbles: true }));
    expect(pageHoldsWork(), 'a hand on the mouse').toBe(true);
    await run(5_000);
    expect(pageHoldsWork()).toBe(false);

    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    expect(pageHoldsWork()).toBe(true);
  });
});

describe('the loop guard', () => {
  it('allows one reload per target and never back to the build that was left', () => {
    expect(claimReload(['web:b'], ['web:a'])).toBe(true);
    expect(claimReload(['web:b'], ['web:a'])).toBe(false);
    // An edge still serving the old build must not pull the tab back.
    expect(claimReload(['web:a'], ['web:b'])).toBe(false);
    expect(claimReload(['web:c'], ['web:b'])).toBe(true);
  });

  it('does not reload when the attempt cannot be remembered', () => {
    const storage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota');
      }
    } as unknown as Storage;
    expect(claimReload(['web:b'], [], storage)).toBe(false);
  });
});

describe('a newer website', () => {
  it('reloads an idle tab once, and not again for the same build', async () => {
    const { fetchImpl } = host();
    const reload = vi.fn();
    watch({ fetchImpl, reload });
    await run(WEB_CHECK_MS - RETRY_MS);
    expect(fetchImpl).not.toHaveBeenCalled();
    await run(2 * RETRY_MS);
    expect(reload).toHaveBeenCalledOnce();
    // The reload answered with the old page again: the tab stays as it is.
    watch({ fetchImpl, reload });
    await run(3 * WEB_CHECK_MS);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('leaves the same build alone', async () => {
    const { fetchImpl } = host('/assets/index-old.js');
    const reload = vi.fn();
    watch({ fetchImpl, reload });
    await run(3 * WEB_CHECK_MS);
    expect(reload).not.toHaveBeenCalled();
  });

  it.each([
    ['an open dialog', '<div role="dialog">x</div>'],
    ['a running queue', '<aside class="team-process-panel"></aside>'],
    ['an upload toast', '<div class="ui-toast"><div role="progressbar"></div></div>'],
    ['a busy control', '<button aria-busy="true">x</button>']
  ])('waits out %s', async (_name, markup) => {
    document.body.innerHTML = markup;
    const reload = vi.fn();
    watch({ fetchImpl: host().fetchImpl, reload });
    await run(2 * WEB_CHECK_MS);
    expect(reload).not.toHaveBeenCalled();
    document.body.innerHTML = '';
    await run(RETRY_MS);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('waits out typed text, a leave guard and a drag', async () => {
    const reload = vi.fn();
    watch({ fetchImpl: host().fetchImpl, reload });
    const field = document.body.appendChild(document.createElement('input'));
    field.value = 'draft';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await run(2 * WEB_CHECK_MS);
    expect(reload).not.toHaveBeenCalled();

    const guard = (event: Event) => event.preventDefault();
    window.addEventListener('beforeunload', guard);
    field.value = '';
    await run(2 * RETRY_MS);
    expect(reload).not.toHaveBeenCalled();

    const dragging = window.setInterval(
      () => window.dispatchEvent(new Event('dragover')),
      RETRY_MS / 6
    );
    window.removeEventListener('beforeunload', guard);
    await run(3 * RETRY_MS);
    expect(reload).not.toHaveBeenCalled();
    window.clearInterval(dragging);
    await run(2 * RETRY_MS);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('waits out a Studio project that is working out of sight', async () => {
    const reload = vi.fn();
    watch({ fetchImpl: host().fetchImpl, reload });
    const { rerender } = renderHook(
      ({ label }) => usePublishStudioActivity('scope', 'inserts', 'project', label),
      { initialProps: { label: 'Export' } }
    );
    await run(2 * WEB_CHECK_MS);
    expect(reload).not.toHaveBeenCalled();
    rerender({ label: '' });
    await run(RETRY_MS);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('waits until the page has finished sending', async () => {
    let answer: () => void = () => {};
    const original = window.fetch;
    window.fetch = () => new Promise<Response>(done => (answer = () => done(new Response())));
    vi.resetModules();
    const activity = await import('../apps/web/src/lib/fetch-activity');
    const fresh = await import('../apps/web/src/updates/webAutoReload');
    activity.installFetchActivity();
    const reload = vi.fn();
    stops.push(fresh.watchForUpdates({ fetchImpl: host().fetchImpl, reload }).stop);
    void window.fetch('/upload', { method: 'PUT' });
    await run(2 * WEB_CHECK_MS);
    expect(reload).not.toHaveBeenCalled();
    answer();
    await run(2 * RETRY_MS);
    expect(reload).toHaveBeenCalledOnce();
    window.fetch = original;
  });

  it('does not reload while a file of the new build still answers with the page', async () => {
    const { served, fetchImpl } = host();
    served.broken.add('/assets/index-new.js');
    const reload = vi.fn();
    watch({ fetchImpl, reload });
    await run(WEB_CHECK_MS + FAILED_CONFIRM_MS);
    expect(reload).not.toHaveBeenCalled();
    served.broken.clear();
    await run(FAILED_CONFIRM_MS + RETRY_MS);
    expect(reload).toHaveBeenCalledOnce();
  });
});

describe('after an update of the local app', () => {
  const tree = (reload: () => void, fetchImpl: typeof fetch) => {
    const options = { fetchImpl, reload };
    return (agent: Partial<AgentContextValue>) => (
      <AgentContextOverride value={fakeAgentValue(agent)}>
        <AutoReload options={options} />
      </AgentContextOverride>
    );
  };

  it('reloads as soon as the app the person updated is back, over the update window', async () => {
    native.read.mockResolvedValue({ ...nativeSnapshot(), availableActions: ['accept'] });
    native.command.mockResolvedValue(nativeSnapshot());
    const reload = vi.fn();
    const view = tree(reload, host('/assets/index-old.js').fetchImpl);
    const rendered = render(view({ agentBuildId: '1.8.5+114' }));
    const hook = renderHook(() => useNativeAppUpdate(true, true, '1.8.5+114'));
    await run(0);
    document.body.insertAdjacentHTML(
      'beforeend',
      '<div role="dialog" class="native-update-dialog"><div role="progressbar" class="ui-progress is-flowing"></div></div>'
    );
    window.dispatchEvent(new Event('pointerdown'));
    window.dispatchEvent(new Event('pointerup'));
    await act(() => hook.result.current.act('accept'));
    rendered.rerender(view({ agentBuildId: '1.8.5+114', connection: 'connecting' }));
    await run(RETRY_MS);
    expect(reload).not.toHaveBeenCalled();
    rendered.rerender(view({ agentBuildId: '1.8.6+115' }));
    await run(0);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('nobody asked: waits for the dialog, then reloads once per app build', async () => {
    const reload = vi.fn();
    const view = tree(reload, host('/assets/index-old.js').fetchImpl);
    const rendered = render(view({ agentBuildId: 'a' }));
    document.body.insertAdjacentHTML('beforeend', '<div role="dialog">x</div>');
    rendered.rerender(view({ agentBuildId: 'b' }));
    await run(IDLE_MS * 2);
    expect(reload).not.toHaveBeenCalled();
    document.body.lastElementChild!.remove();
    await run(RETRY_MS);
    expect(reload).toHaveBeenCalledOnce();
    // Two local apps taking turns: each build is reloaded for once, then never again.
    for (const agentBuildId of ['a', 'b', 'a', 'b']) {
      rendered.rerender(view({ agentBuildId }));
      await run(IDLE_MS);
    }
    expect(reload).toHaveBeenCalledTimes(2);
  });
});
