import { lazy, Suspense } from 'react';
import { SPACE_FOLDER_CAPABILITY } from '@video-compressor/shared';
import { useAgentStatus } from '../../AgentContext';
import { FOLDER_COMPUTER } from '../../auth/sign-out-gate';

/** Asks before signing out when a space's folder on this Mac still has something to send. */
const SignOutGuard = lazy(() => import('./SignOutGuard').catch(() => ({ default: () => null })));

/** On the first screen, so nothing but the question whether the guard is wanted. */
export function FolderSignOut() {
  const { capabilities } = useAgentStatus();
  // A folder lives without the page: with the program out of reach the server has to end it.
  return capabilities.includes(SPACE_FOLDER_CAPABILITY) || localStorage.getItem(FOLDER_COMPUTER) ? (
    <Suspense fallback={null}>
      <SignOutGuard />
    </Suspense>
  ) : null;
}
