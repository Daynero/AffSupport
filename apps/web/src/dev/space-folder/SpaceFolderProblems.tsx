import { useEffect, useRef, useState } from 'react';
import { Check, CircleAlert, CloudUpload } from 'lucide-react';
import { ICON_STROKE } from '../../components/icons';
import { Button, Collapse, FileName, IconButton, Input, Progress } from '../../components/ui/index';
import { useLeaving } from './motion';

export interface FolderFile {
  id: string;
  name: string;
  /** 0–1 on its way up; absent while the file waits or cannot go. */
  fraction?: number;
  problem?: { reason: string; fix: 'rename' | 'space-storage'; suggestion?: string };
}

export interface FolderFixes {
  onRename: (id: string, name: string) => void;
  onSpaceStorage: () => void;
}

/** One file that could not go up: its name, why, and the one thing that helps. */
function ProblemRow({ file, onRename, onSpaceStorage }: { file: FolderFile } & FolderFixes) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(file.problem?.suggestion ?? file.name);
  // Kept while the row leaves: the reason must not vanish before its line does.
  const [problem] = useState(file.problem);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (editing) field.current?.focus();
  }, [editing]);
  const save = () => {
    const next = name.trim();
    if (!next || next.includes('/')) return;
    setEditing(false);
    onRename(file.id, next);
  };
  return (
    <div className="sf-problem" data-editing={editing}>
      <div className="sf-problem-said" inert={editing}>
        <span className="sf-problem-file">
          <FileName name={file.name} />
          <span className="sf-problem-why">
            <CircleAlert strokeWidth={ICON_STROKE} aria-hidden="true" />
            {problem?.reason}
          </span>
        </span>
        <Button
          size="sm"
          variant="outline"
          color="neutral"
          onClick={() => (problem?.fix === 'rename' ? setEditing(true) : onSpaceStorage())}
        >
          {problem?.fix === 'rename' ? 'Перейменувати' : 'Пам’ять простору'}
        </Button>
      </div>
      <form
        className="sf-problem-edit"
        inert={!editing}
        onSubmit={event => {
          event.preventDefault();
          save();
        }}
        onKeyDown={event => {
          if (event.key !== 'Escape') return;
          // Escape leaves the field, not the window around it.
          event.stopPropagation();
          setEditing(false);
        }}
      >
        <Input
          ref={field}
          aria-label="Нова назва"
          value={name}
          invalid={name.includes('/')}
          onChange={event => setName(event.target.value)}
        />
        <IconButton label="Зберегти назву" title="" type="submit" color="primary" variant="solid">
          <Check strokeWidth={ICON_STROKE} />
        </IconButton>
      </form>
    </div>
  );
}

export function SpaceFolderProblems({
  files,
  ...fixes
}: { files: readonly FolderFile[] } & FolderFixes) {
  const { items, leaving } = useLeaving(files, '--motion-slow');
  return (
    <ul className="sf-files" aria-label="Не надіслано">
      {items.map(file => (
        <li key={file.id}>
          <Collapse open={!leaving.has(file.id)}>
            <ProblemRow file={file} {...fixes} />
          </Collapse>
        </li>
      ))}
    </ul>
  );
}

/** What has not reached the space yet, before the folder is switched off. */
export function UnsentFiles({ files }: { files: readonly FolderFile[] }) {
  const { items, leaving } = useLeaving(files, '--motion-slow');
  return (
    <ul className="sf-files" aria-label="Ще не надіслано">
      {items.map(file => (
        <li key={file.id}>
          <Collapse open={!leaving.has(file.id)}>
            <div className="sf-unsent">
              <FileName name={file.name} />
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
          </Collapse>
        </li>
      ))}
    </ul>
  );
}
