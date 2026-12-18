import { readdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { RELEASE_ARTIFACT_NAME_WINDOWS } from '../packages/shared/src/release.js';
import { downloadUrlFor, olderVersions } from '../scripts/lib/previous-release.mjs';

/**
 * The Inno Setup script cannot be executed from macOS, so its load-bearing
 * rules are asserted at the source level. These are the properties a Windows
 * user actually feels: upgrades that keep their data, an update that never
 * interrupts a running job, and an uninstall that leaves their media alone.
 */
const installer = readFileSync('packaging/windows-installer.iss', 'utf8');
const workflow = readFileSync('.github/workflows/release-windows.yml', 'utf8');
const smoke = readFileSync('scripts/windows-smoke.mjs', 'utf8');
const launcher = readFileSync('packaging/Launcher.swift', 'utf8');
const agentProcess = readFileSync('packaging/windows/SotyAgentHost/AgentProcess.cs', 'utf8');
const trayApplication = readFileSync('packaging/windows/SotyAgentHost/TrayApplication.cs', 'utf8');

describe('the tray host is a launcher, on the same contract as the macOS one', () => {
  /**
   * Both hosts spawn the same agent binary, so they owe it the same environment.
   * A variable one passes and the other forgets is invisible until a user hits
   * the path that needs it — and on Windows that path is an orphaned agent
   * holding the port forever.
   */
  const REQUIRED_BY_THE_AGENT = [
    'PACKAGED_APP',
    'AGENT_PORT',
    'AGENT_SUPPORT_DIRECTORY_NAME',
    'AGENT_NATIVE_TOKEN',
    'AGENT_LAUNCHER_PID',
    'AGENT_ENTITLEMENT_PUBLIC_KEY'
  ];

  it.each(REQUIRED_BY_THE_AGENT)('passes %s, as the macOS launcher does', variable => {
    expect(launcher, `Launcher.swift should pass ${variable}`).toContain(`"${variable}"`);
    expect(agentProcess, `AgentProcess.cs should pass ${variable}`).toContain(
      `Environment["${variable}"]`
    );
  });

  it('gives the agent a watchdog that can actually fire on Windows', () => {
    // The agent decides it has been orphaned in one of two ways: its parent PID
    // changed, or the launcher PID it was handed is gone. Windows never
    // reparents an orphan — the recorded parent PID keeps pointing at a dead
    // process — so the second test is the only one that can ever be true here.
    expect(agentProcess).toContain('Environment["AGENT_LAUNCHER_PID"]');
    expect(agentProcess).toContain('Environment.ProcessId');
  });

  it('handles the agent exit codes the macOS launcher uses', () => {
    // The agent uses 75 to request a restart and 76 to signal a drained update
    // handoff. Windows can also report native termination statuses, so every
    // non-handoff exit gets the same bounded restart budget as 75.
    for (const code of ['75', '76']) {
      expect(launcher, `Launcher.swift should handle exit ${code}`).toContain(code);
      expect(trayApplication, `TrayApplication.cs should handle exit ${code}`).toContain(code);
    }
    expect(trayApplication).toContain('UpdateHandoffExitCode');
    expect(trayApplication).toContain('runtimeRestartAttempts < MaxRuntimeRestarts');
  });

  it('waits for a port another copy took over, rather than calling it a crash', () => {
    // macOS checks whether something still answers on the port before declaring
    // the exit a failure. The bounded wait already exists on this side; it just
    // was not reached.
    const exited = trayApplication.slice(
      trayApplication.indexOf('private async void OnAgentExited')
    );
    const probe = exited.indexOf('ProbeAsync');
    const failure = exited.indexOf('ShowFailure');
    expect(probe).toBeGreaterThan(-1);
    expect(probe).toBeLessThan(failure);
  });

  it('takes a sibling host down with its agent during a handoff', () => {
    // Killing only the host leaves its agent holding the port that the instance
    // doing the killing is about to wait for — turning an update into the
    // "an old Agent process is still using port" dead end.
    const terminate = trayApplication.slice(trayApplication.indexOf('TerminateOtherHostInstances'));
    expect(terminate).toMatch(/Kill\(entireProcessTree: true\)/u);
  });
});

describe('the smoke harness talks to routes that exist', () => {
  /**
   * The release gate calls the agent over HTTP, and nothing type-checks those
   * strings. One of them named a route that was never registered: `api()`
   * throws on the 404, so the gate could not pass — and no Windows installer
   * has ever been produced, because the pipeline stopped there every time.
   *
   * Reading the two sides and comparing them is cheap and would have caught it
   * on the commit that introduced it.
   */
  const AGENT_SRC = 'apps/agent/src';

  // The agent source lives on whatever disk the checkout is on — here a USB
  // hard drive whose page cache is evicted under memory pressure. Reading ~170
  // files one after another costs one seek each (5–10 s cold, past the test
  // timeout); issuing them together lets the drive reorder the seeks (<1 s).
  async function registeredRoutes(): Promise<string[]> {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = `${dir}/${entry.name}`;
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.ts')) files.push(full);
      }
    };
    walk(AGENT_SRC);
    const sources = await Promise.all(files.map(file => readFile(file, 'utf8')));
    const routes: string[] = [];
    for (const source of sources) {
      for (const match of source.matchAll(
        /app\.(?:get|post|put|delete|patch)[^(]*\(\s*'([^']+)'/gu
      )) {
        routes.push(match[1]);
      }
    }
    return routes;
  }

  // Both `/a/:id/b` and an interpolated `/a/${x}/b` collapse to the same shape,
  // so a route with a parameter matches its registration.
  function shape(route: string): string {
    return route
      .replace(/\$\{[^}]*\}/gu, '*')
      .split('/')
      .map(segment => (segment.startsWith(':') || segment === '*' ? '*' : segment))
      .join('/');
  }

  it('calls only routes the agent registers', async () => {
    const registered = new Set((await registeredRoutes()).map(shape));
    const called = new Set(
      [...smoke.matchAll(/['`](\/(?:api|native)\/[^'`\s]*)['`]/gu)].map(match => shape(match[1]))
    );
    expect(called.size, 'no agent routes found in the harness').toBeGreaterThan(5);
    // Reported together, not one at a time: the first run of this check found
    // five wrong routes, and failing on the first would have hidden four.
    const missing = [...called].filter(route => !registered.has(route));
    expect(missing, 'called by the smoke harness but never registered').toEqual([]);
  });
});

describe('installer upgrade path', () => {
  it('keeps a stable AppId, without which upgrades install side by side', () => {
    const appId = /AppId=\{\{([0-9A-F-]+)/iu.exec(installer)?.[1];
    expect(appId).toBe('9E1FA1D4-6C3B-4A34-9D06-2B62E7C6A3F1');
  });

  it('closes the running application before replacing files', () => {
    expect(installer).toMatch(/CloseApplications=yes/u);
    expect(installer).toMatch(/function PrepareToInstall/u);
  });

  it('refuses to upgrade over a job in flight instead of killing it', () => {
    // FR-033: an update must not replace files while work is running.
    expect(installer).toMatch(/function AgentIsBusy/u);
    expect(installer).toMatch(/"busy":true/u);
    const prepare = installer.slice(installer.indexOf('function PrepareToInstall'));
    const busyGuard = prepare.indexOf('AgentIsBusy()');
    const kill = prepare.indexOf('taskkill');
    expect(busyGuard).toBeGreaterThan(-1);
    // The guard must come first, or the job is already dead by the time we ask.
    expect(busyGuard).toBeLessThan(kill);
  });

  it('waits for everything running out of the install folder before replacing files', () => {
    const prepare = installer.slice(installer.indexOf('function PrepareToInstall'));
    const kill = prepare.indexOf('taskkill');
    expect(prepare.indexOf('InstallFolderStillHeld()')).toBeGreaterThan(kill);
    // By folder, never by process tree: the host opens the browser, so a person's
    // browser -- and an installer started from it -- can be its children.
    expect(installer).toContain('$_.ExecutablePath.StartsWith($folder');
    expect(installer).not.toMatch(/taskkill[^'\n]*\/T\b/u);
  });

  it('registers autostart per-user and removes it on uninstall', () => {
    expect(installer).toContain('Root: HKCU; Subkey: "Software');
    expect(installer).toContain('CurrentVersion\\Run"');
    expect(installer).toMatch(/Flags: uninsdeletevalue/u);
  });

  it('leaves a way to start Soty again without the installer', () => {
    // Quitting from the tray, or a host that died, used to leave a Windows user
    // nothing to click but a fresh download of this installer.
    const icons = installer.slice(installer.indexOf('[Icons]'));
    expect(installer).toMatch(/^\[Icons\]$/mu);
    expect(icons).toMatch(/Name: "\{group\}\\Soty"; Filename: "\{app\}\\SotyAgentHost\.exe"/u);
    expect(icons).toMatch(
      /Name: "\{autodesktop\}\\Soty"; Filename: "\{app\}\\SotyAgentHost\.exe"/u
    );
  });

  it('stops the host on uninstall', () => {
    expect(installer).toMatch(/\[UninstallRun\]/u);
    expect(installer).toMatch(/taskkill \/IM SotyAgentHost\.exe/u);
  });

  it('never touches the per-user data directory', () => {
    // Only {app} is installed to and removed; %APPDATA%\\Soty is the user's.
    expect(installer).not.toMatch(/userappdata/iu);
  });

  it('names the artifact the release contract expects', () => {
    const base = RELEASE_ARTIFACT_NAME_WINDOWS.replace(/\.exe$/u, '').replace(
      /v\d+\.\d+\.\d+/u,
      'v__PRODUCT_VERSION__'
    );
    expect(installer).toContain(`OutputBaseFilename=${base}`);
  });

  it('signs only when the release is built signed', () => {
    // Off, nothing in the compile refers to a sign tool: the installer is
    // byte-for-byte the unsigned one it always was.
    const guarded = installer.match(/#ifdef SotySignTool\n([\s\S]*?)#endif/u);
    expect(guarded?.[1]).toMatch(/^SignTool=sotysign$/mu);
    expect(guarded?.[1]).toMatch(/^SignedUninstaller=yes$/mu);
    expect(installer.replace(guarded?.[0] ?? '', '')).not.toMatch(/^Sign/mu);
  });
});

describe('Authenticode signing in the pipeline', () => {
  const step = (name: string) => {
    const start = workflow.indexOf(`- name: ${name}\n`);
    expect(start, `step "${name}"`).toBeGreaterThan(-1);
    const next = workflow.indexOf('\n      - ', start + 1);
    return workflow.slice(start, next === -1 ? undefined : next);
  };

  it('is off unless a provider is named, and on for build-only runs too', () => {
    // The runner publishes the build-only run's installer (attachWindowsInstaller);
    // signing only publishing runs would ship it unsigned.
    expect(step('Decide whether this installer is signed')).toContain(
      "SOTY_WINDOWS_SIGNING: ${{ github.event_name == 'workflow_dispatch' && vars.SOTY_WINDOWS_SIGNING || 'off' }}"
    );
    expect(step('Decide whether this installer is signed')).not.toContain('inputs.publish');
    expect(step('Compile the publishable production installer')).toContain(
      "if: steps.signing.outputs.mode == 'off'"
    );
    for (const name of [
      'Fetch the pinned signing tool',
      'Sign the tray host and the payload',
      'Compile and sign the publishable production installer',
      'Verify the signatures'
    ]) {
      expect(step(name)).toContain("if: steps.signing.outputs.mode != 'off'");
    }
  });

  it('signs after the smoke and before the evidence the release manifest is built from', () => {
    const smoke = workflow.indexOf('- name: Unattended install, use and uninstall');
    const decide = workflow.indexOf('- name: Decide whether this installer is signed');
    const payload = workflow.indexOf('- name: Sign the tray host and the payload');
    const compile = workflow.indexOf(
      '- name: Compile and sign the publishable production installer'
    );
    const verify = workflow.indexOf('- name: Verify the signatures');
    const evidence = workflow.indexOf('- name: Record final Windows evidence');
    expect(smoke).toBeGreaterThan(-1);
    expect(decide).toBeGreaterThan(smoke);
    // The host is rebuilt with the production key just before; signing the
    // smoke build's host would be signing bytes that are thrown away.
    expect(decide).toBeGreaterThan(
      workflow.indexOf(
        '- name: Rebuild the publishable installer with the production entitlement key'
      )
    );
    expect(payload).toBeGreaterThan(decide);
    expect(compile).toBeGreaterThan(payload);
    expect(verify).toBeGreaterThan(compile);
    expect(evidence).toBeGreaterThan(verify);
  });

  it('lets ISCC sign the uninstaller and installer through the same script', () => {
    expect(step('Compile and sign the publishable production installer')).toContain(
      '/DSotySignTool'
    );
    expect(step('Compile and sign the publishable production installer')).toContain(
      '"/Ssotysign=$qnode$q $q%CD%\\scripts\\sign-windows-files.mjs$q --one $f"'
    );
  });

  it('gives the signing credentials to the signing steps and no others', () => {
    const steps = workflow.split(/\n {6}- name: /u).slice(1);
    const withSecrets = steps
      .filter(text => /secrets\.ES_/u.test(text))
      .map(text => text.slice(0, text.indexOf('\n')));
    expect(withSecrets).toEqual([
      'Decide whether this installer is signed',
      'Fetch the pinned signing tool',
      'Sign the tray host and the payload',
      'Compile and sign the publishable production installer',
      'Verify the signatures'
    ]);
  });
});

describe('every rendered placeholder is supplied', () => {
  it('loads and validates the tracked production web environment before building', () => {
    const environmentStep = workflow.indexOf('apps/web/.env.production');
    const agentEnvironment = workflow.indexOf('config/production.env');
    const sharedBuild = workflow.indexOf(
      'npm run build -w @video-compressor/shared',
      environmentStep
    );
    const validation = workflow.indexOf('node scripts/verify-web-env.mjs');
    const build = workflow.indexOf('npm run build', validation);

    expect(environmentStep).toBeGreaterThan(-1);
    expect(agentEnvironment).toBeGreaterThan(environmentStep);
    expect(sharedBuild).toBeGreaterThan(environmentStep);
    expect(validation).toBeGreaterThan(sharedBuild);
    expect(validation).toBeGreaterThan(environmentStep);
    expect(build).toBeGreaterThan(validation);
  });

  it('renders the hosted origin from tracked production config, not optional repository variables', () => {
    const render = workflow.slice(workflow.indexOf('Render the tray host configuration'));
    expect(render).toContain('test -n "$PUBLIC_SITE_ORIGIN"');
    expect(render).toContain('"PUBLIC_SITE_ORIGIN=$PUBLIC_SITE_ORIGIN"');
    expect(workflow).not.toContain('vars.PUBLIC_SITE_ORIGIN');
    expect(workflow).not.toContain('vars.AGENT_ENTITLEMENT_PUBLIC_KEY');
  });

  it('uses an isolated entitlement key for smoke and rebuilds with the production public key', () => {
    const generate = workflow.indexOf('Generate the isolated smoke entitlement key');
    const smoke = workflow.indexOf('SMOKE_ENTITLEMENT_PRIVATE_KEY');
    const rebuild = workflow.indexOf(
      'Rebuild the publishable installer with the production entitlement key'
    );
    const upload = workflow.indexOf('Upload the installer');

    expect(generate).toBeGreaterThan(-1);
    expect(smoke).toBeGreaterThan(generate);
    expect(rebuild).toBeGreaterThan(smoke);
    expect(upload).toBeGreaterThan(rebuild);
    expect(workflow.slice(rebuild, upload)).toContain('PRODUCTION_AGENT_ENTITLEMENT_PUBLIC_KEY');
    expect(workflow.slice(rebuild, upload)).toContain('verify-windows-package.mjs');
  });

  it('renders each __TOKEN__ the installer declares', () => {
    const tokens = new Set(installer.match(/__[A-Z0-9_]+__/gu) ?? []);
    expect(tokens.size).toBeGreaterThan(0);
    for (const token of tokens) {
      const name = token.replaceAll('_', '');
      // The workflow passes tokens as "NAME=value" to render-launcher.mjs.
      const key = token.slice(2, -2);
      expect(workflow, `${token} is never rendered`).toMatch(new RegExp(`"${key}=`, 'u'));
      expect(name.length).toBeGreaterThan(0);
    }
  });
});

describe('smoke harness covers the gates the release depends on', () => {
  const required = [
    'silent-install',
    'installed-layout',
    'autostart-run-key',
    'host-starts-agent',
    'advertised-capabilities',
    'compress-a-video',
    'transcribe-media',
    'render-landing-preview',
    'encoder-parity',
    'single-instance-lock',
    'crash-restart',
    'update-over-install',
    'kill-host-stops-agent',
    'silent-uninstall'
  ];

  it('runs every required check', () => {
    for (const id of required) {
      expect(smoke, `${id} is not covered`).toContain(`'${id}'`);
    }
  });

  it('upgrades from the published build and starts the host again', () => {
    // For a version not yet published the step used to find nothing and say n/a: no
    // release ever installed over an older one.
    const upgrade = smoke.slice(
      smoke.indexOf("check('update-over-install'"),
      smoke.indexOf("check('kill-host-stops-agent'")
    );
    expect(upgrade).toContain('downloadPreviousInstaller()');
    const old = upgrade.indexOf('runSilently(previous.file)');
    const over = upgrade.indexOf('runSilently(installer))');
    expect(old).toBeGreaterThan(-1);
    expect(over).toBeGreaterThan(old);
    // Held on purpose, so the wait is exercised every run rather than when a race is lost.
    expect(upgrade).toContain('holdInstallFolder()');
    expect(upgrade).toContain('Install folder wait ended with 0');
    expect(installer).toContain("Log('Install folder wait ended with '");
    // The installer kills the host; the checks after this one need a live one.
    expect(upgrade.slice(over)).toContain('startHost()');
    expect(upgrade.slice(over)).toContain('after.buildId !== meta.buildId');
  });

  it('upgrades from the newest release older than this build', () => {
    const tags = ['v1.8.1', 'v1.7.2', 'v1.10.0', 'v1.8.0', 'v1.9.0-rc.1', 'nightly', ''];
    expect(olderVersions(tags, '1.8.1')).toEqual(['1.8.0', '1.7.2']);
    expect(olderVersions(tags, '1.10.1')).toEqual(['1.10.0', '1.8.1', '1.8.0', '1.7.2']);
    expect(olderVersions(tags, '1.7.2')).toEqual([]);
    expect(
      downloadUrlFor('https://x/download/v1.8.1/Soty-v1.8.1-Windows-x64.exe', '1.8.1', '1.8.0')
    ).toBe('https://x/download/v1.8.0/Soty-v1.8.0-Windows-x64.exe');
  });

  it('orphans the agent instead of killing it, so the watchdog is what is tested', () => {
    // `taskkill /T` takes the whole tree, so the agent dies because taskkill
    // killed it — the gate passed no matter what the watchdog did, and for a
    // while the watchdog did nothing at all on Windows.
    const gate = smoke.slice(smoke.indexOf("check('kill-host-stops-agent'"));
    const kill = gate.slice(0, gate.indexOf('for (let attempt'));
    expect(kill).toContain('taskkill');
    expect(kill, 'the host must be killed alone, without /T').not.toContain("'/T'");
  });

  it('restarts the agent after any unexpected Windows process exit', () => {
    const exitHandler = trayApplication.slice(
      trayApplication.indexOf('private async void OnAgentExited'),
      trayApplication.indexOf('private async Task<InstalledRelease?>')
    );
    expect(exitHandler).toContain('exitCode == UpdateHandoffExitCode');
    expect(exitHandler).toContain('runtimeRestartAttempts < MaxRuntimeRestarts');
    expect(exitHandler).not.toContain('exitCode == RestartableExitCode');
  });

  it('treats a skipped check as a failed gate', () => {
    expect(smoke).toMatch(/skipped checks are failed gates/u);
  });

  it('prints the closed unverified-risk list on every run', () => {
    expect(smoke).toMatch(/UNVERIFIED_RISKS/u);
    for (const risk of ['smartscreen-flow', 'antivirus-quarantine', 'firewall-prompt']) {
      expect(smoke).toContain(risk);
    }
  });
});
