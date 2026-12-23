import { IdCard, Plus } from 'lucide-react';
import { useId, useState } from 'react';
import { Button, Chip, FormField, Input, SegmentedControl } from '../../../../components/ui';
import { ICON_SIZE, ICON_STROKE } from '../../../../components/icons';
import type { ProtoNav } from '../../model';
import { PageBar } from '../../shared/index';
import { closeOver, NEW } from '../nav';
import { Facts, FormModal, ListTable, Nothing, PlaceLink } from '../parts';
import { changeSpace, record, useSpaceData } from '../store';
import type { AccountItem, SpaceData } from '../store';

const TONE = { Активний: 'success', Прогрів: 'warning', Бан: 'error' } as const;
const STATES = ['Активний', 'Прогрів', 'Бан'] as const;

function State({ item }: { item: AccountItem }) {
  return (
    <Chip size="xs" variant="soft" color={TONE[item.state]}>
      {item.state}
    </Chip>
  );
}

function NewAccount({ nav, data }: { nav: ProtoNav; data: SpaceData }) {
  const nameId = useId();
  const numberId = useId();
  const [name, setName] = useState('');
  const [number, setNumber] = useState('');
  const taken = data.accounts.some(item => item.id === number);
  return (
    <FormModal
      title="Новий акаунт"
      submit="Додати"
      disabled={!name.trim() || !number || taken}
      onClose={() => closeOver(nav)}
      onSubmit={() => {
        const item: AccountItem = {
          id: number,
          name: name.trim(),
          state: 'Прогрів',
          spend: '$0',
          tags: []
        };
        changeSpace(nav.spaceId, now => ({
          ...now,
          accounts: [item, ...now.accounts],
          ...record(now, `Новий акаунт «${item.name}»`)
        }));
        nav.to({ place: 'accounts', sub: item.id }, true);
      }}
    >
      <FormField label="Назва" htmlFor={nameId}>
        <Input
          id={nameId}
          value={name}
          maxLength={40}
          onChange={event => setName(event.target.value)}
        />
      </FormField>
      <FormField
        label="ID акаунта"
        htmlFor={numberId}
        error={taken ? 'Такий акаунт вже є' : undefined}
      >
        <Input
          id={numberId}
          value={number}
          inputMode="numeric"
          maxLength={20}
          onChange={event => setNumber(event.target.value.replace(/\D/g, ''))}
        />
      </FormField>
    </FormModal>
  );
}

function AccountPage({ nav, data, item }: { nav: ProtoNav; data: SpaceData; item: AccountItem }) {
  const runs = data.launches.filter(launch => launch.account === item.name);
  return (
    <div className="np-place">
      <PageBar title={item.name}>
        <State item={item} />
      </PageBar>
      <div className="np-page-body">
        <div className="np-c-detail">
          <FormField label="Стан">
            <SegmentedControl<AccountItem['state']>
              label="Стан"
              size="sm"
              value={item.state}
              onChange={state =>
                changeSpace(nav.spaceId, now => ({
                  ...now,
                  accounts: now.accounts.map(other =>
                    other.id === item.id ? { ...other, state } : other
                  )
                }))
              }
              options={STATES.map(state => ({ value: state, label: state }))}
            />
          </FormField>
          <Facts
            items={[
              ['ID', item.id],
              ['Витрати', item.spend],
              ['Теги', item.tags.join(', ') || 'немає'],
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

export function Accounts({ nav }: { nav: ProtoNav }) {
  const data = useSpaceData(nav.spaceId);
  const open = data.accounts.find(item => item.id === nav.sub);
  if (open) return <AccountPage nav={nav} data={data} item={open} />;
  const create = (
    <Button
      size="sm"
      color="primary"
      leading={<Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
      onClick={() => nav.go('accounts', NEW)}
    >
      Новий акаунт
    </Button>
  );
  return (
    <div className="np-place">
      <PageBar title="Акаунти">{create}</PageBar>
      <div className="np-page-body">
        {data.accounts.length === 0 ? (
          <Nothing icon={IdCard} title="Акаунтів ще немає" action={create} />
        ) : (
          <ListTable
            nav={nav}
            place="accounts"
            label="Акаунти"
            columns="minmax(120px, 1fr) minmax(140px, 1fr) 112px 112px"
            head={['Назва', 'ID', 'Стан', 'Витрати']}
            rows={data.accounts.map(item => ({
              id: item.id,
              sub: item.id,
              name: item.name,
              cells: [item.id, <State key="state" item={item} />, item.spend]
            }))}
          />
        )}
      </div>
      {nav.sub === NEW && <NewAccount nav={nav} data={data} />}
    </div>
  );
}
