// @vitest-environment jsdom
import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LaunchEditor } from '../apps/web/src/team/launches/LaunchEditor';
import type { LaunchDraft } from '../packages/shared/src/team/launches';
import { newLaunchDraft } from '../apps/web/src/team/launches/launchDraftDefaults';
vi.mock('../apps/web/src/team/launches/LaunchCreativePicker', () => ({
  LaunchCreativePicker: () => null
}));
afterEach(cleanup);
it('keeps the maximum focused through empty and reversed bounds while typing 250', () => {
  function Editor() {
    const [config, setConfig] = useState({
      ...newLaunchDraft(),
      campaignCount: 5,
      minBudget: 140,
      maxBudget: 250
    });
    return (
      <LaunchEditor
        teamId="team"
        config={config}
        sources={null}
        accounts={[]}
        offers={[]}
        buyers={[]}
        disabled={false}
        onRefreshSources={() => {}}
        onChange={patch => setConfig(previous => ({ ...previous, ...patch }))}
      />
    );
  }
  render(<Editor />);
  const maximum = screen.getByRole('spinbutton', { name: 'Maximum' });
  fireEvent.focus(maximum);
  maximum.focus();
  for (const value of ['', '2', '25', '250']) {
    fireEvent.change(maximum, { target: { value } });
    expect(screen.getByRole('spinbutton', { name: 'Maximum' })).toBe(maximum);
    expect(document.activeElement).toBe(maximum);
    expect(maximum.getAttribute('aria-invalid')).not.toBe('true');
  }
  fireEvent.blur(maximum);
  expect(maximum.getAttribute('aria-invalid')).not.toBe('true');
  fireEvent.focus(maximum);
  fireEvent.change(maximum, { target: { value: '2' } });
  fireEvent.blur(maximum);
  expect(maximum.getAttribute('aria-invalid')).toBe('true');
});

it('keeps a single amount while changing campaign count, clears hidden bounds and restores manual edits across modes', () => {
  let current: LaunchDraft;
  function Editor() {
    const [config, setConfig] = useState<LaunchDraft>({
      ...newLaunchDraft(),
      campaignCount: 3,
      budgetMode: 'manual',
      budgets: [10, 25, 30],
      minBudget: 10,
      maxBudget: 30
    });
    current = config;
    return (
      <LaunchEditor
        teamId="team"
        config={config}
        sources={null}
        accounts={[]}
        offers={[]}
        buyers={[]}
        disabled={false}
        onRefreshSources={() => {}}
        onChange={patch => setConfig(previous => ({ ...previous, ...patch }))}
      />
    );
  }
  render(<Editor />);
  fireEvent.click(screen.getByRole('radio', { name: 'Single' }));
  expect(current!).toMatchObject({
    budgetMode: 'single',
    maxBudget: 30,
    budgets: null,
    minBudget: undefined
  });
  expect(screen.queryByRole('spinbutton', { name: 'Minimum' })).toBeNull();
  const amount = screen.getByRole('spinbutton', { name: 'Per campaign' });
  fireEvent.change(amount, { target: { value: '1' } });
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Campaign count' }), {
    target: { value: '100' }
  });
  expect(current!).toMatchObject({ campaignCount: 100, maxBudget: 1, minBudget: undefined });
  expect(amount.getAttribute('aria-invalid')).not.toBe('true');
  fireEvent.focus(amount);
  fireEvent.change(amount, { target: { value: '' } });
  fireEvent.blur(amount);
  expect(amount.getAttribute('aria-invalid')).toBe('true');
  expect(screen.getByRole('alert').textContent).toContain('whole dollar amount');
  fireEvent.change(amount, { target: { value: '30' } });
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Campaign count' }), {
    target: { value: '3' }
  });
  fireEvent.click(screen.getByRole('radio', { name: 'Manual' }));
  expect(current!).toMatchObject({ budgets: [10, 25, 30], minBudget: 10, maxBudget: 30 });
  fireEvent.click(screen.getByRole('radio', { name: 'Single' }));
  fireEvent.click(screen.getByRole('radio', { name: 'Automatic' }));
  expect(current!).toMatchObject({ budgetMode: 'auto', budgets: null, minBudget: undefined });
  expect(screen.getByRole('spinbutton', { name: 'Minimum' }).getAttribute('value')).toBe('10');
});
it('says when the automatic range is too narrow for one budget per campaign (next QA 2026-11-21)', () => {
  // 30 campaigns between 5 $ and 30 $ have only 26 different budgets: the preview went
  // blank and nothing said why.
  function Editor() {
    const [config, setConfig] = useState({
      ...newLaunchDraft(),
      campaignCount: 30,
      minBudget: 6,
      maxBudget: 30
    });
    return (
      <LaunchEditor
        teamId="team"
        config={config}
        sources={null}
        accounts={[]}
        offers={[]}
        buyers={[]}
        disabled={false}
        onRefreshSources={() => {}}
        onChange={patch => setConfig(previous => ({ ...previous, ...patch }))}
      />
    );
  }
  render(<Editor />);
  const minimum = screen.getByRole('spinbutton', { name: 'Minimum' });
  fireEvent.focus(minimum);
  fireEvent.change(minimum, { target: { value: '5' } });
  fireEvent.blur(minimum);
  expect(screen.getByRole('alert').textContent).toBe(
    'For 30 campaigns, “To” must be at least 29 $ above “From”: each campaign gets a budget of its own.'
  );
  expect(minimum.getAttribute('aria-invalid')).toBe('true');
  fireEvent.focus(minimum);
  fireEvent.change(minimum, { target: { value: '1' } });
  fireEvent.blur(minimum);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps «From» and «To» beside the mode, and the budgets on the line under them (owner 2026-12-30)', () => {
  function Editor() {
    const [config, setConfig] = useState<LaunchDraft>({
      ...newLaunchDraft(),
      campaignCount: 3,
      minBudget: 15,
      maxBudget: 25
    });
    return (
      <LaunchEditor
        teamId="team"
        config={config}
        sources={null}
        accounts={[]}
        offers={[]}
        buyers={[]}
        disabled={false}
        onRefreshSources={() => {}}
        onChange={patch => setConfig(previous => ({ ...previous, ...patch }))}
      />
    );
  }
  const { container } = render(<Editor />);
  const row = () => container.querySelector<HTMLElement>('.launch-editor-budget-row')!;
  const amounts = () => container.querySelector<HTMLElement>('.launch-editor-budget-amounts')!;
  const fieldsOf = (box: HTMLElement) =>
    Array.from(box.querySelectorAll('[role="radiogroup"], input[type="number"]'), node =>
      node.getAttribute('aria-label')
    );

  expect(row().nextElementSibling).toBe(amounts());
  expect(fieldsOf(row())).toEqual(['Budget', 'Minimum', 'Maximum']);
  // One piece, so «To» cannot wrap away from «From».
  const bounds = container.querySelector('.launch-editor-budget-bounds')!;
  expect(bounds.contains(screen.getByRole('spinbutton', { name: 'Minimum' }))).toBe(true);
  expect(bounds.contains(screen.getByRole('spinbutton', { name: 'Maximum' }))).toBe(true);
  expect(amounts().contains(screen.getByRole('status', { name: 'Campaign budgets' }))).toBe(true);
  expect(fieldsOf(amounts())).toEqual([]);

  fireEvent.click(screen.getByRole('radio', { name: 'Manual' }));
  expect(fieldsOf(row())).toEqual(['Budget']);
  expect(fieldsOf(amounts())).toEqual([
    'Campaign budgets 1',
    'Campaign budgets 2',
    'Campaign budgets 3'
  ]);

  fireEvent.click(screen.getByRole('radio', { name: 'Single' }));
  expect(fieldsOf(row())).toEqual(['Budget', 'Per campaign']);
  // Empty, and still there: the line is kept, so nothing below it moves.
  expect(amounts().childElementCount).toBe(0);
});
