// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const track = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/analytics/service.js', () => ({
  analytics: { track, setLocale: vi.fn() }
}));
const readQrFrom = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/two-factor/read-qr.js', () => ({ readQrFrom }));

import { QuickCodeStrip } from '../apps/web/src/two-factor/QuickCodeStrip';
import { translate, type TranslationKey } from '../apps/web/src/i18n';
import { generateTotp } from '../packages/shared/src/totp.js';

const KEY = 'JBSWY3DPEHPK3PXP';
/** Five seconds into a step. */
const AT = 1_790_000_015_000 - (1_790_000_015_000 % 30_000) + 5_000;

const en = (key: TranslationKey, values?: Record<string, string>) => translate('en', key, values);
const grouped = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;
const field = () => screen.getByRole<HTMLInputElement>('textbox', { name: en('quickCodeField') });
const plate = (code: string) =>
  screen.getByRole('button', { name: en('quickCodeCopy', { code: grouped(code) }) });
const give = (value: string) => fireEvent.change(field(), { target: { value } });
/** What a screen reader has been told: the line has one region, and the plate its own. */
const told = () => screen.getAllByRole('status').map(region => region.textContent);
const note = () => document.querySelector('.home-code-note')!;
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));

let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('language', 'en');
  vi.useFakeTimers();
  vi.setSystemTime(AT);
  writeText = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('the 2FA line on the home page', () => {
  it('answers as the key goes in, and leaves the key in its field', () => {
    render(<QuickCodeStrip />);
    give('jbsw y3dp-ehpk 3pxp');
    expect(plate(generateTotp(KEY, AT))).toBeTruthy();
    expect(field().value).toBe('jbsw y3dp-ehpk 3pxp');
  });

  it('takes a key pasted over a whole one in its place, and joins the halves of one', () => {
    render(<QuickCodeStrip />);
    const paste = (text: string) =>
      fireEvent.paste(field(), { clipboardData: { files: [], getData: () => text } });
    give(KEY);
    // Not prevented means the browser inserts the text itself, beside what is there.
    expect(paste('GEZDGNBVGY3TQOJQ')).toBe(false);
    expect(field().value).toBe('GEZDGNBVGY3TQOJQ');
    give('JBSWY3');
    expect(paste('DPEHPK3PXP')).toBe(true);
  });

  it('warns that this computer’s clock is off, once there is a code to distrust', async () => {
    const fetchDate = vi.fn(async () => ({
      headers: new Headers({ date: new Date(Date.now() + 90_000).toUTCString() })
    }));
    vi.stubGlobal('fetch', fetchDate);
    try {
      render(<QuickCodeStrip />);
      expect(fetchDate).not.toHaveBeenCalled();
      give(KEY);
      await settle();
      expect(screen.getByText(/seconds off/u).textContent).toContain('90');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shows the code that is good now, and changes it by itself', () => {
    render(<QuickCodeStrip />);
    give(KEY);
    act(() => void vi.advanceTimersByTime(25_100));
    expect(plate(generateTotp(KEY, AT + 25_100))).toBeTruthy();
    expect(generateTotp(KEY, AT + 25_100)).not.toBe(generateTotp(KEY, AT));
  });

  it('keeps the period and the length the link names', () => {
    render(<QuickCodeStrip />);
    give(`otpauth://totp/A?secret=${KEY}&period=60&digits=8`);
    const code = generateTotp(KEY, AT, 8, 60);
    const name = en('quickCodeCopy', { code: `${code.slice(0, 4)} ${code.slice(4)}` });
    expect(screen.getByRole('button', { name })).toBeTruthy();
    expect(
      document
        .querySelector<HTMLElement>('.home-code-life')!
        .style.getPropertyValue('--home-code-period')
    ).toBe('60s');
  });

  it('copies within the press, says so, and goes back', async () => {
    render(<QuickCodeStrip />);
    give(KEY);
    const code = generateTotp(KEY, AT);
    fireEvent.click(plate(code));
    // Before anything is awaited: Safari refuses a write that comes later.
    expect(writeText).toHaveBeenCalledWith(code);
    // Green only once the browser has said yes.
    expect(plate(code).className).not.toContain('is-copied');
    await settle();
    expect(plate(code).className).toContain('is-copied');
    expect(told()).toContain(en('quickCodeCopied'));
    act(() => void vi.advanceTimersByTime(1_500));
    expect(plate(code).className).not.toContain('is-copied');
  });

  it('starts the effect again on every press', async () => {
    render(<QuickCodeStrip />);
    give(KEY);
    const code = generateTotp(KEY, AT);
    fireEvent.click(plate(code));
    await settle();
    const first = document.querySelector('.home-code-fill');
    act(() => void vi.advanceTimersByTime(1_000));
    fireEvent.click(plate(code));
    await settle();
    expect(document.querySelector('.home-code-fill')).not.toBe(first);
    act(() => void vi.advanceTimersByTime(1_000));
    expect(plate(code).className).toContain('is-copied');
  });

  it('never shows green for a copy the browser refused', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    render(<QuickCodeStrip />);
    give(KEY);
    const code = generateTotp(KEY, AT);
    fireEvent.click(plate(code));
    await settle();
    expect(plate(code).className).toContain('is-refused');
    expect(told()).toContain(en('quickCodeNotCopied'));
    expect(track).not.toHaveBeenCalled();
  });

  it('counts a key once, and never says what it was', async () => {
    render(<QuickCodeStrip />);
    give(KEY);
    const code = generateTotp(KEY, AT);
    fireEvent.click(plate(code));
    await settle();
    fireEvent.click(plate(code));
    await settle();
    expect(track).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(track.mock.calls)).not.toMatch(new RegExp(`${KEY}|${code}`, 'u'));
  });

  it('stores nothing', () => {
    render(<QuickCodeStrip />);
    give(KEY);
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(KEY);
    expect(location.href).not.toContain(KEY);
  });

  it('forgets the key on Escape, and after five minutes on its own', () => {
    render(<QuickCodeStrip />);
    give(KEY);
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(field().value).toBe('');
    give(KEY);
    act(() => void vi.advanceTimersByTime(4 * 60_000));
    expect(field().value).toBe(KEY);
    act(() => void vi.advanceTimersByTime(61_000));
    expect(field().value).toBe('');
  });

  it('says in a few words what is wrong, where the code would be', () => {
    render(<QuickCodeStrip />);
    for (const [value, key] of [
      ['nope!', 'quickCodeNotAKey'],
      ['123456', 'quickCodeIsACode'],
      ['JBSWY3DP', 'quickCodeTooShort'],
      ['https://example.com', 'quickCodeLinkWithoutKey'],
      ['otpauth-migration://offline?data=x', 'quickCodeManyAccounts']
    ] as const) {
      give(value);
      expect(told()).toEqual([en(key)]);
      expect(note().textContent).toBe(en(key));
      expect(note().className).toContain('is-error');
    }
  });

  it('does not scold a key that is still being typed', () => {
    render(<QuickCodeStrip />);
    fireEvent.input(field(), { target: { value: 'JBSW' }, inputType: 'insertText' });
    expect(note().className).not.toContain('is-error');
  });

  it('takes the key out of a pasted or dropped picture', async () => {
    vi.useRealTimers();
    readQrFrom.mockResolvedValue({ ok: true, text: `otpauth://totp/A?secret=${KEY}` });
    render(<QuickCodeStrip />);
    const picture = new File(['x'], 'qr.png', { type: 'image/png' });
    fireEvent.paste(field(), { clipboardData: { files: [picture] } });
    expect(await screen.findByRole('button', { name: /^Copy code/u })).toBeTruthy();
    readQrFrom.mockResolvedValue({ ok: false, reason: 'NO_QR' });
    // Beside the strip, not on it: the page takes the picture and nothing opens in place of Soty.
    expect(
      fireEvent.drop(document.body, { dataTransfer: { types: ['Files'], files: [picture] } })
    ).toBe(false);
    await vi.waitFor(() => expect(told()).toEqual([en('quickCodeNoQr')]));
  });
});
