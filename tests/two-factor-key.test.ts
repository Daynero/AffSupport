import { describe, expect, it } from 'vitest';
import { generateTotp, parseTwoFactorKey, totpStepEndsAt } from '../packages/shared/src/totp.js';

const KEY = 'JBSWY3DPEHPK3PXP';
const link = (query: string) => `otpauth://totp/Example:alice?${query}`;

describe('a key read for one code', () => {
  it.each([
    ['jbsw y3dp ehpk 3pxp', 'spaces'],
    ['JBSW-Y3DP-EHPK-3PXP', 'hyphens'],
    ['JBSW–Y3DP—EHPK‑3PXP==', 'typographic dashes and padding'],
    [`  ${KEY}\n`, 'edges']
  ])('reads %j (%s)', input => {
    expect(parseTwoFactorKey(input)).toEqual({
      ok: true,
      key: { secret: KEY, digits: 6, periodSeconds: 30 }
    });
  });

  it('honours the digits and the period of a link', () => {
    expect(parseTwoFactorKey(link(`SECRET=${KEY}&digits=8&period=60&algorithm=sha-1`))).toEqual({
      ok: true,
      key: { secret: KEY, digits: 8, periodSeconds: 60 }
    });
  });

  it.each([
    ['', 'EMPTY'],
    ['otpauth-migration://offline?data=abc', 'MANY_ACCOUNTS'],
    ['otpauth://[', 'BROKEN_LINK'],
    [`otpauth://hotp/Example?secret=${KEY}&counter=1`, 'COUNTER_BASED'],
    [link('issuer=Example'), 'LINK_WITHOUT_KEY'],
    ['https://example.com/setup', 'LINK_WITHOUT_KEY'],
    [link(`secret=${KEY}&algorithm=SHA256`), 'ALGORITHM'],
    [link(`secret=${KEY}&digits=5`), 'PARAMETERS'],
    [link(`secret=${KEY}&period=0`), 'PARAMETERS'],
    [link(`secret=${KEY}&period=abc`), 'PARAMETERS'],
    ['966 215', 'A_CODE'],
    ['this is not a key!', 'NOT_A_KEY'],
    ['---', 'NOT_A_KEY'],
    ['JBSWY3DP', 'TOO_SHORT']
  ])('refuses %j as %s', (input, error) => {
    expect(parseTwoFactorKey(input)).toEqual({ ok: false, error });
  });
});

describe('a code with the parameters of its link', () => {
  // RFC 6238, appendix B: the SHA-1 vectors are eight digits long.
  const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

  it.each([
    [59, '94287082'],
    [1_111_111_109, '07081804'],
    [20_000_000_000, '65353130']
  ])('matches the published eight digits at %i s', (seconds, code) => {
    expect(generateTotp(RFC_SECRET, seconds * 1000, 8)).toBe(code);
  });

  it('keeps one code for the whole of a longer period', () => {
    expect(generateTotp(KEY, 0, 6, 60)).toBe(generateTotp(KEY, 59_999, 6, 60));
    expect(generateTotp(KEY, 60_000, 6, 60)).toBe(generateTotp(KEY, 30_000, 6, 30));
    expect(totpStepEndsAt(61_000, 60)).toBe(120_000);
  });
});
