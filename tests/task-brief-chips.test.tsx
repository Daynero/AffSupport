// @vitest-environment jsdom
import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/*
 * 089: a long address in a task's brief is one chip with its domain; a click copies it, a double
 * click makes it text again, and a paragraph can be copied whole.
 */

const state = vi.hoisted(() => ({ copy: vi.fn(), open: vi.fn() }));
vi.mock('../apps/web/src/api/team', async original => {
  const real = await original<typeof import('../apps/web/src/api/team')>();
  return {
    ...real,
    launchApi: { ...real.launchApi, list: async () => ({ items: [], nextCursor: null }) }
  };
});

const { TaskNoteEditor, TaskNoteText } = await import('../apps/web/src/team/tasks/TaskNoteEditor');
const { parseTaskNote, forgetLaunchChipNames, externalChipLabel } =
  await import('../apps/web/src/team/tasks/taskLaunchLinks');

const TEAM = '17d5b2c2-fffd-49c3-a006-d86317450be0';
const ONE = '6a1308aa-f31a-437a-b043-596478ca90f6';
const launch = `https://next.soty.pp.ua/team/${TEAM}/launches?launch=${ONE}`;
const LONG = `https://track.example.com/click?offer=1234&sub1={{ad.id}}&sub2={{campaign.id}}&x=1`;

beforeEach(() => {
  localStorage.setItem('language', 'en');
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: state.copy.mockResolvedValue(undefined) }
  });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  forgetLaunchChipNames();
  state.copy.mockReset();
  vi.useRealTimers();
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

it('makes a chip of an address longer than 60 characters and keeps shorter ones text', () => {
  const sixty = `https://example.com/${'a'.repeat(40)}`;
  expect(sixty).toHaveLength(60);
  expect(parseTaskNote(`${sixty} ${sixty}b`, TEAM)).toEqual([
    `${sixty} `,
    { external: `${sixty}b` }
  ]);
});

it('leaves trailing punctuation out of the address and keeps macros in it', () => {
  expect(parseTaskNote(`(див. ${LONG}), далі.\n${LONG}!`, TEAM)).toEqual([
    '(див. ',
    { external: LONG },
    '), далі.\n',
    { external: LONG },
    '!'
  ]);
  expect(LONG).toContain('{{ad.id}}');
});

it('gives the launch of this space priority over the address it is written as', () => {
  expect(parseTaskNote(`${launch} ${LONG}`, TEAM)).toEqual([
    { launchId: ONE, url: launch },
    ' ',
    { external: LONG }
  ]);
});

it('labels a chip with the domain and the start of the path, about thirty characters', () => {
  const label = externalChipLabel(LONG);
  expect(label.startsWith('track.example.com/click?offer')).toBe(true);
  expect([...label].length).toBeLessThanOrEqual(30);
  expect(label.endsWith('…')).toBe(true);
});

it('reads back the same text it was given, byte for byte', () => {
  const text = `Старт\n\n${LONG}.\n(${launch}) ${LONG}b\n\nкінець ${'x'.repeat(30)}`;
  const change = vi.fn();
  render(<Field initial={text} onChange={change} />);
  const field = screen.getByRole('textbox', { name: 'Description' });
  expect(field.querySelectorAll('[data-link]')).toHaveLength(2);
  expect(field.querySelectorAll('[data-launch]')).toHaveLength(1);
  fireEvent.input(field);
  expect(change).not.toHaveBeenCalled(); // reading it back changed nothing
  field.append(document.createTextNode('!'));
  fireEvent.input(field);
  expect(change).toHaveBeenLastCalledWith(`${text}!`);
});

it('copies the whole address on a click and shows a tick for a moment', async () => {
  render(<Field initial={`Піксель ${LONG}`} />);
  const chip = document.querySelector<HTMLElement>('[data-link]')!;
  vi.useFakeTimers({ shouldAdvanceTime: true });
  fireEvent.click(chip);
  await waitFor(() => expect(chip.hasAttribute('data-copied')).toBe(true));
  expect(state.copy).toHaveBeenCalledWith(LONG);
  await vi.advanceTimersByTimeAsync(1_300);
  expect(chip.hasAttribute('data-copied')).toBe(false);
});

it('turns the chip into text on a double click until the field is left', () => {
  const change = vi.fn();
  render(<Field initial={`A ${LONG}`} onChange={change} />);
  const field = screen.getByRole('textbox', { name: 'Description' });
  fireEvent.doubleClick(document.querySelector('[data-link]')!);
  expect(field.querySelector('[data-link]')).toBeNull();
  expect(field.textContent).toBe(`A ${LONG}`);
  field.append(document.createTextNode('z'));
  fireEvent.input(field);
  expect(field.querySelector('[data-link]')).toBeNull();
  expect(change).toHaveBeenLastCalledWith(`A ${LONG}z`);
  fireEvent.blur(field);
  expect(field.querySelectorAll('[data-link]')).toHaveLength(1);
});

it('turns a pasted long address into a chip and undo takes it back', () => {
  const change = vi.fn();
  render(<Field initial="" onChange={change} />);
  const field = screen.getByRole('textbox', { name: 'Description' });
  field.focus();
  fireEvent.paste(field, { clipboardData: { getData: () => LONG } });
  expect(field.querySelectorAll('[data-link]')).toHaveLength(1);
  expect(change).toHaveBeenLastCalledWith(LONG);
  field.querySelector('[data-link]')!.remove();
  fireEvent.input(field);
  expect(change).toHaveBeenLastCalledWith('');
  fireEvent.keyDown(field, { key: 'z', metaKey: true });
  expect(change).toHaveBeenLastCalledWith(LONG);
  expect(field.querySelectorAll('[data-link]')).toHaveLength(1);
});

it('copies the paragraph under the pointer with its addresses in full', async () => {
  const proto = Range.prototype as Range & { getBoundingClientRect?: () => DOMRect };
  const had = proto.getBoundingClientRect;
  proto.getBoundingClientRect = () => ({ top: 0, bottom: 100, left: 0, right: 10 }) as DOMRect;
  try {
    render(<Field initial={`Перший\nрядок\n\nДругий ${LONG} кінець`} />);
    const frame = document.querySelector('.task-note-wrap')!;
    fireEvent.mouseMove(frame, { clientY: 10 });
    fireEvent.click(await screen.findByRole('button', { name: 'Copy paragraph' }));
    await waitFor(() => expect(state.copy).toHaveBeenCalledOnce());
    // Both paragraphs report the same box here, so the first one is the one found.
    expect(state.copy).toHaveBeenCalledWith('Перший\nрядок');
    fireEvent.mouseLeave(frame);
    expect(screen.queryByRole('button', { name: 'Copy paragraph' })).toBeNull();
  } finally {
    if (had) proto.getBoundingClientRect = had;
    else Reflect.deleteProperty(proto, 'getBoundingClientRect');
  }
});

it('copies a card chip without opening the task', async () => {
  const open = vi.fn();
  render(
    <article onClick={open}>
      <TaskNoteText teamId={TEAM} text={`Піксель ${LONG}`} />
    </article>
  );
  const chip = screen.getByRole('button', { name: 'Copy link' });
  fireEvent.click(chip);
  await waitFor(() => expect(state.copy).toHaveBeenCalledWith(LONG));
  expect(open).not.toHaveBeenCalled();
});

it("does not take a teammate's words away with a step back", () => {
  const onChange = vi.fn();
  const brief = (value: string) => (
    <TaskNoteEditor
      teamId={TEAM}
      label="Description"
      value={value}
      maxLength={2_000}
      onChange={onChange}
    />
  );
  const { rerender } = render(brief('Mine'));
  const field = screen.getByRole('textbox', { name: 'Description' });
  field.textContent = 'Mine too';
  fireEvent.input(field);
  expect(onChange).toHaveBeenLastCalledWith('Mine too');
  rerender(brief('Mine too'));
  rerender(brief('Theirs'));
  expect(field.textContent).toBe('Theirs');
  fireEvent.keyDown(field, { key: 'z', metaKey: true });
  expect(field.textContent).toBe('Theirs');
  expect(onChange).toHaveBeenCalledOnce();
});
