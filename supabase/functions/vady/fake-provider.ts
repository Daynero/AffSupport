/**
 * SOTY_VADY_PROVIDER=fake: a deterministic answer built from the packet in the request, no network.
 * It lets the beta, the tests and a machine without a key run the whole tick.
 *
 *   fake        — confident answer, no escalation
 *   fake-low    — confidence low (the strong model is asked next)
 *   fake-down   — every call fails before it reaches a model
 *   fake-refuse — every call is declined
 */
import { ClaudeTransportError, type ClaudeClient, type ClaudeRequest } from '../_shared/claude.ts';
import { countOf, OBJECT } from './plural.ts';

export type FakeMode = 'fake' | 'fake-low' | 'fake-down' | 'fake-refuse';

export function isFakeMode(value: string | undefined): value is FakeMode {
  return (
    value === 'fake' || value === 'fake-low' || value === 'fake-down' || value === 'fake-refuse'
  );
}

export function createFakeClient(mode: FakeMode): ClaudeClient {
  return {
    create(request: ClaudeRequest) {
      if (mode === 'fake-down') return Promise.reject(new ClaudeTransportError(503));
      const usage = { input: 1200, output: 300, cacheRead: 0, cacheWrite: 0 };
      if (mode === 'fake-refuse')
        return Promise.resolve({ stopReason: 'refusal', text: null, usage });
      const json = request.user.slice(request.user.indexOf('{'));
      const packet = JSON.parse(json) as {
        finding: { title_uk: string; open_subjects: number; teams: number; first_seen_at: string };
        scale_phrase?: string;
      };
      const f = packet.finding;
      const strong = request.model === 'claude-sonnet-5-5';
      return Promise.resolve({
        stopReason: 'end_turn',
        text: JSON.stringify({
          owner_line: `${f.title_uk}: ${packet.scale_phrase ?? countOf(f.open_subjects, OBJECT)} (${strong ? 'fake-strong' : 'fake'}).`,
          summary: `Детермінована відповідь: ${f.title_uk}.`,
          impact: { subjects: f.open_subjects, teams: f.teams, since: f.first_seen_at },
          hypothesis: 'Фейкова гіпотеза.',
          code_refs: [],
          confidence: mode === 'fake-low' && !strong ? 'low' : 'high',
          next_steps: ['Перевірити дані.'],
          verify_sql: ['select 1'],
          escalate: false
        }),
        usage
      });
    }
  };
}
