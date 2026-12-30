/**
 * What stands where a step needs the Soty app and it is not there: why, and the way out. The
 * recipe's foot shows it when the video has to be listened to, the export window when a video is
 * to be made; everything else in the editor works without the app. `text`: what the older app
 * cannot do, when it is not the inserts.
 */

import { useAgentStatus } from '../AgentContext';
import { InstallerDownload } from '../components/InstallerDownload';
import { ReconnectAction } from '../components/ReconnectAction';
import { Button } from '../components/ui/index';
import { useI18n } from '../i18n';
import { openNativeAppUpdate } from '../updates/openNativeAppUpdate';

export function AgentNote({ text }: { text?: string }) {
  const { t } = useI18n();
  const { connection, capabilities } = useAgentStatus();
  // Connected and still not enough: the app is older than the tool.
  const old = connection === 'connected' || connection === 'agent_update_required';
  // Only an app that updates itself has a window to open; the others are given the installer.
  const native = capabilities.includes('native-app-updates-v1');
  return (
    <div className="montage-foot-note">
      <span className="montage-muted">
        {old ? (text ?? t('insertsAgentUpdate')) : t('insertsAgentNeeded')}
      </span>
      {old && !native ? (
        <InstallerDownload intent="update">{t('agentLockUpdate')}</InstallerDownload>
      ) : old ? (
        <Button size="sm" color="primary" onClick={openNativeAppUpdate}>
          {t('agentLockUpdate')}
        </Button>
      ) : (
        <ReconnectAction surface="home" size="sm" />
      )}
    </div>
  );
}
