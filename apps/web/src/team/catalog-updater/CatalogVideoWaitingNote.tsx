import { useOptionalAgent } from '../../AgentContext';
import { useI18n } from '../../i18n';
import { UpdateSotyAction, useAgentTooOldForSpace, useUpdateSotyText } from './updateSoty.js';

/**
 * A video the server handed to this computer that has not been started yet. There is nothing to
 * press: Soty takes it by itself. The person only needs to open it, or update a too old one.
 */
export function CatalogVideoWaitingNote({ teamId }: { teamId: string }) {
  const { t } = useI18n();
  const agent = useOptionalAgent();
  const tooOld = useAgentTooOldForSpace(teamId);
  const updateText = useUpdateSotyText();
  return (
    <span className="catalog-background-stalled" role="status">
      {agent?.connection !== 'connected' ? (
        t('catalogVideoCreationWaitingAgent')
      ) : tooOld ? (
        <>
          {updateText} <UpdateSotyAction />
        </>
      ) : (
        t('catalogRunPreparingVideo')
      )}
    </span>
  );
}
