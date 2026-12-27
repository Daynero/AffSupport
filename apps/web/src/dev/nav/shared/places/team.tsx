import { useProtoNav, PEOPLE } from '../../model';
import { Button, Progress, Select, Timeline, User } from '../../../../components/ui';
import { PersonAvatar } from '../identity';
import { PageBar } from '../menu';
import { HISTORY, STORAGE_SPLIT, TRASH, formatGb, person } from '../mock-content';
import { DataTable, PageBody } from './parts';

const ROLE_OPTIONS = [
  { value: 'Власник', label: 'Власник' },
  { value: 'Адміністратор', label: 'Адміністратор' },
  { value: 'Учасник', label: 'Учасник' }
];

/** The people of the space; the place and the settings page share it. */
export function MembersList() {
  return (
    <ul className="np-members">
      {PEOPLE.map(item => (
        <li key={item.id} className="np-member">
          <User
            name={item.name}
            meta={item.email}
            size="md"
            avatar={<PersonAvatar person={item} size="md" />}
          />
          <Select
            size="sm"
            options={ROLE_OPTIONS}
            defaultValue={item.role}
            aria-label={`Роль: ${item.name}`}
            className="np-member-role"
          />
        </li>
      ))}
    </ul>
  );
}

/** Used space, its split and the plan; the place and the settings page share it. */
export function StorageSummary() {
  const nav = useProtoNav();
  const share = Math.round((nav.space.usedGb / nav.space.limitGb) * 100);
  return (
    <div className="np-storage">
      <div className="np-storage-head">
        <strong>
          {formatGb(nav.space.usedGb)} з {nav.space.limitGb} ГБ
        </strong>
        <span className="np-row-hint">{share}%</span>
      </div>
      <Progress value={share} size="md" label="Зайнято місця" />
      <ul className="np-storage-split">
        {STORAGE_SPLIT.map(item => (
          <li key={item.label} className="np-storage-item">
            <span>{item.label}</span>
            <span className="np-row-hint">{formatGb(item.gb)} ГБ</span>
          </li>
        ))}
      </ul>
      <div className="np-storage-plan">Тариф · Team {nav.space.limitGb} ГБ</div>
    </div>
  );
}

export function HistoryTimeline() {
  return (
    <Timeline
      entries={HISTORY.map(item => ({
        id: item.id,
        title: item.title,
        meta: item.meta,
        tone: item.tone
      }))}
    />
  );
}

export function MembersPlace() {
  return (
    <div className="np-place">
      <PageBar title="Учасники">
        <Button variant="primary">Запросити</Button>
      </PageBar>
      <PageBody>
        <MembersList />
      </PageBody>
    </div>
  );
}

export function StoragePlace() {
  return (
    <div className="np-place">
      <PageBar title="Сховище" />
      <PageBody>
        <StorageSummary />
      </PageBody>
    </div>
  );
}

export function TrashPlace() {
  return (
    <div className="np-place">
      <PageBar title="Кошик">
        <Button variant="secondary">Очистити</Button>
      </PageBar>
      <PageBody>
        <DataTable
          label="Видалені файли"
          columns="minmax(0, 2fr) minmax(0, 1.5fr) minmax(0, 1fr) 9rem"
          head={['Назва', 'Видалив', 'Коли', '']}
          rows={TRASH.map(item => ({
            id: item.id,
            cells: [
              item.name,
              person(item.by).name,
              item.when,
              <Button key="r" variant="secondary" size="sm">
                Відновити
              </Button>
            ]
          }))}
        />
      </PageBody>
    </div>
  );
}

export function HistoryPlace() {
  return (
    <div className="np-place">
      <PageBar title="Історія" />
      <PageBody>
        <HistoryTimeline />
      </PageBody>
    </div>
  );
}
