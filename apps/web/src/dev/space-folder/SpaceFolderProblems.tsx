import { useState, type ReactNode } from 'react';
import { CircleAlert, CloudUpload, CreditCard, WifiOff, X } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Button, Collapse, IconButton, Progress } from '../../components/ui/index';
import { EntryName } from './EntryName';
import { useLeaving } from './motion';
import type { STOPPED } from './words';

export interface FolderFile {
  id: string;
  name: string;
  /** 0–1 on its way up; absent while the file waits or cannot go. */
  fraction?: number;
  problem?: { reason: string; fix: 'space-storage' | 'show' | 'again' };
}

/** What happened to the folder and waits for the reader; the Mac's notification says the same. */
export interface FolderEvent {
  id: string;
  text: string;
  detail?: string;
  action: { label: string };
}

export interface FolderFixes {
  /** Making room in the space is the owner's to do; everyone else is told whose. */
  mayFree: boolean;
  onAgain: (id: string) => void;
  onShowFile: (id: string) => void;
  onSpaceStorage: () => void;
}

/** The mark of what stands in the way of every file at once. */
export function StoppedIcon({ why }: { why: keyof typeof STOPPED }) {
  const Icon = why === 'offline' ? WifiOff : CreditCard;
  return <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" data-tone="warning" />;
}

const FIX = { 'space-storage': 'Пам’ять простору', show: 'Показати у Finder', again: 'Повторити' };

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
}: { file: FolderFile } & FolderFixes) {
  // Kept while the row leaves: the reason must not vanish before its line does.
  const [problem] = useState(file.problem);
  if (!problem) return null;
  const { fix, reason } = problem;
  const others = fix === 'space-storage' && !mayFree;
  return (
    <div className="sf-problem">
      <span className="sf-problem-said">
        <EntryName name={file.name} />
        <span className="sf-problem-why">
          <CircleAlert strokeWidth={ICON_STROKE} aria-hidden="true" />
          {reason}
        </span>
        {others && <span className="sf-problem-who">Місце звільняє власник або адміністратор</span>}
      </span>
      {!others && (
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
          {FIX[fix]}
        </Button>
      )}
    </div>
  );
}

export function SpaceFolderProblems({
  files,
  ...fixes
}: { files: readonly FolderFile[] } & FolderFixes) {
  return (
    <Rows items={files} label="Не надіслано">
      {file => <ProblemRow file={file} {...fixes} />}
    </Rows>
  );
}

/** The same events the notifications tell of, for a reader who saw none of them. */
export function SpaceFolderEvents({
  events,
  onEvent,
  onEventClose
}: {
  events: readonly FolderEvent[];
  onEvent: (id: string) => void;
  onEventClose: (id: string) => void;
}) {
  return (
    <Rows items={events} label="Події">
      {event => (
        <div className="sf-problem">
          <span className="sf-problem-said">
            <span>{event.text}</span>
            {event.detail && (
              <span className="sf-problem-who">
                <EntryName name={event.detail} />
              </span>
            )}
          </span>
          <Button size="sm" variant="outline" color="neutral" onClick={() => onEvent(event.id)}>
            {event.action.label}
          </Button>
          <IconButton label="Прибрати" title="" size="sm" onClick={() => onEventClose(event.id)}>
            <X size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
        </div>
      )}
    </Rows>
  );
}

/** What has not reached the space yet, before the folder is switched off. */
export function UnsentFiles({ files }: { files: readonly FolderFile[] }) {
  return (
    <Rows items={files} label="Ще не надіслано">
      {file => (
        <div className="sf-unsent">
          <EntryName name={file.name} />
          {file.problem ? (
            <CircleAlert
              className="is-stopped"
              strokeWidth={ICON_STROKE}
              aria-label={file.problem.reason}
            />
          ) : file.fraction ? (
            <Progress circular size="sm" value={file.fraction * 100} label="Надсилається" />
          ) : (
            <CloudUpload strokeWidth={ICON_STROKE} aria-label="Чекає" />
          )}
        </div>
      )}
    </Rows>
  );
}
