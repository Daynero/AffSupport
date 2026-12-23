import { useId, useState } from 'react';
import { History as HistoryIcon, Mail, Plus, RotateCcw, Trash2, UserPlus } from 'lucide-react';
import {
  Button,
  Chip,
  FormField,
  HoldToConfirmButton,
  Input,
  Progress,
  SegmentedControl,
  Select,
  Timeline
} from '../../../../components/ui';
import { ICON_SIZE, ICON_STROKE } from '../../../../components/icons';
import { canManage, ME } from '../../model';
import type { MockPerson, ProtoNav } from '../../model';
import { PageBar, PersonAvatar, SpaceTile } from '../../shared/index';
import { ALL_FILES, person } from '../../shared/mock-content';
import { restoreFiles, sizeOf } from '../files';
import { closeOver, enterSpace, NEW } from '../nav';
import { count, filesWord, FormModal, ListTable, NameModal, Nothing } from '../parts';
import {
  change,
  changeSpace,
  createSpace,
  memberPerson,
  newId,
  planOf,
  PLANS,
  record,
  spaceData,
  usedGb,
  usedShare,
  useMock,
  useSpaceData
} from '../store';
import type { MemberItem, PlanId } from '../store';
import { gb } from '../text';
import { say } from '../toast';

/* ── Members ────────────────────────────────────────────────────────────── */

type Role = MockPerson['role'];
const ROLES: ReadonlyArray<Role> = ['Адміністратор', 'Учасник'];

function Invite({ nav, onClose }: { nav: ProtoNav; onClose: () => void }) {
  const id = useId();
  const data = useSpaceData(nav.spaceId);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('Учасник');
  const clean = email.trim().toLowerCase();
  const taken = data.members.some(
    member => memberPerson(member).email === clean || member.email === clean
  );
  return (
    <FormModal
      title="Запросити"
      submit="Надіслати"
      disabled={!/^\S+@\S+\.\S+$/.test(clean) || taken}
      onClose={onClose}
      onSubmit={() => {
        changeSpace(nav.spaceId, now => ({
          ...now,
          members: [...now.members, { id: newId('i'), role, email: clean }],
          ...record(now, `Запрошено ${clean}`)
        }));
        onClose();
      }}
    >
      <FormField label="Пошта" htmlFor={id} error={taken ? 'Уже в просторі' : undefined}>
        <Input
          id={id}
          type="email"
          value={email}
          onChange={event => setEmail(event.target.value)}
        />
      </FormField>
      <FormField label="Роль">
        <SegmentedControl<Role>
          label="Роль"
          size="sm"
          value={role}
          onChange={setRole}
          options={ROLES.map(value => ({ value, label: value }))}
        />
      </FormField>
    </FormModal>
  );
}

export function MembersList({ nav }: { nav: ProtoNav }) {
  const data = useSpaceData(nav.spaceId);
  const manage = canManage(nav.space);
  const { spaceId } = nav;
  const remove = (member: MemberItem) => {
    changeSpace(spaceId, now => ({
      ...now,
      members: now.members.filter(item => item.id !== member.id)
    }));
    say(`${memberPerson(member).name}: доступ закрито`, () =>
      changeSpace(spaceId, now => ({ ...now, members: [...now.members, member] }))
    );
  };
  return (
    <ul className="np-c-people">
      {data.members.map(member => {
        const who = memberPerson(member);
        const editable = manage && member.role !== 'Власник' && member.id !== ME.id;
        return (
          <li key={member.id} className="np-c-person">
            <PersonAvatar person={who} size="md" />
            <span className="np-c-recent-copy">
              <span className="np-c-recent-title">{who.name}</span>
              <span className="np-c-recent-where">{who.email}</span>
            </span>
            {editable ? (
              <>
                <Select
                  size="sm"
                  className="np-c-role-select"
                  aria-label={`Роль: ${who.name}`}
                  value={member.role}
                  onChange={role =>
                    changeSpace(spaceId, now => ({
                      ...now,
                      members: now.members.map(item =>
                        item.id === member.id ? { ...item, role: role as Role } : item
                      )
                    }))
                  }
                  options={ROLES.map(value => ({ value, label: value }))}
                />
                <Button size="sm" variant="ghost" onClick={() => remove(member)}>
                  Вилучити
                </Button>
              </>
            ) : (
              <span className="np-row-hint">{member.role}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function InviteButton({ nav, onPress }: { nav: ProtoNav; onPress?: () => void }) {
  if (!canManage(nav.space)) return null;
  return (
    <Button
      size="sm"
      color="primary"
      leading={<UserPlus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
      onClick={onPress ?? (() => nav.go('members', NEW))}
    >
      Запросити
    </Button>
  );
}

export function Members({ nav }: { nav: ProtoNav }) {
  return (
    <div className="np-place">
      <PageBar title="Учасники">
        <InviteButton nav={nav} />
      </PageBar>
      <div className="np-page-body">
        <MembersList nav={nav} />
      </div>
      {nav.sub === NEW && canManage(nav.space) && (
        <Invite nav={nav} onClose={() => closeOver(nav)} />
      )}
    </div>
  );
}

/** The same people inside the settings, where the form opens in place. */
export function MembersPane({ nav }: { nav: ProtoNav }) {
  const [inviting, setInviting] = useState(false);
  return (
    <>
      <div>
        <InviteButton nav={nav} onPress={() => setInviting(true)} />
      </div>
      <MembersList nav={nav} />
      {inviting && <Invite nav={nav} onClose={() => setInviting(false)} />}
    </>
  );
}

/* ── Storage and plan ───────────────────────────────────────────────────── */

export function StorageBody({ nav }: { nav: ProtoNav }) {
  const data = useSpaceData(nav.spaceId);
  const share = usedShare(data);
  const sum = (items: ReadonlyArray<{ mb: number }>) =>
    items.reduce((total, item) => total + item.mb, 0) / 1000;
  const audio = data.files.filter(file => /\.(mp3|wav|m4a)$/i.test(file.name));
  const video = data.files.filter(file => !audio.includes(file));
  const parts: ReadonlyArray<readonly [string, number]> = [
    ['Відео', sum(video) + data.baseGb],
    ['Звук', sum(audio)],
    ['Кошик', sum(data.trash)]
  ];
  const plan = planOf(data);
  return (
    <>
      <div className="np-c-storage">
        <strong className="np-c-storage-sum">
          {gb(usedGb(data))} з {plan.gb} ГБ
        </strong>
        <Progress
          value={share}
          size="sm"
          label="Сховище"
          color={share >= 85 ? 'warning' : undefined}
        />
      </div>
      <dl className="np-c-facts">
        {parts.map(([name, value]) => (
          <div key={name} className="np-c-fact">
            <dt>{name}</dt>
            <dd>{gb(value)} ГБ</dd>
          </div>
        ))}
      </dl>
      <div>
        <Button variant="outline" size="sm" onClick={() => nav.go('trash')}>
          Відкрити кошик
        </Button>
      </div>
      <ul className="np-c-plans" aria-label="Тариф">
        {PLANS.map(item => {
          const current = item.id === plan.id;
          const tooSmall = usedGb(data) > item.gb || data.members.length > item.seats;
          return (
            <li key={item.id} className="np-c-plan" data-current={current ? 'true' : undefined}>
              <span className="np-c-plan-name">{item.id}</span>
              <span className="np-row-hint">
                {item.gb} ГБ · {count(item.seats, 'місце', 'місця', 'місць')}
              </span>
              {(current || canManage(nav.space)) && (
                <Button
                  size="sm"
                  variant={current ? 'soft' : 'outline'}
                  disabled={current || tooSmall}
                  onClick={() => {
                    const before: PlanId = plan.id;
                    const set = (id: PlanId) =>
                      changeSpace(nav.spaceId, now => ({ ...now, plan: id }));
                    set(item.id);
                    say(`Тариф ${item.id}`, () => set(before));
                  }}
                >
                  {current ? 'Зараз' : 'Обрати'}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

export function Storage({ nav }: { nav: ProtoNav }) {
  return (
    <div className="np-place">
      <PageBar title="Сховище" />
      <div className="np-page-body">
        <div className="np-c-detail">
          <StorageBody nav={nav} />
        </div>
      </div>
    </div>
  );
}

/* ── Trash ──────────────────────────────────────────────────────────────── */

export function Trash({ nav }: { nav: ProtoNav }) {
  const data = useSpaceData(nav.spaceId);
  const total = data.trash.reduce((sum, item) => sum + item.mb, 0);
  return (
    <div className="np-place">
      <PageBar title="Кошик">
        {canManage(nav.space) && data.trash.length > 0 && (
          <HoldToConfirmButton
            hint="Утримуйте, щоб очистити"
            onConfirm={() => {
              changeSpace(nav.spaceId, now => ({
                ...now,
                trash: [],
                ...record(now, `Кошик очищено: ${filesWord(now.trash.length)}`, 'warning')
              }));
              // Takes the place of a «Повернути» that has nothing to bring back any more.
              say('Кошик очищено');
            }}
          >
            Очистити · {sizeOf(total)}
          </HoldToConfirmButton>
        )}
      </PageBar>
      <div className="np-page-body">
        {data.trash.length === 0 ? (
          <Nothing icon={Trash2} title="Кошик порожній" />
        ) : (
          <ListTable
            nav={nav}
            place="trash"
            label="Кошик"
            columns="minmax(160px, 2fr) minmax(96px, 1fr) minmax(112px, 1fr) 96px 136px"
            head={['Назва', 'Звідки', 'Хто', 'Коли', '']}
            rows={data.trash.map(item => ({
              id: item.id,
              name: item.name,
              cells: [
                item.folder ?? ALL_FILES,
                person(item.by).name,
                item.removed,
                <Button
                  key="back"
                  size="sm"
                  variant="ghost"
                  leading={
                    <RotateCcw size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  }
                  onClick={() => {
                    restoreFiles(nav.spaceId, [item.id]);
                    say(`«${item.name}» знову у «${item.folder ?? ALL_FILES}»`);
                  }}
                >
                  Відновити
                </Button>
              ]
            }))}
          />
        )}
      </div>
    </div>
  );
}

/* ── History ────────────────────────────────────────────────────────────── */

export function HistoryBody({ nav }: { nav: ProtoNav }) {
  const data = useSpaceData(nav.spaceId);
  return data.history.length === 0 ? (
    <Nothing icon={HistoryIcon} title="Подій ще немає" />
  ) : (
    <Timeline entries={data.history.map(item => ({ ...item }))} />
  );
}

export function HistoryPlace({ nav }: { nav: ProtoNav }) {
  return (
    <div className="np-place">
      <PageBar title="Історія" />
      <div className="np-page-body">
        <HistoryBody nav={nav} />
      </div>
    </div>
  );
}

/* ── All spaces ─────────────────────────────────────────────────────────── */

export function Spaces({ nav }: { nav: ProtoNav }) {
  const mock = useMock();
  const accept = (id: string, name: string) => {
    change(data => ({
      ...data,
      invitations: data.invitations.filter(item => item.id !== id)
    }));
    enterSpace(nav, createSpace(name, 'Учасник'));
  };
  const decline = (id: string) => {
    const before = mock.invitations;
    change(data => ({
      ...data,
      invitations: data.invitations.filter(item => item.id !== id)
    }));
    say('Запрошення відхилено', () => change(data => ({ ...data, invitations: before })));
  };
  return (
    <div className="np-place">
      <PageBar title="Простори">
        <Button
          size="sm"
          color="primary"
          leading={<Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
          onClick={() => nav.go('spaces', NEW)}
        >
          Новий простір
        </Button>
      </PageBar>
      <div className="np-page-body">
        {mock.invitations.length > 0 && (
          <ul className="np-c-people">
            {mock.invitations.map(item => (
              <li key={item.id} className="np-c-person np-c-invite">
                <Mail size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                <span className="np-c-recent-copy">
                  <span className="np-c-recent-title">{item.space}</span>
                  <span className="np-c-recent-where">Запрошує {item.from}</span>
                </span>
                <Button size="sm" variant="ghost" onClick={() => decline(item.id)}>
                  Відхилити
                </Button>
                <Button size="sm" color="primary" onClick={() => accept(item.id, item.space)}>
                  Прийняти
                </Button>
              </li>
            ))}
          </ul>
        )}
        <ul className="np-c-spaces">
          {mock.spaces.map(space => {
            const data = spaceData(mock, space.id);
            return (
              <li key={space.id}>
                <a
                  className="np-c-space"
                  href={nav.href('hub')}
                  onClick={event => {
                    event.preventDefault();
                    enterSpace(nav, space.id);
                  }}
                >
                  <SpaceTile space={space} size="md" />
                  <span className="np-c-recent-copy">
                    <span className="np-c-recent-title">{space.name}</span>
                    <span className="np-c-recent-where">
                      {space.role} ·{' '}
                      {count(data.members.length, 'учасник', 'учасники', 'учасників')}
                    </span>
                  </span>
                  {space.id === nav.spaceId && (
                    <Chip size="xs" color="secondary">
                      Відкритий
                    </Chip>
                  )}
                </a>
              </li>
            );
          })}
        </ul>
      </div>
      {nav.sub === NEW && (
        <NameModal
          title="Новий простір"
          submit="Створити"
          taken={mock.spaces.map(space => space.name)}
          onClose={() => closeOver(nav)}
          onSubmit={name => enterSpace(nav, createSpace(name))}
        />
      )}
    </div>
  );
}
