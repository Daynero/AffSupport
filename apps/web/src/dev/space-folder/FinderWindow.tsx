import {
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Clock,
  Cloud,
  CloudDownload,
  CloudUpload,
  FileImage,
  FileMusic,
  FileText,
  FileVideo,
  Folder,
  LayoutGrid,
  List,
  Monitor,
  Pin,
  PinOff,
  Search,
  Trash2,
  Users
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent
} from 'react';
import { createPortal } from 'react-dom';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { SotyMark } from '../../components/SotyLogo';
import { Button, Collapse, ContextMenu, Progress, type MenuEntry } from '../../components/ui/index';
import { EntryName } from './EntryName';
import {
  keepChoice,
  placeOf,
  rowsOf,
  shownName,
  unsentOf,
  type Answer,
  type Entry,
  type Kind,
  type Place,
  type Row
} from './finder-model';
import { MacAsk } from './MacDialogs';
import { ASIDE, FOLDER, TOTAL_FILES, usage, type World } from './model';
import { useLeaving, useRowTravel } from './motion';
import { Swap } from './Swap';
import { andWaiting, fileSize, gb } from './words';

export interface FinderActs {
  onSelect: (ids: readonly string[]) => void;
  onToggle: (id: string, open: boolean) => void;
  onInside: (id: string | null) => void;
  onEnable: () => void;
  onKeep: (on: boolean) => void;
  onTrash: () => void;
  onTakeOut: () => void;
  onUndo: () => void;
  /** Opens the file, the folder or the catalogue in Soty itself. */
  onSoty: (entry: Entry) => void;
  onSignIn: () => void;
  onMenuClosed: () => void;
  onAnswer: (answer: Answer) => void;
}

const glyph = { size: 16, strokeWidth: ICON_STROKE, 'aria-hidden': true } as const;
const KIND: Record<Exclude<Kind, 'catalog'>, typeof FileVideo> = {
  folder: Folder,
  video: FileVideo,
  image: FileImage,
  audio: FileMusic,
  text: FileText
};

export function KindIcon({ kind, size = 16 }: { kind: Kind; size?: number }) {
  if (kind === 'catalog') return <SotyMark size={size} />;
  const Icon = KIND[kind];
  return <Icon className="sf-kind" data-kind={kind} {...glyph} size={size} />;
}

const SAID: Record<Place, string> = {
  cloud: 'У хмарі',
  loading: 'Завантажується',
  local: 'На комп’ютері',
  kept: 'Зберігається на комп’ютері',
  unsent: 'Не надіслано',
  error: 'Не надіслано'
};

/** Where the file is, as Finder draws it at the end of the name; here and not kept is no mark. */
function PlaceMark({ place, fraction }: { place: Place; fraction?: number }) {
  // A file on its way up shows how far it is; one that waits its turn shows the arrow.
  const going = place === 'loading' || (place === 'unsent' && Boolean(fraction));
  return (
    <span className="sf-place" title={SAID[place]} role="img" aria-label={SAID[place]}>
      <Swap value={going ? 'ring' : place}>
        {going ? (
          <Progress circular decorative size="sm" color="info" value={(fraction ?? 0) * 100} />
        ) : place === 'cloud' ? (
          <CloudDownload {...glyph} />
        ) : place === 'unsent' ? (
          <CloudUpload {...glyph} />
        ) : place === 'kept' ? (
          <Pin {...glyph} size={14} fill="currentColor" />
        ) : place === 'error' ? (
          <CircleAlert {...glyph} data-tone="error" />
        ) : null}
      </Swap>
    </span>
  );
}

const SIDE = [
  { label: 'Недавні', Icon: Clock },
  { label: 'Спільне', Icon: Users }
] as const;

const together = (ids: readonly string[]) => [...ids].sort().join(' ');

export function FinderWindow({ world, ...acts }: { world: World } & FinderActs) {
  const { folder, leftover, selected } = world;
  const list = useRef<HTMLDivElement>(null);
  const anchor = useRef<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; of: string } | null>(null);
  // The menu is about the files it was opened on: it goes when they, or the window, change under it.
  if (menu && (menu.of !== together(selected) || world.finder === 'away' || world.ask))
    setMenu(null);
  const press = useRef<{ x: number; y: number; id: string } | null>(null);
  const [drag, setDrag] = useState<{ x: number; y: number; over: boolean } | null>(null);

  const rows = useFinderRows(world);
  const ids = rows.map(row => row.id);
  const { items: drawn, leaving } = useLeaving(rows);
  useRowTravel(list, drawn.map(row => row.id).join(' '));

  // A state that opens with the menu already there: beside the last chosen file, once the
  // window has come to its place.
  const { fileMenu } = world;
  useEffect(() => {
    if (!fileMenu) return;
    let live = true;
    const frame = requestAnimationFrame(() => {
      const moves = list.current?.closest('.sf-finder')?.getAnimations() ?? [];
      void Promise.allSettled(moves.map(move => move.finished)).then(() => {
        const chosen = [
          ...(list.current?.querySelectorAll<HTMLElement>('[aria-selected="true"]') ?? [])
        ];
        const rect = chosen.at(-1)?.getBoundingClientRect();
        if (live && rect)
          setMenu({
            x: rect.left + rect.width * 0.32,
            y: rect.top + rect.height / 2,
            of: together(chosen.map(row => row.dataset.row ?? ''))
          });
      });
    });
    return () => {
      live = false;
      cancelAnimationFrame(frame);
      setMenu(null);
    };
  }, [fileMenu]);
  const closeMenu = () => {
    setMenu(null);
    acts.onMenuClosed();
  };

  const range = (to: string) => {
    const from = ids.indexOf(anchor.current ?? to);
    const until = ids.indexOf(to);
    return ids.slice(Math.min(from, until), Math.max(from, until) + 1);
  };
  const choose = (event: MouseEvent, id: string) => {
    if (event.shiftKey) return acts.onSelect(range(id));
    anchor.current = id;
    if (event.metaKey || event.ctrlKey)
      return acts.onSelect(
        selected.includes(id) ? selected.filter(item => item !== id) : [...selected, id]
      );
    acts.onSelect([id]);
  };
  const openEntry = (entry: Entry) => {
    if (entry.kind === 'folder') acts.onInside(entry.id);
    else if (entry.kind === 'catalog') acts.onSoty(entry);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const key = event.key;
    const last = rows.find(row => row.id === selected.at(-1));
    if (event.metaKey || event.ctrlKey) {
      if (key === 'Backspace' && selected.length) acts.onTrash();
      else if (key.toLowerCase() === 'z') acts.onUndo();
      else if (key.toLowerCase() === 'a') acts.onSelect(ids);
      else if ((key === 'ArrowDown' || key.toLowerCase() === 'o') && last) openEntry(last.entry);
      else return;
    } else if (key === 'ArrowDown' || key === 'ArrowUp') {
      const at = last ? ids.indexOf(last.id) + (key === 'ArrowDown' ? 1 : -1) : 0;
      const next = ids[Math.max(0, Math.min(ids.length - 1, at))];
      if (!next) return;
      if (event.shiftKey) acts.onSelect([...selected.filter(id => id !== next), next]);
      else {
        anchor.current = next;
        acts.onSelect([next]);
      }
      list.current?.querySelector(`[data-row="${next}"]`)?.scrollIntoView({ block: 'nearest' });
    } else if ((key === 'ArrowRight' || key === 'ArrowLeft') && last?.entry.kind === 'folder')
      acts.onToggle(last.id, key === 'ArrowRight');
    else return;
    event.preventDefault();
  };

  // A file is taken out of the folder by dragging it onto the desk in the side panel.
  const onPointerDown = (event: PointerEvent, entry: Entry) => {
    if (event.button !== 0) return;
    press.current = { x: event.clientX, y: event.clientY, id: entry.id };
    if (!selected.includes(entry.id) && !event.metaKey && !event.shiftKey)
      acts.onSelect([entry.id]);
  };
  const over = useRef(false);
  const { onTakeOut } = acts;
  const takeOut = useRef(onTakeOut);
  useEffect(() => {
    takeOut.current = onTakeOut;
  });
  const onMove = useCallback((event: globalThis.PointerEvent) => {
    const from = press.current;
    if (!from) return;
    if (Math.hypot(event.clientX - from.x, event.clientY - from.y) < 6) return;
    const under = document.elementFromPoint(event.clientX, event.clientY);
    over.current = Boolean(under?.closest('[data-drop="desk"]'));
    setDrag({ x: event.clientX, y: event.clientY, over: over.current });
  }, []);
  useEffect(() => {
    const onUp = () => {
      press.current = null;
      setDrag(null);
      if (over.current) takeOut.current();
      over.current = false;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [onMove]);

  const here = leftover ? world.aside : world.entries;
  const inside = here.find(entry => entry.id === world.inside);
  const root = leftover ? ASIDE : FOLDER;
  const title = inside?.name ?? root;
  const free = `${gb(usage(world).free)} ГБ вільно`;
  const away = world.finder === 'away';
  return (
    <section
      className="sf-finder sf-mac"
      data-place={world.finder}
      aria-label="Finder"
      aria-hidden={away || undefined}
      inert={away}
    >
      <aside className="sf-finder-side">
        <span className="sf-lights" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        {SIDE.map(({ label, Icon }) => (
          <span key={label}>
            <Icon {...glyph} />
            {label}
          </span>
        ))}
        <h3>Улюблені</h3>
        <span data-drop="desk" data-over={drag?.over || undefined}>
          <Monitor {...glyph} />
          Робочий стіл
        </span>
        <h3>Місця</h3>
        <span>
          <Cloud {...glyph} />
          iCloud Drive
        </span>
        {folder.phase !== 'off' && (
          <span className={leftover ? undefined : 'is-here'}>
            <SotyMark size={16} />
            <span className="sf-finder-here">{FOLDER}</span>
          </span>
        )}
      </aside>

      <div className="sf-finder-main">
        <div className="sf-finder-tools">
          <span className="sf-finder-pill">
            <Button
              size="xs"
              variant="ghost"
              color="neutral"
              square
              aria-label="Назад"
              disabled={!inside}
              onClick={() => acts.onInside(null)}
            >
              <ChevronLeft {...glyph} />
            </Button>
            <ChevronRight {...glyph} className="is-off" />
          </span>
          <strong>
            <Swap value={title}>{title}</Swap>
          </strong>
          <span className="sf-finder-pill" aria-hidden="true">
            <LayoutGrid {...glyph} />
            <List {...glyph} className="is-on" />
          </span>
          <span className="sf-finder-pill" aria-hidden="true">
            <Search {...glyph} />
          </span>
        </div>

        <Collapse open={folder.phase === 'enable'}>
          <div className="sf-finder-enable">
            <span>{`„${FOLDER}“ не ввімкнуто. Щоб отримати доступ до „${FOLDER}“, клацніть „Увімкнути“.`}</span>
            <Button
              size="sm"
              variant="soft"
              color="neutral"
              className="sf-mac-button is-safe is-calling"
              onClick={acts.onEnable}
            >
              Увімкнути
            </Button>
          </div>
        </Collapse>

        <Collapse open={!world.session && !leftover}>
          <div className="sf-finder-enable">
            <span>{andWaiting('Увійдіть у Soty', unsentOf(world.entries).length)}</span>
            <Button
              size="sm"
              variant="soft"
              color="neutral"
              className="sf-mac-button is-safe"
              onClick={acts.onSignIn}
            >
              Увійти
            </Button>
          </div>
        </Collapse>

        <div className="sf-finder-columns" aria-hidden="true">
          <b>Назва</b>
          <span>Дата змінення</span>
          <span>Розмір</span>
        </div>
        <div
          className="sf-finder-list"
          ref={list}
          role="listbox"
          aria-label={title}
          aria-multiselectable="true"
          tabIndex={0}
          onKeyDown={onKeyDown}
          onClick={event => {
            if (event.target === event.currentTarget) acts.onSelect([]);
          }}
        >
          {drawn.map(({ id, entry, depth }) => (
            <FinderRow
              key={id}
              entry={entry}
              depth={depth}
              mark={placeOf(here, entry)}
              selected={selected.includes(id)}
              leaving={leaving.has(id)}
              open={world.expanded.includes(id)}
              onToggle={acts.onToggle}
              onPointerDown={onPointerDown}
              onClick={choose}
              onOpen={openEntry}
              onMenu={event => {
                event.preventDefault();
                const already = selected.includes(id);
                if (!already) acts.onSelect([id]);
                setMenu({
                  x: event.clientX,
                  y: event.clientY,
                  of: together(already ? selected : [id])
                });
              }}
            />
          ))}
        </div>

        <div className="sf-finder-path">
          {leftover ? (
            <Folder {...glyph} className="sf-kind" data-kind="folder" />
          ) : (
            <SotyMark size={14} />
          )}
          <span>{root}</span>
          {inside && (
            <>
              <ChevronRight {...glyph} size={12} />
              <KindIcon kind="folder" size={14} />
              <span>{inside.name}</span>
            </>
          )}
        </div>
        <div className="sf-finder-foot" role="status">
          {selected.length
            ? `вибрано ${selected.length} з ${rows.length}, ${free}`
            : `${rows.length} елем., ${free}`}
        </div>
      </div>

      <MacAsk ask={world.ask} onAnswer={acts.onAnswer} />
      <ContextMenu
        at={menu}
        onClose={closeMenu}
        items={menuItems(world, acts, openEntry)}
        label="Дії з файлами"
        className="sf-mac sf-mac-menu"
      />
      {/* Placed by the pointer, so it lives outside this window, which is itself moved. */}
      {drag &&
        createPortal(
          <span
            className="sf-drag"
            aria-hidden="true"
            style={{ '--sf-x': `${drag.x}px`, '--sf-y': `${drag.y}px` } as CSSProperties}
          >
            <KindIcon kind={rows.find(row => row.id === selected[0])?.entry.kind ?? 'video'} />
            {selected.length > 1 && <b>{selected.length}</b>}
          </span>,
          document.body
        )}
    </section>
  );
}

/** The rows with an id of their own; a folder being read for the first time fills up. */
function useFinderRows(world: World): Array<Row & { id: string }> {
  const { folder, inside, expanded, leftover } = world;
  const here = leftover ? world.aside : world.entries;
  const all = rowsOf(here, inside, expanded).map(row => ({ ...row, id: row.entry.id }));
  if (leftover) return all;
  if (folder.phase === 'listing')
    return all.slice(0, Math.ceil((all.length * folder.listed) / TOTAL_FILES));
  return folder.phase === 'off' || folder.phase === 'connecting' || folder.phase === 'enable'
    ? []
    : all;
}

function menuItems(world: World, acts: FinderActs, openEntry: (entry: Entry) => void): MenuEntry[] {
  const { selected, leftover } = world;
  const entries = leftover ? world.aside : world.entries;
  const icon = (Icon: typeof Pin) => <Icon {...glyph} size={ICON_SIZE} />;
  const only = selected.length === 1 ? entries.find(entry => entry.id === selected[0]) : undefined;
  const choice = keepChoice(entries, selected);
  const items: MenuEntry[] = [];
  if (only?.kind === 'folder')
    items.push({
      id: 'open',
      label: 'Відкрити',
      icon: icon(Folder),
      onSelect: () => openEntry(only)
    });
  // Soty's own row. A file that is not in the space yet has nothing to open there.
  if (only && !leftover && only.place !== 'error' && only.place !== 'unsent')
    items.push({
      id: 'soty',
      label: 'Відкрити в Soty',
      icon: <SotyMark size={ICON_SIZE} />,
      onSelect: () => acts.onSoty(only)
    });
  if (items.length) items.push('separator');
  if (leftover) choice.keep = choice.release = false;
  if (choice.keep)
    items.push({
      id: 'keep',
      label: 'Зберігати на комп’ютері',
      icon: icon(Pin),
      onSelect: () => acts.onKeep(true)
    });
  if (choice.release)
    items.push({
      id: 'release',
      label: 'Не зберігати на комп’ютері',
      icon: icon(PinOff),
      onSelect: () => acts.onKeep(false)
    });
  if (choice.keep || choice.release) items.push('separator');
  items.push({
    id: 'trash',
    label: 'Перемістити в Смітник',
    icon: icon(Trash2),
    onSelect: acts.onTrash
  });
  return items;
}

function FinderRow({
  entry,
  depth,
  mark,
  selected,
  leaving,
  open,
  onToggle,
  onPointerDown,
  onClick,
  onOpen,
  onMenu
}: {
  entry: Entry;
  depth: number;
  mark: { place: Place; fraction?: number };
  selected: boolean;
  leaving: boolean;
  open: boolean;
  onToggle: FinderActs['onToggle'];
  onPointerDown: (event: PointerEvent, entry: Entry) => void;
  onClick: (event: MouseEvent, id: string) => void;
  onOpen: (entry: Entry) => void;
  onMenu: (event: MouseEvent) => void;
}) {
  const folder = entry.kind === 'folder';
  return (
    <div
      className="sf-row"
      role="option"
      aria-selected={selected}
      data-row={entry.id}
      data-leaving={leaving || undefined}
      style={{ '--sf-depth': depth } as CSSProperties}
      onPointerDown={event => onPointerDown(event, entry)}
      onClick={event => onClick(event, entry.id)}
      onDoubleClick={() => onOpen(entry)}
      onContextMenu={onMenu}
    >
      <span
        className="sf-row-arrow"
        data-open={open}
        aria-hidden="true"
        onClick={event => {
          event.stopPropagation();
          onToggle(entry.id, !open);
        }}
        onPointerDown={event => event.stopPropagation()}
      >
        {folder && <ChevronRight {...glyph} size={12} />}
      </span>
      <KindIcon kind={entry.kind} />
      <EntryName name={shownName(entry)} />
      <PlaceMark {...mark} />
      <span className="sf-row-date">{entry.changed}</span>
      <span className="sf-row-size">
        {folder ? '--' : entry.kind === 'catalog' ? '1 КБ' : fileSize(entry.size)}
      </span>
    </div>
  );
}
