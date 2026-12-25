// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rememberSpaceBackend } from '../apps/web/src/api/space-storage';
import { TeamApiError } from '../apps/web/src/api/team';

/*
 * The quick launch's table is work: closing the window, a reload or a batch that never got
 * through must not take it away (fable-audit, launches №11, catalogs C2, C6, C8).
 */
const api = vi.hoisted(() => ({
  submit: vi.fn(),
  cancel: vi.fn(),
  cancelUnfinished: vi.fn(),
  read: vi.fn(),
  cancelRow: vi.fn(),
  retryRow: vi.fn(),
  list: vi.fn()
}));
vi.mock('../apps/web/src/api/quick-catalogs', () => ({ quickCatalogApi: api }));
vi.mock('../apps/web/src/api/team', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/web/src/api/team')>();
  return {
    ...actual,
    launchApi: { ...actual.launchApi, nameTemplates: vi.fn(async () => null) }
  };
});
vi.mock('../apps/web/src/team/launches/LaunchCreativePicker', () => ({
  LaunchCreativePicker: ({
    config,
    onChange
  }: {
    config: { materialId?: string };
    onChange: (patch: object) => void;
  }) => (
    <button
      type="button"
      onClick={() =>
        onChange({ materialId: 'c0790000-0000-4000-8000-0000000000aa', creativeAlias: 'A' })
      }
    >
      {config.materialId ? `has ${config.materialId.slice(-2)}` : 'pick creative'}
    </button>
  )
}));
const USER = 'c0790000-0000-4000-8000-000000000009';
vi.mock('../apps/web/src/auth/AuthContext', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/web/src/auth/AuthContext')>();
  return { ...actual, useOptionalAuth: () => ({ user: { id: USER } }) };
});

const { QuickCatalogs, pastedLinks } = await import('../apps/web/src/team/launches/QuickCatalogs');
const {
  changeQuickCatalogDraft,
  endSentTable,
  keepWindow,
  marksOf,
  noteSentTable,
  quickCatalogDraftKey,
  readQuickCatalogDraft,
  sendTable,
  sendTableBriefly,
  takenRows
} = await import('../apps/web/src/team/launches/quickCatalogDraft');
const { useQuickCatalogCancellation } =
  await import('../apps/web/src/team/launches/quickCatalogCancel');

const TEAM = 'c0790000-0000-4000-8000-000000000001';
const R2_TEAM = 'c0790000-0000-4000-8000-000000000057';
const ACTOR = 'c0790000-0000-4000-8000-000000000002';
const OTHER = 'c0790000-0000-4000-8000-000000000003';
const storageKey = `soty.quick-catalogs.${TEAM}.${ACTOR}`;
const seed = {
  mode: 'quick' as const,
  kind: 'video' as const,
  materials: [{ id: 'c0790000-0000-4000-8000-0000000000bb', name: 'B.mp4' }]
};
const open = (props: object = {}) =>
  render(
    <QuickCatalogs
      teamId={TEAM}
      actorId={ACTOR}
      defaults={undefined}
      canRename={false}
      onClose={vi.fn()}
      {...props}
    />
  );
const link = (row: number) =>
  screen.getByRole<HTMLInputElement>('textbox', { name: `Tracking link ${row}` });
const links = () =>
  screen
    .queryAllByRole<HTMLInputElement>('textbox', { name: /^Tracking link/u })
    .map(input => input.value);
const paste = (text: string) =>
  fireEvent.paste(link(1), { clipboardData: { getData: () => text } });
const EMPTY = { rows: [], parked: [], sent: [], done: [] };
const AA = {
  materialId: 'c0790000-0000-4000-8000-0000000000aa',
  alias: 'A',
  copies: 1,
  pinned: null
};
const kept = (id: string, sourceLink = `https://${id}.example`) => ({
  id,
  sourceLink,
  kind: 'video' as const,
  creatives: [AA]
});
type Kept = ReturnType<typeof kept>;
const write = (draft: object, team = TEAM) =>
  void changeQuickCatalogDraft(team, ACTOR, () => ({ ...EMPTY, ...draft }));
const stored = (team = TEAM) => readQuickCatalogDraft(team, ACTOR);
const linksOf = (rows: readonly { sourceLink: string }[]) => rows.map(row => row.sourceLink);
const sentTable = (rows: Kept[], change: object = {}) => ({
  key: OTHER,
  rows,
  accepted: false,
  at: 0,
  ...change
});
/** Another tab wrote the draft: this one hears of it. */
const heard = () =>
  act(
    () =>
      void window.dispatchEvent(
        new StorageEvent('storage', { key: quickCatalogDraftKey(TEAM, ACTOR) })
      )
  );
const fence = (key: string) => ({ id: OTHER, attemptKey: key, canceled: true, rows: [] });
const states = (key: string, ...rows: string[]) => ({
  ...receipt(key),
  rows: rows.map((state, index) => ({
    ...receipt(key).rows[0]!,
    ordinal: index + 1,
    state: state as 'pending'
  }))
});
const Cancellation = ({ team = TEAM }: { team?: string }) => {
  useQuickCatalogCancellation(team, ACTOR);
  return null;
};
const marker = (key: string, team = TEAM) =>
  localStorage.getItem(`soty.quick-catalog-cancel.${team}.${ACTOR}.${key}`);
const fillOne = () => {
  fireEvent.change(link(1), { target: { value: 'https://one.example' } });
  fireEvent.click(screen.getByRole('button', { name: 'pick creative' }));
  fireEvent.click(screen.getByRole('button', { name: 'Create 1 catalog' }));
};
const receipt = (key: string) => ({
  id: OTHER,
  attemptKey: key,
  canceled: false,
  rows: [
    {
      ordinal: 1,
      catalogId: null,
      state: 'pending' as const,
      name: null,
      url: null,
      errorCode: null
    }
  ]
});

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('language', 'en');
  for (const mock of Object.values(api)) mock.mockReset();
  api.read.mockResolvedValue(null);
  api.cancelUnfinished.mockImplementation(async (_team, _actor, key: string) => fence(key));
  rememberSpaceBackend(R2_TEAM, 'r2');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('the table of the quick launch', () => {
  it('comes back after the window was closed, the last keystroke included', () => {
    const { unmount } = open();
    paste('https://one.example https://two.example');
    fireEvent.click(screen.getAllByRole('button', { name: 'pick creative' })[0]!);
    fireEvent.change(link(2), { target: { value: 'https://two.example/last' } });
    unmount();
    open();
    expect(links()).toEqual(['https://one.example', 'https://two.example/last']);
    expect(screen.getByRole('button', { name: 'has aa' })).toBeTruthy();
  });

  it('is written before a reload, which unmounts nothing', () => {
    open();
    fireEvent.change(link(1), { target: { value: 'https://one.example' } });
    window.dispatchEvent(new Event('pagehide'));
    expect(readQuickCatalogDraft(TEAM, ACTOR).rows).toHaveLength(1);
  });

  it('waits beside a form opened for files from Explorer, and joins it on a press', async () => {
    const first = open();
    paste('https://one.example https://two.example');
    first.unmount();
    // Only looked at: the earlier table is the form again.
    const looked = open({ seed });
    expect(links()).toEqual(['']);
    // The window opens on the link, not on the strip's «Remove».
    await waitFor(() => expect(document.activeElement).toBe(link(1)));
    expect(screen.getByText('Unfinished rows: 2')).toBeTruthy();
    looked.unmount();
    const second = open({ seed });
    fireEvent.click(screen.getByRole('button', { name: 'Add to the table' }));
    expect(links()).toEqual(['', 'https://one.example', 'https://two.example']);
    second.unmount();
    open();
    expect(links()).toEqual(['', 'https://one.example', 'https://two.example']);
  });

  it('cleared, can be put back, also from the next opening, or let go for good', () => {
    const first = open();
    paste('https://one.example https://two.example');
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(links()).toEqual(['']);
    fireEvent.click(screen.getByRole('button', { name: 'Add to the table' }));
    expect(links()).toEqual(['https://one.example', 'https://two.example']);
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    first.unmount();
    // Cleared is cleared: the form is not filled with it anew, the rows only wait.
    const second = open();
    expect(links()).toEqual(['']);
    expect(screen.getByText('Unfinished rows: 2')).toBeTruthy();
    const strip = document.querySelector<HTMLElement>('.quick-catalog-parked')!;
    fireEvent.click(within(strip).getByRole('button', { name: 'Remove' }));
    second.unmount();
    expect(stored()).toEqual(EMPTY);
  });

  it('keeps the links past a hundred rows for the next batch', () => {
    open();
    paste(Array.from({ length: 130 }, (_, index) => `https://${index}.example`).join('\n'));
    expect(links()).toHaveLength(100);
    expect(screen.getByText('Unfinished rows: 30')).toBeTruthy();
  });

  it('takes a link without its scheme, as the full window does, and sends it whole', async () => {
    api.submit.mockImplementation(async (_team, _actor, key: string) => receipt(key));
    open();
    fireEvent.change(link(1), { target: { value: 'offer.example/?sub=1' } });
    fireEvent.click(screen.getByRole('button', { name: 'pick creative' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create 1 catalog' }));
    await waitFor(() => expect(api.submit).toHaveBeenCalledTimes(1));
    expect(api.submit.mock.calls[0]![3][0].sourceLink).toBe('https://offer.example/?sub=1');
    // The person's own day, not the UTC one.
    const now = new Date();
    expect(api.submit.mock.calls[0]![5]).toBe(
      [now.getFullYear(), now.getMonth() + 1, now.getDate()]
        .map(part => String(part).padStart(2, '0'))
        .join('-')
    );
    await waitFor(() => expect(stored().sent[0]?.accepted).toBe(true));
    expect(pastedLinks('a.example/1\nb.example')).toEqual([
      'https://a.example/1',
      'https://b.example'
    ]);
    expect(pastedLinks('Offer a.example https://b.example')).toEqual(['https://b.example']);
  });

  it('sends again by itself what did not get through, under the same key', async () => {
    api.submit.mockRejectedValueOnce(new TeamApiError('BACKEND_UNREACHABLE', true));
    api.submit.mockImplementation(async (_team, _actor, key: string) => receipt(key));
    open();
    fireEvent.change(link(1), { target: { value: 'https://one.example' } });
    fireEvent.click(screen.getByRole('button', { name: 'pick creative' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create 1 catalog' }));
    expect(await screen.findByText('Sending again…')).toBeTruthy();
    expect(stored().sent[0]).toMatchObject({ accepted: false, rows: [{ id: expect.any(String) }] });
    act(() => void window.dispatchEvent(new Event('online')));
    await waitFor(() => expect(api.submit).toHaveBeenCalledTimes(2));
    expect(api.submit.mock.calls[1]!.slice(2, 4)).toEqual(api.submit.mock.calls[0]!.slice(2, 4));
    await waitFor(() => expect(stored().sent[0]?.accepted).toBe(true));
    expect(screen.queryByText('Sending again…')).toBeNull();
  });

  it('canceled, keeps the rows not made yet, though the window closes at once', async () => {
    const two = (key: string) => {
      const [first] = receipt(key).rows;
      return {
        ...receipt(key),
        rows: [
          { ...first!, state: 'ready' as const, catalogId: OTHER, name: 'One' },
          { ...first!, ordinal: 2 }
        ]
      };
    };
    api.submit.mockImplementation(async (_team, _actor, key: string) => two(key));
    api.read.mockImplementation(async (_team, key: string) => two(key));
    const Window = () => {
      const [shown, setShown] = React.useState(true);
      return shown ? (
        <QuickCatalogs
          teamId={R2_TEAM}
          actorId={ACTOR}
          defaults={undefined}
          canRename={false}
          onClose={() => setShown(false)}
        />
      ) : null;
    };
    render(<Window />);
    paste('https://one.example https://two.example');
    for (const button of screen.getAllByRole('button', { name: 'pick creative' }))
      fireEvent.click(button);
    fireEvent.click(screen.getByRole('button', { name: 'Create 2 catalogs' }));
    await waitFor(() => expect(stored(R2_TEAM).sent[0]?.accepted).toBe(true));
    await screen.findByText('One');
    // Under way it is no draft: the form opened again would make the same catalogs twice.
    expect(readQuickCatalogDraft(R2_TEAM, ACTOR).rows).toEqual([]);
    fireEvent.click(await screen.findByRole('button', { name: /^Cancel(?: all.*)?$/u }));
    expect(links()).toEqual([]);
    expect(readQuickCatalogDraft(R2_TEAM, ACTOR).rows.map(row => row.sourceLink)).toEqual([
      'https://two.example'
    ]);
  });

  it('a batch the server never got gives its table back after a reload', async () => {
    write({ sent: [sentTable([kept('one')])] });
    localStorage.setItem(storageKey, OTHER);
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Back to the table' }));
    expect(links()).toEqual(['https://one.example']);
    expect(linksOf(stored().rows)).toEqual(['https://one.example']);
    // In any space the server is told to refuse the key: a late request makes nothing.
    expect(marker(OTHER)).not.toBeNull();
  });
});

describe('a batch that went out', () => {
  it('leaves the form of another tab, and is not sent from there again', async () => {
    write({ rows: [kept('one'), kept('two')] });
    open();
    expect(links()).toEqual(['https://one.example', 'https://two.example']);
    changeQuickCatalogDraft(TEAM, ACTOR, draft => sendTable(draft, OTHER, [draft.rows[0]!]));
    heard();
    expect(links()).toEqual(['https://two.example']);
    expect(screen.getByText('These rows were already sent from another tab.')).toBeTruthy();
    // Not heard yet: the draft itself is asked at the press.
    changeQuickCatalogDraft(TEAM, ACTOR, draft => sendTable(draft, 'k2', [kept('two')]));
    fireEvent.click(screen.getByRole('button', { name: 'Create 1 catalog' }));
    await waitFor(() => expect(links()).toEqual(['']));
    expect(api.submit).not.toHaveBeenCalled();
  });

  it('a tab writes its own rows and leaves the other tab its', () => {
    const first = open();
    fireEvent.change(link(1), { target: { value: 'https://mine.example' } });
    changeQuickCatalogDraft(TEAM, ACTOR, draft => ({
      ...draft,
      rows: [kept('theirs')],
      sent: [sentTable([kept('gone')], { at: Date.now() })]
    }));
    first.unmount();
    expect(linksOf(stored().rows).sort()).toEqual([
      'https://mine.example',
      'https://theirs.example'
    ]);
    expect(stored().sent).toHaveLength(1);
  });

  it('gives back the rows it could not make, beside a clean form', async () => {
    api.submit.mockImplementation(async (_team, _actor, key: string) =>
      states(key, 'ready', 'failed')
    );
    api.read.mockImplementation(async (_team, key: string) => states(key, 'ready', 'failed'));
    open();
    paste('https://one.example https://two.example');
    for (const button of screen.getAllByRole('button', { name: 'pick creative' }))
      fireEvent.click(button);
    fireEvent.click(screen.getByRole('button', { name: 'Create 2 catalogs' }));
    fireEvent.click(await screen.findByRole('button', { name: 'New batch' }));
    expect(links()).toEqual(['']);
    expect(await screen.findByText('Unfinished rows: 1')).toBeTruthy();
    expect(linksOf(stored().parked)).toEqual(['https://two.example']);
    expect(stored().sent).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Add to the table' }));
    expect(links()).toEqual(['https://two.example']);
  });

  it('opened anew, asks the server about each table it once sent', async () => {
    const answers: Record<string, unknown> = {
      made: states('made', 'ready'),
      half: states('half', 'ready', 'failed'),
      works: states('works', 'running'),
      lost: null
    };
    api.read.mockImplementation(async (_team, key: string) => answers[key]);
    write({
      sent: [
        sentTable([kept('a')], { key: 'made', accepted: true }),
        sentTable([kept('b'), kept('c')], { key: 'half', accepted: true }),
        sentTable([kept('d')], { key: 'works' }),
        sentTable([kept('e')], { key: 'lost' }),
        // Sent a moment ago, maybe from a window still open: left alone.
        sentTable([kept('f')], { key: 'fresh', at: Date.now() })
      ]
    });
    render(<Cancellation />);
    open();
    expect(await screen.findByText('Unfinished rows: 2')).toBeTruthy();
    expect(linksOf(stored().parked).sort()).toEqual(['https://c.example', 'https://e.example']);
    // Its rows came back only once the server had fenced the key.
    expect(api.cancelUnfinished.mock.calls.map(call => call[2])).toEqual(['lost']);
    expect(stored().sent.map(table => [table.key, table.accepted])).toEqual([
      ['works', true],
      ['fresh', false]
    ]);
  });

  it('canceled before it was read, comes back by what the server says it made', async () => {
    api.read.mockReturnValue(new Promise(() => undefined));
    api.cancelUnfinished.mockImplementation(async (_team, _actor, key: string) => ({
      // The batch lives on with what is ready: the server does not call it canceled.
      ...states(key, 'ready', 'canceled')
    }));
    write({ sent: [sentTable([kept('one'), kept('two')], { accepted: true })] }, R2_TEAM);
    localStorage.setItem(`soty.quick-catalogs.${R2_TEAM}.${ACTOR}`, OTHER);
    render(<Cancellation team={R2_TEAM} />);
    open({ teamId: R2_TEAM });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(linksOf(stored(R2_TEAM).parked)).toEqual(['https://two.example']));
    expect(stored(R2_TEAM)).toMatchObject({ rows: [], sent: [] });
    expect(marker(OTHER, R2_TEAM)).toBeNull();
  });

  it('canceled, gives no row back that was ready before the cancel arrived', async () => {
    // The window still sees both rows under way; the first is ready by the time of the answer.
    api.read.mockImplementation(async (_team, key: string) => states(key, 'running', 'running'));
    api.cancelUnfinished.mockImplementation(async (_team, _actor, key: string) =>
      states(key, 'ready', 'canceled')
    );
    write({ sent: [sentTable([kept('one'), kept('two')], { accepted: true })] }, R2_TEAM);
    localStorage.setItem(`soty.quick-catalogs.${R2_TEAM}.${ACTOR}`, OTHER);
    const { unmount } = open({ teamId: R2_TEAM });
    fireEvent.click(await screen.findByRole('button', { name: /^Cancel(?: all.*)?$/u }));
    await waitFor(() => expect(stored(R2_TEAM).sent).toEqual([]));
    expect(linksOf(stored(R2_TEAM).rows)).toEqual(['https://one.example', 'https://two.example']);
    render(<Cancellation team={R2_TEAM} />);
    await waitFor(() => expect(marker(OTHER, R2_TEAM)).toBeNull());
    expect(linksOf(stored(R2_TEAM).rows)).toEqual(['https://two.example']);
    unmount();
    expect(linksOf(stored(R2_TEAM).rows)).toEqual(['https://two.example']);
  });

  it('canceled, does not bring back a row the person had taken out', async () => {
    api.read.mockReturnValue(new Promise(() => undefined));
    // What the server really says of a canceled batch: no rows at all.
    api.cancelUnfinished.mockImplementation(async (_team, _actor, key: string) => ({
      ...states(key),
      canceled: true
    }));
    write({ sent: [sentTable([kept('one'), kept('two')], { accepted: true, out: [1] })] }, R2_TEAM);
    localStorage.setItem(`soty.quick-catalogs.${R2_TEAM}.${ACTOR}`, OTHER);
    render(<Cancellation team={R2_TEAM} />);
    open({ teamId: R2_TEAM });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(linksOf(stored(R2_TEAM).parked)).toEqual(['https://two.example']));
  });

  it('refused after a send that never answered, is looked for before it is offered again', async () => {
    api.submit.mockRejectedValueOnce(new TeamApiError('BACKEND_UNREACHABLE', true));
    api.submit.mockRejectedValue(new TeamApiError('PERMISSION_DENIED', false));
    // The first look, right after the send, finds nothing; by the refusal it is there.
    api.read.mockResolvedValueOnce(null);
    api.read.mockImplementation(async (_team, key: string) => receipt(key));
    open();
    fillOne();
    await screen.findByText('Sending again…');
    act(() => void window.dispatchEvent(new Event('online')));
    await waitFor(() => expect(stored().sent[0]?.accepted).toBe(true));
    expect(links()).toEqual([]);
    expect(stored().rows).toEqual([]);
  });

  it('refused after such a send and not found, is fenced and is the table again', async () => {
    api.submit.mockRejectedValueOnce(new TeamApiError('BACKEND_UNREACHABLE', true));
    api.submit.mockRejectedValue(new TeamApiError('INVALID_INPUT', false));
    open();
    fillOne();
    await screen.findByText('Sending again…');
    act(() => void window.dispatchEvent(new Event('online')));
    await waitFor(() => expect(links()).toEqual(['https://one.example']));
    expect(marker(api.submit.mock.calls[0]![2])).not.toBeNull();
    expect(stored().sent).toEqual([]);
  });

  it('without access to look, says so and does not call the batch lost', async () => {
    api.read.mockRejectedValue(new TeamApiError('PERMISSION_DENIED', false));
    write({ sent: [sentTable([kept('one')], { accepted: true })] });
    localStorage.setItem(storageKey, OTHER);
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'New batch' }));
    expect(screen.queryByText('The server did not receive this batch.')).toBeNull();
    expect(links()).toEqual(['']);
    expect(stored().sent).toHaveLength(1);
    expect(stored().parked).toEqual([]);
  });

  it('keeps the moment its videos were to appear', async () => {
    const schedule = {
      mode: 'scheduled' as const,
      localDateTime: '2099-01-01T10:00',
      timeZone: 'Europe/Kyiv',
      resolvedOffset: '+02:00',
      dueAt: '2099-01-01T08:00:00.000Z'
    };
    api.submit.mockImplementation(async (_team, _actor, key: string) => receipt(key));
    write({ parked: [{ ...kept('one'), schedule }] });
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Add to the table' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create 1 catalog' }));
    await waitFor(() => expect(api.submit).toHaveBeenCalledTimes(1));
    expect(api.submit.mock.calls[0]![3][0].videoPublication).toEqual(schedule);
    expect(stored().sent[0]!.rows[0]!.schedule).toEqual(schedule);
  });

  it('a cancel refused for want of access is kept and asked again', async () => {
    vi.useFakeTimers();
    api.cancelUnfinished.mockRejectedValueOnce(new TeamApiError('PERMISSION_DENIED', false));
    localStorage.setItem(`soty.quick-catalog-cancel.${TEAM}.${ACTOR}.${OTHER}`, String(Date.now()));
    render(<Cancellation />);
    await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
    expect(api.cancelUnfinished).toHaveBeenCalledTimes(1);
    expect(marker(OTHER)).not.toBeNull();
    await act(async () => void (await vi.advanceTimersByTimeAsync(5 * 60_000)));
    expect(api.cancelUnfinished).toHaveBeenCalledTimes(2);
    expect(marker(OTHER)).toBeNull();
  });
});

describe('what the first round left', () => {
  const half = (key: string) => {
    const answer = states(key, 'failed', 'failed');
    return {
      ...answer,
      rows: answer.rows.map((row, index) => ({ ...row, retry: index === 0 }))
    };
  };

  it('a row the server may still make stays with its batch; the rest comes back once', async () => {
    api.read.mockImplementation(async (_team, key: string) => half(key));
    write({ sent: [sentTable([kept('one'), kept('two')], { accepted: true })] });
    const first = open();
    await waitFor(() => expect(linksOf(stored().parked)).toEqual(['https://two.example']));
    expect(stored().sent).toHaveLength(1);
    expect(takenRows(stored())(kept('one'))).toBe(true);
    first.unmount();
    open();
    await waitFor(() => expect(api.read.mock.calls.length).toBeGreaterThan(1));
    await act(async () => undefined);
    expect([...stored().rows, ...stored().parked].map(row => row.sourceLink)).toEqual([
      'https://two.example'
    ]);
  });

  it('the answer to «Retry» stays, however often the batch is read after it', async () => {
    const answer = (key: string) => ({
      ...half(key),
      rows: half(key).rows.map((row, index) => (index ? { ...row, state: 'running' } : row))
    });
    api.submit.mockImplementation(async (_team, _actor, key: string) => answer(key));
    api.read.mockImplementation(async (_team, key: string) => answer(key));
    api.retryRow.mockRejectedValue(new TeamApiError('PERMISSION_DENIED', false));
    open();
    fillOne();
    fireEvent.click(await screen.findByRole('button', { name: 'Repeat' }));
    const said = (await screen.findByRole('alert')).textContent;
    const reads = api.read.mock.calls.length;
    await waitFor(() => expect(api.read.mock.calls.length).toBeGreaterThan(reads + 1), {
      timeout: 6_000
    });
    expect(screen.getByRole('alert').textContent).toBe(said);
  }, 15_000);

  it('the eleventh batch does not push the first one out', () => {
    let draft = { ...EMPTY, rows: [] as Kept[] };
    for (let index = 0; index < 12; index++)
      draft = sendTable({ ...draft, rows: [kept(`r${index}`)] }, `k${index}`, [
        kept(`r${index}`)
      ]) as typeof draft;
    expect(draft.sent).toHaveLength(12);
    write(draft);
    expect(stored().sent).toHaveLength(12);
  });

  it('with no room in the browser says so, and still sends the table', async () => {
    api.submit.mockImplementation(async (_team, _actor, key: string) => receipt(key));
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    try {
      open();
      fireEvent.change(link(1), { target: { value: 'https://one.example' } });
      // On screen, not only in the page: folded, the warning is there too.
      await waitFor(() =>
        expect(
          screen.getByText(/Your browser has no room/u).closest('[aria-hidden="true"], [inert]')
        ).toBeNull()
      );
      fireEvent.click(screen.getByRole('button', { name: 'pick creative' }));
      fireEvent.click(screen.getByRole('button', { name: 'Create 1 catalog' }));
      await waitFor(() => expect(api.submit).toHaveBeenCalledTimes(1));
    } finally {
      full.mockRestore();
    }
  });

  it('with no room, a canceled table is the form again and the window stays open', async () => {
    api.submit.mockReturnValue(new Promise(() => undefined));
    api.read.mockResolvedValue(null);
    api.cancelUnfinished.mockReturnValue(new Promise(() => undefined));
    const onClose = vi.fn();
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    try {
      open({ teamId: R2_TEAM, onClose });
      fillOne();
      await waitFor(() => expect(api.submit).toHaveBeenCalledTimes(1));
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(links()).toEqual(['https://one.example']));
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      full.mockRestore();
    }
  });

  it('a row the canceled batch had made does not go out in the next table', async () => {
    api.cancelUnfinished.mockImplementation(async (_team, _actor, key: string) =>
      states(key, 'ready', 'canceled')
    );
    api.submit.mockImplementation(async (_team, _actor, key: string) => receipt(key));
    write({ rows: [kept('one'), kept('two')] }, R2_TEAM);
    localStorage.setItem(
      `soty.quick-catalog-cancel.${R2_TEAM}.${ACTOR}.${OTHER}`,
      JSON.stringify({ at: Date.now(), rows: marksOf(sentTable([kept('one'), kept('two')])) })
    );
    open({ teamId: R2_TEAM });
    fireEvent.click(screen.getByRole('button', { name: 'Create 2 catalogs' }));
    await waitFor(() => expect(api.submit).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(api.submit.mock.calls[0])).toContain('https://two.example');
    expect(JSON.stringify(api.submit.mock.calls[0])).not.toContain('https://one.example');
    expect(api.submit.mock.calls[0]![2]).toBe(stored(R2_TEAM).sent[0]?.key);
  });

  /** Room for the marks of a table, not for its rows. */
  const tightStorage = () => {
    const write = Storage.prototype.setItem;
    let refused = 0;
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
      value: string
    ) {
      if (key.includes('quick-catalog-draft') && value.includes('sourceLink":"http')) {
        refused += 1;
        throw new DOMException('full', 'QuotaExceededError');
      }
      write.call(this, key, value);
    });
    return { refused: () => refused, restore: () => spy.mockRestore() };
  };

  it('with room for the marks alone, a refused table stays in the form with its warning', async () => {
    api.submit.mockRejectedValue(new TeamApiError('PERMISSION_DENIED', false));
    const tight = tightStorage();
    try {
      open();
      fillOne();
      await waitFor(() => expect(api.submit).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(links()).toEqual(['https://one.example']));
      expect(stored().sent).toEqual([]);
      // The form's own write comes a quarter of a second later, and has no room either.
      const before = tight.refused();
      await waitFor(() => expect(tight.refused()).toBeGreaterThan(before));
      expect(
        screen.getByText(/Your browser has no room/u).closest('[aria-hidden="true"], [inert]')
      ).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Create 1 catalog' }));
      await waitFor(() => expect(api.submit).toHaveBeenCalledTimes(2));
    } finally {
      tight.restore();
    }
  });

  it('with room for the marks alone, «New batch» keeps what was not made', async () => {
    const answer = async (_team: string, keyOrActor: string, key?: string) =>
      states(key ?? keyOrActor, 'ready', 'failed');
    api.submit.mockImplementation(answer);
    api.read.mockImplementation(answer);
    write({ rows: [kept('one'), kept('two')] });
    const tight = tightStorage();
    try {
      open();
      fireEvent.click(screen.getByRole('button', { name: 'Create 2 catalogs' }));
      fireEvent.click(await screen.findByRole('button', { name: 'New batch' }));
      expect(await screen.findByText('Unfinished rows: 1')).toBeTruthy();
      expect(links()).toEqual(['']);
      fireEvent.click(screen.getByRole('button', { name: 'Add to the table' }));
      await waitFor(() => expect(links()).toContain('https://two.example'));
      expect(links()).not.toContain('https://one.example');
    } finally {
      tight.restore();
    }
  });

  it('a row found made between two tries of the next table leaves it', async () => {
    api.submit.mockRejectedValueOnce(new TeamApiError('BACKEND_UNREACHABLE', true));
    api.submit.mockImplementation(async (_team, _actor, key: string) => receipt(key));
    api.read.mockResolvedValue(null);
    write({ rows: [kept('one'), kept('two')] });
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Create 2 catalogs' }));
    await screen.findAllByText('Sending again…');
    // The page's own round heard the cancel of the batch before: its record is gone by now.
    act(
      () =>
        void changeQuickCatalogDraft(TEAM, ACTOR, draft => ({
          ...draft,
          done: marksOf(sentTable([kept('one')]))
        }))
    );
    act(() => void window.dispatchEvent(new Event('online')));
    await waitFor(() => expect(api.submit).toHaveBeenCalledTimes(2));
    expect(JSON.stringify(api.submit.mock.calls[1])).toContain('https://two.example');
    expect(JSON.stringify(api.submit.mock.calls[1])).not.toContain('https://one.example');
    expect(api.submit.mock.calls[1]![2]).not.toBe(api.submit.mock.calls[0]![2]);
  });

  it('keeps the task a row was opened from', () => {
    write({ rows: [{ ...kept('one'), taskId: OTHER }] });
    expect(stored().rows[0]).toMatchObject({ taskId: OTHER });
    const { unmount } = open();
    fireEvent.change(link(1), { target: { value: 'https://new.example' } });
    unmount();
    expect(stored().rows[0]).toMatchObject({ sourceLink: 'https://new.example', taskId: OTHER });
  });

  it('a cancel not yet delivered goes before the next table', async () => {
    const order: string[] = [];
    api.cancelUnfinished.mockImplementation(async (_team, _actor, key: string) => {
      order.push('cancel');
      return fence(key);
    });
    api.submit.mockImplementation(async (_team, _actor, key: string) => {
      order.push('submit');
      return receipt(key);
    });
    localStorage.setItem(`soty.quick-catalog-cancel.${TEAM}.${ACTOR}.${OTHER}`, String(Date.now()));
    open();
    fillOne();
    await waitFor(() => expect(order).toEqual(['cancel', 'submit']));
  });
});

describe('the kept draft', () => {
  const draft = { ...EMPTY, rows: [kept('one'), kept('two')] };

  it('is per person, and never breaks on a spoilt note', () => {
    write({ rows: [kept('one')] });
    expect(readQuickCatalogDraft(TEAM, OTHER)).toEqual(EMPTY);
    expect(stored()).toEqual({ ...EMPTY, rows: [kept('one')] });
    localStorage.setItem(quickCatalogDraftKey(TEAM, ACTOR), '{"version":2,"at":');
    expect(stored()).toEqual(EMPTY);
  });

  it('a row made is known by what it held; edited since, it is other work', () => {
    const out = sendTable(draft, 'k', [kept('one')]);
    expect(linksOf(out.rows)).toEqual(['https://two.example']);
    expect(takenRows(out)(kept('one'))).toBe(true);
    expect(takenRows(out)(kept('one', 'https://new.example'))).toBe(false);
    const made = endSentTable(out, 'k', () => false);
    expect(takenRows(made)(kept('one'))).toBe(true);
    // Not made, it is the person's again and may go out once more.
    const back = endSentTable(out, 'k', () => true, 'rows');
    expect(linksOf(back.rows)).toEqual(['https://one.example', 'https://two.example']);
    expect(takenRows(back)(kept('one'))).toBe(false);
    expect(noteSentTable(out, 'other', { accepted: true })).toBe(out);
  });

  it('a table kept by its marks alone lets its rows go when it is given back', () => {
    const out = sendTableBriefly(draft, 'k', [kept('one')]);
    expect(out.sent[0]).toMatchObject({ key: 'k', rows: [] });
    expect(takenRows(out)(kept('one'))).toBe(true);
    expect(takenRows(endSentTable(out, 'k', () => true, 'rows'))(kept('one'))).toBe(false);
    expect(takenRows(endSentTable(out, 'k', () => false))(kept('one'))).toBe(true);
    write(out);
    expect(stored().sent[0]).toMatchObject({ key: 'k', rows: [] });
  });

  it('a window drops only the rows it knew', () => {
    const own = { rows: [kept('three')], parked: [] };
    expect(linksOf(keepWindow(draft, own, new Set(['one'])).rows)).toEqual([
      'https://three.example',
      'https://two.example'
    ]);
  });
});
