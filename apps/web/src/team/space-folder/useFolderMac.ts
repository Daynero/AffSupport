import { useOptionalAgentStatus } from '../../AgentContext';
import {
  canInstallAgentHere,
  currentBrowserPlatform,
  platformFromAgentCapabilities
} from '../../lib/platform';

/** This computer is a Mac: only there a space can be a folder. The program knows it better than the browser. */
export function useFolderMac(): boolean {
  const capabilities = useOptionalAgentStatus()?.capabilities;
  return (
    (platformFromAgentCapabilities(capabilities) ?? currentBrowserPlatform()) === 'macos' &&
    canInstallAgentHere()
  );
}
