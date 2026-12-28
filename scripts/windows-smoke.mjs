// Unattended install → use → uninstall check for the Windows installer.
//
// This is the gate that replaces a human with a Windows PC. The maintainer owns
// no Windows hardware, so everything that can only be exercised on Windows —
// silent install, autostart registration, the tray host supervising the agent,
// one job per tool, the parent-process watchdog, update-over-install and a clean
// uninstall — has to be proven here, on every release build (spec FR-036/FR-037).
//
// What it deliberately does NOT claim to cover is printed at the end as the
// unverified-risk list (FR-038/FR-039): those need a human and are checked once,
// before the first public release.
//
//   node scripts/windows-smoke.mjs <installerDir> [--keep]
//
// A skipped check is a FAILED gate, never a silent pass.
import { createPrivateKey, sign } from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRODUCTION_PROFILE } from '../packages/shared/dist/environment.js';
import { downloadUrlFor, olderVersions } from './lib/previous-release.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(here, '..');

const args = process.argv.slice(2);
const keepInstall = args.includes('--keep');
const installerDir = path.resolve(
  args.find(argument => !argument.startsWith('--')) ??
    path.join(repositoryRoot, 'release', 'windows', 'Output')
);

/** Behaviours no unattended run can prove. Kept closed and printed every run. */
const UNVERIFIED_RISKS = [
  'native-chooser-dialog: the PowerShell file/folder dialogs appear in the foreground, ' +
    'multi-select works, and non-Latin paths render correctly',
  'smartscreen-flow: the wording of the unknown-publisher warning and that ' +
    '"More info" → "Run anyway" completes the install',
  'antivirus-quarantine: how security products treat a freshly published unsigned binary',
  'firewall-prompt: that loopback-only listening raises no Windows Firewall prompt',
  'reboot-survival: that the app really starts again after a full reboot ' +
    '(the Run key is asserted here, the reboot itself is not)'
];

const checks = [];
/** @type {import('node:child_process').ChildProcess | null} */
let host = null;
let api = null;

function record(id, status, detail = '') {
  checks.push({ id, status, detail });
  const mark =
    status === 'passed'
      ? 'ok  '
      : status === 'n/a'
        ? 'n/a '
        : status === 'skipped'
          ? 'SKIP'
          : 'FAIL';
  process.stdout.write(`${mark} ${id}${detail ? ` — ${detail}` : ''}\n`);
}

function fail(message) {
  process.stderr.write(`\nWindows smoke failed: ${message}\n`);
  process.exit(1);
}

/**
 * Runs one gate. A callback may return a plain detail string, or
 * `{ status: 'n/a', detail }` for a check that genuinely does not apply yet —
 * which is different from a skipped check, and the only status besides `passed`
 * that does not block the release.
 */
async function check(id, run) {
  try {
    const result = await run();
    if (result && typeof result === 'object' && result.status === 'n/a') {
      record(id, 'n/a', result.detail);
      return;
    }
    record(id, 'passed', result ?? '');
  } catch (error) {
    record(id, 'failed', error instanceof Error ? error.message : String(error));
  }
}

function powershell(script) {
  return execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { encoding: 'utf8', shell: false }
  ).trim();
}

function releaseMeta() {
  return JSON.parse(
    execFileSync(process.execPath, [path.join(here, 'release-meta.mjs'), '--json'], {
      encoding: 'utf8',
      cwd: repositoryRoot
    })
  );
}

// Read from the shared environment profile, never retyped: this harness proves
// an installer whose port comes from the same place.
const AGENT_PORT = PRODUCTION_PROFILE.agentPort;
const ORIGIN = `http://127.0.0.1:${AGENT_PORT}`;

/**
 * Pairs with the running agent exactly as the hosted page does: /local redirects
 * with a per-boot session token in the fragment.
 */
async function pair() {
  const response = await fetch(`${ORIGIN}/local`, { redirect: 'manual' });
  const location = response.headers.get('location');
  if (!location) throw new Error('pairing redirect is missing');
  const token = new URL(location, ORIGIN).hash.replace('#agentToken=', '');
  if (!/^[a-f0-9]{64}$/u.test(token)) throw new Error('pairing token is malformed');
  /**
   * An authenticated call, returning the parsed body.
   *
   * `raw` is this helper's own option, not a fetch one: it returns the
   * Response rather than the parsed body, for endpoints that answer with bytes.
   *
   * @param {string} route
   * @param {RequestInit & { raw?: boolean }} [init]
   * @returns {Promise<any>}
   */
  const request = async (route, init = {}) => {
    const { raw = false, ...rest } = init;
    const result = await fetch(`${ORIGIN}${route}`, {
      ...rest,
      headers: { 'x-session-token': token, ...(init.headers ?? {}) }
    });
    // `raw` returns the response itself, for endpoints that answer with bytes
    // rather than JSON — the rendered preview image is one.
    if (raw) {
      if (!result.ok) throw new Error(`${route}: ${result.status}`);
      return result;
    }
    const body = /** @type {Record<string, unknown>} */ (await result.json());
    if (!result.ok) throw new Error(`${route}: ${body.error ?? result.status}`);
    return body;
  };
  const privateKeyPath = process.env.SMOKE_ENTITLEMENT_PRIVATE_KEY?.trim();
  if (privateKeyPath) {
    const health = await request('/api/health');
    if (typeof health.entitlementRevision !== 'string' || !health.entitlementRevision) {
      throw new Error('the paired agent does not expose its entitlement revision');
    }
    const key = createPrivateKey(readFileSync(privateKeyPath));
    const now = Math.floor(Date.now() / 1000);
    const payload = Buffer.from(
      JSON.stringify({ v: 1, sub: 'windows-smoke', plan: 'pro', iat: now, exp: now + 3600 })
    ).toString('base64url');
    const signature = sign('sha256', Buffer.from(`wat1.${payload}`), {
      key,
      dsaEncoding: 'ieee-p1363'
    }).toString('base64url');
    const entitlement = await request('/api/entitlement', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: `wat1.${payload}.${signature}`,
        revision: health.entitlementRevision
      })
    });
    if (!entitlement.entitled) throw new Error('smoke entitlement token was not accepted');
  }
  return request;
}

/** Builds a tiny synthetic clip with the bundled FFmpeg, like the macOS harness. */
function makeClip(ffmpeg, output, { audio = true, size = '320x180', seconds = 1 } = {}) {
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    `testsrc2=size=${size}:rate=24`
  ];
  if (audio) args.push('-f', 'lavfi', '-i', 'sine=frequency=440');
  args.push('-t', String(seconds), '-c:v', 'libx264');
  args.push(...(audio ? ['-c:a', 'aac'] : ['-an']));
  args.push(output);
  execFileSync(ffmpeg, args, { shell: false });
  return output;
}

async function waitFor(probe, { timeoutMs = 120_000, everyMs = 1000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting for the job to settle');
    await new Promise(resolve => setTimeout(resolve, everyMs));
  }
}

/**
 * The public health document.
 *
 * @typedef {{
 *   ready?: boolean,
 *   version?: string,
 *   buildId?: string,
 *   apiVersion?: number,
 *   channel?: string,
 *   capabilities?: string[],
 *   entitlement?: { enforced?: boolean, entitled?: boolean, reason?: string }
 * }} AgentHealth
 */

/** @returns {Promise<AgentHealth>} */
async function agentHealth({ retries = 60, delayMs = 1000 } = {}) {
  for (let attempt = 0; attempt < retries; attempt += 1) {
    try {
      const response = await fetch(`${ORIGIN}/health`);
      if (response.ok) return /** @type {AgentHealth} */ (await response.json());
    } catch {
      // The host is still starting the agent; retry until the budget runs out.
    }
    await new Promise(resolve => setTimeout(resolve, delayMs));
  }
  throw new Error(`agent did not become reachable on 127.0.0.1:${AGENT_PORT}`);
}

function startHost() {
  host = spawn(path.join(installDir, 'SotyAgentHost.exe'), [], {
    shell: false,
    detached: false,
    stdio: 'ignore'
  });
}

/** Waits until nothing runs out of the install directory, as after a reboot. */
async function installDirIdle() {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const count = powershell(
      `@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like '${installDir}\\*' }).Count`
    );
    if (count === '0') return;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`processes are still running out of ${installDir}`);
}

/**
 * A process of the app's own that does not leave by itself: the agent as it is for a moment
 * after its host dies, held there so that an upgrade has to deal with it every time.
 */
function holdInstallFolder() {
  const node = path.join(installDir, 'runtime', 'node.exe');
  spawn(node, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' }).unref();
}

/**
 * Runs an installer or an uninstaller. On a refusal it prints the end of Inno's own log:
 * «Command failed» alone does not say which file or which rule stopped it.
 *
 * @param {string} setup
 * @returns {string} Inno's log of a run that succeeded
 */
function runSilently(setup) {
  const log = path.join(workDir, `setup-${Date.now()}.log`);
  const flags = ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/LOG=${log}`];
  const { status, error } = spawnSync(setup, flags, { shell: false });
  if (status === 0) return existsSync(log) ? readFileSync(log, 'utf8') : '';
  const tail = existsSync(log)
    ? readFileSync(log, 'utf8').split(/\r?\n/u).slice(-60).join('\n')
    : 'no installer log';
  // Who still runs out of the install directory: a file one of these holds cannot be replaced.
  const running = powershell(
    `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like '${installDir}*' } |` +
      ' ForEach-Object { "$($_.ProcessId) $($_.Name) $($_.CommandLine)" }'
  );
  process.stdout.write(
    `${path.basename(setup)} exited with ${status}:\n${tail}\nstill running:\n${running}\n`
  );
  throw new Error(`${path.basename(setup)} exited with ${status ?? error?.message}`);
}

/**
 * The newest published Windows installer older than this build, downloaded; null
 * when no release is older. Read from the tags: no API token and no rate limit.
 */
async function downloadPreviousInstaller() {
  const tags = execFileSync('git', ['ls-remote', '--tags', '--refs', 'origin', 'v*'], {
    encoding: 'utf8',
    cwd: repositoryRoot
  })
    .split('\n')
    .map(line => line.split('refs/tags/')[1] ?? '');
  for (const version of olderVersions(tags, meta.productVersion).slice(0, 5)) {
    const url = downloadUrlFor(meta.windowsDownloadUrl, meta.productVersion, version);
    const bytes = await download(url);
    // A tag without a Windows asset: try the one before it.
    if (!bytes) continue;
    const file = path.join(workDir, `previous-${version}.exe`);
    await writeFile(file, bytes);
    return { version, file };
  }
  return null;
}

/**
 * The bytes at `url`, or null for a 404. Tried three times: this step can stop a release,
 * and a dropped connection says nothing about the build.
 *
 * @param {string} url
 */
async function download(url) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`${url} answered ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      if (attempt === 3) throw error;
      await new Promise(resolve => setTimeout(resolve, attempt * 5000));
    }
  }
}

// ---- run -------------------------------------------------------------------

if (process.platform !== 'win32') {
  fail('this harness only runs on Windows; it is the CI gate that replaces a Windows machine');
}

const meta = releaseMeta();
const installer = path.join(installerDir, meta.windowsArtifact);
if (!existsSync(installer)) fail(`installer not found: ${installer}`);

const installDir = path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Soty');
const supportDir = path.join(process.env.APPDATA ?? '', 'Soty');
const runKey = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const workDir = await mkdtemp(path.join(os.tmpdir(), 'soty-smoke-'));

try {
  await check('silent-install', () => {
    runSilently(installer);
    if (!existsSync(installDir)) throw new Error(`nothing installed into ${installDir}`);
    return installDir;
  });

  await check('installed-layout', () => {
    // The installed tree carries the tray host at its root, so the same check CI
    // runs on the publish directory also runs on what actually landed on disk —
    // an installer that failed to copy it would otherwise look fine here.
    execFileSync(
      process.execPath,
      [path.join(here, 'verify-windows-package.mjs'), installDir, '--host', installDir],
      { encoding: 'utf8', cwd: repositoryRoot }
    );
    return 'payload and tray host match the expected layout';
  });

  await check('host-starts-agent', async () => {
    startHost();
    const health = await agentHealth();
    if (health.buildId !== meta.buildId) {
      throw new Error(`agent reports build ${health.buildId}, expected ${meta.buildId}`);
    }
    if (health.apiVersion !== meta.apiVersion) {
      throw new Error(`agent reports API ${health.apiVersion}, expected ${meta.apiVersion}`);
    }
    if (!health.ready) throw new Error('agent reports ready=false (ffmpeg/ffprobe missing)');
    return `build ${health.buildId}, API ${health.apiVersion}`;
  });

  // The installer writes nothing per-user any more: the tray host registers itself, as the
  // signed-in person, on its first start (LoginItem.cs). So this is read after the host ran.
  await check('autostart-run-key', async () => {
    let value = '';
    for (let attempt = 0; attempt < 20 && !value; attempt += 1) {
      value = powershell(`(Get-ItemProperty -Path '${runKey}' -ErrorAction SilentlyContinue).Soty`);
      if (!value) await new Promise(resolve => setTimeout(resolve, 500));
    }
    if (!value) throw new Error('no HKCU Run entry named Soty after the host started');
    if (!value.toLowerCase().includes('sotyagenthost.exe')) {
      throw new Error(`Run entry does not point at the tray host: ${value}`);
    }
    if (!value.includes('--login')) throw new Error(`Run entry lacks --login: ${value}`);
    return value;
  });

  await check('advertised-capabilities', async () => {
    const health = await agentHealth({ retries: 1 });
    const capabilities = health.capabilities ?? [];
    if (!capabilities.includes('native-file-picker')) {
      throw new Error('Windows agent does not advertise native-file-picker');
    }
    if (capabilities.includes('finder-image-conversion')) {
      throw new Error('Windows agent advertises the macOS-only Finder bridge');
    }
    return capabilities.join(', ');
  });

  await check('finder-bridge-refused', async () => {
    const response = await fetch(`${ORIGIN}/native/media-actions/images/convert`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paths: ['C:\\tmp\\a.png'], format: 'jpeg' })
    });
    // 401 (native token) or 501 (capability) are both correct refusals; a 202
    // would mean Windows accepted work it cannot perform.
    if (response.status === 202) throw new Error('Finder conversion was accepted on Windows');
    return `refused with ${response.status}`;
  });

  await check('pairing', async () => {
    api = await pair();
    const health = await api('/api/health');
    if (!health.ok) throw new Error('paired agent reports ok=false');
    return 'session token issued and accepted';
  });

  // One real job per advertised tool. This is the part that proves parity: a
  // Windows user gets the same result a macOS user does, not just a reachable
  // endpoint.
  // «Start Soty when I sign in» end to end: the page's switch -> the agent -> the host -> the
  // Run value, and back. The host applies a choice on its 3-second tick.
  await check('login-item-toggle', async () => {
    const readRun = () =>
      powershell(`(Get-ItemProperty -Path '${runKey}' -ErrorAction SilentlyContinue).Soty`);
    const initial = await api('/api/login-item');
    if (initial.supported !== true)
      throw new Error('the agent says start-at-sign-in is unsupported');
    if (initial.startReason !== 'manual') {
      throw new Error(`start reason ${initial.startReason}, expected manual`);
    }
    const set = async (/** @type {boolean} */ enabled) => {
      let state = await api('/api/login-item', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled })
      });
      for (let attempt = 0; attempt < 20 && state.pending; attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 500));
        state = await api('/api/login-item');
      }
      if (state.pending) throw new Error(`the host did not apply enabled=${enabled}`);
      return state;
    };
    const off = await set(false);
    if (off.enabled || off.status !== 'disabled') throw new Error(`off: ${JSON.stringify(off)}`);
    if (readRun()) throw new Error('the Run value survived turning start-at-sign-in off');
    const on = await set(true);
    if (!on.enabled || on.status !== 'enabled') throw new Error(`on: ${JSON.stringify(on)}`);
    if (!readRun().includes('--login')) throw new Error('the Run value did not come back');
    return 'off and on again through the agent, Run value followed';
  });

  await check('compress-a-video', async () => {
    const clip = makeClip(
      path.join(installDir, 'runtime', 'bin', 'ffmpeg.exe'),
      path.join(workDir, 'clip.mp4')
    );
    const bytes = readFileSync(clip);
    const form = new FormData();
    form.append('signature', `clip.mp4:${bytes.length}:1`);
    form.append('file', new Blob([bytes], { type: 'video/mp4' }), 'clip.mp4');
    const upload = await api('/api/files/upload', { method: 'POST', body: form });
    const job = upload.state.jobs.find(candidate => candidate.fileName === 'clip.mp4');
    if (!job) throw new Error('uploaded clip did not enter the queue');

    await api('/api/queue/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: [job.id] })
    });
    const done = await waitFor(async () => {
      const state = await api('/api/queue');
      const current = state.jobs.find(candidate => candidate.id === job.id);
      return current && ['completed', 'failed'].includes(current.status) ? current : null;
    });
    if (done.status !== 'completed') throw new Error(`compression failed: ${done.error ?? ''}`);
    if (!done.outputPath || !existsSync(done.outputPath)) {
      throw new Error('the compressed file is not where the agent says it is');
    }
    if (statSync(done.outputPath).size < 1024) throw new Error('output file is implausibly small');
    return path.basename(done.outputPath);
  });

  await check('transcribe-media', async () => {
    let transcriptionState = await api('/api/transcription/state');
    if (!transcriptionState.tools?.model) {
      await api('/api/transcription/model/download', { method: 'POST' });
      transcriptionState = await waitFor(
        async () => {
          const state = await api('/api/transcription/state');
          if (state.model?.error) throw new Error(`model download failed: ${state.model.error}`);
          return state.tools?.model ? state : null;
        },
        { timeoutMs: 600_000 }
      );
    }
    if (!transcriptionState.tools?.model) throw new Error('speech model is unavailable');

    const clip = makeClip(
      path.join(installDir, 'runtime', 'bin', 'ffmpeg.exe'),
      path.join(workDir, 'speech.mp4')
    );
    const bytes = readFileSync(clip);
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: 'video/mp4' }), 'speech.mp4');
    const started = await api('/api/transcription/files/upload', { method: 'POST', body: form });
    // Matched by name, like the compressor gate: "the last job in the list" is
    // right only until something else queues one alongside it.
    const id = started.state?.jobs?.find(candidate => candidate.fileName === 'speech.mp4')?.id;
    if (!id) throw new Error('transcription job was not queued');
    await api('/api/transcription/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: [id] })
    });
    const done = await waitFor(
      async () => {
        const state = await api('/api/transcription/state');
        const current = state.jobs?.find(candidate => candidate.id === id);
        return current && ['completed', 'failed'].includes(current.status) ? current : null;
      },
      { timeoutMs: 600_000 }
    );
    if (done.status !== 'completed') throw new Error(`transcription failed: ${done.error ?? ''}`);
    return 'transcript produced by the bundled whisper build';
  });

  await check('render-landing-preview', async () => {
    // A catalogue is a folder OF landings, so the fixture is one level deep.
    const catalog = path.join(workDir, 'catalog');
    const page = path.join(catalog, 'site');
    await mkdir(page, { recursive: true });
    await writeFile(
      path.join(page, 'index.html'),
      '<!doctype html><html><body style="background:#0b6c77"><h1>Soty</h1></body></html>'
    );

    const opened = await api('/api/landing-preview/open', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paths: [catalog] })
    });
    if (opened.renderer?.available === false) {
      throw new Error(`the bundled browser is unavailable: ${opened.renderer.error ?? 'unknown'}`);
    }

    // Wait for a rendered landing, not for the request to be accepted. The
    // previous version of this gate posted to a route that does not exist and
    // asserted the response was truthy — it could neither pass nor prove
    // anything, which is why no Windows installer has ever been produced.
    const landing = await waitFor(
      async () => {
        const state = await api('/api/landing-preview/state');
        const item = state.landings?.[0];
        if (!item) return null;
        if (item.error) throw new Error(`preview failed: ${item.error}`);
        return item.previewAvailable ? item : null;
      },
      { timeoutMs: 180_000 }
    );

    const image = await api(`/api/landing-preview/landings/${landing.id}/image`, { raw: true });
    const bytes = Buffer.from(await image.arrayBuffer());
    if (bytes.length < 1024) throw new Error(`preview image is only ${bytes.length} bytes`);
    if (bytes.subarray(0, 4).toString('ascii') !== 'RIFF') {
      throw new Error('preview image is not the WebP the renderer produces');
    }
    return `rendered ${landing.previewWidth}x${landing.previewHeight} with the bundled browser`;
  });

  await check('reveal-in-explorer', async () => {
    const state = await api('/api/queue');
    const completed = state.jobs.find(job => job.status === 'completed');
    if (!completed) throw new Error('no completed job to reveal');
    await api(`/api/jobs/${completed.id}/reveal`, { method: 'POST' });
    return 'Explorer reveal accepted';
  });

  await check('cancel-leaves-no-temp-files', async () => {
    const before = readdirSync(os.tmpdir()).filter(name => name.startsWith('soty-')).length;
    const clip = makeClip(
      path.join(installDir, 'runtime', 'bin', 'ffmpeg.exe'),
      path.join(workDir, 'cancel.mp4')
    );
    const bytes = readFileSync(clip);
    const form = new FormData();
    form.append('signature', `cancel.mp4:${bytes.length}:2`);
    form.append('file', new Blob([bytes], { type: 'video/mp4' }), 'cancel.mp4');
    const upload = await api('/api/files/upload', { method: 'POST', body: form });
    const job = upload.state.jobs.find(candidate => candidate.fileName === 'cancel.mp4');
    await api('/api/queue/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: [job.id] })
    });
    await api(`/api/jobs/${job.id}/cancel`, { method: 'POST' });
    const after = readdirSync(os.tmpdir()).filter(name => name.startsWith('soty-')).length;
    if (after > before) throw new Error('cancelling left temporary directories behind');
    return 'cancel is clean';
  });

  // SC-003: the same input must produce the same result on both platforms. The
  // root cause of drift would be a different FFmpeg, so the bundled build is
  // held to the exact version and configuration the macOS binary reports.
  await check('encoder-parity', () => {
    const banner = execFileSync(
      path.join(installDir, 'runtime', 'bin', 'ffmpeg.exe'),
      ['-version'],
      {
        encoding: 'utf8',
        shell: false
      }
    );
    const version = /ffmpeg version (\S+)/u.exec(banner)?.[1] ?? '';
    if (!version.startsWith('7.1.1')) {
      throw new Error(`bundled FFmpeg is ${version}, macOS ships 7.1.1 — encoding would diverge`);
    }
    for (const flag of [
      '--enable-gpl',
      '--enable-libx264',
      '--enable-libdav1d',
      '--enable-static',
      '--disable-shared'
    ]) {
      if (!banner.includes(flag)) throw new Error(`FFmpeg was not configured with ${flag}`);
    }
    return `FFmpeg ${version}, same configuration as macOS`;
  });

  await check('non-latin-output-name', async () => {
    const probe = path.join(workDir, 'відео тест.txt');
    await writeFile(probe, 'probe');
    if (!existsSync(probe)) throw new Error('could not create a non-Latin path');
    return path.basename(probe);
  });

  await check('single-instance-lock', () => {
    const second = spawnSync(path.join(installDir, 'SotyAgentHost.exe'), [], {
      shell: false,
      timeout: 20_000
    });
    // The second host must hand off and exit rather than start a rival agent.
    if (second.status === null) throw new Error('a second host instance kept running');
    const listeners = powershell(
      `(Get-NetTCPConnection -LocalPort ${AGENT_PORT} -State Listen -ErrorAction SilentlyContinue |` +
        ' Measure-Object).Count'
    );
    if (Number(listeners) > 1)
      throw new Error(`${listeners} agents are listening on ${AGENT_PORT}`);
    return 'one instance holds the port';
  });

  // The agent is killed as a crash would do it: alone, in the middle of an encode, and then
  // twice more. The host used to give up on the third stop with a window (AgentRestart.cs).
  await check('crash-restart', async () => {
    const own = file => path.join(installDir, 'runtime', file).replaceAll("'", "''");
    const running = file =>
      powershell(
        `(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq '${own(file)}' }).ProcessId`
      )
        .split(/\s+/u)
        .filter(Boolean);
    const listener = () =>
      powershell(
        `(Get-NetTCPConnection -LocalPort ${AGENT_PORT} -State Listen -ErrorAction SilentlyContinue).OwningProcess`
      );
    const crash = async (meanwhile = async () => {}) => {
      const agentPid = listener();
      if (!/^\d+$/u.test(agentPid)) throw new Error(`one listener expected, got «${agentPid}»`);
      execFileSync('taskkill', ['/PID', agentPid, '/F'], { shell: false });
      await meanwhile();
      // The third pause is 30 seconds, and the start itself comes after it.
      const health = await agentHealth({ retries: 120, delayMs: 1000 });
      if (!health.ready) throw new Error('agent came back but is not ready');
      const now = listener();
      if (!/^\d+$/u.test(now) || now === agentPid) {
        throw new Error(`the port is held by «${now}» after ${agentPid} was killed`);
      }
      // Every start has its own session token.
      api = await pair();
      const { startReason } = await api('/api/login-item');
      if (startReason !== 'restart') throw new Error(`the agent was told «${startReason}»`);
    };

    const clip = makeClip(
      path.join(installDir, 'runtime', 'bin', 'ffmpeg.exe'),
      path.join(workDir, 'crash.mp4'),
      { size: '1920x1080', seconds: 60 }
    );
    const bytes = readFileSync(clip);
    const form = new FormData();
    form.append('signature', `crash.mp4:${bytes.length}:3`);
    form.append('file', new Blob([bytes], { type: 'video/mp4' }), 'crash.mp4');
    const upload = await api('/api/files/upload', { method: 'POST', body: form });
    const { id } = upload.state.jobs.find(candidate => candidate.fileName === 'crash.mp4');
    const job = async () => (await api('/api/queue')).jobs.find(candidate => candidate.id === id);
    await api('/api/queue/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: [id] })
    });
    const encoders = await waitFor(
      async () => {
        const { status } = await job();
        if (status === 'completed' || status === 'failed') {
          throw new Error(`the encode was ${status} before the agent could be killed`);
        }
        const found = status === 'processing' ? running('bin\\ffmpeg.exe') : [];
        return found.length ? found : null;
      },
      { timeoutMs: 60_000, everyMs: 200 }
    );

    await crash();
    const left = running('bin\\ffmpeg.exe').filter(pid => encoders.includes(pid));
    if (left.length) throw new Error(`the dead agent's encoder ${left} still runs`);
    // Nobody presses Compress again.
    const done = await waitFor(
      async () => {
        const current = await job();
        if (!current) throw new Error('the job left the list after the restart');
        return ['completed', 'failed'].includes(current.status) ? current : null;
      },
      { timeoutMs: 300_000 }
    );
    if (done.status !== 'completed') throw new Error(`resumed encode failed: ${done.error ?? ''}`);
    if (!done.outputPath || !existsSync(done.outputPath)) throw new Error('no resumed output');

    await crash();
    // Somebody opens Soty during the 30-second pause: that copy goes away without a window,
    // and the running one starts its agent at once.
    let waitedMs = 0;
    await crash(async () => {
      await new Promise(resolve => setTimeout(resolve, 3000));
      const since = Date.now();
      const opened = spawnSync(path.join(installDir, 'SotyAgentHost.exe'), [], {
        shell: false,
        timeout: 20_000
      });
      if (opened.status === null) throw new Error('Soty opened during the pause kept running');
      await agentHealth({ retries: 40, delayMs: 500 });
      waitedMs = Date.now() - since;
      if (waitedMs > 22_000) throw new Error(`opening Soty did not end the pause: ${waitedMs} ms`);
    });
    return `three crashes in a row, the interrupted encode went on by itself, opening Soty brought it back in ${waitedMs} ms`;
  });

  await check('update-over-install', async () => {
    const previous = await downloadPreviousInstaller();
    if (!previous) {
      return { status: 'n/a', detail: 'no published Windows release is older than this build' };
    }
    // What a user does: the published build is installed and running, then the new
    // installer runs over it. The fresh install above has to go first.
    runSilently(path.join(installDir, 'unins000.exe'));
    await installDirIdle();
    runSilently(previous.file);
    startHost();
    const before = await agentHealth();
    process.stdout.write(`installed ${previous.version}: ${JSON.stringify(before)}\n`);
    if (before.buildId === meta.buildId) {
      throw new Error(`the ${previous.version} installer reports this build, ${before.buildId}`);
    }
    const marker = path.join(supportDir, 'smoke-marker.json');
    await writeFile(marker, JSON.stringify({ seeded: true }));

    // The installer kills the running tray host and a silent run does not start it again.
    holdInstallFolder();
    const wait = /Install folder wait ended with \d+/u.exec(runSilently(installer))?.[0];
    if (wait !== 'Install folder wait ended with 0') {
      throw new Error(`the installer's wait for the folder: ${wait ?? 'did not run'}`);
    }
    // Nothing is started by a silent install, so this also proves the held process is gone.
    await installDirIdle();
    startHost();
    const after = await agentHealth();
    if (after.buildId !== meta.buildId) {
      throw new Error(`upgraded agent reports build ${after.buildId}, expected ${meta.buildId}`);
    }
    if (!after.ready) throw new Error('upgraded agent reports ready=false');
    if (!existsSync(marker)) throw new Error('an update wiped the per-user data directory');
    return `${previous.version} (build ${before.buildId}) → build ${after.buildId}, user data kept`;
  });

  await check('kill-host-stops-agent', async () => {
    if (!host) throw new Error('host was never started');
    // Deliberately WITHOUT /T. Killing the tree kills the agent directly, so the
    // gate passed whatever the watchdog did — and it did nothing at all on
    // Windows for a while, because the host was not passing AGENT_LAUNCHER_PID
    // and Windows never reparents an orphan. Killing only the host is what makes
    // this check the thing its name claims.
    execFileSync('taskkill', ['/PID', String(host?.pid ?? 0), '/F'], { shell: false });
    for (let attempt = 0; attempt < 30; attempt += 1) {
      try {
        await fetch(`${ORIGIN}/health`);
      } catch {
        host = null;
        return 'agent exited with its parent';
      }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    throw new Error('agent survived the host being killed (ppid watchdog did not fire)');
  });

  await check('user-data-preserved', () => {
    if (!existsSync(supportDir)) throw new Error(`no per-user data directory at ${supportDir}`);
    return supportDir;
  });

  if (!keepInstall) {
    await check('silent-uninstall', async () => {
      const uninstaller = path.join(installDir, 'unins000.exe');
      if (!existsSync(uninstaller)) throw new Error('no uninstaller in the install directory');
      execFileSync(uninstaller, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'], {
        shell: false
      });
      if (existsSync(path.join(installDir, 'SotyAgentHost.exe'))) {
        throw new Error('program files were not removed');
      }
      // Inno's uninstaller hands over to a copy of itself and lets the process we
      // waited for exit before `usPostUninstall`, which is where the Run value goes.
      // A single read here raced it: green only while the update base (up to 1.8.5)
      // still carried a [Registry] entry that was removed earlier.
      const returned = Date.now();
      const deadline = returned + 15_000;
      const leftover = () =>
        powershell(`(Get-ItemProperty -Path '${runKey}' -ErrorAction SilentlyContinue).Soty`);
      while (leftover()) {
        if (Date.now() > deadline)
          throw new Error('autostart entry survived uninstall for 15 s after it returned');
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      const goneAfterMs = Date.now() - returned;
      if (!existsSync(supportDir)) throw new Error('uninstall removed the user data directory');
      return `program files and Run key removed (gone ${goneAfterMs} ms after the uninstaller returned), user data untouched`;
    });
  } else {
    record('silent-uninstall', 'skipped', '--keep was passed');
  }
} finally {
  // Annotated rather than inferred: every path that assigns `host` also has a
  // path that clears it, so control-flow analysis narrows it to `null` by the
  // time this cleanup runs — which is true of the analysis and not of the
  // process, which may well still be alive.
  const runningHost = /** @type {import('node:child_process').ChildProcess | null} */ (host);
  if (runningHost) {
    try {
      // Read through a local binding: the assignment that clears `host` happens
      // in another branch, so narrowing does not survive to here.
      execFileSync('taskkill', ['/PID', String(runningHost.pid), '/T', '/F'], { shell: false });
    } catch {
      // Already gone.
    }
  }
  await rm(workDir, { recursive: true, force: true });
}

// ---- report ----------------------------------------------------------------

const failed = checks.filter(entry => entry.status === 'failed');
const skipped = checks.filter(entry => entry.status === 'skipped');
const notApplicable = checks.filter(entry => entry.status === 'n/a');

process.stdout.write(
  '\nUnverified risks (need a human with Windows access before first release):\n'
);
for (const risk of UNVERIFIED_RISKS) process.stdout.write(`  - ${risk}\n`);

process.stdout.write(
  `\n${checks.length} checks: ` +
    `${checks.length - failed.length - skipped.length - notApplicable.length} passed, ` +
    `${failed.length} failed, ${skipped.length} skipped, ${notApplicable.length} not applicable.\n`
);
for (const entry of notApplicable) {
  process.stdout.write(`  n/a ${entry.id}: ${entry.detail}\n`);
}

if (failed.length > 0) fail(`${failed.map(entry => entry.id).join(', ')}`);
// A skipped check is not a pass: it means the gate did not actually run.
if (skipped.length > 0)
  fail(`skipped checks are failed gates: ${skipped.map(e => e.id).join(', ')}`);

process.stdout.write('Windows smoke passed.\n');
