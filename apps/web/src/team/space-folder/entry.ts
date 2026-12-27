import type { SpaceFolderAccess } from './access';

/** What the program on this computer has said of the folder, as the menu needs it. */
export interface SpaceFolderHere {
  /** Its state has arrived; before that nothing is known, which is not «no folder». */
  known: boolean;
  /** This space is a folder of this person here. */
  here: boolean;
  /** How many files have not gone up and will not by themselves. */
  stuck: number;
}

export const NOTHING_HERE: SpaceFolderHere = { known: false, here: false, stuck: 0 };

/**
 * Whether the page may say a word about the folder. Only the server's answer opens it: until there
 * is one, or when there is none, nothing is shown. A plan that has run out hides the offer, but not
 * the folder that is already on this Mac.
 */
export function mayShowFolder(access: SpaceFolderAccess | null, here: boolean): boolean {
  return access === 'available' || (access === 'blocked' && here);
}

/**
 * What to do with `?spaceFolder=1` that cannot be answered with the window now.
 * `wait` — something is not known yet, or there was no answer, and nothing is said of it.
 */
export function folderAddress(input: {
  /** This computer could have the folder. */
  mac: boolean;
  access: SpaceFolderAccess | null;
  /** The program is there and knows folders; `null` while the page still looks for it. */
  serves: boolean | null;
  here: SpaceFolderHere;
}): 'open' | 'wait' | 'drop' | 'explain' {
  const { mac, access, serves, here } = input;
  // A browser may claim another system than the program on it later tells.
  if (!mac) return serves === null ? 'wait' : 'drop';
  if (access === null || serves === null) return 'wait';
  if (access === 'off' || access === 'no_right') return 'drop';
  if (!serves) return access === 'available' ? 'explain' : 'drop';
  if (access === 'blocked' && !here.here) return here.known ? 'drop' : 'wait';
  return 'open';
}
