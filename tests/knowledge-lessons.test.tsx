// @vitest-environment jsdom
import React, { createRef } from 'react';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * 094 — a place with a list of videos: the article plays them one by one, the popover offers the
 * first unwatched. The database answers through its RPC names, in the shapes of 20270325140000 and
 * 20270401100000: it alone says that a video is watched, and that it paid.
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

import { creditsApi } from '../apps/web/src/api/assistant';
import { parseKnowledgeState } from '../apps/web/src/api/knowledge';
import { YOUTUBE_EMBED_ORIGIN } from '../apps/web/src/components/ui/YouTubePlayer';
import { loadLanguage } from '../apps/web/src/i18n';
import { KnowledgeAtlas, KnowledgePopover } from '../apps/web/src/knowledge/KnowledgeSurface';
import { parseKnowledgeList, resetKnowledgeList } from '../apps/web/src/knowledge/knowledge-list';
import { resetPlayed } from '../apps/web/src/knowledge/watch-report';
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

const atlas = (
  videos: unknown,
  reward: object | null = null,
  left: object = {},
  counted: number[] = [1]
) => settled({ videos, left, reward, counted });
/** `knowledge_video_played`: the video is watched, and the place's state after it. */
const played = (state: unknown = null, over: object = {}) =>
  settled({ left: 0, wait: 0, watched: true, counted: true, reward: null, state, ...over });

let answers: Record<string, () => unknown>;
/** What a test's player gives: nothing but the start and the end, so no seconds. */
const sent = (video: number, ended: boolean) => ({
  p_video: video,
  p_version: 1,
  p_spans: [],
  p_ended: ended
});
const settled = (value: unknown) => Promise.resolve({ data: value, error: null });
const failed = (message: string) => Promise.resolve({ data: null, error: { message } });

beforeAll(() => loadLanguage('uk'));
beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem('language', 'uk');
  track.mockReset();
  answers = {
    knowledge_guide_state: () => settled(stateOf(LIST[1]!, 3)),
    knowledge_atlas_open: () => atlas(LIST),
    knowledge_guide_mark: () => settled(null),
    knowledge_video_played: () => played()
  };
  rpc.mockReset().mockImplementation(async (name: string, args?: { p_ended: boolean }) => {
    const answer = (await answers[name]!()) as { data: { reward: object | null } | null };
    if (name !== 'knowledge_video_played' || args!.p_ended || !answer.data) return answer;
    // The end was not reached yet: nothing is watched, nobody is paid.
    const reward = answer.data.reward && { ...answer.data.reward, given: 0, paid: [1] };
    return {
      data: { left: 30, wait: 0, watched: false, counted: false, reward, state: null },
      error: null
    };
  });
  resetKnowledgeStore();
  resetKnowledgeList();
  resetPlayed();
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
    answers.knowledge_atlas_open = () =>
      new Promise(resolve => {
        arrive = videos => resolve({ data: { videos, left: {}, reward: null }, error: null });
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
    answers.knowledge_video_played = () => played(stateOf(LIST[2]!, 3, [opened]));
    const user = userEvent.setup();
    openAtlas();
    await waitFor(() => expect(rows()).toHaveLength(3));
    await user.click(rows()[1]!);
    await say(1);
    await say(0);
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('knowledge_video_played', sent(2, true)));
    await waitFor(() => expect(currentRow()).toBe(2));
    expect(rows()[1]!.textContent).toContain('Переглянуто');
    expect(frame()).toBeNull();
    await waitFor(() => expect(knowledgeSnapshot().videos.get('members')?.id).toBe(3));
    // The place is not finished: its pin stays, quiet.
    expect(guideMarkState(knowledgeSnapshot(), 'members')).toBe('seen');
  });

  it('after the last video the place is finished and its pin goes', async () => {
    const done = { place: 'members', video_version: 4, opened: true, completed: true };
    answers.knowledge_video_played = () =>
      played(stateOf(LIST[0]!, 3, [{ ...done, dismissed: true }]));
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
    answers.knowledge_atlas_open = () => failed('offline');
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

  it('one video has no list, and its end closes the place', async () => {
    const only = lesson(7, null);
    answers.knowledge_guide_state = () => settled(stateOf(only, 1));
    answers.knowledge_atlas_open = () => atlas([only]);
    const user = userEvent.setup();
    openAtlas();
    const done = { place: 'members', video_version: 4, opened: true, completed: true };
    answers.knowledge_video_played = () => played(stateOf(only, 1, [{ ...done, dismissed: true }]));
    // No title of its own: the place's name.
    await user.click(await screen.findByRole('button', { name: 'Відтворити: Учасники' }));
    expect(screen.queryByRole('list', { name: 'Відео по кроках' })).toBeNull();
    await say(1);
    await say(0);
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('knowledge_video_played', sent(7, true)));
    await waitFor(() => expect(guideMarkState(knowledgeSnapshot(), 'members')).toBe('hidden'));
  });
});

describe('when the database or the keyboard needs care', () => {
  it('keeps what was played while offline, goes on, and sends it at the next opening', async () => {
    answers.knowledge_video_played = () => failed('offline');
    const user = userEvent.setup();
    openAtlas();
    await waitFor(() => expect(rows()).toHaveLength(3));
    await user.click(rows()[1]!);
    await say(1);
    await say(0);
    await waitFor(() => expect(currentRow()).toBe(2));
    expect(rows()[1]!.textContent).not.toContain('Переглянуто');
    cleanup();
    // Another tab, another day: only the browser's storage is left.
    resetPlayed();
    answers.knowledge_video_played = () => played(stateOf(LIST[2]!, 3));
    rpc.mockClear();
    openAtlas();
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('knowledge_video_played', sent(2, true)));
    await waitFor(() => expect(knowledgeSnapshot().videos.get('members')?.id).toBe(3));
  });

  it('leaves an unticked «Більше не показувати» unticked when a late answer ticks it', async () => {
    const only = lesson(7, null);
    const done = { place: 'members', video_version: 4, opened: true, completed: true };
    answers.knowledge_guide_state = () =>
      settled(stateOf(only, 1, [{ ...done, dismissed: false }]));
    answers.knowledge_atlas_open = () => atlas([only]);
    answers.knowledge_video_played = () => played(stateOf(only, 1, [{ ...done, dismissed: true }]));
    const user = userEvent.setup();
    openAtlas();
    await user.click(await screen.findByRole('button', { name: 'Відтворити: Учасники' }));
    await say(1);
    await say(0);
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith('knowledge_guide_mark', {
        p_place: 'members',
        p_version: 4,
        p_event: 'restored'
      })
    );
    expect(guideMarkState(knowledgeSnapshot(), 'members')).toBe('seen');
  });

  it('says that the list did not load and reads it again on the button', async () => {
    answers.knowledge_atlas_open = () => failed('offline');
    const user = userEvent.setup();
    openAtlas();
    expect(await screen.findByText('Не вдалося завантажити список відео.')).toBeTruthy();
    answers.knowledge_atlas_open = () => atlas(LIST);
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
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('aria-label')).toBe('Відтворити: Прибрати людину')
    );
  });
});

describe('чарунки for a watched video', () => {
  const credits = {
    daily: 10,
    bonus: 20,
    available: 30,
    grant: 10,
    day: '2027-04-01',
    resetsAt: '2027-04-01T21:00:00Z',
    paidOpen: true,
    recent: []
  };
  const pays = (paid: number[], given = 0) => ({
    cells: 20,
    given,
    paid,
    credits: given ? credits : null
  });
  const face = (row: number) => rows()[row]!.querySelector('.kg-reward')?.getAttribute('data-face');
  const more = () => document.querySelector('.kg-reward-more')?.textContent;

  it('says what each video pays, and what the rest of the list does', async () => {
    answers.knowledge_atlas_open = () => atlas(LIST, pays([1]), { 2: 20 });
    openAtlas();
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect([face(0), face(1), face(2)]).toEqual(['paid', 'offer', 'offer']);
    expect(rows()[1]!.textContent).toContain('+20 чарунок');
    expect(more()).toBe('Ще 2 ролики, +40 чарунок');
  });

  it('says not a word to a person without a tariff', async () => {
    openAtlas();
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(document.querySelector('.kg-reward, .kg-reward-more')).toBeNull();
    // The article «Тариф і чарунки» keeps its name.
    const text = document.querySelector('.kg-atlas-article')!.textContent!;
    expect(text.replace('Тариф і чарунки', '')).not.toMatch(/чарун/iu);
  });

  it('a paid video becomes «Отримано» and the next one takes the player', async () => {
    answers.knowledge_atlas_open = () => atlas(LIST, pays([1]));
    answers.knowledge_video_played = () =>
      played(stateOf(LIST[2]!, 3), { reward: pays([1, 2], 20) });
    const user = userEvent.setup();
    openAtlas();
    await waitFor(() => expect(rows()).toHaveLength(3));
    await user.click(rows()[1]!);
    await say(1);
    await say(0);
    await waitFor(() => expect(currentRow()).toBe(2));
    expect(face(1)).toBe('paid');
    expect(more()).toBe('Ще 1 ролик, +20 чарунок');
    expect(await screen.findByText('+20 чарунок. Чарунки: 30')).toBeTruthy();
  });

  it('a jump to the end keeps the player and says how much is left', async () => {
    answers.knowledge_atlas_open = () => atlas(LIST, pays([1]));
    answers.knowledge_video_played = () =>
      played(null, { left: 28, watched: false, counted: false, reward: pays([1]) });
    const user = userEvent.setup();
    openAtlas();
    await waitFor(() => expect(rows()).toHaveLength(3));
    await user.click(rows()[1]!);
    await say(1);
    await say(0);
    await waitFor(() => expect(face(1)).toBe('left'));
    expect(currentRow()).toBe(1);
    expect(frame()).not.toBeNull();
    expect(screen.getAllByRole('status').map(node => node.textContent)).toContain('Ще 0:28');
  });

  it('a watched and paid video is played again without a word to the database', async () => {
    answers.knowledge_atlas_open = () => atlas(LIST, pays([1]));
    const user = userEvent.setup();
    openAtlas();
    await waitFor(() => expect(rows()).toHaveLength(3));
    await user.click(rows()[0]!);
    await say(1);
    await say(0);
    await waitFor(() => expect(currentRow()).toBe(1));
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain('knowledge_video_played');
  });

  it('a video ticked before watching was counted is counted when it is played again', async () => {
    // Nothing is promised to this person now; a tariff later pays for what was played.
    answers.knowledge_atlas_open = () => atlas(LIST, null, {}, []);
    const user = userEvent.setup();
    openAtlas();
    await waitFor(() => expect(rows()).toHaveLength(3));
    await user.click(rows()[0]!);
    await say(1);
    await say(0);
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('knowledge_video_played', sent(1, true)));
  });

  it('counts nothing from the one video that is known before the list', async () => {
    let arrive = () => {};
    answers.knowledge_video_played = () => played(null, { reward: pays([1, 2]) });
    answers.knowledge_atlas_open = () =>
      new Promise(resolve => {
        arrive = () => void atlas(LIST, pays([1, 2])).then(resolve);
      });
    window.localStorage.setItem(
      'soty.atlas-played.user-1',
      JSON.stringify({ 2: { version: 1, place: 'members', spans: [0, 5], ended: true } })
    );
    openAtlas();
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('knowledge_atlas_open'));
    expect(more()?.trim()).toBe('');
    await act(async () => arrive());
    await waitFor(() => expect(more()).toBe('Ще 1 ролик, +20 чарунок'));
  });

  it('reads the balance when the answer that paid was lost', async () => {
    answers.knowledge_atlas_open = () => atlas(LIST, pays([1]));
    answers.knowledge_video_played = () =>
      played(stateOf(LIST[2]!, 3), { reward: pays([1, 2], 0) });
    const user = userEvent.setup();
    openAtlas();
    await waitFor(() => expect(rows()).toHaveLength(3));
    const read = vi.spyOn(creditsApi, 'status').mockResolvedValue(credits);
    await user.click(rows()[1]!);
    await say(1);
    await say(0);
    await waitFor(() => expect(face(1)).toBe('paid'));
    expect(read).toHaveBeenCalledTimes(1);
    read.mockRestore();
  });

  it('the popover promises it too', async () => {
    answers.knowledge_atlas_open = () => atlas(LIST, pays([]));
    ensureKnowledgeLoaded('user-1', { immediate: true });
    await waitFor(() => expect(knowledgeSnapshot().status).toBe('ready'));
    const anchor = createRef<HTMLButtonElement>();
    render(
      <>
        <button ref={anchor}>pin</button>
        <KnowledgePopover place="members" anchor={anchor} onClose={() => {}} />
      </>
    );
    await waitFor(() =>
      expect(document.querySelector('.kg-popover-head .kg-reward')?.textContent).toContain('+20')
    );
  });
});

describe('the popover', () => {
  it('keeps the video it opened with and leads to all of them', async () => {
    answers.knowledge_video_played = () => played(stateOf(LIST[2]!, 3));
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
