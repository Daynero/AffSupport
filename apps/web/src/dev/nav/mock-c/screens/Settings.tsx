import { useState } from 'react';
import type { ReactNode } from 'react';
import { LogOut, Plus, X } from 'lucide-react';
import {
  Alert,
  Button,
  FormField,
  IconButton,
  Input,
  InputTags,
  SegmentedControl,
  Select,
  Slider,
  Switch
} from '../../../../components/ui';
import { ICON_SIZE, ICON_STROKE } from '../../../../components/icons';
import { canManage, COMPUTER, ME, MY_SETTINGS_LABEL, SPACE_SETTINGS_LABEL } from '../../model';
import type { ProtoNav, SettingsOwner, SettingsPageId } from '../../model';
import { MenuRow, PersonAvatar, SettingsNav, SpaceTile } from '../../shared/index';
import { HolidaySwitch } from '../../shared/panels';
import { SETTINGS_TITLES } from '../../shared/settings-titles';
import { Facts, NameModal } from '../parts';
import { PowerSlider, signOut, StartControl } from '../panels';
import { ScreenTransition } from '../ScreenTransition';
import type { Move } from '../ScreenTransition';
import { change, changeMe, changeSettings, changeSpace, useMock, useSpaceData } from '../store';
import { HistoryBody, MembersPane, StorageBody } from './Space';

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="np-line">
      <span className="np-line-name">{label}</span>
      {children}
    </div>
  );
}

function General({ nav, locked }: { nav: ProtoNav; locked: boolean }) {
  const [name, setName] = useState(nav.space.name);
  const clean = name.trim();
  return (
    <form
      className="np-fields"
      onSubmit={event => {
        event.preventDefault();
        change(data => ({
          ...data,
          spaces: data.spaces.map(space =>
            space.id === nav.spaceId ? { ...space, name: clean } : space
          )
        }));
      }}
    >
      <FormField label="Назва" htmlFor="np-c-space-name">
        <Input
          id="np-c-space-name"
          value={name}
          maxLength={40}
          disabled={locked}
          onChange={event => setName(event.target.value)}
        />
      </FormField>
      {!locked && (
        <div>
          <Button color="primary" type="submit" disabled={!clean || clean === nav.space.name}>
            Зберегти
          </Button>
        </div>
      )}
    </form>
  );
}

const TAG_GROUPS = [
  ['tasks', 'Завдання'],
  ['accounts', 'Акаунти'],
  ['materials', 'Матеріали']
] as const;

function Tags({ nav, locked }: { nav: ProtoNav; locked: boolean }) {
  const data = useSpaceData(nav.spaceId);
  const set = (group: string, tags: ReadonlyArray<string>) =>
    changeSpace(nav.spaceId, now => ({ ...now, tags: { ...now.tags, [group]: tags } }));
  return (
    <div className="np-fields">
      {TAG_GROUPS.map(([id, label]) => {
        const tags = data.tags[id] ?? [];
        return (
          <FormField key={id} label={label}>
            <InputTags
              values={[...tags]}
              disabled={locked}
              placeholder="Новий тег"
              removeLabel={(tag: string) => `Прибрати ${tag}`}
              onRemove={(tag: string) =>
                set(
                  id,
                  tags.filter(item => item !== tag)
                )
              }
              onAdd={(tag: string) => {
                const clean = tag.trim();
                if (clean && !tags.includes(clean)) set(id, [...tags, clean]);
              }}
            />
          </FormField>
        );
      })}
    </div>
  );
}

function Connections({ nav, locked }: { nav: ProtoNav; locked: boolean }) {
  const { managers } = useSpaceData(nav.spaceId);
  const [adding, setAdding] = useState(false);
  const set = (next: ReadonlyArray<string>) =>
    changeSpace(nav.spaceId, now => ({ ...now, managers: next }));
  return (
    <>
      {managers.length === 0 && <span className="np-row-hint">Нічого не підключено</span>}
      {managers.map(name => (
        <Line key={name} label={`Meta · ${name}`}>
          {!locked && (
            <IconButton
              label={`Відключити: ${name}`}
              size="sm"
              onClick={() => set(managers.filter(item => item !== name))}
            >
              <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </IconButton>
          )}
        </Line>
      ))}
      {!locked && (
        <div>
          <Button
            variant="outline"
            size="sm"
            leading={<Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            onClick={() => setAdding(true)}
          >
            Підключити Meta
          </Button>
        </div>
      )}
      {adding && (
        <NameModal
          title="Підключити Meta"
          label="Бізнес-менеджер"
          submit="Підключити"
          taken={managers}
          onClose={() => setAdding(false)}
          onSubmit={name => {
            set([...managers, name]);
            setAdding(false);
          }}
        />
      )}
    </>
  );
}

function Restitch({ nav, locked }: { nav: ProtoNav; locked: boolean }) {
  const { settings } = useSpaceData(nav.spaceId);
  return (
    <div className="np-fields">
      <FormField label="Формат">
        <Select
          aria-label="Формат"
          disabled={locked}
          value={settings.restitchFormat}
          onChange={restitchFormat => changeSettings(nav.spaceId, { restitchFormat })}
          options={['9:16', '4:5', '1:1'].map(value => ({ value, label: value }))}
        />
      </FormField>
      <FormField label={`Довжина · ${settings.restitchMinutes} хв`}>
        <Slider
          aria-label="Довжина"
          min={1}
          max={30}
          disabled={locked}
          value={settings.restitchMinutes}
          onChange={restitchMinutes => changeSettings(nav.spaceId, { restitchMinutes })}
        />
      </FormField>
      <FormField label="Якість">
        <Select
          aria-label="Якість"
          disabled={locked}
          value={settings.restitchQuality}
          onChange={restitchQuality => changeSettings(nav.spaceId, { restitchQuality })}
          options={[
            { value: 'high', label: 'Висока' },
            { value: 'medium', label: 'Середня' }
          ]}
        />
      </FormField>
      <Switch
        label="Зберігати звук"
        disabled={locked}
        checked={settings.restitchSound}
        onChange={restitchSound => changeSettings(nav.spaceId, { restitchSound })}
      />
    </div>
  );
}

function CatalogSettings({ nav, locked }: { nav: ProtoNav; locked: boolean }) {
  const { settings } = useSpaceData(nav.spaceId);
  return (
    <div className="np-fields">
      <FormField label="Оновлення нових каталогів">
        <Select
          aria-label="Оновлення нових каталогів"
          disabled={locked}
          value={settings.catalogSchedule}
          onChange={catalogSchedule => changeSettings(nav.spaceId, { catalogSchedule })}
          options={['щодня 09:00', 'щогодини', 'щотижня', 'вручну'].map(value => ({
            value,
            label: value
          }))}
        />
      </FormField>
      <Switch
        label="Картинки з пулу Soty"
        disabled={locked}
        checked={settings.catalogImages}
        onChange={catalogImages => changeSettings(nav.spaceId, { catalogImages })}
      />
    </div>
  );
}

function Profile() {
  const { me } = useMock();
  const [name, setName] = useState(me.name);
  const clean = name.trim();
  return (
    <form
      className="np-fields"
      onSubmit={event => {
        event.preventDefault();
        changeMe({ name: clean });
      }}
    >
      <div className="np-profile-head">
        <PersonAvatar person={ME} size="lg" />
        <span className="np-row-hint">{ME.email}</span>
      </div>
      <FormField label="Ім’я" htmlFor="np-c-my-name">
        <Input
          id="np-c-my-name"
          value={name}
          maxLength={40}
          onChange={event => setName(event.target.value)}
        />
      </FormField>
      <div>
        <Button color="primary" type="submit" disabled={!clean || clean === me.name}>
          Зберегти
        </Button>
      </div>
    </form>
  );
}

function Mine({ page }: { page: SettingsPageId }) {
  const { me } = useMock();
  switch (page) {
    case 'me-profile':
      return <Profile />;
    case 'me-appearance':
      return (
        <Line label="Святкове оформлення">
          <HolidaySwitch />
        </Line>
      );
    case 'me-habits':
      return (
        <div className="np-fields">
          <FormField label="Простір відкривати">
            <StartControl size="md" />
          </FormField>
          <FormField label="Хто відкриває мої посилання">
            <SegmentedControl
              label="Хто відкриває мої посилання"
              size="md"
              value={me.links}
              onChange={links => changeMe({ links })}
              options={[
                { value: 'members', label: 'Учасники' },
                { value: 'all', label: 'Усі' }
              ]}
            />
          </FormField>
          <Switch
            label="Транскрипт після завантаження"
            checked={me.dropTranscripts}
            onChange={dropTranscripts => changeMe({ dropTranscripts })}
          />
        </div>
      );
    case 'me-notifications':
      return (
        <div className="np-fields">
          <Switch
            label="Завдання"
            checked={me.noteTasks}
            onChange={noteTasks => changeMe({ noteTasks })}
          />
          <Switch
            label="Каталоги"
            checked={me.noteCatalogs}
            onChange={noteCatalogs => changeMe({ noteCatalogs })}
          />
          <Switch
            label="Запуски"
            checked={me.noteLaunches}
            onChange={noteLaunches => changeMe({ noteLaunches })}
          />
          <Switch
            label="Монтажі"
            checked={me.noteMontages}
            onChange={noteMontages => changeMe({ noteMontages })}
          />
        </div>
      );
    case 'me-session':
      return (
        <Line label={ME.email}>
          <Button
            variant="outline"
            leading={<LogOut size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            onClick={signOut}
          >
            Вийти
          </Button>
        </Line>
      );
    case 'computer-power':
      return (
        <FormField label={`Потужність · ${me.power}%`}>
          <PowerSlider />
        </FormField>
      );
    default:
      return (
        <Facts
          items={[
            ['Стан', 'Підключено'],
            ['Версія', COMPUTER.version]
          ]}
        />
      );
  }
}

function Page({ nav, page }: { nav: ProtoNav; page: SettingsPageId }) {
  const locked = !canManage(nav.space);
  switch (page) {
    case 'space-general':
      return <General nav={nav} locked={locked} />;
    case 'space-members':
      return <MembersPane nav={nav} />;
    case 'space-tags':
      return <Tags nav={nav} locked={locked} />;
    case 'space-restitch':
      return <Restitch nav={nav} locked={locked} />;
    case 'space-catalogs':
      return <CatalogSettings nav={nav} locked={locked} />;
    case 'space-connections':
      return <Connections nav={nav} locked={locked} />;
    case 'space-storage':
      return <StorageBody nav={nav} />;
    case 'space-history':
      return <HistoryBody nav={nav} />;
    default:
      return <Mine page={page} />;
  }
}

export function Settings({
  nav,
  page,
  owner,
  move
}: {
  nav: ProtoNav;
  page: SettingsPageId;
  owner: SettingsOwner;
  move: Move;
}) {
  return (
    <div className="np-c-settings-layout">
      <div className="np-c-settings-nav">
        <SettingsNav
          current={page}
          owners={owner === 'space' ? ['space'] : ['me', 'computer']}
          hrefFor={id => nav.href('settings', id)}
          onPick={id => nav.go('settings', id)}
        />
        <div className="np-c-settings-cross">
          {owner === 'space' ? (
            <MenuRow
              leading={<PersonAvatar person={ME} size="sm" />}
              label={MY_SETTINGS_LABEL}
              href={nav.href('settings', 'me-profile')}
              onPress={() => nav.go('settings', 'me-profile')}
            />
          ) : (
            <MenuRow
              leading={<SpaceTile space={nav.space} size="sm" />}
              label={SPACE_SETTINGS_LABEL}
              href={nav.href('settings', 'space-general')}
              onPress={() => nav.go('settings', 'space-general')}
            />
          )}
        </div>
      </div>
      <ScreenTransition
        screenKey={page}
        scope={`${nav.spaceId}|settings`}
        move={move}
        layerClassName="np-c-settings-pane"
      >
        {owner === 'space' && !canManage(nav.space) && (
          <Alert
            color="neutral"
            variant="subtle"
            live="none"
            title="Змінює власник або адміністратор простору"
          />
        )}
        <section className="np-pane" aria-labelledby={`np-c-pane-${page}`}>
          <h1 id={`np-c-pane-${page}`} className="np-pane-title">
            {SETTINGS_TITLES[page]}
          </h1>
          <Page nav={nav} page={page} />
        </section>
      </ScreenTransition>
    </div>
  );
}
