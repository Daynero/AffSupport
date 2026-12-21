import { useRef, useState } from 'react';
import { ChevronDown, Rocket, SlidersHorizontal, type LucideIcon } from 'lucide-react';
import type { TeamPermissions } from '@video-compressor/shared';
import { Button, DropdownMenu } from '../../components/ui/index';
import type { MenuItem } from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useI18n } from '../../i18n';
import { startLaunchWith, type LaunchSeedMode } from '../launches/launchSeed';
import { trackMaterialAction } from '../materials/materialActionAnalytics';
import type { SelectedMaterial } from './ExplorerSelection';

/**
 * What a selection can start a launch with (owner, 2026-12-04): the checked videos become the
 * creatives of a new launch, quick or full. Only one kind goes into a launch: the videos, or the
 * pictures when no video is checked. The rest of the selection is not taken, and the caller says
 * how many are.
 */
export function launchChoice(
  items: readonly SelectedMaterial[],
  permissions: TeamPermissions | null
) {
  const videos = items.filter(item => item.category === 'video');
  const taken = videos.length ? videos : items.filter(item => item.category === 'image');
  const teamId = taken[0]?.teamId;
  // The same rights the Launches page asks: a full launch is an edit, quick catalogs an upload.
  const modes: LaunchSeedMode[] = [
    ...(permissions?.upload ? (['quick'] as const) : []),
    ...(permissions?.edit ? (['full'] as const) : [])
  ];
  if (!teamId || modes.length === 0) return null;
  return {
    modes,
    taken,
    start: (mode: LaunchSeedMode) =>
      startLaunchWith(
        teamId,
        mode,
        videos.length ? 'video' : 'image',
        taken.map(item => ({ id: item.id, name: item.name }))
      )
  };
}

/** The names and glyphs of the two ways to launch: the same in the bar, the menus and the pane. */
export const LAUNCH_MODE_ROW: Record<
  LaunchSeedMode,
  { labelKey: 'materialActionLaunchQuick' | 'materialActionLaunchFull'; icon: LucideIcon }
> = {
  quick: { labelKey: 'materialActionLaunchQuick', icon: Rocket },
  full: { labelKey: 'materialActionLaunchFull', icon: SlidersHorizontal }
};

/**
 * «Запуск ▾» on one file's pane, in the task editor and in a launch's own place: the choice of
 * the two launches under one button. The selection bar draws the same choice from
 * `useSelectionActions`, so the words cannot part.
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
  const choice = launchChoice(items, permissions);
  if (!choice) return null;

  const menu: MenuItem[] = choice.modes.map(mode => {
    const { labelKey, icon: Icon } = LAUNCH_MODE_ROW[mode];
    return {
      id: mode,
      label: t(labelKey),
      icon: <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />,
      onSelect: () => {
        trackMaterialAction({
          action: mode === 'quick' ? 'launchQuick' : 'launchFull',
          surface: 'selection_bar',
          count: choice.taken.length,
          teamId: choice.taken[0]?.teamId
        });
        choice.start(mode);
      }
    };
  });
  const label = t('materialActionLaunch');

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
