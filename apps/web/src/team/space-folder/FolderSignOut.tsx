import { lazy, Suspense } from 'react';
import { SPACE_FOLDER_CAPABILITY } from '@video-compressor/shared';
import { useAgentStatus } from '../../AgentContext';

/** Asks before signing out when a space's folder on this Mac still has something to send. */
const SignOutGuard = lazy(() => import('./SignOutGuard').catch(() => ({ default: () => null })));

/** On the first screen, so nothing but the question whether the guard is wanted. */
export function FolderSignOut() {
  return useAgentStatus().capabilities.includes(SPACE_FOLDER_CAPABILITY) ? (
    <Suspense fallback={null}>
      <SignOutGuard />
    </Suspense>
  ) : null;
}
