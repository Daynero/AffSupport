; Soty Agent — Inno Setup installer template.
;
; Rendering (the same generic string replacer the mac launcher uses):
;   node scripts/render-launcher.mjs packaging/windows-installer.iss \
;     release/windows/installer.generated.iss \
;     "PRODUCT_VERSION=$(node scripts/release-meta.mjs product-version)" \
;     "BUILD_ID=$(node scripts/release-meta.mjs build-id)" \
;     "AGENT_PORT=43120"
;
; Filesystem inputs deliberately arrive as ISCC preprocessor defines instead of
; placeholders: render-launcher.mjs escapes backslashes (it targets Swift string
; literals), which would corrupt Windows paths. Compile with:
;   iscc /DStageDir=C:\path\to\release\windows\stage ^
;        /DHostDir=C:\path\to\host\publish ^
;        release\windows\installer.generated.iss
;
;   StageDir — output of scripts/stage-windows-runtime.mjs
;   HostDir  — `dotnet publish` output containing SotyAgentHost.exe (tray host)
;
; Authenticode signing is a deliberate non-goal: the build ships unsigned,
; matching the macOS build's ad-hoc signature and no notarization. SmartScreen
; warnings are handled by first-run guidance on the download page.
;
; The output file name must equal RELEASE_ARTIFACT_NAME_WINDOWS in
; packages/shared/src/release.ts (Soty-v<version>-Windows-x64.exe); CI fails the
; build otherwise.

#ifndef StageDir
  #error Pass /DStageDir=<path to release/windows/stage> to iscc
#endif
#ifndef HostDir
  #error Pass /DHostDir=<path to the SotyAgentHost dotnet publish directory> to iscc
#endif

[Setup]
; AppId identifies the product across upgrades. NEVER change it, or installs
; stop upgrading in place. (Doubled first brace is Inno constant-escaping.)
AppId={{9E1FA1D4-6C3B-4A34-9D06-2B62E7C6A3F1}
AppName=Soty
AppVersion=__PRODUCT_VERSION__
AppVerName=Soty __PRODUCT_VERSION__
AppPublisher=Soty
VersionInfoVersion=__PRODUCT_VERSION__
; Full immutable build identity (PRODUCT_VERSION+BUILD_NUMBER), for diagnostics.
VersionInfoTextVersion=__BUILD_ID__
DefaultDirName={autopf}\Soty
DefaultGroupName=Soty
DisableProgramGroupPage=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputBaseFilename=Soty-v__PRODUCT_VERSION__-Windows-x64
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
; Installing into {autopf} requires elevation. Nothing per-user is written from here:
; an elevation with another account's credentials makes HKCU THAT account's, which is
; how the Run value used to land with the administrator instead of the person who uses
; Soty. The tray host writes it, as that person (LoginItem.cs).
PrivilegesRequired=admin
UninstallDisplayName=Soty
CloseApplications=yes
; Setup speaks Windows' own display language, English for any but these two, and never asks.
LanguageDetectionMethod=uilanguage
ShowLanguageDialog=no

; This file starts with a UTF-8 byte order mark, which ISCC needs to read the Cyrillic below;
; render-launcher.mjs carries it into the generated script.
[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "uk"; MessagesFile: "compiler:Languages\Ukrainian.isl"

[CustomMessages]
en.DesktopShortcut=Create a desktop shortcut
uk.DesktopShortcut=Створити ярлик на робочому столі
en.StartSoty=Start Soty
uk.StartSoty=Запустити Soty
en.StillWorking=Soty is still working on something. Let the current job finish (or cancel it from the Soty window), then run this installer again.
uk.StillWorking=Soty ще працює над завданням. Дочекайтеся його завершення (або скасуйте у вікні Soty) і запустіть інсталятор ще раз.
en.NotClosed=Soty could not be closed. Quit it from the tray icon (or restart the computer), then run this installer again.
uk.NotClosed=Не вдалося закрити Soty. Вийдіть із програми через значок біля годинника (або перезавантажте комп’ютер) і запустіть інсталятор ще раз.

[Files]
; Everything scripts/stage-windows-runtime.mjs laid out: runtime\node.exe,
; runtime\bin\*.exe, runtime\models, agent\, web\dist, licenses, release.json.
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion
; The compiled tray host (packaging/windows/, built with `dotnet publish`).
Source: "{#HostDir}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Tasks]
Name: "desktopicon"; Description: "{cm:DesktopShortcut}"

[Icons]
; Without a shortcut the only way back to a Soty someone quit from the tray, or
; one that died, was to download and run this installer again (2026-11-17).
; Inno removes both on uninstall.
Name: "{group}\Soty"; Filename: "{app}\SotyAgentHost.exe"
Name: "{autodesktop}\Soty"; Filename: "{app}\SotyAgentHost.exe"; Tasks: desktopicon

; No [Registry] section. "Start Soty when I sign in" belongs to the tray host: it runs as
; the signed-in person, writes HKCU\...\Run "Soty" = "<app>\SotyAgentHost.exe" --login on
; its first start (on by default), and removes it when the person turns it off on the site
; or in the tray. An installer that wrote the value itself would put it back on every
; upgrade, over the person's choice.

[Run]
; Start the tray host right after installation finishes - as the person who ran the
; installer, not elevated: everything it writes (the Run value, Soty's data) is theirs.
Filename: "{app}\SotyAgentHost.exe"; Parameters: "--after-install"; Description: "{cm:StartSoty}"; \
  Flags: nowait postinstall skipifsilent runasoriginaluser

[UninstallRun]
; Stop the tray host before files are removed. The host is responsible for
; terminating the node agent it supervises when it exits.
Filename: "{cmd}"; Parameters: "/C taskkill /IM SotyAgentHost.exe /F"; \
  Flags: runhidden; RunOnceId: "StopSotyAgentHost"

[Code]
// Asks the running agent whether it is mid-job. Returns True only when it
// positively reports busy; an unreachable agent means nothing is running.
function AgentIsBusy(): Boolean;
var
  WinHttp: Variant;
  Body: String;
begin
  Result := False;
  try
    WinHttp := CreateOleObject('WinHttp.WinHttpRequest.5.1');
    WinHttp.SetTimeouts(2000, 2000, 2000, 2000);
    WinHttp.Open('GET', 'http://127.0.0.1:__AGENT_PORT__/health', False);
    WinHttp.Send();
    if WinHttp.Status = 200 then
    begin
      Body := WinHttp.ResponseText;
      Result := Pos('"busy":true', Body) > 0;
    end;
  except
    // No agent listening, or it answered nothing usable: nothing to interrupt.
    Result := False;
  end;
end;

// The tray host is not the only process that runs out of the install folder: its
// node agent outlives it by a second or so, and a file it holds cannot be
// replaced. Waits for them, then stops what is left. Only processes started from
// this folder -- never the host's process tree, which can hold a browser the host
// opened, and this installer with it.
function InstallFolderStillHeld(): Boolean;
var
  ResultCode: Integer;
  Folder, Script: String;
begin
  Folder := ExpandConstant('{app}') + '\';
  StringChangeEx(Folder, '''', '''''', True);
  Script :=
    '$folder = ''' + Folder + '''; ' +
    'foreach ($attempt in 1..60) { ' +
    '$held = @(Get-CimInstance Win32_Process | Where-Object { ' +
    '$_.ExecutablePath -and $_.ExecutablePath.StartsWith($folder, ''OrdinalIgnoreCase'') }); ' +
    'if ($held.Count -eq 0) { exit 0 }; ' +
    // Five seconds for the agent to close by itself, which keeps its state tidy.
    'if ($attempt -gt 20) { $held | ForEach-Object { ' +
    'Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } }; ' +
    'Start-Sleep -Milliseconds 250 }; exit 3';
  // Only an explicit «still held» stops the install: where PowerShell cannot run,
  // it goes on as it did before.
  Result := Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
    '-NoProfile -NonInteractive -Command "' + Script + '"', '',
    SW_HIDE, ewWaitUntilTerminated, ResultCode) and (ResultCode = 3);
  // The one trace that the wait ran at all: the Windows smoke reads it.
  Log('Install folder wait ended with ' + IntToStr(ResultCode));
end;

// An upgrade must not replace files under a running host — and must never
// interrupt work in progress. If the agent reports a job in flight, the install
// stops with an explanation instead of killing it.
// The Run value is the host's, written as the person who uses Soty. On uninstall it is
// removed for the account the uninstaller runs as; a value left for another account points
// at a file that is gone and Windows skips it.
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usPostUninstall then
    RegDeleteValue(HKEY_CURRENT_USER, 'Software\Microsoft\Windows\CurrentVersion\Run', 'Soty');
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
begin
  if AgentIsBusy() then
  begin
    Result := CustomMessage('StillWorking');
    Exit;
  end;
  Exec(ExpandConstant('{cmd}'), '/C taskkill /IM SotyAgentHost.exe /F', '',
    SW_HIDE, ewWaitUntilTerminated, ResultCode);
  if InstallFolderStillHeld() then
  begin
    Result := CustomMessage('NotClosed');
    Exit;
  end;
  Result := '';
end;
