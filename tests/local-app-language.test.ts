// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({ request: vi.fn(), requestBody: vi.fn() }));
vi.mock('../apps/web/src/api/client', () => client);

import { keepLocalAppLanguage } from '../apps/web/src/api/interface-language';
import { LANGUAGE_FOR_APP_KEY, syncProfileLanguage, useI18n } from '../apps/web/src/i18n';

/** The page brings the language chosen on this browser to the local app. */
let app: string | null;
let stop: () => void = () => undefined;

beforeEach(() => {
  localStorage.clear();
  app = null;
  client.request.mockReset().mockImplementation(async () => ({ language: app }));
  client.requestBody.mockReset().mockImplementation(async (_url, body: { language: string }) => {
    app = body.language;
    return { language: app };
  });
});
afterEach(() => {
  stop();
  vi.useRealTimers();
});

async function flush() {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
}
async function connect() {
  stop();
  stop = keepLocalAppLanguage();
  await flush();
}
/** What `setLanguage` of useI18n leaves behind; the test below holds the two together. */
function choose(language: string) {
  localStorage.setItem('language', language);
  localStorage.setItem(LANGUAGE_FOR_APP_KEY, language);
  window.dispatchEvent(new CustomEvent('wishly-language-changed', { detail: language }));
  return flush();
}

it('tells nothing while this browser has no language of its own', async () => {
  await connect();
  expect(client.request).not.toHaveBeenCalled();
  expect(client.requestBody).not.toHaveBeenCalled();
});

it('tells its language to an app that has none, and each switch after', async () => {
  localStorage.setItem('language', 'uk');
  await connect();
  expect(app).toBe('uk');
  await choose('en');
  expect(app).toBe('en');
  expect(client.requestBody).toHaveBeenCalledTimes(2);
});

it('hears the switch of the page itself', async () => {
  localStorage.setItem('language', 'en');
  app = 'en';
  await connect();
  const { result } = renderHook(() => useI18n());
  act(() => result.current.setLanguage('uk'));
  await waitFor(() => expect(app).toBe('uk'));
  await waitFor(() => expect(localStorage.getItem(LANGUAGE_FOR_APP_KEY)).toBeNull());
});

it('does not undo what was chosen later in another browser', async () => {
  localStorage.setItem('language', 'uk');
  await connect();
  app = 'en';
  await connect();
  // The profile is loaded: the same event, and no switch.
  syncProfileLanguage('uk');
  await flush();
  expect(app).toBe('en');
});

it('tells a switch made before this browser ever met the app', async () => {
  app = 'uk';
  await choose('en');
  await connect();
  expect(app).toBe('en');
});

it('tries again after a failure, and once more on the next connection', async () => {
  vi.useFakeTimers();
  localStorage.setItem('language', 'uk');
  stop = keepLocalAppLanguage();
  await flush();
  client.requestBody.mockRejectedValueOnce(new Error('CONNECTION_FAILED'));
  await choose('en');
  expect(app).toBe('uk');
  await vi.advanceTimersByTimeAsync(2_000);
  expect(app).toBe('en');

  const reachable = client.requestBody.getMockImplementation()!;
  client.requestBody.mockRejectedValue(new Error('CONNECTION_FAILED'));
  await choose('uk');
  await vi.advanceTimersByTimeAsync(120_000);
  expect(app).toBe('en');
  client.requestBody.mockImplementation(reachable);
  stop();
  stop = keepLocalAppLanguage();
  await flush();
  expect(app).toBe('uk');
});

it('says nothing after it was stopped', async () => {
  localStorage.setItem('language', 'uk');
  await connect();
  stop();
  await choose('en');
  expect(app).toBe('uk');
});
