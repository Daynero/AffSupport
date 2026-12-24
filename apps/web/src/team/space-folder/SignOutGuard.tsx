import { X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SpaceFolder } from '@video-compressor/shared';
import { registerSignOutGate } from '../../auth/sign-out-gate';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Button, IconButton, Modal } from '../../components/ui/index';
import { beginFolderFlow, type FolderFlow } from './analytics';
import { canWait, stoppedBy } from './model';
import { codeOf, commandFolder, useFolderBoard } from './program';
import { StoppedIcon, UnsentFiles } from './SpaceFolderRows';
import { useFolderWords } from './words';
import './space-folder.lazy.css';

/** The program tells how things are at once, or it is not there to be asked. */
const HEAR_MS = 2_000;
/** Signing out waits for the program this long and no longer. */
const TAKE_MS = 4_000;

interface Ask {
  person: string;
  answer: (go: boolean) => void;
}

const unsentOf = (folders: readonly SpaceFolder[]) =>
  folders.reduce((sum, folder) => sum + folder.unsent, 0);

/** «Вийти» while some files are only on this Mac: let them finish, or leave them here. */
function SignOutQuestion({ person, answer }: Ask) {
  const { t, files } = useFolderWords();
  const heard = useFolderBoard();
  const folders = heard?.board.folders.filter(folder => folder.person === person) ?? null;
  const unsent = folders ? unsentOf(folders) : null;
  const none = folders?.length === 0;
  const [waiting, setWaiting] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const flow = useRef<FolderFlow | null>(null);

  const leave = useCallback(async () => {
    setLeaving(true);
    const out = commandFolder({ person, action: 'sign-out' }).then(
      () => flow.current?.complete('gone'),
      (error: unknown) => flow.current?.fail(codeOf(error))
    );
    await Promise.race([out, new Promise(resolve => window.setTimeout(resolve, TAKE_MS))]);
    answer(true);
  }, [answer, person]);

  // Asked once: what has been sent by the time the program is heard is no longer a question.
  const asks = unsent !== null && unsent > 0;
  useEffect(() => {
    if (none) answer(true);
    else if (unsent === 0 && !leaving) void leave();
  }, [answer, leave, leaving, none, unsent]);
  useEffect(() => {
    if (heard) return;
    const timer = window.setTimeout(() => void leave(), HEAR_MS);
    return () => window.clearTimeout(timer);
  }, [heard, leave]);
  useEffect(() => {
    if (asks) flow.current ??= beginFolderFlow('sign_out', unsent);
  }, [asks, unsent]);

  if (!folders || !asks) return null;
  const moving = folders.some(canWait);
  const stopped = moving ? null : (folders.map(stoppedBy).find(Boolean) ?? null);
  const stay = () => {
    flow.current?.cancel('called_off');
    answer(false);
  };
  return (
    <Modal
      onClose={stay}
      title={t('teamSpaceFolderSignOut', { files: files(unsent) })}
      size="sm"
      className="sf-dialog"
      headerAction={
        <IconButton label={t('teamClose')} title="" size="sm" onClick={stay}>
          <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      }
      footer={
        <div className="sf-acts" data-crossfade="off">
          <Button
            variant={moving ? 'ghost' : undefined}
            color={moving ? 'neutral' : 'primary'}
            loading={leaving}
            onClick={() => {
              flow.current?.stage('files_aside');
              void leave();
            }}
          >
            {t('teamSpaceFolderSignOutLeave')}
          </Button>
          {moving && (
            <Button
              loading={waiting && !leaving}
              disabled={leaving}
              onClick={() => {
                flow.current?.stage('when_sent');
                setWaiting(true);
              }}
            >
              {t('teamSpaceFolderWait')}
            </Button>
          )}
        </div>
      }
    >
      <div className="sf-dialog-body" data-crossfade="off">
        {stopped && (
          <p className="sf-stopped">
            <StoppedIcon why={stopped} />
            {t(stopped === 'plan' ? 'teamSpaceFolderPlan' : 'teamSpaceFolderOffline')}
          </p>
        )}
        <UnsentFiles files={folders.flatMap(folder => folder.files)} />
      </div>
    </Modal>
  );
}

/** Stands in the way of «Вийти» for as long as the program on this Mac serves folders. */
export default function SignOutGuard() {
  const [ask, setAsk] = useState<Ask | null>(null);
  const pending = useRef<{ promise: Promise<boolean>; answer: (go: boolean) => void } | null>(null);
  useEffect(() => {
    const forget = registerSignOutGate(person => {
      if (pending.current) return pending.current.promise;
      let resolve: (go: boolean) => void = () => undefined;
      const promise = new Promise<boolean>(done => {
        resolve = done;
      });
      const answer = (go: boolean) => {
        pending.current = null;
        setAsk(null);
        resolve(go);
      };
      pending.current = { promise, answer };
      setAsk({ person, answer });
      return promise;
    });
    return () => {
      forget();
      // The program has gone in the middle of the question: nobody has said yes to it.
      pending.current?.answer(false);
    };
  }, []);
  return ask && <SignOutQuestion {...ask} />;
}
