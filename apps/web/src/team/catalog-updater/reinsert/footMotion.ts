import { leaveCopy } from '../../../lib/auto-crossfade';

/** The foot of another state comes in where the old one goes out: a ref of the foot. */
export const footLeaves = (node: HTMLElement | null) => () => leaveCopy(node, 'is-leaving');
