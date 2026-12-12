// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/*
 * 070/079: "cut the stitching" sends only the cut result, but the local app's "busy" (a fourth
 * cut at once) and "nothing to cut" must not cost the person a file.
 */

const trimVideoForUpload = vi.hoisted(() => vi.fn());
const PairingRequiredError = vi.hoisted(
  () =>
    class PairingRequiredError extends Error {
      constructor() {
        super('PAIRING_REQUIRED');
      }
    }
);
vi.mock('../apps/web/src/api/client', () => ({ trimVideoForUpload, PairingRequiredError }));

const { prepareTrimmedUpload, resetTrimSlots, TRIM_CONCURRENCY } =
  await import('../apps/web/src/team/explorer/trimmedUpload');

const agentError = (code: string, status: number, reason?: string) =>
  Object.assign(new Error(code), { status }, reason ? { reason } : {});
const video = (name: string) => new File(['original'], name, { type: 'video/mp4' });
const cut = (file: File) => new File(['cut'], file.name, { type: 'video/mp4' });

beforeEach(() => {
  resetTrimSlots();
  trimVideoForUpload.mockReset();
});
afterEach(() => vi.useRealTimers());

it('runs no more than three cuts on the local app at once', async () => {
  let inFlight = 0;
  let peak = 0;
  const releases: Array<() => void> = [];
  trimVideoForUpload.mockImplementation(async (file: File) => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise<void>(resolve => releases.push(resolve));
    inFlight -= 1;
    return cut(file);
  });
  const all = Promise.all(
    Array.from({ length: 7 }, (_, index) => prepareTrimmedUpload(video(`v${index}.mp4`)))
  );
  for (let round = 0; round < 7; round += 1) {
    await vi.waitFor(() => expect(releases.length).toBeGreaterThan(0));
    releases.shift()!();
  }
  const results = await all;
  expect(peak).toBe(TRIM_CONCURRENCY);
  expect(results.every(file => file instanceof File && file.size === 3)).toBe(true);
});

it('asks again when the app is busy instead of failing the file', async () => {
  vi.useFakeTimers();
  trimVideoForUpload
    .mockRejectedValueOnce(agentError('WRONG_STATE', 409))
    .mockImplementationOnce(async (file: File) => cut(file));
  const result = prepareTrimmedUpload(video('busy.mp4'));
  await vi.advanceTimersByTimeAsync(1000);
  const file = await result;
  expect(trimVideoForUpload).toHaveBeenCalledTimes(2);
  expect(file.size).toBe(3);
});

it('uploads the original when there is nothing to cut', async () => {
  const original = video('plain.mp4');
  trimVideoForUpload.mockRejectedValueOnce(agentError('WRONG_STATE', 422));
  await expect(prepareTrimmedUpload(original)).resolves.toBe(original);
  trimVideoForUpload.mockRejectedValueOnce(agentError('WRONG_STATE', 422, 'nothing-to-remove'));
  await expect(prepareTrimmedUpload(original)).resolves.toBe(original);
});

it('fails the video on any other cut error', async () => {
  trimVideoForUpload.mockRejectedValueOnce(agentError('PROCESS_FAILED', 422));
  await expect(prepareTrimmedUpload(video('bad.mp4'))).rejects.toMatchObject({
    code: 'PROCESS_FAILED'
  });
  trimVideoForUpload.mockRejectedValueOnce(new Error('AGENT_UPDATE_REQUIRED'));
  await expect(prepareTrimmedUpload(video('old.mp4'))).rejects.toMatchObject({
    code: 'AGENT_UPDATE_REQUIRED'
  });
});

it('says the app was not reached, not that the video failed (owner, 2026-12-04)', async () => {
  trimVideoForUpload.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await expect(prepareTrimmedUpload(video('a.mp4'))).rejects.toMatchObject({
    code: 'AGENT_REQUIRED'
  });
  trimVideoForUpload.mockRejectedValueOnce(new PairingRequiredError());
  await expect(prepareTrimmedUpload(video('b.mp4'))).rejects.toMatchObject({
    code: 'AGENT_REQUIRED'
  });
});
