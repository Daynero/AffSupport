import type { ReactNode } from 'react';
import { Keyboard, LayoutGrid, LogOut, Mail, Plus, Settings, UserRound } from 'lucide-react';
import { Button, Progress, SegmentedControl, Slider } from '../../../components/ui';
import {
  COMPUTER,
  COMPUTER_LABEL,
  followInApp,
  ME,
  MY_SETTINGS_LABEL,
  SPACE_SETTINGS_LABEL
} from '../model';
import type { ProtoNav } from '../model';
import { MenuGroup, MenuRow, PersonAvatar, SpaceTile } from '../shared/index';
import { HolidaySwitch } from '../shared/panels';
import { enterSpace, NEW } from './nav';
import { change, changeMe, markNotes, spaceData, troubles, useMock, workOf } from './store';
import type { StartMode } from './store';

interface PanelProps {
  nav: ProtoNav;
  onClose: () => void;
}

export function SpacesPanel({ nav, onClose }: PanelProps) {
  const mock = useMock();
  const then = (step: () => void) => () => {
    step();
    onClose();
  };
  return (
    <div className="np-panel">
      <MenuGroup>
        {mock.spaces.map(space => (
          <MenuRow
            key={space.id}
            leading={<SpaceTile space={space} size="sm" />}
            label={space.name}
            hint={space.role}
            current={space.id === nav.spaceId}
            trailing={
              troubles(spaceData(mock, space.id)).length > 0 ? (
                <span className="np-dot np-dot-warning" role="img" aria-label="Потрібна увага" />
              ) : undefined
            }
            onPress={then(() => enterSpace(nav, space.id))}
          />
        ))}
      </MenuGroup>
      <MenuGroup>
        {mock.invitations.length > 0 && (
          <MenuRow
            icon={Mail}
            label={`Запрошення · ${mock.invitations.length}`}
            href={nav.href('spaces')}
            onPress={then(() => nav.go('spaces'))}
          />
        )}
        <MenuRow icon={Plus} label="Новий простір" onPress={then(() => nav.go('spaces', NEW))} />
        <MenuRow
          icon={LayoutGrid}
          label="Усі простори"
          href={nav.href('spaces')}
          onPress={then(() => nav.go('spaces'))}
        />
        <MenuRow
          icon={Settings}
          label={SPACE_SETTINGS_LABEL}
          href={nav.href('settings', 'space-general')}
          onPress={then(() => nav.go('settings', 'space-general'))}
        />
      </MenuGroup>
    </div>
  );
}

export function NotesPanel({ nav, onClose }: PanelProps) {
  const mock = useMock();
  const unread = mock.notes.some(note => note.unread);
  return (
    <div className="np-panel np-notes">
      <div className="np-notes-head">
        <h2 className="np-notes-title">Сповіщення</h2>
        <Button variant="ghost" size="sm" disabled={!unread} onClick={() => markNotes('all')}>
          Прочитати все
        </Button>
      </div>
      <ul className="np-notes-list np-c-notes-list">
        {mock.notes.map(note => (
          <li key={note.id}>
            <a
              className="np-note"
              href={nav.href(note.place, note.sub ?? null)}
              onClick={event =>
                followInApp(event, () => {
                  markNotes([note.id]);
                  nav.to({ spaceId: note.spaceId, place: note.place, sub: note.sub ?? null });
                  onClose();
                })
              }
            >
              <span
                className={`np-dot ${note.unread ? 'np-dot-primary' : 'np-dot-none'}`}
                role={note.unread ? 'img' : undefined}
                aria-label={note.unread ? 'Непрочитане' : undefined}
              />
              <span className="np-note-copy">
                <span className="np-note-title">{note.title}</span>
                <span className="np-note-detail">{note.detail}</span>
              </span>
              <span className="np-row-hint">{note.when}</span>
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function PowerSlider() {
  const { me } = useMock();
  return (
    <Slider
      min={20}
      max={100}
      value={me.power}
      onChange={power => changeMe({ power })}
      aria-label="Потужність"
    />
  );
}

export function ProgramPanel({ nav, onClose }: PanelProps) {
  const mock = useMock();
  const work = workOf(spaceData(mock, nav.spaceId));
  return (
    <div className="np-panel">
      <MenuGroup label={COMPUTER_LABEL}>
        <div className="np-row np-row-static">
          <span className="np-status-dot np-status-dot-ok" aria-hidden="true" />
          <span className="np-row-label">Soty підключено</span>
          <span className="np-row-hint">Версія {COMPUTER.version}</span>
        </div>
        <div className="np-status-power">
          <span className="np-row-label">Потужність</span>
          <PowerSlider />
        </div>
      </MenuGroup>
      <MenuGroup label="Зараз працює">
        {work.length === 0 && (
          <div className="np-row np-row-static">
            <span className="np-row-label">Нічого</span>
          </div>
        )}
        {work.map(item => (
          <a
            key={item.id}
            className="np-row np-c-work"
            href={nav.href(item.place, item.sub)}
            onClick={event =>
              followInApp(event, () => {
                nav.go(item.place, item.sub);
                onClose();
              })
            }
          >
            <span className="np-row-label">{item.label}</span>
            <Progress value={Math.round(item.progress)} size="xs" label={item.label} />
          </a>
        ))}
      </MenuGroup>
      <MenuGroup>
        <MenuRow
          icon={Settings}
          label="Програма Soty"
          href={nav.href('settings', 'computer-app')}
          onPress={() => {
            nav.go('settings', 'computer-app');
            onClose();
          }}
        />
      </MenuGroup>
    </div>
  );
}

export function StartControl({ size = 'xs' }: { size?: 'xs' | 'md' }) {
  const { me } = useMock();
  return (
    <SegmentedControl<StartMode>
      label="Простір відкривати"
      size={size}
      value={me.start}
      onChange={start => changeMe({ start })}
      options={[
        { value: 'hub', label: 'Огляд' },
        { value: 'last', label: 'Де був' },
        { value: 'explorer', label: 'Провідник' }
      ]}
    />
  );
}

function ControlRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="np-row np-row-static">
      <span className="np-row-label">{label}</span>
      {children}
    </div>
  );
}

export function signOut(): void {
  change(data => ({ ...data, signedOut: true }));
}

export function ProfilePanel({ nav, onClose, onKeys }: PanelProps & { onKeys: () => void }) {
  const { me } = useMock();
  return (
    <div className="np-panel np-c-profile">
      <div className="np-profile-head">
        <PersonAvatar person={ME} size="lg" />
        <div className="np-profile-copy">
          <div className="np-profile-name">{me.name}</div>
          <div className="np-row-hint">{ME.email}</div>
        </div>
      </div>
      <MenuGroup>
        <MenuRow
          icon={UserRound}
          label={MY_SETTINGS_LABEL}
          href={nav.href('settings', 'me-profile')}
          onPress={() => {
            nav.go('settings', 'me-profile');
            onClose();
          }}
        />
        <MenuRow
          icon={Keyboard}
          label="Гарячі клавіші"
          hint="⌘/"
          onPress={() => {
            onKeys();
            onClose();
          }}
        />
      </MenuGroup>
      <MenuGroup>
        <ControlRow label="Старт">
          <StartControl />
        </ControlRow>
        <ControlRow label="Святкове оформлення">
          <HolidaySwitch />
        </ControlRow>
      </MenuGroup>
      <MenuGroup>
        <MenuRow
          icon={LogOut}
          label="Вийти"
          tone="danger"
          onPress={() => {
            onClose();
            signOut();
          }}
        />
      </MenuGroup>
    </div>
  );
}
