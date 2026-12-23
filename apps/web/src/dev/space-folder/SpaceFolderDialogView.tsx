import { ArrowLeft, CircleAlert, CircleCheck, CreditCard, PlugZap, WifiOff, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import {
  Button,
  Collapse,
  IconButton,
  Modal,
  Progress,
  StageProgress,
  type ProgressStage
} from '../../components/ui/index';
import { EnableArt, FolderArt } from './FolderArt';
import {
  SpaceFolderEvents,
  SpaceFolderProblems,
  UnsentFiles,
  type FolderEvent,
  type FolderFile,
  type FolderFixes
} from './SpaceFolderProblems';
import {
  SpaceFolderStorage,
  type FolderStorage,
  type FolderStorageActs
} from './SpaceFolderStorage';
import { Swap } from './Swap';
import { countFiles, gb, plural, whole } from './words';

export interface SpaceFolderStatus {
  /** `leave` asks what to do with files on their way; `waiting` lets them finish first. */
  phase: 'off' | 'connecting' | 'enable' | 'listing' | 'on' | 'leave' | 'waiting' | 'leaving';
  /** 0–1 of joining this computer to the space. */
  step: number;
  listed: number;
  total: number;
  /** Everything not in the space yet, the files that cannot go up among them. */
  unsent: readonly FolderFile[];
  storage: FolderStorage;
  /** Downloads wait until the computer is plugged in. */
  power: boolean;
  /** Nothing goes up: there is no network, or the plan has run out. */
  stopped: 'offline' | 'plan' | null;
  events: readonly FolderEvent[];
}

export interface SpaceFolderDialogViewProps extends FolderFixes, FolderStorageActs {
  open: boolean;
  onClose: () => void;
  /** The space's name, and the folder's as Finder writes it. */
  space: string;
  folder: string;
  status: SpaceFolderStatus;
  /** Stands aside for a Finder window that is on the same screen. */
  aside?: boolean;
  onTurnOn: () => void;
  onShow: () => void;
  onTurnOff: () => void;
  onWait: () => void;
  onSetAside: () => void;
  onBack: () => void;
  onEvent: (id: string) => void;
  onEventClose: (id: string) => void;
}

const glyph = { size: ICON_SIZE, strokeWidth: ICON_STROKE, 'aria-hidden': true } as const;

function steps({ phase, step, listed, total }: SpaceFolderStatus): {
  stages: ProgressStage[];
  label: string;
  detail?: string;
} {
  const at = phase === 'enable' ? 1 : phase === 'listing' ? 2 : phase === 'on' ? 3 : 0;
  const state = (index: number) => (index < at ? 'complete' : index === at ? 'active' : 'pending');
  return {
    stages: [
      { id: 'join', label: 'Під’єднання', state: state(0), fraction: at === 0 ? step : undefined },
      { id: 'enable', label: 'Увімкнути', state: state(1) },
      {
        id: 'list',
        label: 'Список файлів',
        state: state(2),
        fraction: at === 2 ? listed / total : undefined
      }
    ],
    label:
      at === 0
        ? 'Під’єднуємо папку'
        : at === 1
          ? 'Натисніть „Увімкнути“ у Finder'
          : 'Читаємо список файлів',
    detail: at === 2 ? `${whole(listed)} з ${whole(total)}` : undefined
  };
}

/** The one line that says how the folder is doing. */
function headline(status: SpaceFolderStatus): { id: string; icon: ReactNode; text: string } | null {
  const { phase, unsent, storage, stopped } = status;
  const moving = unsent.filter(file => !file.problem);
  const ring = (fraction: number) => (
    <Progress circular decorative size="md" value={Math.max(4, fraction * 100)} />
  );
  const sent = moving.reduce((sum, file) => sum + (file.fraction ?? 0), 0);
  const sending = {
    id: 'sending',
    icon: ring(sent / Math.max(1, moving.length)),
    text: `Надсилається ${countFiles(moving.length)}`
  };
  if (phase === 'leaving') return { id: 'leaving', icon: ring(0.3), text: 'Вимикаємо папку' };
  if (stopped && (phase === 'on' || phase === 'waiting')) {
    const count = moving.length;
    const why = stopped === 'offline' ? 'Немає мережі' : 'Тариф скінчився';
    const Icon = stopped === 'offline' ? WifiOff : CreditCard;
    return {
      id: stopped,
      icon: <Icon {...glyph} data-tone="warning" />,
      text: count
        ? `${why}, ${countFiles(count)} ${plural(count, 'чекає', 'чекають', 'чекають')}`
        : why
    };
  }
  if (phase === 'waiting') return sending;
  if (phase === 'leave')
    return {
      id: 'leave',
      icon: <CircleAlert {...glyph} data-tone="warning" />,
      text: `Ще не надіслано ${countFiles(unsent.length)}`
    };
  if (phase !== 'on') return null;
  if (unsent.length > moving.length)
    return {
      id: 'stopped',
      icon: <CircleAlert {...glyph} data-tone="warning" />,
      text: `Не надіслано ${countFiles(unsent.length - moving.length)}`
    };
  if (moving.length) return sending;
  if (storage.whole && storage.used < storage.space)
    return status.power
      ? { id: 'power', icon: <PlugZap {...glyph} data-tone="warning" />, text: 'Чекає живлення' }
      : {
          id: 'loading',
          icon: ring(storage.used / storage.space),
          text: `Завантажується ${gb(storage.used)} з ${gb(storage.space)} ГБ`
        };
  return {
    id: 'sent',
    icon: <CircleCheck {...glyph} data-tone="success" />,
    text: 'Усе надіслано'
  };
}

/**
 * «Папка на цьому комп’ютері»: one window for the folder's whole life. The folder that greets
 * the reader is the one that stays: it moves aside into the heading when there is something to
 * say, and comes back to the middle when it is switched off.
 */
export function SpaceFolderDialogView({
  open,
  onClose,
  space,
  folder,
  status,
  aside = false,
  onTurnOn,
  onShow,
  onTurnOff,
  onWait,
  onSetAside,
  onBack,
  onEvent,
  onEventClose,
  mayFree,
  onAgain,
  onShowFile,
  onSpaceStorage,
  ...storageActs
}: SpaceFolderDialogViewProps) {
  const { phase, unsent } = status;
  const small = phase !== 'off' && phase !== 'connecting';
  const starting = phase === 'connecting' || phase === 'enable' || phase === 'listing';
  const asking = phase === 'leave' || phase === 'waiting';
  const problems = unsent.filter(file => file.problem);
  const progress = steps(status);
  const line = headline(status);
  const moving = unsent.length > problems.length;
  const mood = starting ? 'filling' : line?.id === 'sending' ? 'sending' : 'rest';
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Папка на цьому комп’ютері"
      size="sm"
      className={`sf-dialog${aside ? ' is-aside' : ''}`}
      headerAction={
        <span className="sf-dialog-doors">
          <span className="sf-dialog-back" data-on={asking} inert={!asking}>
            <IconButton label="Назад" title="" size="sm" onClick={onBack}>
              <ArrowLeft {...glyph} />
            </IconButton>
          </span>
          <IconButton label="Закрити" title="" size="sm" onClick={onClose}>
            <X {...glyph} />
          </IconButton>
        </span>
      }
    >
      {/* The window moves by itself, piece by piece: a picture of it laid over would double it. */}
      <div className="sf-dialog-body" data-crossfade="off">
        <div className="sf-hero" data-size={small ? 'small' : 'big'} data-said={line !== null}>
          <span className="sf-hero-art">
            <FolderArt mood={mood} />
          </span>
          <Collapse open={!small}>
            <div className="sf-hero-room" />
          </Collapse>
          <strong className="sf-hero-name">{space}</strong>
          <Collapse open={small}>
            <div className="sf-hero-line" role="status">
              <Swap value={line?.id ?? 'none'}>
                {line && (
                  <span className="sf-hero-status">
                    {line.icon}
                    {line.text}
                  </span>
                )}
              </Swap>
            </div>
          </Collapse>
        </div>

        <Collapse open={phase === 'off' || starting}>
          <div className="sf-start">
            <span className="sf-start-button" data-on={phase === 'off'} inert={phase !== 'off'}>
              <Button size="lg" block onClick={onTurnOn}>
                Відкрити як папку
              </Button>
            </span>
            <span className="sf-start-steps" data-on={phase !== 'off'}>
              <StageProgress
                stages={progress.stages}
                label={progress.label}
                detail={progress.detail}
                active={starting}
                stepsLabel="Кроки"
              />
            </span>
          </div>
        </Collapse>

        <Collapse open={phase === 'enable' || phase === 'listing'}>
          <div className="sf-where">
            <EnableArt folder={folder} on={phase === 'listing' || phase === 'on'} />
            <Button variant="ghost" color="neutral" block onClick={onShow}>
              Показати у Finder
            </Button>
          </div>
        </Collapse>

        <Collapse open={phase === 'on' || phase === 'leaving'}>
          <div className="sf-on">
            <SpaceFolderProblems
              files={problems}
              mayFree={mayFree}
              onAgain={onAgain}
              onShowFile={onShowFile}
              onSpaceStorage={onSpaceStorage}
            />
            <SpaceFolderEvents
              events={status.events}
              onEvent={onEvent}
              onEventClose={onEventClose}
            />
            <SpaceFolderStorage storage={status.storage} {...storageActs} />
            <div className="sf-acts">
              <Button
                variant="ghost"
                color="neutral"
                loading={phase === 'leaving'}
                onClick={onTurnOff}
              >
                Вимкнути
              </Button>
              <Button disabled={phase === 'leaving'} onClick={onShow}>
                Показати у Finder
              </Button>
            </div>
          </div>
        </Collapse>

        <Collapse open={asking}>
          <div className="sf-on">
            <UnsentFiles files={unsent} />
            <div className="sf-acts">
              <Button
                variant={moving ? 'ghost' : undefined}
                color={moving ? 'neutral' : 'primary'}
                onClick={onSetAside}
              >
                Вимкнути, файли лишити на Mac
              </Button>
              {moving && (
                <Button loading={phase === 'waiting'} onClick={onWait}>
                  Дочекатись
                </Button>
              )}
            </div>
          </div>
        </Collapse>
      </div>
    </Modal>
  );
}
