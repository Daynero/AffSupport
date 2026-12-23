/** The saved keys as a plain file: a name and a key on every line, which any editor or sheet opens. */

import type { TwoFactorEntry } from '../api/two-factor';

export function keysAsText(entries: readonly Pick<TwoFactorEntry, 'name' | 'seed'>[]): string {
  return entries.map(entry => `${entry.name.replace(/\s+/gu, ' ')}\t${entry.seed}\n`).join('');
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
