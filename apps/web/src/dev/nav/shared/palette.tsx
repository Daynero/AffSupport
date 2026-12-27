import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import {
  BookOpen,
  Keyboard,
  LayoutGrid,
  ListChecks,
  Rocket,
  Settings,
  Upload,
  UserPlus
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import {
  COMPUTER_LABEL,
  GLOBAL_PLACES,
  ME,
  MY_SETTINGS_LABEL,
  SPACE_SETTINGS_LABEL,
  SPACE_UTILITIES,
  SPACES,
  settingsPages,
  useProtoNav,
  visibleTools
} from '../model';
import type { ProtoNav } from '../model';
import { Input, Modal } from '../../../components/ui';
import { ICON_SIZE, ICON_STROKE } from '../../../components/icons';
import { SpaceTile } from './identity';

interface Entry {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon?: LucideIcon;
  leading?: ReactNode;
  /** Shown only once something is typed. */
  deep?: boolean;
  run: () => void;
}

function buildEntries(nav: ProtoNav): Entry[] {
  const own = nav.space.name;
  const entries: Entry[] = [];
  if (nav.variant === 'c') {
    entries.push({
      id: 'hub',
      group: 'Розділи',
      label: 'Огляд простору',
      hint: own,
      icon: LayoutGrid,
      run: () => nav.go('hub')
    });
  }
  for (const tool of visibleTools(nav.more)) {
    entries.push({
      id: `tool-${tool.id}`,
      group: 'Розділи',
      label: tool.label,
      hint: own,
      icon: tool.icon,
      run: () => nav.go(tool.id)
    });
  }
  for (const item of SPACE_UTILITIES) {
    entries.push({
      id: `util-${item.id}`,
      group: 'Розділи',
      label: item.label,
      hint: own,
      icon: item.icon,
      run: () => nav.go(item.id)
    });
  }
  const actions: Array<[string, string, LucideIcon, () => void]> = [
    ['launch', 'Новий запуск', Rocket, () => nav.go('launches')],
    ['upload', 'Завантажити файли', Upload, () => nav.go('explorer')],
    ['task', 'Нове завдання', ListChecks, () => nav.go('tasks')],
    ['invite', 'Запросити учасника', UserPlus, () => nav.go('members')]
  ];
  for (const [id, label, icon, run] of actions) {
    entries.push({ id: `act-${id}`, group: 'Дії', label, hint: own, icon, run });
  }
  entries.push({
    id: 'door-space',
    group: 'Налаштування',
    label: SPACE_SETTINGS_LABEL,
    hint: own,
    leading: <SpaceTile space={nav.space} size="sm" />,
    run: () => nav.go('settings', 'space-general')
  });
  entries.push({
    id: 'door-me',
    group: 'Налаштування',
    label: MY_SETTINGS_LABEL,
    hint: ME.name,
    icon: Settings,
    run: () => nav.go('settings', 'me-profile')
  });
  for (const page of settingsPages('space')) {
    entries.push({
      id: `set-${page.id}`,
      group: SPACE_SETTINGS_LABEL,
      label: page.label,
      hint: own,
      icon: Settings,
      deep: true,
      run: () => nav.go('settings', page.id)
    });
  }
  for (const page of [...settingsPages('me'), ...settingsPages('computer')]) {
    entries.push({
      id: `set-${page.id}`,
      group: MY_SETTINGS_LABEL,
      label: page.label,
      hint: page.owner === 'computer' ? COMPUTER_LABEL : 'Мої',
      icon: Settings,
      deep: true,
      run: () => nav.go('settings', page.id)
    });
  }
  for (const space of SPACES) {
    entries.push({
      id: `space-${space.id}`,
      group: 'Простори',
      label: space.name,
      leading: <SpaceTile space={space} size="sm" />,
      run: () => nav.setSpace(space.id)
    });
  }
  const almanac = GLOBAL_PLACES.find(item => item.id === 'almanac');
  entries.push({
    id: 'help-almanac',
    group: 'Довідка',
    label: 'Атлас',
    icon: almanac?.icon ?? BookOpen,
    run: () => nav.go('almanac')
  });
  entries.push({
    id: 'help-keys',
    group: 'Довідка',
    label: 'Гарячі клавіші',
    hint: '⌘/',
    icon: Keyboard,
    run: () => {}
  });
  return entries;
}

function PaletteBody({ onClose }: { onClose: () => void }) {
  const nav = useProtoNav();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const entries = buildEntries(nav);
  const needle = query.trim().toLowerCase();
  // A settings page answers to its owner's name too: «нал» finds every page of «Налаштування простору».
  const shown = needle
    ? entries.filter(entry => `${entry.label} ${entry.group}`.toLowerCase().includes(needle))
    : entries.filter(entry => !entry.deep);
  const current = shown[Math.min(active, shown.length - 1)];

  useEffect(() => {
    const node = listRef.current?.querySelector('[aria-selected="true"]');
    if (node instanceof HTMLElement && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ block: 'nearest' });
    }
  }, [current?.id]);

  const choose = (entry: Entry) => {
    entry.run();
    onClose();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive(index => Math.min(index + 1, shown.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive(index => Math.max(index - 1, 0));
    } else if (event.key === 'Enter' && current) {
      event.preventDefault();
      choose(current);
    }
  };

  const groups: string[] = [];
  for (const entry of shown) if (!groups.includes(entry.group)) groups.push(entry.group);

  return (
    <div className="np-palette" onKeyDown={onKeyDown}>
      <h2 id="np-palette-title" className="np-sr">
        Пошук
      </h2>
      <Input
        id="np-palette-input"
        role="combobox"
        aria-expanded="true"
        aria-controls="np-palette-list"
        aria-activedescendant={current ? `np-opt-${current.id}` : undefined}
        aria-label="Пошук"
        placeholder="Пошук"
        value={query}
        onChange={event => {
          setQuery(event.target.value);
          setActive(0);
        }}
      />
      <div
        id="np-palette-list"
        ref={listRef}
        className="np-palette-list modal-search-results"
        role="listbox"
        aria-label="Результати"
      >
        {groups.map(group => (
          <div key={group} role="group" aria-label={group} className="np-group">
            <div className="np-group-label">{group}</div>
            {shown
              .filter(entry => entry.group === group)
              .map(entry => {
                const Icon = entry.icon;
                return (
                  <div
                    key={entry.id}
                    id={`np-opt-${entry.id}`}
                    role="option"
                    aria-selected={entry.id === current?.id}
                    className={`np-row${entry.id === current?.id ? ' is-active' : ''}`}
                    onMouseMove={() => setActive(shown.indexOf(entry))}
                    onClick={() => choose(entry)}
                  >
                    <span className="np-row-lead">
                      {entry.leading ??
                        (Icon && (
                          <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                        ))}
                    </span>
                    <span className="np-row-label">{entry.label}</span>
                    {entry.hint && <span className="np-row-hint">{entry.hint}</span>}
                  </div>
                );
              })}
          </div>
        ))}
      </div>
    </div>
  );
}

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      layout="search"
      size="md"
      labelledBy="np-palette-title"
      initialFocus="#np-palette-input"
    >
      <PaletteBody onClose={onClose} />
    </Modal>
  );
}

function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

/** ⌘K opens the palette; `G` then a letter goes to a tool. */
export function useProtoKeys({ onPalette }: { onPalette: () => void }): void {
  const nav = useProtoNav();
  const latest = useRef({ nav, onPalette });
  latest.current = { nav, onPalette };
  useEffect(() => {
    let armedAt = 0;
    const onKey = (event: globalThis.KeyboardEvent) => {
      const { nav: route, onPalette: openPalette } = latest.current;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        openPalette();
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey || typing(event.target)) return;
      const key = event.key.toLowerCase();
      if (armedAt && Date.now() - armedAt < 1500) {
        armedAt = 0;
        const tool = visibleTools(route.more).find(item => item.key?.toLowerCase() === key);
        if (tool) {
          event.preventDefault();
          route.go(tool.id);
        } else if (key === 'o' && route.variant === 'c') {
          event.preventDefault();
          route.go('hub');
        } else if (key === ',') {
          event.preventDefault();
          route.go('settings', 'space-general');
        }
        return;
      }
      if (key === 'g') armedAt = Date.now();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
