// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 093 W5: `lib/acquisition.ts` reads the address once, at import. The label is cleaned, the first
 * one wins, a promo code is kept for the field on the showcase, and nothing is sent twice.
 */

async function open(search: string) {
  vi.resetModules();
  window.history.replaceState(null, '', `/${search}`);
  return import('../apps/web/src/lib/acquisition');
}

beforeEach(() => localStorage.clear());
afterEach(() => localStorage.clear());

describe('parseAcquisitionMarks', () => {
  it('takes the first label of the link', async () => {
    const { parseAcquisitionMarks } = await open('');
    expect(parseAcquisitionMarks('?src=chat-arbitrage-ua&ref=anna').mark).toEqual({
      kind: 'src',
      value: 'chat-arbitrage-ua'
    });
    expect(parseAcquisitionMarks('?ref=anna&code=abcd').mark).toEqual({
      kind: 'ref',
      value: 'anna'
    });
  });

  it('keeps a code apart, in upper case, even when another label came first', async () => {
    const { parseAcquisitionMarks } = await open('');
    expect(parseAcquisitionMarks('?ref=anna&code=ab12').code).toBe('AB12');
  });

  it('drops anything but letters, digits, hyphen and underscore, and long values', async () => {
    const { parseAcquisitionMarks, cleanLabel } = await open('');
    expect(parseAcquisitionMarks('?src=bad%20value').mark).toBeNull();
    expect(parseAcquisitionMarks('?src=a.b').mark).toBeNull();
    expect(parseAcquisitionMarks(`?src=${'a'.repeat(65)}`).mark).toBeNull();
    expect(cleanLabel('a'.repeat(64))).toBe('a'.repeat(64));
    expect(parseAcquisitionMarks('?code=ab').code).toBeNull();
    // A bad first label does not hide a good second one.
    expect(parseAcquisitionMarks('?src=%3Cx%3E&ref=ok').mark).toEqual({ kind: 'ref', value: 'ok' });
  });

  it('reads a code of ?ref= whatever its case and spaces, and leaves a Latin label as it is', async () => {
    const { parseAcquisitionMarks } = await open('');
    expect(parseAcquisitionMarks('?ref=k7m2pq9x').ref).toBe('K7M2PQ9X');
    expect(parseAcquisitionMarks('?ref=k7m2%20pq9x').ref).toBe('K7M2PQ9X');
    expect(parseAcquisitionMarks('?ref=anna')).toMatchObject({
      ref: 'ANNA',
      mark: { kind: 'ref', value: 'anna' }
    });
    // Too short, too long, or not a code at all: a label may still be one.
    expect(parseAcquisitionMarks('?ref=ann').ref).toBeNull();
    expect(parseAcquisitionMarks(`?ref=${'a'.repeat(25)}`).ref).toBeNull();
    expect(parseAcquisitionMarks('?ref=chat_ua')).toMatchObject({
      ref: null,
      mark: { kind: 'ref', value: 'chat_ua' }
    });
  });

  it('keeps a Ukrainian code for the order and tells the server only that a partner brought them', async () => {
    const { parseAcquisitionMarks } = await open('');
    const word = encodeURIComponent('школа ґanok7');
    expect(parseAcquisitionMarks(`?ref=${word}`)).toEqual({
      ref: 'ШКОЛАҐANOK7',
      mark: { kind: 'ref', value: 'partner' },
      code: null
    });
    // Letters no code has: neither a code nor a label.
    expect(parseAcquisitionMarks(`?ref=${encodeURIComponent('объезд')}`)).toEqual({
      ref: null,
      mark: null,
      code: null
    });
  });

  it('ignores every other parameter', async () => {
    const { parseAcquisitionMarks } = await open('');
    expect(parseAcquisitionMarks('?utm_source=x&page=2')).toEqual({
      mark: null,
      code: null,
      ref: null
    });
  });
});

describe('the address is read once, at import', () => {
  it('remembers the label and the code until they are used', async () => {
    const mod = await open('?src=chat-ua&code=school1');
    expect(mod.pendingPromoCode()).toBe('SCHOOL1');
    expect(mod.acquisitionToSend()).toEqual({ kind: 'src', value: 'chat-ua' });
    // A later link does not replace a label that has not been sent.
    const later = await open('?ref=someone');
    expect(later.acquisitionToSend()).toEqual({ kind: 'src', value: 'chat-ua' });
  });

  it('says direct when no label was ever brought', async () => {
    const mod = await open('?page=2');
    expect(mod.acquisitionToSend()).toEqual({ kind: 'direct', value: '' });
    expect(mod.pendingPromoCode()).toBeNull();
  });

  it('sends nothing after it has been sent, and a new link no longer changes it', async () => {
    const mod = await open('?src=chat-ua');
    mod.markAcquisitionSent();
    expect(mod.acquisitionToSend()).toBeNull();
    const later = await open('?ref=other');
    expect(later.acquisitionToSend()).toBeNull();
  });

  it('holds a Ukrainian code of a link until the order, apart from what is sent', async () => {
    const mod = await open(`?ref=${encodeURIComponent('Школа')}`);
    expect(mod.pendingReferralCode()).toBe('ШКОЛА');
    expect(mod.pendingPromoCode()).toBeNull();
    expect(mod.acquisitionToSend()).toEqual({ kind: 'ref', value: 'partner' });
    mod.clearPendingReferralCode();
    expect(mod.pendingReferralCode()).toBeNull();
  });

  it('forgets a code once it has been activated', async () => {
    const mod = await open('?code=abcd');
    expect(mod.pendingPromoCode()).toBe('ABCD');
    mod.clearPendingPromoCode();
    expect(mod.pendingPromoCode()).toBeNull();
  });
});
