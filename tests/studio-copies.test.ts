// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  COPIES_MAX_BYTES,
  createFileCopies,
  readPart,
  type PartRead,
  type WantedCopy
} from '../apps/web/src/studio/media/copies';

const GB = 1024 ** 3;

/** Bytes nobody has to allocate: a blob that says how long it is. */
const bytes = (size: number): Blob => {
  const blob = new Blob(['x']);
  Object.defineProperty(blob, 'size', { value: size });
  return blob;
};
const part = (size: number, total = size): PartRead => ({
  state: 'part',
  blob: bytes(size),
  total
});
const files = (...ids: string[]): WantedCopy[] => ids.map(id => ({ id, maxBytes: GB }));

/** Copies whose parts arrive when the test says so; each ask is `id@from`. */
function bench() {
  const asked: string[] = [];
  const answers = new Map<string, (read: PartRead) => void>();
  const changed = vi.fn();
  const copies = createFileCopies({
    read: (id, from) => {
      asked.push(`${id}@${from}`);
      return new Promise(resolve => answers.set(id, resolve));
    },
    changed
  });
  const come = async (id: string, read: PartRead) => {
    answers.get(id)!(read);
    for (let turn = 0; turn < 4; turn += 1) await Promise.resolve();
  };
  return { copies, asked, changed, come };
}

describe('whole copies of the files', () => {
  beforeEach(() => {
    let made = 0;
    URL.createObjectURL = vi.fn(() => `blob:${(made += 1)}`);
    URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reads two at once, the soonest first, and tells when one is whole', async () => {
    const { copies, asked, changed, come } = bench();
    copies.want(files('a', 'b', 'c'));
    expect(asked).toEqual(['a@0', 'b@0']);
    await come('a', part(10, 25));
    expect(copies.url('a')).toBeNull();
    expect(changed).not.toHaveBeenCalled();
    await come('a', part(15, 25));
    expect(copies.url('a')).toBe('blob:1');
    expect(changed).toHaveBeenCalledTimes(1);
    expect(asked).toEqual(['a@0', 'b@0', 'a@10', 'c@0']);
    copies.clear();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:1');
    expect(copies.url('a')).toBeNull();
  });

  it('stops after a part when the file can wait, and goes on from there', async () => {
    const { copies, asked, come } = bench();
    copies.want(files('main'));
    copies.want([{ id: 'main', maxBytes: GB, later: true }]);
    await come('main', part(8, 20));
    expect(asked).toEqual(['main@0']);
    copies.want(files('main'));
    expect(asked).toEqual(['main@0', 'main@8']);
  });

  it('asks once for a file that is too large, and again for a failed one when the space is back', async () => {
    const { copies, asked, come } = bench();
    const list = [{ id: 'large', maxBytes: 50 }, ...files('failed')];
    copies.want(list);
    await come('large', part(10, 51));
    await come('failed', { state: 'failed' });
    copies.want(list.reverse());
    expect(asked).toEqual(['large@0', 'failed@0']);
    copies.resume();
    expect(asked).toEqual(['large@0', 'failed@0', 'failed@0']);
  });

  it('lets go what is needed last when the room runs out, and does not ask for it again', async () => {
    const { copies, asked, come } = bench();
    const third = COPIES_MAX_BYTES / 3;
    copies.want(files('a', 'b', 'c', 'd', 'e'));
    for (const id of ['a', 'b', 'c', 'd']) await come(id, part(third));
    expect(copies.url('c')).not.toBeNull();
    expect(copies.url('d')).toBeNull();
    const before = asked.length;
    copies.want(files('a', 'b', 'c', 'd', 'e'));
    expect(asked).toHaveLength(before);
    // The playhead moved on: the first one is needed last now, and gives its place.
    copies.want(files('b', 'c', 'd', 'e', 'a'));
    await come('d', part(third));
    expect(copies.url('d')).not.toBeNull();
    expect(copies.url('a')).toBeNull();
  });

  it('does not start on a file that has no room after the ones needed sooner', async () => {
    const { copies, asked, come } = bench();
    copies.want(files('a', 'main'));
    await come('a', part(COPIES_MAX_BYTES / 2));
    await come('main', part(8, COPIES_MAX_BYTES));
    expect(asked).toEqual(['a@0', 'main@0']);
    expect(copies.url('a')).not.toBeNull();
  });
});

describe('a part of a file', () => {
  it('asks for one range and reads the length of the whole from the answer', async () => {
    const answer = vi.fn(async (_url: string, _options: RequestInit) => ({
      status: 206,
      headers: new Headers({ 'content-range': 'bytes 5-9/10' }),
      blob: async () => bytes(5)
    }));
    vi.stubGlobal('fetch', answer);
    const read = await readPart('/file', 5, new AbortController().signal);
    expect(read).toMatchObject({ state: 'part', total: 10 });
    expect(answer.mock.calls[0]![1].headers).toEqual({ range: `bytes=5-${5 + 8 * 1024 ** 2 - 1}` });
    answer.mockResolvedValueOnce({
      status: 403,
      headers: new Headers(),
      blob: async () => bytes(0)
    });
    expect(await readPart('/file', 0, new AbortController().signal)).toEqual({
      state: 'failed',
      status: 403
    });
  });
});
