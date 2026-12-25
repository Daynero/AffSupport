import type { TeamPermissions } from '@video-compressor/shared';

/**
 * Whether this person has the Studio in this space: it works on Soty storage and runs tools. The
 * one answer, for the Studio's own tab and for every door into it.
 */
export function studioAvailable(
  backend: 'drive' | 'r2' | undefined,
  permissions: Pick<TeamPermissions, 'process'> | null | undefined
): boolean {
  return backend === 'r2' && Boolean(permissions?.process);
}
