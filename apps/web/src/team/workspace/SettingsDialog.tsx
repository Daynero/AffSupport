import { useCallback, useEffect, useId, useRef } from 'react';
import { analytics } from '../../analytics/service';
import { useI18n } from '../../i18n';
import { Modal } from '../../components/Modal';
import { SpaceSettings, type SpaceSettingsClient } from './SpaceSettings';
import type { TeamSettingsTab } from '../routes';
import type { StorageHealth } from '@video-compressor/shared';

/**
 * Space settings as a dialog over the explorer (011, FR-029): the same panels
 * as before, reached from the header rather than as a fourth destination. The
 * address carries `settings=1`, so a link to it still works and Back closes it.
 */
export function SettingsDialog({
  teamId,
  client,
  health,
  initialTab,
  nested = false,
  onTabChange,
  onOpenAccount,
  onClose
}: {
  teamId: string;
  client: SpaceSettingsClient;
  health?: StorageHealth | null;
  initialTab?: TeamSettingsTab | null;
  nested?: boolean;
  onTabChange?: (tab: TeamSettingsTab) => void;
  onOpenAccount?: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const titleId = useId();
  const closeGuard = useRef<() => boolean>(() => true);
  const registerGuard = useCallback((guard: () => boolean) => {
    closeGuard.current = guard;
  }, []);
  // 092: one per opening of the space's settings, whichever way it came (the «Простір» menu,
  // ⌘K, an address); a tab change is not an opening. «My settings» (/account) is `me`.
  useEffect(() => {
    try {
      analytics.track('settings_section_opened', { screen_identifier: 'space' });
    } catch {
      /* Telemetry never stops the dialog. */
    }
  }, []);
  return (
    <Modal
      labelledBy={titleId}
      nested={nested}
      size="xl"
      onClose={() => {
        if (closeGuard.current()) onClose();
      }}
      className="team-settings-dialog"
      knowledgePlace="settings"
    >
      <span id={titleId} className="visually-hidden">
        {t('teamSpaceSettings')}
      </span>
      <SpaceSettings
        teamId={teamId}
        client={client}
        health={health}
        initialTab={initialTab}
        onTabChange={onTabChange}
        onBeforeCloseChange={registerGuard}
        onBack={onClose}
        onOpenAccount={onOpenAccount}
      />
    </Modal>
  );
}
