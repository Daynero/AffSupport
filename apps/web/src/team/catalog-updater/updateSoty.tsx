import { spaceStorageAgentSupported } from '@video-compressor/shared';
import { useOptionalAgent } from '../../AgentContext.js';
import { isR2Space } from '../../api/space-storage.js';
import { InstallerDownload } from '../../components/InstallerDownload.js';
import { useI18n } from '../../i18n.js';

/*
 * A Soty too old for an R2 space's background work (06.12: 1.7.2 speaks the team workspace
 * contract 2; an R2 space's claims need 3, from 1.8.0). Setting background work up again cannot
 * help it, so every surface that offers «Налаштувати заново» offers the update instead.
 */

/** The connected Soty cannot do this space's background work until it is updated. */
export function useAgentTooOldForSpace(teamId: string, onR2 = isR2Space(teamId)): boolean {
  const agent = useOptionalAgent();
  return (
    onR2 &&
    agent?.connection === 'connected' &&
    !spaceStorageAgentSupported(agent.toolContracts ?? {})
  );
}

/** «Update Soty to 1.8.x so …», for a too-old agent. */
export function useUpdateSotyText(): string {
  const { t } = useI18n();
  const agent = useOptionalAgent();
  const manifest =
    agent?.releaseManifest?.status === 'ready' ? agent.releaseManifest.manifest : null;
  return manifest
    ? t('backgroundRecoveryUpdateTo', { version: manifest.version })
    : t('backgroundRecoveryUpdate');
}

/**
 * The update itself: this site's own installer, the version the text names.
 *
 * Not the app's own updater: a stable Soty reads the production channel, and on next that channel
 * has nothing newer than the 1.7.2 it already runs, so «View update» would say «up to date».
 */
export function UpdateSotyAction() {
  const { t } = useI18n();
  return <InstallerDownload intent="update">{t('downloadLatest')}</InstallerDownload>;
}
