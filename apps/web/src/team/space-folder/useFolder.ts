import type {
  SpaceFolderAct,
  SpaceFolderFailure,
  SpaceFolderLimit,
  SpaceFolderQuestion
} from '@video-compressor/shared';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { TeamContextSnapshot } from '../../api/team';
import { useToasts } from '../../components/toast';
import {
  beginFolderFlow,
  reportFolderCommand,
  reportFolderProblems,
  type FolderFlow
} from './analytics';
import { stuckChangesIn, stuckFiles, type View } from './model';
import { codeOf, commandFolder, type HeardBoard } from './program';
import type { FolderAnswer } from './SpaceFolderDialog';
import { turnOn, type TurnOnStep } from './turn-on';
import type { SpaceFolderLayerProps } from './useSpaceFolderEntry';
import { useFolderWords } from './words';

/** How far joining has come, until the program tells of the folder itself. */
const STEP: Record<TurnOnStep | 'asked', number> = {
  asked: 0.15,
  prepared: 0.4,
  allowed: 0.7,
  connected: 0.9
};
/** The program took the folder in and has said neither yes nor no. */
const SILENT_MS = 30_000;
/** What a person asked for is shown as done this long; then the program's own word counts. */
const WISH_MS = 8_000;
const ANSWER_MS = 15_000;
/** A new pass is asked for by itself, ever more seldom. */
const RENEW_MS = 5_000;
const RENEW_MOST_MS = 5 * 60_000;
const RENEWED_MS = 60_000;
/** The server's own no: what it says of the folder is to be asked anew. */
const NO = new Set(['RIGHT_LOST', 'FOLDER_OFF', 'SPACE_BLOCKED']);
/** The thing asked about has gone meanwhile, which the next state shows. */
const GONE = 'SPACE_FOLDER_NOT_FOUND';

const FAILURE_CODE = {
  system: 'ADD_SYSTEM',
  server: 'ADD_SERVER',
  'no-room': 'ADD_NO_ROOM',
  unknown: 'ADD_UNKNOWN'
} as const satisfies Record<SpaceFolderFailure, string>;

/** What was asked for stands at once; the program's word replaces it when it says the same. */
function useWished<T>(actual: T) {
  const [wish, setWish] = useState<{ value: T } | null>(null);
  const met = wish !== null && wish.value === actual;
  useEffect(() => {
    if (!wish) return;
    if (met) {
      setWish(null);
      return;
    }
    const timer = window.setTimeout(() => setWish(null), WISH_MS);
    return () => window.clearTimeout(timer);
  }, [met, wish]);
  const make = useCallback((value: T) => setWish({ value }), []);
  const drop = useCallback(() => setWish(null), []);
  return { value: wish ? wish.value : actual, wished: wish !== null, make, drop };
}

/** The folder of this space on this Mac: its state as the window shows it, and what can be asked. */
export function useFolder({
  team,
  person,
  heard,
  open,
  onOpenChange,
  request,
  onTaken,
  onHere,
  onDoubt
}: Omit<SpaceFolderLayerProps, 'team' | 'allowed' | 'mayFree' | 'onSpaceStorage' | 'onGo'> & {
  team: Pick<TeamContextSnapshot, 'id' | 'name'>;
  heard: HeardBoard | null;
}) {
  const { t } = useFolderWords();
  const { push } = useToasts();
  const board = heard?.board ?? null;
  const known = heard !== null;
  const mine =
    board?.folders.find(folder => folder.team === team.id && folder.person === person) ?? null;
  const here = mine !== null;
  const seq = useRef(0);
  const alive = useRef(true);
  useLayoutEffect(() => {
    seq.current = heard?.seq ?? 0;
  }, [heard]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const failedToAct = useCallback(
    (why: 'teamSpaceFolderActFailed' | 'teamSpaceFolderFileGone' = 'teamSpaceFolderActFailed') =>
      push({ tone: 'error', text: t(why) }),
    [push, t]
  );
  /** The code of the refusal, `null` when the program took it. */
  const send = useCallback(
    async (act: Exclude<SpaceFolderAct, { action: 'sign-out' }>): Promise<string | null> => {
      try {
        await commandFolder({ team: team.id, person, ...act });
        return null;
      } catch (error) {
        const code = codeOf(error);
        reportFolderCommand(act.action, code);
        const about = act.action === 'answer' || act.action === 'dismiss' || act.action === 'retry';
        if (!alive.current || (about && code === GONE)) return code;
        const file = act.action === 'show' && 'item' in act;
        failedToAct(file && code === GONE ? 'teamSpaceFolderFileGone' : undefined);
        return code;
      }
    },
    [failedToAct, person, team.id]
  );
  const show = useCallback(() => void send({ action: 'show' }), [send]);

  /* ── Turning on ─────────────────────────────────────────────────────────── */

  const [join, setJoin] = useState<{ step: keyof typeof STEP; from: number } | null>(null);
  const [failed, setFailed] = useState<SpaceFolderFailure | null>(null);
  const joining = useRef(false);
  const flow = useRef<FolderFlow | null>(null);

  const start = useCallback(async () => {
    if (joining.current) return;
    joining.current = true;
    const own = beginFolderFlow('turn_on');
    flow.current = own;
    setFailed(null);
    setJoin({ step: 'asked', from: seq.current });
    try {
      const end = await turnOn({ team: team.id, person, space: team.name }, step => {
        own.stage(step);
        // The secret was made just now, so a refusal of the program heard after this is about it.
        // The program may tell the outcome before it answers the request: what ended stays ended.
        setJoin(
          before => before && { step, from: step === 'prepared' ? seq.current : before.from }
        );
      });
      if (end === 'there') {
        own.complete('already_here');
        setJoin(null);
        if (alive.current) show();
      }
    } catch (error) {
      const code = codeOf(error);
      own.fail(code);
      setJoin(null);
      setFailed('unknown');
      if (NO.has(code) && alive.current) onDoubt();
    } finally {
      joining.current = false;
    }
  }, [onDoubt, person, show, team.id, team.name]);

  const refusal =
    board?.failed && board.failed.team === team.id && board.failed.person === person
      ? board.failed.why
      : null;
  const heardSeq = heard?.seq ?? 0;
  useEffect(() => {
    if (!join) return;
    if (here) {
      setJoin(null);
      return;
    }
    if (join.step === 'asked') return;
    const end = (why: SpaceFolderFailure, code: string) => {
      flow.current?.fail(code);
      setJoin(null);
      setFailed(why);
    };
    if (refusal && heardSeq > join.from) {
      end(refusal, FAILURE_CODE[refusal]);
      return;
    }
    if (join.step !== 'connected') return;
    const timer = window.setTimeout(() => end('unknown', 'ADD_SILENT'), SILENT_MS);
    return () => window.clearTimeout(timer);
  }, [heardSeq, here, join, refusal]);

  /* ── «Відкрити як папку» in the menu ────────────────────────────────────── */

  const press = useCallback(() => {
    const phase = mine?.phase;
    if (phase === 'on' || phase === 'listing' || phase === 'waiting') {
      show();
      return;
    }
    onOpenChange(true);
    if (!mine) void start();
  }, [mine, onOpenChange, show, start]);
  const latestPress = useRef(press);
  useLayoutEffect(() => {
    latestPress.current = press;
  });
  const taken = useRef(0);
  useEffect(() => {
    if (!request || taken.current === request) return;
    const take = () => {
      taken.current = request;
      onTaken();
      latestPress.current();
    };
    if (known) {
      take();
      return;
    }
    // The program has not spoken yet. Without a word of it the folder is simply turned on: if it
    // is here already, the program says so and opens it.
    const timer = window.setTimeout(take, 3_000);
    return () => window.clearTimeout(timer);
  }, [known, onTaken, request]);

  /* ── A pass that is over ────────────────────────────────────────────────── */

  const over = mine?.connection === 'sign-in' && mine.phase !== 'leaving';
  const [renewal, setRenewal] = useState({ failures: 0, wait: 0 });
  useEffect(() => {
    if (!over) {
      setRenewal(now => (now.failures || now.wait ? { failures: 0, wait: 0 } : now));
      return;
    }
    const timer = window.setTimeout(async () => {
      // A row of refusals is one trouble, and is told once.
      const own = renewal.failures ? null : beginFolderFlow('renew');
      try {
        await turnOn({ team: team.id, person, space: team.name }, step => own?.stage(step));
        own?.complete('connected');
        setRenewal({ failures: 0, wait: RENEWED_MS });
      } catch (error) {
        const code = codeOf(error);
        own?.fail(code);
        if (NO.has(code) && alive.current) onDoubt();
        const failures = renewal.failures + 1;
        setRenewal({
          failures,
          wait: Math.min(RENEW_MOST_MS, RENEW_MS * 4 ** (failures - 1))
        });
      }
    }, renewal.wait);
    return () => window.clearTimeout(timer);
  }, [onDoubt, over, person, renewal, team.id, team.name]);

  /* ── Turning off ────────────────────────────────────────────────────────── */

  const phase = useWished(mine?.phase ?? null);
  const [asking, setAsking] = useState(false);
  const leaving = useRef<FolderFlow | null>(null);
  /** This page turned the folder off, so that it goes is no surprise. */
  const turned = useRef(false);
  const unsent = mine?.unsent ?? 0;

  const leave = async (when: 'sent' | 'aside') => {
    const own = leaving.current ?? beginFolderFlow('turn_off', unsent);
    leaving.current = own;
    own.stage(when === 'sent' ? 'when_sent' : 'files_aside');
    turned.current = true;
    phase.make(when === 'sent' && unsent > 0 ? 'waiting' : 'leaving');
    const code = await send({ action: 'turn-off', when });
    if (!code) return;
    own.fail(code);
    if (leaving.current === own) leaving.current = null;
    turned.current = false;
    phase.drop();
  };
  const turnOff = () => {
    if (!unsent) {
      void leave('sent');
      return;
    }
    leaving.current = beginFolderFlow('turn_off', unsent);
    leaving.current.stage('asked');
    setAsking(true);
  };
  const back = async () => {
    const own = leaving.current;
    leaving.current = null;
    setAsking(false);
    if (phase.value !== 'waiting') {
      own?.cancel('called_off');
      return;
    }
    phase.make('on');
    if (await send({ action: 'stay' })) {
      phase.drop();
      leaving.current = own;
    } else {
      turned.current = false;
      own?.cancel('called_off');
    }
  };
  // Opened anew, the window begins with how things are and not with an old question.
  useLayoutEffect(() => {
    if (!open) return;
    setAsking(false);
    return () => flow.current?.stage('window_closed');
  }, [open]);

  /* ── What the state tells by itself ─────────────────────────────────────── */

  const had = useRef(false);
  const dropPhase = phase.drop;
  useEffect(() => {
    if (here) {
      had.current = true;
      return;
    }
    if (!had.current || !known) return;
    had.current = false;
    flow.current?.cancel();
    leaving.current?.complete('gone');
    leaving.current = null;
    setAsking(false);
    dropPhase();
    if (!turned.current) {
      onOpenChange(false);
      onDoubt();
    }
    turned.current = false;
  }, [dropPhase, here, known, onDoubt, onOpenChange]);

  const actual = mine?.phase;
  useEffect(() => {
    if (actual === 'enable' || actual === 'listing') flow.current?.stage(actual);
    if (actual === 'on') flow.current?.complete('working');
  }, [actual]);
  useEffect(() => () => flow.current?.cancel(), []);

  useEffect(() => {
    if (mine) reportFolderProblems(mine);
    const tell = () =>
      onHere({ known, here: mine !== null, stuck: mine ? stuckFiles(mine, Date.now()) : 0 });
    tell();
    const left = mine && stuckChangesIn(mine, Date.now());
    if (!left) return;
    const timer = window.setTimeout(tell, left);
    return () => window.clearTimeout(timer);
  }, [known, mine, onHere]);

  /* ── The question about files that have gone ────────────────────────────── */

  const question = mine?.questions[0] ?? null;
  const [answer, setAnswer] = useState<{ to: string; answer: FolderAnswer } | null>(null);
  const about = ({ group, files }: SpaceFolderQuestion) => `${group} ${files}`;
  useEffect(() => {
    if (!answer) return;
    const timer = window.setTimeout(() => setAnswer(null), ANSWER_MS);
    return () => window.clearTimeout(timer);
  }, [answer]);
  const onAnswer = async (to: SpaceFolderQuestion, chosen: FolderAnswer) => {
    setAnswer({ to: about(to), answer: chosen });
    const own = beginFolderFlow('answer', to.files);
    const { group, files: shown } = to;
    const code = await send({ action: 'answer', group, answer: chosen, shown });
    if (code) {
      own.fail(code);
      setAnswer(null);
    } else own.complete(chosen === 'delete' ? 'delete' : 'put_back');
  };

  /* ── Room on this computer ──────────────────────────────────────────────── */

  const limit = useWished<SpaceFolderLimit | null>(mine?.storage.limit ?? null);
  const whole = useWished(mine?.storage.whole ?? false);
  const refused = mine?.storage.refused ?? null;
  /** The state that was there when the whole space was asked for, once the program took it. */
  const [asked, setAsked] = useState<number | null>(null);
  const { wished: wholeWished, drop: dropWhole } = whole;
  useEffect(() => {
    // It does not fit: the switch goes back at once, and the reason stands under it.
    if (wholeWished && asked !== null && heardSeq > asked && refused) dropWhole();
  }, [asked, dropWhole, heardSeq, refused, wholeWished]);
  const folder = mine && {
    ...mine,
    storage: {
      ...mine.storage,
      limit: limit.value ?? mine.storage.limit,
      whole: whole.value,
      refused: wholeWished || limit.wished ? null : refused
    }
  };

  const stands = mine && mine.phase === 'leaving' ? 'leaving' : phase.value;
  const view: View =
    !mine || !stands
      ? join
        ? 'connecting'
        : 'off'
      : stands === 'on' && asking && unsent > 0
        ? 'leave'
        : stands;

  return {
    /** Until the program has spoken there is nothing true to show. */
    ready: known || join !== null || failed !== null,
    folder,
    view,
    step: join ? STEP[join.step] : STEP.connected,
    failed: join || mine ? null : (failed ?? refusal),
    question,
    answered: answer && question && answer.to === about(question) ? answer.answer : null,
    send,
    failedToAct,
    onAnswer,
    onTurnOn: () => void start(),
    onShow: show,
    /** «Відкрити як папку», pressed outside the window. */
    press,
    onTurnOff: turnOff,
    onWait: () => void leave('sent'),
    onSetAside: () => void leave('aside'),
    onBack: () => void back(),
    onAgain: (file: string) => void send({ action: 'retry', file }),
    onShowFile: (file: string) => void send({ action: 'show', file }),
    onLimit: async (next: SpaceFolderLimit) => {
      limit.make(next);
      if (await send({ action: 'limit', limit: next })) limit.drop();
    },
    onKeepWhole: async (on: boolean) => {
      const from = seq.current;
      setAsked(null);
      whole.make(on);
      if (await send({ action: 'keep-whole', on })) whole.drop();
      else setAsked(from);
    },
    onFreeUp: () => void send({ action: 'free-up' })
  };
}
