import { compareProductVersions } from '@video-compressor/shared';

/**
 * The first Windows build whose own update installs over a running Soty. Installers up to
 * 1.8.1 stop with «Setup was unable to automatically close all applications» while node.exe
 * still runs from the install folder (fixed 08.12; the fix reaches a computer only with the
 * next installer it runs), and about seven Windows computers stayed on 1.7.2–1.8.2 since.
 */
export const WINDOWS_SELF_UPDATING_VERSION = '1.8.5';

/** A Windows Soty that cannot update itself and needs the person to quit it first. */
export function windowsNeedsManualUpdate(
  platform: string | null | undefined,
  version: string | null | undefined
): boolean {
  return (
    platform === 'windows' &&
    Boolean(version) &&
    compareProductVersions(version!, WINDOWS_SELF_UPDATING_VERSION) === -1
  );
}
