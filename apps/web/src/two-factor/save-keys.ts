/** The saved keys as a plain file: a link on every line, which the home page and other apps take. */

import type { TwoFactorEntry } from '../api/two-factor';

export function keysAsText(entries: readonly Pick<TwoFactorEntry, 'name' | 'seed'>[]): string {
  return entries
    .map(({ name, seed }) => {
      // Letters of any alphabet stay as they are: the file is read by people too.
      const label = name.trim().replace(/[^\p{L}\p{N}._-]+/gu, encodeURIComponent);
      return `otpauth://totp/${label}?secret=${seed}\n`;
    })
    .join('');
}

/** Made in the browser and handed to the browser: the keys go nowhere else. */
export function saveKeysAsFile(entries: readonly TwoFactorEntry[]): void {
  const url = URL.createObjectURL(new Blob([keysAsText(entries)], { type: 'text/plain' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'soty-2fa.txt';
  link.click();
  // The browser needs the address a moment longer than the press lasts.
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
