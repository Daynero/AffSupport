// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LaunchEditor } from '../apps/web/src/team/launches/LaunchEditor';
import { newLaunchDraft } from '../apps/web/src/team/launches/launchDraftDefaults';
import { launchConfig, launchFixtureAccounts, launchSources } from './fixtures/launches';
import type { LaunchDraft } from '../packages/shared/src/team';

vi.mock('../apps/web/src/team/launches/LaunchCreativePicker', () => ({
  LaunchCreativePicker: () => null
}));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderWithSocial(social: string) {
  const config = launchConfig();
  render(
    <LaunchEditor
      teamId="team"
      config={config}
      sources={{
        ...launchSources,
        social,
        schemaVersion: 1,
        agentRowId: config.agentRowId,
        offerId: config.offerId,
        buyerId: config.buyerId,
        materialId: config.materialId,
        catalogSettingsVersion: null
      }}
      accounts={launchFixtureAccounts().map(account => ({ ...account, name: social }))}
      offers={[]}
      buyers={[{ id: config.buyerId, value: 'Роман', updatedAt: '2026-10-12T00:00:00Z' }]}
      disabled={false}
      submitted
      onChange={vi.fn()}
      onRefreshSources={vi.fn()}
    />
  );
}
const subProblem = 'Use Latin letters, digits, underscores or hyphens for SUB values.';

it('reveals the failing SUB setting when generation rejects a social value', () => {
  renderWithSocial('g\u00071');
  expect(
    screen.getByRole('button', { name: /Fill values in the URL/u }).getAttribute('aria-expanded')
  ).toBe('true');
  expect(screen.getByRole('button', { name: 'SUB2' })).toBeTruthy();
  expect(screen.getByText(subProblem)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Fill values in the URL/u }));
  expect(screen.getByRole('button', { name: 'SUB2' })).toBeTruthy();
});

it('accepts a social named in Cyrillic: nothing to correct', () => {
  renderWithSocial('Тест Соц');
  expect(
    screen.getByRole('button', { name: /Fill values in the URL/u }).getAttribute('aria-expanded')
  ).toBe('false');
  expect(screen.queryByText(subProblem)).toBeNull();
  expect(screen.getAllByText(/^Тест_Соц-/u).length).toBeGreaterThan(0);
});

it('distinguishes equal account suffixes and updates campaign names without IO', () => {
  const initial = launchConfig();
  const fetch = vi.spyOn(globalThis, 'fetch');
  const refresh = vi.fn();
  function Host() {
    const [config, setConfig] = React.useState<LaunchDraft>(initial);
    return (
      <LaunchEditor
        teamId="team"
        config={config}
        sources={null}
        accounts={launchFixtureAccounts()}
        offers={[{ id: initial.offerId, value: 'ProCaps TR', updatedAt: '2026-10-12T00:00:00Z' }]}
        buyers={[{ id: initial.buyerId, value: 'patrik', updatedAt: '2026-10-12T00:00:00Z' }]}
        disabled={false}
        onChange={patch => setConfig(current => ({ ...current, ...patch }))}
        onRefreshSources={refresh}
      />
    );
  }
  render(<Host />);
  fireEvent.click(screen.getByRole('button', { name: /Preview/u }));
  expect(screen.getByText('[g1-892-v5] ProCaps TR $10 m45+ 13/10 #1(1-3)')).toBeTruthy();
  const accountTrigger = screen.getByRole('button', { name: 'Choose account: g1-892' });
  expect(accountTrigger.textContent).toBe('g1-892');
  expect((screen.getByText('Ad account').closest('label') as HTMLLabelElement).htmlFor).toBe(
    accountTrigger.id
  );
  fireEvent.click(accountTrigger);
  fireEvent.change(screen.getByRole('textbox', { name: 'Social name or account ID' }), {
    target: { value: '892' }
  });
  expect(screen.getByRole('button', { name: /g1 · 892.*ID 1234567892/ })).toBeTruthy();
  expect(screen.getByRole('button', { name: /g2 · 892.*ID 9876543892/ })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /g1 · 892.*ID 1234567892/ }));
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Campaign count' }), {
    target: { value: '5' }
  });
  expect(screen.getByText('[g1-892-v5] ProCaps TR $10 m45+ 13/10 #1(1-3)')).toBeTruthy();
  expect(screen.getByText('[g1-892-v5] ProCaps TR $30 m45+ 13/10 #5(13-15)')).toBeTruthy();
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Minimum age' }), {
    target: { value: '100' }
  });
  expect(screen.getByText('[g1-892-v5] ProCaps TR $10 m100+ 13/10 #1(1-3)')).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: 'Catalog' }));
  expect(screen.getByText('[g1-892-v5-c] ProCaps TR $10 m100+ 13/10 #1(1-3)')).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
  expect(screen.queryByText(/sub1=patrik/u)).toBeNull();
});

it('keeps incomplete URL neutral until edited, then explains validation errors', () => {
  function Host() {
    const [config, setConfig] = React.useState<LaunchDraft>(() => newLaunchDraft());
    return (
      <LaunchEditor
        teamId="team"
        config={config}
        sources={null}
        accounts={[]}
        offers={[]}
        buyers={[]}
        disabled={false}
        onChange={patch => setConfig(current => ({ ...current, ...patch }))}
        onRefreshSources={vi.fn()}
      />
    );
  }
  render(<Host />);
  const url = screen.getByRole('textbox', { name: 'URL' });
  const notice = document.querySelector('.launch-editor-url-warning');
  expect(notice).not.toBeNull();
  expect(url.closest('.bg-warning-soft')).toBeNull();
  expect(screen.queryByText('Required')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.change(url, { target: { value: 'invalid-url' } });
  expect(
    screen.getByText('Enter a valid HTTP(S) URL without spaces or control characters.')
  ).toBeTruthy();
  fireEvent.change(url, { target: { value: 'https://example.invalid/?sub1=old' } });
  expect(url.closest('.bg-warning-soft')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(
    screen.getByText('SUB2, SUB3 not found in the URL; these parameters will be left unchanged.')
  ).toBeTruthy();
  expect(screen.queryByText(/SUB1 not found/u)).toBeNull();
  expect(document.querySelector('.launch-editor-url-warning')).toBe(notice);
  fireEvent.change(url, { target: { value: 'https://example.invalid/?sub1=a&sub2=b&sub3=c' } });
  expect(document.querySelector('.launch-editor-url-warning')).toBe(notice);
  expect(notice?.textContent).toBe('');
  // No line is held for a notice that is not there (next QA 2026-11-21): the empty live
  // region stays in place, so the next notice is still announced.
  expect(notice?.hasAttribute('data-reserve')).toBe(false);
});

it('names the pixel the launch link carries above the field, and nothing when it has none', () => {
  function Host() {
    const [config, setConfig] = React.useState<LaunchDraft>(() => newLaunchDraft());
    return (
      <LaunchEditor
        teamId="team"
        config={config}
        sources={null}
        accounts={[]}
        offers={[]}
        buyers={[]}
        disabled={false}
        onChange={patch => setConfig(current => ({ ...current, ...patch }))}
        onRefreshSources={vi.fn()}
      />
    );
  }
  render(<Host />);
  const url = screen.getByRole('textbox', { name: 'URL' });
  expect(document.querySelector('.launch-editor-pixel')).toBeNull();
  fireEvent.change(url, {
    target: { value: 'https://example.invalid/?sub_1=a&fb_pixel=965510142880871&sub_3=c' }
  });
  expect(document.querySelector('.launch-editor-pixel')?.textContent).toBe('Pixel 965510142880871');
  fireEvent.change(url, { target: { value: 'https://example.invalid/?fb_pixel={{pixel}}' } });
  expect(document.querySelector('.launch-editor-pixel')).toBeNull();
});

it('explains an empty required Buyer after submit without tinting the field background', () => {
  render(
    <LaunchEditor
      teamId="team"
      config={{ ...launchConfig(), buyerId: undefined }}
      sources={null}
      accounts={launchFixtureAccounts()}
      offers={[]}
      buyers={[]}
      disabled={false}
      submitted
      onChange={vi.fn()}
      onRefreshSources={vi.fn()}
    />
  );
  const buyer = screen.getByRole('combobox', { name: 'Buyer' });
  expect(buyer.closest('.bg-warning-soft')).toBeNull();
  expect(buyer.closest('.ui-field')?.querySelector('.ui-field-required')).toBeNull();
  expect(
    screen.queryByLabelText('Required values are checked when you generate the launch.')
  ).toBeNull();
  // An empty choice says it is missing, not «check the value» (next QA 2026-11-21).
  expect(screen.getByRole('alert').textContent).toBe('Required');
});

it('keeps the campaign count and ads count adjacent and switches compact budget modes', () => {
  function Host() {
    const [config, setConfig] = React.useState<LaunchDraft>(() => launchConfig());
    return (
      <LaunchEditor
        teamId="team"
        config={config}
        sources={null}
        accounts={launchFixtureAccounts()}
        offers={[{ id: launchConfig().offerId, value: 'ProCaps TR', updatedAt: '2026-10-12' }]}
        buyers={[{ id: launchConfig().buyerId, value: 'patrik', updatedAt: '2026-10-12' }]}
        disabled={false}
        onChange={patch => setConfig(current => ({ ...current, ...patch }))}
        onRefreshSources={vi.fn()}
      />
    );
  }
  render(<Host />);
  expect(screen.getByRole('spinbutton', { name: 'Campaign count' })).toBeTruthy();
  expect(screen.getByRole('spinbutton', { name: 'Maximum' })).toBeTruthy();
  expect(screen.getByRole('spinbutton', { name: 'Ads in each campaign' })).toBeTruthy();
  expect(screen.getByRole('spinbutton', { name: 'Minimum age' })).toBeTruthy();
  expect(screen.queryByRole('spinbutton', { name: 'Campaign budgets 1' })).toBeNull();
  expect(screen.getByLabelText('Campaign budgets').textContent).toBe('10 $20 $30 $');
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Maximum' }), {
    target: { value: '60' }
  });
  expect(screen.getByLabelText('Campaign budgets').textContent).toBe('10 $35 $60 $');
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Maximum' }), {
    target: { value: '30' }
  });
  fireEvent.click(screen.getByRole('radio', { name: 'Manual' }));
  expect(screen.queryByRole('spinbutton', { name: 'Maximum' })).toBeNull();
  expect(screen.getByRole('spinbutton', { name: 'Campaign budgets 1' })).toHaveProperty(
    'value',
    '10'
  );
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Campaign budgets 1' }), {
    target: { value: '11' }
  });
  fireEvent.click(screen.getByRole('radio', { name: 'Automatic' }));
  expect(screen.getByRole('spinbutton', { name: 'Maximum' })).toHaveProperty('value', '30');
  fireEvent.click(screen.getByRole('radio', { name: 'Manual' }));
  expect(screen.getByRole('spinbutton', { name: 'Campaign budgets 1' })).toHaveProperty(
    'value',
    '11'
  );
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Campaign count' }), {
    target: { value: '4' }
  });
  expect(screen.getByRole('spinbutton', { name: 'Campaign budgets 4' })).toHaveProperty(
    'value',
    ''
  );
  expect(screen.getByRole('spinbutton', { name: 'Campaign budgets 1' })).toHaveProperty(
    'value',
    '11'
  );
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Campaign count' }), {
    target: { value: '2' }
  });
  expect(screen.queryByRole('spinbutton', { name: 'Campaign budgets 3' })).toBeNull();
  expect(screen.getByRole('spinbutton', { name: 'Campaign budgets 2' })).toHaveProperty(
    'value',
    '20'
  );
  expect(screen.getByRole('textbox', { name: 'URL' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Fill values in the URL/u }));
  expect(screen.getByRole('button', { name: 'SUB1' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'SUB2' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'SUB3' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Refresh sources' })).toBeTruthy();
});

it('switches restitch time between a point and an independently editable interval', () => {
  function Host() {
    const [config, setConfig] = React.useState<LaunchDraft>(() =>
      launchConfig({
        method: 'catalog',
        catalog: {
          productCount: 100,
          restitchEnabled: true,
          finalDurationMode: 'custom',
          customFinalDurationSeconds: 30 * 60
        }
      })
    );
    return (
      <LaunchEditor
        teamId="team"
        config={config}
        sources={null}
        accounts={[]}
        offers={[]}
        buyers={[]}
        disabled={false}
        onChange={patch => setConfig(current => ({ ...current, ...patch }))}
        onRefreshSources={vi.fn()}
      />
    );
  }
  render(<Host />);
  // The duration is open in the launch editor: no disclosure to press first.
  expect(screen.getAllByRole('slider')).toHaveLength(1);
  fireEvent.click(screen.getByRole('radio', { name: 'Random range' }));
  expect(screen.getAllByRole('slider')).toHaveLength(2);
  expect(screen.getByText('Stitch duration · 25–35 min')).toBeTruthy();
  fireEvent.keyDown(screen.getAllByRole('slider')[1], { key: 'ArrowRight' });
  fireEvent.keyUp(screen.getAllByRole('slider')[1], { key: 'ArrowRight' });
  expect(screen.getByText('Stitch duration · 25–36 min')).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: 'Exact' }));
  expect(screen.getAllByRole('slider')).toHaveLength(1);
  expect(screen.getByText('Stitch duration · 31 min')).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: 'Random range' }));
  expect(screen.getAllByRole('slider')).toHaveLength(2);
  expect(screen.getByText('Stitch duration · 26–36 min')).toBeTruthy();
});

it('keeps a centered random interval inside the 1–60 minute scale at the upper edge', () => {
  function Host() {
    const [config, setConfig] = React.useState<LaunchDraft>(() =>
      launchConfig({
        method: 'catalog',
        catalog: {
          productCount: 100,
          restitchEnabled: true,
          finalDurationMode: 'random-centered',
          customFinalDurationSeconds: 60 * 60
        }
      })
    );
    return (
      <LaunchEditor
        teamId="team"
        config={config}
        sources={null}
        accounts={[]}
        offers={[]}
        buyers={[]}
        disabled={false}
        onChange={patch => setConfig(current => ({ ...current, ...patch }))}
        onRefreshSources={vi.fn()}
      />
    );
  }
  render(<Host />);
  expect(screen.getByText('Stitch duration · 55–60 min')).toBeTruthy();
  fireEvent.keyDown(screen.getAllByRole('slider')[1], { key: 'ArrowLeft' });
  fireEvent.keyUp(screen.getAllByRole('slider')[1], { key: 'ArrowLeft' });
  expect(screen.getByText('Stitch duration · 55–59 min')).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: 'Exact' }));
  expect(screen.getByText('Stitch duration · 57 min')).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: 'Random range' }));
  expect(screen.getByText('Stitch duration · 52–60 min')).toBeTruthy();
});

it('updates automatic budgets from both bounds and changes the heading for one campaign', () => {
  function Host() {
    const [config, setConfig] = React.useState<LaunchDraft>(() =>
      launchConfig({ minBudget: 10, maxBudget: 30 })
    );
    return (
      <LaunchEditor
        teamId="team"
        config={config}
        sources={null}
        accounts={[]}
        offers={[]}
        buyers={[]}
        disabled={false}
        onChange={patch => setConfig(current => ({ ...current, ...patch }))}
        onRefreshSources={vi.fn()}
      />
    );
  }
  render(<Host />);
  expect(screen.getByText('Set campaign budgets')).toBeTruthy();
  expect(screen.getByLabelText('Campaign budgets').textContent).toBe('10 $20 $30 $');
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Minimum' }), {
    target: { value: '20' }
  });
  expect(screen.getByLabelText('Campaign budgets').textContent).toBe('20 $25 $30 $');
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Maximum' }), {
    target: { value: '60' }
  });
  expect(screen.getByLabelText('Campaign budgets').textContent).toBe('20 $40 $60 $');
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Campaign count' }), {
    target: { value: '1' }
  });
  expect(screen.getByText('Set campaign budget')).toBeTruthy();
  expect(screen.getByLabelText('Campaign budgets').textContent).toBe('60 $');
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Minimum' }), { target: { value: '' } });
  expect(screen.getByRole('spinbutton', { name: 'Minimum' })).toHaveProperty('value', '');
  expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
});

it('shows one shared accessible budget error outside the control row', () => {
  render(
    <LaunchEditor
      teamId="team"
      config={launchConfig({ minBudget: 70, maxBudget: 15 })}
      sources={null}
      accounts={launchFixtureAccounts()}
      offers={[]}
      buyers={[]}
      disabled={false}
      submitted
      onChange={vi.fn()}
      onRefreshSources={vi.fn()}
    />
  );
  const error = screen.getByText('Use positive budgets; the minimum cannot exceed the maximum.');
  expect(error.closest('.launch-editor-budget-row')).toBeNull();
  expect(
    screen.getAllByText('Use positive budgets; the minimum cannot exceed the maximum.')
  ).toHaveLength(1);
  for (const name of ['Minimum', 'Maximum']) {
    const input = screen.getByRole('spinbutton', { name });
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toBe(error.id);
  }
});

it('opens hidden catalog schedule controls on submit without hiding the variation count', async () => {
  const config = launchConfig({
    method: 'catalog',
    catalog: {
      productCount: 100,
      restitchEnabled: true,
      finalDurationMode: 'random-30-40',
      customFinalDurationSeconds: null,
      catalogVideoProtocolVersion: 1,
      videoVariationCount: 5,
      videoPublication: {
        mode: 'scheduled',
        localDateTime: '2020-01-01T12:00',
        timeZone: 'Europe/Kyiv',
        resolvedOffset: '+02:00',
        dueAt: '2020-01-01T10:00:00.000Z'
      }
    }
  });
  const props = {
    teamId: 'team',
    config,
    sources: null,
    accounts: [],
    offers: [],
    buyers: [],
    disabled: false,
    onChange: vi.fn(),
    onRefreshSources: vi.fn()
  };
  render(<LaunchEditor {...props} submitted />);
  // The schedule is one switch shown in place (owner, 2026-11-20): no disclosure to open.
  expect(screen.queryByRole('button', { name: 'More catalog options' })).toBeNull();
  const variation = await screen.findByLabelText(/^Video variations/);
  expect(variation.closest('[hidden]')).toBeNull();
  const time = await screen.findByLabelText('Time');
  expect(time.closest('[hidden]')).toBeNull();
});

it('lets the user repair an invalid automatic budget range by switching to manual budgets', () => {
  function Host() {
    const [config, setConfig] = React.useState<LaunchDraft>(() =>
      launchConfig({ campaignCount: 3, minBudget: 70, maxBudget: 15 })
    );
    return (
      <LaunchEditor
        teamId="team"
        config={config}
        sources={null}
        accounts={[]}
        offers={[]}
        buyers={[]}
        disabled={false}
        onChange={patch => setConfig(current => ({ ...current, ...patch }))}
        onRefreshSources={vi.fn()}
      />
    );
  }
  render(<Host />);
  fireEvent.click(screen.getByRole('radio', { name: 'Manual' }));
  for (let index = 1; index <= 3; index++) {
    const input = screen.getByRole('spinbutton', { name: `Campaign budgets ${index}` });
    expect(input).toHaveProperty('value', '');
    fireEvent.change(input, { target: { value: String(index * 10) } });
  }
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: 'Automatic' }));
  fireEvent.click(screen.getByRole('radio', { name: 'Manual' }));
  expect(screen.getByRole('spinbutton', { name: 'Campaign budgets 3' })).toHaveProperty(
    'value',
    '30'
  );
});
