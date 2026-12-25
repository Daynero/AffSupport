// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({ request: vi.fn(), requestBody: vi.fn() }));
vi.mock('../apps/web/src/api/client', () => client);

import { keepLocalAppLanguage } from '../apps/web/src/api/interface-language';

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
afterEach(() => stop());

const settle = () => new Promise(resolve => setTimeout(resolve, 0));
async function connect() {
  stop();
  stop = keepLocalAppLanguage();
  await settle();
}
async function choose(language: string) {
  localStorage.setItem('language', language);
  window.dispatchEvent(new CustomEvent('wishly-language-changed', { detail: language }));
  await settle();
}

it('tells nothing while the person has chosen nothing', async () => {
  await connect();
  expect(client.request).not.toHaveBeenCalled();
  expect(client.requestBody).not.toHaveBeenCalled();
});

it('tells a choice made before, and each one after', async () => {
  localStorage.setItem('language', 'uk');
  await connect();
  expect(app).toBe('uk');
  await choose('en');
  expect(app).toBe('en');
  expect(client.requestBody).toHaveBeenCalledTimes(2);
});

it('does not undo what was chosen later in another browser', async () => {
  localStorage.setItem('language', 'uk');
  await connect();
  app = 'en';
  await connect();
  // The profile is loaded: the same event, and no new choice.
  await choose('uk');
  expect(app).toBe('en');
});

it('leaves the app alone when it opens for the first time and the app has a language', async () => {
  localStorage.setItem('language', 'uk');
  app = 'en';
  await connect();
  expect(app).toBe('en');
  await choose('en');
  await choose('uk');
  expect(app).toBe('uk');
});

it('brings a choice the app did not hear on the next connection', async () => {
  localStorage.setItem('language', 'uk');
  await connect();
  client.requestBody.mockRejectedValueOnce(new Error('CONNECTION_FAILED'));
  await choose('en');
  expect(app).toBe('uk');
  await connect();
  expect(app).toBe('en');
});

it('says nothing after it was stopped', async () => {
  localStorage.setItem('language', 'uk');
  await connect();
  stop();
  await choose('en');
  expect(app).toBe('uk');
});
