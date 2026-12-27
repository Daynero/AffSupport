/**
 * SOTY_SUPPORT_PROVIDER=fake: answers with the first entry of knowledge.ts whose title question
 * shares the most words with what was asked. No network; for the beta and the tests.
 */
import type { ClaudeClient } from '../_shared/claude.ts';
import { KNOWLEDGE } from './knowledge.ts';

const words = (text: string): Set<string> =>
  new Set(text.toLowerCase().match(/[\p{L}\d]{3,}/gu) ?? []);

export function createFakeClient(): ClaudeClient {
  return {
    create(request) {
      const { reply_language: lang, conversation } = JSON.parse(request.user) as {
        reply_language: 'uk' | 'en';
        conversation: { fresh?: boolean; text: string }[];
      };
      const asked = words(
        conversation
          .filter(message => message.fresh)
          .map(message => message.text)
          .join(' ')
      );
      const scored = KNOWLEDGE.map(entry => ({
        entry,
        score: [...words(entry.asks.join(' '))].filter(word => asked.has(word)).length
      })).sort((a, b) => b.score - a.score);
      const best = scored[0] && scored[0].score > 0 ? scored[0].entry : null;
      return Promise.resolve({
        stopReason: 'end_turn',
        text: JSON.stringify(
          best
            ? { topic: 'answer', source_ids: [best.id], reply: best[lang] }
            : { topic: 'unknown', source_ids: [], reply: '' }
        ),
        usage: { input: 1500, output: 200, cacheRead: 15000, cacheWrite: 0 }
      });
    }
  };
}
