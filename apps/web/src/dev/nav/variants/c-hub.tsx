import type { ReactNode } from 'react';
import { ChevronRight, Pin, UserPlus } from 'lucide-react';
import { Button, IconButton, Progress } from '../../../components/ui';
import { ICON_SIZE, ICON_STROKE } from '../../../components/icons';
import {
  BACKGROUND_WORK,
  followInApp,
  PEOPLE,
  settingsPages,
  TOOL_GROUPS,
  visibleTools
} from '../model';
import type { ProtoNav, SettingsPageId, Tool, ToolId } from '../model';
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
      return '14';
    case 'space-restitch':
      return '9:16 · 15 с';
    case 'space-catalogs':
      return 'щодня 09:00';
    case 'space-connections':
      return 'Meta · 1';
    case 'space-storage':
      return `Team · ${nav.space.limitGb} ГБ`;
    case 'space-history':
      return 'сьогодні';
    default:
      return '';
  }
}

function StatTile({
  href,
  onGo,
  title,
  children
}: {
  href: string;
  onGo: () => void;
  title: string;
  children: ReactNode;
}) {
  return (
    <a className="np-c-stat" href={href} onClick={event => followInApp(event, onGo)}>
      <span className="np-c-stat-title">{title}</span>
      {children}
    </a>
  );
}

function ToolCard({
  tool,
  nav,
  pinned,
  onTogglePin
}: {
  tool: Tool;
  nav: ProtoNav;
  pinned: boolean;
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
          <ToolMark tool={tool.id} />
        </span>
        <span className="np-c-card-fact">{TOOL_FACTS[tool.id]}</span>
      </a>
      <span className="np-c-card-pin">
        <IconButton
          label={pinned ? 'Відкріпити' : 'Закріпити на рейці'}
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

/** The home page of a space: state, every tool, and the space's own settings. */
export function SpaceHub({ nav }: { nav: ProtoNav }) {
  const { space } = nav;
  const { isPinned, toggle } = usePins();
  const tools = visibleTools(nav.more);
  const work = BACKGROUND_WORK[0];
  const usedPercent = Math.round((space.usedGb / space.limitGb) * 100);

  const renderCards = (list: ReadonlyArray<Tool>) => (
    <ul className="np-c-cards">
      {list.map(tool => (
        <ToolCard
          key={tool.id}
          tool={tool}
          nav={nav}
          pinned={isPinned(tool.id)}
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
          <span className="np-c-role">{space.role}</span>
        </div>
        <div className="np-c-hub-people">
          <AvatarStack
            people={PEOPLE}
            max={5}
            label="Учасники"
            href={nav.href('settings', 'space-members')}
            onPress={() => nav.go('settings', 'space-members')}
          />
          <Button
            variant="soft"
            color="secondary"
            leading={<UserPlus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            onClick={() => nav.go('settings', 'space-members')}
          >
            Запросити
          </Button>
        </div>
      </header>

      <div className="np-c-stats">
        <StatTile
          title="Сховище"
          href={nav.href('settings', 'space-storage')}
          onGo={() => nav.go('settings', 'space-storage')}
        >
          <Progress
            value={usedPercent}
            size="xs"
            label="Сховище"
            valueText={`${gb(space.usedGb)} з ${space.limitGb} ГБ`}
            decorative
          />
          <span className="np-c-stat-value">
            {gb(space.usedGb)} з {space.limitGb} ГБ
          </span>
        </StatTile>
        <StatTile
          title="Тариф"
          href={nav.href('settings', 'space-storage')}
          onGo={() => nav.go('settings', 'space-storage')}
        >
          <span className="np-c-stat-value">Team · {space.members} місць</span>
        </StatTile>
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
            <span className="np-c-stat-value">Синхронізовано</span>
          )}
        </StatTile>
      </div>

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
          Налаштування простору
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
