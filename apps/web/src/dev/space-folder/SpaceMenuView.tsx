import { useRef } from 'react';
import {
  ChevronDown,
  Compass,
  FolderOpen,
  HardDrive,
  History as HistoryIcon,
  Keyboard,
  RefreshCw,
  Settings,
  Sparkles,
  Trash2
} from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Badge, Button, DropdownMenu, IconButton, type MenuEntry } from '../../components/ui/index';
import { useLingering } from './motion';
import { countFiles } from './words';

const icon = (Icon: typeof Settings) => (
  <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
);
const nothing = () => undefined;

/** How many files are stuck: it grows in where it stands, and moves nothing around it. */
function Count({ value }: { value: number }) {
  const { shown, leaving } = useLingering(value || null);
  return shown === null ? null : (
    <span className="sf-count" data-leaving={leaving} aria-hidden="true">
      <Badge color="error" variant="solid" size="xs">
        {shown}
      </Badge>
    </span>
  );
}

/**
 * The space's header with its menu, as the workspace draws them, plus the folder. The rows of
 * the folder are absent, not dimmed, for a reader who has no right to it.
 */
export function SpaceMenuView({
  space,
  owner,
  open,
  onOpen,
  onClose,
  folder
}: {
  space: string;
  owner: boolean;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  /**
   * Absent without the right. `onStatus` is there once the folder is switched on; `stuck` counts
   * the files that did not go up.
   */
  folder?: { onOpen: () => void; onStatus?: () => void; stuck: number };
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const stuck = folder?.stuck ?? 0;
  const said = stuck ? `, не надіслано ${countFiles(stuck)}` : '';
  const items: MenuEntry[] = [
    {
      id: 'settings',
      label: 'Налаштування простору',
      icon: icon(Settings),
      onSelect: nothing
    },
    ...(folder
      ? [
          {
            id: 'folder',
            label: 'Відкрити як папку',
            icon: icon(FolderOpen),
            onSelect: folder.onOpen
          } satisfies MenuEntry
        ]
      : []),
    ...(folder?.onStatus
      ? [
          {
            id: 'folder-status',
            label: 'Папка на цьому комп’ютері',
            ariaLabel: `Папка на цьому комп’ютері${said}`,
            icon: icon(HardDrive),
            trailing: stuck ? <Count value={stuck} /> : undefined,
            onSelect: folder.onStatus
          } satisfies MenuEntry
        ]
      : []),
    'separator',
    { id: 'updater', label: 'Каталоги', icon: icon(RefreshCw), onSelect: nothing },
    { id: 'process', label: 'Обробити весь простір…', icon: icon(Sparkles), onSelect: nothing },
    'separator',
    ...(owner
      ? [
          {
            id: 'history',
            label: 'Історія простору',
            icon: icon(HistoryIcon),
            onSelect: nothing
          } satisfies MenuEntry
        ]
      : []),
    { id: 'trash', label: 'Кошик', icon: icon(Trash2), onSelect: nothing },
    'separator',
    {
      id: 'shortcuts',
      label: 'Показати гарячі клавіші',
      icon: icon(Keyboard),
      shortcut: '⌘/',
      onSelect: nothing
    }
  ];
  return (
    <header className="team-space-shell-header">
      <div className="team-space-shell-identity">
        <h1>{space}</h1>
        <IconButton size="sm" label="Налаштування простору" onClick={nothing}>
          {icon(Settings)}
        </IconButton>
      </div>
      <div className="team-space-shell-utilities">
        <Button
          size="sm"
          variant="outline"
          color="neutral"
          className="team-space-shell-pill"
          leading={icon(Compass)}
        >
          Перейти до…
        </Button>
        <span className="sf-counted">
          <Button
            ref={trigger}
            size="sm"
            variant="outline"
            color="neutral"
            className="team-space-shell-pill"
            aria-label={`Простір${said}`}
            aria-haspopup="menu"
            aria-expanded={open}
            trailing={<ChevronDown size={14} strokeWidth={ICON_STROKE} />}
            onClick={open ? onClose : onOpen}
          >
            Простір
          </Button>
          <Count value={stuck} />
        </span>
        <DropdownMenu
          open={open}
          onClose={onClose}
          anchor={trigger}
          items={items}
          label="Меню простору"
          placement="bottom-end"
        />
      </div>
    </header>
  );
}
