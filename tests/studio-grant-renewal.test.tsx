import { describe, expect, it } from 'vitest';
import {
  GRANT_RENEW_MARGIN_MS,
  GRANT_RENEW_RETRY_MS,
  grantOf,
  renewDelay,
  withGrant
} from '../apps/web/src/inserts/grant';

/*
 * Renewal itself lives in studio/media/library.ts (tests/studio-media.test.ts: renew, refused
 * grant) and studio/preview/player.ts (tests/montage-player.test.ts: src kept on renewal).
 * What is left here is the address arithmetic of inserts/grant.ts.
 *
 * A montage left open past the ten minutes of a read grant (owner, 2026-12-15, after trips to
 * «Налаштування» and back): the preview went black and the thumbnails stayed empty, because
 * every address read at the opening carried a grant that had run out, and nothing renewed it.
 */

const URL_A = 'http://127.0.0.1:54321/functions/v1/space-storage/files/t/space/o/abc?g=OLD&dl=x';

describe('grant in an address', () => {
  it('reads and replaces only the grant', () => {
    expect(grantOf(URL_A)).toBe('OLD');
    const renewed = withGrant(URL_A, 'NEW');
    expect(grantOf(renewed)).toBe('NEW');
    expect(new URL(renewed).searchParams.get('dl')).toBe('x');
    expect(new URL(renewed).pathname).toBe(new URL(URL_A).pathname);
  });
  it('leaves an address without a grant, and a missing grant, alone', () => {
    const agent = 'http://127.0.0.1:43140/api/media/1';
    expect(withGrant(agent, 'NEW')).toBe(agent);
    expect(withGrant(URL_A, null)).toBe(URL_A);
    expect(grantOf(agent)).toBeNull();
  });
  it('renews before the grant runs out, never in a tight loop', () => {
    expect(renewDelay(1_000_000, 0)).toBe(1_000_000 - GRANT_RENEW_MARGIN_MS);
    expect(renewDelay(1_000, 0)).toBeGreaterThanOrEqual(5_000);
    expect(renewDelay(Number.NaN, 0)).toBe(GRANT_RENEW_RETRY_MS);
  });
});
