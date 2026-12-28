import { HardDrive } from 'lucide-react';
import { useI18n } from '../../i18n';
import { navigateTo } from '../../lib/navigation';
import { useOptionalTeam } from '../TeamContext';
import { SettingsSection } from '../workspace/SettingsSection';
import { StorageMeterPanel } from './StorageMeterPanel';
import { storageItemRoute } from './storageItemRoute';

/**
 * «Пам'ять простору» in the settings: the same panel the space's state opens, for everybody in the
 * space. Whoever may not delete is offered no deletion.
 */
export function SpaceStorageSection({ teamId }: { teamId: string }) {
  const { t } = useI18n();
  const activeTeam = useOptionalTeam()?.activeTeam ?? null;
  return (
    <SettingsSection
      icon={HardDrive}
      titleId="team-space-storage-title"
      title={t('spaceStorageTitle')}
      className="space-storage-settings"
    >
      <StorageMeterPanel
        teamId={teamId}
        canDelete={Boolean(activeTeam?.permissions?.delete)}
        onOpenItem={item => navigateTo(storageItemRoute(teamId, item))}
      />
    </SettingsSection>
  );
}
