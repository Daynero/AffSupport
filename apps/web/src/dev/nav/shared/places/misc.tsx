import { useState } from 'react';
import { Captions, FileVideo, Languages, Layers, Minimize2, Globe, CirclePlay } from 'lucide-react';
import {
  buildRoute,
  followInApp,
  placeLabel,
  routeHref,
  useProtoNav,
  SPACES,
  INVITATIONS
} from '../../model';
import type { ToolId } from '../../model';
import { Button, Card, Progress, SearchField } from '../../../../components/ui';
import { ICON_SIZE, ICON_STROKE } from '../../../../components/icons';
import { SpaceTile } from '../identity';
import { PageBar } from '../menu';
import { NotificationsPanel } from '../panels';
import { ADMIN_USERS, ARTICLES, GENERIC_TABLES, TOOL_CARDS, formatGb } from '../mock-content';
import { DataTable, PageBody } from './parts';

export function GenericToolPlace({ tool }: { tool: ToolId }) {
  const table = GENERIC_TABLES[tool];
  const title = placeLabel(tool);
  const count = table?.head.length ?? 1;
  const columns = `minmax(0, 2fr) ${Array.from({ length: count - 1 }, () => 'minmax(0, 1fr)').join(' ')}`;
  return (
    <div className="np-place">
      <PageBar title={title}>
        <Button variant="primary">Додати</Button>
      </PageBar>
      <PageBody>
        {table && (
          <DataTable
            label={title}
            columns={columns}
            head={table.head}
            rows={table.rows.map((cells, index) => ({ id: `${tool}-${index}`, cells }))}
          />
        )}
      </PageBody>
    </div>
  );
}

const TOOL_ICONS = [Minimize2, Captions, Layers, Languages, Globe];

export function ToolsPlace() {
  return (
    <div className="np-place">
      <PageBar title="Інструменти" />
      <PageBody>
        <ul className="np-card-grid">
          {TOOL_CARDS.map((item, index) => {
            const Icon = TOOL_ICONS[index] ?? FileVideo;
            return (
              <li key={item.id}>
                <Card interactive className="np-tool-card">
                  <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  <span className="np-montage-name">{item.name}</span>
                </Card>
              </li>
            );
          })}
        </ul>
      </PageBody>
    </div>
  );
}

export function AlmanacPlace() {
  const [query, setQuery] = useState('');
  const items = ARTICLES.filter(item =>
    `${item.title} ${item.topic}`.toLowerCase().includes(query.trim().toLowerCase())
  );
  return (
    <div className="np-place">
      <PageBar title="Атлас">
        <SearchField
          value={query}
          onChange={setQuery}
          placeholder="Пошук"
          aria-label="Пошук статей"
          clearLabel="Очистити"
        />
      </PageBar>
      <PageBody>
        <ul className="np-card-grid">
          {items.map(item => (
            <li key={item.id}>
              <Card interactive className="np-article">
                <div className="np-article-cover">
                  <CirclePlay size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  <span className="np-article-length">{item.length}</span>
                </div>
                <div className="np-montage-name">{item.title}</div>
                <div className="np-video-sub">{item.topic}</div>
              </Card>
            </li>
          ))}
        </ul>
      </PageBody>
    </div>
  );
}

export function SpacesPlace() {
  const nav = useProtoNav();
  return (
    <div className="np-place">
      <PageBar title="Простори">
        <Button variant="primary">Новий простір</Button>
      </PageBar>
      <PageBody>
        <ul className="np-card-grid">
          {SPACES.map(space => (
            <li key={space.id}>
              <a
                className="np-space-card"
                href={routeHref(
                  buildRoute({
                    variant: nav.variant,
                    place: 'explorer',
                    sub: null,
                    spaceId: space.id,
                    more: nav.more,
                    state: nav.state
                  })
                )}
                onClick={event => followInApp(event, () => nav.setSpace(space.id))}
              >
                <SpaceTile space={space} size="lg" />
                <span className="np-montage-name">{space.name}</span>
                <span className="np-video-sub">
                  {space.role} · {space.members} учасників
                </span>
                <Progress
                  value={Math.round((space.usedGb / space.limitGb) * 100)}
                  size="xs"
                  label={`${formatGb(space.usedGb)} з ${space.limitGb} ГБ`}
                />
              </a>
            </li>
          ))}
        </ul>
        <h2 className="np-section-title">Запрошення</h2>
        <ul className="np-invites">
          {INVITATIONS.map(item => (
            <li key={item.id} className="np-invite">
              <span className="np-invite-name">{item.space}</span>
              <span className="np-row-hint">{item.from}</span>
              <Button variant="primary" size="sm">
                Прийняти
              </Button>
            </li>
          ))}
        </ul>
      </PageBody>
    </div>
  );
}

export function AdminPlace() {
  return (
    <div className="np-place">
      <PageBar title="Адмін-панель" />
      <PageBody>
        <DataTable
          label="Користувачі"
          columns="minmax(0, 1.5fr) minmax(0, 2fr) minmax(0, 1fr) 7rem"
          head={['Ім’я', 'Email', 'Тариф', 'Просторів']}
          rows={ADMIN_USERS.map(item => ({
            id: item.id,
            cells: [item.name, item.email, item.plan, item.spaces]
          }))}
        />
      </PageBody>
    </div>
  );
}

export function NotificationsPlace() {
  return (
    <div className="np-place">
      <PageBar title="Сповіщення" />
      <PageBody>
        <NotificationsPanel bare />
      </PageBody>
    </div>
  );
}
