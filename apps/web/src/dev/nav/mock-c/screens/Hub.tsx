import type { ReactNode } from 'react';
import {
  ChevronRight,
  Clapperboard,
  FilePlay,
  Folder,
  IdCard,
  ListChecks,
  Package,
  Pin,
  Rocket,
  Settings,
  Upload,
  UserPlus
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Alert, Button, IconButton, Progress } from '../../../../components/ui';
import { ICON_SIZE, ICON_STROKE } from '../../../../components/icons';
import {
  canManage,
  placeLabel,
  settingsPages,
  SPACE_SETTINGS_LABEL,
  visibleTools
} from '../../model';
import type { PlaceId, ProtoNav, SettingsPageId, ToolId } from '../../model';
import { AvatarStack, SpaceTile } from '../../shared/index';
import { usePins } from '../../variants/c-pins';
import { pickFiles } from '../files';
import { NEW } from '../nav';
import { count, filesWord, PlaceLink } from '../parts';
import { toolMark } from '../Rail';
import {
  isEmptySpace,
  memberPerson,
  myOpenTasks,
  planOf,
  recentOf,
  troubles,
  usedGb,
  usedShare,
  useSpaceData,
  workOf
} from '../store';
import type { SpaceData } from '../store';
import { gb } from '../text';

const RECENT_ICON: Partial<Record<PlaceId, LucideIcon>> = {
  launches: Rocket,
  tasks: ListChecks,
  studio: Clapperboard,
  catalogs: Package,
  accounts: IdCard
};

function toolFact(tool: ToolId, data: SpaceData): string {
  const none = 'Порожньо';
  switch (tool) {
    case 'explorer':
      return data.files.length > 0 ? filesWord(data.files.length) : none;
    case 'tasks': {
      const open = data.tasks.filter(task => task.column !== 'done').length;
      if (open === 0) return data.tasks.length > 0 ? 'Усе зроблено' : none;
      const mine = myOpenTasks(data);
      return `${count(open, 'відкрите', 'відкриті', 'відкритих')}${mine > 0 ? ` · моїх ${mine}` : ''}`;
    }
    case 'launches': {
      const active = data.launches.filter(item => item.state === 'Працює').length;
      if (active > 0) return `Працює ${active}`;
      return data.launches.length > 0
        ? count(data.launches.length, 'запуск', 'запуски', 'запусків')
        : none;
    }
    case 'catalogs':
      return data.catalogs.length > 0
        ? count(data.catalogs.length, 'каталог', 'каталоги', 'каталогів')
        : none;
    case 'studio':
      return data.montages.length > 0
        ? count(data.montages.length, 'монтаж', 'монтажі', 'монтажів')
        : none;
    case 'accounts':
      return data.accounts.length > 0
        ? count(data.accounts.length, 'акаунт', 'акаунти', 'акаунтів')
        : none;
    default:
      return '';
  }
}

function settingValue(page: SettingsPageId, nav: ProtoNav, data: SpaceData): string {
  switch (page) {
    case 'space-general':
      return nav.space.name;
    case 'space-members':
      return String(data.members.length);
    case 'space-tags':
      return String(Object.values(data.tags).reduce((sum, tags) => sum + tags.length, 0));
    case 'space-restitch':
      return `${data.settings.restitchFormat} · ${data.settings.restitchMinutes} хв`;
    case 'space-catalogs':
      return data.settings.catalogSchedule;
    case 'space-connections':
      return data.managers.length > 0 ? `Meta · ${data.managers.length}` : 'немає';
    case 'space-storage':
      return `${data.plan} · ${planOf(data).gb} ГБ`;
    case 'space-history':
      return data.history[0]?.meta ?? 'порожньо';
    default:
      return '';
  }
}

function Stat({
  nav,
  place,
  sub,
  title,
  tone,
  children
}: {
  nav: ProtoNav;
  place: PlaceId;
  sub?: string | null;
  title: string;
  tone?: 'warning';
  children: ReactNode;
}) {
  return (
    <a
      className="np-c-stat"
      data-tone={tone}
      href={nav.href(place, sub)}
      onClick={event => {
        event.preventDefault();
        nav.go(place, sub);
      }}
    >
      <span className="np-c-stat-title">{title}</span>
      {children}
    </a>
  );
}

function Step({
  icon: Icon,
  children,
  onPress
}: {
  icon: LucideIcon;
  children: string;
  onPress: () => void;
}) {
  return (
    <li>
      <button type="button" className="np-c-step" onClick={onPress}>
        <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        <span className="np-c-step-name">{children}</span>
        <ChevronRight size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </button>
    </li>
  );
}

/** The home page of a space: its state, where the person stopped, every tool, its settings. */
export function Hub({ nav }: { nav: ProtoNav }) {
  const { space } = nav;
  const data = useSpaceData(nav.spaceId);
  const { isPinned, toggle } = usePins();
  const manage = canManage(space);
  const empty = isEmptySpace(data);
  const share = usedShare(data);
  const full = share >= 85;
  const work = workOf(data);
  const first = work[0];
  const problems = troubles(data);
  const recent = recentOf(data);
  const tools = [...visibleTools(false)].sort((a, b) => a.rank - b.rank);
  const people = data.members.filter(member => !member.email).map(memberPerson);

  return (
    <div className="np-c-hub">
      <header className="np-c-hub-head">
        <SpaceTile space={space} size="lg" />
        <div className="np-c-hub-title">
          <h1 className="np-c-h1">{space.name}</h1>
          <span className="np-c-role">
            {space.role} · {count(data.members.length, 'учасник', 'учасники', 'учасників')}
          </span>
        </div>
        <div className="np-c-hub-people">
          {people.length > 1 && (
            <AvatarStack
              people={people}
              max={5}
              label="Учасники"
              href={nav.href('members')}
              onPress={() => nav.go('members')}
            />
          )}
          {manage && (
            <Button
              variant="soft"
              color="secondary"
              leading={<UserPlus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
              onClick={() => nav.go('members', NEW)}
            >
              Запросити
            </Button>
          )}
          <IconButton
            label={SPACE_SETTINGS_LABEL}
            variant="outline"
            onClick={() => nav.go('settings', 'space-general')}
          >
            <Settings size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
        </div>
      </header>

      {problems.length > 0 && (
        <div className="np-c-trouble">
          {problems.map(item => (
            <Alert
              key={item.id}
              color="warning"
              live="none"
              title={item.text}
              action={
                <Button size="sm" variant="outline" onClick={() => nav.go(item.place, item.sub)}>
                  {item.action}
                </Button>
              }
            />
          ))}
        </div>
      )}

      {empty ? (
        <ul className="np-c-steps">
          <Step
            icon={Upload}
            onPress={() => {
              nav.go('explorer');
              pickFiles(nav.spaceId, null);
            }}
          >
            Завантажити файли
          </Step>
          <Step icon={ListChecks} onPress={() => nav.go('tasks', NEW)}>
            Створити завдання
          </Step>
          {manage && (
            <Step icon={UserPlus} onPress={() => nav.go('members', NEW)}>
              Запросити команду
            </Step>
          )}
        </ul>
      ) : (
        <div className="np-c-stats">
          <Stat nav={nav} place="storage" title="Сховище" tone={full ? 'warning' : undefined}>
            <Progress
              value={share}
              size="xs"
              label="Сховище"
              color={full ? 'warning' : undefined}
              decorative
            />
            <span className="np-c-stat-value">
              {gb(usedGb(data))} з {planOf(data).gb} ГБ
            </span>
          </Stat>
          <Stat nav={nav} place="tasks" title="Мої завдання">
            <span className="np-c-stat-value">{myOpenTasks(data) || 'Немає'}</span>
          </Stat>
          <Stat nav={nav} place="trash" title="Кошик">
            <span className="np-c-stat-value">
              {data.trash.length > 0 ? filesWord(data.trash.length) : 'Порожній'}
            </span>
          </Stat>
          <Stat
            nav={nav}
            place={first?.place ?? 'launches'}
            sub={first?.sub ?? null}
            title={work.length > 1 ? `Зараз працює · ${work.length}` : 'Зараз працює'}
          >
            {first && (
              <Progress
                value={Math.round(first.progress)}
                size="xs"
                label={first.label}
                color="secondary"
                decorative
              />
            )}
            <span className="np-c-stat-value">{first?.label ?? 'Нічого'}</span>
          </Stat>
        </div>
      )}

      {recent.length > 0 && (
        <section className="np-c-section" aria-labelledby="np-c-recent">
          <h2 className="np-c-h2" id="np-c-recent">
            Недавнє
          </h2>
          <ul className="np-c-recent">
            {recent.map(item => {
              const Icon = RECENT_ICON[item.place] ?? (item.sub.includes(':') ? FilePlay : Folder);
              return (
                <li key={`${item.place}/${item.sub}`}>
                  <PlaceLink
                    nav={nav}
                    place={item.place}
                    sub={item.sub}
                    className="np-c-recent-row"
                  >
                    <span className="np-c-recent-icon">
                      <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    </span>
                    <span className="np-c-recent-copy">
                      <span className="np-c-recent-title">{item.title}</span>
                      <span className="np-c-recent-where">{placeLabel(item.place)}</span>
                    </span>
                  </PlaceLink>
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
        <ul className="np-c-cards">
          {tools.map(tool => {
            const Icon = tool.icon;
            const pinned = isPinned(tool.id);
            return (
              <li key={tool.id} className="np-c-card" data-pinned={pinned ? 'true' : undefined}>
                <PlaceLink nav={nav} place={tool.id} className="np-c-card-link">
                  <span className="np-c-card-icon">
                    <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  </span>
                  <span className="np-c-card-name">
                    {tool.label}
                    {toolMark(tool.id, data)}
                  </span>
                  <span className="np-c-card-fact">{toolFact(tool.id, data)}</span>
                </PlaceLink>
                <span className="np-c-card-pin">
                  <IconButton
                    label={pinned ? `Відкріпити: ${tool.label}` : `Закріпити: ${tool.label}`}
                    title={pinned ? 'Відкріпити з рейки' : 'Закріпити на рейці'}
                    size="sm"
                    color={pinned ? 'secondary' : 'neutral'}
                    pressed={pinned}
                    onClick={() => toggle(tool.id)}
                  >
                    <Pin size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  </IconButton>
                </span>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="np-c-section" aria-labelledby="np-c-settings">
        <h2 className="np-c-h2" id="np-c-settings">
          {SPACE_SETTINGS_LABEL}
        </h2>
        <ul className="np-c-settings">
          {settingsPages('space').map(page => (
            <li key={page.id}>
              <PlaceLink nav={nav} place="settings" sub={page.id} className="np-c-setrow">
                <span className="np-c-setrow-name">{page.label}</span>
                <span className="np-c-setrow-value">{settingValue(page.id, nav, data)}</span>
                <ChevronRight size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              </PlaceLink>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
