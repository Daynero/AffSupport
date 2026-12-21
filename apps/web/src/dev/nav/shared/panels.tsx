import { useState } from 'react';
import type { ReactNode } from 'react';
import {
  BookOpen,
  CreditCard,
  Keyboard,
  LayoutGrid,
  LifeBuoy,
  LogOut,
  Mail,
  Plus,
  ShieldCheck,
  Sparkles,
  UserRound
} from 'lucide-react';
import {
  buildRoute,
  CELLS,
  BACKGROUND_WORK,
  COMPUTER,
  COMPUTER_LABEL,
  INVITATIONS,
  ME,
  MY_SETTINGS_LABEL,
  NOTIFICATIONS,
  SPACES,
  followInApp,
  useProtoNav
} from '../model';
import { Button, Progress, Slider, Switch } from '../../../components/ui';
import { LanguageControl, ThemeControl } from './controls';
import { PersonAvatar, SpaceTile } from './identity';
import { MenuGroup, MenuRow } from './menu';

/** Two rows that carry a control instead of a command. */
function ControlRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="np-row np-row-static">
      <span className="np-row-label">{label}</span>
      {children}
    </div>
  );
}

export function SpaceSwitcherPanel({
  onClose,
  children
}: {
  onClose: () => void;
  children?: ReactNode;
}) {
  const nav = useProtoNav();
  return (
    <div className="np-panel">
      <MenuGroup>
        {SPACES.map(space => (
          <MenuRow
            key={space.id}
            leading={<SpaceTile space={space} size="sm" />}
            label={space.name}
            hint={space.role}
            current={space.id === nav.space.id}
            trailing={
              space.attention ? (
                <span className="np-dot np-dot-warning" role="img" aria-label="Потрібна увага" />
              ) : undefined
            }
            href={buildRoute({
              variant: nav.variant,
              place: 'explorer',
              sub: null,
              spaceId: space.id,
              more: nav.more
            })}
            onPress={() => {
              nav.setSpace(space.id);
              onClose();
            }}
          />
        ))}
      </MenuGroup>
      <MenuGroup>
        <MenuRow
          icon={Mail}
          label={`Запрошення · ${INVITATIONS.length}`}
          href={nav.href('spaces')}
          onPress={() => {
            nav.go('spaces');
            onClose();
          }}
        />
        <MenuRow icon={Plus} label="Новий простір" onPress={onClose} />
        <MenuRow
          icon={LayoutGrid}
          label="Усі простори"
          href={nav.href('spaces')}
          onPress={() => {
            nav.go('spaces');
            onClose();
          }}
        />
      </MenuGroup>
      {children && <MenuGroup>{children}</MenuGroup>}
    </div>
  );
}

export function ProfilePanel({ onClose, children }: { onClose: () => void; children?: ReactNode }) {
  const nav = useProtoNav();
  const go = (place: 'settings' | 'admin', sub: string | null) => () => {
    nav.go(place, sub);
    onClose();
  };
  return (
    <div className="np-panel">
      <div className="np-profile-head">
        <PersonAvatar person={ME} size="lg" />
        <div className="np-profile-copy">
          <div className="np-profile-name">{ME.name}</div>
          <div className="np-row-hint">{ME.email}</div>
        </div>
      </div>
      <MenuGroup>
        <MenuRow
          icon={UserRound}
          label={MY_SETTINGS_LABEL}
          href={nav.href('settings', 'me-profile')}
          onPress={go('settings', 'me-profile')}
        />
        <MenuRow
          icon={CreditCard}
          label={`Чарунки · ${CELLS}`}
          hint="Тариф"
          href={nav.href('settings', 'space-storage')}
          onPress={go('settings', 'space-storage')}
        />
      </MenuGroup>
      <MenuGroup>
        <ControlRow label="Тема">
          <ThemeControl size="xs" />
        </ControlRow>
        <ControlRow label="Мова">
          <LanguageControl size="xs" />
        </ControlRow>
      </MenuGroup>
      {children && <MenuGroup>{children}</MenuGroup>}
      <MenuGroup>
        <MenuRow
          icon={ShieldCheck}
          label="Адмін-панель"
          href={nav.href('admin')}
          onPress={go('admin', null)}
        />
        <MenuRow icon={LogOut} label="Вийти" tone="danger" onPress={onClose} />
      </MenuGroup>
    </div>
  );
}

export function HelpPanel({ onClose }: { onClose: () => void }) {
  const nav = useProtoNav();
  const [hints, setHints] = useState(true);
  return (
    <div className="np-panel">
      <MenuGroup>
        <ControlRow label="Відеопідказки">
          <Switch size="sm" checked={hints} onChange={setHints} aria-label="Відеопідказки" />
        </ControlRow>
      </MenuGroup>
      <MenuGroup>
        <MenuRow
          icon={BookOpen}
          label="Альманах"
          href={nav.href('almanac')}
          onPress={() => {
            nav.go('almanac');
            onClose();
          }}
        />
        <MenuRow icon={Keyboard} label="Гарячі клавіші" hint="⌘/" onPress={onClose} />
        <MenuRow icon={LifeBuoy} label="Техпідтримка" onPress={onClose} />
        <MenuRow icon={Sparkles} label="Що нового" onPress={onClose} />
      </MenuGroup>
    </div>
  );
}

export function NotificationsPanel({
  onClose,
  bare = false
}: {
  onClose?: () => void;
  /** Without its own title, where the page already has one. */
  bare?: boolean;
}) {
  const nav = useProtoNav();
  const [read, setRead] = useState<ReadonlySet<string>>(new Set());
  return (
    <div className="np-panel np-notes">
      <div className="np-notes-head">
        {!bare && <h2 className="np-notes-title">Сповіщення</h2>}
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setRead(new Set(NOTIFICATIONS.map(item => item.id)))}
        >
          Прочитати все
        </Button>
      </div>
      <ul className="np-notes-list">
        {NOTIFICATIONS.map(item => {
          const unread = Boolean(item.unread) && !read.has(item.id);
          return (
            <li key={item.id}>
              <a
                className="np-note"
                href={nav.href(item.place)}
                onClick={event =>
                  followInApp(event, () => {
                    nav.go(item.place);
                    onClose?.();
                  })
                }
              >
                <span
                  className={`np-dot${unread ? ' np-dot-primary' : ' np-dot-none'}`}
                  role={unread ? 'img' : undefined}
                  aria-label={unread ? 'Непрочитане' : undefined}
                />
                <span className="np-note-copy">
                  <span className="np-note-title">{item.title}</span>
                  <span className="np-note-detail">{item.detail}</span>
                </span>
                <span className="np-row-hint">{item.when}</span>
              </a>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function StatusPanel({ onClose }: { onClose?: () => void }) {
  const nav = useProtoNav();
  const [power, setPower] = useState<number>(COMPUTER.powerLimit);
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
          <Slider min={20} max={100} value={power} onChange={setPower} aria-label="Потужність" />
        </div>
      </MenuGroup>
      {BACKGROUND_WORK.length > 0 && (
        <MenuGroup label="Зараз працює">
          {BACKGROUND_WORK.map(work => (
            <div key={work.id} className="np-status-work">
              <span className="np-row-label">{work.label}</span>
              <Progress value={Math.round(work.progress * 100)} size="xs" label={work.label} />
            </div>
          ))}
        </MenuGroup>
      )}
      <MenuGroup label={nav.space.name}>
        <div className="np-row np-row-static">
          <span className="np-row-label">Синхронізовано щойно</span>
        </div>
        <MenuRow
          label="Програма Soty"
          href={nav.href('settings', 'computer-app')}
          onPress={() => {
            nav.go('settings', 'computer-app');
            onClose?.();
          }}
        />
      </MenuGroup>
    </div>
  );
}
