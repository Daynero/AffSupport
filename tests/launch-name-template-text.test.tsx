// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  blocksFromParts,
  literalBlocks,
  partsFromText
} from '../apps/web/src/team/launches/LaunchNameTemplateText';
import { LaunchNameSettings } from '../apps/web/src/team/launches/LaunchNameSettings';

const api = vi.hoisted(() => ({ nameTemplates: vi.fn(), setNameTemplates: vi.fn() }));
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

// 079 US3.11: the template is also one line of text with variables in it.
it('keeps a pasted name as written, spaces at its edges as separators', () => {
  expect(literalBlocks('[g1-892] ProCaps ')).toEqual([
    { kind: 'text', text: '[g1-892] ProCaps' },
    { kind: 'separator', text: ' ' }
  ]);
  expect(literalBlocks('   ')).toEqual([{ kind: 'separator', text: '   ' }]);
  expect(
    literalBlocks('x'.repeat(300)).map(block => (block.kind === 'field' ? 0 : block.text.length))
  ).toEqual([256, 44]);
});

it('reads braces that name a variable, and leaves any other brace literal', () => {
  const fieldFor = (name: string) =>
    ({ креатив: 'creative', variant: 'variant' })[name.toLowerCase()] as
      'creative' | 'variant' | undefined;
  expect(partsFromText('{Креатив}_v{variant} {draft}', fieldFor)).toEqual([
    { kind: 'field', field: 'creative' },
    '_v',
    { kind: 'field', field: 'variant' },
    ' {draft}'
  ]);
});

it('a variable put between two letters splits the text, and untouched runs keep their blocks', () => {
  const before = [
    { kind: 'text', text: '[' },
    { kind: 'field', field: 'offer' },
    { kind: 'text', text: ']' },
    { kind: 'separator', text: ' ' },
    { kind: 'text', text: 'Pro' }
  ] as const;
  const offer = before[1];
  const after = blocksFromParts(
    ['[', offer, '] P', { kind: 'field', field: 'budget' }, 'ro'],
    [...before]
  );
  expect(after[0]).toBe(before[0]);
  expect(after[1]).toBe(offer);
  expect(after.slice(2)).toEqual([
    { kind: 'text', text: '] P' },
    { kind: 'field', field: 'budget' },
    { kind: 'text', text: 'ro' }
  ]);
});

const pasteInto = (element: HTMLElement, text: string) =>
  fireEvent.paste(element, { clipboardData: { getData: () => text } });

it('a pasted name becomes the template, and a variable lands after it', async () => {
  api.nameTemplates.mockResolvedValue({ version: '4', campaign: null, catalog: null });
  render(<LaunchNameSettings teamId="team" editable onClose={vi.fn()} />);
  const campaign = within(await screen.findByRole('region', { name: 'Campaign name' }));
  const line = campaign.getByRole('textbox', { name: 'Template' });
  line.replaceChildren();
  fireEvent.input(line);
  pasteInto(line, 'TR 84 {Creative} $25');
  const builder = within(campaign.getByText('Name builder').parentElement!);
  await waitFor(() => expect(builder.getByRole('button', { name: 'TR 84' })).toBeTruthy());
  expect(builder.getByRole('button', { name: 'Creative' })).toBeTruthy();
  expect(builder.getByRole('button', { name: '$25' })).toBeTruthy();
  expect(campaign.getByText('TR 84 Video+2 $25', { selector: 'output' })).toBeTruthy();

  fireEvent.click(campaign.getByRole('button', { name: 'Variable' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: /Offer/ }));
  await waitFor(() =>
    expect(campaign.getByText('TR 84 Video+2 $25ProCaps', { selector: 'output' })).toBeTruthy()
  );
  expect(line.querySelectorAll('[data-field]')).toHaveLength(2);
  // The menu gives focus back to its button; the line takes it back, so typing goes on there.
  await waitFor(() => expect(document.activeElement).toBe(line));
});

it('an edit in the builder redraws the line', async () => {
  api.nameTemplates.mockResolvedValue({
    version: '4',
    campaign: [{ kind: 'text', text: 'Saved' }],
    catalog: null
  });
  render(<LaunchNameSettings teamId="team" editable onClose={vi.fn()} />);
  const campaign = within(await screen.findByRole('region', { name: 'Campaign name' }));
  const line = campaign.getByRole('textbox', { name: 'Template' });
  expect(line.textContent).toBe('Saved');
  fireEvent.click(campaign.getByRole('button', { name: 'Add block' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: /Creative/ }));
  await waitFor(() => expect(line.textContent).toBe('SavedCreative'));
  expect(line.querySelector('[data-field="creative"]')).toBeTruthy();
});

it('typing in the line edits the literal it sits in', async () => {
  api.nameTemplates.mockResolvedValue({
    version: '4',
    campaign: [
      { kind: 'text', text: 'A' },
      { kind: 'field', field: 'offer' }
    ],
    catalog: null
  });
  render(<LaunchNameSettings teamId="team" editable onClose={vi.fn()} />);
  const campaign = within(await screen.findByRole('region', { name: 'Campaign name' }));
  const line = campaign.getByRole('textbox', { name: 'Template' });
  line.firstChild!.textContent = 'AB-';
  fireEvent.input(line);
  await waitFor(() =>
    expect(campaign.getByText('AB-ProCaps', { selector: 'output' })).toBeTruthy()
  );
});

it('typing «{» in the line opens the variable list', async () => {
  api.nameTemplates.mockResolvedValue({ version: '4', campaign: null, catalog: null });
  render(<LaunchNameSettings teamId="team" editable onClose={vi.fn()} />);
  const campaign = within(await screen.findByRole('region', { name: 'Campaign name' }));
  const line = campaign.getByRole('textbox', { name: 'Template' });
  fireEvent.keyDown(line, { key: '{' });
  expect(await screen.findByRole('menuitem', { name: /Offer/ })).toBeTruthy();
});
