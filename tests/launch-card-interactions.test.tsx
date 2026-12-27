// @vitest-environment jsdom
import React from 'react';
import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LaunchCard } from '../apps/web/src/team/launches/LaunchCard';
import type { LaunchSummary } from '@video-compressor/shared';
import type { Translate } from '../apps/web/src/i18n';
const locale = vi.hoisted(() => ({ language: 'en' }));
vi.mock('../apps/web/src/i18n', async () => {
  const actual =
    await vi.importActual<typeof import('../apps/web/src/i18n')>('../apps/web/src/i18n');
  await actual.loadLanguage('uk');
  const english: Translate = (key, values) => actual.translate('en', key, values);
  const ukrainian: Translate = (key, values) => actual.translate('uk', key, values);
  return {
    ...actual,
    useI18n: () => ({
      ...actual.useI18n(),
      language: locale.language,
      t: locale.language === 'uk' ? ukrainian : english
    })
  };
});
afterEach(() => {
  cleanup();
  locale.language = 'en';
  vi.restoreAllMocks();
});
function summary(patch: Partial<LaunchSummary> = {}): LaunchSummary {
  return {
    id: 'launch-one',
    version: '1',
    launchDate: null,
    offer: 'Offer',
    social: 'g1',
    creativeAlias: 'v5',
    method: 'other',
    workStatus: 'todo',
    assigneeId: null,
    budgets: [],
    generationState: null,
    ...patch
  };
}
it.each([
  ['en', 'M', 'Men'],
  ['uk', 'M', 'Чоловіки'],
  ['en', 'W', 'Women'],
  ['uk', 'W', 'Жінки'],
  ['en', 'ALL', 'All'],
  ['uk', 'ALL', 'Усі']
] as const)('renders %s %s audience and launch facts', (language, gender, expected) => {
  locale.language = language;
  render(
    <LaunchCard
      value={summary({
        gender,
        age: 45,
        campaignCount: 3,
        advantagePlus: true,
        createdAt: '2026-10-13T10:00:00Z',
        agentSuffix: '926',
        agentId: '1926',
        accountName: 'Social one',
        agentFree: false
      })}
      onOpen={vi.fn()}
    />
  );
  expect(screen.getByText(`${expected} 45+`)).toBeTruthy();
  expect(screen.getByText('Advantage+')).toBeTruthy();
  expect(screen.getByText('g1-926').closest<HTMLElement>('.team-task-agent-chip')!.title).toContain(
    '1926'
  );
  expect(document.querySelector('time')?.dateTime).toBe('2026-10-13');
});
it('gives the account chip its whole width and lets the offer name give way', () => {
  const css = readFileSync('apps/web/src/styles/components.css', 'utf8');
  const rule = /\.launch-card \.team-task-agent-chip \{([^}]*)\}/.exec(css)?.[1] ?? '';
  expect(rule).toContain('flex: none;');
  expect(rule).not.toContain('min-width: 0');
  render(
    <LaunchCard
      value={summary({ offer: 'Prostate support PH', social: 'g22', agentSuffix: '675' })}
      onOpen={vi.fn()}
    />
  );
  expect(screen.getByText('g22-675')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Prostate support PH' }).title).toBe(
    'Prostate support PH'
  );
});
it('shortens a very long social name, never the ad account digits', () => {
  render(
    <LaunchCard
      value={summary({ social: 'very-long-social-name', agentSuffix: '675' })}
      onOpen={vi.fn()}
    />
  );
  expect(screen.getByText('very-long…-675')).toBeTruthy();
});
it('keeps selection, copy and delete separate from opening the launch', () => {
  const open = vi.fn(),
    selected = vi.fn(),
    copy = vi.fn(),
    remove = vi.fn();
  const view = render(
    <LaunchCard
      value={summary({ generationState: 'partial', method: 'catalog' })}
      onOpen={open}
      onSelectedChange={selected}
      onCopyLink={copy}
      onDelete={remove}
    />
  );
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select launch' }));
  expect(selected).toHaveBeenCalledWith(true, { shiftKey: false });
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Launch actions' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Copy link to launch' }));
  expect(copy).toHaveBeenCalledOnce();
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Launch actions' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Delete launch' }));
  expect(remove).toHaveBeenCalledOnce();
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(view.container.querySelector('.launch-card-heading')!);
  expect(open).toHaveBeenCalledOnce();
  vi.spyOn(window, 'getSelection').mockReturnValue({
    toString: () => 'selected text'
  } as Selection);
  fireEvent.click(view.container.querySelector('.launch-card-heading')!);
  expect(open).toHaveBeenCalledOnce();
});
it('shows in-flight attention and prevents disabled destructive actions', () => {
  const remove = vi.fn();
  render(
    <LaunchCard
      value={summary({ generationState: 'running' })}
      onOpen={vi.fn()}
      onDelete={remove}
      actionsDisabled
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Launch actions' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Delete launch' }));
  expect(remove).not.toHaveBeenCalled();
});
it('opens once from the body, edge, date and keyboard title, without a nested button surface', () => {
  const open = vi.fn();
  const view = render(
    <LaunchCard value={summary({ createdAt: '2026-10-13T10:00:00Z' })} onOpen={open} />
  );
  for (const selector of ['.launch-card-body', '.launch-card', 'time']) {
    fireEvent.click(view.container.querySelector(selector)!);
  }
  fireEvent.click(screen.getByRole('button', { name: 'Offer' }));
  expect(open).toHaveBeenCalledTimes(4);
  expect(view.container.querySelector('.launch-card-body button')).toBeNull();
});
it('uses available identity for unnamed launches and omits an orphan separator', () => {
  const view = render(
    <LaunchCard
      value={summary({ offer: '', creativeAlias: '', social: 'Social', method: 'catalog' })}
      onOpen={vi.fn()}
    />
  );
  expect(screen.getByRole('button', { name: 'Social · Catalog' })).toBeTruthy();
  expect(view.container.querySelector('.launch-card-context')?.textContent).toBe('Catalog');
});

it('does not show a missing availability observation as a green Free source chip', () => {
  render(<LaunchCard value={summary({ agentId: '1234567892' })} onOpen={vi.fn()} />);
  const chip = screen.getByText('g1-892').closest<HTMLElement>('.team-task-agent-chip')!;
  expect(chip.classList.contains('is-free')).toBe(false);
  expect(chip.classList.contains('is-neutral')).toBe(true);
  // Not told yet is not a third state: the chip simply says nothing about occupancy.
  expect(chip.dataset.availability).toBe('neutral');
  expect(chip.title).not.toMatch(/unconfirmed|Free|Busy/);
});

it.each(['unassigned', 'released', 'reassigned'] as const)(
  'keeps %s launch source identity neutral without borrowing current RK availability',
  state => {
    render(
      <LaunchCard
        value={summary({
          agentId: '1234567892',
          agentFree: true,
          assignment: {
            launchId: 'launch-one',
            version: '2',
            state: state === 'reassigned' ? 'assigned' : state,
            agentRowId: state === 'reassigned' ? 'different-rk' : null,
            sourceAgentRowId: 'original-rk'
          }
        })}
        onOpen={vi.fn()}
      />
    );
    const chip = screen.getByText('g1-892').closest<HTMLElement>('.team-task-agent-chip')!;
    expect(chip.dataset.availability).toBe('historical');
    expect(chip.classList.contains('is-free')).toBe(false);
    expect(chip.classList.contains('is-neutral')).toBe(true);
    expect(chip.title).toContain('Original ad account · historical link');
    expect(chip.title).not.toContain('Free');
  }
);

it('shows a launch linked before assignments were recorded as busy: no third state', () => {
  render(
    <LaunchCard
      value={summary({
        agentId: '1234567892',
        agentFree: false,
        assignment: {
          launchId: 'launch-one',
          version: '0',
          state: 'legacy_unknown',
          agentRowId: null,
          sourceAgentRowId: 'original-rk'
        }
      })}
      onOpen={vi.fn()}
    />
  );
  const chip = screen.getByText('g1-892').closest<HTMLElement>('.team-task-agent-chip')!;
  expect(chip.dataset.availability).toBe('busy');
  expect(chip.classList.contains('is-neutral')).toBe(false);
  expect(chip.title).toContain('Busy');
  expect(chip.title).not.toMatch(/unconfirmed/);
});

it('shows a confirmed assignment on its original source RK as busy', () => {
  render(
    <LaunchCard
      value={summary({
        agentId: '1234567892',
        agentFree: false,
        assignment: {
          launchId: 'launch-one',
          version: '1',
          state: 'assigned',
          agentRowId: 'original-rk',
          sourceAgentRowId: 'original-rk'
        }
      })}
      onOpen={vi.fn()}
    />
  );
  const chip = screen.getByText('g1-892').closest<HTMLElement>('.team-task-agent-chip')!;
  expect(chip.dataset.availability).toBe('busy');
  expect(chip.title).toContain('Current assignment confirmed for this ad account');
  expect(chip.title).toContain('Busy');
});

it('reads an assignment as busy even when a stale observation says free', () => {
  render(
    <LaunchCard
      value={summary({
        agentId: '1234567892',
        agentFree: true,
        assignment: {
          launchId: 'launch-one',
          version: '1',
          state: 'assigned',
          agentRowId: 'original-rk',
          sourceAgentRowId: 'original-rk'
        }
      })}
      onOpen={vi.fn()}
    />
  );
  const chip = screen.getByText('g1-892').closest<HTMLElement>('.team-task-agent-chip')!;
  expect(chip.dataset.availability).toBe('busy');
  expect(chip.classList.contains('is-free')).toBe(false);
});

it('retains an explicit legacy boolean observation without manufacturing an assignment', () => {
  render(
    <LaunchCard value={summary({ agentId: '1234567892', agentFree: true })} onOpen={vi.fn()} />
  );
  const chip = screen.getByText('g1-892').closest<HTMLElement>('.team-task-agent-chip')!;
  expect(chip.dataset.availability).toBe('free');
  expect(chip.classList.contains('is-free')).toBe(true);
});
it('shows the day the launch is for, with when it was made in the title', () => {
  const view = render(
    <LaunchCard
      value={summary({ createdAt: '2026-11-11T10:00:00Z', launchDate: '2026-11-12' })}
      onOpen={vi.fn()}
    />
  );
  const time = view.container.querySelector('time')!;
  expect(time.getAttribute('dateTime')).toBe('2026-11-12');
  expect(time.getAttribute('title')).toMatch(/Launch date: .*created/u);
});

it('uses modifier clicks on the heading for selection, including shift range', () => {
  const open = vi.fn(),
    selected = vi.fn();
  render(<LaunchCard value={summary()} onOpen={open} onSelectedChange={selected} />);
  fireEvent.click(screen.getByRole('button', { name: 'Offer' }), { shiftKey: true });
  expect(selected).toHaveBeenCalledWith(true, { shiftKey: true });
  expect(open).not.toHaveBeenCalled();
});
