import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  ClipboardList,
  Clapperboard,
  FileText,
  FolderOpen,
  History,
  LayoutGrid,
  ListChecks,
  Rocket,
  Search,
  UserRound,
  Users,
  Zap,
  type LucideIcon
} from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Modal } from '../../components/Modal';
import { EmptyState, ErrorState, Input, Skeleton, Spinner } from '../../components/ui/index';
import { useI18n, type TranslationKey } from '../../i18n';
import type {
  MaterialCategory,
  TeamMaterialRowKind,
  TeamTaskStatus
} from '@video-compressor/shared';
import { KindIcon } from '../explorer/KindIcon';
import { CATEGORY_LABEL } from '../explorer/rowKinds';
import { formatStorage } from '../../format';
import { taskStatusLabel } from '../tasks/TaskStatusControl';
import { MaterialTagChips } from '../labels/MaterialTagChips';
import { shortcutKeys } from './shortcuts';

/**
 * One way in, to anything (024, US6; 092, US6).
 *
 * The space had four search fields — the folder's, the catalog's, the board's
 * tag filter, the accounts list — and none of them reached past the screen it
 * was on. This asks once, and answers with where to go and what to do as well
 * as with things: the sections, the space's surfaces, its actions, then every
 * kind of thing it holds. Results are grouped by what they are, the first is
 * chosen so Enter always does something, and the arrows walk the whole list
 * across group boundaries — a person typing three letters is not thinking in
 * sections.
 *
 * ## Never in the way, never moving
 *
 * The field is never disabled and never waits. What can be answered at once is
 * on screen in the first frame; what comes later — the space's lists on a first
 * opening, the files the server finds — is added under it, and a row already
 * shown keeps its place for as long as the words in the field stay the same.
 * The highlighted row stays the highlighted row while rows arrive. A search
 * still on its way is one quiet spinner in the field, shown only once the wait
 * is long enough to see. Nothing found, with nothing left to wait for, is one
 * line saying so.
 */

/** `query` is a search used lately: choosing it puts its words back in the field. */
export type PaletteKind =
  | 'section'
  | 'surface'
  | 'action'
  | 'material'
  | 'folder'
  | 'task'
  | 'launch'
  | 'montage'
  | 'account'
  | 'member'
  | 'query';

export interface PaletteResult {
  id: string;
  kind: PaletteKind;
  /** Called once when the row becomes the highlighted one (a warm-up for what choosing it opens). */
  onActive?: () => void;
  /** Offered because it was opened lately, not because it matched (024). */
  recent?: boolean;
  /** Found only in the other keyboard layout's words: drawn after the literal answers (092). */
  otherLayout?: boolean;
  /**
   * A remembered search (search rework, 2026-10): choosing it fills the field
   * with these words instead of going anywhere.
   */
  fill?: string;
  name: string;
  /** The row's own picture; the kind's when absent. */
  icon?: LucideIcon;
  /** A file or folder's tags (081): read from here, or from the links when `labels` is absent. */
  tagged?: { teamId: string; materialId: string; labels?: readonly string[] };
  /** Where it lives, or what it belongs to — one line, never two. */
  hint?: string;
  /** Its key, in the shortcut registry's notation; drawn as keycaps on the right. */
  shortcut?: string;
  /**
   * The facts a hint is made of, in the result's own terms (024, benchmarked
   * on Raycast and Linear, where every row says what it is on its right). The
   * palette words them; the search that found them does not need a dictionary.
   */
  facts?: {
    category?: MaterialCategory | null;
    sizeBytes?: number | null;
    status?: TeamTaskStatus;
    /** A video's product catalog sheet: said as one, not as a spreadsheet file. */
    catalog?: boolean;
    /** The folder a file is in, top down. */
    path?: string;
  };
  run: () => void;
}

/** The kind a chosen row reports to analytics, and the group it is drawn under. */
export type PaletteGroup = PaletteKind | 'recent';

const KIND_ICON: Record<PaletteKind, LucideIcon> = {
  section: LayoutGrid,
  surface: LayoutGrid,
  action: Zap,
  material: FileText,
  folder: FolderOpen,
  // A task, not the act of making one: the plus belonged to "create".
  task: ListChecks,
  launch: Rocket,
  montage: Clapperboard,
  account: UserRound,
  member: Users,
  query: History
};

const GROUP_HEADING: Record<PaletteGroup, TranslationKey> = {
  query: 'paletteGroupRecentSearches',
  recent: 'paletteGroupRecent',
  section: 'paletteGroupSections',
  surface: 'paletteGroupGo',
  action: 'paletteGroupActions',
  folder: 'paletteGroupFolders',
  task: 'paletteGroupTasks',
  launch: 'paletteGroupLaunches',
  montage: 'paletteGroupMontages',
  account: 'paletteGroupAccounts',
  member: 'paletteGroupMembers',
  material: 'paletteGroupMaterials'
};

/**
 * The groups in the order they are drawn when they arrive together. Files come last: they are
 * the server's answer, and an answer that lands later is added below, not above.
 */
const GROUP_ORDER: readonly PaletteGroup[] = [
  'query',
  'recent',
  'section',
  'surface',
  'action',
  'folder',
  'task',
  'launch',
  'montage',
  'account',
  'member',
  'material'
];

export const groupOf = (result: PaletteResult): PaletteGroup =>
  result.kind === 'query' ? 'query' : result.recent ? 'recent' : result.kind;

function rowKindOf(category: MaterialCategory): TeamMaterialRowKind {
  return category;
}

/** "Video · 3.2 MB", "In progress": what a row is, said on its right. */
function hintOf(
  item: PaletteResult,
  t: ReturnType<typeof useI18n>['t'],
  language: string
): string | null {
  if (item.hint) return item.hint;
  const facts = item.facts;
  if (!facts) return null;
  if (facts.status) return taskStatusLabel(facts.status, t);
  if (facts.catalog) return [facts.path, t('productCatalogSection')].filter(Boolean).join(' · ');
  return (
    [
      facts.path ?? null,
      facts.category ? t(CATEGORY_LABEL[facts.category]) : null,
      // A Google document has no size worth saying ("1 B"), so none is said.
      facts.sizeBytes && facts.category !== 'other'
        ? formatStorage(facts.sizeBytes, language)
        : null
    ]
      .filter(Boolean)
      .join(' · ') || null
  );
}

interface Drawn {
  group: PaletteGroup;
  items: PaletteResult[];
}

/**
 * The groups to draw, with what is already on screen kept where it is (092, FR-007).
 *
 * For one set of words in the field, a group that was drawn stays where it was drawn and a row
 * that was drawn stays where it was in its group; what arrives later goes after them. New words
 * start over, in the usual order.
 */
function useSteadyGroups(results: readonly PaletteResult[], query: string): Drawn[] {
  const kept = useRef<{ query: string; groups: PaletteGroup[]; ids: Map<PaletteGroup, string[]> }>({
    query: '\u0000',
    groups: [],
    ids: new Map()
  });
  return useMemo(() => {
    const byGroup = new Map<PaletteGroup, PaletteResult[]>();
    for (const result of results) {
      const group = groupOf(result);
      const list = byGroup.get(group) ?? [];
      list.push(result);
      byGroup.set(group, list);
    }
    const previous = kept.current.query === query ? kept.current : null;
    // A group found only in the other layout's words follows the groups that answer literally.
    const literal = (group: PaletteGroup) => byGroup.get(group)!.some(item => !item.otherLayout);
    const present = [
      ...GROUP_ORDER.filter(group => byGroup.has(group) && literal(group)),
      ...GROUP_ORDER.filter(group => byGroup.has(group) && !literal(group))
    ];
    const groups = previous
      ? [
          ...previous.groups.filter(group => byGroup.has(group)),
          ...present.filter(group => !previous.groups.includes(group))
        ]
      : present;
    const drawn = groups.map(group => {
      const items = byGroup.get(group)!;
      const before = previous?.ids.get(group);
      if (!before) return { group, items };
      const byId = new Map(items.map(item => [item.id, item]));
      const stayed = before.flatMap(id => (byId.has(id) ? [byId.get(id)!] : []));
      return { group, items: [...stayed, ...items.filter(item => !before.includes(item.id))] };
    });
    kept.current = {
      query,
      groups,
      ids: new Map(drawn.map(entry => [entry.group, entry.items.map(item => item.id)]))
    };
    return drawn;
  }, [results, query]);
}

export function WorkspacePalette({
  query,
  onQueryChange,
  results,
  loading,
  failed = false,
  onRetry,
  onClose,
  onChoose,
  closeOnChoose = true,
  footer
}: {
  query: string;
  onQueryChange: (value: string) => void;
  results: readonly PaletteResult[];
  /** The server is still being asked; what is shown stays. */
  loading: boolean;
  /** The server did not answer in time: said as such, with a way to ask again; local rows stay. */
  failed?: boolean;
  onRetry?: () => void;
  onClose: () => void;
  /** Told of the row chosen, and where it stood (1 is the top), before it runs. */
  onChoose?: (item: PaletteResult, position: number) => void;
  /**
   * Whether a chosen row closes the palette before it runs. A host whose every row replaces the
   * palette's own address with where it leads says no: the move itself closes it (092, FR-005).
   */
  closeOnChoose?: boolean;
  /** A line under the list — the shortcut sheet's way in, usually. */
  footer?: ReactNode;
}) {
  const { t, language } = useI18n();
  const [activeId, setActiveId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const groups = useSteadyGroups(results, query);
  const input = useRef<HTMLInputElement>(null);
  // The field has the caret the moment the palette opens (024): the dialog's own first focus
  // could land on it a frame late, and the first letters typed went nowhere.
  useEffect(() => {
    let frame = 0;
    let tries = 0;
    const focus = () => {
      const node = input.current;
      if (!node) return;
      node.focus();
      if (document.activeElement !== node && tries < 10) {
        tries += 1;
        frame = requestAnimationFrame(focus);
      }
    };
    focus();
    return () => cancelAnimationFrame(frame);
  }, []);
  /* The list as one sequence, because that is how the arrows move through it. */
  const flat = useMemo(() => groups.flatMap(group => group.items), [groups]);
  // The highlight follows the row, not the place: a row arriving above it does not move it.
  const found = activeId === null ? -1 : flat.findIndex(item => item.id === activeId);
  const active = found === -1 ? 0 : found;

  // New words start at the top: the row that was chosen is about a query that is no longer
  // the one in the field.
  useEffect(() => setActiveId(null), [query]);

  const activeRow = flat[active];
  const activeRowId = activeRow?.id;
  const warm = activeRow?.onActive;
  useEffect(() => {
    if (activeRowId) warm?.();
  }, [activeRowId, warm]);

  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    // Guarded: jsdom has no scrolling, and a palette that throws while you
    // hold Down is worse than one that does not scroll.
    if (typeof node?.scrollIntoView === 'function') node.scrollIntoView({ block: 'nearest' });
  }, [active]);

  /**
   * Closing first, then going.
   *
   * Both are writes to the address — the palette lives in it, and every result
   * is a link — so the order is the whole of whether it works. Running first
   * put the destination in the history and then the close put the address the
   * palette was opened from straight back on top of it, so Enter appeared to
   * do nothing at all. A host whose rows replace the palette's own entry skips the close
   * (`closeOnChoose`): a close that steps Back lands after the row's move and undoes it.
   */
  const choose = (item: PaletteResult | undefined) => {
    if (!item) return;
    if (item.fill !== undefined) {
      // A remembered search is not a destination: its words go back in the field.
      onQueryChange(item.fill);
      input.current?.focus();
      return;
    }
    onChoose?.(item, flat.indexOf(item) + 1);
    if (closeOnChoose) onClose();
    item.run();
  };

  const walk = (index: number) => setActiveId(flat[index]?.id ?? null);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (flat.length === 0) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      walk((active + step + flat.length) % flat.length);
      return;
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      walk(event.key === 'Home' ? 0 : flat.length - 1);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      choose(flat[active]);
    }
  };

  const nothing = flat.length === 0 && !loading && !failed && query.trim() !== '';
  // Nothing here yet and the server still asked: the wait is shown, not an empty list.
  const waiting = flat.length === 0 && loading && query.trim() !== '';

  return (
    <Modal
      layout="search"
      labelledBy="workspace-palette-title"
      knowledgePlace="space-find"
      onClose={onClose}
      closeLabel={t('teamCancel')}
      size="md"
      initialFocus="#workspace-palette-input"
    >
      <div className="workspace-palette" onKeyDown={onKeyDown}>
        <h2 id="workspace-palette-title" className="visually-hidden">
          {t('paletteTitle')}
        </h2>
        {/* The inventory's field (070, T081), at the palette's size; it stays the combobox
            whose arrows walk the list below while the focus never leaves it. */}
        <Input
          ref={input}
          size="lg"
          className="workspace-palette-field"
          leading={<Search size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
          trailing={
            /* Beside the field, not in place of the list, and only once the wait is long
               enough to see (--delay-skeleton): the rows already there stay readable. */
            loading ? (
              <span className="workspace-palette-wait">
                <Spinner size="sm" label={t('loading')} />
              </span>
            ) : undefined
          }
          id="workspace-palette-input"
          autoFocus
          type="search"
          value={query}
          role="combobox"
          aria-expanded
          aria-controls="workspace-palette-list"
          aria-activedescendant={flat[active] ? `palette-${flat[active]!.id}` : undefined}
          aria-label={t('paletteTitle')}
          placeholder={t('palettePlaceholder')}
          onChange={event => onQueryChange(event.target.value)}
        />
        <div
          id="workspace-palette-list"
          className="workspace-palette-list modal-search-results"
          role="listbox"
          ref={listRef}
        >
          {failed && (
            <ErrorState
              message={t('paletteSearchFailed')}
              retryLabel={t('retry')}
              onRetry={onRetry}
            />
          )}
          {nothing && <EmptyState size="sm" title={t('paletteNothing')} />}
          {waiting && <Skeleton shape="row" count={3} label={t('loading')} />}
          {groups.map(group => (
            <div key={group.group} className="workspace-palette-group" role="group">
              <p className="workspace-palette-heading">{t(GROUP_HEADING[group.group])}</p>
              {group.items.map(item => {
                const index = flat.indexOf(item);
                const Icon = item.icon ?? KIND_ICON[item.kind];
                const hint = hintOf(item, t, language);
                /* An option, not a button (070, T081): the focus stays in the field, which walks
                   the list by `aria-activedescendant`; a press here chooses, as Enter does. */
                return (
                  <div
                    key={item.id}
                    id={`palette-${item.id}`}
                    role="option"
                    tabIndex={-1}
                    aria-selected={index === active}
                    data-active={index === active}
                    className="workspace-palette-option"
                    onMouseMove={() => index !== active && walk(index)}
                    onClick={() => choose(item)}
                  >
                    {/* One box for every kind's mark (092): a file's drawn kind and a lucide
                        glyph start their words at the same place. */}
                    <span className="workspace-palette-icon" aria-hidden="true">
                      {item.facts?.catalog ? (
                        <ClipboardList
                          size={ICON_SIZE}
                          strokeWidth={ICON_STROKE}
                          aria-hidden="true"
                        />
                      ) : item.kind === 'material' && item.facts?.category ? (
                        <KindIcon kind={rowKindOf(item.facts.category)} />
                      ) : (
                        <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                      )}
                    </span>
                    <span className="workspace-palette-name">{item.name}</span>
                    {item.tagged && <MaterialTagChips {...item.tagged} />}
                    {hint && <small>{hint}</small>}
                    {item.shortcut && (
                      <span className="workspace-palette-keys" aria-hidden="true">
                        {shortcutKeys(item.shortcut).map((key, at) => (
                          <kbd key={at}>{key}</kbd>
                        ))}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        {footer}
      </div>
    </Modal>
  );
}
