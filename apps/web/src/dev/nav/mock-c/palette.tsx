import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import {
  Clapperboard,
  FilePlay,
  Folder,
  IdCard,
  Keyboard,
  LayoutGrid,
  ListChecks,
  Package,
  Rocket,
  SearchX,
  Settings,
  Upload,
  UserPlus
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { EmptyState, Input, Modal } from '../../../components/ui';
import { ICON_SIZE, ICON_STROKE } from '../../../components/icons';
import {
  canManage,
  MY_SETTINGS_LABEL,
  settingsPages,
  SPACE_SETTINGS_LABEL,
  SPACE_UTILITIES,
  visibleTools
} from '../model';
import type { ProtoNav } from '../model';
import { SpaceTile } from '../shared/index';
import { enterSpace, NEW } from './nav';
import { spaceData, useMock } from './store';
import type { MockData } from './store';
import { fileSub, pickFiles, readFileSub } from './files';

interface Entry {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon?: LucideIcon;
  leading?: ReactNode;
  /** Shown only once something is typed. */
  deep?: boolean;
  /** Other words a person may look for it by. */
  words?: string;
  run: () => void;
}

const MOST_OF_A_KIND = 5;

function buildEntries(nav: ProtoNav, mock: MockData, onKeys: () => void): Entry[] {
  const data = spaceData(mock, nav.spaceId);
  const manage = canManage(nav.space);
  const entries: Entry[] = [
    {
      id: 'hub',
      group: 'Розділи',
      label: 'Огляд',
      icon: LayoutGrid,
      run: () => nav.go('hub')
    },
    ...visibleTools(nav.more).map(tool => ({
      id: `tool-${tool.id}`,
      group: 'Розділи',
      label: tool.label,
      hint: tool.key ? `G ${tool.key}` : undefined,
      icon: tool.icon,
      run: () => nav.go(tool.id)
    })),
    ...SPACE_UTILITIES.map(item => ({
      id: `util-${item.id}`,
      group: 'Розділи',
      label: item.label,
      icon: item.icon,
      run: () => nav.go(item.id)
    })),
    {
      id: 'act-launch',
      group: 'Дії',
      label: 'Новий запуск',
      icon: Rocket,
      run: () => nav.go('launches', NEW)
    },
    {
      id: 'act-upload',
      group: 'Дії',
      label: 'Завантажити файли',
      icon: Upload,
      run: () => {
        const folder = nav.place === 'explorer' ? readFileSub(nav.sub).folder : null;
        nav.go('explorer', folder);
        pickFiles(nav.spaceId, folder);
      }
    },
    {
      id: 'act-task',
      group: 'Дії',
      label: 'Нове завдання',
      icon: ListChecks,
      run: () => nav.go('tasks', NEW)
    },
    {
      id: 'act-catalog',
      group: 'Дії',
      label: 'Новий каталог',
      icon: Package,
      run: () => nav.go('catalogs', NEW)
    }
  ];
  if (manage) {
    entries.push({
      id: 'act-invite',
      group: 'Дії',
      label: 'Запросити учасника',
      icon: UserPlus,
      run: () => nav.go('members', NEW)
    });
  }
  const things: Array<[string, LucideIcon, ReadonlyArray<[string, string, () => void]>]> = [
    ['Папки', Folder, data.folders.map(name => [name, name, () => nav.go('explorer', name)])],
    [
      'Файли',
      FilePlay,
      data.files.map(file => [file.id, file.name, () => nav.go('explorer', fileSub(file))])
    ],
    ['Завдання', ListChecks, data.tasks.map(t => [t.id, t.title, () => nav.go('tasks', t.id)])],
    ['Запуски', Rocket, data.launches.map(l => [l.id, l.name, () => nav.go('launches', l.id)])],
    ['Каталоги', Package, data.catalogs.map(c => [c.id, c.name, () => nav.go('catalogs', c.id)])],
    ['Монтажі', Clapperboard, data.montages.map(m => [m.id, m.name, () => nav.go('studio', m.id)])],
    [
      'Акаунти',
      IdCard,
      data.accounts.map(a => [a.id, `${a.name} · ${a.id}`, () => nav.go('accounts', a.id)])
    ]
  ];
  for (const [group, icon, items] of things) {
    for (const [id, label, run] of items) {
      entries.push({ id: `${group}-${id}`, group, label, icon, deep: true, run });
    }
  }
  entries.push(
    {
      id: 'door-space',
      group: 'Налаштування',
      label: SPACE_SETTINGS_LABEL,
      leading: <SpaceTile space={nav.space} size="sm" />,
      run: () => nav.go('settings', 'space-general')
    },
    {
      id: 'door-me',
      group: 'Налаштування',
      label: MY_SETTINGS_LABEL,
      icon: Settings,
      run: () => nav.go('settings', 'me-profile')
    }
  );
  for (const owner of ['space', 'me', 'computer'] as const) {
    for (const page of settingsPages(owner)) {
      entries.push({
        id: `set-${page.id}`,
        group: owner === 'space' ? SPACE_SETTINGS_LABEL : MY_SETTINGS_LABEL,
        label: page.label,
        icon: Settings,
        deep: true,
        words: page.id === 'me-habits' ? 'старт стартовий екран простір відкривати' : undefined,
        run: () => nav.go('settings', page.id)
      });
    }
  }
  for (const space of mock.spaces) {
    if (space.id === nav.spaceId) continue;
    entries.push({
      id: `space-${space.id}`,
      group: 'Простори',
      label: space.name,
      leading: <SpaceTile space={space} size="sm" />,
      run: () => enterSpace(nav, space.id)
    });
  }
  entries.push({
    id: 'help-keys',
    group: 'Довідка',
    label: 'Гарячі клавіші',
    hint: '⌘/',
    icon: Keyboard,
    run: onKeys
  });
  return entries;
}

function search(entries: ReadonlyArray<Entry>, query: string): Entry[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return entries.filter(entry => !entry.deep);
  const perGroup = new Map<string, number>();
  return entries.filter(entry => {
    const text = `${entry.label} ${entry.group} ${entry.words ?? ''}`.toLowerCase();
    if (!words.every(word => text.includes(word))) return false;
    const seen = perGroup.get(entry.group) ?? 0;
    perGroup.set(entry.group, seen + 1);
    return !entry.deep || seen < MOST_OF_A_KIND;
  });
}

function PaletteBody({
  nav,
  onClose,
  onKeys
}: {
  nav: ProtoNav;
  onClose: () => void;
  onKeys: () => void;
}) {
  const mock = useMock();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const shown = search(buildEntries(nav, mock, onKeys), query);
  const current = shown[Math.min(active, shown.length - 1)];

  useEffect(() => {
    const node = listRef.current?.querySelector('[aria-selected="true"]');
    if (node instanceof HTMLElement) node.scrollIntoView({ block: 'nearest' });
  }, [current?.id]);

  const choose = (entry: Entry) => {
    onClose();
    entry.run();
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
  const groups = [...new Set(shown.map(entry => entry.group))];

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
        {shown.length === 0 && (
          <EmptyState
            icon={<SearchX size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            title="Нічого не знайдено"
          />
        )}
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

export function Palette({
  nav,
  open,
  onClose,
  onKeys
}: {
  nav: ProtoNav;
  open: boolean;
  onClose: () => void;
  onKeys: () => void;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      layout="search"
      size="md"
      labelledBy="np-palette-title"
      initialFocus="#np-palette-input"
    >
      <PaletteBody nav={nav} onClose={onClose} onKeys={onKeys} />
    </Modal>
  );
}

export function KeysModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const keys: ReadonlyArray<readonly [string, string]> = [
    ['Пошук і команди', '⌘K'],
    ['Огляд', 'G O'],
    ...visibleTools(false).map(tool => [tool.label, `G ${tool.key ?? ''}`] as const),
    [SPACE_SETTINGS_LABEL, 'G ,'],
    ['Пункт меню вище або нижче', '⌥↑ ⌥↓'],
    ['Гарячі клавіші', '⌘/']
  ];
  return (
    <Modal open={open} onClose={onClose} title="Гарячі клавіші" size="sm">
      <dl className="np-c-facts">
        {keys.map(([name, key]) => (
          <div key={name} className="np-c-fact">
            <dt>{name}</dt>
            <dd>
              <kbd className="np-c-cmd-key">{key}</kbd>
            </dd>
          </div>
        ))}
      </dl>
    </Modal>
  );
}

function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

const ARMED_MS = 1500;

/** ⌘K, ⌘/ and `G` then a letter; the letter is read by its key, so a Ukrainian layout works too. */
export function useKeys({
  on,
  nav,
  onPalette,
  onKeys
}: {
  on: boolean;
  nav: ProtoNav;
  onPalette: () => void;
  onKeys: () => void;
}): void {
  const latest = useRef({ nav, onPalette, onKeys });
  latest.current = { nav, onPalette, onKeys };
  useEffect(() => {
    if (!on) return;
    let armedAt = 0;
    const onKey = (event: globalThis.KeyboardEvent) => {
      const now = latest.current;
      if (event.metaKey || event.ctrlKey) {
        if (event.code !== 'KeyK' && event.code !== 'Slash') return;
        event.preventDefault();
        if (event.code === 'KeyK') now.onPalette();
        else now.onKeys();
        return;
      }
      if (event.altKey || typing(event.target)) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (armedAt && Date.now() - armedAt < ARMED_MS) {
        armedAt = 0;
        const tool = visibleTools(now.nav.more).find(item => `Key${item.key}` === event.code);
        if (tool) now.nav.go(tool.id);
        else if (event.code === 'KeyO') now.nav.go('hub');
        else if (event.code === 'Comma') now.nav.go('settings', 'space-general');
        else return;
        event.preventDefault();
        return;
      }
      if (event.code === 'KeyG') armedAt = Date.now();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [on]);
}
