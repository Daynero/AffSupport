import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AI_CREDIT_REFUSALS,
  applyAnalysis,
  applyTranslation,
  isLandingLanguage,
  landingAnalyzeAsk,
  landingAskPrice,
  landingFormsAsk,
  landingTranslateAsks,
  replaceEntity,
  type LandingAsk,
  type LandingBlock,
  type LandingEditState,
  type LandingForms,
  type LandingTextAnswers
} from '@video-compressor/shared';
import { refreshCredits, useCredits } from '../credits/store';
import { useI18n } from '../i18n';
import { askPaid, paidFailure, type PaidAnswer } from '../studio/ai/paidStep';
import { teamErrorCodeOf, teamErrorMessageFor } from '../team/errors';
import { editorAttempt } from './diagnostics';
import type { ProjectHandle } from './useProject';

export type NameKey = 'person' | 'product';

export interface AiRun {
  action: 'analyze' | 'translate' | 'forms';
  /** The language being made, or the name being replaced. */
  subject: string | null;
  done: number;
  total: number;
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
        : answer.forms;
  const whole =
    isObject(body) &&
    (action !== 'analyze' || isLandingLanguage(body.language)) &&
    (action !== 'translate' || (isObject(body.blocks) && isObject(body.forms)));
  if (!whole) throw new Error('INVALID_RESPONSE');
  return answer as unknown as LandingTextAnswers[Action];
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
  /** The first part of a new language is there to be looked at. */
  onLanguage: (language: string) => void,
  /** A sentence for the person: what did not work out. */
  onFailure: (text: string) => void
) {
  const { t } = useI18n();
  const { status } = useCredits();
  const [run, setRun] = useState<AiRun | null>(null);
  const busy = useRef(false);
  const live = useRef(true);
  /** A fresh key for a question whose old key the server has spent. */
  const salts = useRef(new Map<string, string>());
  const tell = useRef({ t, onLanguage, onFailure });
  tell.current = { t, onLanguage, onFailure };
  const { current, change, view } = project;
  const { blocks } = view;

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const ask = useCallback(
    async <Action extends LandingAsk['action']>(question: LandingAsk & { action: Action }) => {
      const price = landingAskPrice(question);
      if (price === null) throw new Error('INVALID_INPUT');
      const key = JSON.stringify(question);
      try {
        const answer = await askPaid(
          { fn: 'landing-text', price, body: { ...question }, about: 'landing-editor' },
          salts.current.get(key)
        );
        return readAnswer(question.action, answer);
      } catch (caught) {
        const details = (caught as { details?: Record<string, unknown> } | null)?.details;
        const { copy, freshKey } = paidFailure(teamErrorCodeOf(caught), details);
        if (freshKey) salts.current.set(key, crypto.randomUUID());
        const say = tell.current;
        if (live.current) say.onFailure(copy ? say.t(copy) : teamErrorMessageFor(caught, say.t));
        throw caught;
      } finally {
        void refreshCredits();
      }
    },
    []
  );

  /** Closed before anything is awaited: a second press does nothing. */
  const start = useCallback((first: AiRun, work: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setRun(first);
    void work().finally(() => {
      busy.current = false;
      if (live.current) setRun(null);
    });
  }, []);

  const analyze = useCallback(() => {
    const question = landingAnalyzeAsk(blocks);
    if (!question) return;
    start({ action: 'analyze', subject: null, done: 0, total: 1 }, async () => {
      const attempt = editorAttempt('analyze', flow);
      try {
        const { analysis } = await ask(question);
        change(state => applyAnalysis(state, blocks, analysis));
        attempt.done();
      } catch (caught) {
        attempt.failed(caught);
      }
    });
  }, [ask, blocks, change, flow, start]);

  const translate = useCallback(
    (to: string) => {
      const asks = landingTranslateAsks(current(), blocks, to);
      if (!asks.length) return;
      const total = asks.length;
      start({ action: 'translate', subject: to, done: 0, total }, async () => {
        const attempt = editorAttempt('translate', flow);
        // All the parts of one press are one step of Undo.
        const group = `translate:${crypto.randomUUID()}`;
        let made = 0;
        let refused = 0;
        let failure: unknown = null;
        for (const [index, question] of asks.entries()) {
          try {
            const { translation } = await ask(question);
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
            if (!live.current || STOPS.has(teamErrorCodeOf(caught) ?? '')) break;
          }
          if (live.current) setRun({ action: 'translate', subject: to, done: index + 1, total });
        }
        if (failure) attempt.failed(failure);
        else attempt.done(total);
        if (!failure && refused && live.current)
          tell.current.onFailure(tell.current.t('landingEditorPartLeft'));
      });
    },
    [ask, blocks, change, current, flow, start]
  );

  /**
   * Another person or product everywhere, with its case forms in every language there is.
   * `plain`: with nothing to pay with, the name goes in as it is typed.
   */
  const rename = useCallback(
    (key: NameKey, value: string, plain: boolean, done: () => void) => {
      const question = plain ? null : landingFormsAsk(current(), { [key]: value });
      if (!question) {
        change(state => replaceEntity(state, key, value));
        done();
        return;
      }
      start({ action: 'forms', subject: key, done: 0, total: 1 }, async () => {
        const attempt = editorAttempt('forms', flow);
        try {
          const { forms } = await ask(question);
          const cases: Record<string, LandingForms> = {};
          const short: Record<string, LandingForms> = {};
          for (const [language, found] of Object.entries(forms)) {
            const name = found[key];
            if (name) cases[language] = name.forms;
            if (key === 'person' && found.person) short[language] = found.person.short;
          }
          change(state => replaceEntity(state, key, value, cases, short));
          attempt.done();
          if (live.current) done();
        } catch (caught) {
          attempt.failed(caught);
        }
      });
    },
    [ask, change, current, flow, start]
  );

  /** How many чарунки a price is short of; 0 when there are enough or it cannot be told. */
  const missing = (price: number | null) =>
    price !== null && status ? Math.max(0, price - status.available) : 0;

  return { run, missing, analyze, translate, rename };
}
export type LandingAi = ReturnType<typeof useLandingAi>;
