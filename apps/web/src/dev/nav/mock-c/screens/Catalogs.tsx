import { useId, useState } from 'react';
import { Package, Plus, RefreshCw, Rocket } from 'lucide-react';
import { Button, Chip, FormField, Input, Progress, Select } from '../../../../components/ui';
import { ICON_SIZE, ICON_STROKE } from '../../../../components/icons';
import type { ProtoNav } from '../../model';
import { PageBar } from '../../shared/index';
import { closeOver, NEW } from '../nav';
import { count, Facts, FormModal, ListTable, Nothing, PlaceLink } from '../parts';
import { changeSpace, newId, record, useSpaceData } from '../store';
import type { CatalogItem, SpaceData } from '../store';

const SCHEDULES = ['щодня 09:00', 'щогодини', 'щотижня', 'вручну'];
const TONE = { Готовий: 'success', Оновлюється: 'info', Помилка: 'error' } as const;

function State({ item }: { item: CatalogItem }) {
  return (
    <Chip size="xs" variant="soft" color={TONE[item.state]}>
      {item.state}
    </Chip>
  );
}

function patchCatalog(spaceId: string, id: string, patch: Partial<CatalogItem>): void {
  changeSpace(spaceId, data => ({
    ...data,
    catalogs: data.catalogs.map(item => (item.id === id ? { ...item, ...patch } : item))
  }));
}

function NewCatalog({ nav, data }: { nav: ProtoNav; data: SpaceData }) {
  const id = useId();
  const [name, setName] = useState('');
  const [products, setProducts] = useState('200');
  const [schedule, setSchedule] = useState(data.settings.catalogSchedule);
  const taken = data.catalogs.some(item => item.name === name.trim());
  return (
    <FormModal
      title="Новий каталог"
      submit="Створити"
      disabled={!name.trim() || taken}
      onClose={() => closeOver(nav)}
      onSubmit={() => {
        const item: CatalogItem = {
          id: newId('c'),
          name: name.trim(),
          products: Number(products),
          schedule,
          updated: 'щойно',
          state: 'Оновлюється',
          progress: 0
        };
        changeSpace(nav.spaceId, now => ({
          ...now,
          catalogs: [item, ...now.catalogs],
          ...record(now, `Новий каталог «${item.name}»`)
        }));
        nav.to({ place: 'catalogs', sub: item.id }, true);
      }}
    >
      <FormField label="Назва" htmlFor={id} error={taken ? 'Така назва вже є' : undefined}>
        <Input
          id={id}
          value={name}
          maxLength={40}
          onChange={event => setName(event.target.value)}
        />
      </FormField>
      <FormField label="Товарів">
        <Select
          aria-label="Товарів"
          value={products}
          onChange={setProducts}
          options={['100', '200', '400', '1000'].map(value => ({ value, label: value }))}
        />
      </FormField>
      <FormField label="Оновлення">
        <Select
          aria-label="Оновлення"
          value={schedule}
          onChange={setSchedule}
          options={SCHEDULES.map(value => ({ value, label: value }))}
        />
      </FormField>
    </FormModal>
  );
}

function CatalogPage({ nav, data, item }: { nav: ProtoNav; data: SpaceData; item: CatalogItem }) {
  const runs = data.launches.filter(launch => launch.catalog === item.name);
  return (
    <div className="np-place">
      <PageBar title={item.name}>
        <Button
          size="sm"
          variant="outline"
          disabled={item.progress !== undefined}
          leading={<RefreshCw size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
          onClick={() => patchCatalog(nav.spaceId, item.id, { state: 'Оновлюється', progress: 0 })}
        >
          Оновити
        </Button>
        <Button
          size="sm"
          color="primary"
          leading={<Rocket size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
          onClick={() => nav.go('launches', `${NEW}:${item.id}`)}
        >
          Запустити
        </Button>
      </PageBar>
      <div className="np-page-body">
        <div className="np-c-detail">
          <div className="np-c-detail-progress">
            <State item={item} />
            <Progress
              value={item.progress === undefined ? 100 : Math.round(item.progress)}
              size="sm"
              label="Оновлення"
              color={TONE[item.state]}
            />
          </div>
          <FormField label="Оновлення">
            <Select
              aria-label="Оновлення"
              value={item.schedule}
              onChange={schedule => patchCatalog(nav.spaceId, item.id, { schedule })}
              options={[...new Set([item.schedule, ...SCHEDULES])].map(value => ({
                value,
                label: value
              }))}
            />
          </FormField>
          <Facts
            items={[
              ['Товарів', item.products.toLocaleString('uk-UA')],
              ['Оновлено', item.updated],
              [
                'Запуски',
                runs.length === 0 ? (
                  '0'
                ) : (
                  <span className="np-c-links">
                    {runs.map(launch => (
                      <PlaceLink
                        key={launch.id}
                        nav={nav}
                        place="launches"
                        sub={launch.id}
                        className="np-c-link"
                      >
                        {launch.name}
                      </PlaceLink>
                    ))}
                  </span>
                )
              ]
            ]}
          />
        </div>
      </div>
    </div>
  );
}

export function Catalogs({ nav }: { nav: ProtoNav }) {
  const data = useSpaceData(nav.spaceId);
  const open = data.catalogs.find(item => item.id === nav.sub);
  if (open) return <CatalogPage nav={nav} data={data} item={open} />;
  const create = (
    <Button
      size="sm"
      color="primary"
      leading={<Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
      onClick={() => nav.go('catalogs', NEW)}
    >
      Новий каталог
    </Button>
  );
  return (
    <div className="np-place">
      <PageBar title="Каталоги">{create}</PageBar>
      <div className="np-page-body">
        {data.catalogs.length === 0 ? (
          <Nothing icon={Package} title="Каталогів ще немає" action={create} />
        ) : (
          <ListTable
            nav={nav}
            place="catalogs"
            label="Каталоги"
            columns="minmax(140px, 2fr) 120px 128px 128px 128px"
            head={['Назва', 'Товари', 'Розклад', 'Стан', 'Оновлено']}
            rows={data.catalogs.map(item => ({
              id: item.id,
              sub: item.id,
              name: item.name,
              cells: [
                count(item.products, 'товар', 'товари', 'товарів'),
                item.schedule,
                <State key="state" item={item} />,
                item.updated
              ]
            }))}
          />
        )}
      </div>
      {nav.sub === NEW && <NewCatalog nav={nav} data={data} />}
    </div>
  );
}
