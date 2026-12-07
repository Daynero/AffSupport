// @deno-types="../../../packages/shared/dist/team/transport.d.ts"
import {
  TEAM_ERROR_CODES,
  type TeamErrorCode
} from '../../../packages/shared/dist/team/transport.js';
import { isRecord } from './validation.ts';
import { TeamFunctionError } from './errors.ts';
import type { ServiceRpcClient } from './credentials.ts';

export type CatalogVideoR2Rpc = ServiceRpcClient;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export function videoR2Id(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw new TeamFunctionError('INVALID_INPUT');
  return value;
}
export function videoR2Object(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new TeamFunctionError('INVALID_RESPONSE');
  return value;
}
export function videoR2String(value: unknown, max = 255): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > max)
    throw new TeamFunctionError('INVALID_RESPONSE');
  return value;
}
export function videoR2Integer(value: unknown, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > max)
    throw new TeamFunctionError('INVALID_RESPONSE');
  return value;
}

function knownCode(value: string): value is TeamErrorCode {
  return TEAM_ERROR_CODES.some(code => code === value);
}

/** Database errors carry a closed code in their message; anything else is the provider being unavailable. */
export async function videoR2Rpc(
  client: CatalogVideoR2Rpc,
  name: string,
  parameters: Record<string, unknown>
): Promise<unknown> {
  const { data, error } = await client.rpc(name, parameters);
  if (error) {
    const code = error.message?.match(/[A-Z][A-Z0-9_]+/gu)?.find(knownCode);
    throw new TeamFunctionError(code ?? 'VIDEO_R2_PROVIDER_UNAVAILABLE', {
      retryable:
        !code ||
        [
          'VIDEO_R2_PROVIDER_UNAVAILABLE',
          'VIDEO_R2_PROVIDER_RATE_LIMITED',
          'LEASE_MISMATCH'
        ].includes(code)
    });
  }
  return data;
}

/**
 * Admission is shared by every request handled by this Deno isolate. perf/catalog-big: `slots`
 * requests may hold it at once (one before), their part buffers bounded by the isolate's shared
 * byte budget (`createByteBudget`).
 */
export function createCatalogVideoR2Permit(slots = 1) {
  let held = 0;
  return {
    acquire(): (() => void) | null {
      if (held >= slots) return null;
      held += 1;
      let released = false;
      return () => {
        if (!released) {
          released = true;
          held -= 1;
        }
      };
    }
  };
}

/**
 * Bytes of part buffers one isolate holds at once, shared by the copies it runs side by side. A
 * holder asks for its part's size; a part as large as the whole budget waits until it is alone.
 */
export function createByteBudget(total: number) {
  let used = 0;
  const waiting: Array<{ bytes: number; go: () => void }> = [];
  const wake = () => {
    while (waiting.length > 0 && (used === 0 || used + waiting[0]!.bytes <= total)) {
      const next = waiting.shift()!;
      used += next.bytes;
      next.go();
    }
  };
  return {
    async run<T>(bytes: number, work: () => Promise<T>): Promise<T> {
      const weight = Math.max(1, Math.min(bytes, total));
      await new Promise<void>(go => {
        waiting.push({ bytes: weight, go });
        wake();
      });
      try {
        return await work();
      } finally {
        used -= weight;
        wake();
      }
    },
    get used() {
      return used;
    }
  };
}
