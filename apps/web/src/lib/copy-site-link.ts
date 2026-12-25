import { configuredSiteUrl } from './config';

/**
 * Copies the site's address, so a person on a phone can open it on a computer (093, W2).
 * Resolves to whether the clipboard took it.
 */
export async function copySiteLink(): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(configuredSiteUrl());
    return true;
  } catch {
    return false;
  }
}
