import { leaveCopy } from '../../lib/auto-crossfade';

/** The ref of a strip at the manager's foot: put away, it fades where it stood. */
export const leavingStrip = (node: HTMLElement | null) =>
  node ? () => leaveCopy(node, 'is-leaving') : undefined;
