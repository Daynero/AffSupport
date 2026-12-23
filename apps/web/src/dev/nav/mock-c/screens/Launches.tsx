import { useId, useState } from 'react';
import { Plus, Rocket, RotateCcw } from 'lucide-react';
import { Button, Chip, FormField, Input, Progress, Select } from '../../../../components/ui';
import { ICON_SIZE, ICON_STROKE } from '../../../../components/icons';
import type { ProtoNav } from '../../model';
import { PageBar } from '../../shared/index';
import { closeOver, NEW } from '../nav';
import { count, Facts, FormModal, ListTable, Nothing, PlaceLink } from '../parts';
import { changeSpace, newId, record, useSpaceData } from '../store';
import type { LaunchItem, SpaceData } from '../store';

const NONE = 'none';

const TONE = { Працює: 'info', Готово: 'success', Помилка: 'error' } as const;

function State({ item }: { item: LaunchItem }) {
  return (
    <Chip size="xs" variant="soft" color={TONE[item.state]}>
      {item.state}
    </Chip>
  );
}

function NewLaunch({
  nav,
  data,
  catalogId
}: {
  nav: ProtoNav;
  data: SpaceData;
  catalogId?: string;
}) {
  const id = useId();
  const accounts = data.accounts.filter(account => account.state !== 'Бан');
  const from = data.catalogs.find(item => item.id === catalogId);
  const [name, setName] = useState(from ? `${from.name} · РК` : '');
  const [account, setAccount] = useState(accounts[0]?.name ?? NONE);
  const [catalog, setCatalog] = useState(from?.name ?? NONE);
  const [creatives, setCreatives] = useState('6');
  return (
    <FormModal
      title="Новий запуск"
      submit="Запустити"
      disabled={!name.trim()}
      onClose={() => (from ? nav.back() : closeOver(nav))}
      onSubmit={() => {
        const item: LaunchItem = {
          id: newId('l'),
          name: name.trim(),
          account: account === NONE ? 'Без акаунта' : account,
          creatives: Number(creatives),
          catalog: catalog === NONE ? null : catalog,
          state: 'Працює',
          when: 'щойно',
          progress: 0
        };
        changeSpace(nav.spaceId, now => ({
          ...now,
          launches: [item, ...now.launches],
          ...record(now, `Запуск «${item.name}»`)
        }));
        // The form gives its place in the trail to what it made.
        nav.to({ place: 'launches', sub: item.id }, true);
      }}
    >
      <FormField label="Назва" htmlFor={id}>
        <Input
          id={id}
          value={name}
          maxLength={60}
          onChange={event => setName(event.target.value)}
        />
      </FormField>
      <FormField label="Акаунт">
        <Select
          aria-label="Акаунт"
          value={account}
          onChange={setAccount}
          options={[
            ...accounts.map(item => ({ value: item.name, label: item.name })),
            { value: NONE, label: 'Без акаунта' }
          ]}
        />
      </FormField>
      <FormField label="Каталог">
        <Select
          aria-label="Каталог"
          value={catalog}
          onChange={setCatalog}
          options={[
            { value: NONE, label: 'Без каталогу' },
            ...data.catalogs.map(item => ({ value: item.name, label: item.name }))
          ]}
        />
      </FormField>
      <FormField label="Креативи">
        <Select
          aria-label="Креативи"
          value={creatives}
          onChange={setCreatives}
          options={['3', '6', '12', '24'].map(value => ({ value, label: value }))}
        />
      </FormField>
    </FormModal>
  );
}

function LaunchPage({ nav, data, item }: { nav: ProtoNav; data: SpaceData; item: LaunchItem }) {
  const catalog = data.catalogs.find(other => other.name === item.catalog);
  const account = data.accounts.find(other => other.name === item.account);
  return (
    <div className="np-place">
      <PageBar title={item.name}>
        <Button
          size="sm"
          variant="outline"
          disabled={item.progress !== undefined}
          leading={<RotateCcw size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
          onClick={() =>
            changeSpace(nav.spaceId, now => ({
              ...now,
              launches: now.launches.map(other =>
                other.id === item.id ? { ...other, state: 'Працює', progress: 0 } : other
              )
            }))
          }
        >
          Запустити ще раз
        </Button>
      </PageBar>
      <div className="np-page-body">
        <div className="np-c-detail">
          <div className="np-c-detail-progress">
            <State item={item} />
            <Progress
              value={item.progress === undefined ? 100 : Math.round(item.progress)}
              size="sm"
              label="Запуск"
              color={TONE[item.state]}
            />
          </div>
          <Facts
            items={[
              [
                'Акаунт',
                account ? (
                  <PlaceLink nav={nav} place="accounts" sub={account.id} className="np-c-link">
                    {account.name}
                  </PlaceLink>
                ) : (
                  item.account
                )
              ],
              [
                'Каталог',
                catalog ? (
                  <PlaceLink nav={nav} place="catalogs" sub={catalog.id} className="np-c-link">
                    {catalog.name}
                  </PlaceLink>
                ) : (
                  'Без каталогу'
                )
              ],
              ['Креативи', String(item.creatives)],
              ['Запущено', item.when]
            ]}
          />
        </div>
      </div>
    </div>
  );
}

export function Launches({ nav }: { nav: ProtoNav }) {
  const data = useSpaceData(nav.spaceId);
  const open = data.launches.find(item => item.id === nav.sub);
  if (open) return <LaunchPage nav={nav} data={data} item={open} />;
  const making = nav.sub === NEW || nav.sub?.startsWith(`${NEW}:`);
  const create = (
    <Button
      size="sm"
      color="primary"
      leading={<Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
      onClick={() => nav.go('launches', NEW)}
    >
      Новий запуск
    </Button>
  );
  return (
    <div className="np-place">
      <PageBar title="Запуски">{create}</PageBar>
      <div className="np-page-body">
        {data.launches.length === 0 ? (
          <Nothing icon={Rocket} title="Запусків ще немає" action={create} />
        ) : (
          <ListTable
            nav={nav}
            place="launches"
            label="Запуски"
            columns="minmax(160px, 2fr) minmax(96px, 1fr) 120px 112px 112px"
            head={['Назва', 'Акаунт', 'Креативи', 'Стан', 'Коли']}
            rows={data.launches.map(item => ({
              id: item.id,
              sub: item.id,
              name: item.name,
              cells: [
                item.account,
                count(item.creatives, 'креатив', 'креативи', 'креативів'),
                <State key="state" item={item} />,
                item.when
              ]
            }))}
          />
        )}
      </div>
      {making && <NewLaunch nav={nav} data={data} catalogId={nav.sub?.split(':')[1]} />}
    </div>
  );
}
