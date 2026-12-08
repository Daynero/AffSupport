/**
 * The page witness of a native-update qualification run.
 *
 * `ui_visible` is the product's claim that a person saw the update finish. A
 * script that posts the acknowledgement itself proves nothing about that, so
 * this opens the packaged beta's own local page in an owned headless Chromium,
 * signs in with the local beta account, stays on the page across the agent's
 * restart and records what the real web code does: its app-update requests and
 * their statuses, page errors, and a screenshot at every stage change. It never
 * prints or stores a token.
 *
 * Usage: node scripts/qualify/ui-witness.mjs --out=<dir> --signed-in-file=<file>
 *          [--stop-file=<file>] [--until=ui_visible] [--timeout-ms=N] [--click-update]
 */
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import playwright from 'playwright-core';
import { chromePath } from '../lib/accounts-browser.mjs';

const option = name =>
  process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const out = option('out');
const stopFile = option('stop-file');
const signedInFile = option('signed-in-file');
const until = option('until') ?? 'ui_visible';
const timeoutMs = Number(option('timeout-ms') ?? 15 * 60_000);
const clickUpdate = process.argv.includes('--click-update');
if (!out || !signedInFile) throw new Error('QUALIFY_WITNESS_ARGUMENTS');
mkdirSync(out, { recursive: true });
const origin = 'http://127.0.0.1:43140';
const log = entry =>
  appendFileSync(
    path.join(out, 'ui-events.ndjson'),
    `${JSON.stringify({ at: Date.now(), ...entry })}\n`
  );
const started = Date.now();
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

let token = null;
const pair = async () => {
  const response = await fetch(`${origin}/pair`, {
    redirect: 'manual',
    signal: AbortSignal.timeout(5000)
  });
  token = /#agentToken=([a-f0-9]{64})/u.exec(response.headers.get('location') ?? '')?.[1] ?? null;
  return token;
};
while (Date.now() - started < timeoutMs) {
  try {
    if (await pair()) break;
  } catch {
    // The host is not up yet.
  }
  await wait(500);
}
if (!token) {
  log({ event: 'agent-unreachable' });
  process.exit(2);
}
const state = async () => {
  try {
    const response = await fetch(`${origin}/api/app-update`, {
      headers: { 'x-session-token': token },
      signal: AbortSignal.timeout(3000)
    });
    if (response.status === 401) {
      // The agent restarted with a new session; ask again next time round.
      await pair();
      return null;
    }
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
};

const browser = await playwright.chromium.launch({
  headless: true,
  executablePath: chromePath(),
  args: ['--renderer-process-limit=1']
});
let shots = 0;
try {
  const context = await browser.newContext({
    locale: 'uk-UA',
    serviceWorkers: 'block',
    viewport: { width: 1440, height: 800 }
  });
  const page = await context.newPage();
  const updateRoute = /\/api\/app-update/u;
  page.on('pageerror', error =>
    log({ event: 'pageerror', message: String(error.message).slice(0, 300) })
  );
  page.on('console', message => {
    if (message.type() === 'error')
      log({ event: 'console-error', text: message.text().slice(0, 300) });
  });
  page.on('request', request => {
    if (updateRoute.test(request.url()))
      log({ event: 'request', method: request.method(), path: new URL(request.url()).pathname });
  });
  page.on('response', response => {
    if (updateRoute.test(response.url()))
      log({
        event: 'response',
        method: response.request().method(),
        path: new URL(response.url()).pathname,
        status: response.status()
      });
  });
  await page.goto(`${origin}/login#agentToken=${token}`, {
    waitUntil: 'domcontentloaded',
    timeout: 60_000
  });
  const login = page.getByRole('button', { name: /Beta: space owner|Бета: власник простору/u });
  await login.waitFor({ timeout: 60_000 });
  await login.click();
  await page.waitForURL(url => !url.pathname.startsWith('/login'), { timeout: 60_000 });
  await page.goto(`${origin}/compressor#agentToken=${token}`, { waitUntil: 'domcontentloaded' });
  log({ event: 'signed-in', path: new URL(page.url()).pathname });
  writeFileSync(signedInFile, String(Date.now()));
  let lastStage = null;
  let clicked = false;
  while (Date.now() - started < timeoutMs) {
    if (stopFile && existsSync(stopFile)) {
      log({ event: 'stop-file' });
      break;
    }
    const snapshot = await state();
    const stage = snapshot?.stage ?? 'unavailable';
    if (stage !== lastStage) {
      lastStage = stage;
      const visibility = await page.evaluate(() => document.visibilityState).catch(() => 'unknown');
      const file = path.join(out, `ui-${String(++shots).padStart(2, '0')}-${stage}.png`);
      await page
        .screenshot({ path: file })
        .catch(error => log({ event: 'screenshot-failed', message: error.message }));
      log({
        event: 'stage',
        stage,
        revision: snapshot?.revision ?? null,
        nativeSuccess: snapshot?.nativeSuccess ?? null,
        uiSuccess: snapshot?.uiSuccess ?? null,
        visibility,
        screenshot: path.basename(file)
      });
    }
    if (clickUpdate && !clicked && stage === 'prepared') {
      // The notice's own control, as a person would press it.
      const buttons = page.getByRole('button', {
        name: /Оновити|Update|Встановити|Install|Restart|Перезапуст/u
      });
      const count = await buttons.count();
      log({
        event: 'update-controls',
        count,
        names: await buttons.allInnerTexts().catch(() => [])
      });
      if (count) {
        await buttons.first().click();
        clicked = true;
        log({ event: 'clicked-update' });
      }
    }
    if (stage === until) {
      await wait(1500);
      await page.screenshot({ path: path.join(out, 'ui-final.png') });
      log({ event: 'until-reached', stage });
      break;
    }
    await wait(250);
  }
} finally {
  await browser.close();
  writeFileSync(path.join(out, 'ui-done.json'), JSON.stringify({ finishedAt: Date.now() }));
}
