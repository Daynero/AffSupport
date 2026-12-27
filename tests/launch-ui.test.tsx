// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import React, { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CopyResultField } from '../apps/web/src/team/launches/CopyResultField';
import { SubBuilder } from '../apps/web/src/team/launches/SubBuilder';
import { LaunchCard } from '../apps/web/src/team/launches/LaunchCard';
import { LaunchChangeReview } from '../apps/web/src/team/launches/LaunchChangeReview';
import type { LaunchSummary } from '../packages/shared/src/team/launches';
import type { LaunchSubVariable } from '@video-compressor/shared';
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it('reviews only affected outputs and lets the user return before confirming', async () => {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  const props = {
    impact: { namesChanged: false, urlChanged: false, catalogChanged: false, mediaChanged: true },
    restitch: true,
    edits: {
      link: { value: 'https://offer.test/?mine=1', moved: false, fits: true },
      names: [{ ordinal: 2, value: 'My second', moved: false }],
      fits: true,
      catalogUrl: null
    },
    disabled: false,
    onConfirm,
    onCancel
  };
  const view = render(<LaunchChangeReview {...props} />);
  expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual([
    'Reprocess video'
  ]);
  expect(screen.getByText('https://offer.test/?mine=1')).toBeTruthy();
  expect(screen.getByText('2. My second')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Back to editing' }));
  expect(onCancel).toHaveBeenCalledOnce();
  expect(onConfirm).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Update launch' }));
  expect(onConfirm).toHaveBeenCalledOnce();
  expect(onConfirm).toHaveBeenCalledWith({
    advertisingUrl: 'https://offer.test/?mine=1',
    campaigns: { 2: { name: 'My second' } }
  });
  view.rerender(<LaunchChangeReview {...props} disabled />);
  fireEvent.click(screen.getByRole('button', { name: 'Update launch' }));
  expect(onConfirm).toHaveBeenCalledOnce();
  view.rerender(<LaunchChangeReview {...props} restitch={false} edits={null} />);
  expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual([
    'Configuration only — same results'
  ]);
  expect(screen.queryByRole('status')).toBeNull();
});
it('keeps only the manual edits left ticked, and says which cannot be kept', () => {
  const onConfirm = vi.fn();
  const props = {
    impact: { namesChanged: true, urlChanged: true, catalogChanged: true, mediaChanged: false },
    restitch: false,
    disabled: false,
    onConfirm,
    onCancel: vi.fn()
  };
  const edits = {
    link: { value: 'https://offer.test/?mine=1', moved: true, fits: true },
    names: [
      { ordinal: 1, value: 'Mine', moved: false },
      { ordinal: 2, value: 'Old date', moved: true }
    ],
    fits: true,
    catalogUrl: null
  };
  render(<LaunchChangeReview {...props} edits={edits} />);
  const box = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name });
  // The settings now give another link, so the old one is kept only when asked.
  expect(box('Keep the advertising URL').checked).toBe(false);
  expect(box('1. Mine').checked).toBe(true);
  expect(box('2. Old date').checked).toBe(false);
  fireEvent.click(box('1. Mine'));
  fireEvent.click(screen.getByRole('button', { name: 'Update launch' }));
  expect(onConfirm).toHaveBeenLastCalledWith(undefined);
  cleanup();
  render(
    <LaunchChangeReview
      {...props}
      edits={{ ...edits, link: null, fits: false, catalogUrl: 'https://sheet.test/1' }}
    />
  );
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.getByText('1. Mine')).toBeTruthy();
  expect(screen.getByText(/number of campaigns changed/u)).toBeTruthy();
  expect(screen.getByText(/catalog will be new/u)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Update launch' }));
  expect(onConfirm).toHaveBeenLastCalledWith(undefined);
});
it('does not offer a hand-made link that is no address', () => {
  const onConfirm = vi.fn();
  render(
    <LaunchChangeReview
      impact={{
        namesChanged: false,
        urlChanged: false,
        catalogChanged: false,
        mediaChanged: false
      }}
      restitch={false}
      edits={{
        link: { value: 'mine.test/ a', moved: false, fits: false },
        names: [],
        fits: true,
        catalogUrl: null
      }}
      disabled={false}
      onConfirm={onConfirm}
      onCancel={vi.fn()}
    />
  );
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.getByText('mine.test/ a')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Update launch' }));
  expect(onConfirm).toHaveBeenCalledWith(undefined);
});
it('shows stopped and failed generation without confusing workflow status', () => {
  const value: LaunchSummary = {
    id: 'launch',
    version: '1',
    launchDate: '2026-10-13',
    offer: 'Offer',
    social: 'g1',
    creativeAlias: 'v5',
    method: 'other',
    workStatus: 'todo',
    assigneeId: null,
    budgets: [30],
    generationState: 'canceled'
  };
  const view = render(<LaunchCard value={value} onOpen={vi.fn()} />);
  expect(screen.queryByText('Ready')).toBeNull();
  expect(screen.queryByText('To do')).toBeNull();
  view.rerender(
    <LaunchCard value={{ ...value, budgets: [], generationState: null }} onOpen={vi.fn()} />
  );
  expect(screen.queryByText('Draft')).toBeNull();
  view.rerender(
    <LaunchCard value={{ ...value, generationState: 'interrupted' }} onOpen={vi.fn()} />
  );
  expect(screen.getByText('Failed')).toBeTruthy();
});
describe('Launch UI primitives', () => {
  it('opens edit and copies the resulting value with keyboard controls', async () => {
    const user = userEvent.setup();
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: write }
    });
    function Harness() {
      const [value, setValue] = useState('generated');
      return (
        <CopyResultField
          label="Campaign"
          baseline="generated"
          value={value}
          onChange={setValue}
          editable
        />
      );
    }
    render(<Harness />);
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Copy Campaign' }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Campaign' }));
    await user.keyboard('{Enter}');
    const editor = screen.getByRole('textbox');
    expect(document.activeElement).toBe(editor);
    await user.clear(editor);
    await user.type(editor, 'keyboard value');
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Copy Campaign' }));
    await user.keyboard('{Enter}');
    await waitFor(() => expect(write).toHaveBeenCalledWith('keyboard value'));
  });
  it('has its focus back after a save that turned it off, and takes none from elsewhere', () => {
    const field = (disabled: boolean) => (
      <>
        <CopyResultField label="Campaign" baseline="a" value="a" editable disabled={disabled} />
        <button type="button">elsewhere</button>
      </>
    );
    const view = render(field(false));
    const copy = screen.getByRole('button', { name: 'Copy Campaign' });
    const elsewhere = () => screen.getByRole('button', { name: 'elsewhere' });
    // jsdom leaves the focus on a control turned off; a browser drops it to the page.
    const save = (during: () => void) => {
      copy.focus();
      expect(document.activeElement).toBe(copy);
      view.rerender(field(true));
      elsewhere().focus();
      elsewhere().blur();
      expect(document.activeElement).toBe(document.body);
      during();
      view.rerender(field(false));
    };
    save(() => {});
    expect(document.activeElement).toBe(copy);
    save(() => elsewhere().focus());
    expect(document.activeElement).toBe(elsewhere());
  });
  it('has its focus back when the browser drops it while the control is being turned off', () => {
    const field = (disabled: boolean) => (
      <CopyResultField label="Campaign" baseline="a" value="a" editable disabled={disabled} />
    );
    const view = render(field(false));
    // Chromium blurs a control inside the write of its `disabled`, before any effect of the commit.
    const write = Element.prototype.setAttribute;
    const chromium = vi.spyOn(Element.prototype, 'setAttribute').mockImplementation(function (
      this: Element,
      name: string,
      value: string
    ) {
      write.call(this, name, value);
      if (name === 'disabled' && this === document.activeElement) (this as HTMLElement).blur();
    });
    try {
      for (const name of ['Copy Campaign', 'Edit Campaign']) {
        const control = screen.getByRole('button', { name });
        control.focus();
        // Another window came in front: a blur, and the control is still the active one.
        fireEvent.blur(control);
        view.rerender(field(true));
        expect(document.activeElement).toBe(document.body);
        view.rerender(field(false));
        expect(document.activeElement).toBe(control);
      }
      // Left by the person before the save: the page keeps the focus.
      (document.activeElement as HTMLElement).blur();
      view.rerender(field(true));
      view.rerender(field(false));
      expect(document.activeElement).toBe(document.body);
    } finally {
      chromium.mockRestore();
    }
  });
  it('copies the current manual value and keeps the override badge after copy', async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: write }
    });
    function Harness() {
      const [value, setValue] = useState('generated');
      return (
        <CopyResultField
          label="Campaign"
          baseline="generated"
          value={value}
          onChange={setValue}
          editable
        />
      );
    }
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit Campaign' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'manual' } });
    expect(write).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy Campaign' }));
    await waitFor(() => expect(write).toHaveBeenCalledWith('manual'));
    expect(screen.getByText('Changed manually')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Restore generated' }));
    // The line folds away: out of reach at once, with the focus back on the value.
    expect(screen.queryByRole('button', { name: 'Restore generated' })).toBeNull();
    expect(screen.getByText('Changed manually').closest('[inert]')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Copy Campaign' }));
  });
  it('gives the focus back to the value when an invalid one is restored', () => {
    function Harness() {
      const [value, setValue] = useState('');
      return (
        <CopyResultField
          editable
          label="URL"
          baseline="generated"
          value={value}
          onChange={setValue}
        />
      );
    }
    render(<Harness />);
    expect(screen.getByRole('button', { name: 'Copy URL' }).hasAttribute('disabled')).toBe(true);
    // The reason stands next to the value, before the line that offers the way back.
    expect(
      screen
        .getByRole('alert')
        .compareDocumentPosition(screen.getByRole('button', { name: 'Restore generated' })) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Restore generated' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Copy URL' }));
  });
  it('lays only the pencil over a campaign name, and says it was changed on a line below', async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: write }
    });
    render(
      <CopyResultField
        editable
        campaignOrdinal="01"
        campaignBudget="$10"
        label="Campaign"
        baseline="generated"
        value="manual"
      />
    );
    const copyButton = screen.getByRole('button', { name: 'Copy Campaign' });
    const row = copyButton.closest('.launch-result-row')!;
    const over = row.firstElementChild!;
    // The copy button keeps room for one pencil: words here are drawn over its icon.
    expect(over.textContent).toBe('');
    expect([...over.querySelectorAll('button')]).toEqual([
      screen.getByRole('button', { name: 'Edit Campaign' })
    ]);
    const line = screen.getByRole('button', { name: 'Restore generated' }).closest('.ui-collapse')!;
    expect(line.textContent).toContain('Changed manually');
    expect(line.parentElement).toBe(row);
    expect(
      copyButton.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    fireEvent.click(copyButton);
    await waitFor(() => expect(write).toHaveBeenCalledWith('manual'));
  });
  it('does not claim copy success when clipboard is denied', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) }
    });
    render(<CopyResultField label="URL" baseline="text" value="text" />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy URL' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        'Could not copy. Select the text to copy it manually.'
      )
    );
    expect(screen.queryByText('Copied')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'URL' })).toBeTruthy();
  });
  it('shows real clipboard success even when outcome telemetry rejects the signal', async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: write }
    });
    render(
      <CopyResultField
        label="URL"
        baseline="https://example.invalid"
        value="https://example.invalid"
        onCopyOutcome={() => {
          throw new DOMException('quota', 'QuotaExceededError');
        }}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Copy URL' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Copied'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(write).toHaveBeenCalledWith('https://example.invalid');
  });
  it('lets a user select result text without copying it', () => {
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: write }
    });
    render(<CopyResultField label="URL" baseline="long exact result" value="long exact result" />);
    const button = screen.getByRole('button', { name: 'Copy URL' });
    const text = button.querySelector('.ui-button-label')?.firstChild;
    if (!text) throw new Error('copy value text missing');
    const range = document.createRange();
    range.selectNodeContents(text);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    fireEvent.click(button, { detail: 1 });
    expect(write).not.toHaveBeenCalled();
    fireEvent.click(button, { detail: 0 });
    expect(write).toHaveBeenCalledWith('long exact result');
    window.getSelection()?.removeAllRanges();
  });
  it('preserves selection order and allows keyboard-operable reorder buttons', () => {
    const change = vi.fn();
    render(
      <SubBuilder
        slot="sub2"
        selected={['creative', 'buyer']}
        onChange={change}
        preview="v5-patrik"
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'SUB2' }));
    const orderedAttributes = document.querySelector('.launch-sub-order-list');
    expect(orderedAttributes?.children).toHaveLength(2);
    for (const item of Array.from(orderedAttributes?.children ?? [])) {
      expect(item.querySelector('.launch-sub-order-label')).toBeTruthy();
      expect(
        item.querySelector('.launch-sub-order-actions')?.querySelectorAll('button')
      ).toHaveLength(2);
    }
    fireEvent.click(screen.getByRole('button', { name: 'Move Buyer earlier' }));
    expect(change).toHaveBeenCalledWith(['buyer', 'creative']);
    expect(screen.getByText('v5-patrik')).toBeTruthy();
  });
  it('does not present an unresolved initial SUB preview as an error before input', () => {
    const change = vi.fn();
    const view = render(
      <SubBuilder slot="sub1" selected={['buyer']} onChange={change} preview={null} />
    );
    expect(screen.queryByText('Required')).toBeNull();
    view.rerender(
      <SubBuilder slot="sub1" selected={['buyer']} onChange={change} preview={null} submitted />
    );
    expect(screen.getByText('Required')).toBeTruthy();
  });
});

it('keeps unsaved overrides attached to the observed version when another member publishes a result', async () => {
  const { renderHook, act } = await import('@testing-library/react');
  const { useLaunchOverrides } = await import('../apps/web/src/team/launches/useLaunchOverrides');
  const { launchConfig, launchSources } = await import('./fixtures/launches');
  const { launchPreview } = await import('../packages/shared/src/team/launches');
  const config = launchConfig();
  const preview = launchPreview(config, launchSources);
  if (!preview.ok) throw new Error('fixture');
  const revision = {
    id: 'revision-1',
    revisionNo: 1,
    kind: 'generated' as const,
    config,
    sources: launchSources,
    baselineRevisionId: null,
    baseline: preview.value,
    overrides: {},
    catalog: null,
    createdAt: '2026-10-12T12:00:00Z'
  };
  const detail = {
    id: 'launch',
    version: '3',
    draft: config,
    expectedSourceSnapshot: null,
    assigneeId: null,
    workStatus: 'todo' as const,
    activeRevision: revision,
    generation: null
  };
  const hook = renderHook(({ current }) => useLaunchOverrides(current), {
    initialProps: { current: detail }
  });
  act(() => hook.result.current.setOverrides({ advertisingUrl: 'https://example.invalid/local' }));
  hook.rerender({
    current: {
      ...detail,
      version: '4',
      activeRevision: { ...revision, id: 'revision-2', revisionNo: 2 }
    }
  });
  expect(hook.result.current.revision?.id).toBe('revision-1');
  expect(hook.result.current.baseVersion).toBe('3');
  expect(hook.result.current.overrides.advertisingUrl).toBe('https://example.invalid/local');
});

it('does not copy invalid edits or report stale copy success', async () => {
  let resolveWrite: () => void = () => {};
  const write = vi.fn(
    () =>
      new Promise<void>(resolve => {
        resolveWrite = resolve;
      })
  );
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: write }
  });
  const view = render(
    <CopyResultField
      label="URL"
      baseline="https://example.invalid"
      value="https://example.invalid"
      validate={v => v.startsWith('https://')}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Copy URL' }));
  view.rerender(
    <CopyResultField
      label="URL"
      baseline="https://example.invalid"
      value="bad"
      validate={v => v.startsWith('https://')}
    />
  );
  const { act } = await import('@testing-library/react');
  await act(async () => resolveWrite());
  expect(screen.queryByText('Copied')).toBeNull();
  expect(screen.getByRole('button', { name: 'Copy URL' }).hasAttribute('disabled')).toBe(true);
  expect(write).toHaveBeenCalledTimes(1);
});

it('opens a Launch from its heading, padding and date while keeping selection and menu separate', async () => {
  const open = vi.fn(),
    select = vi.fn();
  const value: LaunchSummary = {
    id: 'clickable',
    version: '1',
    launchDate: '2026-10-16',
    createdAt: '2026-10-16T12:00:00Z',
    offer: 'Whole card',
    social: 'g1',
    creativeAlias: 'v5',
    method: 'other',
    workStatus: 'todo',
    assigneeId: null,
    budgets: [10],
    generationState: null
  };
  const view = render(
    <LaunchCard value={value} onOpen={open} onSelectedChange={select} onCopyLink={vi.fn()} />
  );
  fireEvent.click(screen.getByText('Whole card'));
  fireEvent.click(view.container.querySelector('[data-launch-id]')!);
  fireEvent.click(view.container.querySelector('time')!);
  expect(open).toHaveBeenCalledTimes(3);
  fireEvent.click(screen.getByRole('checkbox'));
  expect(select).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Launch actions' }));
  expect(open).toHaveBeenCalledTimes(3);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Copy link to launch' }));
  expect(open).toHaveBeenCalledTimes(3);
  const user = userEvent.setup();
  const button = screen.getByRole('button', { name: 'Whole card' });
  button.focus();
  await user.keyboard('{Enter}');
  expect(open).toHaveBeenCalledTimes(4);
});

it('offers the catalog variable and explains its deferred version without a validation error', () => {
  const change = vi.fn();
  render(
    <SubBuilder slot="sub1" selected={['catalogName']} onChange={change} preview={null} submitted />
  );
  expect(screen.getByText('After generation')).toBeTruthy();
  expect(screen.queryByText('Required')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'SUB1' }));
  expect(
    screen
      .getAllByRole('button', { name: /Catalog name/ })
      .some(button => button.getAttribute('aria-pressed') === 'true')
  ).toBe(true);
});

it('keeps the chosen SUB values on one line inside their button, with the full list in the hint', () => {
  const sheet = document.createElement('style');
  sheet.textContent = readFileSync('apps/web/src/styles/components.css', 'utf8');
  document.head.append(sheet);
  try {
    const field = (selected: LaunchSubVariable[]) => (
      // The Launch window lets its other buttons wrap; this one has the height of one line.
      <div className="launch-detail">
        <SubBuilder slot="sub3" selected={selected} onChange={vi.fn()} preview={null} />
      </div>
    );
    const view = render(field(['catalogName', 'creative']));
    const button = screen.getByRole('button', { name: 'SUB3' });
    const label = button.querySelector('.ui-button-label')!;
    const style = getComputedStyle(label);
    expect(style.whiteSpace).toBe('nowrap');
    expect(style.overflow).toBe('hidden');
    expect(style.textOverflow).toBe('ellipsis');
    // An ellipsis is drawn by a block, never by a flex box.
    expect(style.display).toBe('block');
    expect(getComputedStyle(button).width).toBe('100%');
    expect(label.textContent).toBe('① Catalog name · ② Creative');
    // Not on the button: a disabled one takes no pointer, and a closed launch is read there.
    const hinted = button.closest('[title]')!;
    expect(hinted).not.toBe(button);
    expect(hinted.getAttribute('title')).toBe('① Catalog name · ② Creative');
    // The box is as wide as the column, or the words would widen it instead of being cut.
    expect(getComputedStyle(hinted).width).toBe('100%');

    view.rerender(field([]));
    expect(button.closest('[title]')).toBeNull();
  } finally {
    sheet.remove();
  }
});
