// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  LaunchPendingResult,
  LaunchStoppedResult,
  launchResultPending,
  launchResultStopped
} from '../apps/web/src/team/launches/LaunchPendingResult.js';
import { launchConfig, launchSources } from './fixtures/launches.js';
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it('renders copyable deterministic names before URLs exist without a fabricated revision', async () => {
  const config = launchConfig({ method: 'catalog' });
  const sources = {
    ...launchSources,
    schemaVersion: 1 as const,
    agentRowId: config.agentRowId,
    offerId: config.offerId,
    buyerId: config.buyerId,
    materialId: config.materialId,
    catalogSettingsVersion: null
  };
  const write = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: write }
  });
  const copied = vi.fn();
  const outcome = vi.fn();
  const view = render(
    <LaunchPendingResult
      config={config}
      sources={sources}
      onCopied={copied}
      onCopyOutcome={outcome}
    />
  );
  expect(screen.getByText('Reserving catalog name…')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Copy Catalog URL' })).toBeNull();
  const copy = screen.getAllByRole('button', { name: /Copy Campaign name/ })[0];
  fireEvent.click(copy);
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  expect(copy.textContent).toContain('Copied');
  expect(copied).toHaveBeenCalledWith('campaign:1', write.mock.calls[0][0]);
  expect(outcome).toHaveBeenCalledWith('campaign_name', 'success');
  view.rerender(
    <LaunchPendingResult config={config} sources={sources} catalogName="Reserved V2" />
  );
  expect(screen.getByRole('button', { name: 'Copy Catalog name' }).textContent).toContain(
    'Reserved V2'
  );
});

it('reports a denied preview clipboard write without a copied mark or user content', async () => {
  const outcome = vi.fn(),
    copied = vi.fn();
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) }
  });
  render(
    <LaunchPendingResult
      config={launchConfig({ method: 'catalog' })}
      sources={null}
      catalogName="Private reserved name"
      onCopied={copied}
      onCopyOutcome={outcome}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Copy Catalog name' }));
  await waitFor(() => expect(outcome).toHaveBeenCalledWith('catalog_name', 'failure'));
  expect(copied).not.toHaveBeenCalled();
  expect(document.querySelector('.launch-result-copied')).toBeNull();
  expect(JSON.stringify(outcome.mock.calls)).not.toContain('Private');
});

// 070, 9и: a canceled launch read «Preparing your result · Reserving catalog name…» because
// every state but `succeeded` counted as a result on its way.
it('promises a result only while a run is still going', () => {
  const idle = { busy: false, unresolved: false, stage: null };
  for (const state of ['accepted', 'running', 'waiting_dependency'] as const)
    expect(launchResultPending({ ...idle, state })).toBe(true);
  for (const state of [
    'canceled',
    'cancel_requested',
    'canceled_with_cleanup_pending',
    'failed',
    'partial',
    'interrupted',
    'succeeded'
  ] as const)
    expect(launchResultPending({ ...idle, state })).toBe(false);
  expect(launchResultPending({ ...idle, state: null })).toBe(false);
  // A run this page just asked for counts before the server has a state for it, a new run
  // over an old canceled one included; the cancel being sent does not.
  expect(launchResultPending({ ...idle, busy: true, stage: 'validation', state: null })).toBe(true);
  expect(launchResultPending({ ...idle, busy: true, stage: 'validation', state: 'canceled' })).toBe(
    true
  );
  expect(launchResultPending({ ...idle, unresolved: true, state: 'failed' })).toBe(true);
  expect(launchResultPending({ ...idle, busy: true, stage: 'cancel', state: 'running' })).toBe(
    false
  );
});

it('reads a canceled launch as canceled and points to its settings', () => {
  expect(launchResultStopped('canceled', true)).toBe(true);
  expect(launchResultStopped('canceled_with_cleanup_pending', false)).toBe(true);
  // A cancel still under way is the progress card's to say, when it is on screen.
  expect(launchResultStopped('cancel_requested', true)).toBe(false);
  expect(launchResultStopped('cancel_requested', false)).toBe(true);
  for (const state of ['failed', 'running', 'succeeded', null] as const)
    expect(launchResultStopped(state, false)).toBe(false);
  const settings = vi.fn();
  render(<LaunchStoppedResult onSettings={settings} />);
  expect(screen.getByText('Launch canceled')).toBeTruthy();
  expect(screen.queryByText('Reserving catalog name…')).toBeNull();
  expect(screen.queryByText('Preparing your result')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
  expect(settings).toHaveBeenCalledOnce();
});

it('shows the launch notes while the videos are still being made (owner, 2026-12-05)', () => {
  const config = {
    ...launchConfig({ method: 'catalog' }),
    notes: [{ id: 'note-1', title: 'Таргет', text: 'Таргет: TR 25–45' }]
  };
  const view = render(<LaunchPendingResult config={config} sources={null} />);
  expect(screen.getByText('Notes')).toBeTruthy();
  expect(screen.getByText('Таргет')).toBeTruthy();
  // Above the previous result the same notes stand once, below.
  view.rerender(<LaunchPendingResult config={config} sources={null} showNotes={false} />);
  expect(screen.queryByText('Notes')).toBeNull();
});

/*
 * Production 2026-12-07: the catalog name was copied while the launch was made, and «Copied»
 * was gone when the launch refreshed. The marks are the session's, by field, and hold while the
 * value is the one copied — through a refresh, a remount, and on to the finished result.
 */
it('keeps «Copied» of a result still being made through a refresh and a remount', async () => {
  const { renderHook, act } = await import('@testing-library/react');
  const { usePreviewCopies, forgetPreviewCopies } =
    await import('../apps/web/src/team/launches/usePreviewCopies.js');
  forgetPreviewCopies();
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined) }
  });
  const config = launchConfig({ method: 'catalog' });
  const first = renderHook(() => usePreviewCopies('team', 'launch'));
  act(() => first.result.current[1]({ flowId: 'flow', values: {} }));
  const Card = ({ name }: { name: string }) => {
    const [copies, setCopies] = usePreviewCopies('team', 'launch');
    return (
      <LaunchPendingResult
        config={config}
        sources={null}
        catalogName={name}
        copies={copies?.values}
        onCopied={(field, value) =>
          setCopies(current => ({
            flowId: current?.flowId ?? 'flow',
            values: { ...current?.values, [field]: value }
          }))
        }
      />
    );
  };
  const row = () =>
    screen.getByRole('button', { name: 'Copy Catalog name' }).closest('.launch-result-row')!;
  const view = render(<Card name="BD_6+1_v2_catalog" />);
  fireEvent.click(screen.getByRole('button', { name: 'Copy Catalog name' }));
  await waitFor(() => expect(first.result.current).toBeTruthy());
  // The launch refreshes: a new render with the same name keeps the mark.
  view.rerender(<Card name="BD_6+1_v2_catalog" />);
  await waitFor(() => expect(row().classList.contains('launch-result-already-copied')).toBe(true));
  // The card is drawn anew (another branch of the session, or the launch opened again).
  view.unmount();
  render(<Card name="BD_6+1_v2_catalog" />);
  expect(row().classList.contains('launch-result-already-copied')).toBe(true);
  first.unmount();
  forgetPreviewCopies();
});

// The names shown while a launch generates are the ones the result will carry: the team's
// template, not the default shape, which has «adv+» whatever the template says (1.8.2, A10).
it('shows the campaign names of the team template during generation, without adv+ it does not have', () => {
  const config = launchConfig({ method: 'catalog', advantagePlus: true });
  const sources = {
    ...launchSources,
    schemaVersion: 1 as const,
    agentRowId: config.agentRowId,
    offerId: config.offerId,
    buyerId: config.buyerId,
    materialId: config.materialId,
    catalogSettingsVersion: null
  };
  const template = [
    { kind: 'field' as const, field: 'gender' as const },
    { kind: 'field' as const, field: 'age' as const },
    { kind: 'text' as const, text: '+' }
  ];
  const withDefault = render(<LaunchPendingResult config={config} sources={sources} />);
  expect(withDefault.container.textContent).toContain('adv+');
  withDefault.unmount();
  const withTemplate = render(
    <LaunchPendingResult config={config} sources={sources} campaignTemplate={template} />
  );
  expect(withTemplate.container.textContent).not.toContain('adv+');
  expect(withTemplate.container.textContent).toContain(
    `${config.gender.toLowerCase()}${config.age}+`
  );
});

it('waits for the catalog name when the template has that block, then shows it in the names', () => {
  const config = launchConfig({ method: 'catalog' });
  const sources = {
    ...launchSources,
    schemaVersion: 1 as const,
    agentRowId: config.agentRowId,
    offerId: config.offerId,
    buyerId: config.buyerId,
    materialId: config.materialId,
    catalogSettingsVersion: null
  };
  const template = [
    { kind: 'text' as const, text: 'C ' },
    { kind: 'field' as const, field: 'catalogName' as const }
  ];
  const view = render(
    <LaunchPendingResult config={config} sources={sources} campaignTemplate={template} />
  );
  expect(screen.queryAllByRole('button', { name: /Copy Campaign name/ })).toHaveLength(0);
  view.rerender(
    <LaunchPendingResult
      config={config}
      sources={sources}
      campaignTemplate={template}
      catalogName="Reserved V2"
    />
  );
  expect(view.container.textContent).toContain('C Reserved V2');
});
