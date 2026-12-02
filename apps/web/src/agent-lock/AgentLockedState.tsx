import type { ReactNode } from 'react';
import type { SotyToolId } from '@video-compressor/shared';
import { useOptionalAgentStatus } from '../AgentContext';
import { agentKnown } from '../api/client';
import { SotyMark } from '../components/SotyLogo';
import { Button, EmptyState } from '../components/ui/index';
import { useI18n } from '../i18n';
import { agentActionKind } from '../lib/agent-mode';
import { canInstallAgentHere } from '../lib/platform';
import { useAgentLock } from './AgentLockProvider';

/**
 * The place where something Soty on a computer does would be, when Soty is not here (077).
 *
 * A tool's page, an archive's contents, a landing's picture: each used to find its own way
 * of being empty — a setup screen under a dialog, an install panel, a warning over disabled
 * controls, a spinner that never stopped, an error after trying. This is the one way. It
 * says what would be here and that Soty on a computer does it, and its button opens the
 * same explanation every locked control opens. It does not open anything by itself.
 */
export function AgentLockedState({
  title,
  description,
  subject,
  tool = 'teamWorkspace',
  secondary,
  size = 'md',
  titleAs,
  className
}: {
  title: ReactNode;
  description?: ReactNode;
  /** What the explanation names as the thing asked for. */
  subject?: string;
  /** Whose contract decides "update" rather than "install". */
  tool?: SotyToolId;
  /** What can still be done here without Soty — a download, a way back. */
  secondary?: ReactNode;
  size?: 'sm' | 'md' | 'lg';
  titleAs?: 'h2' | 'h3';
  className?: string;
}) {
  const { t } = useI18n();
  const lock = useAgentLock(tool);
  // A phone is told where the act lives and is not offered an installer it cannot run.
  const installable = canInstallAgentHere();
  // "Update" only for an app that answered and is too old. An app that is here and only
  // needs pairing, an unblocked link or an account check is opened, not updated.
  const agent = useOptionalAgentStatus();
  const update =
    lock.mode === 'action' &&
    agent !== null &&
    agentActionKind({
      connection: agent.settledConnection ?? agent.connection,
      availability:
        tool === 'teamWorkspace' ? agent.teamWorkspaceAvailability : agent.toolAvailability(tool)
    }) === 'update';
  const present = lock.mode === 'action' || lock.mode === 'lost' || agentKnown();
  return (
    <EmptyState
      size={size}
      titleAs={titleAs}
      className={className}
      icon={<SotyMark size={48} />}
      title={title}
      description={description}
      action={
        <>
          {installable && (
            <Button color="primary" onClick={() => lock.explain({ subject, tool })}>
              {t(update ? 'agentLockUpdate' : present ? 'openSoty' : 'agentLockInstall')}
            </Button>
          )}
          {secondary}
        </>
      }
    />
  );
}
