import { useEffect, useId, useRef, useState } from 'react';
import {
  CAMPAIGN_NAME_FIELDS,
  CATALOG_NAME_FIELDS,
  launchCampaignName,
  productCatalogName,
  renderLaunchName,
  type CampaignNameField,
  type CatalogNameField,
  type LaunchNameBlock
} from '@video-compressor/shared';
import { observeLaunchDefaults } from '../../analytics/launch-defaults';
import { launchApi } from '../../api/team';
import { Button, Chip, DropdownMenu, Input, Modal, Tabs } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { teamErrorMessageFor } from '../errors';

type Templates = NonNullable<Awaited<ReturnType<typeof launchApi.nameTemplates>>>;
const campaignExample = {
  offer: 'ProCaps',
  buyer: 'Alex',
  social: 'g1',
  accountSuffix: '892',
  creative: 'Video+2',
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

function TemplateEditor<Field extends CampaignNameField | CatalogNameField>({
  title,
  fields,
  example,
  defaultName,
  blocks,
  editable,
  onChange
}: {
  title: string;
  fields: readonly Field[];
  example: Record<Field, string>;
  defaultName: string;
  blocks: LaunchNameBlock<Field>[] | null;
  editable: boolean;
  onChange: (blocks: LaunchNameBlock<Field>[] | null) => void;
}) {
  const { t } = useI18n();
  const dragSource = useRef<number | null>(null);
  const fieldMenu = useRef<HTMLButtonElement>(null);
  const [showFields, setShowFields] = useState(false);
  const [text, setText] = useState('');
  const [withoutOffer, setWithoutOffer] = useState(false);
  const values = withoutOffer ? { ...example, offer: undefined } : example;
  const rendered = blocks ? renderLaunchName(blocks, values, 2000).name : defaultName;
  const insert = (block: LaunchNameBlock<Field>) => onChange([...(blocks ?? []), block]);
  const reorder = (from: number, to: number) => {
    if (!blocks || from === to || to < 0 || to >= blocks.length) return;
    const updated = [...blocks];
    updated.splice(to, 0, updated.splice(from, 1)[0]!);
    onChange(updated);
  };
  return (
    <section className="flex min-w-0 flex-col gap-3" aria-label={title}>
      <div className="flex flex-wrap gap-2">
        {blocks?.map((block, index) => {
          const label =
            block.kind === 'field'
              ? t(`launchNameField_${block.field}`)
              : block.text.replaceAll(' ', '␣');
          return (
            <Chip
              key={index}
              draggable={editable}
              onDragStart={event => {
                dragSource.current = index;
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', String(index));
              }}
              onDragEnd={() => (dragSource.current = null)}
              onDragOver={event => {
                if (editable && dragSource.current !== null) event.preventDefault();
              }}
              onDrop={event => {
                event.preventDefault();
                if (editable && dragSource.current !== null) reorder(dragSource.current, index);
                dragSource.current = null;
              }}
              onKeyDown={event => {
                if (!editable || !event.altKey) return;
                if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                  event.preventDefault();
                  reorder(index, index + (event.key === 'ArrowLeft' ? -1 : 1));
                }
              }}
              onRemove={
                editable
                  ? () => {
                      const rest = blocks.filter((_, slot) => slot !== index);
                      onChange(rest.length ? rest : null);
                    }
                  : undefined
              }
              removeLabel={`${t('launchNameRemove')} ${label}`}
            >
              {label}
              {block.kind === 'field' && block.format ? ` · ${block.format}` : ''}
            </Chip>
          );
        })}
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-caption font-medium">{t('launchesPreview')}</span>
        <output
          className="block break-words rounded-md border px-4 py-3 text-body font-medium"
          aria-live="polite"
        >
          {rendered || t('launchNameEmpty')}
        </output>
      </div>
      <Button
        className="self-start"
        size="sm"
        variant="ghost"
        aria-pressed={withoutOffer}
        onClick={() => setWithoutOffer(value => !value)}
      >
        {withoutOffer ? t('launchNameWithOffer') : t('launchNameWithoutOffer')}
      </Button>
      {editable && (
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
          <div className="flex flex-wrap items-center gap-2">
            <Input
              width="narrow"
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
            <Button size="sm" variant="ghost" disabled={!blocks} onClick={() => onChange(null)}>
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
  editable,
  onClose
}: {
  teamId: string;
  editable: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [templates, setTemplates] = useState<Templates | null | undefined>();
  const [campaign, setCampaign] = useState<Templates['campaign']>(null);
  const [catalog, setCatalog] = useState<Templates['catalog']>(null);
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
        setCampaign(value?.campaign ?? null);
        setCatalog(value?.catalog ?? null);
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
  }, [teamId, retry]);

  const save = async () => {
    if (busy || templates === undefined || !editable) return;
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
      size="lg"
      onClose={() => !busy && onClose()}
      footer={
        editable && templates !== undefined ? (
          <>
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              {t('cancel')}
            </Button>
            <Button variant="primary" disabled={busy} onClick={() => void save()}>
              {t('launchNameSave')}
            </Button>
          </>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-4 p-4">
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
                blocks={campaign}
                editable={editable && !busy}
                onChange={setCampaign}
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
                blocks={catalog}
                editable={editable && !busy}
                onChange={setCatalog}
              />
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
