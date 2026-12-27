// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const admin = vi.hoisted(() => ({
  list: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
  order: vi.fn()
}));
vi.mock('../apps/web/src/api/knowledge-admin', () => ({ knowledgeAdmin: admin }));

import { loadLanguage } from '../apps/web/src/i18n';
import { KnowledgeVideosPanel } from '../apps/web/src/pages/admin/KnowledgeVideosPanel';

const VIDEOS = [
  {
    id: 4,
    place: 'members',
    youtubeId: 'aaaaaaaaaaa',
    durationSeconds: 45,
    titleUk: 'Запросити',
    titleEn: 'Invite'
  },
  {
    id: 9,
    place: 'members',
    youtubeId: 'bbbbbbbbbbb',
    durationSeconds: 35,
    titleUk: 'Змінити роль',
    titleEn: ''
  }
];

beforeAll(() => loadLanguage('uk'));
beforeEach(() => {
  window.localStorage.setItem('language', 'uk');
  admin.list.mockReset().mockResolvedValue(structuredClone(VIDEOS));
  admin.save.mockReset().mockResolvedValue(undefined);
  admin.remove.mockReset().mockResolvedValue(undefined);
  admin.order.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

const place = async (name: RegExp) => within(await screen.findByRole('region', { name }));

describe('the owner’s lists of videos', () => {
  it('shows a place’s videos in order, and no table where there is none', async () => {
    render(<KnowledgeVideosPanel />);
    const members = await place(/^Учасники/u);
    expect(members.getAllByRole('row')).toHaveLength(3);
    expect(members.getByDisplayValue('Запросити')).toBeTruthy();
    expect((await place(/^Завдання/u)).queryByRole('table')).toBeNull();
  });

  it('adds a video: nothing to save until the link and the length are right', async () => {
    const user = userEvent.setup();
    render(<KnowledgeVideosPanel />);
    const tasks = await place(/^Завдання/u);
    await user.click(tasks.getByRole('button', { name: /Додати відео/u }));
    const save = tasks.getByRole('button', { name: 'Зберегти' }) as HTMLButtonElement;
    await user.type(tasks.getByLabelText(/^Посилання/u), 'https://example.com/x');
    expect(tasks.getByText('Це не посилання на відео YouTube')).toBeTruthy();
    await user.clear(tasks.getByLabelText(/^Посилання/u));
    await user.type(tasks.getByLabelText(/^Посилання/u), 'https://youtu.be/M7lc1UVf-VE');
    expect(save.disabled).toBe(true);
    await user.type(tasks.getByLabelText(/^Довжина/u), '55');
    await user.type(tasks.getByLabelText(/^Назва українською/u), ' Створити завдання ');
    await user.click(save);
    expect(admin.save).toHaveBeenCalledWith({
      id: null,
      place: 'tasks',
      youtubeId: 'M7lc1UVf-VE',
      durationSeconds: 55,
      titleUk: 'Створити завдання',
      titleEn: ''
    });
    await waitFor(() => expect(tasks.queryByRole('table')).toBeNull());
  });

  it('moves a video at once, the ends having nowhere to go', async () => {
    const user = userEvent.setup();
    render(<KnowledgeVideosPanel />);
    const members = await place(/^Учасники/u);
    const up = members.getAllByRole('button', { name: /^Вище/u }) as HTMLButtonElement[];
    expect(up[0]!.disabled).toBe(true);
    await user.click(up[1]!);
    expect(admin.order).toHaveBeenCalledWith('members', [9, 4]);
  });

  it('asks before it removes a video', async () => {
    const user = userEvent.setup();
    render(<KnowledgeVideosPanel />);
    const members = await place(/^Учасники/u);
    await user.click(members.getAllByRole('button', { name: /^Прибрати/u })[1]!);
    expect(admin.remove).not.toHaveBeenCalled();
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/«Змінити роль»/u)).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Прибрати' }));
    await waitFor(() => expect(admin.remove).toHaveBeenCalledWith(9));
  });

  it('says a repeated video is one, and keeps what was typed', async () => {
    admin.save.mockRejectedValue(new Error('KNOWLEDGE_VIDEO_REPEATED'));
    const user = userEvent.setup();
    render(<KnowledgeVideosPanel />);
    const members = await place(/^Учасники/u);
    const link = members.getAllByLabelText(/^Посилання/u)[1] as HTMLInputElement;
    await user.clear(link);
    await user.type(link, 'aaaaaaaaaaa');
    await user.click(members.getAllByRole('button', { name: 'Зберегти' })[1]!);
    expect((await screen.findByRole('alert')).textContent).toContain('вже є в цьому місці');
    expect((members.getAllByLabelText(/^Посилання/u)[1] as HTMLInputElement).value).toBe(
      'aaaaaaaaaaa'
    );
  });
});
