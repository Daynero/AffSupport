import { useId } from 'react';
import { Check, X } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Button, IconButton, Modal, Progress } from '../../components/ui/index';
import type { AppAbility } from '../../updates/app-abilities';
import type { UpdateButtonState } from '../../updates/update-button';
import { OFFERED, type Os } from './model';
import { FAILURES, INSTALLER, WHATS_NEW } from './words';

export interface UpdateActions {
  start: () => void;
  install: () => void;
  retry: () => void;
  check: () => void;
  cancel: () => void;
}

const LISTED = 3;
const sentence = (text: string) => text.charAt(0).toLocaleUpperCase('uk') + text.slice(1);

/** One window for every state of the button; what it says is the state, what it does is one act. */
export function UpdateDialog({
  state,
  os,
  installed,
  missing,
  asked,
  act,
  onLater,
  onClose
}: {
  state: UpdateButtonState;
  os: Os;
  installed: string;
  /** What this app cannot do and the offered one can, the biggest loss first. */
  missing: readonly AppAbility[];
  /** The action the person pressed, when the window answers a press on something else. */
  asked: AppAbility | null;
  act: UpdateActions;
  /** «Пізніше»: puts away a window that offers something. */
  onLater: () => void;
  onClose: () => void;
}) {
  const id = useId();
  // The installer is already on the computer: its window only says how to open it.
  const offers =
    state.kind === 'available' ||
    state.kind === 'failed' ||
    (state.kind === 'ready' && state.how === 'native');
  const rest = missing.filter(ability => ability.id !== asked?.id).slice(0, LISTED);

  const title = asked
    ? `${sentence(asked.uk)} — у Soty ${OFFERED}`
    : state.kind === 'available'
      ? `Вийшла Soty ${OFFERED}`
      : state.kind === 'ready'
        ? state.how === 'native'
          ? `Soty ${OFFERED} готова`
          : `Встановіть Soty ${OFFERED}`
        : state.kind === 'downloading'
          ? `Завантажується Soty ${OFFERED}`
          : state.kind === 'installing'
            ? `Встановлюється Soty ${OFFERED}`
            : state.kind === 'failed'
              ? 'Soty не оновилась'
              : state.kind === 'offline'
                ? 'Soty не запущено'
                : state.kind === 'latest'
                  ? 'У вас остання версія'
                  : `У вас Soty ${installed}`;

  const primary = (() => {
    switch (state.kind) {
      case 'available':
        return { label: state.how === 'native' ? 'Оновити' : 'Скачати оновлення', run: act.start };
      case 'ready':
        return state.how === 'native'
          ? { label: 'Перезапустити', run: act.install }
          : { label: 'Готово', run: onClose };
      case 'failed':
        return { label: 'Спробувати ще раз', run: act.retry };
      case 'offline':
      case 'unverified':
        return { label: 'Перевірити ще раз', run: act.check };
      case 'downloading':
      case 'installing':
        return { label: 'Закрити', run: onClose };
      default:
        return { label: 'Готово', run: onClose };
    }
  })();

  return (
    <Modal
      size="sm"
      labelledBy={id}
      onClose={offers ? onLater : onClose}
      className="update-dialog"
      // The window can open by itself: a key already on its way must not answer it.
      initialFocus=".update-dialog-heading h2"
      footer={
        <>
          {offers && (
            <Button color="neutral" variant="ghost" onClick={onLater}>
              Пізніше
            </Button>
          )}
          {state.kind === 'downloading' && (
            <Button color="neutral" variant="ghost" onClick={act.cancel}>
              Скасувати
            </Button>
          )}
          {state.kind === 'ready' && state.how === 'installer' && (
            <Button color="neutral" variant="outline" onClick={act.start}>
              Скачати ще раз
            </Button>
          )}
          <Button color="primary" onClick={primary.run}>
            {primary.label}
          </Button>
        </>
      }
    >
      <div className="update-dialog-heading">
        <h2 id={id} tabIndex={-1}>
          {title}
        </h2>
        <IconButton label="Закрити" title="" onClick={offers ? onLater : onClose}>
          <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      </div>

      {state.kind === 'available' && (
        <>
          <p className="update-dialog-version">У вас {installed}</p>
          {rest.length > 0 ? (
            <Lines
              title={asked ? 'Ще не працює на вашій версії' : 'Не працює на вашій версії'}
              lines={rest.map(ability => sentence(ability.uk))}
              lost
            />
          ) : (
            !asked && <Lines lines={WHATS_NEW} />
          )}
        </>
      )}
      {state.kind === 'latest' && (
        <>
          <p className="update-dialog-version">Soty {state.version}</p>
          <Lines title="Що нового" lines={WHATS_NEW} />
        </>
      )}
      {state.kind === 'unverified' && <p>Не вдалося дізнатися, чи є новіша.</p>}
      {state.kind === 'downloading' && (
        <Progress value={(state.fraction ?? 0) * 100} label={title} size="md" />
      )}
      {state.kind === 'installing' && <p>Soty відкриється сама.</p>}
      {state.kind === 'ready' && state.how === 'native' && (
        <p>Soty завершить поточні задачі, перезапуститься й відкриється сама.</p>
      )}
      {state.kind === 'ready' && state.how === 'installer' && (
        <ol className="update-dialog-steps">
          {state.quitFirst && <li>У треї біля годинника натисніть значок Soty, потім «Вийти».</li>}
          <li>
            Відкрийте файл <b>{INSTALLER}</b> з «Завантажень».
          </li>
          <li>
            У синьому вікні натисніть «Докладніше», потім «Виконати в будь-якому разі».
            <img
              className="update-dialog-figure"
              src="/install/windows-smartscreen-uk.svg"
              alt="Синє вікно Windows із посиланням «Докладніше»"
            />
          </li>
        </ol>
      )}
      {state.kind === 'failed' && (
        <p>{FAILURES[state.code ?? ''] ?? 'Перевірте інтернет і спробуйте ще раз.'}</p>
      )}
      {state.kind === 'offline' && (
        <>
          <p>
            {os === 'macos' ? 'Відкрийте Soty з теки «Програми».' : 'Відкрийте Soty з меню «Пуск».'}
          </p>
          {state.version && <p className="update-dialog-version">Була версія {state.version}</p>}
        </>
      )}
    </Modal>
  );
}

function Lines({
  title,
  lines,
  lost = false
}: {
  title?: string;
  lines: readonly string[];
  /** What the app lacks rather than what it brings. */
  lost?: boolean;
}) {
  const Icon = lost ? X : Check;
  return (
    <div className="update-dialog-lines" data-lost={lost || undefined}>
      {title && <h3>{title}</h3>}
      <ul>
        {lines.map(line => (
          <li key={line}>
            <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            <span>{line}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
