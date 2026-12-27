import { useState } from 'react';
import {
  Card,
  Button,
  Chip,
  Progress,
  SearchField,
  SegmentedControl
} from '../../../../components/ui';
import type { UiColor } from '../../../../components/ui';
import { PersonAvatar } from '../identity';
import { PageBar } from '../menu';
import {
  ACCOUNTS,
  CATALOGS,
  LAUNCHES,
  MONTAGES,
  TASK_COLUMNS,
  person,
  type RunState
} from '../mock-content';
import { DataTable, PageBody } from './parts';

type TaskFilter = 'mine' | 'all';

export function TasksPlace() {
  const [filter, setFilter] = useState<TaskFilter>('all');
  return (
    <div className="np-place">
      <PageBar title="Завдання">
        <SegmentedControl<TaskFilter>
          label="Показати завдання"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'mine', label: 'Мої' },
            { value: 'all', label: 'Усі' }
          ]}
        />
        <Button variant="primary">Нове завдання</Button>
      </PageBar>
      <PageBody>
        <div className="np-board">
          {TASK_COLUMNS.map(column => {
            const tasks = column.tasks.filter(task => filter === 'all' || task.mine);
            return (
              <section key={column.id} className="np-board-column" aria-label={column.label}>
                <h2 className="np-board-title">
                  {column.label} <span className="np-row-hint">{tasks.length}</span>
                </h2>
                <ul className="np-board-list">
                  {tasks.map(task => (
                    <li key={task.id}>
                      <Card interactive className="np-task">
                        <div className="np-task-title">{task.title}</div>
                        <div className="np-task-foot">
                          <PersonAvatar person={person(task.assignee)} size="sm" />
                          <Chip size="xs" variant="soft" color="info">
                            {task.tag}
                          </Chip>
                        </div>
                      </Card>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      </PageBody>
    </div>
  );
}

const RUN_COLOR: Record<RunState, UiColor> = {
  Працює: 'info',
  Готово: 'success',
  Помилка: 'error'
};

export function LaunchesPlace() {
  const [query, setQuery] = useState('');
  const rows = LAUNCHES.filter(item =>
    item.name.toLowerCase().includes(query.trim().toLowerCase())
  );
  return (
    <div className="np-place">
      <PageBar title="Запуски">
        <SearchField
          value={query}
          onChange={setQuery}
          placeholder="Пошук"
          aria-label="Пошук запусків"
          clearLabel="Очистити"
        />
        <Button variant="primary">Швидкий запуск</Button>
      </PageBar>
      <PageBody>
        <DataTable
          label="Запуски"
          columns="minmax(0, 2fr) minmax(0, 1.5fr) 7rem 8rem minmax(0, 1fr)"
          head={['Назва', 'Акаунт', 'Креативів', 'Стан', 'Коли']}
          rows={rows.map(item => ({
            id: item.id,
            cells: [
              item.name,
              item.account,
              item.creatives,
              <Chip key="s" size="xs" variant="soft" color={RUN_COLOR[item.state]}>
                {item.state}
              </Chip>,
              item.when
            ]
          }))}
        />
      </PageBody>
    </div>
  );
}

export function StudioPlace() {
  return (
    <div className="np-place">
      <PageBar title="Студія">
        <Button variant="primary">Новий монтаж</Button>
      </PageBar>
      <PageBody>
        <h2 className="np-section-title">Монтажі</h2>
        <ul className="np-card-grid">
          {MONTAGES.map(item => (
            <li key={item.id}>
              <Card interactive className="np-montage">
                <div className="np-montage-name">{item.name}</div>
                <div className="np-video-sub">{item.videos} відео</div>
                {item.progress !== undefined && (
                  <Progress value={item.progress} size="xs" label={`${item.name}: триває`} />
                )}
              </Card>
            </li>
          ))}
        </ul>
      </PageBody>
    </div>
  );
}

const CATALOG_COLOR = { Готовий: 'success', Оновлюється: 'info', Помилка: 'error' } as const;

export function CatalogsPlace() {
  return (
    <div className="np-place">
      <PageBar title="Каталоги">
        <Button variant="primary">Новий каталог</Button>
      </PageBar>
      <PageBody>
        <DataTable
          label="Каталоги"
          columns="minmax(0, 1.5fr) 7rem minmax(0, 1.5fr) minmax(0, 1.5fr) 8rem 7rem"
          head={['Назва', 'Товарів', 'Розклад', 'Оновлено', 'Стан', '']}
          rows={CATALOGS.map(item => ({
            id: item.id,
            cells: [
              item.name,
              item.products,
              item.schedule,
              item.updated,
              <Chip key="s" size="xs" variant="soft" color={CATALOG_COLOR[item.state]}>
                {item.state}
              </Chip>,
              <Button key="b" variant="secondary" size="sm">
                Оновити
              </Button>
            ]
          }))}
        />
      </PageBody>
    </div>
  );
}

const ACCOUNT_COLOR = { Активний: 'success', Прогрів: 'warning', Бан: 'error' } as const;

export function AccountsPlace() {
  const [query, setQuery] = useState('');
  const rows = ACCOUNTS.filter(item =>
    `${item.id} ${item.name}`.toLowerCase().includes(query.trim().toLowerCase())
  );
  return (
    <div className="np-place">
      <PageBar title="Акаунти">
        <SearchField
          value={query}
          onChange={setQuery}
          placeholder="Пошук"
          aria-label="Пошук акаунтів"
          clearLabel="Очистити"
        />
        <Button variant="secondary">Додати</Button>
      </PageBar>
      <PageBody>
        <DataTable
          label="Рекламні акаунти"
          columns="7rem minmax(0, 1fr) 8rem 8rem minmax(0, 2fr)"
          head={['ID', 'Назва', 'Стан', 'Витрати', 'Теги']}
          rows={rows.map(item => ({
            id: item.id,
            cells: [
              item.id,
              item.name,
              <Chip key="s" size="xs" variant="soft" color={ACCOUNT_COLOR[item.state]}>
                {item.state}
              </Chip>,
              item.spend,
              <span key="t" className="np-chip-row">
                {item.tags.map(tag => (
                  <Chip key={tag} size="xs" variant="outline">
                    {tag}
                  </Chip>
                ))}
              </span>
            ]
          }))}
        />
      </PageBody>
    </div>
  );
}
