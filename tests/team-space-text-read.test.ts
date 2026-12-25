import { describe, expect, it } from 'vitest';
import { readSpaceText, TEXT_PREVIEW_BYTES } from '../apps/web/src/api/space-text';

const answer =
  (body: BodyInit | null, status = 206) =>
  async () =>
    new Response(body, { status });

describe('reading a text of an R2 space for the viewer (090)', () => {
  it('returns the whole text of a small file as "full"', async () => {
    const result = await readSpaceText('https://f.test/x', 5, answer('hello', 200));
    expect(result).toMatchObject({ kind: 'transcript', text: 'hello', ingestState: 'full' });
    expect(result.truncated).toBe(false);
    expect(result.indexedBytes).toBe(5);
  });

  it('says "truncated" for a file over the first mebibyte, and cuts a character in half cleanly', async () => {
    const bytes = new Uint8Array(TEXT_PREVIEW_BYTES).fill(97);
    // The cut falls inside a two-byte letter.
    bytes.set([0xd0], TEXT_PREVIEW_BYTES - 1);
    const result = await readSpaceText('https://f.test/x', TEXT_PREVIEW_BYTES + 10, answer(bytes));
    expect(result.ingestState).toBe('truncated');
    expect(result.truncated).toBe(true);
    expect(result.text?.length).toBeGreaterThan(1000);
  });

  it('refuses bytes that are not UTF-8 with the word the viewer already knows', async () => {
    const result = await readSpaceText(
      'https://f.test/x',
      3,
      answer(new Uint8Array([0xff, 0xfe, 0x41]), 200)
    );
    expect(result).toMatchObject({ text: null, ingestState: 'invalid_encoding' });
  });

  it('says "unavailable" when the host refuses or the network fails', async () => {
    expect(await readSpaceText('https://f.test/x', 5, answer('no', 403))).toMatchObject({
      text: null,
      ingestState: 'unavailable'
    });
    expect(
      await readSpaceText('https://f.test/x', 5, async () => {
        throw new TypeError('network');
      })
    ).toMatchObject({ text: null, ingestState: 'unavailable' });
  });
});
