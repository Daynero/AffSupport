import type { ReactNode } from 'react';
import {
  ChevronRight,
  Clapperboard,
  FolderOpen,
  ListChecks,
  MonitorDown,
  Pin,
  Rocket,
  Settings,
  Upload,
  UserPlus
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Alert, Badge, Button, IconButton, Progress, Skeleton } from '../../../components/ui';
import { ICON_SIZE, ICON_STROKE } from '../../../components/icons';
import {
  BACKGROUND_WORK,
  canManage,
  followInApp,
  PEOPLE,
  settingsPages,
  SPACE_SETTINGS_LABEL,
  TOOL_GROUPS,
  visibleTools
} from '../model';
import type { PlaceId, ProtoNav, SettingsPageId, Tool, ToolId } from '../model';
import { AvatarStack, SpaceTile, ToolMark } from '../shared/index';
import { usePins } from './c-pins';

const TOOL_FACTS: Record<ToolId, string> = {
  explorer: '248 файлів',
  studio: 'Монтаж 62%',
  launches: '12 цього тижня',
  catalogs: '4 каталоги · оновлено 32 хв тому',
  accounts: '18 активних',
  tasks: '3 мої',
  'ad-library': '126 оголошень',
  landings: '5 лендингів',
  offers: '9 оферів',
  domains: '6 доменів',
  stats: '$1 240 за тиждень'
};

/** Where the person stopped: the things, not the tools. */
const RECENT: ReadonlyArray<{
  id: string;
  icon: LucideIcon;
  title: string;
  where: string;
  when: string;
  place: PlaceId;
  sub?: string;
}> = [
  {
    id: 'r1',
    icon: FolderOpen,
    title: 'hook_tr_01.mp4',
    where: 'Провідник · Вставки',
    when: '12 хв',
    place: 'explorer',
    sub: 'Вставки'
  },
  {
    id: 'r2',
    icon: Rocket,
    title: 'Offer A · РК 12',
    where: 'Запуски · 24 оголошення',
    when: '1 год',
    place: 'launches'
  },
  {
    id: 'r3',
    icon: ListChecks,
    title: 'Адаптувати 6 креативів під TR',
    where: 'Завдання · до п’ятниці',
    when: '2 год',
    place: 'tasks'
  },
  {
    id: 'r4',
    icon: Clapperboard,
    title: 'Хук 3 сек',
    where: 'Студія · 8 з 12',
    when: 'учора',
    place: 'studio'
  }
];

function gb(value: number): string {
  return value.toLocaleString('uk-UA', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

function settingValue(page: SettingsPageId, nav: ProtoNav): string {
  switch (page) {
    case 'space-general':
      return nav.space.name;
    case 'space-members':
      return String(nav.space.members);
    case 'space-tags':
      return nav.space.fresh ? '0' : '14';
    case 'space-restitch':
      return '9:16 · 15 с';
    case 'space-catalogs':
      return 'щодня 09:00';
    case 'space-connections':
      return nav.space.fresh ? 'немає' : 'Meta · 1';
    case 'space-storage':
      return `Team · ${nav.space.limitGb} ГБ`;
    case 'space-history':
      return nav.space.fresh ? 'порожньо' : 'сьогодні';
    default:
      return '';
  }
}

function StatTile({
  href,
  onGo,
  title,
  tone,
  children
}: {
  href: string;
  onGo: () => void;
  title: string;
  tone?: 'warning';
  children: ReactNode;
}) {
  return (
    <a
      className="np-c-stat"
      data-tone={tone}
      href={href}
      onClick={event => followInApp(event, onGo)}
    >
      <span className="np-c-stat-title">{title}</span>
      {children}
    </a>
  );
}

function ToolCard({
  tool,
  nav,
  fact,
  pinned,
  fresh,
  marks,
  onTogglePin
}: {
  tool: Tool;
  nav: ProtoNav;
  fact: string;
  pinned: boolean;
  fresh: boolean;
  /** False in a space that holds nothing: there is no work to count. */
  marks: boolean;
  onTogglePin: () => void;
}) {
  const Icon = tool.icon;
  return (
    <li className="np-c-card" data-pinned={pinned ? 'true' : undefined}>
      <a
        className="np-c-card-link"
        href={nav.href(tool.id)}
        onClick={event => followInApp(event, () => nav.go(tool.id))}
      >
        <span className="np-c-card-icon">
          <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </span>
        <span className="np-c-card-name">
          {tool.label}
          {fresh ? (
            <Badge color="primary" variant="soft" size="xs">
              Нове
            </Badge>
          ) : (
            marks && <ToolMark tool={tool.id} />
          )}
        </span>
        <span className="np-c-card-fact">{fact}</span>
      </a>
      <span className="np-c-card-pin">
        <IconButton
          label={pinned ? 'Відкріпити з рейки' : 'Закріпити на рейці'}
          size="sm"
          color={pinned ? 'secondary' : 'neutral'}
          pressed={pinned}
          onClick={event => {
            event.stopPropagation();
            onTogglePin();
          }}
        >
          <Pin size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      </span>
    </li>
  );
}

function HubSkeleton() {
  const tiles = (count: number) =>
    Array.from({ length: count }, (_, index) => <Skeleton key={index} shape="tile" />);
  return (
    <div className="np-c-hub" aria-busy="true">
      <Skeleton shape="row" label="Завантажуємо простір" />
      <div className="np-c-stats">{tiles(4)}</div>
      <Skeleton shape="row" count={2} />
      <div className="np-c-cards">{tiles(6)}</div>
    </div>
  );
}

/** The home page of a space: its state, where the person stopped, every tool, its settings. */
export function SpaceHub({ nav }: { nav: ProtoNav }) {
  const { space } = nav;
  const { isPinned, isNew, toggle } = usePins();
  if (nav.state === 'loading') return <HubSkeleton />;

  const tools = visibleTools(nav.more);
  const manage = canManage(space);
  const agentOff = nav.state === 'agent-off';
  const work = agentOff || space.fresh ? undefined : BACKGROUND_WORK[0];
  const usedPercent = Math.round((space.usedGb / space.limitGb) * 100);
  const nearlyFull = usedPercent >= 85;
  const toSettings = (page: SettingsPageId) => ({
    href: nav.href('settings', page),
    onGo: () => nav.go('settings', page)
  });

  const renderCards = (list: ReadonlyArray<Tool>) => (
    <ul className="np-c-cards">
      {list.map(tool => (
        <ToolCard
          key={tool.id}
          tool={tool}
          nav={nav}
          fact={space.fresh ? 'Порожньо' : TOOL_FACTS[tool.id]}
          pinned={isPinned(tool.id)}
          fresh={isNew(tool.id)}
          marks={!space.fresh}
          onTogglePin={() => toggle(tool.id)}
        />
      ))}
    </ul>
  );

  return (
    <div className="np-c-hub" data-more={nav.more ? 'true' : undefined}>
      <header className="np-c-hub-head">
        <SpaceTile space={space} size="lg" />
        <div className="np-c-hub-title">
          <h1 className="np-c-h1">{space.name}</h1>
          <span className="np-c-role">
            {space.role} · {space.members}{' '}
            {space.members === 1 ? 'учасник' : space.members < 5 ? 'учасники' : 'учасників'}
          </span>
        </div>
        <div className="np-c-hub-people">
          {space.members > 1 && (
            <AvatarStack
              people={PEOPLE}
              max={5}
              label="Учасники"
              href={nav.href('settings', 'space-members')}
              onPress={() => nav.go('settings', 'space-members')}
            />
          )}
          {manage && (
            <Button
              variant="soft"
              color="secondary"
              leading={<UserPlus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
              onClick={() => nav.go('settings', 'space-members')}
            >
              Запросити
            </Button>
          )}
          <Button
            variant="outline"
            leading={<Settings size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            onClick={() => nav.go('settings', 'space-general')}
          >
            {SPACE_SETTINGS_LABEL}
          </Button>
        </div>
      </header>

      {(space.trouble || agentOff) && (
        <div className="np-c-trouble">
          {agentOff && (
            <Alert
              color="warning"
              live="status"
              title="Програму Soty не підключено: монтаж і стискання стоять"
              action={
                <Button size="sm" variant="outline" onClick={() => nav.setState('ok')}>
                  Підключити
                </Button>
              }
            />
          )}
          {space.trouble?.map(item => (
            <Alert
              key={item.id}
              color="warning"
              live="status"
              title={item.text}
              action={
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => nav.go(item.place, item.sub ?? null)}
                >
                  {item.action}
                </Button>
              }
            />
          ))}
        </div>
      )}

      {space.fresh ? (
        <ul className="np-c-steps">
          <li>
            <a
              className="np-c-step"
              href={nav.href('explorer')}
              onClick={event => followInApp(event, () => nav.go('explorer'))}
            >
              <Upload size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              <span className="np-c-step-name">Завантажити перші файли</span>
              <ChevronRight size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </a>
          </li>
          <li>
            <a
              className="np-c-step"
              href={nav.href('settings', 'space-members')}
              onClick={event => followInApp(event, () => nav.go('settings', 'space-members'))}
            >
              <UserPlus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              <span className="np-c-step-name">Запросити команду</span>
              <ChevronRight size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </a>
          </li>
          <li>
            <a
              className="np-c-step"
              href={nav.href('settings', 'computer-app')}
              onClick={event => followInApp(event, () => nav.go('settings', 'computer-app'))}
            >
              <MonitorDown size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              <span className="np-c-step-name">Підключити програму Soty</span>
              <ChevronRight size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </a>
          </li>
        </ul>
      ) : (
        <div className="np-c-stats" data-count={manage ? 4 : 3}>
          <StatTile
            title="Сховище"
            tone={nearlyFull ? 'warning' : undefined}
            {...toSettings('space-storage')}
          >
            <Progress
              value={usedPercent}
              size="xs"
              label="Сховище"
              color={nearlyFull ? 'warning' : undefined}
              valueText={`${gb(space.usedGb)} з ${space.limitGb} ГБ`}
              decorative
            />
            <span className="np-c-stat-value">
              {gb(space.usedGb)} з {space.limitGb} ГБ
            </span>
          </StatTile>
          {manage && (
            <StatTile title="Тариф" {...toSettings('space-storage')}>
              <span className="np-c-stat-value">Team · {space.members} місць</span>
            </StatTile>
          )}
          <StatTile title="Кошик" href={nav.href('trash')} onGo={() => nav.go('trash')}>
            <span className="np-c-stat-value">5 файлів</span>
          </StatTile>
          <StatTile title="Зараз працює" href={nav.href('studio')} onGo={() => nav.go('studio')}>
            {work ? (
              <>
                <Progress
                  value={Math.round(work.progress * 100)}
                  size="xs"
                  label={work.label}
                  color="secondary"
                  decorative
                />
                <span className="np-c-stat-value">{work.label}</span>
              </>
            ) : (
              <span className="np-c-stat-value">
                {agentOff ? 'Програму не підключено' : 'Нічого'}
              </span>
            )}
          </StatTile>
        </div>
      )}

      {!space.fresh && (
        <section className="np-c-section" aria-labelledby="np-c-recent">
          <h2 className="np-c-h2" id="np-c-recent">
            Недавнє
          </h2>
          <ul className="np-c-recent">
            {RECENT.map(item => {
              const Icon = item.icon;
              return (
                <li key={item.id}>
                  <a
                    className="np-c-recent-row"
                    href={nav.href(item.place, item.sub ?? null)}
                    onClick={event =>
                      followInApp(event, () => nav.go(item.place, item.sub ?? null))
                    }
                  >
                    <span className="np-c-recent-icon">
                      <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    </span>
                    <span className="np-c-recent-copy">
                      <span className="np-c-recent-title">{item.title}</span>
                      <span className="np-c-recent-where">{item.where}</span>
                    </span>
                    <span className="np-c-recent-when">{item.when}</span>
                  </a>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section className="np-c-section" aria-labelledby="np-c-tools">
        <h2 className="np-c-h2" id="np-c-tools">
          Інструменти
        </h2>
        {nav.more ? (
          TOOL_GROUPS.map(group => {
            const inGroup = tools.filter(tool => tool.group === group.id);
            if (inGroup.length === 0) return null;
            return (
              <div className="np-c-group" key={group.id}>
                <h3 className="np-c-group-title">{group.label}</h3>
                {renderCards(inGroup)}
              </div>
            );
          })
        ) : (
          <div className="np-c-group">
            {renderCards([...tools].sort((a, b) => a.rank - b.rank))}
          </div>
        )}
      </section>

      <section className="np-c-section" aria-labelledby="np-c-settings">
        <h2 className="np-c-h2" id="np-c-settings">
          {SPACE_SETTINGS_LABEL}
        </h2>
        <ul className="np-c-settings">
          {settingsPages('space').map(page => (
            <li key={page.id}>
              <a
                className="np-c-setrow"
                href={nav.href('settings', page.id)}
                onClick={event => followInApp(event, () => nav.go('settings', page.id))}
              >
                <span className="np-c-setrow-name">{page.label}</span>
                <span className="np-c-setrow-value">{settingValue(page.id, nav)}</span>
                <ChevronRight size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              </a>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
