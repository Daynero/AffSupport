// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CopyVariantButton } from '../apps/web/src/translation/TextVariantViews';
import type { TextVariant, TextVariantsState } from '../apps/web/src/translation/useTextVariants';

const original = {
  kind: 'original',
  id: 'original',
  language: 'uk',
  status: 'ready',
  segments: ['Привіт']
} as unknown as TextVariant;

const show = (writeText: () => Promise<void>, onCopied = vi.fn()) => {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  return render(
    <CopyVariantButton
      state={{ original, translations: [] } as unknown as TextVariantsState}
      only={original}
      scope="personal"
      label="copy"
      ariaLabel="copy text"
      onCopied={onCopied}
    />
  );
};
const press = () =>
  act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'copy text' }));
  });
const word = () => screen.getByRole('button', { name: 'copy text' }).textContent;

describe('the word on the copy button', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('comes back a second and a half after the last copy', async () => {
    show(() => Promise.resolve());
    await press();
    expect(word()).not.toBe('copy');
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    await press();
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(word()).not.toBe('copy');
    await act(() => vi.advanceTimersByTimeAsync(600));
    expect(word()).toBe('copy');
  });

  it('leaves no timer behind when the button is taken away', async () => {
    const view = show(() => Promise.resolve());
    await press();
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('starts none when the button goes while the clipboard is still writing', async () => {
    let finish = () => {};
    const onCopied = vi.fn();
    const view = show(() => new Promise<void>(resolve => (finish = resolve)), onCopied);
    await press();
    view.unmount();
    await act(async () => finish());
    expect(onCopied).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});
