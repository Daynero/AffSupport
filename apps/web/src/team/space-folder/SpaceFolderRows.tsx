import { CircleAlert, CloudOff, CloudUpload, CreditCard, WifiOff, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { SpaceFolderFile } from '@video-compressor/shared';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Button, Collapse, IconButton, Progress } from '../../components/ui/index';
import { EntryName } from './EntryName';
import type { EventAct, FolderEvent } from './events';
import { problemOf, type Fix, type Stopped } from './model';
import { useLeaving } from './motion';
import { useFolderWords } from './words';

export interface FolderFixes {
  /** Making room in the space is the owner's to do; everyone else is told whose. */
  mayFree: boolean;
  onAgain: (id: string) => void;
  onShowFile: (id: string) => void;
  onSpaceStorage: () => void;
}

const STOPPED_ICON = { offline: WifiOff, down: CloudOff, plan: CreditCard } as const;
/** The mark of what stands in the way of every file at once. */
export function StoppedIcon({ why }: { why: Stopped }) {
  const Icon = STOPPED_ICON[why];
  return <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" data-tone="warning" />;
}

const FIX = {
  'space-storage': 'spaceStorageTitle',
  show: 'teamSpaceFolderShow',
  again: 'teamSpaceFolderAgain'
} as const satisfies Record<Fix, string>;

/** Rows that open and close by themselves as things come and go. */
function Rows<T extends { id: string }>({
  items,
  label,
  children
}: {
  items: readonly T[];
  label: string;
  children: (item: T) => ReactNode;
}) {
  const { items: drawn, leaving } = useLeaving(items, '--motion-slow');
  return (
    <ul className="sf-files" aria-label={label}>
      {drawn.map(item => (
        <li key={item.id}>
          <Collapse open={!leaving.has(item.id)}>{children(item)}</Collapse>
        </li>
      ))}
    </ul>
  );
}

/** One file that could not go up: its name, why, and the one thing that helps. */
function ProblemRow({
  file,
  mayFree,
  onAgain,
  onShowFile,
  onSpaceStorage
}: { file: SpaceFolderFile } & FolderFixes) {
  const { t } = useFolderWords();
  // Kept while the row leaves: the reason must not vanish before its line does.
  const [code] = useState(file.problem);
  if (!code) return null;
  const { fix, reason } = problemOf(code);
  const others = fix === 'space-storage' && !mayFree;
  return (
    <div className="sf-problem">
      <span className="sf-problem-said">
        <EntryName name={file.name} />
        <span className="sf-problem-why">
          <CircleAlert strokeWidth={ICON_STROKE} aria-hidden="true" />
          {t(reason)}
        </span>
        {others && <span className="sf-problem-who">{t('teamSpaceFolderWhoFrees')}</span>}
      </span>
      {fix && !others && (
        <Button
          size="sm"
          variant="outline"
          color="neutral"
          onClick={() =>
            fix === 'again'
              ? onAgain(file.id)
              : fix === 'show'
                ? onShowFile(file.id)
                : onSpaceStorage()
          }
        >
          {t(FIX[fix])}
        </Button>
      )}
    </div>
  );
}

export function SpaceFolderProblems({
  files,
  ...fixes
}: { files: readonly SpaceFolderFile[] } & FolderFixes) {
  const { t } = useFolderWords();
  // A file that failed anew for another reason is another row: the reason of a row stays.
  const rows = files.map(file => ({ id: `${file.id} ${file.problem}`, file }));
  return (
    <Rows items={rows} label={t('teamSpaceFolderNotSentList')}>
      {({ file }) => <ProblemRow file={file} {...fixes} />}
    </Rows>
  );
}

const ACT = {
  swap: 'teamSpaceFolderSwap',
  catalog: 'teamSpaceFolderOpenIt',
  restore: 'teamSpaceFolderPutBack',
  show: 'teamSpaceFolderShow'
} as const satisfies Record<EventAct, string>;

/** Names the button that was pressed. */
export const actKey = (event: FolderEvent, act: EventAct) => `${event.id} ${act}`;

/** The same events the notifications tell of, for a reader who saw none of them. */
export function SpaceFolderEvents({
  events,
  working,
  onEvent,
  onEventClose
}: {
  events: readonly FolderEvent[];
  /** The button that was pressed and has not answered yet (`actKey`). */
  working: string | null;
  onEvent: (event: FolderEvent, act: EventAct) => void;
  onEventClose: (event: FolderEvent) => void;
}) {
  const { t } = useFolderWords();
  return (
    <Rows items={events} label={t('teamSpaceFolderEvents')}>
      {event => (
        <div className="sf-problem is-event" data-acts={event.acts.length}>
          <span className="sf-problem-said">
            <span>{event.text}</span>
            {event.detail && (
              <span className="sf-problem-who">
                <EntryName name={event.detail} />
              </span>
            )}
          </span>
          <span className="sf-event-acts">
            {event.acts.map((act, at) => (
              <Button
                key={act}
                size="sm"
                variant={at ? 'ghost' : 'outline'}
                color="neutral"
                loading={working === actKey(event, act)}
                onClick={() => onEvent(event, act)}
              >
                {t(ACT[act])}
              </Button>
            ))}
          </span>
          <IconButton
            label={t('teamSpaceFolderDismiss')}
            title=""
            size="sm"
            onClick={() => onEventClose(event)}
          >
            <X size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
        </div>
      )}
    </Rows>
  );
}

/** What has not reached the space yet, before the folder is switched off. */
export function UnsentFiles({ files }: { files: readonly SpaceFolderFile[] }) {
  const { t } = useFolderWords();
  return (
    <Rows items={files} label={t('teamSpaceFolderUnsentList')}>
      {file => (
        <div className="sf-unsent">
          <EntryName name={file.name} />
          {file.problem ? (
            <CircleAlert
              className="is-stopped"
              strokeWidth={ICON_STROKE}
              aria-label={t(problemOf(file.problem).reason)}
            />
          ) : file.fraction ? (
            <Progress
              circular
              size="sm"
              value={file.fraction * 100}
              label={t('teamSpaceFolderFileSending')}
            />
          ) : (
            <CloudUpload strokeWidth={ICON_STROKE} aria-label={t('teamSpaceFolderFileWaiting')} />
          )}
        </div>
      )}
    </Rows>
  );
}
