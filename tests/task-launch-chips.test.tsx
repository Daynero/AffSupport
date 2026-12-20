// @vitest-environment jsdom
import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/*
 * Owner, 2026-12-05: a launch's address in a task's brief reads as a chip with the launch's
 * offer and ad account, sits in the text like a word, and a click opens the launch.
 */

const state = vi.hoisted(() => ({ navigate: vi.fn(), list: vi.fn() }));
vi.mock('../apps/web/src/lib/navigation', async original => ({
  ...(await original<typeof import('../apps/web/src/lib/navigation')>()),
  navigateTo: state.navigate
}));
vi.mock('../apps/web/src/api/team', async original => {
  const real = await original<typeof import('../apps/web/src/api/team')>();
  return { ...real, launchApi: { ...real.launchApi, list: state.list } };
});

const { TaskNoteEditor, TaskNoteText } = await import('../apps/web/src/team/tasks/TaskNoteEditor');
const { parseTaskNote, forgetLaunchChipNames } =
  await import('../apps/web/src/team/tasks/taskLaunchLinks');

const TEAM = '17d5b2c2-fffd-49c3-a006-d86317450be0';
const OTHER = '94eff3f2-ba92-4efa-a86a-1956b08a11b8';
const ONE = '6a1308aa-f31a-437a-b043-596478ca90f6';
const TWO = '3afc85c7-8f1c-4c3d-be91-39ceddfeb088';
const url = (team: string, launch: string, host = 'https://next.soty.pp.ua') =>
  `${host}/team/${team}/launches?launch=${launch}`;

beforeEach(() => {
  localStorage.setItem('language', 'en');
  state.list.mockImplementation(async (_team: string, filter: { ids: string[] }) => ({
    items: filter.ids
      .filter(id => id === ONE)
      .map(id => ({ id, offer: 'ProCaps TR', social: 'g4-569', creativeAlias: 'TR_32' })),
    nextCursor: null
  }));
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  forgetLaunchChipNames();
  state.navigate.mockReset();
  state.list.mockReset();
});

function Field({ initial, onChange }: { initial: string; onChange?: (value: string) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <TaskNoteEditor
      teamId={TEAM}
      label="Description"
      value={value}
      maxLength={2_000}
      onChange={next => {
        setValue(next);
        onChange?.(next);
      }}
    />
  );
}

it('reads the launches of its own space out of a brief, from any host, with their place', () => {
  const text = `Залити ${url(TEAM, ONE)}&tab=result, потім\n${url(OTHER, TWO)} і ${url(TEAM, TWO, 'http://127.0.0.1:5177')}`;
  expect(parseTaskNote(text, TEAM)).toEqual([
    'Залити ',
    { launchId: ONE, url: `${url(TEAM, ONE)}&tab=result` },
    `, потім\n`,
    { external: url(OTHER, TWO) },
    ' і ',
    { launchId: TWO, url: url(TEAM, TWO, 'http://127.0.0.1:5177') }
  ]);
});

it('draws a launch as its offer and ad account, in one read for every launch named', async () => {
  render(<Field initial={`Перевір ${url(TEAM, ONE)} і ${url(TEAM, TWO)}`} />);
  const field = screen.getByRole('textbox', { name: 'Description' });
  await waitFor(() =>
    expect(field.textContent).toBe('Перевір ProCaps TR · g4-569 і Launch unavailable')
  );
  expect(state.list).toHaveBeenCalledOnce();
  expect(state.list).toHaveBeenCalledWith(TEAM, { ids: [ONE, TWO] }, 100);
  const chip = field.querySelector('a.task-launch-chip')!;
  expect(chip.getAttribute('contenteditable')).toBe('false');
  expect(chip.getAttribute('href')).toBe(`/team/${TEAM}/launches?launch=${ONE}`);
  expect(field.querySelectorAll('[data-missing]')).toHaveLength(1);
});

it('keeps the address in the brief while text is typed around the chip', () => {
  const change = vi.fn();
  render(<Field initial={`A ${url(TEAM, ONE)}`} onChange={change} />);
  const field = screen.getByRole('textbox', { name: 'Description' });
  field.append(document.createTextNode(' — завтра'));
  fireEvent.input(field);
  expect(change).toHaveBeenLastCalledWith(`A ${url(TEAM, ONE)} — завтра`);
  // The chip deleted as one piece takes its whole address with it.
  field.querySelector('a.task-launch-chip')!.remove();
  fireEvent.input(field);
  expect(change).toHaveBeenLastCalledWith('A  — завтра');
});

it('turns a pasted address into its chip and keeps lines', () => {
  const change = vi.fn();
  render(<Field initial="" onChange={change} />);
  const field = screen.getByRole('textbox', { name: 'Description' });
  field.focus();
  fireEvent.paste(field, {
    clipboardData: { getData: () => `Запуски:\r\n${url(TEAM, ONE)}` }
  });
  expect(change).toHaveBeenLastCalledWith(`Запуски:\n${url(TEAM, ONE)}`);
  expect(field.querySelectorAll('a.task-launch-chip')).toHaveLength(1);
  expect(field.querySelectorAll('br')).toHaveLength(1);
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(change).toHaveBeenLastCalledWith(`Запуски:\n${url(TEAM, ONE)}\n`);
  fireEvent.keyDown(field, { key: 'z', metaKey: true });
  expect(change).toHaveBeenLastCalledWith(`Запуски:\n${url(TEAM, ONE)}`);
});

it('opens the launch on a click, the launch choosing its settings or its result', async () => {
  const saved = vi.fn();
  render(
    <TaskNoteEditor
      teamId={TEAM}
      label="Description"
      value={url(TEAM, ONE)}
      maxLength={2_000}
      onChange={vi.fn()}
      onOpenLaunch={saved}
    />
  );
  fireEvent.click(document.querySelector('a.task-launch-chip')!);
  expect(saved).toHaveBeenCalledOnce();
  expect(state.navigate).toHaveBeenCalledWith(`/team/${TEAM}/launches?launch=${ONE}`);
});

it('refuses a brief longer than a brief may be', () => {
  const change = vi.fn();
  render(<Field initial="abc" onChange={change} />);
  const field = screen.getByRole('textbox', { name: 'Description' });
  field.textContent = 'x'.repeat(2_001);
  fireEvent.input(field);
  expect(change).not.toHaveBeenCalled();
  expect(field.textContent).toBe('abc');
});

it('shows the chips on a card without making them links', async () => {
  const { container } = render(
    <p>
      <TaskNoteText teamId={TEAM} text={`Перевір ${url(TEAM, ONE)}`} />
    </p>
  );
  await act(async () => {});
  await waitFor(() => expect(container.textContent).toBe('Перевір ProCaps TR · g4-569'));
  expect(container.querySelector('span.task-launch-chip')).toBeTruthy();
  expect(container.querySelector('a')).toBeNull();
});

it('steps back over deleting apart from the typing before it', () => {
  // Beta, 2026-12-05: Cmd+Z after typing and then deleting took the paste before them too.
  const change = vi.fn();
  render(<Field initial="Ще один: " onChange={change} />);
  const field = screen.getByRole('textbox', { name: 'Description' });
  field.focus();
  const end = document.createRange();
  end.selectNodeContents(field);
  end.collapse(false);
  document.getSelection()!.removeAllRanges();
  document.getSelection()!.addRange(end);
  fireEvent.paste(field, { clipboardData: { getData: () => url(TEAM, ONE) } });
  field.append(document.createTextNode(' кінець'));
  fireEvent.input(field);
  field.lastChild!.textContent = ' кі';
  fireEvent.input(field);
  expect(change).toHaveBeenLastCalledWith(`Ще один: ${url(TEAM, ONE)} кі`);
  fireEvent.keyDown(field, { key: 'z', metaKey: true });
  expect(change).toHaveBeenLastCalledWith(`Ще один: ${url(TEAM, ONE)} кінець`);
  fireEvent.keyDown(field, { key: 'z', metaKey: true });
  expect(change).toHaveBeenLastCalledWith(`Ще один: ${url(TEAM, ONE)}`);
  fireEvent.keyDown(field, { key: 'z', metaKey: true, shiftKey: true });
  expect(change).toHaveBeenLastCalledWith(`Ще один: ${url(TEAM, ONE)} кінець`);
});
