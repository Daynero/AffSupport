// @vitest-environment jsdom
import React, { createRef } from 'react';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * 094 — a place with a list of videos: the article plays them one by one, the popover offers the
 * first unwatched. The database answers through its RPC names, in the shapes of 20270325140000.
 */

const rpc = vi.hoisted(() => vi.fn());
const track = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/lib/supabase', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/lib/supabase')>()),
  requireSupabaseClient: () => ({ rpc }),
  withFreshSession: (run: () => unknown) => run()
}));
vi.mock('../apps/web/src/analytics/service', () => ({
  analytics: { track, setLocale: vi.fn() }
}));
vi.mock('../apps/web/src/auth/AuthContext', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/auth/AuthContext')>()),
  useOptionalAuth: () => ({ status: 'authenticated', user: { id: 'user-1' } })
}));

import { parseKnowledgeState } from '../apps/web/src/api/knowledge';
import { YOUTUBE_EMBED_ORIGIN } from '../apps/web/src/components/ui/YouTubePlayer';
import { loadLanguage } from '../apps/web/src/i18n';
import { KnowledgeAtlas, KnowledgePopover } from '../apps/web/src/knowledge/KnowledgeSurface';
import { parseKnowledgeList, resetKnowledgeList } from '../apps/web/src/knowledge/knowledge-list';
import {
  ensureKnowledgeLoaded,
  guideMarkState,
  knowledgeSnapshot,
  resetKnowledgeStore
} from '../apps/web/src/knowledge/knowledge-store';

const lesson = (id: number, titleUk: string | null, watched = false, place = 'members') => ({
  id,
  place,
  youtube_id: `video-${String(id).padStart(5, '0')}`,
  duration_seconds: 30 + id,
  version: 1,
  title_uk: titleUk,
  title_en: null,
  watched
});
const LIST = [
  lesson(1, 'Запросити людину', true),
  lesson(2, 'Змінити роль'),
  lesson(3, 'Прибрати людину')
];
const stateOf = (
  offered: ReturnType<typeof lesson>,
  total: number,
  marks: object[] = []
): Record<string, unknown> => ({
  enabled: true,
  videos: [
    {
      place: offered.place,
      youtube_id: offered.youtube_id,
      duration_seconds: offered.duration_seconds,
      version: 4,
      id: offered.id,
      video_version: 1,
      title_uk: offered.title_uk,
      title_en: offered.title_en,
      total
    }
  ],
  progress: marks
});

let answers: Record<string, () => unknown>;
const settled = (value: unknown) => Promise.resolve({ data: value, error: null });
const failed = (message: string) => Promise.resolve({ data: null, error: { message } });

beforeAll(() => loadLanguage('uk'));
beforeEach(() => {
  window.localStorage.setItem('language', 'uk');
  track.mockReset();
  answers = {
    knowledge_guide_state: () => settled(stateOf(LIST[1]!, 3)),
    knowledge_guide_list: () => settled(LIST),
    knowledge_guide_mark: () => settled(null),
    knowledge_video_watched: () => settled(null)
  };
  rpc.mockReset().mockImplementation((name: string) => answers[name]!());
  resetKnowledgeStore();
  resetKnowledgeList();
});
afterEach(cleanup);

const openAtlas = (place: 'members' | 'space-history' = 'members') =>
  render(<KnowledgeAtlas request={{ open: true, place, spaceId: 's1' }} />);
const rows = () =>
  within(screen.getByRole('list', { name: 'Відео по кроках' })).getAllByRole('button');
const currentRow = () => rows().findIndex(row => row.getAttribute('aria-current') === 'true');
const frame = () => document.querySelector('iframe');
/** What YouTube's player says: 1 is playing, 0 is the end. */
const say = (state: number) =>
  act(async () => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: JSON.stringify({ event: 'onStateChange', info: state }),
        origin: YOUTUBE_EMBED_ORIGIN,
        source: frame()!.contentWindow
      })
    );
  });

describe('an article with several videos', () => {
  it('lists them in order and starts on the first one not watched', async () => {
    openAtlas();
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(rows()[0]!.textContent).toContain('Запросити людину');
    expect(rows()[0]!.textContent).toContain('Переглянуто');
    expect(rows()[1]!.textContent).toContain('0:32');
    expect(currentRow()).toBe(1);
    expect(frame()).toBeNull();
    expect(screen.getByRole('button', { name: 'Відтворити: Змінити роль' })).toBeTruthy();
  });

  it('says nothing under the player that the coming list would take back', async () => {
    let arrive = (_rows: unknown) => {};
    answers.knowledge_guide_list = () =>
      new Promise(resolve => {
        arrive = data => resolve({ data, error: null });
      });
    openAtlas();
    expect(await screen.findByRole('button', { name: 'Відтворити: Змінити роль' })).toBeTruthy();
    expect(document.querySelectorAll('.kg-lessons-coming .ui-skeleton')).toHaveLength(3);
    expect(screen.queryByText(/0:32/u)).toBeNull();
    await act(async () => arrive(LIST));
    expect(rows()).toHaveLength(3);
    expect(document.querySelector('.kg-lessons-coming')).toBeNull();
  });

  it('brings the asked article into view, on opening and on every other place', () => {
    const shown: string[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      shown.push(this.querySelector('h3')?.textContent ?? '');
    };
    try {
      const { rerender } = openAtlas();
      rerender(<KnowledgeAtlas request={{ open: true, place: 'space-history', spaceId: 's1' }} />);
      expect(shown).toEqual(['Учасники', 'Історія простору']);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('plays a pressed row at once, and the same playing row is not started over', async () => {
    const user = userEvent.setup();
    openAtlas();
    await waitFor(() => expect(rows()).toHaveLength(3));
    await user.click(rows()[2]!);
    expect(currentRow()).toBe(2);
    expect(frame()!.getAttribute('src')).toContain('/embed/video-00003');
    await say(1);
    expect(track).toHaveBeenCalledWith('knowledge_video_started', {
      feature_identifier: 'members',
      source_kind: 'atlas',
      result_position: 3
    });
    const playing = frame();
    await user.click(rows()[2]!);
    expect(frame()).toBe(playing);
  });

  it('ticks a video at its end and hands the player to the next, on its poster', async () => {
    const opened = { place: 'members', video_version: 4, opened: true, completed: false };
    answers.knowledge_video_watched = () => settled(stateOf(LIST[2]!, 3, [opened]));
    const user = userEvent.setup();
    openAtlas();
    await waitFor(() => expect(rows()).toHaveLength(3));
    await user.click(rows()[1]!);
    await say(1);
    await say(0);
    expect(rpc).toHaveBeenCalledWith('knowledge_video_watched', { p_video: 2, p_version: 1 });
    expect(rows()[1]!.textContent).toContain('Переглянуто');
    expect(currentRow()).toBe(2);
    expect(frame()).toBeNull();
    await waitFor(() => expect(knowledgeSnapshot().videos.get('members')?.id).toBe(3));
    // The place is not finished: its pin stays, quiet.
    expect(guideMarkState(knowledgeSnapshot(), 'members')).toBe('seen');
  });

  it('after the last video the place is finished and its pin goes', async () => {
    const done = { place: 'members', video_version: 4, opened: true, completed: true };
    answers.knowledge_video_watched = () =>
      settled(stateOf(LIST[0]!, 3, [{ ...done, dismissed: true }]));
    const user = userEvent.setup();
    openAtlas();
    await waitFor(() => expect(rows()).toHaveLength(3));
    await user.click(rows()[2]!);
    await say(1);
    await say(0);
    expect(currentRow()).toBe(2);
    await waitFor(() => expect(guideMarkState(knowledgeSnapshot(), 'members')).toBe('hidden'));
  });

  it('finds a place by the title of its video', async () => {
    const user = userEvent.setup();
    openAtlas();
    await waitFor(() => expect(rows()).toHaveLength(3));
    await user.type(screen.getByRole('searchbox'), 'прибрати людину');
    const contents = within(screen.getByRole('navigation', { name: 'Зміст' }));
    expect(contents.getAllByRole('button', { name: /Учасники/u }).length).toBeGreaterThan(0);
    expect(contents.queryByRole('button', { name: /Провідник/u })).toBeNull();
  });
});

describe('an article without a list', () => {
  it('shows the video of the state when the list cannot be read', async () => {
    answers.knowledge_guide_list = () => failed('offline');
    openAtlas();
    await screen.findByRole('button', { name: 'Відтворити: Змінити роль' });
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Відео по кроках' })).toBeNull());
  });

  it('is text alone where a place has no video', async () => {
    openAtlas('space-history');
    await waitFor(() => expect(knowledgeSnapshot().status).toBe('ready'));
    expect(screen.getByRole('heading', { name: 'Історія простору' })).toBeTruthy();
    expect(document.querySelector('.ui-youtube')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('one video has no list, and its end closes the place at once', async () => {
    const only = lesson(7, null);
    answers.knowledge_guide_state = () => settled(stateOf(only, 1));
    answers.knowledge_guide_list = () => settled([only]);
    const user = userEvent.setup();
    openAtlas();
    // No title of its own: the place's name.
    await user.click(await screen.findByRole('button', { name: 'Відтворити: Учасники' }));
    expect(screen.queryByRole('list', { name: 'Відео по кроках' })).toBeNull();
    await say(1);
    await say(0);
    expect(rpc).toHaveBeenCalledWith('knowledge_guide_mark', {
      p_place: 'members',
      p_version: 4,
      p_event: 'completed'
    });
    expect(guideMarkState(knowledgeSnapshot(), 'members')).toBe('hidden');
  });
});

describe('when the database or the keyboard needs care', () => {
  it('sends a «watched» again, and once more at the next opening if it never arrived', async () => {
    let calls = 0;
    answers.knowledge_video_watched = () => {
      calls += 1;
      return failed('offline');
    };
    const user = userEvent.setup();
    openAtlas();
    await waitFor(() => expect(rows()).toHaveLength(3));
    await user.click(rows()[1]!);
    await say(1);
    vi.useFakeTimers();
    try {
      await say(0);
      await act(() => vi.advanceTimersByTimeAsync(6_000));
      expect(calls).toBe(3);
    } finally {
      vi.useRealTimers();
    }
    cleanup();
    answers.knowledge_video_watched = () => settled(stateOf(LIST[2]!, 3));
    rpc.mockClear();
    openAtlas();
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith('knowledge_video_watched', { p_video: 2, p_version: 1 })
    );
    await waitFor(() => expect(knowledgeSnapshot().videos.get('members')?.id).toBe(3));
  });

  it('keeps the mark of a place with one video too, and leaves an unticked box unticked', async () => {
    const only = lesson(7, null);
    answers.knowledge_guide_state = () => settled(stateOf(only, 1));
    answers.knowledge_guide_list = () => settled([only]);
    answers.knowledge_guide_mark = () => failed('offline');
    const sent = (event: string) =>
      rpc.mock.calls.filter(([, args]) => (args as { p_event?: string })?.p_event === event);
    const user = userEvent.setup();
    openAtlas();
    await user.click(await screen.findByRole('button', { name: 'Відтворити: Учасники' }));
    await say(1);
    vi.useFakeTimers();
    try {
      await say(0);
      await act(() => vi.advanceTimersByTimeAsync(6_000));
      expect(sent('completed')).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
    await user.click(screen.getByRole('checkbox', { name: 'Більше не показувати' }));
    cleanup();
    const done = { place: 'members', video_version: 4, opened: true, completed: true };
    answers.knowledge_video_watched = () =>
      settled(stateOf(only, 1, [{ ...done, dismissed: true }]));
    answers.knowledge_guide_mark = () => settled(null);
    rpc.mockClear();
    openAtlas();
    await waitFor(() => expect(sent('restored')).toHaveLength(1));
    expect(rpc).toHaveBeenCalledWith('knowledge_video_watched', { p_video: 7, p_version: 1 });
    expect(guideMarkState(knowledgeSnapshot(), 'members')).toBe('seen');
  });

  it('says that the list did not load and reads it again on the button', async () => {
    answers.knowledge_guide_list = () => failed('offline');
    const user = userEvent.setup();
    openAtlas();
    expect(await screen.findByText('Не вдалося завантажити список відео.')).toBeTruthy();
    answers.knowledge_guide_list = () => settled(LIST);
    await user.click(screen.getByRole('button', { name: 'Спробувати знову' }));
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(screen.queryByText('Не вдалося завантажити список відео.')).toBeNull();
  });

  it('keeps the focus in the player when a video ends and the next one takes its place', async () => {
    const user = userEvent.setup();
    openAtlas();
    await waitFor(() => expect(rows()).toHaveLength(3));
    await user.click(rows()[1]!);
    await say(1);
    act(() => frame()!.focus());
    await say(0);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Відтворити: Прибрати людину');
  });
});

describe('the popover', () => {
  it('keeps the video it opened with and leads to all of them', async () => {
    answers.knowledge_video_watched = () => settled(stateOf(LIST[2]!, 3));
    ensureKnowledgeLoaded('user-1', { immediate: true });
    await waitFor(() => expect(knowledgeSnapshot().status).toBe('ready'));
    const anchor = createRef<HTMLButtonElement>();
    const user = userEvent.setup();
    render(
      <>
        <button ref={anchor}>pin</button>
        <KnowledgePopover place="members" anchor={anchor} onClose={() => {}} />
      </>
    );
    await user.click(await screen.findByRole('button', { name: 'Відтворити: Змінити роль' }));
    await say(1);
    await say(0);
    await waitFor(() => expect(knowledgeSnapshot().videos.get('members')?.id).toBe(3));
    expect(frame()!.getAttribute('src')).toContain('/embed/video-00002');
    expect(screen.getByRole('button', { name: 'Усі 3 відео' })).toBeTruthy();
  });
});

describe('what the database answers', () => {
  it('reads the state of a database that keeps one video a place', () => {
    const { videos } = parseKnowledgeState({
      enabled: true,
      videos: [{ place: 'tasks', youtube_id: 'M7lc1UVf-VE', duration_seconds: 45, version: 2 }],
      progress: []
    });
    expect(videos).toEqual([
      {
        place: 'tasks',
        youtubeId: 'M7lc1UVf-VE',
        durationSeconds: 45,
        version: 2,
        id: null,
        videoVersion: 1,
        titleUk: null,
        titleEn: null,
        total: 1
      }
    ]);
  });

  it('drops list rows it cannot show and refuses what is not a list', () => {
    expect(
      parseKnowledgeList([
        LIST[0],
        { ...LIST[1], place: 'nowhere' },
        { ...LIST[1], youtube_id: 'broken' },
        null
      ]).map(row => row.id)
    ).toEqual([1]);
    expect(() => parseKnowledgeList(null)).toThrow('INVALID_RESPONSE');
  });
});
