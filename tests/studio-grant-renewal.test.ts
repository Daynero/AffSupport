import { describe, expect, it } from 'vitest';
import {
  GRANT_RENEW_MARGIN_MS,
  GRANT_RENEW_RETRY_MS,
  renewDelay
} from '../apps/web/src/studio/media/grant';

/*
 * A montage left open past the ten minutes of a read grant (owner, 2026-12-15, after trips to
 * «Налаштування» and back): the preview went black and the thumbnails stayed empty, because
 * every address read at the opening carried a grant that had run out, and nothing renewed it.
 *
 * The renewal itself lives in studio/media/library.ts (tests/studio-media.test.ts: renew, refused
 * grant) and studio/preview/player.ts (tests/montage-player.test.ts: src kept on renewal); this
 * is when it happens.
 */
describe('the read grant', () => {
  it('is renewed before it runs out, never in a tight loop', () => {
    expect(renewDelay(1_000_000, 0)).toBe(1_000_000 - GRANT_RENEW_MARGIN_MS);
    expect(renewDelay(1_000, 0)).toBeGreaterThanOrEqual(5_000);
    expect(renewDelay(Number.NaN, 0)).toBe(GRANT_RENEW_RETRY_MS);
  });
});
