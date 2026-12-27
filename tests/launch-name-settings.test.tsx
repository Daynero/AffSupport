// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TeamApiError } from '../apps/web/src/api/team';
import {
  catalogFileName,
  catalogNameValues,
  renderLaunchName,
  type CatalogNameField,
  type LaunchNameBlock
} from '@video-compressor/shared';
import {
  LaunchNameSettings,
  catalogNumbersRunTogether
} from '../apps/web/src/team/launches/LaunchNameSettings';
import { catalogVariantAfterMarker } from '../apps/web/src/team/launches/catalogNamePreview';

const api = vi.hoisted(() => ({
  nameTemplates: vi.fn(),
  setNameTemplates: vi.fn()
}));
vi.mock('../apps/web/src/api/team', async original => ({
  ...(await original<typeof import('../apps/web/src/api/team')>()),
  launchApi: api
}));

beforeEach(() => {
  sessionStorage.clear();
  api.nameTemplates.mockReset();
  api.setNameTemplates.mockReset();
});
afterEach(cleanup);

it('saves literal text and selected fields with the loaded version', async () => {
  api.nameTemplates.mockResolvedValue({
    version: '4',
    campaign: [{ kind: 'field', field: 'offer' }],
    catalog: null
  });
  api.setNameTemplates.mockResolvedValue({ version: '5' });
  const close = vi.fn();
  render(<LaunchNameSettings teamId="team" editable onClose={close} />);
  const campaign = within(await screen.findByRole('region', { name: 'Campaign name' }));
  fireEvent.click(campaign.getByRole('button', { name: 'Add block' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Separator' }));
  fireEvent.change(await screen.findByRole('textbox', { name: 'Edit block text' }), {
    target: { value: ' | ' }
  });
  fireEvent.click(campaign.getByRole('button', { name: 'Add block' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: /Creative/ }));
  expect(campaign.getByText('ProCaps | Video+2')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(api.setNameTemplates).toHaveBeenCalledWith('team', '4', expect.any(String), {
    campaign: [
      { kind: 'field', field: 'offer' },
      { kind: 'separator', text: ' | ' },
      { kind: 'field', field: 'creative' }
    ],
    catalog: null
  });
});

it('renders existing settings for a viewer without write actions', async () => {
  api.nameTemplates.mockResolvedValue({
    version: '4',
    campaign: [{ kind: 'text', text: 'Saved example' }],
    catalog: null
  });
  render(<LaunchNameSettings teamId="team" editable={false} onClose={vi.fn()} />);
  expect(await screen.findAllByText('Saved example')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
  expect(api.setNameTemplates).not.toHaveBeenCalled();
});

it('edits and reorders a block from an existing template', async () => {
  api.nameTemplates.mockResolvedValue({
    version: '4',
    campaign: [
      { kind: 'field', field: 'offer' },
      { kind: 'text', text: 'Old' }
    ],
    catalog: null
  });
  render(<LaunchNameSettings teamId="team" editable onClose={vi.fn()} />);
  const campaign = within(await screen.findByRole('region', { name: 'Campaign name' }));
  fireEvent.click(campaign.getByRole('button', { name: 'Old' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Edit block text' }), {
    target: { value: 'New' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Move block earlier' }));
  expect(campaign.getByText('NewProCaps')).toBeTruthy();
  fireEvent.keyDown(campaign.getByRole('button', { name: 'Preview · New' }), {
    key: 'ArrowRight',
    altKey: true
  });
  expect(campaign.getByRole('status').textContent).toBe('ProCapsNew');
  expect(campaign.getByRole('button', { name: 'New', pressed: true })).toBeTruthy();
});

it('changes the format of an existing field in place', async () => {
  api.nameTemplates.mockResolvedValue({
    version: '4',
    campaign: [{ kind: 'field', field: 'budget', format: 'usd' }],
    catalog: null
  });
  api.setNameTemplates.mockResolvedValue({ version: '5' });
  render(<LaunchNameSettings teamId="team" editable onClose={vi.fn()} />);
  const campaign = within(await screen.findByRole('region', { name: 'Campaign name' }));
  fireEvent.click(campaign.getByRole('button', { name: 'Budget · usd' }));
  expect(campaign.getByRole('status').textContent).toBe('$25');
  fireEvent.click(screen.getByRole('button', { name: 'Original' }));
  expect(campaign.getByRole('status').textContent).toBe('25');
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
  await waitFor(() =>
    expect(api.setNameTemplates).toHaveBeenCalledWith('team', '4', expect.any(String), {
      campaign: [{ kind: 'field', field: 'budget' }],
      catalog: null
    })
  );
});

it('restores an unsaved template after remount and clears it on explicit cancel', async () => {
  api.nameTemplates.mockResolvedValue({
    version: '4',
    campaign: [{ kind: 'text', text: 'Existing-' }],
    catalog: null
  });
  const settings = <LaunchNameSettings teamId="team" actorId="actor" editable onClose={vi.fn()} />;
  const first = render(settings);
  const campaign = within(await screen.findByRole('region', { name: 'Campaign name' }));
  fireEvent.click(campaign.getByRole('button', { name: 'Add block' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Custom text' }));
  fireEvent.change(await screen.findByRole('textbox', { name: 'Edit block text' }), {
    target: { value: 'Recovered name' }
  });
  first.unmount();

  const restored = render(settings);
  expect(await screen.findByText('Your unsaved draft was restored.')).toBeTruthy();
  expect(screen.getByText('Existing-Recovered name', { selector: 'output' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  restored.unmount();

  render(settings);
  await screen.findByRole('region', { name: 'Campaign name' });
  expect(screen.queryByText('Existing-Recovered name', { selector: 'output' })).toBeNull();
  expect(api.setNameTemplates).not.toHaveBeenCalled();
});

it('starts editing with the complete default campaign and a conditional catalog marker', async () => {
  api.nameTemplates.mockResolvedValue(null);
  render(<LaunchNameSettings teamId="team" editable onClose={vi.fn()} />);
  const campaign = within(await screen.findByRole('region', { name: 'Campaign name' }));
  const before = campaign.getByRole('status').textContent;
  expect(before).toBe('[g1-892-Video+2-c] ProCaps $25 m45+ adv+ 30/11 #1(1-3)');
  expect(campaign.getByRole('status').textContent).toBe(before);
  expect(
    campaign.getByRole('button', { name: 'Catalog marker (catalog launches only)' })
  ).toBeTruthy();
});

it('opens a block inspector from the keyboard without starting a drag', async () => {
  api.nameTemplates.mockResolvedValue({
    version: '4',
    campaign: [
      { kind: 'field', field: 'offer' },
      { kind: 'text', text: 'Old' }
    ],
    catalog: null
  });
  render(<LaunchNameSettings teamId="team" editable onClose={vi.fn()} />);
  const campaign = within(await screen.findByRole('region', { name: 'Campaign name' }));
  const block = campaign.getByRole('button', { name: 'Old' });
  block.focus();
  await userEvent.keyboard('{Enter}');
  expect(await screen.findByRole('textbox', { name: 'Edit block text' })).toBeTruthy();
  expect(block.hasAttribute('data-dragging')).toBe(false);
});

it('retries a failed save with the same edits instead of reloading them away', async () => {
  api.nameTemplates.mockResolvedValue({
    version: '4',
    campaign: [{ kind: 'text', text: 'Old' }],
    catalog: null
  });
  api.setNameTemplates
    .mockRejectedValueOnce(new TeamApiError('TEAM_TRANSPORT_UNAVAILABLE', true))
    .mockResolvedValueOnce({ version: '5' });
  const close = vi.fn();
  render(<LaunchNameSettings teamId="team" editable onClose={close} />);
  const campaign = within(await screen.findByRole('region', { name: 'Campaign name' }));
  fireEvent.click(campaign.getByRole('button', { name: 'Old' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Edit block text' }), {
    target: { value: 'New' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Repeat' }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(api.nameTemplates).toHaveBeenCalledOnce();
  const [first, second] = api.setNameTemplates.mock.calls;
  expect(second).toEqual(first);
  expect(second![3]).toEqual({ campaign: [{ kind: 'text', text: 'New' }], catalog: null });
});

it('keeps the own draft on top of a newer server version after a conflict', async () => {
  api.nameTemplates
    .mockResolvedValueOnce({
      version: '4',
      campaign: [{ kind: 'text', text: 'Old' }],
      catalog: null
    })
    .mockResolvedValueOnce({
      version: '6',
      campaign: [{ kind: 'text', text: 'Theirs' }],
      catalog: null
    });
  api.setNameTemplates
    .mockRejectedValueOnce(new TeamApiError('LAUNCH_VERSION_CONFLICT', false))
    .mockResolvedValueOnce({ version: '7' });
  const close = vi.fn();
  render(<LaunchNameSettings teamId="team" editable onClose={close} />);
  const campaign = within(await screen.findByRole('region', { name: 'Campaign name' }));
  fireEvent.click(campaign.getByRole('button', { name: 'Old' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Edit block text' }), {
    target: { value: 'Mine' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Keep my draft' }));
  await waitFor(() =>
    expect((screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled).toBe(
      false
    )
  );
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(api.setNameTemplates).toHaveBeenLastCalledWith('team', '6', expect.any(String), {
    campaign: [{ kind: 'text', text: 'Mine' }],
    catalog: null
  });
});

it('says why Apply is unavailable when a text block is empty', async () => {
  api.nameTemplates.mockResolvedValue({
    version: '4',
    campaign: [{ kind: 'text', text: 'Old' }],
    catalog: null
  });
  render(<LaunchNameSettings teamId="team" editable onClose={vi.fn()} />);
  const campaign = within(await screen.findByRole('region', { name: 'Campaign name' }));
  fireEvent.click(campaign.getByRole('button', { name: 'Old' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Edit block text' }), {
    target: { value: '' }
  });
  expect((screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled).toBe(true);
  expect(
    screen.getByText('Campaign name: a text block is empty. Type some text or remove the block.')
  ).toBeTruthy();
});

it('warns when a catalog template has no creative, so every catalog would share one name', async () => {
  api.nameTemplates.mockResolvedValue({
    version: '3',
    campaign: null,
    catalog: [
      { kind: 'field', field: 'creativeCount' },
      { kind: 'text', text: '_catalog' }
    ]
  });
  render(<LaunchNameSettings teamId="team" initialTab="catalog" editable onClose={vi.fn()} />);
  expect(
    await screen.findByText(
      'Without the «Creative» block, catalogs of different videos get the same name.'
    )
  ).toBeTruthy();
});

it('does not warn for the standing catalog template', async () => {
  api.nameTemplates.mockResolvedValue({ version: '3', campaign: null, catalog: null });
  render(<LaunchNameSettings teamId="team" initialTab="catalog" editable onClose={vi.fn()} />);
  await screen.findByRole('tab', { name: 'Catalog name' });
  expect(screen.queryByText(/Without the «Creative» block/)).toBeNull();
});

it('splits a pasted name in the builder where a variable goes over a selected piece', async () => {
  // Owner, 2026-12-04: a finished name stood as one text block; a variable put over a piece
  // of it must cut the block in two around itself.
  api.nameTemplates.mockResolvedValue({
    version: '4',
    campaign: [{ kind: 'text', text: '[g8] Prostavia ID $25 m45+' }],
    catalog: null
  });
  api.setNameTemplates.mockResolvedValue({ version: '5' });
  render(<LaunchNameSettings teamId="team" editable onClose={vi.fn()} />);
  const campaign = within(await screen.findByRole('region', { name: 'Campaign name' }));
  fireEvent.click(campaign.getByRole('button', { name: '[g8] Prostavia ID $25 m45+' }));
  const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Edit block text' });
  const at = input.value.indexOf('Prostavia');
  input.setSelectionRange(at, at + 'Prostavia'.length);
  // The block's own «Variable», beside its text (the template line has one too).
  const inspector = input.closest<HTMLElement>('.launch-name-inspector')!;
  fireEvent.click(within(inspector).getByRole('button', { name: 'Variable' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: /Offer/ }));
  expect(campaign.getByRole('status').textContent).toBe('[g8] ProCaps ID $25 m45+');
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
  await waitFor(() =>
    expect(api.setNameTemplates).toHaveBeenCalledWith('team', '4', expect.any(String), {
      campaign: [
        { kind: 'text', text: '[g8]' },
        { kind: 'separator', text: ' ' },
        { kind: 'field', field: 'offer' },
        { kind: 'separator', text: ' ' },
        { kind: 'text', text: 'ID $25 m45+' }
      ],
      catalog: null
    })
  );
});

// Production 2026-12-07: with the variation before its «_v», «+1» and «2» read «+12».
it('warns when a number of the catalog template runs into another value', () => {
  expect(
    catalogNumbersRunTogether([
      { kind: 'field', field: 'creative' },
      { kind: 'field', field: 'creativeCount' },
      { kind: 'text', text: '_v' },
      { kind: 'field', field: 'variant' },
      { kind: 'text', text: '_catalog' }
    ])
  ).toBe(false);
  expect(
    catalogNumbersRunTogether([
      { kind: 'field', field: 'creative' },
      { kind: 'field', field: 'creativeCount' },
      { kind: 'field', field: 'variant' },
      { kind: 'text', text: '_v' },
      { kind: 'text', text: '_catalog' }
    ])
  ).toBe(true);
  expect(
    catalogNumbersRunTogether([
      { kind: 'field', field: 'creative' },
      { kind: 'separator', text: ' ' },
      { kind: 'field', field: 'ordinal' }
    ])
  ).toBe(false);
});

// Goor, 2026-12-09: the number before «_v» made «BD_9» + «1» read «BD_91_v_catalog». One press puts
// the number after the marker; saving stays the user's own action.
const numberBeforeMarker: LaunchNameBlock<CatalogNameField>[] = [
  { kind: 'field', field: 'creative' },
  { kind: 'field', field: 'creativeCount' },
  { kind: 'field', field: 'variant' },
  { kind: 'text', text: '_v' },
  { kind: 'text', text: '_catalog' }
];
const render_ = (blocks: LaunchNameBlock<CatalogNameField>[]) =>
  catalogFileName(
    renderLaunchName(
      blocks,
      catalogNameValues({ fileName: 'BD_9.mp4', creativeCount: 1, variant: 1 }),
      512
    ).name
  );

it('puts the variation number after «_v» and reads BD_9_v1_catalog', () => {
  expect(render_(numberBeforeMarker)).toBe('BD_91_v_catalog');
  const fixed = catalogVariantAfterMarker(numberBeforeMarker);
  expect(fixed.map(block => (block.kind === 'field' ? block.field : block.text))).toEqual([
    'creative',
    'creativeCount',
    '_v',
    'variant',
    '_catalog'
  ]);
  expect(render_(fixed)).toBe('BD_9_v1_catalog');
});

it('offers the fix in the editor and the warning goes once it is pressed', async () => {
  api.nameTemplates.mockResolvedValue({
    version: '3',
    campaign: null,
    catalog: numberBeforeMarker
  });
  render(<LaunchNameSettings teamId="team" initialTab="catalog" editable onClose={vi.fn()} />);
  const fix = await screen.findByRole('button', { name: 'Put the number after «_v»' });
  fireEvent.click(fix);
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Put the number after «_v»' })).toBeNull()
  );
  expect(api.setNameTemplates).not.toHaveBeenCalled();
});

// 1.8.2 QA on next: three marks of the variant fix.
it('the fix closes an open block menu, so it no longer covers «Restore default»', async () => {
  api.nameTemplates.mockResolvedValue({
    version: '3',
    campaign: null,
    catalog: numberBeforeMarker
  });
  render(<LaunchNameSettings teamId="team" initialTab="catalog" editable onClose={vi.fn()} />);
  const catalog = within(await screen.findByRole('region', { name: 'Catalog name' }));
  fireEvent.click(catalog.getByRole('button', { name: 'Catalog variant' }));
  expect(await screen.findByRole('dialog', { name: 'Catalog variant' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Put the number after «_v»' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Catalog variant' })).toBeNull());
});

it('an edit does not say «Draft saved» beside Cancel, as if the template were saved', async () => {
  api.nameTemplates.mockResolvedValue({
    version: '3',
    campaign: null,
    catalog: numberBeforeMarker
  });
  render(<LaunchNameSettings teamId="team" initialTab="catalog" editable onClose={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Put the number after «_v»' }));
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Put the number after «_v»' })).toBeNull()
  );
  expect(sessionStorage.length).toBe(1);
  expect(screen.queryByText('Draft saved')).toBeNull();
});

it('the preview does not mark the chosen block: a one-letter value read as a caret', async () => {
  api.nameTemplates.mockResolvedValue({
    version: '3',
    campaign: null,
    catalog: numberBeforeMarker
  });
  render(<LaunchNameSettings teamId="team" initialTab="catalog" editable onClose={vi.fn()} />);
  const catalog = within(await screen.findByRole('region', { name: 'Catalog name' }));
  fireEvent.click(catalog.getByRole('button', { name: 'Catalog variant' }));
  expect(catalog.getByRole('button', { name: 'Catalog variant', pressed: true })).toBeTruthy();
  expect(
    catalog.getByRole('button', { name: 'Preview · Catalog variant' }).getAttribute('aria-pressed')
  ).toBe('false');
});

// 1.8.2 QA on next 4516afce: the preview still marked the block whose menu was open.
it('the preview does not mark a block while its menu is open, only under the pointer', async () => {
  api.nameTemplates.mockResolvedValue({
    version: '3',
    campaign: null,
    catalog: numberBeforeMarker
  });
  render(<LaunchNameSettings teamId="team" initialTab="catalog" editable onClose={vi.fn()} />);
  const catalog = within(await screen.findByRole('region', { name: 'Catalog name' }));
  await userEvent.click(catalog.getByRole('button', { name: 'Creative' }));
  expect(await screen.findByRole('dialog', { name: 'Creative' })).toBeTruthy();
  expect(
    catalog.getByRole('button', { name: 'Preview · Creative' }).hasAttribute('data-highlighted')
  ).toBe(false);
});

it('the preview tints a part without the underline that read as a caret', () => {
  const css = readFileSync('apps/web/src/styles/components.css', 'utf8');
  const rule =
    /\.launch-name-preview\s+\.launch-name-block:is\(\[data-highlighted\][^{]*\{([^}]*)\}/u.exec(
      css
    );
  // A tint, never the underline; spread past the edges, so a «+» at the very edge reads as
  // inside the part (1.8.2 QA: «+2» looked tinted at «2» only).
  expect(rule?.[1]).not.toMatch(/inset/u);
  expect(rule?.[1]).toMatch(
    /box-shadow:\s*0 0 0 calc\(var\(--space-1\) \/ 2\) var\(--color-secondary-softer\)/u
  );
});

it('«Undo change» goes once the draft is back at the applied template', async () => {
  api.nameTemplates.mockResolvedValue({
    version: '3',
    campaign: null,
    catalog: catalogVariantAfterMarker(numberBeforeMarker)
  });
  render(<LaunchNameSettings teamId="team" initialTab="catalog" editable onClose={vi.fn()} />);
  const catalog = within(await screen.findByRole('region', { name: 'Catalog name' }));
  fireEvent.click(catalog.getByRole('button', { name: 'Catalog variant' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Move block earlier' }));
  expect(catalog.getByRole('button', { name: 'Undo change' })).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: 'Put the number after «_v»' }));
  await waitFor(() => expect(catalog.queryByRole('button', { name: 'Undo change' })).toBeNull());
});

// 1.8.2 QA on next c055eeb0: the next build's badge stood over every dialog's footer.
it('the next build badge goes under an open dialog, not over its buttons', () => {
  const tokens = readFileSync('apps/web/src/styles/tokens.css', 'utf8');
  const layer = (name: string) =>
    Number(new RegExp(`--layer-${name}:\\s*(-?\\d+);`, 'u').exec(tokens)?.[1]);
  const css = readFileSync('apps/web/src/styles.css', 'utf8');
  const rule = /\.next-channel-badge\s*\{([^}]*)\}/u.exec(css);
  const under = /z-index:\s*var\(--layer-([a-z-]+)\)/u.exec(rule?.[1] ?? '')?.[1];
  expect(under).toBeTruthy();
  expect(layer(under!)).toBeLessThan(layer('modal'));
});

// 1.8.2 feedback: in a team the catalog name template was one for all, and everyone wanted their
// own. «Mine» keeps this person's in this browser; the space's stays the shared standard.
const personalKey = (actor: string) => `soty.catalog-preference.v1:name:${actor}:team`;

it('a member keeps an own catalog name without touching the space’s', async () => {
  localStorage.clear();
  api.nameTemplates.mockResolvedValue({
    version: '3',
    campaign: null,
    catalog: numberBeforeMarker
  });
  const close = vi.fn();
  render(
    <LaunchNameSettings
      teamId="team"
      actorId="member"
      initialTab="catalog"
      editable={false}
      onClose={close}
    />
  );
  // Starts on the own template, which is the space's until it is changed.
  expect((await screen.findByRole('radio', { name: 'Mine' })).getAttribute('aria-checked')).toBe(
    'true'
  );
  expect(screen.queryByRole('button', { name: 'Same as space' })).toBeNull();
  const apply = screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement;
  expect(apply.disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Put the number after «_v»' }));
  expect(screen.getByRole('button', { name: 'Same as space' })).toBeTruthy();
  fireEvent.click(apply);
  expect(close).toHaveBeenCalledOnce();
  expect(JSON.parse(localStorage.getItem(personalKey('member'))!)).toEqual(
    catalogVariantAfterMarker(numberBeforeMarker)
  );
  expect(localStorage.getItem(personalKey('other'))).toBeNull();
  expect(api.setNameTemplates).not.toHaveBeenCalled();
});

it('«Same as space» drops the own template; the manager still edits the space’s', async () => {
  localStorage.clear();
  const own = catalogVariantAfterMarker(numberBeforeMarker);
  localStorage.setItem(personalKey('owner'), JSON.stringify(own));
  api.nameTemplates.mockResolvedValue({
    version: '3',
    campaign: null,
    catalog: numberBeforeMarker
  });
  api.setNameTemplates.mockResolvedValue({ version: '4' });
  const close = vi.fn();
  render(
    <LaunchNameSettings
      teamId="team"
      actorId="owner"
      initialTab="catalog"
      editable
      onClose={close}
    />
  );
  // Opens on the own template while there is one: the warning is the space's, not shown here.
  expect((await screen.findByRole('radio', { name: 'Mine' })).getAttribute('aria-checked')).toBe(
    'true'
  );
  expect(screen.queryByRole('button', { name: 'Put the number after «_v»' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Same as space' }));
  expect(screen.queryByRole('button', { name: 'Same as space' })).toBeNull();
  // The space's template, as the manager left it, is one switch away and edited as before.
  fireEvent.click(screen.getByRole('radio', { name: 'Space' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Put the number after «_v»' }));
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(localStorage.getItem(personalKey('owner'))).toBeNull();
  expect(api.setNameTemplates).toHaveBeenCalledWith('team', '3', expect.any(String), {
    campaign: null,
    catalog: own
  });
});

it('a manager without an own template opens on the space’s, as before', async () => {
  localStorage.clear();
  api.nameTemplates.mockResolvedValue({ version: '3', campaign: null, catalog: null });
  render(
    <LaunchNameSettings
      teamId="team"
      actorId="owner"
      initialTab="catalog"
      editable
      onClose={vi.fn()}
    />
  );
  expect((await screen.findByRole('radio', { name: 'Space' })).getAttribute('aria-checked')).toBe(
    'true'
  );
});

it('keeps one separator between blocks when one is moved, by the buttons and by the keys', async () => {
  // «30.11.2026[g1] ProCaps $25  #1»: a moved block left its space behind and brought none.
  const campaign = [
    { kind: 'text', text: '[' },
    { kind: 'field', field: 'social' },
    { kind: 'text', text: ']' },
    { kind: 'separator', text: ' ' },
    { kind: 'field', field: 'offer' },
    { kind: 'separator', text: '_' },
    { kind: 'field', field: 'budget', format: 'usd' }
  ];
  api.nameTemplates.mockResolvedValue({ version: '4', campaign, catalog: null });
  api.setNameTemplates.mockResolvedValue({ version: '5' });
  render(<LaunchNameSettings teamId="team" editable onClose={vi.fn()} />);
  const region = within(await screen.findByRole('region', { name: 'Campaign name' }));
  const read = () => region.getByRole('status').textContent;
  expect(read()).toBe('[g1] ProCaps_$25');
  const budget = () => region.getByRole('button', { name: /^Budget/u });
  fireEvent.click(budget());
  fireEvent.click(await screen.findByRole('button', { name: 'Move block earlier' }));
  expect(read()).toBe('[g1] $25_ProCaps');
  fireEvent.click(region.getByRole('button', { name: 'Undo change' }));
  expect(read()).toBe('[g1] ProCaps_$25');
  fireEvent.keyDown(budget(), { key: 'ArrowLeft', altKey: true });
  expect(read()).toBe('[g1] $25_ProCaps');
  fireEvent.keyDown(budget(), { key: 'ArrowRight', altKey: true });
  expect(read()).toBe('[g1] ProCaps_$25');
});
