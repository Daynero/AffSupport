import type { SotyToolId } from '@video-compressor/shared';
import { useAgent } from '../AgentContext';
import { AgentLockedState } from '../agent-lock/AgentLockedState';
import { RECONNECT_SURFACES, type ReconnectSurface } from '../analytics/events';
import { agentKnown } from '../api/client';
import type { ConnectionState } from '../connection';
import { useI18n } from '../i18n';
import { usePageEntrance } from '../lib/navigation';
import { canInstallAgentHere } from '../lib/platform';
import type { WebTool } from '../lib/tool-registry';
import { ReconnectAction } from './ReconnectAction';

/**
 * A tool opened with no Soty on this computer (070, T039, FR-029; 077).
 *
 * The page used to be an empty `<main>` under the setup dialog, and closing
 * the dialog sent the person home — so the only answer to "why is this empty"
 * was a modal that, once dismissed, took the tool away. Now the page itself
 * says what the tool is and that Soty on this computer runs it, in the one
 * locked state the product has, on an opaque stage as the home and account
 * pages stand.
 *
 * Every tool the app runs stands here the same way (077). There were four: this
 * screen with the setup dialog opened over it on arrival, an install panel, a
 * warning above a page of disabled controls, and a spinner that never stopped.
 * And the dialog no longer opens by itself — it said under a scrim what the page
 * behind it was already saying. The button opens it, for the person who wants it.
 */
export function ToolSetupState({
  tool,
  connection
}: {
  tool: WebTool;
  connection: ConnectionState;
}) {
  const { t } = useI18n();
  const { toolAvailability } = useAgent();
  const entering = usePageEntrance();
  // The dialog's own rule (032 FR-013): "update" only for an app that answered
  // and is too old, never for a link that dropped.
  // Only a tool that runs in the local app reaches this screen: `ToolRoute`
  // returns a browser tool (2FA) before it asks about the app at all.
  const toolId = tool.id as SotyToolId;
  const needsUpdate =
    connection === 'agent_update_required' || toolAvailability(toolId) === 'too_old';
  const name = t(tool.labelKey);
  const surface = tool.analyticsId.replace(/-/gu, '_');
  const reconnectSurface = (RECONNECT_SURFACES as readonly string[]).includes(surface)
    ? (surface as ReconnectSurface)
    : 'home';
  const installable = canInstallAgentHere();

  return (
    <main className={`page-container tool-setup-page${entering ? ' page-enter' : ''}`}>
      <AgentLockedState
        size="md"
        titleAs="h2"
        className="tool-setup-state"
        tool={toolId}
        subject={name}
        title={name}
        description={
          <>
            {t(tool.captionKey)}{' '}
            {t(
              !installable
                ? 'toolRunsInSotyMobile'
                : needsUpdate
                  ? 'toolRunsInSotyUpdate'
                  : agentKnown()
                    ? 'toolRunsInSotyKnown'
                    : 'toolRunsInSoty'
            )}
          </>
        }
        secondary={
          installable && !needsUpdate && <ReconnectAction surface={reconnectSurface} size="md" />
        }
      />
    </main>
  );
}
