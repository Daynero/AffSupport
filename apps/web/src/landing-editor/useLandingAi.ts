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
  LANDING_PICTURES_PER_ASK,
  replaceEverywhere,
  sourceLanguage,
  type LandingAsk,
  type LandingBlock,
  type LandingEditState,
  type LandingForms,
  type LandingPicturesAsk,
  type LandingTextAnswers
} from '@video-compressor/shared';
import { useOptionalAuth } from '../auth/AuthContext';
import { refreshCredits, useCredits } from '../credits/store';
import { useCellsVisible } from '../credits/useCellsVisible';
import { useI18n } from '../i18n';
import { askPaid, paidFailure, paidJobKey, type PaidAnswer } from '../studio/ai/paidStep';
import { teamErrorCodeOf, teamErrorMessageFor } from '../team/errors';
import { readPicture } from './api';
import { editorAttempt } from './diagnostics';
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
    (action !== 'translate' || (isObject(body.blocks) && isObject(body.forms)));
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

/** One press. `from`: the landing as it was then; `said`: the failures it has told of. */
interface Work {
  stopped: boolean;
  /** No further part is asked; the one on its way is paid for, and is still laid down. */
  halted: boolean;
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
      const code = teamErrorCodeOf(caught) ?? (caught instanceof Error ? caught.message : '');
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

export const namePrice = (state: LandingEditState, key: NameKey, value: string) =>
  asksPrice([landingFormsAsk(state, { [key]: value })]);

/** The paid steps of the editor (097): one at a time, each answer laid down as it comes. */
export function useLandingAi(
  project: ProjectHandle,
  flow: string,
  /** The space the editor is open in: the server refuses an ask without its member. */
  teamId: string,
  /** The first part of a new language is there to be looked at. */
  onLanguage: (language: string) => void,
  /** A sentence for the person: what did not work out. */
  onFailure: (text: string) => void
) {
  const { t } = useI18n();
  const { status } = useCredits();
  // Whose job it is: the server keeps one list of keys for everybody, and the same landing opened
  // by two people would otherwise ask under one.
  const person = useOptionalAuth()?.user?.id ?? null;
  // Without a bought space there is no AI in the editor, no price and no word of чарунки; the
  // server refuses such an ask on its own. Editing by hand and export stay.
  const offered = useCellsVisible();
  const [run, setRun] = useState<AiRun | null>(null);
  const work = useRef<Work | null>(null);
  const live = useRef(true);
  /** Pictures that no browser can draw. */
  const [unread, setUnread] = useState<ReadonlySet<string>>(() => new Set());
  const tell = useRef({ t, onLanguage, onFailure, person });
  tell.current = { t, onLanguage, onFailure, person };
  const { current, change, view } = project;
  const { blocks } = view;

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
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
        const answer = await askPaid(job, freshKey(name));
        return readAnswer(question.action, answer);
      } catch (caught) {
        const details = (caught as { details?: Record<string, unknown> } | null)?.details;
        const { copy, freshKey: spent } = paidFailure(teamErrorCodeOf(caught), details);
        if (spent) renewKey(name);
        const say = tell.current;
        const sentence = copy ? say.t(copy) : teamErrorMessageFor(caught, say.t);
        // Several parts that fail alike are told of once.
        if (live.current && !mine.stopped && !mine.said.has(sentence)) {
          mine.said.add(sentence);
          say.onFailure(sentence);
        }
        throw caught;
      } finally {
        void refreshCredits();
      }
    },
    [teamId]
  );

  /** Closed before anything is awaited: a second press does nothing. */
  const start = useCallback(
    (first: AiRun, job: (mine: Work) => Promise<void>) => {
      if (work.current) return;
      const mine: Work = { stopped: false, halted: false, from: current(), said: new Set() };
      work.current = mine;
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
    work.current = null;
    setRun(null);
    return mine.from;
  }, []);
  const working = useCallback(() => work.current !== null, []);
  /** The person's «Stop»: what is done stays, and nothing is charged beyond it. */
  const halt = useCallback(() => {
    if (!work.current) return;
    work.current.halted = true;
    setRun(before => before && { ...before, stopping: true });
  }, []);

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
        let cut = false;
        const failures = partFailures();
        for (const [index, question] of asks.entries()) {
          // Nobody is there to see the rest, and it is not paid for.
          if (mine.stopped || !live.current) return attempt.canceled();
          if (mine.halted) {
            cut = true;
            break;
          }
          try {
            const { translation } = await ask(question, mine);
            if (mine.stopped) return attempt.canceled();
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
            if (made === 1 && live.current) tell.current.onLanguage(to);
          } catch (caught) {
            failure = caught;
            if (failures.again(caught)) break;
          }
          if (live.current && !mine.stopped)
            setRun({
              action: 'translate',
              subject: to,
              done: index + 1,
              total,
              stopping: mine.halted
            });
        }
        if (mine.stopped) return attempt.canceled();
        if (failure) attempt.failed(failure);
        else if (cut) attempt.canceled();
        else attempt.done(total);
        if (!failure && refused && live.current)
          tell.current.onFailure(tell.current.t('landingEditorPartLeft'));
      });
    },
    [ask, blocks, change, current, flow, start]
  );

  /**
   * Another person or product everywhere, with its case forms in every language there is.
   * `plain`: with nothing to pay with, the name goes in as it is typed. `leaveOut`: the matches
   * that keep the old one. `failed`: the forms could not be made, and nothing was changed.
   */
  const rename = useCallback(
    (
      key: NameKey,
      value: string,
      plain: boolean,
      done: () => void,
      leaveOut?: ReadonlySet<string>,
      failed?: () => void
    ) => {
      const put = (
        state: LandingEditState,
        forms?: Record<string, LandingForms>,
        short?: Record<string, LandingForms>
      ) =>
        replaceEverywhere(
          state,
          view,
          {
            kind: 'entity',
            language: sourceLanguage(state),
            key,
            value,
            ...(forms ? { forms } : {}),
            ...(short ? { short } : {})
          },
          leaveOut
        );
      const question = plain || !offered ? null : landingFormsAsk(current(), { [key]: value });
      if (!question) {
        change(state => put(state));
        done();
        return;
      }
      start({ action: 'forms', subject: key, done: 0, total: 1 }, async mine => {
        const attempt = editorAttempt('forms', flow);
        try {
          const { forms } = await ask(question, mine);
          if (mine.stopped) return attempt.canceled();
          const cases: Record<string, LandingForms> = {};
          const short: Record<string, LandingForms> = {};
          for (const [language, found] of Object.entries(forms)) {
            const name = found[key];
            if (name) cases[language] = name.forms;
            if (key === 'person' && found.person) short[language] = found.person.short;
          }
          change(state => put(state, cases, short));
          attempt.done();
          if (!live.current) return;
          done();
          // Paid for, but a language came back without the cases of this name: said, not hidden.
          if (question.languages.some(language => !cases[language]))
            tell.current.onFailure(tell.current.t('landingEditorNoCases'));
        } catch (caught) {
          if (mine.stopped) return attempt.canceled();
          attempt.failed(caught);
          if (live.current) failed?.();
        }
      });
    },
    [ask, change, current, flow, start, view, offered]
  );

  const left = useMemo(
    () => picturesLeft(view.media, project.state, unread),
    [view.media, project.state, unread]
  );
  /** Looks for words drawn on the landing's own pictures. */
  const lookAtPictures = useCallback(() => {
    const total = left.length;
    if (!total) return;
    start({ action: 'pictures', subject: null, done: 0, total }, async mine => {
      const attempt = editorAttempt('pictures', flow);
      const group = `pictures:${crypto.randomUUID()}`;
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
          if (!gone()) tell.current.onFailure(tell.current.t(failureKey(caught, 'aiUnavailable')));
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
            const { pictures } = await ask({ action: 'pictures', images }, mine);
            if (mine.stopped) return attempt.canceled();
            failures.worked();
            const found: Record<string, boolean> = {};
            for (const same of left) {
              const words = pictures[same[0]!];
              if (typeof words === 'boolean') for (const id of same) found[id] = words;
            }
            change(state => applyPictures(state, found), group);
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
  }, [ask, change, flow, left, start, view.id]);

  /** How many чарунки a price is short of; 0 when there are enough or it cannot be told. */
  const missing = (price: number | null) =>
    price !== null && status ? Math.max(0, price - status.available) : 0;

  return {
    offered,
    run,
    working,
    stop,
    halt,
    missing,
    analyze,
    translate,
    rename,
    lookAtPictures,
    /** null when every picture has been looked at. */
    picturesPrice: landingPicturesPrice(left.length) || null
  };
}
export type LandingAi = ReturnType<typeof useLandingAi>;
