// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, renderHook, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActivityWidget, type WidgetAction } from '../apps/web/src/widget/ActivityWidget';
import { WidgetApp } from '../apps/web/src/widget/WidgetApp';
import { createActivityClient, type ActivityClient } from '../apps/web/src/widget/activity-client';
import {
  WIDGET_DONE,
  WIDGET_FINISHING,
  WIDGET_IDLE,
  WIDGET_LIST,
  WIDGET_PREVIEWS
} from '../apps/web/src/widget/fixtures';
import {
  cutHead,
  etaMinutes,
  graphemes,
  splitName,
  widgetState,
  widgetView,
  type WidgetSnapshot
} from '../apps/web/src/widget/model';
import { useActivityPolling, WIDGET_POLL_MS } from '../apps/web/src/widget/useActivityPolling';
import {
  exposeWidgetApi,
  observeWidgetSize,
  postToShell,
  shellTransport
} from '../apps/web/src/widget/widget-bridge';
import { widgetLanguage, widgetTranslator } from '../apps/web/src/widget/widget-i18n';

/**
 * The activity widget (Finder actions, phase 4): the four approved states drawn from the
 * same fixtures `/design` shows, every press reaching the endpoint the contract names, the
 * bridge to the native window, and a poll that stops when nobody can see it.
 */

const t = widgetTranslator('uk');

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (window as { webkit?: unknown }).webkit;
  delete (window as { chrome?: unknown }).chrome;
  setVisibility('visible');
});

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
}

function draw(snapshot: WidgetSnapshot, mode: 'list' | 'pill' = 'list', onAction = vi.fn()) {
  render(<ActivityWidget snapshot={snapshot} mode={mode} t={t} onAction={onAction} />);
  return onAction;
}

function rowOf(name: string) {
  const row = screen.getByTitle(name).closest('li');
  if (!row) throw new Error(`no row for ${name}`);
  return row;
}

describe('the activity widget draws the approved states', () => {
  it('lists the work with its count, time and share, and one bar per running or failed file', () => {
    draw(WIDGET_LIST);
    expect(screen.getByText('3 з 7')).toBeTruthy();
    expect(screen.getByText('≈ 6 хв')).toBeTruthy();
    expect(screen.getByText('57 %')).toBeTruthy();
    expect(screen.getAllByRole('listitem')).toHaveLength(7);

    const running = rowOf('creo_story_1080x1920.mp4');
    expect(within(running).getByText('40 %')).toBeTruthy();
    expect(running.querySelector('.widget-bar.is-live')).toBeTruthy();
    expect(running.querySelector('.hex-glyph.is-active .hex-glyph-arc')).toBeTruthy();

    const failed = rowOf('intro_hook_B.mp4');
    expect(within(failed).getByRole('button', { name: 'Ще раз' })).toBeTruthy();
    expect(failed.querySelector('.widget-bar.is-failed')).toBeTruthy();
    expect(failed.querySelector('.hex-glyph.has-alert .hex-glyph-dot')).toBeTruthy();

    const done = rowOf('TR_35_uk_final.mp4');
    expect(done.querySelector('.widget-check')).toBeTruthy();
    expect(done.querySelector('.widget-bar')).toBeNull();
    const queued = rowOf('ugc_anna_take2_vertical.mov');
    expect(queued.querySelector('.hex-glyph.is-quiet .hex-glyph-arc')).toBeNull();

    expect(screen.getByRole('button', { name: 'Завершити після цього' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Згорнути' })).toBeTruthy();
  });

  it('stops counting what «finish after this» took back, and offers only to cancel', () => {
    draw(WIDGET_FINISHING);
    expect(screen.getByText('3 з 5')).toBeTruthy();
    expect(screen.getByText('80 %')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Завершити після цього' })).toBeNull();
    const cancelled = rowOf('Розпаковка — сет «Осінь».mp4');
    expect(cancelled.className).toContain('is-cancelled');
    expect(cancelled.querySelector('.hex-glyph.is-faded')).toBeTruthy();
    const footer = document.querySelector('.widget-foot')!;
    expect(
      within(footer as HTMLElement)
        .getAllByRole('button')
        .map(b => b.textContent)
    ).toEqual(['Скасувати']);
  });

  it('collapses to a pill naming the running file, its share and the count', () => {
    draw(WIDGET_LIST, 'pill');
    expect(document.querySelector('.widget-pill')).toBeTruthy();
    expect(screen.getByTitle('Відгук клієнта 12 — повна версія для таргету.mp4')).toBeTruthy();
    expect(screen.getByText('62 %')).toBeTruthy();
    expect(screen.getByText('3 з 7')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Розгорнути' })).toBeTruthy();
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('ends on «Готово» with the successes counted and one way to the files', () => {
    draw(WIDGET_DONE);
    expect(screen.getByText('Готово')).toBeTruthy();
    expect(screen.getByText('6 з 7')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Закрити' })).toBeTruthy();
    const footer = document.querySelector('.widget-foot') as HTMLElement;
    expect(within(footer).getByRole('button', { name: 'Показати у Finder' })).toBeTruthy();
    expect(document.querySelector('.widget-head .widget-bar')).toBeNull();
  });

  it('opens the end state even when the window had it collapsed', () => {
    draw(WIDGET_DONE, 'pill');
    expect(screen.getByText('Готово')).toBeTruthy();
  });

  it('says Explorer on Windows', () => {
    render(
      <ActivityWidget
        snapshot={WIDGET_DONE}
        mode="list"
        t={t}
        platform="windows"
        onAction={vi.fn()}
      />
    );
    expect(screen.getAllByRole('button', { name: 'Показати в Провіднику' }).length).toBeGreaterThan(
      0
    );
  });

  it('says on a card that there is no work: the window is never left empty', async () => {
    const onAction = draw(WIDGET_IDLE, 'pill');
    expect(screen.getByText('Немає задач')).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Закрити' }));
    expect(onAction).toHaveBeenCalledWith({ type: 'close' });
  });

  it('names a row action for what it does to that row', async () => {
    const onAction = draw(WIDGET_LIST);
    const user = userEvent.setup();
    await user.click(
      within(rowOf('creo_story_1080x1920.mp4')).getByRole('button', { name: 'Скасувати' })
    );
    await user.click(
      within(rowOf('ugc_anna_take2_vertical.mov')).getByRole('button', { name: 'Прибрати' })
    );
    await user.click(within(rowOf('intro_hook_B.mp4')).getByRole('button', { name: 'Ще раз' }));
    await user.click(
      within(rowOf('TR_35_uk_final.mp4')).getByRole('button', { name: 'Показати у Finder' })
    );
    expect(onAction.mock.calls.map(([action]) => action as WidgetAction)).toEqual([
      { type: 'cancel', id: '5' },
      { type: 'cancel', id: '6' },
      { type: 'retry', id: '3' },
      { type: 'reveal', id: '1' }
    ]);
  });
});

describe('a file name is cut in the middle, keeping its end', () => {
  it.each([
    ['Відгук клієнта 12 — повна версія для таргету.mp4', 9, 'таргету.mp4'],
    ['creo_story_1080x1920.mp4', 9, '0x1920.mp4'],
    ['TR_35_uk_final.mp4', 9, '_final.mp4'],
    ['Відгук клієнта 12 — повна версія для таргету.mp4', 7, 'таргету.mp4'],
    ['README', 9, 'README'],
    ['.hidden', 9, 'hidden']
  ])('%s keeps %s', (name, tail, kept) => {
    const parts = splitName(name, tail);
    expect(parts.head + parts.tail).toBe(name);
    expect(parts.tail).toBe(kept);
  });

  it('lets CSS cut only the head', () => {
    draw(WIDGET_LIST);
    const name = screen.getByTitle('Відгук клієнта 12 — повна версія для таргету.mp4');
    expect(name.querySelector('.widget-name-head')!.textContent).toBe(
      'Відгук клієнта 12 — повна версія для '
    );
    expect(name.querySelector('.widget-name-tail')!.textContent).toBe('таргету.mp4');
  });

  // One pixel per character: enough to check where the cut lands.
  const chars = (text: string) => graphemes(text).length;

  it('leaves a name that fits uncut', () => {
    expect(cutHead('short ', 'name.mp4', 40, chars)).toBeNull();
  });

  it('puts the ellipsis tight against the tail, never after a space', () => {
    const head = 'Відгук клієнта 12 — повна версія для ';
    const cut = cutHead(head, 'таргету.mp4', 33, chars)!;
    expect(chars(cut) + chars('таргету.mp4')).toBeLessThanOrEqual(33);
    expect(cut.endsWith('…')).toBe(true);
    expect(cut).not.toMatch(/\s…$/u);
    expect(head.startsWith(cut.slice(0, -1))).toBe(true);
    // The longest head that fits: one more character would not.
    expect(chars(cut) + 1 + chars('таргету.mp4')).toBeGreaterThan(33);
  });

  it('cuts on whole characters, not inside an emoji or an accent', () => {
    const cut = cutHead('a👩‍👩‍👧bc', '.mp4', 7, chars)!;
    expect(cut).toBe('a👩‍👩‍👧…');
  });

  it('shows only the ellipsis and the tail when even one character does not fit', () => {
    expect(cutHead('abcdef', '.mp4', 5, chars)).toBe('…');
  });
});

describe('the widget model', () => {
  it('reads the state from the agent, or works it out from an older agent that does not say', () => {
    expect(widgetState(WIDGET_LIST)).toBe('running');
    expect(
      widgetState({ ...WIDGET_LIST, summary: { ...WIDGET_LIST.summary, state: undefined } })
    ).toBe('running');
    expect(
      widgetState({ ...WIDGET_DONE, summary: { ...WIDGET_DONE.summary, state: undefined } })
    ).toBe('done');
    expect(
      widgetState({ ...WIDGET_IDLE, summary: { ...WIDGET_IDLE.summary, state: undefined } })
    ).toBe('idle');
  });

  it('counts finished work out of what will run, and its share', () => {
    expect(widgetView(WIDGET_LIST)).toMatchObject({ finished: 3, counted: 7, percent: 57 });
    expect(widgetView(WIDGET_FINISHING)).toMatchObject({ finished: 3, counted: 5, percent: 80 });
    expect(widgetView(WIDGET_DONE)).toMatchObject({ completed: 6, counted: 7 });
  });

  it('rounds the time left to whole minutes, never to none', () => {
    expect(etaMinutes(20)).toBe(1);
    expect(etaMinutes(360)).toBe(6);
    expect(etaMinutes(null)).toBeNull();
  });

  it('speaks the language the shell asks for, then the saved one, then the system', () => {
    expect(widgetLanguage('?lang=en', 'uk', ['uk-UA'])).toBe('en');
    expect(widgetLanguage('', 'uk', ['en-US'])).toBe('uk');
    expect(widgetLanguage('', null, ['ru-RU'])).toBe('uk');
    expect(widgetLanguage('', null, ['en-GB'])).toBe('en');
  });
});

describe('the agent client', () => {
  function fakeFetch(answer: unknown = WIDGET_LIST) {
    return vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify(answer), { status: 200 })
    );
  }

  it('reads and acts on /api/native-activity with the session token and no body', async () => {
    const fetcher = fakeFetch();
    const client = createActivityClient(() => 'a'.repeat(64), fetcher as typeof fetch);
    await client.read();
    await client.cancelAll();
    await client.finishAfterCurrent();
    await client.clear();
    await client.cancel('x/1');
    await client.retry('7');
    await client.reveal('7');
    await client.revealAll();
    expect(fetcher.mock.calls.map(([url, init]) => `${init?.method} ${String(url)}`)).toEqual([
      'GET /api/native-activity',
      'POST /api/native-activity/cancel-all',
      'POST /api/native-activity/finish-after-current',
      'POST /api/native-activity/clear',
      'POST /api/native-activity/items/x%2F1/cancel',
      'POST /api/native-activity/items/7/retry',
      'POST /api/native-activity/items/7/reveal',
      'POST /api/native-activity/reveal'
    ]);
    for (const [, init] of fetcher.mock.calls) {
      expect(init?.headers).toEqual({ 'x-session-token': 'a'.repeat(64) });
      expect(init?.body).toBeUndefined();
    }
  });

  it('refuses a reading that is not a snapshot, and lets an action answer anything', async () => {
    const client = createActivityClient(() => '', fakeFetch({ ok: true }) as typeof fetch);
    await expect(client.read()).rejects.toThrow('NATIVE_ACTIVITY_INVALID');
    await expect(client.reveal('1')).resolves.toBeNull();
  });
});

describe('the bridge to the native window', () => {
  it('posts to WebKit on the Mac, to WebView2 on Windows, and nowhere in a browser', () => {
    const mac = vi.fn();
    const windows = vi.fn();
    expect(postToShell({ type: 'close' }, {})).toBe(false);
    expect(shellTransport({})).toBeNull();
    expect(
      postToShell(
        { type: 'collapse' },
        { webkit: { messageHandlers: { soty: { postMessage: mac } } } }
      )
    ).toBe(true);
    expect(postToShell({ type: 'expand' }, { chrome: { webview: { postMessage: windows } } })).toBe(
      true
    );
    expect(mac).toHaveBeenCalledWith({ type: 'collapse' });
    expect(windows).toHaveBeenCalledWith({ type: 'expand' });
  });

  it('gives the shell setMode and setLanguage, and ignores a value it does not know', () => {
    const host: {
      sotyWidget?: { setMode(mode: string): void; setLanguage(language: string): void };
    } = {};
    const setMode = vi.fn();
    const setLanguage = vi.fn();
    const dispose = exposeWidgetApi(setMode, setLanguage, host);
    host.sotyWidget!.setLanguage('uk');
    host.sotyWidget!.setLanguage('de');
    expect(setLanguage.mock.calls).toEqual([['uk']]);
    host.sotyWidget!.setMode('pill');
    host.sotyWidget!.setMode('banner');
    expect(setMode.mock.calls).toEqual([['pill']]);
    dispose();
    expect(host.sotyWidget).toBeUndefined();
  });

  it('reports the size after every change of layout, once per size', () => {
    let notify: () => void = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          notify = callback;
        }
        observe() {}
        disconnect() {}
      }
    );
    const postMessage = vi.fn();
    const host = { webkit: { messageHandlers: { soty: { postMessage } } } };
    const element = document.createElement('div');
    let box = { width: 395.2, height: 480 };
    element.getBoundingClientRect = () => ({ ...box }) as DOMRect;
    const stop = observeWidgetSize(element, host);
    notify();
    box = { width: 300, height: 104 };
    notify();
    stop();
    expect(postMessage.mock.calls).toEqual([
      [{ type: 'size', width: 396, height: 480 }],
      [{ type: 'size', width: 300, height: 104 }]
    ]);
  });
});

describe('the widget page', () => {
  function fakeClient(initial: WidgetSnapshot = WIDGET_LIST) {
    const answer = (next: WidgetSnapshot | null = null) => vi.fn(async () => next);
    return {
      read: vi.fn(async () => initial),
      cancelAll: answer(WIDGET_DONE),
      finishAfterCurrent: answer(WIDGET_FINISHING),
      clear: answer(WIDGET_IDLE),
      cancel: answer(),
      retry: answer(),
      reveal: answer(),
      revealAll: answer()
    } satisfies ActivityClient;
  }

  it('turns each press into its call, and shows the answer at once', async () => {
    const client = fakeClient();
    const user = userEvent.setup();
    render(<WidgetApp client={client} language="uk" />);
    await user.click(await screen.findByRole('button', { name: 'Завершити після цього' }));
    expect(client.finishAfterCurrent).toHaveBeenCalledOnce();
    expect(await screen.findByText('3 з 5')).toBeTruthy();
    const footer = document.querySelector('.widget-foot') as HTMLElement;
    await user.click(within(footer).getByRole('button', { name: 'Скасувати' }));
    expect(client.cancelAll).toHaveBeenCalledOnce();
    expect(await screen.findByText('Готово')).toBeTruthy();
  });

  it('tells the window to collapse, expand and close, and clears the feed on close', async () => {
    const postMessage = vi.fn();
    (window as { webkit?: unknown }).webkit = { messageHandlers: { soty: { postMessage } } };
    const client = fakeClient();
    const user = userEvent.setup();
    render(<WidgetApp client={client} language="uk" />);

    await user.click(await screen.findByRole('button', { name: 'Згорнути' }));
    expect(document.querySelector('.widget-pill')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Розгорнути' }));
    expect(document.querySelector('.widget-panel')).toBeTruthy();
    expect(postMessage).toHaveBeenCalledWith({ type: 'collapse' });
    expect(postMessage).toHaveBeenCalledWith({ type: 'expand' });

    client.read.mockResolvedValue(WIDGET_DONE);
    await user.click(await screen.findByRole('button', { name: 'Закрити' }, { timeout: 3_000 }));
    expect(client.clear).toHaveBeenCalledOnce();
    expect(postMessage).toHaveBeenCalledWith({ type: 'close' });
  });

  it('stays up when the feed is empty: opened from the icon, it shows its empty card', async () => {
    const postMessage = vi.fn();
    (window as { webkit?: unknown }).webkit = { messageHandlers: { soty: { postMessage } } };
    render(<WidgetApp client={fakeClient(WIDGET_IDLE)} language="uk" />);
    expect(await screen.findByText('Немає задач')).toBeTruthy();
    expect(postMessage).not.toHaveBeenCalledWith({ type: 'close' });
  });

  it('obeys the window when it asks for the pill', async () => {
    render(<WidgetApp client={fakeClient()} language="uk" />);
    await screen.findByText('3 з 7');
    act(() =>
      (window as { sotyWidget?: { setMode(mode: string): void } }).sotyWidget!.setMode('pill')
    );
    expect(document.querySelector('.widget-pill')).toBeTruthy();
  });

  it('changes its words while open when the window names another language', async () => {
    render(<WidgetApp client={fakeClient(WIDGET_IDLE)} language="uk" />);
    await screen.findByText('Немає задач');
    act(() =>
      (window as { sotyWidget?: { setLanguage(language: string): void } }).sotyWidget!.setLanguage(
        'en'
      )
    );
    expect(screen.queryByText('Немає задач')).toBeNull();
    expect(document.documentElement.lang).toBe('en');
  });
});

describe('polling', () => {
  beforeEach(() => vi.useFakeTimers());

  it('reads twice a second while visible, not at all while hidden, and at once on return', async () => {
    const read = vi.fn(async () => WIDGET_LIST);
    const client = { read } as unknown as ActivityClient;
    renderHook(() => useActivityPolling(client));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(read).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(WIDGET_POLL_MS * 2));
    expect(read).toHaveBeenCalledTimes(3);

    setVisibility('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    await act(() => vi.advanceTimersByTimeAsync(WIDGET_POLL_MS * 10));
    expect(read).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);

    setVisibility('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(read).toHaveBeenCalledTimes(4);
  });

  it('never asks again before the last reading answered', async () => {
    let answer: (value: WidgetSnapshot) => void = () => {};
    const read = vi.fn(
      () =>
        new Promise<WidgetSnapshot>(resolve => {
          answer = resolve;
        })
    );
    renderHook(() => useActivityPolling({ read } as unknown as ActivityClient));
    await act(() => vi.advanceTimersByTimeAsync(WIDGET_POLL_MS * 4));
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => answer(WIDGET_LIST));
    await act(() => vi.advanceTimersByTimeAsync(WIDGET_POLL_MS));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('keeps the last reading when the agent does not answer', async () => {
    const read = vi
      .fn<() => Promise<WidgetSnapshot>>()
      .mockResolvedValueOnce(WIDGET_LIST)
      .mockRejectedValue(new Error('offline'));
    const { result } = renderHook(() => useActivityPolling({ read } as unknown as ActivityClient));
    await act(() => vi.advanceTimersByTimeAsync(WIDGET_POLL_MS * 3));
    expect(read.mock.calls.length).toBeGreaterThan(2);
    expect(result.current.snapshot).toBe(WIDGET_LIST);
  });
});

describe('the background previews in the widget', () => {
  it('are one line with a count and a bar when nothing else runs', () => {
    draw(WIDGET_PREVIEWS);
    expect(screen.getByText('Прев’ю · 12 з 290')).toBeTruthy();
    expect(screen.getByText('4 %')).toBeTruthy();
    expect(screen.queryByText('Немає задач')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Скасувати' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Закрити' })).toBeTruthy();
  });

  it('are a last row under the files, which keep their own count', () => {
    draw({ ...WIDGET_LIST, previews: { done: 1, total: 3 } });
    expect(screen.getByText('3 з 7')).toBeTruthy();
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(8);
    expect(rows.at(-1)!.textContent).toBe('Прев’ю · 1 з 3');
  });

  it('name no numbers while the size of the work is unknown', () => {
    draw({ ...WIDGET_PREVIEWS, previews: { done: 2, total: null } });
    expect(screen.getByText('Прев’ю')).toBeTruthy();
    expect(document.querySelector('.widget-bar')).toBeNull();
  });
});
