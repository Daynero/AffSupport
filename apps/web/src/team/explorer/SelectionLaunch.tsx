import { useRef, useState } from 'react';
import { ChevronDown, Rocket } from 'lucide-react';
import type { TeamPermissions } from '@video-compressor/shared';
import { Button, DropdownMenu } from '../../components/ui/index';
import type { MenuItem } from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useI18n } from '../../i18n';
import { navigateTo } from '../../lib/navigation';
import { buildTeamRoute, emptyTeamRouteQuery } from '../routes';
import { stashLaunchSeed, type LaunchSeedMode } from '../launches/launchSeed';
import type { SelectedMaterial } from './ExplorerSelection';

/**
 * «Створити запуск» on the selection (owner, 2026-12-04): the checked videos become the
 * creatives of a new launch, quick or full, opened on the Launches page the way that page
 * opens one. Only one kind goes into a launch: the videos, or the pictures when no video is
 * checked. The rest of the selection is not taken, and the label counts what is.
 */
export function SelectionLaunch({
  items,
  permissions
}: {
  items: readonly SelectedMaterial[];
  permissions: TeamPermissions | null;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const videos = items.filter(item => item.category === 'video');
  const taken = videos.length ? videos : items.filter(item => item.category === 'image');
  const teamId = taken[0]?.teamId;
  // The same rights the Launches page asks: a full launch is an edit, quick catalogs an upload.
  const modes: LaunchSeedMode[] = [
    ...(permissions?.upload ? (['quick'] as const) : []),
    ...(permissions?.edit ? (['full'] as const) : [])
  ];
  if (!teamId || modes.length === 0) return null;

  const start = (mode: LaunchSeedMode) => {
    const key = stashLaunchSeed(teamId, {
      mode,
      kind: videos.length ? 'video' : 'image',
      materials: taken.map(item => ({ id: item.id, name: item.name }))
    });
    navigateTo(
      buildTeamRoute({
        spaceId: teamId,
        section: 'launches',
        query: {
          ...emptyTeamRouteQuery(),
          ...(mode === 'full' ? { launchId: 'new', launchTab: 'settings' as const } : {}),
          launchSeed: key
        }
      })
    );
  };
  const menu: MenuItem[] = modes.map(mode => ({
    id: mode,
    label: t(mode === 'quick' ? 'teamExplorerLaunchQuick' : 'teamExplorerLaunchFull'),
    onSelect: () => start(mode)
  }));
  const label =
    taken.length < items.length
      ? t('teamExplorerCreateLaunchMany', { count: taken.length })
      : t('teamExplorerCreateLaunch');

  return (
    <>
      <Button
        ref={trigger}
        size="sm"
        variant="ghost"
        color="neutral"
        className="team-explorer-selection-act"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        leading={<Rocket size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
        onClick={() => setOpen(value => !value)}
      >
        <span className="team-explorer-selection-act-label ui-selection-act-label">{label}</span>
        <ChevronDown size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </Button>
      <DropdownMenu
        open={open}
        onClose={() => setOpen(false)}
        anchor={trigger}
        label={label}
        items={menu}
      />
    </>
  );
}
