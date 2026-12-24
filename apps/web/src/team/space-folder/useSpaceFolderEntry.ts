import { SPACE_FOLDER_CAPABILITY } from '@video-compressor/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useOptionalAgentStatus } from '../../AgentContext';
import type { TeamContextSnapshot } from '../../api/team';
import { useAgentLock } from '../../agent-lock/AgentLockProvider';
import { useI18n } from '../../i18n';
import {
  canInstallAgentHere,
  currentBrowserPlatform,
  platformFromAgentCapabilities
} from '../../lib/platform';
import { askSpaceFolder, type SpaceFolderAccess } from './access';
import { folderAddress, mayShowFolder, NOTHING_HERE, type SpaceFolderHere } from './entry';

/** The folder's rows in the menu «Простір», and the number beside it. */
export interface SpaceFolderMenu {
  onOpen: () => void;
  /** Once the folder is on this Mac: its state and the room it takes. */
  onStatus?: () => void;
  stuck: number;
}

/** What the lazily loaded part is given; it is mounted only where the program serves folders. */
export interface SpaceFolderLayerProps {
  team: Pick<TeamContextSnapshot, 'id' | 'name'>;
  person: string;
  /** Making room in the space is this person's to do. */
  mayFree: boolean;
  /** The page may speak of the folder. Without it only what was put aside on this Mac is shown. */
  allowed: boolean;
  /** The window is open: the address says so. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** «Відкрити як папку» was pressed; another number is another press. */
  request: number;
  onTaken: () => void;
  onHere: (here: SpaceFolderHere) => void;
  /** The server is to be asked again: the folder has gone, or it refused. */
  onDoubt: () => void;
  onSpaceStorage: () => void;
  /** To another place of the space, by its address. */
  onGo: (path: string) => void;
}

/** Coming back to the tab asks again, but not more often than this. */
const ASK_AGAIN_MS = 60_000;
/** The program restarts or the Mac wakes: the window waits this long before it goes. */
const LINK_GRACE_MS = 10_000;

/** `true` outlives the moment it stopped being so by `ms`. */
function useHeld(value: boolean, ms: number): boolean {
  const [held, setHeld] = useState(value);
  useEffect(() => {
    if (value) {
      setHeld(true);
      return;
    }
    const timer = window.setTimeout(() => setHeld(false), ms);
    return () => window.clearTimeout(timer);
  }, [ms, value]);
  return value || held;
}

function useAccess(team: TeamContextSnapshot | null, person: string | null, asks: boolean) {
  const key = team && person && asks ? `${person}:${team.id}` : null;
  const [answer, setAnswer] = useState<{ key: string; access: SpaceFolderAccess } | null>(null);
  const asked = useRef({ at: 0, turn: 0 });
  const teamId = team?.id;
  const ask = useCallback(() => {
    if (!key || !teamId) return;
    const turn = ++asked.current.turn;
    asked.current.at = Date.now();
    askSpaceFolder(teamId).then(
      access => {
        if (turn === asked.current.turn) setAnswer({ key, access });
      },
      // No answer: what was known stays, and what was not known is shown nowhere.
      () => undefined
    );
  }, [key, teamId]);
  // What a person may do here has changed; the answer may be another one now.
  const rights = team ? JSON.stringify([team.role, team.permissions]) : '';
  useEffect(() => {
    ask();
  }, [ask, rights]);
  const askIfOld = useCallback(() => {
    if (!document.hidden && Date.now() - asked.current.at >= ASK_AGAIN_MS) ask();
  }, [ask]);
  useEffect(() => {
    document.addEventListener('visibilitychange', askIfOld);
    window.addEventListener('online', askIfOld);
    return () => {
      document.removeEventListener('visibilitychange', askIfOld);
      window.removeEventListener('online', askIfOld);
    };
  }, [askIfOld]);
  return { access: answer && answer.key === key ? answer.access : null, ask, askIfOld };
}

/**
 * «Відкрити як папку» in a space: whether the menu speaks of it, and what a press does. The part
 * that talks to the program and draws the window is a chunk of its own (`SpaceFolderLayer`).
 */
export function useSpaceFolderEntry({
  team,
  person,
  open,
  onOpenChange,
  onSpaceStorage,
  onGo
}: {
  team: TeamContextSnapshot | null;
  person: string | null;
  /** `?spaceFolder=1`. */
  open: boolean;
} & Pick<SpaceFolderLayerProps, 'onOpenChange' | 'onSpaceStorage' | 'onGo'>): {
  menu: SpaceFolderMenu | undefined;
  layer: SpaceFolderLayerProps | null;
} {
  const { t } = useI18n();
  const agent = useOptionalAgentStatus();
  const { mode, explain } = useAgentLock();
  const capabilities = agent?.capabilities;
  const mac =
    (platformFromAgentCapabilities(capabilities) ?? currentBrowserPlatform()) === 'macos' &&
    canInstallAgentHere();
  const serves = mode === 'ready' && Boolean(capabilities?.includes(SPACE_FOLDER_CAPABILITY));
  const held = useHeld(serves, LINK_GRACE_MS);
  const { access, ask, askIfOld } = useAccess(team, person, mac);

  const key = team && person ? `${person}:${team.id}` : null;
  const [said, setSaid] = useState<{ key: string; here: SpaceFolderHere } | null>(null);
  const here = held && said && said.key === key ? said.here : NOTHING_HERE;
  const onHere = useCallback(
    (next: SpaceFolderHere) => {
      if (!key) return;
      // The program speaks twice a second while files move; the page is drawn anew only for this.
      setSaid(last =>
        last?.key === key &&
        last.here.known === next.known &&
        last.here.here === next.here &&
        last.here.stuck === next.stuck
          ? last
          : { key, here: next }
      );
    },
    [key]
  );

  const allowed = mac && mayShowFolder(access, here.here);
  const presses = useRef(0);
  const [request, setRequest] = useState(0);
  // A press that was answered is over: the layer, mounted anew, must not answer it again.
  const onTaken = useCallback(() => setRequest(0), []);
  const needed = useCallback(
    () =>
      explain({
        subject: t('teamSpaceFolderOpen'),
        ability: 'space-folder',
        capability: SPACE_FOLDER_CAPABILITY
      }),
    [explain, t]
  );
  const shell = useRef({ onOpenChange, onSpaceStorage, onGo });
  useEffect(() => {
    shell.current = { onOpenChange, onSpaceStorage, onGo };
  });

  const address = open
    ? folderAddress({ mac, access, serves: held ? true : mode === 'pending' ? null : false, here })
    : null;
  useEffect(() => {
    if (address !== 'drop' && address !== 'explain') return;
    if (address === 'explain') needed();
    shell.current.onOpenChange(false);
  }, [address, needed]);
  // The window is about to say how things are, so the right to it is asked anew.
  const shown = address === 'open';
  useEffect(() => {
    if (shown) askIfOld();
  }, [askIfOld, shown]);

  const menu = useMemo<SpaceFolderMenu | undefined>(
    () =>
      allowed
        ? {
            onOpen: () => (serves ? setRequest(++presses.current) : needed()),
            onStatus: here.here ? () => shell.current.onOpenChange(true) : undefined,
            stuck: here.stuck
          }
        : undefined,
    [allowed, here.here, here.stuck, needed, serves]
  );
  // The same functions for the life of the page: the layer listens to the program by them.
  const [toShell] = useState(() => ({
    onOpenChange: (next: boolean) => shell.current.onOpenChange(next),
    onSpaceStorage: () => shell.current.onSpaceStorage(),
    onGo: (path: string) => shell.current.onGo(path)
  }));
  return {
    menu,
    layer:
      held && mac && team && person
        ? {
            team,
            person,
            allowed,
            mayFree: team.role === 'owner' || team.role === 'admin',
            open: shown && allowed,
            request,
            onTaken,
            onHere,
            onDoubt: ask,
            ...toShell
          }
        : null
  };
}
