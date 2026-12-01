import { CollisionPriority, CollisionType, type CollisionDetector } from '@dnd-kit/abstract';
import { KeyboardSensor, PointerActivationConstraints, PointerSensor } from '@dnd-kit/dom';
import { DragDropProvider } from '@dnd-kit/react';
import { isSortable, useSortable } from '@dnd-kit/react/sortable';
import { ArrowLeft, ArrowRight, GripVertical, X } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useEffect, useId, useRef, useState } from 'react';
import {
  CAMPAIGN_NAME_FIELDS,
  CATALOG_NAME_FIELDS,
  isLaunchNameTemplate,
  launchCampaignName,
  productCatalogName,
  renderLaunchName,
  type CampaignNameField,
  type CatalogNameField,
  type LaunchNameBlock
} from '@video-compressor/shared';
import { observeLaunchDefaults } from '../../analytics/launch-defaults';
import { launchApi } from '../../api/team';
import {
  Button,
  Chip,
  DropdownMenu,
  IconButton,
  Input,
  Modal,
  Tabs
} from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { teamErrorMessageFor } from '../errors';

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

const fieldColors = {
  social: 'info',
  accountSuffix: 'info',
  buyer: 'info',
  offer: 'success',
  catalogMark: 'success',
  catalogName: 'success',
  budget: 'primary',
  date: 'info',
  ordinal: 'warning',
  adRange: 'warning',
  variant: 'warning'
} as const satisfies Partial<Record<CampaignNameField | CatalogNameField, string>>;

const templateSensors = [
  PointerSensor.configure({
    activatorElements: source => [source.element],
    activationConstraints: () => [new PointerActivationConstraints.Distance({ value: 5 })],
    preventActivation: event => !(event.target instanceof Element)
  }),
  KeyboardSensor
];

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
  children
}: {
  id: string;
  index: number;
  editable: boolean;
  kind: LaunchNameBlock<string>['kind'];
  label: string;
  children: React.ReactNode;
}) {
  const reducedMotion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const sortable = useSortable({
    id,
    index,
    disabled: !editable,
    collisionDetector: templateBlockCollision,
    transition: { duration: reducedMotion ? 0 : 200 }
  });
  return (
    <div
      ref={sortable.ref}
      className="launch-name-block"
      data-kind={kind}
      data-editable={editable || undefined}
      data-dragging={sortable.isDragging || undefined}
      data-drop-target={sortable.isDropTarget || undefined}
    >
      {editable && (
        <IconButton
          ref={sortable.handleRef}
          label={label}
          size="sm"
          title=""
          className="launch-name-grip"
        >
          <GripVertical size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      )}
      {children}
    </div>
  );
}

function TemplateEditor<Field extends CampaignNameField | CatalogNameField>({
  title,
  fields,
  example,
  defaultName,
  defaultBlocks,
  blocks,
  editable,
  onChange
}: {
  title: string;
  fields: readonly Field[];
  example: Record<Field, string>;
  defaultName: string;
  defaultBlocks: LaunchNameBlock<Field>[];
  blocks: LaunchNameBlock<Field>[] | null;
  editable: boolean;
  onChange: (blocks: LaunchNameBlock<Field>[] | null) => void;
}) {
  const { t } = useI18n();
  const blockIds = useRef(new WeakMap<LaunchNameBlock<Field>, string>());
  const blockId = (block: LaunchNameBlock<Field>) => {
    const existing = blockIds.current.get(block);
    if (existing) return existing;
    const id = crypto.randomUUID();
    blockIds.current.set(block, id);
    return id;
  };
  const [selected, setSelected] = useState<number | null>(null);
  const selectedBlock = selected === null ? undefined : blocks?.[selected];
  const replaceSelectedBlock = (updated: LaunchNameBlock<Field>) => {
    if (selected === null || !selectedBlock || !blocks) return;
    blockIds.current.set(updated, blockId(selectedBlock));
    onChange(blocks.map((block, index) => (index === selected ? updated : block)));
  };
  const fieldMenu = useRef<HTMLButtonElement>(null);
  const [showFields, setShowFields] = useState(false);
  const [text, setText] = useState('');
  const rendered = blocks ? renderLaunchName(blocks, example, 2000).name : defaultName;
  const insert = (block: LaunchNameBlock<Field>) => {
    setSelected(blocks?.length ?? 0);
    onChange([...(blocks ?? []), block]);
  };
  const reorder = (from: number, to: number) => {
    if (!blocks || from === to || to < 0 || to >= blocks.length) return;
    const updated = [...blocks];
    updated.splice(to, 0, updated.splice(from, 1)[0]!);
    onChange(updated);
    setSelected(to);
  };
  const renderBlocks = (preview: boolean) => (
    <DragDropProvider
      sensors={templateSensors}
      onDragEnd={event => {
        const source = event.operation.source;
        if (event.canceled || !source || !isSortable(source) || !blocks) return;
        const from = blocks.findIndex(block => blockId(block) === source.id);
        if (from >= 0) reorder(from, source.index);
      }}
    >
      {blocks?.map((block, index) => {
        const label =
          block.kind === 'field'
            ? t(`launchNameField_${block.field}`)
            : block.text.replaceAll(' ', '␣');
        return (
          <SortableNameBlock
            key={blockId(block)}
            id={blockId(block)}
            index={index}
            editable={editable}
            kind={block.kind}
            label={`${t('launchNameReorderBlock')} ${label}`}
          >
            <Chip
              selected={selected === index}
              size="sm"
              color={
                block.kind === 'field'
                  ? (fieldColors[block.field as keyof typeof fieldColors] ?? 'secondary')
                  : 'neutral'
              }
              className="launch-name-token"
              title={label}
              onSelect={editable ? () => setSelected(index) : undefined}
              onKeyDown={event => {
                if (!editable || !event.altKey) return;
                if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                  event.preventDefault();
                  reorder(index, index + (event.key === 'ArrowLeft' ? -1 : 1));
                }
              }}
            >
              {preview ? (
                <>
                  <span className="sr-only">
                    {t('launchesPreview')} · {label}
                  </span>
                  <span aria-hidden="true">
                    {block.kind === 'field'
                      ? renderLaunchName([block], example, 2000).name || label
                      : block.text || ' '}
                  </span>
                </>
              ) : (
                <>
                  {label || '␣'}
                  {block.kind === 'field' && block.format ? ` · ${block.format}` : ''}
                </>
              )}
            </Chip>
          </SortableNameBlock>
        );
      })}
    </DragDropProvider>
  );
  return (
    <section className="flex min-w-0 flex-col gap-3" aria-label={title}>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <span className="text-caption font-medium">{t('launchesPreview')}</span>
          {editable && Boolean(blocks?.length) && (
            <span className="text-caption text-ink-muted">{t('launchNamePreviewHint')}</span>
          )}
        </div>
        <div className="launch-name-preview flex flex-wrap items-center rounded-sm border px-3 py-2">
          <output
            className={blocks?.length ? 'sr-only' : 'break-words text-body font-medium'}
            aria-live="polite"
          >
            {rendered || t('launchNameEmpty')}
          </output>
          {blocks?.length ? renderBlocks(true) : null}
        </div>
        {!blocks?.length && editable && (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => onChange(defaultBlocks)}>
              {t('launchNameEditDefault')}
            </Button>
          </div>
        )}
        {Boolean(blocks?.length) && (
          <div className="launch-name-builder flex flex-col gap-2">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <span className="text-caption font-medium">{t('launchNameBuilder')}</span>
              {editable && (
                <span className="text-caption text-ink-muted">{t('launchNameBlockHint')}</span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1">{renderBlocks(false)}</div>
          </div>
        )}
        {editable && selected !== null && selectedBlock && (
          <div className="launch-name-inspector flex flex-wrap items-center gap-2">
            {selectedBlock.kind !== 'field' && (
              <Input
                aria-label={t('launchNameEditBlock')}
                value={selectedBlock.text}
                maxLength={256}
                onChange={event =>
                  replaceSelectedBlock({ ...selectedBlock, text: event.currentTarget.value })
                }
              />
            )}
            {selectedBlock.kind === 'field' &&
              (selectedBlock.field === 'date' || selectedBlock.field === 'budget') && (
                <div
                  role="group"
                  aria-label={t('launchNameBlockFormat')}
                  className="flex flex-wrap gap-1"
                >
                  {(selectedBlock.field === 'date'
                    ? ([undefined, 'DD/MM', 'DD.MM.YYYY'] as const)
                    : ([undefined, 'usd'] as const)
                  ).map(format => (
                    <Button
                      key={format ?? 'original'}
                      size="sm"
                      variant="outline"
                      aria-pressed={selectedBlock.format === format}
                      onClick={() => replaceSelectedBlock({ ...selectedBlock, format })}
                    >
                      {format === 'usd' ? '$ USD' : (format ?? t('launchNameOriginalFormat'))}
                    </Button>
                  ))}
                </div>
              )}
            <IconButton
              size="sm"
              variant="ghost"
              label={t('launchNameMoveEarlier')}
              title=""
              disabled={selected === 0}
              onClick={() => reorder(selected, selected - 1)}
            >
              <ArrowLeft size={ICON_SIZE} strokeWidth={ICON_STROKE} />
            </IconButton>
            <IconButton
              size="sm"
              variant="ghost"
              label={t('launchNameMoveLater')}
              title=""
              disabled={selected === blocks!.length - 1}
              onClick={() => reorder(selected, selected + 1)}
            >
              <ArrowRight size={ICON_SIZE} strokeWidth={ICON_STROKE} />
            </IconButton>
            <IconButton
              size="sm"
              variant="ghost"
              label={t('launchNameRemove')}
              onClick={() => {
                setSelected(null);
                const remaining = blocks!.filter((_, index) => index !== selected);
                onChange(remaining.length ? remaining : null);
              }}
            >
              <X size={ICON_SIZE} strokeWidth={ICON_STROKE} />
            </IconButton>
          </div>
        )}
      </div>
      {editable && blocks && (
        <>
          <div>
            <Button
              ref={fieldMenu}
              size="sm"
              variant="outline"
              aria-haspopup="menu"
              aria-expanded={showFields}
              disabled={(blocks?.length ?? 0) >= 100}
              onClick={() => setShowFields(value => !value)}
            >
              {t('launchNameAddField')}
            </Button>
            <DropdownMenu
              open={showFields}
              onClose={() => setShowFields(false)}
              anchor={fieldMenu}
              label={t('launchNameAddField')}
              items={[
                ...fields.map(field => ({
                  id: field,
                  label: t(`launchNameField_${field}`),
                  trailing: example[field],
                  onSelect: () => insert({ kind: 'field', field })
                })),
                ...(fields.includes('date' as Field)
                  ? (['DD/MM', 'DD.MM.YYYY'] as const).map(format => ({
                      id: format,
                      label: `${t('launchNameField_date')} · ${format}`,
                      onSelect: () => insert({ kind: 'field', field: 'date' as Field, format })
                    }))
                  : []),
                ...(fields.includes('budget' as Field)
                  ? [
                      {
                        id: 'budget-usd',
                        label: `${t('launchNameField_budget')} · USD`,
                        onSelect: () =>
                          insert({ kind: 'field', field: 'budget' as Field, format: 'usd' })
                      }
                    ]
                  : [])
              ]}
            />
          </div>
          <div className="launch-name-add-text flex flex-wrap items-center gap-2">
            <Input
              aria-label={t('launchNameLiteral')}
              placeholder={t('launchNameLiteral')}
              value={text}
              maxLength={256}
              onChange={event => setText(event.currentTarget.value)}
            />
            {(['text', 'separator'] as const).map(kind => (
              <Button
                key={kind}
                size="sm"
                variant="outline"
                disabled={!text || (blocks?.length ?? 0) >= 100}
                onClick={() => {
                  insert({ kind, text });
                  setText('');
                }}
              >
                {t(kind === 'text' ? 'launchNameAddText' : 'launchNameAddSeparator')}
              </Button>
            ))}
            <Button
              size="sm"
              variant="ghost"
              disabled={!blocks}
              onClick={() => {
                setSelected(null);
                onChange(null);
              }}
            >
              {t('launchNameRestoreDefault')}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

export function LaunchNameSettings({
  teamId,
  actorId = null,
  editable,
  onClose
}: {
  teamId: string;
  actorId?: string | null;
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
  const [retry, setRetry] = useState(0);
  const request = useRef<{ payload: string; key: string } | null>(null);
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
        request.current = null;
        observation.finish('success');
      },
      cause => {
        if (!active) return;
        setError(cause);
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

  const conflict =
    restoredDraft !== null && restoredDraft.version !== (templates?.version ?? null) && dirty;
  const clearDraft = () => {
    try {
      sessionStorage.removeItem(draftKey);
    } catch {
      // Storage can be disabled independently of saving settings.
    }
  };
  const updateDraft = (nextCampaign: Draft['campaign'], nextCatalog: Draft['catalog']) => {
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
    } catch {
      // Keep the edit in memory if the browser rejects draft storage.
    }
  };

  const save = async () => {
    if (busy || templates === undefined || !editable || !dirty || !valid || conflict) return;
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
      onClose();
    } catch (cause) {
      setError(cause);
      observation.finish('failure', cause);
    } finally {
      setBusy(false);
    }
  };

  const panelPrefix = useId();
  const [templateTab, setTemplateTab] = useState<'campaign' | 'catalog'>('campaign');
  return (
    <Modal
      title={t('launchNameSettings')}
      className="launch-name-modal"
      size="lg"
      onClose={() => !busy && onClose()}
      footer={
        editable && templates !== undefined ? (
          <>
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
              disabled={busy || !dirty || !valid || conflict}
              onClick={() => void save()}
            >
              {t('launchNameSave')}
            </Button>
          </>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-4 px-2">
        {restoredDraft && dirty && (
          <p role="status" className="text-caption text-ink-muted">
            {t(conflict ? 'launchNameDraftConflict' : 'launchNameDraftRestored')}
          </p>
        )}
        {error !== undefined && (
          <div role="alert" className="flex flex-wrap items-center gap-2">
            {teamErrorMessageFor(error, t)}
            <Button size="sm" disabled={busy} onClick={() => setRetry(value => value + 1)}>
              {t('retry')}
            </Button>
          </div>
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
                fields={CAMPAIGN_NAME_FIELDS}
                example={campaignExample}
                defaultName={launchCampaignName(
                  {
                    launchDate: '2026-11-30',
                    creativeAlias: 'Video+2',
                    method: 'catalog',
                    gender: 'M',
                    age: 45,
                    advantagePlus: true
                  },
                  { social: 'g1', agentId: '892', offer: 'ProCaps' },
                  { budget: 25, ordinal: 1, adStart: 1, adEnd: 3 }
                )}
                defaultBlocks={defaultCampaignBlocks}
                blocks={campaign}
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
              <TemplateEditor
                title={t('launchNameCatalog')}
                fields={CATALOG_NAME_FIELDS}
                example={catalogExample}
                defaultName={productCatalogName('Video.mp4', 1, 2)}
                defaultBlocks={defaultCatalogBlocks}
                blocks={catalog}
                editable={editable && !busy}
                onChange={blocks => updateDraft(campaign, blocks)}
              />
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
