import { localDay } from '../../updates/update-reminder';
import { CollisionPriority, CollisionType, type CollisionDetector } from '@dnd-kit/abstract';
import { PointerActivationConstraints, PointerSensor } from '@dnd-kit/dom';
import { DragDropProvider } from '@dnd-kit/react';
import { isSortable, useSortable } from '@dnd-kit/react/sortable';
import { ArrowLeft, ArrowRight, Braces, Plus, Undo2, X } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  CAMPAIGN_NAME_FIELDS,
  CATALOG_NAME_FIELDS,
  isLaunchNameTemplate,
  catalogFileName,
  renderLaunchName,
  type CampaignNameField,
  type CatalogNameField,
  type LaunchNameBlock
} from '@video-compressor/shared';
import { observeLaunchDefaults } from '../../analytics/launch-defaults';
import { launchApi } from '../../api/team';
import {
  Alert,
  Button,
  Popover,
  DropdownMenu,
  IconButton,
  Input,
  Modal,
  SegmentedControl,
  Tabs
} from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { teamErrorCodeOf, teamErrorMessageFor } from '../errors';
import { catalogVariantAfterMarker, catalogVariantMisplaced } from './catalogNamePreview';
import { launchNameStep, moveLaunchNameBlock } from './launchNameMove';
import { LaunchNameTemplateText, literalBlocks } from './LaunchNameTemplateText';
import {
  catalogPreferenceKey,
  readPersonalCatalogTemplate,
  savePersonalCatalogTemplate,
  type PersonalCatalogTemplate
} from '../product-catalog/catalogPreferences';

type Templates = NonNullable<Awaited<ReturnType<typeof launchApi.nameTemplates>>>;
type Draft = Pick<Templates, 'campaign' | 'catalog'> & { version: string | null };

function readDraft(key: string): Draft | null {
  try {
    const draft = JSON.parse(sessionStorage.getItem(key) ?? 'null') as Draft | null;
    return draft &&
      (draft.version === null || typeof draft.version === 'string') &&
      (draft.campaign === null || Array.isArray(draft.campaign)) &&
      (draft.catalog === null || Array.isArray(draft.catalog))
      ? draft
      : null;
  } catch {
    return null;
  }
}

const campaignExample = {
  offer: 'ProCaps',
  buyer: 'Alex',
  social: 'g1',
  accountSuffix: '892',
  creative: 'Video+2',
  catalogMark: '-c',
  catalogName: 'Video+2_v1_catalog',
  budget: '25',
  gender: 'm',
  age: '45',
  advantagePlus: 'adv+',
  date: '2026-11-30',
  ordinal: '1',
  adRange: '1-3'
} satisfies Record<CampaignNameField, string>;
const catalogExample = {
  creative: 'Video',
  creativeCount: '+2',
  variant: '1',
  ordinal: '1',
  date: '2026-11-30',
  offer: 'ProCaps',
  buyer: 'Alex'
} satisfies Record<CatalogNameField, string>;

const defaultCampaignBlocks: LaunchNameBlock<CampaignNameField>[] = [
  { kind: 'text', text: '[' },
  { kind: 'field', field: 'social' },
  { kind: 'text', text: '-' },
  { kind: 'field', field: 'accountSuffix' },
  { kind: 'text', text: '-' },
  { kind: 'field', field: 'creative' },
  { kind: 'field', field: 'catalogMark' },
  { kind: 'text', text: ']' },
  { kind: 'separator', text: ' ' },
  { kind: 'field', field: 'offer' },
  { kind: 'separator', text: ' ' },
  { kind: 'field', field: 'budget', format: 'usd' },
  { kind: 'separator', text: ' ' },
  { kind: 'field', field: 'gender' },
  { kind: 'field', field: 'age' },
  { kind: 'text', text: '+' },
  { kind: 'separator', text: ' ' },
  { kind: 'field', field: 'advantagePlus' },
  { kind: 'separator', text: ' ' },
  { kind: 'field', field: 'date', format: 'DD/MM' },
  { kind: 'text', text: ' #' },
  { kind: 'field', field: 'ordinal' },
  { kind: 'text', text: '(' },
  { kind: 'field', field: 'adRange' },
  { kind: 'text', text: ')' }
];
const defaultCatalogBlocks: LaunchNameBlock<CatalogNameField>[] = [
  { kind: 'field', field: 'creative' },
  { kind: 'field', field: 'creativeCount' },
  { kind: 'text', text: '_v' },
  { kind: 'field', field: 'variant' },
  { kind: 'text', text: '_catalog' }
];

/**
 * Whether a number of the catalog template stands right against another value (production
 * 2026-12-07): with the variation moved before its «_v», «+1» and «2» read «+12» and «_v» was
 * left without a number. The names still render as the template says; the editor says so.
 */
export function catalogNumbersRunTogether(
  blocks: readonly LaunchNameBlock<CatalogNameField>[]
): boolean {
  const numeric = (block: LaunchNameBlock<CatalogNameField> | undefined) =>
    block?.kind === 'field' && (block.field === 'variant' || block.field === 'ordinal');
  return blocks.some(
    (block, index) =>
      block.kind === 'field' &&
      blocks[index + 1]?.kind === 'field' &&
      (numeric(block) || numeric(blocks[index + 1]))
  );
}

/*
 * Pointer only. dnd-kit's keyboard sensor starts a drag on Space/Enter and swallows the click,
 * so a keyboard user could never open a block's inspector. From the keyboard a block moves with
 * Alt+Arrow (below) or with the inspector's own move buttons.
 */
const templateSensors = [
  PointerSensor.configure({
    activatorElements: source => [source.element],
    activationConstraints: () => [new PointerActivationConstraints.Distance({ value: 4 })],
    preventActivation: event => !(event.target instanceof Element)
  })
];

/** A motion token in milliseconds; the token layer already collapses it under reduced motion. */
function motionMs(token: string): number {
  if (typeof document === 'undefined') return 0;
  const raw = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value)) return 0;
  return raw.endsWith('ms') ? value : value * 1000;
}

/** Why a template cannot be applied, or null when it can. */
function invalidReason(
  blocks: LaunchNameBlock<string>[] | null
): 'launchNameInvalidNoBlocks' | 'launchNameInvalidEmptyText' | null {
  if (blocks === null) return null;
  if (blocks.length === 0) return 'launchNameInvalidNoBlocks';
  if (blocks.some(block => block.kind !== 'field' && block.text.length === 0))
    return 'launchNameInvalidEmptyText';
  return null;
}

const templateBlockCollision: CollisionDetector = ({ dragOperation, droppable }) => {
  if (!droppable.shape) return null;
  const { left, right, top, bottom } = droppable.shape.boundingRectangle;
  const { center } = droppable.shape;
  const point = dragOperation.position.current;
  const outside = Math.hypot(
    Math.max(left - point.x, 0, point.x - right),
    Math.max(top - point.y, 0, point.y - bottom)
  );
  const centerDistance = Math.hypot(point.x - center.x, point.y - center.y);
  return {
    id: droppable.id,
    priority: outside === 0 ? CollisionPriority.High : CollisionPriority.Normal,
    type: CollisionType.Collision,
    value: 1 / (1 + outside + centerDistance / (1 + centerDistance))
  };
};

function SortableNameBlock({
  id,
  index,
  editable,
  kind,
  label,
  active,
  highlighted,
  children,
  onHover,
  onSelect,
  onMove
}: {
  id: string;
  index: number;
  editable: boolean;
  kind: LaunchNameBlock<string>['kind'];
  label: string;
  active: boolean;
  highlighted: boolean;
  children: React.ReactNode;
  onHover: (id: string | null) => void;
  onSelect: (anchor: HTMLElement) => void;
  onMove: (offset: number) => void;
}) {
  const { ref, isDragging } = useSortable({
    id,
    index,
    disabled: !editable,
    collisionDetector: templateBlockCollision,
    transition: { duration: motionMs('--motion-fast') }
  });
  return (
    <button
      type="button"
      ref={ref}
      className="launch-name-block"
      data-kind={kind}
      data-highlighted={highlighted || undefined}
      data-dragging={isDragging || undefined}
      aria-label={label}
      aria-pressed={active}
      disabled={!editable}
      onPointerEnter={() => onHover(id)}
      onPointerLeave={() => onHover(null)}
      onFocus={() => onHover(id)}
      onBlur={() => onHover(null)}
      onClick={event => onSelect(event.currentTarget)}
      onKeyDown={event => {
        if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
          event.preventDefault();
          onMove(event.key === 'ArrowLeft' ? -1 : 1);
        }
      }}
    >
      {children}
    </button>
  );
}

function TemplateEditor<Field extends CampaignNameField | CatalogNameField>({
  title,
  fields,
  example,
  defaultBlocks,
  nameLimit,
  onDragging,
  blocks: stored,
  editable,
  onChange,
  fileName = false,
  closeInspector = 0,
  saved
}: {
  /** A catalog's name is a file's: «/» reads «.» there (catalogFileName). */
  fileName?: boolean;
  title: string;
  fields: readonly Field[];
  example: Record<Field, string>;
  defaultBlocks: LaunchNameBlock<Field>[];
  nameLimit: number;
  onDragging: (active: boolean) => void;
  blocks: LaunchNameBlock<Field>[] | null;
  editable: boolean;
  onChange: (blocks: LaunchNameBlock<Field>[] | null) => void;
  /** Raised when the template is rewritten from outside, so an open block's menu closes. */
  closeInspector?: number;
  /** The template as last applied: back at it, there is no change left to undo. */
  saved: LaunchNameBlock<Field>[] | null;
}) {
  const { t } = useI18n();
  const blocks = stored ?? defaultBlocks;
  const ids = useRef(new WeakMap<LaunchNameBlock<Field>, string>());
  const blockId = (block: LaunchNameBlock<Field>) => {
    const id = ids.current.get(block) ?? crypto.randomUUID();
    ids.current.set(block, id);
    return id;
  };
  const anchor = useRef<HTMLElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const [adding, setAdding] = useState(false);
  const textInput = useRef<HTMLInputElement>(null);
  const splitButton = useRef<HTMLButtonElement>(null);
  const [splitting, setSplitting] = useState(false);
  const [selected, select] = useState<string | null>(null);
  const [inspecting, inspect] = useState(false);
  const [hover, setHover] = useState<string | null>(null);
  // «Поставити номер після «_v»» moved the blocks under an open menu, which stayed over
  // «Відновити типовий шаблон» (1.8.2 QA).
  useEffect(() => {
    inspect(false);
    select(null);
  }, [closeInspector]);
  const [mirror, setMirror] = useState<{ preview: boolean; from: number; to: number } | null>(null);
  const [history, setHistory] = useState<(typeof stored)[]>([]);
  const selectedIndex = blocks.findIndex(block => blockId(block) === selected);
  const current = blocks[selectedIndex];
  const typedAt = useRef(0);
  const dragHome = useRef<Element | null>(null);
  /** Typing in the template line is one step of history per pause, not one per letter. */
  const change = (next: typeof stored, typing = false) => {
    const now = Date.now();
    if (!typing || now - typedAt.current > 1000)
      setHistory(previous => [...previous.slice(-39), stored]);
    typedAt.current = typing ? now : 0;
    onChange(next);
  };
  const undo = () => {
    if (!history.length) return;
    onChange(history[history.length - 1] ?? null);
    setHistory(history.slice(0, -1));
    typedAt.current = 0;
    inspect(false);
    select(null);
  };
  const insert = (block: LaunchNameBlock<Field>) => {
    change([...blocks, block]);
    select(blockId(block));
    setAdding(false);
    requestAnimationFrame(() => {
      anchor.current =
        addButton.current
          ?.closest('section')
          ?.querySelector<HTMLElement>('.launch-name-builder [aria-pressed="true"]') ?? null;
      inspect(Boolean(anchor.current));
    });
  };
  /**
   * A variable put into a text block where its caret is, or over what is selected there (owner,
   * 2026-12-04: «змінні мають сепарувати цю суцільну назву»): the block becomes the text before,
   * the variable and the text after, as the template line does it. With the whole text selected,
   * as it is when the block opens, the variable takes the block's place.
   */
  const split = (field: Field) => {
    if (!current || current.kind !== 'text') return;
    const input = textInput.current;
    const text = current.text;
    const start = Math.min(input?.selectionStart ?? text.length, text.length);
    const end = Math.max(start, Math.min(input?.selectionEnd ?? start, text.length));
    const piece: LaunchNameBlock<Field> = { kind: 'field', field };
    const next = [
      ...blocks.slice(0, selectedIndex),
      ...literalBlocks<Field>(text.slice(0, start)),
      piece,
      ...literalBlocks<Field>(text.slice(end)),
      ...blocks.slice(selectedIndex + 1)
    ];
    setSplitting(false);
    if (next.length > 100) return;
    change(next);
    select(blockId(piece));
    inspect(false);
  };
  const replace = (block: LaunchNameBlock<Field>) => {
    if (!current) return;
    ids.current.set(block, blockId(current));
    change(blocks.map(item => (item === current ? block : item)));
  };
  // Kept between renders: a separator written anew in it keeps its id while the drag stays put.
  const mirrored = useMemo(
    () => mirror && moveLaunchNameBlock(blocks, mirror.from, mirror.to),
    [blocks, mirror]
  );
  const reorder = (from: number, to: number) => {
    if (from === to || to < 0 || to >= blocks.length) return;
    const next = moveLaunchNameBlock(blocks, from, to);
    const same = next.length === blocks.length && next.every((block, at) => block === blocks[at]);
    if (!same) change(next);
    select(blockId(blocks[from]!));
  };
  const step = (from: number, direction: number) =>
    reorder(from, launchNameStep(blocks, from, direction < 0 ? -1 : 1));
  const label = (block: LaunchNameBlock<Field>) =>
    block.kind === 'field'
      ? t(`launchNameField_${block.field}`)
      : block.text === ' '
        ? t('launchNameSpace')
        : block.text;
  const renderBlocks = (preview: boolean) => {
    const list = mirrored && mirror?.preview !== preview ? mirrored : blocks;
    const parts = new Map<number, string>();
    if (preview)
      renderLaunchName(list, example, nameLimit, (index, value) =>
        parts.set(index, fileName ? catalogFileName(value) : value)
      );
    const visibleIndices = [...parts.keys()];
    return (
      <DragDropProvider
        sensors={templateSensors}
        onBeforeDragStart={event => {
          dragHome.current = event.operation.source?.element?.nextElementSibling ?? null;
        }}
        onDragStart={() => {
          onDragging(true);
          inspect(false);
          setAdding(false);
        }}
        onDragOver={event => {
          const { source, target } = event.operation;
          if (!source || !target || !isSortable(target) || source.id === target.id) return;
          const from = blocks.findIndex(block => blockId(block) === source.id);
          if (from >= 0)
            setMirror({
              preview,
              from,
              to: preview ? visibleIndices[target.index]! : target.index
            });
        }}
        onDragEnd={(event, manager) => {
          onDragging(false);
          setMirror(null);
          const source = event.operation.source;
          if (event.canceled || !source || !isSortable(source)) return;
          const landed = source.index;
          /* The drag moved the button and renumbered its neighbours by itself, for a list with
             that one block moved. Ours moves separators too, or nothing at all: both go back to
             what was last drawn, and the new order is drawn from there. */
          const element = source.element;
          if (element && element.nextElementSibling !== dragHome.current)
            element.parentElement?.insertBefore(element, dragHome.current);
          for (const item of manager.registry.droppables)
            if (isSortable(item)) item.sortable.index = item.sortable.initialIndex;
          if (!event.operation.target) return;
          const from = blocks.findIndex(block => blockId(block) === source.id);
          if (from >= 0) reorder(from, preview ? visibleIndices[landed]! : landed);
        }}
      >
        {list.map((block, index) => {
          const id = blockId(block);
          const name = label(block);
          const display =
            block.kind === 'field' && block.field === 'catalogMark' ? t('launchNameMarker') : name;
          const value = parts.get(index);
          if (preview && value === undefined) return null;
          return (
            <SortableNameBlock
              key={id}
              id={id}
              index={preview ? visibleIndices.indexOf(index) : index}
              kind={block.kind}
              editable={editable}
              // Only the builder shows the chosen block: in the preview a one-letter value,
              // tinted and underlined, read as a stray caret (1.8.2 QA).
              active={!preview && selected === id}
              // The preview follows the pointer only: a block whose menu is open keeps its
              // focus, and with it the hover, while the pointer is in the menu (1.8.2 QA).
              highlighted={hover === id && !(preview && inspecting && selected === id)}
              onHover={setHover}
              label={
                preview
                  ? t('launchesPreview') + ' · ' + name
                  : name + (block.kind === 'field' && block.format ? ' · ' + block.format : '')
              }
              onSelect={element => {
                anchor.current = element;
                select(id);
                inspect(true);
              }}
              onMove={offset => step(index, offset)}
            >
              {preview ? value : display}
            </SortableNameBlock>
          );
        })}
      </DragDropProvider>
    );
  };
  const plain = renderLaunchName(blocks, example, nameLimit).name;
  const rendered = fileName ? catalogFileName(plain) : plain;
  return (
    <section className="launch-name-editor" aria-label={title}>
      <div className="launch-name-sample">
        <h3>{t('launchNameExample')}</h3>
        <output className="sr-only" aria-live="polite">
          {rendered || t('launchNameEmpty')}
        </output>
        <div className="launch-name-preview">
          {renderBlocks(true)}
          {!rendered && <span className="text-caption text-ink-muted">{t('launchNameEmpty')}</span>}
        </div>
      </div>
      <LaunchNameTemplateText
        blocks={blocks}
        fields={fields}
        example={example}
        editable={editable}
        labelOf={field =>
          field === 'catalogMark' ? t('launchNameMarker') : label({ kind: 'field', field })
        }
        highlighted={hover === null ? null : blocks.findIndex(block => blockId(block) === hover)}
        onHover={index => setHover(index === null ? null : blockId(blocks[index]!))}
        onChange={next => change(next, true)}
        onUndo={undo}
      />
      <div className="launch-name-builder">
        <h3>{t('launchNameBuilder')}</h3>
        <div className="launch-name-parts">
          {renderBlocks(false)}
          {editable && (
            <Button
              ref={addButton}
              size="sm"
              color="success"
              variant="soft"
              disabled={blocks.length >= 100}
              aria-haspopup="menu"
              aria-expanded={adding}
              onClick={() => setAdding(!adding)}
            >
              <Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} />
              {t('launchNameAddBlock')}
            </Button>
          )}
        </div>
        <DropdownMenu
          open={adding}
          onClose={() => setAdding(false)}
          anchor={addButton}
          label={t('launchNameAddBlock')}
          items={[
            {
              id: 'literal',
              label: t('launchNameLiteral'),
              onSelect: () => insert({ kind: 'text', text: t('launchNameLiteral') })
            },
            {
              id: 'separator',
              label: t('launchNameSeparator'),
              onSelect: () => insert({ kind: 'separator', text: ' ' })
            },
            { heading: t('launchNameFields') },
            ...fields.map(field => ({
              id: field,
              label: t(`launchNameField_${field}`),
              trailing: example[field],
              onSelect: () => insert({ kind: 'field', field })
            }))
          ]}
        />
      </div>
      {editable && (
        <div className="flex flex-wrap items-center gap-2">
          {history.length > 0 && JSON.stringify(stored) !== JSON.stringify(saved) && (
            <Button size="sm" variant="ghost" onClick={undo}>
              <Undo2 size={ICON_SIZE} strokeWidth={ICON_STROKE} />
              {t('launchNameUndo')}
            </Button>
          )}
          {stored && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                change(null);
                inspect(false);
                select(null);
              }}
            >
              {t('launchNameRestoreDefault')}
            </Button>
          )}
        </div>
      )}
      {editable && current && (
        <Popover
          key={selected}
          open={inspecting}
          anchor={anchor}
          frequent
          initialFocus={current.kind === 'field' ? undefined : 'input'}
          onClose={() => inspect(false)}
          label={label(current)}
        >
          <div className="launch-name-inspector">
            <strong>
              {current.kind === 'field'
                ? label(current)
                : t(current.kind === 'text' ? 'launchNameLiteral' : 'launchNameSeparator')}
            </strong>
            {current.kind === 'field' ? (
              <span className="text-caption text-ink-muted">
                {(fileName ? catalogFileName : String)(
                  renderLaunchName([current], example, 2000).name
                )}
              </span>
            ) : (
              <Input
                ref={textInput}
                aria-label={t('launchNameEditBlock')}
                value={current.text}
                maxLength={256}
                onFocus={event => event.currentTarget.select()}
                onChange={event => replace({ ...current, text: event.currentTarget.value })}
              />
            )}
            {current.kind === 'text' && (
              <>
                <Button
                  ref={splitButton}
                  size="sm"
                  variant="outline"
                  aria-haspopup="menu"
                  aria-expanded={splitting}
                  disabled={blocks.length >= 99}
                  onClick={() => setSplitting(!splitting)}
                >
                  <Braces size={ICON_SIZE} strokeWidth={ICON_STROKE} />
                  {t('launchNameInsertVariable')}
                </Button>
                <span className="text-caption text-ink-muted">{t('launchNameSplitHint')}</span>
                <DropdownMenu
                  open={splitting}
                  onClose={() => setSplitting(false)}
                  anchor={splitButton}
                  label={t('launchNameInsertVariable')}
                  items={fields.map(field => ({
                    id: field,
                    label: t(`launchNameField_${field}`),
                    trailing: example[field],
                    onSelect: () => split(field)
                  }))}
                />
              </>
            )}
            {current.kind !== 'field' && (
              <div className="flex gap-1">
                {[' ', '-', '_'].map(sign => (
                  <Button
                    key={sign}
                    size="sm"
                    variant="outline"
                    aria-pressed={current.text === sign}
                    onClick={() => replace({ kind: 'separator', text: sign })}
                  >
                    {sign === ' ' ? t('launchNameSpace') : sign}
                  </Button>
                ))}
              </div>
            )}
            {current.kind === 'field' &&
              (current.field === 'budget' || current.field === 'date') && (
                <div className="flex gap-1">
                  {(current.field === 'date'
                    ? ([undefined, 'DD/MM', 'DD.MM.YYYY'] as const)
                    : ([undefined, 'usd'] as const)
                  ).map(format => (
                    <Button
                      key={format ?? 'original'}
                      size="sm"
                      variant="outline"
                      aria-pressed={current.format === format}
                      onClick={() => replace({ ...current, format })}
                    >
                      {(fileName && format ? catalogFileName(format) : format) ??
                        t('launchNameOriginalFormat')}
                    </Button>
                  ))}
                </div>
              )}
            <div className="flex items-center gap-1">
              <IconButton
                size="sm"
                variant="ghost"
                label={t('launchNameMoveEarlier')}
                disabled={selectedIndex === 0}
                onClick={() => step(selectedIndex, -1)}
              >
                <ArrowLeft size={ICON_SIZE} />
              </IconButton>
              <IconButton
                size="sm"
                variant="ghost"
                label={t('launchNameMoveLater')}
                disabled={selectedIndex === blocks.length - 1}
                onClick={() => step(selectedIndex, 1)}
              >
                <ArrowRight size={ICON_SIZE} />
              </IconButton>
              <IconButton
                size="sm"
                variant="ghost"
                label={t('launchNameRemove')}
                onClick={() => {
                  change(blocks.filter(item => item !== current));
                  inspect(false);
                  select(null);
                }}
              >
                <X size={ICON_SIZE} />
              </IconButton>
            </div>
          </div>
        </Popover>
      )}
    </section>
  );
}

export function LaunchNameSettings({
  teamId,
  actorId = null,
  onApplied,
  initialTab = 'campaign',
  editable,
  onClose
}: {
  teamId: string;
  actorId?: string | null;
  onApplied?: (campaign: Templates['campaign']) => void;
  initialTab?: 'campaign' | 'catalog';
  editable: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [templates, setTemplates] = useState<Templates | null | undefined>();
  const [campaign, setCampaign] = useState<Templates['campaign']>(null);
  const [catalog, setCatalog] = useState<Templates['catalog']>(null);
  const draftKey = `soty:launch-name-draft:${actorId ?? 'local'}:${teamId}`;
  const [restoredDraft, setRestoredDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [draftStored, setDraftStored] = useState<boolean | null>(null);
  const [retry, setRetry] = useState(0);
  /** What the last failure interrupted, so Retry repeats that and not something else. */
  const [failed, setFailed] = useState<'load' | 'save' | null>(null);
  const request = useRef<{ payload: string; key: string } | null>(null);
  /*
   * The catalog name has two templates (1.8.2 feedback: in a team everyone wanted their own):
   * the space's, the shared standard its manager edits as before, and this person's own, kept
   * in this browser and laid over it. «Моя» edits the own one; «Як у просторі» drops it.
   */
  const personalKey = catalogPreferenceKey('name', actorId, teamId);
  const [personalSaved, setPersonalSaved] = useState(() =>
    readPersonalCatalogTemplate(personalKey)
  );
  const [personal, setPersonal] = useState<PersonalCatalogTemplate | null>(personalSaved);
  const [catalogScope, setCatalogScope] = useState<'mine' | 'space'>(() =>
    personalKey && (!editable || personalSaved) ? 'mine' : 'space'
  );
  useEffect(() => {
    let active = true;
    const observation = observeLaunchDefaults('read', 'workspace_names');
    void launchApi.nameTemplates(teamId).then(
      value => {
        if (!active) return;
        setTemplates(value);
        const draft = editable ? readDraft(draftKey) : null;
        setRestoredDraft(draft);
        setCampaign(draft ? draft.campaign : (value?.campaign ?? null));
        setCatalog(draft ? draft.catalog : (value?.catalog ?? null));
        setError(undefined);
        setFailed(null);
        request.current = null;
        observation.finish('success');
      },
      cause => {
        if (!active) return;
        setError(cause);
        setFailed('load');
        observation.finish('failure', cause);
      }
    );
    return () => {
      active = false;
      observation.finish('cancelled');
    };
  }, [teamId, retry, editable, draftKey]);

  const valid =
    (campaign === null || isLaunchNameTemplate(campaign, CAMPAIGN_NAME_FIELDS)) &&
    (catalog === null || isLaunchNameTemplate(catalog, CATALOG_NAME_FIELDS));
  const dirty =
    JSON.stringify([campaign, catalog]) !==
    JSON.stringify([templates?.campaign ?? null, templates?.catalog ?? null]);
  /** What «Моя» starts from while the person has none: the space's template as saved. */
  const personalBase = templates?.catalog ?? defaultCatalogBlocks;
  const personalValid = personal === null || isLaunchNameTemplate(personal, CATALOG_NAME_FIELDS);
  const personalDirty = JSON.stringify(personal) !== JSON.stringify(personalSaved);
  const mine = catalogScope === 'mine' && personalKey !== null;
  /** One equal to the space's is no template of one's own: it would stop following the space. */
  const changePersonal = (blocks: LaunchNameBlock<CatalogNameField>[] | null) =>
    setPersonal(
      JSON.stringify(blocks ?? defaultCatalogBlocks) === JSON.stringify(personalBase)
        ? null
        : (blocks ?? [...defaultCatalogBlocks])
    );
  const shownCatalog = mine ? (personal ?? personalBase) : (catalog ?? defaultCatalogBlocks);

  const versionConflict = failed === 'save' && teamErrorCodeOf(error) === 'LAUNCH_VERSION_CONFLICT';
  const conflict =
    versionConflict ||
    (restoredDraft !== null && restoredDraft.version !== (templates?.version ?? null) && dirty);
  const invalid = [
    { part: t('launchNameCampaign'), reason: invalidReason(campaign) },
    { part: t('launchNameCatalog'), reason: invalidReason(catalog) },
    { part: t('launchNameCatalog'), reason: invalidReason(personal) }
  ].find(entry => entry.reason !== null);
  const clearDraft = () => {
    try {
      sessionStorage.removeItem(draftKey);
    } catch {
      // Storage can be disabled independently of saving settings.
    }
  };
  const updateDraft = (nextCampaign: Draft['campaign'], nextCatalog: Draft['catalog']) => {
    setDraftStored(null);
    setCampaign(nextCampaign);
    setCatalog(nextCatalog);
    if (
      JSON.stringify([nextCampaign, nextCatalog]) ===
      JSON.stringify([templates?.campaign ?? null, templates?.catalog ?? null])
    ) {
      clearDraft();
      setRestoredDraft(null);
      return;
    }
    try {
      sessionStorage.setItem(
        draftKey,
        JSON.stringify({
          version: restoredDraft ? restoredDraft.version : (templates?.version ?? null),
          campaign: nextCampaign,
          catalog: nextCatalog
        } satisfies Draft)
      );
      setDraftStored(true);
    } catch {
      setDraftStored(false);
    }
  };

  /**
   * Take the space's current version and put this draft on top of it: the server's newer
   * template is read again, the edits on screen stay, and Apply targets the new version.
   */
  const keepDraft = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const latest = await launchApi.nameTemplates(teamId);
      const version = latest?.version ?? null;
      setTemplates(latest);
      setRestoredDraft(null);
      setError(undefined);
      setFailed(null);
      request.current = null;
      try {
        sessionStorage.setItem(
          draftKey,
          JSON.stringify({ version, campaign, catalog } satisfies Draft)
        );
      } catch {
        // Storage can be disabled independently of saving settings.
      }
    } catch (cause) {
      setError(cause);
      setFailed('load');
    } finally {
      setBusy(false);
    }
  };

  const spaceBlocked = !dirty || !valid || conflict;
  const save = async () => {
    if (busy || templates === undefined) return;
    const spaceChanged = editable && !spaceBlocked;
    if (personalDirty && personalValid) {
      savePersonalCatalogTemplate(personalKey, personal);
      setPersonalSaved(personal);
      if (!spaceChanged) {
        clearDraft();
        // The launches and quick catalogs on screen read the names again; the space's campaign
        // template is the saved one, unchanged.
        onApplied?.(templates?.campaign ?? null);
        onClose();
        return;
      }
    }
    if (!spaceChanged) return;
    const payload = JSON.stringify([templates?.version, campaign, catalog]);
    if (request.current?.payload !== payload)
      request.current = { payload, key: crypto.randomUUID() };
    setBusy(true);
    setError(undefined);
    const observation = observeLaunchDefaults('save', 'workspace_names', request.current.key);
    try {
      await launchApi.setNameTemplates(teamId, templates?.version ?? null, request.current.key, {
        campaign,
        catalog
      });
      observation.finish('success');
      clearDraft();
      onApplied?.(campaign);
      onClose();
    } catch (cause) {
      setError(cause);
      setFailed('save');
      observation.finish('failure', cause);
    } finally {
      setBusy(false);
    }
  };

  const panelPrefix = useId();
  const [dragging, setDragging] = useState(false);
  const [templateTab, setTemplateTab] = useState(initialTab);
  const [variantFixed, setVariantFixed] = useState(0);
  return (
    <Modal
      title={t('launchNameSettings')}
      knowledgePlace="launch-names"
      closeOnEscape={!dragging}
      className="launch-name-modal"
      size="lg"
      onClose={() => !busy && onClose()}
      footer={
        (editable || personalKey) && templates !== undefined ? (
          <>
            {(dirty || personalDirty) && invalid?.reason ? (
              <span role="status" className="mr-auto text-caption text-ink-muted">
                {t(invalid.reason, { part: invalid.part })}
              </span>
            ) : (
              // «Чернетку збережено» beside «Скасувати» read as the template being saved
              // (1.8.2 QA); only a draft that could not be kept is worth a word.
              dirty &&
              draftStored === false && (
                <span role="status" className="mr-auto text-caption text-ink-muted">
                  {t('launchNameDraftFailed')}
                </span>
              )
            )}
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                clearDraft();
                onClose();
              }}
            >
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={
                busy ||
                (!personalDirty && !dirty) ||
                (personalDirty && !personalValid) ||
                (dirty && (!editable || !valid || conflict))
              }
              onClick={() => void save()}
            >
              {t('launchNameApply')}
            </Button>
          </>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-4 px-2">
        {editable && conflict ? (
          <Alert
            color="warning"
            live="status"
            action={
              <Button size="sm" disabled={busy} onClick={() => void keepDraft()}>
                {t('launchNameKeepDraft')}
              </Button>
            }
          >
            {t('launchNameDraftConflict')}
          </Alert>
        ) : (
          restoredDraft &&
          dirty &&
          draftStored === null && (
            <p role="status" className="text-caption text-ink-muted">
              {t('launchNameDraftRestored')}
            </p>
          )
        )}
        {error !== undefined && !versionConflict && (
          <Alert
            color="error"
            live="alert"
            action={
              <Button
                size="sm"
                disabled={busy}
                onClick={() => (failed === 'save' ? void save() : setRetry(value => value + 1))}
              >
                {t('retry')}
              </Button>
            }
          >
            {teamErrorMessageFor(error, t)}
          </Alert>
        )}
        {templates === undefined && error === undefined && (
          <p role="status">{t('launchesDefaultsLoading')}</p>
        )}
        {templates !== undefined && (
          <>
            <Tabs
              value={templateTab}
              onChange={setTemplateTab}
              panelId={id => `${panelPrefix}-${id}`}
              label={t('launchNameSettings')}
              items={[
                { id: 'campaign', label: t('launchNameCampaign') },
                { id: 'catalog', label: t('launchNameCatalog') }
              ]}
            />
            <div
              role="tabpanel"
              id={`${panelPrefix}-campaign`}
              aria-label={t('launchNameCampaign')}
              hidden={templateTab !== 'campaign'}
            >
              <TemplateEditor
                title={t('launchNameCampaign')}
                onDragging={setDragging}
                nameLimit={2000}
                fields={CAMPAIGN_NAME_FIELDS}
                example={campaignExample}
                defaultBlocks={defaultCampaignBlocks}
                blocks={campaign}
                saved={templates?.campaign ?? null}
                editable={editable && !busy}
                onChange={blocks => updateDraft(blocks, catalog)}
              />
            </div>
            <div
              role="tabpanel"
              id={`${panelPrefix}-catalog`}
              aria-label={t('launchNameCatalog')}
              hidden={templateTab !== 'catalog'}
            >
              {personalKey && (
                <div className="mb-3 flex flex-wrap items-center gap-2">
                  <SegmentedControl
                    size="sm"
                    label={t('launchNameCatalog')}
                    value={mine ? 'mine' : 'space'}
                    disabled={busy}
                    options={[
                      { value: 'mine', label: t('launchNameCatalogMine') },
                      { value: 'space', label: t('launchNameCatalogSpace') }
                    ]}
                    onChange={setCatalogScope}
                  />
                  {mine && personal && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => setPersonal(null)}
                    >
                      {t('launchNameCatalogAsSpace')}
                    </Button>
                  )}
                </div>
              )}
              {!shownCatalog.some(
                block => block.kind === 'field' && block.field === 'creative'
              ) && (
                // Names are free text, so nothing breaks — but every catalog would be called
                // the same and the owner could no longer tell them apart (079 UI review).
                <Alert color="warning" live="status" className="mb-3">
                  {t('launchNameCatalogWithoutCreative')}
                </Alert>
              )}
              {catalogNumbersRunTogether(shownCatalog) && (
                <Alert color="warning" live="status" className="mb-3">
                  {t('launchNameCatalogNumbersRunTogether')}
                </Alert>
              )}
              {catalogVariantMisplaced(shownCatalog) && (
                <Alert
                  color="warning"
                  live="status"
                  className="mb-3"
                  action={
                    (mine || editable) && !busy ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          if (mine) changePersonal(catalogVariantAfterMarker(shownCatalog));
                          else updateDraft(campaign, catalogVariantAfterMarker(shownCatalog));
                          setVariantFixed(count => count + 1);
                        }}
                      >
                        {t('launchNameCatalogVariantFix')}
                      </Button>
                    ) : undefined
                  }
                >
                  {t('launchNameCatalogVariantAfterMarker', {
                    example: catalogFileName(
                      renderLaunchName(shownCatalog, catalogExample, 512).name
                    )
                  })}
                </Alert>
              )}
              <TemplateEditor
                // Each template keeps its own undo history and open block.
                key={mine ? 'mine' : 'space'}
                title={t('launchNameCatalog')}
                fileName
                onDragging={setDragging}
                nameLimit={512}
                fields={CATALOG_NAME_FIELDS}
                example={
                  initialTab === 'catalog'
                    ? {
                        ...catalogExample,
                        offer: '',
                        buyer: '',
                        date: localDay(Date.now())
                      }
                    : catalogExample
                }
                defaultBlocks={defaultCatalogBlocks}
                blocks={mine ? (personal ?? templates?.catalog ?? null) : catalog}
                saved={
                  mine
                    ? (personalSaved ?? templates?.catalog ?? null)
                    : (templates?.catalog ?? null)
                }
                editable={(mine || editable) && !busy}
                closeInspector={variantFixed}
                onChange={blocks => (mine ? changePersonal(blocks) : updateDraft(campaign, blocks))}
              />
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
