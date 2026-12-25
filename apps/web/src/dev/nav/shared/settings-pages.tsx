import { useState } from 'react';
import type { ReactNode } from 'react';
import { ME, COMPUTER, useProtoNav } from '../model';
import type { SettingsPageId } from '../model';
import { Button, Chip, FormField, Input, Select, Slider, Switch } from '../../../components/ui';
import { LanguageControl } from './controls';
import { HolidaySwitch } from './panels';
import { PersonAvatar } from './identity';
import { SPACE_TAGS } from './mock-content';
import { HistoryTimeline, MembersList, StorageSummary } from './places';

function Fields({ children }: { children: ReactNode }) {
  return <div className="np-fields">{children}</div>;
}

function SpaceGeneral() {
  const { space } = useProtoNav();
  const [name, setName] = useState(space.name);
  const [limit, setLimit] = useState(12);
  return (
    <Fields>
      <FormField label="Назва" htmlFor="np-space-name">
        <Input id="np-space-name" value={name} onChange={event => setName(event.target.value)} />
      </FormField>
      <FormField label="Максимум повзунка завдань">
        <Slider
          min={1}
          max={30}
          value={limit}
          onChange={setLimit}
          aria-label="Максимум повзунка завдань"
        />
      </FormField>
      <div className="np-quiet-zone">
        <Button variant="danger">Видалити простір</Button>
      </div>
    </Fields>
  );
}

function SpaceTags() {
  return (
    <Fields>
      {SPACE_TAGS.map(group => (
        <section key={group.id} className="np-tag-group" aria-label={group.label}>
          <h3 className="np-group-label">{group.label}</h3>
          <div className="np-chip-row">
            {group.tags.map(tag => (
              <Chip key={tag} variant="outline">
                {tag}
              </Chip>
            ))}
          </div>
        </section>
      ))}
      <div>
        <Button variant="secondary" size="sm">
          Додати тег
        </Button>
      </div>
    </Fields>
  );
}

function SpaceRestitch() {
  const [minutes, setMinutes] = useState(8);
  return (
    <Fields>
      <FormField label="Тривалість, хв">
        <Slider
          min={1}
          max={30}
          value={minutes}
          onChange={setMinutes}
          aria-label="Тривалість, хв"
        />
      </FormField>
      <FormField label="Формат" htmlFor="np-restitch-format">
        <Select
          id="np-restitch-format"
          defaultValue="9:16"
          options={[
            { value: '9:16', label: '9:16' },
            { value: '1:1', label: '1:1' },
            { value: '16:9', label: '16:9' }
          ]}
        />
      </FormField>
      <FormField label="Якість" htmlFor="np-restitch-quality">
        <Select
          id="np-restitch-quality"
          defaultValue="high"
          options={[
            { value: 'high', label: 'Висока' },
            { value: 'medium', label: 'Середня' },
            { value: 'low', label: 'Низька' }
          ]}
        />
      </FormField>
      <Switch label="Зберігати звук" defaultChecked />
    </Fields>
  );
}

function SpaceCatalogs() {
  return (
    <Fields>
      <Switch label="Зображення каталогів" defaultChecked />
      <FormField label="Оновлення нових каталогів" htmlFor="np-catalog-schedule">
        <Select
          id="np-catalog-schedule"
          defaultValue="daily"
          options={[
            { value: 'daily', label: 'Щодня' },
            { value: 'weekly', label: 'Щотижня' },
            { value: 'manual', label: 'Вручну' }
          ]}
        />
      </FormField>
    </Fields>
  );
}

function SpaceConnections() {
  return (
    <Fields>
      <div className="np-line">
        <span className="np-line-name">Meta · Business Manager 1284…</span>
        <Chip size="xs" variant="soft" color="success">
          Підключено
        </Chip>
        <Button variant="secondary" size="sm">
          Відключити
        </Button>
      </div>
      <div className="np-line">
        <span className="np-line-name">Google Drive · не підключено</span>
      </div>
      <div>
        <Button variant="secondary">Додати Business Manager</Button>
      </div>
    </Fields>
  );
}

function SpaceStorage() {
  return (
    <Fields>
      <StorageSummary />
      <div className="np-line">
        <span className="np-line-name">7 місць · зайнято 7</span>
        <Button variant="secondary" size="sm">
          Змінити тариф
        </Button>
      </div>
    </Fields>
  );
}

function MeProfile() {
  const [name, setName] = useState(ME.name);
  return (
    <Fields>
      <PersonAvatar person={ME} size="lg" />
      <FormField label="Ім’я для відображення" htmlFor="np-me-name">
        <Input id="np-me-name" value={name} onChange={event => setName(event.target.value)} />
      </FormField>
      <FormField label="Email" htmlFor="np-me-email">
        <Input id="np-me-email" value={ME.email} readOnly />
      </FormField>
    </Fields>
  );
}

function MeAppearance() {
  return (
    <Fields>
      <FormField label="Мова">
        <LanguageControl size="md" />
      </FormField>
      <FormField label="Святкове оформлення">
        <HolidaySwitch />
      </FormField>
    </Fields>
  );
}

function MeHabits() {
  return (
    <Fields>
      <Switch label="Видаляти транскрипцію разом із відео" defaultChecked />
      <FormField label="Поширення посилань" htmlFor="np-me-links">
        <Select
          id="np-me-links"
          defaultValue="members"
          options={[
            { value: 'members', label: 'Лише учасникам' },
            { value: 'anyone', label: 'Усім за посиланням' }
          ]}
        />
      </FormField>
    </Fields>
  );
}

function MeNotifications() {
  return (
    <Fields>
      <Switch label="Завдання мені" defaultChecked />
      <Switch label="Каталоги" defaultChecked />
      <Switch label="Монтажі" />
      <Switch label="Запуски" defaultChecked />
    </Fields>
  );
}

function MeSession() {
  return (
    <Fields>
      <div className="np-line">
        <span className="np-line-name">Цей браузер · Chrome, macOS</span>
      </div>
      <div>
        <Button variant="secondary">Вийти</Button>
      </div>
    </Fields>
  );
}

function ComputerApp() {
  return (
    <Fields>
      <div className="np-line">
        <span className="np-status-dot np-status-dot-ok" aria-hidden="true" />
        <span className="np-line-name">Soty підключено</span>
      </div>
      <div className="np-line">
        <span className="np-line-name">
          Версія {COMPUTER.version} · {COMPUTER.latest ? 'Актуальна' : 'Є оновлення'}
        </span>
      </div>
      <div>
        <Button variant="secondary">Перевірити оновлення</Button>
      </div>
    </Fields>
  );
}

function ComputerPower() {
  const [power, setPower] = useState<number>(COMPUTER.powerLimit);
  return (
    <Fields>
      <FormField label="Потужність">
        <Slider min={20} max={100} value={power} onChange={setPower} aria-label="Потужність" />
      </FormField>
    </Fields>
  );
}

export function SettingsPaneBody({ page }: { page: SettingsPageId }) {
  switch (page) {
    case 'space-general':
      return <SpaceGeneral />;
    case 'space-members':
      return <MembersList />;
    case 'space-tags':
      return <SpaceTags />;
    case 'space-restitch':
      return <SpaceRestitch />;
    case 'space-catalogs':
      return <SpaceCatalogs />;
    case 'space-connections':
      return <SpaceConnections />;
    case 'space-storage':
      return <SpaceStorage />;
    case 'space-history':
      return <HistoryTimeline />;
    case 'me-profile':
      return <MeProfile />;
    case 'me-appearance':
      return <MeAppearance />;
    case 'me-habits':
      return <MeHabits />;
    case 'me-notifications':
      return <MeNotifications />;
    case 'me-session':
      return <MeSession />;
    case 'computer-app':
      return <ComputerApp />;
    case 'computer-power':
      return <ComputerPower />;
  }
}
