import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AI_CREDIT_REFUSALS,
  applyAnalysis,
  applyPictures,
  applyTranslation,
  isLandingLanguage,
  landingAnalyzeAsk,
  landingAskPrice,
  landingFormsAsk,
  landingPicturesPrice,
  landingTranslateAsks,
  landingTypedForms,
  LANDING_PICTURES_PER_ASK,
  readPictureWords,
  replaceEntity,
  replaceEverywhere,
  type LandingAsk,
  type LandingBlock,
  type LandingEditState,
  type LandingForms,
  type LandingPicturesAsk,
  type LandingTextAnswers,
  type LandingTranslateAsk
} from '@video-compressor/shared';
import { useOptionalAuth } from '../auth/AuthContext';
import { refreshCredits, useCredits } from '../credits/store';
import { useCellsVisible } from '../credits/useCellsVisible';
import {
  askPaid,
  paidFailure,
  paidJobKey,
  type PaidAnswer,
  type PaidJob
} from '../studio/ai/paidStep';
import { teamErrorCodeOf, teamErrorMessageFor } from '../team/errors';
import { readPicture } from './api';
import { editorAttempt } from './diagnostics';
import { useWords } from './language';
import { failureKey } from './messages';
import { pictureJpeg, picturesLeft } from './pictures';
import type { ProjectHandle } from './useProject';

export type NameKey = 'person' | 'product';

export interface AiRun {
  action: LandingAsk['action'];
  /** The language being made, or the name being replaced. */
  subject: string | null;
  done: number;
  total: number;
  /** «Stop» was pressed: the part already asked is the last. */
  stopping?: boolean;
}

/** What did not work out, said where it was pressed until the next press. */
export interface AiFailure {
  action: LandingAsk['action'];
  subject: string | null;
  text: string;
}

/**
 * How long an answer is waited for. The model takes seconds; a request that was lost on its way
 * never ends by itself. The longest answer to a part of a translation (20 000 tokens at the 230 a
 * second that were measured) is a minute and a half, and one ask before it may have been lost.
 */
const PATIENCE_MS: Record<LandingAsk['action'], number> = {
  forms: 45_000,
  analyze: 60_000,
  pictures: 60_000,
  translate: 180_000
};
/** Parts of a translation asked at once: the whole takes about as long as its longest part. */
const TOGETHER = 6;
/** The server is still at the same question: asked again this often, and not paid for again. */
const ASK_AGAIN_MS = 3_000;
/** An ask this long without a word is made again beside itself; an answer has taken up to 35 s. */
const SILENCE_MS = 40_000;
/** The waits after each ask that failed before the question was read; then it is given up. */
const UNHEARD_AGAIN_MS = [2_000, 5_000, 10_000] as const;
/**
 * No word from the function itself: no connection, or a server that could not start it. A reply
 * that is not the function's own reads as INVALID_RESPONSE.
 */
const UNHEARD = new Set<string>([
  'TEAM_TRANSPORT_UNAVAILABLE',
  'BACKEND_UNREACHABLE',
  'DRIVE_UNAVAILABLE',
  'INVALID_RESPONSE'
]);

/** Of the question itself, so of every ask of it; another refusal is of the one ask alone. */
const OF_THE_QUESTION = new Set<string>([...AI_CREDIT_REFUSALS, 'KEY_REUSED']);
const NO_CONNECTION = new Set<string>(['TEAM_TRANSPORT_UNAVAILABLE', 'BACKEND_UNREACHABLE']);

/** Another part would fail the same way: no money, no session, no connection. */
const STOPS = new Set<string>([...AI_CREDIT_REFUSALS, 'AUTH_REQUIRED', 'BACKEND_UNREACHABLE']);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function readAnswer<Action extends LandingAsk['action']>(
  action: Action,
  answer: PaidAnswer
): LandingTextAnswers[Action] {
  const body =
    action === 'analyze'
      ? answer.analysis
      : action === 'translate'
        ? answer.translation
        : action === 'pictures'
          ? answer.pictures
          : answer.forms;
  const whole =
    isObject(body) &&
    (action !== 'analyze' || isLandingLanguage(body.language)) &&
    (action !== 'translate' || (isObject(body.blocks) && isObject(body.forms))) &&
    // What does not read as words would be written into the landing and spoil its every save.
    (action !== 'pictures' ||
      Object.values(body).every(words => words === null || readPictureWords(words) !== null));
  if (!whole) throw new Error('INVALID_RESPONSE');
  return answer as unknown as LandingTextAnswers[Action];
}

/** A fresh key for a question whose old one the server has spent; it outlives a reload. */
const FRESH = 'soty.landing-text.key.';
const fresh = new Map<string, string>();
function freshKey(job: string): string | undefined {
  try {
    return sessionStorage.getItem(FRESH + job) ?? fresh.get(job);
  } catch {
    return fresh.get(job);
  }
}
function renewKey(job: string): void {
  const key = crypto.randomUUID();
  fresh.set(job, key);
  try {
    sessionStorage.setItem(FRESH + job, key);
  } catch {
    /* Kept for this visit alone. */
  }
}

const codeOf = (caught: unknown) =>
  teamErrorCodeOf(caught) ?? (caught instanceof Error ? caught.message : '');

/**
 * The answer within its time. The same key asks all along: the server charges it once however
 * often it is asked, and gives a finished answer again. So a question that nobody seems to have
 * heard is asked once more, by itself: after a failure on the way, or beside one that is silent.
 * Late is a failure like any other: said, and free to repeat.
 */
function askInTime(
  job: PaidJob,
  salt: string | undefined,
  {
    action,
    halted,
    stopped
  }: { action: LandingAsk['action']; halted: () => boolean; stopped: AbortSignal }
): Promise<PaidAnswer> {
  const waiting = new AbortController();
  const patience = PATIENCE_MS[action];
  // Pictures are megabytes on their way: a second ask beside them would only slow both down.
  const silence = action === 'pictures' ? patience : Math.min(SILENCE_MS, patience / 3);
  return new Promise<PaidAnswer>((resolve, reject) => {
    let next: ReturnType<typeof setTimeout> | undefined;
    let onTheWay = 0;
    let unheard = 0;
    /** The server has said that it is at this question. */
    let heard = false;
    // Stopped before the first ask was sent, there is nothing to wait for and nothing to tell.
    let giveUp = () => end(reject)(new Error('CANCELED'));
    /** What one ask was refused with while another was on its way. */
    let refusal: unknown = null;
    const askIn = (ms: number) => {
      clearTimeout(next);
      next = setTimeout(askNow, ms);
    };
    const askNow = () => {
      // Stopped, a question that the server may never have heard is not asked, nor paid for, anew.
      if (halted() && !heard) return onTheWay ? undefined : giveUp();
      onTheWay += 1;
      askIn(silence);
      askPaid(job, salt, waiting.signal).then(end(resolve), (caught: unknown) => {
        if (waiting.signal.aborted) return;
        onTheWay -= 1;
        const code = codeOf(caught);
        // Another ask of the same question is being answered: its answer, or the next ask, has it.
        if (code === 'IDEMPOTENCY_CONFLICT') {
          heard = true;
          if (!onTheWay) askIn(ASK_AGAIN_MS);
        } else if (!UNHEARD.has(code)) {
          const { refunded } = (caught as { details?: Record<string, unknown> }).details ?? {};
          // The one before it may still be answered: a refusal of this ask is not the last word.
          if (!onTheWay || refunded === true || OF_THE_QUESTION.has(code)) end(reject)(caught);
          refusal = caught;
        } else {
          giveUp = () => end(reject)(Object.assign(caught as object, { unheard: true }));
          if (!halted() && unheard < UNHEARD_AGAIN_MS.length) askIn(UNHEARD_AGAIN_MS[unheard++]!);
          else if (!onTheWay) giveUp();
        }
      });
    };
    const late = setTimeout(
      () => end(reject)(refusal ?? Object.assign(new Error('MODEL_UNAVAILABLE'), { late: true })),
      patience
    );
    const stop = () => end(reject)(new Error('CANCELED'));
    /** Whatever comes first ends the waiting of all the others. */
    function end<Value>(settle: (value: Value) => void) {
      return (value: Value) => {
        clearTimeout(next);
        clearTimeout(late);
        stopped.removeEventListener('abort', stop);
        settle(value);
        waiting.abort();
      };
    }
    if (stopped.aborted) return stop();
    stopped.addEventListener('abort', stop, { once: true });
    askNow();
  });
}

/** One press. `from`: the landing as it was then; `said`: the failures it has told of. */
interface Work {
  action: LandingAsk['action'];
  subject: string | null;
  stopped: boolean;
  /** Ends the waiting for the answer on its way. */
  waiting: AbortController;
  /** No further part is asked; those on their way are paid for, and are still laid down. */
  halted: boolean;
  /** The parts of a translation not asked yet. */
  unasked: LandingTranslateAsk[];
  from: LandingEditState;
  said: Set<string>;
}

/**
 * The parts of one press, one after another: the same refusal twice in a row would only come
 * again. A spent key is not counted: each part gets a new one, and the next press goes on.
 */
function partFailures(): { worked: () => void; again: (caught: unknown) => boolean } {
  let last: string | null = null;
  return {
    worked: () => {
      last = null;
    },
    again: caught => {
      const code = codeOf(caught);
      if (STOPS.has(code)) return true;
      if (code === 'KEY_REUSED') return false;
      const twice = code === last;
      last = code;
      return twice;
    }
  };
}

/** The price of everything still to be asked; null when there is nothing to ask. */
export function asksPrice(asks: readonly (LandingAsk | null)[]): number | null {
  let sum = 0;
  for (const ask of asks) sum += (ask && landingAskPrice(ask)) ?? 0;
  return sum || null;
}

export const analyzePrice = (blocks: readonly LandingBlock[]) =>
  asksPrice([landingAnalyzeAsk(blocks)]);

/** What is left to translate into `to`: everything, or the parts that did not work out. */
export const translatePrice = (
  state: LandingEditState,
  blocks: readonly LandingBlock[],
  to: string
) => asksPrice(landingTranslateAsks(state, blocks, to));

/** The forms the name still lacks, for the whole landing; null when it stands as it should. */
export const formsPrice = (
  state: LandingEditState,
  blocks: readonly LandingBlock[],
  key: NameKey
) => asksPrice([landingFormsAsk(state, blocks, key)]);

/** The same for a name not put in yet. `typedIn`: the language it is typed over. */
export const namePrice = (
  state: LandingEditState,
  blocks: readonly LandingBlock[],
  key: NameKey,
  value: string,
  typedIn: string
) => formsPrice(replaceEntity(state, key, value, landingTypedForms(typedIn, value)), blocks, key);

/** The answer over the name it was asked about. What came without cases stands as it is typed. */
function withForms(
  state: LandingEditState,
  key: NameKey,
  { value, languages }: { value: string; languages: readonly string[] },
  answer: LandingTextAnswers['forms']['forms']
): LandingEditState {
  const entity = state.entities[key];
  const lacking = languages.filter(language => !entity.forms[language]);
  if (entity.value !== value || !lacking.length) return state;
  const forms: Record<string, LandingForms> = { ...entity.forms };
  const short: Record<string, LandingForms> =
    key === 'person' ? { ...state.entities.person.short } : {};
  for (const language of lacking) {
    const found = answer[language];
    forms[language] = found?.[key]?.forms ?? { n: value };
    if (key === 'person' && found?.person) short[language] = found.person.short;
  }
  return replaceEntity(state, key, value, forms, short);
}

/** The paid steps of the editor (097): one at a time, each answer laid down as it comes. */
export function useLandingAi(
  project: ProjectHandle,
  flow: string,
  /** The space the editor is open in: the server refuses an ask without its member. */
  teamId: string,
  /** The first part of a new language is there to be looked at. */
  onLanguage: (language: string) => void,
  /** A sentence for the person: what did not work out. */
  onFailure: (text: string, again?: () => void, language?: string) => void
) {
  const { t, languageName } = useWords();
  const { status } = useCredits();
  // Whose job it is: the server keeps one list of keys for everybody, and the same landing opened
  // by two people would otherwise ask under one.
  const person = useOptionalAuth()?.user?.id ?? null;
  // Without a bought space there is no AI in the editor, no price and no word of чарунки; the
  // server refuses such an ask on its own. Editing by hand and export stay.
  const offered = useCellsVisible();
  const [run, setRun] = useState<AiRun | null>(null);
  const [failed, setFailed] = useState<AiFailure | null>(null);
  const work = useRef<Work | null>(null);
  const live = useRef(true);
  /** Pictures that no browser can draw. */
  const [unread, setUnread] = useState<ReadonlySet<string>>(() => new Set());
  const tell = useRef({
    t,
    languageName,
    onLanguage,
    onFailure,
    person,
    translate: (_to: string) => {}
  });
  Object.assign(tell.current, { t, languageName, onLanguage, onFailure, person });
  const { current, change, learn, view } = project;
  const { blocks } = view;
  const frozen = useRef(false);
  frozen.current = project.status === 'conflict';

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  /** Beside the button that was pressed; a translation, whose menu is closed, says it at its end. */
  const tellFailure = useCallback(({ action, subject }: Work, text: string) => {
    if (action !== 'translate') setFailed({ action, subject, text });
  }, []);

  const ask = useCallback(
    async <Action extends LandingAsk['action']>(
      question: LandingAsk & { action: Action },
      mine: Work
    ) => {
      const price = landingAskPrice(question);
      if (price === null) throw new Error('INVALID_INPUT');
      const about = ['landing-editor', tell.current.person];
      // The space is beside the key: the same question from another space is not paid again.
      const job = {
        fn: 'landing-text',
        price,
        body: { ...question },
        about,
        beside: { teamId }
      };
      const name = await paidJobKey(job);
      try {
        const inTime = () =>
          askInTime(job, freshKey(name), {
            action: question.action,
            halted: () => mine.halted,
            stopped: mine.waiting.signal
          });
        const answer = await inTime().catch(caught => {
          // The key of a question that failed out of sight, its money back: the same press goes on
          // under a new one.
          if (codeOf(caught) !== 'KEY_REUSED' || mine.stopped || mine.halted) throw caught;
          renewKey(name);
          return inTime();
        });
        return readAnswer(question.action, answer);
      } catch (caught) {
        const details = (caught as { details?: Record<string, unknown> } | null)?.details;
        const { copy, freshKey: spent } = paidFailure(teamErrorCodeOf(caught), details);
        if (spent) renewKey(name);
        const say = tell.current;
        const { late = false, unheard = false } = (caught ?? {}) as {
          late?: boolean;
          unheard?: boolean;
        };
        // A function that did not start is no «unexpected answer» and no storage to a person.
        const silent = late || (unheard && !NO_CONNECTION.has(codeOf(caught)));
        const sentence = silent
          ? say.t('landingEditorAiLate')
          : copy
            ? say.t(copy)
            : teamErrorMessageFor(caught, say.t);
        // Several parts that fail alike are told of once.
        if (
          live.current &&
          !mine.stopped &&
          codeOf(caught) !== 'CANCELED' &&
          !mine.said.has(sentence)
        ) {
          mine.said.add(sentence);
          tellFailure(mine, sentence);
        }
        throw caught;
      } finally {
        void refreshCredits();
      }
    },
    [teamId, tellFailure]
  );

  /** Closed before anything is awaited: a second press does nothing. */
  const start = useCallback(
    (first: AiRun, job: (mine: Work) => Promise<void>) => {
      // Another tab has the landing now: nothing paid for here could be kept.
      if (work.current || frozen.current) return;
      const mine: Work = {
        action: first.action,
        subject: first.subject,
        stopped: false,
        waiting: new AbortController(),
        halted: false,
        unasked: [],
        from: current(),
        said: new Set()
      };
      work.current = mine;
      setFailed(null);
      setRun(first);
      void job(mine).finally(() => {
        if (work.current !== mine) return;
        work.current = null;
        if (live.current) setRun(null);
      });
    },
    [current]
  );

  /**
   * Nothing more is asked, and the answer on its way is not laid down: the same question is
   * answered again for free. Gives the landing as it was when the work began.
   */
  const stop = useCallback((): LandingEditState | null => {
    const mine = work.current;
    if (!mine) return null;
    mine.stopped = true;
    mine.waiting.abort();
    work.current = null;
    setRun(null);
    return mine.from;
  }, []);
  const working = useCallback(() => work.current !== null, []);
  /** Undo and Redo: what is read off the pictures goes into every step, so it is not in the way. */
  const stopForStep = useCallback(
    () => (work.current?.action === 'pictures' ? null : stop()),
    [stop]
  );
  /** The person's «Stop»: what is done stays, and nothing is charged beyond it. */
  const halt = useCallback(() => {
    if (!work.current) return;
    // Nothing is left to be spared: the waiting ends, and the same answers come again for free.
    if (!work.current.unasked.length) return void stop();
    work.current.unasked.length = 0;
    work.current.halted = true;
    setRun(before => before && { ...before, stopping: true });
  }, [stop]);

  const analyze = useCallback(() => {
    const question = landingAnalyzeAsk(blocks);
    if (!question) return;
    start({ action: 'analyze', subject: null, done: 0, total: 1 }, async mine => {
      const attempt = editorAttempt('analyze', flow);
      try {
        const { analysis } = await ask(question, mine);
        if (mine.stopped) return attempt.canceled();
        change(state => applyAnalysis(state, blocks, analysis));
        attempt.done();
      } catch (caught) {
        if (mine.stopped) attempt.canceled();
        else attempt.failed(caught);
      }
    });
  }, [ask, blocks, change, flow, start]);

  const translate = useCallback(
    (to: string) => {
      const asks = landingTranslateAsks(current(), blocks, to);
      if (!asks.length) return;
      const total = asks.length;
      start({ action: 'translate', subject: to, done: 0, total }, async mine => {
        const attempt = editorAttempt('translate', flow);
        // All the parts of one press are one step of Undo.
        const group = `translate:${crypto.randomUUID()}`;
        let made = 0;
        let refused = 0;
        let failure: unknown = null;
        const failures = partFailures();
        const part = async (question: LandingTranslateAsk) => {
          try {
            const { translation } = await ask(question, mine);
            if (mine.stopped) return;
            failures.worked();
            // A line the server threw away as broken is not translated either.
            refused += question.blocks.filter(({ id }) => !(id in translation.blocks)).length;
            change(state => {
              const { person, product } = state.entities;
              const { forms } = translation;
              // A name changed while the answer was on its way: its forms are of the old one.
              const fresh = {
                ...(forms.person && person.value === question.names.person
                  ? { person: forms.person }
                  : {}),
                ...(forms.product && product.value === question.names.product
                  ? { product: forms.product }
                  : {})
              };
              const next = applyTranslation(state, blocks, {
                ...translation,
                language: to,
                forms: fresh
              });
              refused += next.rejected.length;
              return next.state;
            }, group);
            made += 1;
            // Only what is translated is counted: a part that failed is not.
            if (live.current)
              setRun({
                action: 'translate',
                subject: to,
                done: made,
                total,
                stopping: mine.halted
              });
            if (made === 1 && live.current) tell.current.onLanguage(to);
          } catch (caught) {
            if (codeOf(caught) === 'CANCELED') return;
            failure ??= caught;
            // Those already asked come to their end; no other is begun.
            if (failures.again(caught)) mine.unasked.length = 0;
          }
        };
        mine.unasked.push(...asks);
        // Nobody is there to see the rest once the editor is closed, and it is not paid for.
        const line = async () => {
          while (!mine.stopped && live.current) {
            const next = mine.unasked.shift();
            if (!next) return;
            await part(next);
          }
        };
        await Promise.all(Array.from({ length: Math.min(TOGETHER, total) }, line));
        if (mine.stopped) return attempt.canceled();
        if (failure) attempt.failed(failure);
        else if (made < total) attempt.canceled();
        else attempt.done(total);
        if (!live.current) return;
        const [text] = mine.said;
        if (text) {
          const tellOf = (reason: string) => {
            const { t: say, languageName: named, onFailure: told } = tell.current;
            const language = named(to);
            told(say('landingEditorTranslateFailed', { language, reason }), again, to);
          };
          // Work goes one at a time: pressed during another, it says so and stays to be pressed.
          const again = () =>
            work.current
              ? tellOf(tell.current.t('landingEditorAiBusy'))
              : tell.current.translate(to);
          tellOf(text);
        } else if (refused) tell.current.onFailure(tell.current.t('landingEditorPartLeft'));
      });
    },
    [ask, blocks, change, current, flow, start]
  );
  tell.current.translate = translate;

  /** Asks for the forms a name lacks. They belong to the step that put it in: none of their own. */
  const makeForms = useCallback(
    async (key: NameKey, mine: Work) => {
      const question = landingFormsAsk(current(), blocks, key);
      if (!question) return;
      const { value } = current().entities[key];
      const attempt = editorAttempt('forms', flow);
      try {
        const { forms } = await ask(question, mine);
        if (mine.stopped) return attempt.canceled();
        learn(state => withForms(state, key, { value, languages: question.languages }, forms));
        attempt.done();
        // Paid for, but a language came back without the cases of this name: said, not hidden.
        if (live.current && question.languages.some(language => !forms[language]?.[key]))
          tell.current.onFailure(tell.current.t('landingEditorNoCases'));
      } catch (caught) {
        if (mine.stopped) attempt.canceled();
        else attempt.failed(caught);
      }
    },
    [ask, blocks, current, flow, learn]
  );
  const addForms = useCallback(
    (key: NameKey) => {
      if (landingFormsAsk(current(), blocks, key))
        start({ action: 'forms', subject: key, done: 0, total: 1 }, mine => makeForms(key, mine));
    },
    [blocks, current, makeForms, start]
  );

  /**
   * Another person or product everywhere, at once; the forms it lacks come after it. `typedIn`:
   * the language it is typed over. `plain`: nothing is asked, as no price was named or there is not enough.
   * `leaveOut`: the matches that keep the old one.
   */
  const rename = useCallback(
    (
      key: NameKey,
      value: string,
      {
        typedIn,
        plain,
        leaveOut
      }: { typedIn: string; plain: boolean; leaveOut: ReadonlySet<string> }
    ) => {
      const forms = landingTypedForms(typedIn, value);
      const put = (state: LandingEditState) =>
        replaceEverywhere(
          state,
          view,
          { kind: 'entity', language: typedIn, key, value, forms },
          leaveOut
        );
      const asked = offered && !plain && landingFormsAsk(put(current()), blocks, key) !== null;
      // Other work goes on: the name goes in now, and its forms are offered once that has ended.
      if (!asked || work.current) {
        setFailed(null);
        change(put);
        return;
      }
      // Put in once the work has begun: Undo then stops the work and takes the name back.
      start({ action: 'forms', subject: key, done: 0, total: 1 }, mine => {
        change(put);
        return makeForms(key, mine);
      });
    },
    [blocks, change, current, makeForms, offered, start, view]
  );

  const left = useMemo(
    () => picturesLeft(view.media, project.state, unread),
    [view.media, project.state, unread]
  );
  /** Reads the words drawn on the landing's own pictures. */
  const lookAtPictures = useCallback(() => {
    const total = left.length;
    if (!total) return;
    start({ action: 'pictures', subject: null, done: 0, total }, async mine => {
      const attempt = editorAttempt('pictures', flow);
      const broken: string[] = [];
      let images: LandingPicturesAsk['images'] = [];
      let failure: unknown = null;
      const failures = partFailures();
      const gone = () => mine.stopped || !live.current;
      for (const [index, ids] of left.entries()) {
        if (gone()) return attempt.canceled();
        let blob: Blob | null;
        try {
          blob = await readPicture(view.id, ids[0]!);
        } catch (caught) {
          failure = caught;
          if (!gone()) tellFailure(mine, tell.current.t(failureKey(caught, 'aiUnavailable')));
          break;
        }
        const jpeg = blob && (await pictureJpeg(blob));
        if (jpeg) images.push({ id: ids[0]!, jpeg });
        else broken.push(...ids);
        // Full parts only, but for the last: their prices add up to the one on the button.
        if (images.length < LANDING_PICTURES_PER_ASK && index < total - 1) continue;
        if (gone()) return attempt.canceled();
        if (images.length) {
          try {
            const { pictures } = await ask({ action: 'pictures', words: true, images }, mine);
            if (mine.stopped) return attempt.canceled();
            failures.worked();
            const found: LandingTextAnswers['pictures']['pictures'] = {};
            for (const same of left) {
              const words = pictures[same[0]!];
              if (words !== undefined) for (const id of same) found[id] = words;
            }
            // No step of Undo: what was paid for is not to be asked again.
            learn(state => applyPictures(state, found));
          } catch (caught) {
            failure = caught;
            if (failures.again(caught)) break;
          }
          images = [];
        }
        if (live.current && !mine.stopped)
          setRun({ action: 'pictures', subject: null, done: index + 1, total });
      }
      if (live.current && broken.length) setUnread(before => new Set([...before, ...broken]));
      if (mine.stopped) attempt.canceled();
      else if (failure) attempt.failed(failure);
      else attempt.done(total);
    });
  }, [ask, flow, learn, left, start, tellFailure, view.id]);

  /** How many чарунки a price is short of; 0 when there are enough or it cannot be told. */
  const missing = (price: number | null) =>
    price !== null && status ? Math.max(0, price - status.available) : 0;

  return {
    offered,
    run,
    failed,
    working,
    stop,
    stopForStep,
    /** There is work that Undo would take back. */
    stopsForStep: run !== null && run.action !== 'pictures',
    halt,
    missing,
    analyze,
    translate,
    rename,
    addForms,
    lookAtPictures,
    /** null when every picture has been looked at. */
    picturesPrice: landingPicturesPrice(left.length) || null
  };
}
export type LandingAi = ReturnType<typeof useLandingAi>;
