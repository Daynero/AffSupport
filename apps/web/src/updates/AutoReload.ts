import { useEffect, useRef } from 'react';
import { useAgentStatus } from '../AgentContext';
import { watchForUpdates, type WebReloadOptions } from './webAutoReload';

/** Connections whose health answer named the build that is running now. */
const ANSWERING = new Set(['connected', 'agent_update_required', 'web_update_required']);

/** Renders nothing: tells the reload watcher which build of the local app is answering. */
export function AutoReload({ options }: { options?: WebReloadOptions }) {
  const { connection, agentBuildId, agentVersion } = useAgentStatus();
  const build = ANSWERING.has(connection) ? agentBuildId || agentVersion : null;
  const watcher = useRef<ReturnType<typeof watchForUpdates> | null>(null);
  useEffect(() => {
    const current = watchForUpdates(options);
    watcher.current = current;
    return current.stop;
  }, [options]);
  useEffect(() => {
    if (build) watcher.current?.agent(build);
  }, [build]);
  return null;
}
