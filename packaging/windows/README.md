# Soty Host (Windows)

C#/.NET 8 WinForms tray application mirroring the macOS menu-bar launcher
(`packaging/Launcher.swift`). It owns the single-instance lock, spawns the bundled
Node agent with the packaged environment, brings it back whenever it stops by itself,
monitors installed updates, and exposes Open Soty / Quit from the notification area.

## Expected install layout

The host resolves everything relative to its own executable directory (the analogue of
the macOS bundle's `Contents/Resources`). An installer must produce:

```
<installDir>/
  SotyAgentHost.exe          # this project (plus its .NET files unless single-file)
  release.json                 # scripts/release-meta.mjs --json output
  runtime/
    node.exe                   # portable win-x64 Node.js
    bin/
      ffmpeg.exe               # approved static win-x64 builds
      ffprobe.exe
      whisper-cli.exe
    models/
      ggml-silero-v5.1.2.bin   # VAD model (required)
      ggml-large-v3.bin        # optional; downloaded on first use when absent
  agent/
    dist/index.js              # apps/agent build (entry point)
    package.json
    node_modules/              # production deps, staged by scripts/stage-agent-runtime.mjs
    production-dependencies.json
    browser-runtime.json       # exact bundled preview-browser executable path
    browser/
      chromium-headless-shell/ # Playwright-pinned local landing renderer + license
  web/
    dist/                      # apps/web build, served by the agent at /local
```

This mirrors `packaging/Launcher.swift` (`Resources/runtime/node`, `runtime/bin/*`,
`agent/dist/index.js`) and `scripts/package-mac.sh` lines 38–65. The host itself only
requires `runtime/node.exe`, `runtime/bin/ffmpeg.exe`, and `runtime/bin/ffprobe.exe` to
exist before spawning (same preflight as the Swift launcher); the agent finds the rest
relative to its own directory.

## Rendering the config

`SotyAgentHost/HostConfig.template.cs` carries the same `__TOKEN__` placeholders as
`Launcher.swift` and is rendered by the existing `scripts/render-launcher.mjs`
(string replace + unresolved-placeholder check). The rendered `HostConfig.cs` is
gitignored; the build fails with a clear error if it is missing.

From the repository root:

```sh
node scripts/render-launcher.mjs \
  packaging/windows/SotyAgentHost/HostConfig.template.cs \
  packaging/windows/SotyAgentHost/HostConfig.cs \
  "AGENT_PORT=43120" \
  "APP_NAME=Soty" \
  "INSTANCE_LOCK_NAME=local-video-compressor-agent.lock" \
  "SUPPORT_DIRECTORY_NAME=Soty" \
  "PUBLIC_SITE_ORIGIN=$PUBLIC_SITE_ORIGIN" \
  "APP_VERSION=$(node scripts/release-meta.mjs product-version)" \
  "BUILD_NUMBER=$(node scripts/release-meta.mjs build-number)" \
  "BUILD_ID=$(node scripts/release-meta.mjs build-id)" \
  "API_VERSION=$(node scripts/release-meta.mjs api-version)" \
  "RELEASE_CHANNEL=$(node scripts/release-meta.mjs release-channel)" \
  "SOURCE_REVISION=$(git rev-parse HEAD)" \
  "AGENT_ENTITLEMENT_PUBLIC_KEY=$AGENT_ENTITLEMENT_PUBLIC_KEY"
```

The token list is identical to the `render-launcher.mjs` invocation in
`scripts/package-mac.sh`. The renderer escapes `\` and `"` for string literals, which is
valid C# escaping too — keep every placeholder inside a regular `"..."` literal in the
template (never a verbatim `@"..."` string). `AGENT_PORT` and `API_VERSION` render as
bare integers.

## Building the host by hand (compile check)

Compiles on any OS thanks to `<EnableWindowsTargeting>true</EnableWindowsTargeting>`
(running it requires Windows). No NuGet dependencies beyond the BCL/WinForms SDK packs.

```sh
# Debug/CI compile check (works on macOS/Linux):
dotnet build packaging/windows/SotyAgentHost -c Release

# Framework-dependent publish (requires .NET 8 Desktop Runtime on the target machine):
dotnet publish packaging/windows/SotyAgentHost -c Release -r win-x64 --self-contained false

# Self-contained single file (no runtime prerequisite, ~150 MB):
dotnet publish packaging/windows/SotyAgentHost -c Release -r win-x64 \
  --self-contained true /p:PublishSingleFile=true
```

The loopback health-client regression runs the actual C# client on any OS with
.NET 8, using a local HTTP fixture and an unavailable default proxy:

```sh
dotnet run --project tests/windows-host-health/WindowsHostHealth.csproj
```

This proves the native client reaches loopback without inheriting a system proxy.
It does not replace packaged Windows acceptance or exercise the WinForms error dialog.

## Behavioral differences vs. the macOS launcher

- **Update handoff.** On macOS the launcher polls `release.json` inside its own bundle,
  and relaunches itself (`AGENT_UPDATE_HANDOFF=1`) once the agent is not `busy`. On
  Windows a running `.exe` is locked, so **the installer owns file replacement**: it
  must stop the host, replace files, and start the new host. The `release.json` monitor
  and the `AGENT_UPDATE_HANDOFF` wait-for-lock loop are still ported and act as a safety
  net for payload-only updates (agent/, web/, release.json swapped under a running host)
  and to guarantee a clean stop/start sequence for the installer.
- **Termination.** macOS sends SIGTERM to the Node child; Windows has no SIGTERM for
  windowless processes, so the host uses `Process.Kill(entireProcessTree: true)`. The
  agent additionally watches its parent PID and exits if the host disappears, so the
  host must stay the agent's direct parent (it does).
- **Restart after a crash.** Any exit except 76 (update handoff) is answered with a quiet
  restart after 1, 5, 30, 120 and then every 300 seconds; ten minutes of steady work start
  the pauses over. The rules live in `SotyAgentHost/AgentRestart.cs` and are the same as in
  `packaging/MenuBar/AgentRestart.swift`: change both. A window appears only for a Soty that
  was never ready in this run and was opened by a person. Before the restart the host ends
  what the dead agent left running out of `runtime/`. The new agent gets
  `AGENT_START_REASON=restart` and goes on with its queues.
- **Quit guard.** The tray Quit action probes `/health` and asks for confirmation when
  `busy` is true instead of quitting unconditionally.
- **Installed-location guard.** The macOS "move to /Applications" DMG check has no
  Windows counterpart; the installer controls the location. Not ported.
- **Finder integration.** The Finder Sync extension, the image-conversion service
  provider, and the `/native/media-actions` polling (authenticated with
  `X-Soty-Native-Token`) are macOS-only. A Windows counterpart would be an Explorer
  shell extension; consciously out of scope for this host. The host still generates
  `AGENT_NATIVE_TOKEN` (two concatenated uppercase UUIDv4 strings from a CSPRNG, same
  shape and entropy as the Swift launcher) because the agent requires it at startup.
- **Sibling termination.** When a stale different-build host holds the lock, macOS asks
  the other bundle instances to terminate; Windows kills sibling `SotyAgentHost.exe`
  processes started from the same path, then enters the same 12-second handoff loop.

## Building the installer

The installer is built entirely by `.github/workflows/release-windows.yml` on a
`windows-2022` runner — see `docs/WINDOWS.md`. Nothing here needs a Windows
machine, and no file is uploaded from a maintainer's computer.

The workflow renders `HostConfig.cs`, publishes this project, stages the
runtime payload, compiles the Inno Setup installer, verifies the package and
runs the unattended smoke harness.

**Authenticode signing is a deliberate non-goal** for this release: the build
ships unsigned. This policy is independent of macOS Developer ID signing and
notarization. SmartScreen warnings retain their on-screen guidance in the
download dialog.

## Still open

- [ ] The five behaviours in the unverified-risk table (`docs/WINDOWS.md`) need
      one human pass on real Windows before the first public release.

FFmpeg 7.1.1 and x264 are now built from pinned sources in CI. Run
`node scripts/fetch-windows-inputs.mjs --verify-only` from any supported build
host to verify every downloadable input before starting the Windows workflow.

## Start Soty when I sign in

The host, not the installer, owns `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\Soty`
(`LoginItem.cs`). It runs as the signed-in person, so the value lands in their hive even when
the installer was elevated with another account's credentials. On every start the lock owner
applies the person's choice from `%APPDATA%\Soty\login-item.json` (absent = on for `stable`,
off for beta/dev) and writes the value as `"<install>\SotyAgentHost.exe" --login`; every 3 s it
applies a new choice from the page and reports what Windows says in `login-item-state.json`.
Task Manager → Startup apps keeps the Run value and marks it in `StartupApproved\Run`; the host
reads that as `blocked` and never overrides it. The agent gets `AGENT_LOGIN_ITEM=1` and
`AGENT_START_REASON` (`login` / `manual` / `update` / `install`), serves
`GET/POST /api/login-item`, and writes `startReason` into the `boot:started` journal record.
The macOS twin is `packaging/MenuBar/LoginItem.swift` (SMAppService.mainApp).
