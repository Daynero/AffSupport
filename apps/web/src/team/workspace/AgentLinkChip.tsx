import { useOptionalAgent } from '../../AgentContext';
import { useAgentLock } from '../../agent-lock/AgentLockProvider';
import { agentLocalUrl } from '../../api/client';
import { ReconnectAction } from '../../components/ReconnectAction';
import { useI18n } from '../../i18n';
import { agentActionKind } from '../../lib/agent-mode';
import { WorkspaceChip } from './WorkspaceChip';

/**
 * The space's chip for the local app (032, FR-010/FR-013; 077).
 *
 * The workspace had no word for the agent at all: a dropped link showed up only
 * as greyed-out actions, each with its own guess at why (research W11). One chip
 * says which of the reasons it is, and carries the action that fits — reconnect
 * for a lost link, the update for an old agent, the Agent's own copy of the page
 * for a browser that blocks loopback. Nothing while the link is fine, and
 * nothing while the first check is still running: a chip that flashes
 * "connect Soty" on every page load is noise.
 *
 * A space opened with no Soty at all is not one of the reasons (077). It is a way of
 * working — everything the server and the browser do is there — and the site's bar says
 * so once, on every page; a second chip here said the same words sixty pixels lower. The
 * chip also stands on the last answer an attempt gave: it used to leave and come back on
 * every reconnect, with the space announcing "all good" in between.
 */
export function AgentLinkChip() {
  const { t } = useI18n();
  const agent = useOptionalAgent();
  const { mode } = useAgentLock();
  if (!agent) return null;
  // `none` is said once, by the badge in the site's bar; the space has nothing to add to it.
  if (mode === 'pending' || mode === 'ready' || mode === 'none') return null;
  const attempting = agent.connection === 'checking' || agent.connection === 'connecting';
  if (mode === 'lost') {
    return (
      <span className="team-agent-link">
        <WorkspaceChip
          tone="warn"
          busy={attempting}
          label={t('agentDisconnected')}
          className="team-agent-link-chip"
        >
          {t('agentDisconnected')}
        </WorkspaceChip>
        <ReconnectAction surface="team_shell" size="xs" />
      </span>
    );
  }
  const kind = agentActionKind({
    connection: agent.settledConnection ?? agent.connection,
    availability: agent.teamWorkspaceAvailability
  });
  if (kind === 'update') {
    return (
      <WorkspaceChip tone="warn" label={t('localAppUpdateTitle')} className="team-agent-link-chip">
        {t('localAppUpdateTitle')}
      </WorkspaceChip>
    );
  }
  if (kind === 'blocked') {
    return (
      <WorkspaceChip
        tone="warn"
        label={t('linkOpenInSoty')}
        href={agentLocalUrl()}
        className="team-agent-link-chip"
      >
        {t('linkBrowserBlocked')}
      </WorkspaceChip>
    );
  }
  if (kind === 'account') {
    return (
      <WorkspaceChip tone="warn" label={t('entitlementBlocked')} className="team-agent-link-chip">
        {t('entitlementBlocked')}
      </WorkspaceChip>
    );
  }
  return (
    <span className="team-agent-link">
      <WorkspaceChip
        tone="warn"
        busy={attempting}
        label={t('linkConnectSoty')}
        className="team-agent-link-chip"
      >
        {t('linkConnectSoty')}
      </WorkspaceChip>
      <ReconnectAction surface="team_shell" size="xs" />
    </span>
  );
}
