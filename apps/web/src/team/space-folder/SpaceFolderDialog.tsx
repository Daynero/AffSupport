import { ArrowLeft, CircleAlert, CircleCheck, CircleFadingArrowUp, PlugZap, X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import type {
  SpaceFolder,
  SpaceFolderFailure,
  SpaceFolderQuestion
} from '@video-compressor/shared';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import {
  Alert,
  Button,
  Collapse,
  IconButton,
  Modal,
  Progress,
  StageProgress,
  type ProgressStage
} from '../../components/ui/index';
import { prefersReducedMotion } from '../../lib/navigation';
import type { EventAct, FolderEvent } from './events';
import { EnableArt, FolderArt } from './FolderArt';
import { canWait, headline, STOPPED, type Line, type View } from './model';
import {
  SpaceFolderEvents,
  SpaceFolderProblems,
  StoppedIcon,
  UnsentFiles,
  type FolderFixes
} from './SpaceFolderRows';
import { SpaceFolderStorage, type FolderStorageActs } from './SpaceFolderStorage';
import { Swap } from './Swap';
import { useFolderWords, type FolderWords } from './words';

export type FolderAnswer = 'delete' | 'put-back';

export interface SpaceFolderDialogProps extends FolderFixes, FolderStorageActs {
  open: boolean;
  onClose: () => void;
  /** The space's name. */
  space: string;
  view: View;
  /** 0–1 of joining this computer to the space. */
  step: number;
  /** As the program tells it, `null` while there is no folder here. */
  folder: SpaceFolder | null;
  /** The last turning on did not work out. */
  failed: SpaceFolderFailure | null;
  question: SpaceFolderQuestion | null;
  /** The answer is on its way. */
  answered: FolderAnswer | null;
  events: readonly FolderEvent[];
  working: string | null;
  onAnswer: (question: SpaceFolderQuestion, answer: FolderAnswer) => void;
  onTurnOn: () => void;
  onShow: () => void;
  onUpdate: () => void;
  onTurnOff: () => void;
  onWait: () => void;
  onSetAside: () => void;
  onBack: () => void;
  onEvent: (event: FolderEvent, act: EventAct) => void;
  onEventClose: (event: FolderEvent) => void;
}

const glyph = { size: ICON_SIZE, strokeWidth: ICON_STROKE, 'aria-hidden': true } as const;

function steps(
  view: View,
  step: number,
  folder: SpaceFolder | null,
  { t, whole }: FolderWords
): { stages: ProgressStage[]; label: string; detail?: string } {
  const at = view === 'enable' ? 1 : view === 'listing' ? 2 : view === 'on' ? 3 : 0;
  const state = (index: number) => (index < at ? 'complete' : index === at ? 'active' : 'pending');
  const { listed = 0, total = null } = folder ?? {};
  return {
    stages: [
      {
        id: 'join',
        label: t('teamSpaceFolderStepJoin'),
        state: state(0),
        fraction: at === 0 ? step : undefined
      },
      { id: 'enable', label: t('teamSpaceFolderStepEnable'), state: state(1) },
      {
        id: 'list',
        label: t('teamSpaceFolderStepList'),
        state: state(2),
        fraction: at === 2 && total ? listed / total : undefined
      }
    ],
    label: t(
      at === 0
        ? 'teamSpaceFolderJoining'
        : at === 1
          ? 'teamSpaceFolderPressEnable'
          : 'teamSpaceFolderListing'
    ),
    detail:
      at === 2 && total
        ? t('teamSpaceFolderListed', { count: whole(listed), total: whole(total) })
        : undefined
  };
}

const ring = (fraction: number) => (
  <Progress circular decorative size="md" value={Math.max(4, fraction * 100)} />
);
const warning = <CircleAlert {...glyph} data-tone="warning" />;

/** How the line looks and reads. */
function said(line: Line, folder: SpaceFolder | null, words: FolderWords): [ReactNode, string] {
  const { t, files, gb, waiting } = words;
  switch (line.id) {
    case 'offline':
    case 'down':
    case 'plan':
      return [<StoppedIcon why={line.id} />, waiting(t(STOPPED[line.id]), line.files)];
    case 'sending':
      return [ring(line.fraction), t('teamSpaceFolderSending', { files: files(line.files) })];
    case 'leave':
      return [warning, t('teamSpaceFolderUnsent', { files: files(line.files) })];
    case 'refused':
      return [warning, t('teamSpaceFolderNotSent', { files: files(line.files) })];
    case 'loading': {
      const { used, space } = folder?.storage ?? { used: 0, space: 0 };
      return [
        ring(line.fraction),
        t('teamSpaceFolderLoading', { done: gb(used), total: gb(space) })
      ];
    }
    case 'leaving':
      return [ring(0.3), t(folder?.why ? 'teamSpaceFolderLeavingOther' : 'teamSpaceFolderLeaving')];
    case 'joining':
      return [ring(0.3), t('teamSpaceFolderJoining')];
    case 'update':
      return [<CircleFadingArrowUp {...glyph} data-tone="warning" />, t('teamSpaceFolderOutdated')];
    case 'power':
      return [<PlugZap {...glyph} data-tone="warning" />, t('teamSpaceFolderPower')];
    case 'sent':
      return [<CircleCheck {...glyph} data-tone="success" />, t('teamSpaceFolderSent')];
  }
}

/** The last value there was: what closes keeps its contents until it has closed. */
function useLast<T>(value: T | null): T | null {
  const last = useRef(value);
  if (value !== null) last.current = value;
  return last.current;
}

/**
 * Many files have left the folder. Nothing is deleted by a stray key: the button that a reader lands
 * on is the one that puts them back, and closing the window decides nothing.
 */
function Question({
  question,
  folder,
  answered,
  onAnswer
}: {
  question: SpaceFolderQuestion;
  /** What to call the folder when they lay in several. */
  folder: string;
} & Pick<SpaceFolderDialogProps, 'answered' | 'onAnswer'>) {
  const { t, gone, one, date, catalogs } = useFolderWords();
  const { files, until } = question;
  return (
    <div className="sf-ask" role="alert">
      <span className="sf-problem-said">
        <span>{gone(question.folder ?? folder, files)}</span>
        {until !== null && (
          <span className="sf-problem-who">
            {t(one(files) ? 'teamSpaceFolderBackOne' : 'teamSpaceFolderBackMany', {
              date: date(until)
            })}
          </span>
        )}
        {question.catalogs > 0 && (
          <span className="sf-problem-who">{catalogs(question.catalogs)}</span>
        )}
      </span>
      <div className="sf-ask-acts">
        <Button
          size="sm"
          variant="ghost"
          color="neutral"
          loading={answered === 'delete'}
          disabled={answered === 'put-back'}
          onClick={() => onAnswer(question, 'delete')}
        >
          {t('teamSpaceFolderDelete')}
        </Button>
        <Button
          size="sm"
          loading={answered === 'put-back'}
          disabled={answered === 'delete'}
          onClick={() => onAnswer(question, 'put-back')}
        >
          {t('teamSpaceFolderPutBack')}
        </Button>
      </div>
    </div>
  );
}

/**
 * «Папка на цьому комп’ютері»: one window for the folder's whole life. The folder that greets
 * the reader is the one that stays: it moves aside into the heading when there is something to
 * say, and comes back to the middle when it is switched off.
 */
export function SpaceFolderDialog({
  open,
  onClose,
  space,
  view,
  step,
  folder: now,
  failed: failedNow,
  question: asked,
  answered,
  events,
  working,
  onAnswer,
  onTurnOn,
  onShow,
  onUpdate,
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
}: SpaceFolderDialogProps) {
  const words = useFolderWords();
  const { t } = words;
  const folder = useLast(now);
  const failed = useLast(failedNow);
  const question = useLast(asked);
  const files = folder?.files ?? [];
  const small = view !== 'off' && view !== 'connecting';
  const starting = view === 'connecting' || view === 'enable' || view === 'listing';
  const asking = view === 'leave' || view === 'waiting';
  const leaving = view === 'leaving';
  const running = view === 'on' || leaving;
  // Behind the closed block the button is back before a folder that goes opens it: the steps would flash there.
  const stepping = starting || view === 'on';
  // What the window is now about is said at its top, wherever the reader had got to.
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    body.current?.parentElement?.scrollTo?.({
      top: 0,
      behavior: prefersReducedMotion() ? 'instant' : 'smooth'
    });
  }, [view, asked?.group]);
  const progress = steps(view, step, folder, words);
  const line = headline(view, folder);
  const [icon, text] = line ? said(line, folder, words) : [];
  const moving = folder !== null && canWait(folder);
  const outdated = folder?.connection === 'update';
  const mood = starting ? 'filling' : line?.id === 'sending' ? 'sending' : 'rest';
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('teamSpaceFolderTitle')}
      size="sm"
      className="sf-dialog"
      headerAction={
        <span className="sf-dialog-doors">
          <span className="sf-dialog-back" data-on={asking} inert={!asking}>
            <IconButton label={t('previous')} title="" size="sm" onClick={onBack}>
              <ArrowLeft {...glyph} />
            </IconButton>
          </span>
          <IconButton label={t('teamClose')} title="" size="sm" onClick={onClose}>
            <X {...glyph} />
          </IconButton>
        </span>
      }
      footer={
        // Never scrolled away: however much there is to tell, what to do stands under it.
        <div data-crossfade="off">
          <Collapse open={running}>
            {folder && (
              <div className="sf-acts">
                <Button variant="ghost" color="neutral" loading={leaving} onClick={onTurnOff}>
                  {t('teamSpaceFolderTurnOff')}
                </Button>
                <Button disabled={leaving} onClick={outdated ? onUpdate : onShow}>
                  {t(outdated ? 'teamSpaceFolderUpdate' : 'teamSpaceFolderShow')}
                </Button>
              </div>
            )}
          </Collapse>
          <Collapse open={asking}>
            <div className="sf-acts">
              <Button
                variant={moving ? 'ghost' : undefined}
                color={moving ? 'neutral' : 'primary'}
                onClick={onSetAside}
              >
                {t('teamSpaceFolderKeepHere')}
              </Button>
              {moving && (
                <Button loading={view === 'waiting'} onClick={onWait}>
                  {t('teamSpaceFolderWait')}
                </Button>
              )}
            </div>
          </Collapse>
        </div>
      }
    >
      {/* The window moves by itself, piece by piece: a picture of it laid over would double it. */}
      <div className="sf-dialog-body" data-crossfade="off" ref={body}>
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
                    {icon}
                    {text}
                  </span>
                )}
              </Swap>
            </div>
          </Collapse>
        </div>

        <Collapse open={view === 'off' && failedNow !== null}>
          <div className="sf-failed">
            {failed && (
              <Alert color={failed === 'no-room' ? 'warning' : 'error'} live="alert">
                {t(failed === 'no-room' ? 'teamSpaceFolderFailedNoRoom' : 'teamSpaceFolderFailed')}
              </Alert>
            )}
          </div>
        </Collapse>

        <Collapse open={view === 'off' || starting}>
          <div className="sf-start">
            <span className="sf-start-button" data-on={!stepping} inert={view !== 'off'}>
              <Button size="lg" block onClick={onTurnOn}>
                {t('teamSpaceFolderOpen')}
              </Button>
            </span>
            <span className="sf-start-steps" data-on={stepping}>
              <StageProgress
                stages={progress.stages}
                label={progress.label}
                detail={progress.detail}
                active={starting}
                stepsLabel={t('teamSpaceFolderSteps')}
              />
            </span>
          </div>
        </Collapse>

        <Collapse open={view === 'enable' || view === 'listing'}>
          <div className="sf-where">
            <EnableArt folder={folder?.name ?? space} on={view === 'listing' || view === 'on'} />
            <Button variant="ghost" color="neutral" block onClick={onShow}>
              {t('teamSpaceFolderShow')}
            </Button>
          </div>
        </Collapse>

        <Collapse open={running}>
          {folder && (
            <div className="sf-on">
              <Collapse open={asked !== null}>
                {question && (
                  <Question
                    question={question}
                    folder={folder.name}
                    answered={answered}
                    onAnswer={onAnswer}
                  />
                )}
              </Collapse>
              <SpaceFolderProblems
                files={files.filter(file => file.problem)}
                mayFree={mayFree}
                onAgain={onAgain}
                onShowFile={onShowFile}
                onSpaceStorage={onSpaceStorage}
              />
              <SpaceFolderEvents
                events={events}
                working={working}
                onEvent={onEvent}
                onEventClose={onEventClose}
              />
              <SpaceFolderStorage storage={folder.storage} {...storageActs} />
            </div>
          )}
        </Collapse>

        <Collapse open={asking}>
          <div className="sf-on">
            <UnsentFiles files={files} />
          </div>
        </Collapse>
      </div>
    </Modal>
  );
}
