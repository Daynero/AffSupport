import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SotyLogo, SotyMark } from '../../components/SotyLogo';
import {
  Button,
  Card,
  FormField,
  Input,
  InputNumber,
  SegmentedControl,
  StatusPill,
  Switch
} from '../../components/ui/index';
import type { AppAbility } from '../../updates/app-abilities';
import { linkFace } from '../../components/SotyPill';
import { translate } from '../../i18n';
import { updateFace } from '../../updates/update-face';
import { translateUpdate } from '../../updates/update-words';
import { UpdateDialog } from '../../updates/UpdateDialog';
import {
  DEFAULT_UPDATE_POLICY,
  localDay,
  parseUpdatePolicy,
  reminderDue,
  type UpdatePolicy
} from '../../updates/update-reminder';
import {
  buttonOf,
  levelOf,
  missing,
  now,
  OFFERED,
  quitFirst,
  START,
  type Os,
  type Step,
  type Version,
  type World
} from './model';
import './update-mock.lazy.css';

/** One line, as the signed channel carries it. */
const SUMMARY =
  'Замінюйте вставки у готовому відео, зберігайте відео зі Студії та додавайте відео в кінець ролика.';
const installerName = (os: Os, version: string) =>
  os === 'macos' ? `Soty-v${version}-macOS-arm64.dmg` : `Soty-v${version}-Windows-x64.exe`;

type View = 'after' | 'before';
type Width = 'desktop' | 'phone';

/** What the page under the header offers; each needs an ability some app does not have. */
const ACTIONS = [
  { id: 'space-storage', label: 'Стиснути відео' },
  { id: 'folder-delivery', label: 'Скачати теку' },
  { id: 'reinsert', label: 'Замінити вставки' }
] as const;

const VERSIONS: readonly Version[] = ['1.7.2', '1.8.2', '1.8.5', OFFERED];
const STATES: ReadonlyArray<{ id: string; label: string; os?: Os; world: Partial<World> }> = [
  { id: 'latest', label: 'Остання версія', world: { version: OFFERED } },
  { id: 'available', label: 'Є оновлення', world: {} },
  {
    id: 'downloading',
    label: 'Завантажується',
    os: 'macos',
    world: { step: 'downloading', fraction: 0.42 }
  },
  { id: 'ready', label: 'Готово', world: { step: 'prepared', downloadedOn: 0 } },
  { id: 'waiting', label: 'Завершує задачі', os: 'macos', world: { step: 'waiting' } },
  { id: 'installing', label: 'Оновлюється', os: 'macos', world: { step: 'installing' } },
  { id: 'failed', label: 'Не вийшло', os: 'macos', world: { step: 'failed' } },
  { id: 'broken', label: 'Не вийшло, повтору немає', os: 'macos', world: { step: 'broken' } },
  { id: 'rollback', label: 'Реліз відкликано', world: { version: OFFERED, rolledBack: true } },
  { id: 'offline', label: 'Не запущено', world: { running: false } },
  { id: 'unverified', label: 'Без зв’язку', world: { manifestRead: false } }
];

/** `#os=windows&v=1.7.2&state=ready&width=phone&window=1&view=before&still=1` opens a state. */
function fromAddress() {
  const query = new URLSearchParams(window.location.hash.slice(1));
  const os: Os = query.get('os') === 'windows' ? 'windows' : 'macos';
  const version = VERSIONS.find(item => item === query.get('v')) ?? START.version;
  const preset = STATES.find(item => item.id === query.get('state'));
  return {
    world: {
      ...START,
      os,
      version,
      native: query.get('native') !== '0',
      ...preset?.world
    } as World,
    view: (query.get('view') === 'before' ? 'before' : 'after') as View,
    width: (query.get('width') === 'phone' ? 'phone' : 'desktop') as Width,
    window: query.get('window') === '1',
    /** Holds a picture still: nothing moves on its own and no reminder opens. */
    still: query.get('still') === '1'
  };
}

export default function UpdateMockPage() {
  const [first] = useState(fromAddress);
  const [world, setWorld] = useState<World>(first.world);
  const [view, setView] = useState<View>(first.view);
  const [width, setWidth] = useState<Width>(first.width);
  const [policy, setPolicy] = useState<UpdatePolicy>(DEFAULT_UPDATE_POLICY);
  const [open, setOpen] = useState(first.window);
  const [asked, setAsked] = useState<AppAbility | null>(null);
  const [shownOn, setShownOn] = useState<string | null>(null);
  const [typing, setTyping] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [oldHidden, setOldHidden] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const change = useCallback(
    (next: Partial<World>) => setWorld(current => ({ ...current, ...next })),
    []
  );

  const state = buttonOf(world);
  const lacks = useMemo(() => missing(world), [world]);
  const level = levelOf(world, policy);
  const narrow = width === 'phone';
  const moving = !first.still;

  // The Mac's own updater: the download runs by itself, the restart takes a moment.
  useEffect(() => {
    if (!moving || world.os !== 'macos') return;
    if (world.step === 'downloading') {
      const timer = window.setTimeout(
        () =>
          change(
            world.fraction >= 1
              ? { step: 'prepared' }
              : { fraction: Math.min(1, world.fraction + 0.07) }
          ),
        260
      );
      return () => window.clearTimeout(timer);
    }
    if (world.step === 'installing') {
      const timer = window.setTimeout(() => change({ step: 'rest', version: OFFERED }), 2600);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [change, moving, world.fraction, world.os, world.step]);

  // Once a day, and never over something the person is in the middle of.
  const due = reminderDue({
    level,
    shownOn,
    busy: open || typing,
    // A file downloaded yesterday and never opened is reminded about today.
    underway: world.step !== 'rest' || world.downloadedOn === world.day,
    now: now(world)
  });
  useEffect(() => {
    if (!due || !moving || view === 'before') return;
    const timer = window.setTimeout(() => {
      setShownOn(localDay(now(world)));
      setAsked(null);
      setOpen(true);
    }, 700);
    return () => window.clearTimeout(timer);
  }, [due, moving, view, world]);

  const close = () => {
    setOpen(false);
    setAsked(null);
  };
  const download = () => {
    close();
    // From here the file speaks, not an updater that has given up.
    change({ downloadedOn: world.day, native: false, step: 'rest' });
    // The file is on its way: the window turns to how it is opened.
    window.setTimeout(() => setOpen(true), 300);
  };
  const start = () => {
    close();
    change({ step: 'downloading', fraction: 0 });
  };
  const press = (id: string, label: string) => {
    setSaid(null);
    const lack = lacks.find(ability => ability.id === id);
    if (!lack) {
      setSaid(`${label}: виконується`);
      return;
    }
    setAsked(lack);
    setOpen(true);
  };
  const pressButton = () => {
    if (state?.kind === 'ready' && state.how === 'native') change({ step: 'installing' });
    else {
      setAsked(null);
      setOpen(true);
    }
  };
  const preset = (next: Partial<World>) => {
    close();
    setSaid(null);
    setWorld(current => ({
      ...START,
      os: current.os,
      version: current.version === OFFERED ? START.version : current.version,
      behind: current.behind,
      day: current.day,
      ...next,
      downloadedOn: next.downloadedOn === undefined ? null : current.day
    }));
  };

  const connected = world.running && !world.never;
  const face =
    view === 'after' && state
      ? updateFace(state, (key, values) => translateUpdate('uk', key, values))
      : linkFace(
          connected ? 'connected' : 'not_installed_or_not_running',
          { version: null, reason: null, trying: false },
          (key, values) => translate('uk', key, values)
        );
  return (
    <div className="update-mock">
      <aside className="update-mock-desk" aria-label="Пульт">
        <SegmentedControl
          label="Вигляд"
          value={view}
          onChange={setView}
          options={[
            { value: 'before', label: 'Як зараз' },
            { value: 'after', label: 'Як буде' }
          ]}
        />
        <SegmentedControl
          label="Система"
          value={world.os}
          onChange={os => {
            close();
            change({ os, step: 'rest', downloadedOn: null, native: true });
          }}
          options={[
            { value: 'macos', label: 'Mac' },
            { value: 'windows', label: 'Windows' }
          ]}
        />
        <SegmentedControl
          label="Екран"
          value={width}
          onChange={setWidth}
          options={[
            { value: 'desktop', label: 'Комп’ютер' },
            { value: 'phone', label: 'Телефон' }
          ]}
        />
        <section>
          <h2>Стоїть у людини</h2>
          <SegmentedControl
            label="Версія"
            size="sm"
            value={world.version}
            onChange={version => preset({ version })}
            options={VERSIONS.map(value => ({ value, label: value }))}
          />
        </section>
        <section>
          <h2>Стан кнопки</h2>
          <div className="update-mock-states">
            {STATES.filter(item => !item.os || item.os === world.os).map(item => (
              <Button
                key={item.id}
                size="sm"
                color="neutral"
                variant="outline"
                onClick={() => preset(item.world)}
              >
                {item.label}
              </Button>
            ))}
            {world.downloadedOn !== null && !(world.os === 'macos' && world.native) && (
              <Button
                size="sm"
                color="primary"
                variant="soft"
                onClick={() => preset({ version: world.rolledBack ? '1.8.5' : OFFERED })}
              >
                Людина встановила
              </Button>
            )}
          </div>
        </section>
        <section>
          <h2>Нагадування</h2>
          <p className="update-mock-fact">
            {new Date(now(world)).toLocaleDateString('uk-UA', { day: 'numeric', month: 'long' })}
            {' · '}
            {level === 'daily'
              ? 'вікно раз на день'
              : level === 'quiet'
                ? 'лише кнопка'
                : 'мовчить'}
          </p>
          <div className="update-mock-states">
            <Button
              size="sm"
              color="neutral"
              variant="outline"
              onClick={() => {
                close();
                change({ day: world.day + 1 });
              }}
            >
              Наступний день
            </Button>
          </div>
          <Switch
            size="sm"
            label="Не оновлювалась 14 днів"
            checked={world.behind >= 14}
            onChange={old => change({ behind: old ? 14 : START.behind })}
          />
        </section>
        <PolicyCard policy={policy} onSave={setPolicy} />
      </aside>

      <div className="update-mock-stage" data-width={width}>
        <div className="update-mock-window">
          <header className="topbar">
            <div className="topbar-lead">
              {narrow ? <SotyMark size={32} /> : <SotyLogo name="Soty" />}
            </div>
            <div className="topbar-actions" data-pill-row="">
              <StatusPill
                ref={button}
                tone={face.tone}
                mark={face.mark}
                label={face.label}
                hint={face.hint}
                onClick={pressButton}
              >
                {narrow ? undefined : face.text}
              </StatusPill>
              <span className="update-mock-person" aria-hidden="true">
                Р
              </span>
            </div>
          </header>
          <main className="update-mock-page">
            <h1>Матеріали</h1>
            <div className="update-mock-actions">
              {ACTIONS.map(action => (
                <Button
                  key={action.id}
                  color="neutral"
                  variant="outline"
                  onClick={() => press(action.id, action.label)}
                >
                  {action.label}
                </Button>
              ))}
            </div>
            <Input
              aria-label="Назва"
              placeholder="Поки тут пишуть, вікно чекає"
              onFocus={() => setTyping(true)}
              onBlur={() => setTyping(false)}
            />
            {said && <p role="status">{said}</p>}
            <ul className="update-mock-files" aria-hidden="true">
              {[0, 1, 2, 3].map(row => (
                <li key={row} />
              ))}
            </ul>
          </main>
          {view === 'before' && world.version !== OFFERED && connected && !oldHidden && (
            <aside
              className={`release-update-notice update-mock-old${quitFirst(world) ? ' is-manual' : ''}`}
            >
              <div className="release-update-mark" aria-hidden="true">
                W
              </div>
              <div className="release-update-copy">
                <span className="release-update-eyebrow">
                  {quitFirst(world) ? 'Потрібна ваша дія' : 'Нова версія'}
                </span>
                <h2>
                  {quitFirst(world)
                    ? `Оновіть Soty вручну до ${OFFERED}`
                    : `Вийшла Soty ${OFFERED}`}
                </h2>
                <p className="prose">Виправлено деякі помилки.</p>
                <small>
                  {quitFirst(world)
                    ? 'Ця версія не оновиться сама. Закрийте Soty в треї біля годинника → «Вийти», потім встановіть Soty з сайту.'
                    : 'Завантажте оновлення та замініть Soty у Applications після завершення поточних задач.'}
                </small>
              </div>
              <div className="release-update-actions">
                <Button color="primary">Завантажити оновлення</Button>
                <Button color="neutral" variant="link" onClick={() => setOldHidden(true)}>
                  Пізніше
                </Button>
              </div>
            </aside>
          )}
        </div>
      </div>

      {open && state && view === 'after' && (
        <UpdateDialog
          state={state}
          os={world.os}
          installed={world.version}
          missing={lacks}
          asked={
            asked && (state.kind === 'available' || state.kind === 'ready')
              ? { id: asked.id, text: asked.uk }
              : null
          }
          summary={SUMMARY}
          file={installerName(world.os, ('version' in state && state.version) || OFFERED)}
          download={(label, quiet) => (
            <Button
              color={quiet ? 'neutral' : 'primary'}
              variant={quiet ? 'outline' : 'solid'}
              onClick={download}
            >
              {label}
            </Button>
          )}
          act={{
            start,
            defer: () => {
              close();
              change({ step: 'prepared' });
            },
            install: () => {
              close();
              change({ step: 'installing' });
            },
            retry: start,
            check: () => {
              close();
              change({ running: true, manifestRead: true });
            },
            cancel: () => {
              close();
              change({ step: 'rest' as Step, fraction: 0 });
            }
          }}
          onLater={close}
          onClose={close}
        />
      )}
    </div>
  );
}

/** The administrator's one place: how insistent the reminder is, saved at once for everyone. */
function PolicyCard({
  policy,
  onSave
}: {
  policy: UpdatePolicy;
  onSave: (policy: UpdatePolicy) => void;
}) {
  const [below, setBelow] = useState(policy.remindBelow ?? '');
  const [days, setDays] = useState(policy.remindAfterDays);
  const next = parseUpdatePolicy({ remindBelow: below.trim(), remindAfterDays: days });
  const invalid = below.trim() !== '' && next.remindBelow === null;
  const same =
    next.remindBelow === policy.remindBelow && next.remindAfterDays === policy.remindAfterDays;
  return (
    <Card className="update-mock-policy" title="Адмінка: нагадувати щодня">
      <FormField label="Версіям, старшим за" error={invalid ? 'Наприклад, 1.8.5' : undefined}>
        <Input
          value={below}
          placeholder="Нікому"
          invalid={invalid}
          onChange={event => setBelow(event.target.value)}
        />
      </FormField>
      <FormField label="Через скільки днів без оновлення">
        <InputNumber value={days} min={0} max={365} onChange={setDays} />
      </FormField>
      <Button color="primary" disabled={invalid || same} onClick={() => onSave(next)}>
        Зберегти
      </Button>
    </Card>
  );
}
