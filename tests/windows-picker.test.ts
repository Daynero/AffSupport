// Verifies the win32 PowerShell picker branch: exact spawn arguments, script
// contents, output parsing and Cancel semantics — everything that can be
// proven with a stubbed spawn. PowerShell itself cannot run on this machine,
// so the dialogs must additionally be checked live on Windows once
// (docs/WINDOWS.md, "What requires a Windows machine").
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const processMock = vi.hoisted(() => ({
  spawn: vi.fn(),
  execFile: vi.fn()
}));

vi.mock('node:child_process', () => ({
  spawn: processMock.spawn,
  execFile: processMock.execFile
}));

import {
  selectDirectoryIntakeFolder,
  selectLandingFolders,
  selectLandingPreviewFolder,
  selectLandingZips,
  selectOutputFolder,
  selectTranscribeMedia,
  selectVideos
} from '../apps/agent/src/files/picker.js';
import { setAgentLanguage } from '../apps/agent/src/interface-language/words.js';

describe('Windows directory intake picker', () => {
  it('uses a single folder dialog and preserves cancellation', async () => {
    stubPickerRun({ stdout: 'C:\\Users\\Ada\\Project\r\n' });
    await expect(selectDirectoryIntakeFolder()).resolves.toBe('C:\\Users\\Ada\\Project');
    expect(lastSpawnCall().args[4]).toContain('Choose a folder to add to the team workspace');
    stubPickerRun();
    await expect(selectDirectoryIntakeFolder()).resolves.toBeNull();
  });
});

describe('the language of the dialogs', () => {
  afterEach(() => setAgentLanguage(() => 'en'));

  it('is asked at the moment a dialog opens', async () => {
    let language: 'en' | 'uk' = 'en';
    setAgentLanguage(() => language);
    language = 'uk';
    stubPickerRun();
    await selectVideos();
    expect(lastSpawnCall().args[4]).toContain("$dialog.Title = 'Виберіть відео для стиснення'");
    expect(lastSpawnCall().args[4]).toContain("$dialog.Filter = 'Відео (*.mp4;");
  });
});

const realPlatform = process.platform;

function setPlatform(platform: NodeJS.Platform) {
  Object.defineProperty(process, 'platform', { value: platform });
}

interface FakeChild extends EventEmitter {
  stdout: EventEmitter;
  stderr: EventEmitter;
}

function stubPickerRun({ stdout = '', stderr = '', code = 0 } = {}) {
  const child = new EventEmitter() as FakeChild;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  processMock.spawn.mockReturnValueOnce(child);
  queueMicrotask(() => {
    if (stdout) child.stdout.emit('data', Buffer.from(stdout, 'utf8'));
    if (stderr) child.stderr.emit('data', Buffer.from(stderr, 'utf8'));
    child.emit('close', code);
  });
  return child;
}

function lastSpawnCall() {
  const call = processMock.spawn.mock.calls.at(-1);
  if (!call) throw new Error('spawn was not called');
  return { command: call[0] as string, args: call[1] as string[], options: call[2] };
}

beforeEach(() => {
  processMock.spawn.mockReset();
  setPlatform('win32');
});

afterEach(() => {
  setPlatform(realPlatform);
});

describe('Windows video picker', () => {
  it('spawns a non-interactive STA PowerShell with a multi-select OpenFileDialog', async () => {
    stubPickerRun({ stdout: 'C:\\Videos\\a.mp4\r\nC:\\Videos\\Ölçüm раз.mov\r\n' });
    await expect(selectVideos()).resolves.toEqual([
      'C:\\Videos\\a.mp4',
      'C:\\Videos\\Ölçüm раз.mov'
    ]);

    const { command, args, options } = lastSpawnCall();
    expect(path.win32.basename(command)).toBe('powershell.exe');
    expect(args.slice(0, 4)).toEqual(['-NoProfile', '-NonInteractive', '-STA', '-Command']);
    expect(options).toMatchObject({ shell: false, windowsHide: true });

    const script = args[4];
    expect(script).toContain('System.Windows.Forms.OpenFileDialog');
    expect(script).toContain('$dialog.Multiselect = $true');
    expect(script).toContain("$ErrorActionPreference = 'Stop'");
    expect(script).toContain('$owner.TopMost = $true');
    expect(script).toContain('$owner.Opacity = 0');
    // Shown before the dialog: the hidden-console STARTUPINFO state is spent on
    // the invisible owner, not on the dialog's first ShowWindow.
    expect(script.indexOf('$owner.Show()')).toBeLessThan(script.indexOf('$dialog.ShowDialog'));
    expect(script).toContain('$dialog.ShowDialog($owner)');
    expect(script).toContain('$dialog.Dispose(); $owner.Dispose()');
    expect(script).toContain("$dialog.Title = 'Select videos to compress'");
    // Video extension filter mirrors SUPPORTED_VIDEO_EXTENSIONS in queue/queue.ts.
    expect(script).toContain(
      "$dialog.Filter = 'Videos (*.mp4;*.mov;*.m4v;*.mkv;*.webm;*.avi;*.mpg;*.mpeg;*.mts;*.m2ts)" +
        '|*.mp4;*.mov;*.m4v;*.mkv;*.webm;*.avi;*.mpg;*.mpeg;*.mts;*.m2ts' +
        "|All files (*.*)|*.*'"
    );
    // UTF-8 output so unicode paths survive the pipe.
    expect(script).toContain('[Console]::OutputEncoding = [System.Text.Encoding]::UTF8');
  });

  it('preserves a Unicode path when stdout splits a UTF-8 character', async () => {
    const child = stubPickerRun();
    const bytes = Buffer.from('C:\\Videos\\відео.mp4\r\n');
    const split = bytes.indexOf(Buffer.from('в')) + 1;
    // Feed before the queued close event.
    const pending = selectVideos();
    child.stdout.emit('data', bytes.subarray(0, split));
    child.stdout.emit('data', bytes.subarray(split));
    await expect(pending).resolves.toEqual(['C:\\Videos\\відео.mp4']);
  });

  it('keeps paths containing spaces intact', async () => {
    stubPickerRun({ stdout: 'C:\\Users\\Ада Сміт\\My Videos\\final cut.mp4\r\n' });
    await expect(selectVideos()).resolves.toEqual([
      'C:\\Users\\Ада Сміт\\My Videos\\final cut.mp4'
    ]);
  });

  it('ignores blank lines rather than returning empty selections', async () => {
    stubPickerRun({ stdout: '\r\nC:\\Videos\\a.mp4\r\n\r\n' });
    await expect(selectVideos()).resolves.toEqual(['C:\\Videos\\a.mp4']);
  });

  it('resolves to an empty list when the user cancels (no output, exit 0)', async () => {
    stubPickerRun({ stdout: '' });
    await expect(selectVideos()).resolves.toEqual([]);
  });

  it('rejects with the picker failure message on a non-zero exit', async () => {
    stubPickerRun({ stderr: 'Add-Type : assembly load failure', code: 1 });
    await expect(selectVideos()).rejects.toThrow('NATIVE_PICKER_UNAVAILABLE');
  });
});

describe('Windows transcription and landing pickers', () => {
  it('filters transcription media by the shared audio+video extension list', async () => {
    stubPickerRun({ stdout: 'C:\\Media\\talk.m4a\r\n' });
    await expect(selectTranscribeMedia()).resolves.toEqual(['C:\\Media\\talk.m4a']);
    const script = lastSpawnCall().args[4];
    expect(script).toContain("$dialog.Title = 'Select audio or video to transcribe'");
    for (const pattern of ['*.mp4', '*.mp3', '*.wav', '*.flac', '*.opus', '*.aif']) {
      expect(script).toContain(pattern);
    }
  });

  it('filters landing archives to *.zip', async () => {
    stubPickerRun({ stdout: 'C:\\Landings\\promo.zip\r\n' });
    await expect(selectLandingZips()).resolves.toEqual(['C:\\Landings\\promo.zip']);
    const script = lastSpawnCall().args[4];
    expect(script).toContain('ZIP archives (*.zip)');
  });

  it('picks a landing folder through FolderBrowserDialog (single selection)', async () => {
    stubPickerRun({ stdout: 'C:\\Landings\\my-landing\r\n' });
    await expect(selectLandingFolders()).resolves.toEqual(['C:\\Landings\\my-landing']);
    const script = lastSpawnCall().args[4];
    expect(script).toContain('System.Windows.Forms.FolderBrowserDialog');
    expect(script).toContain("$dialog.Description = 'Choose a landing folder'");
  });

  it('picks one recursive landing-preview catalogue folder', async () => {
    stubPickerRun({ stdout: 'G:\\My Drive\\Landings\r\n' });
    await expect(selectLandingPreviewFolder()).resolves.toBe('G:\\My Drive\\Landings');
    const script = lastSpawnCall().args[4];
    expect(script).toContain('System.Windows.Forms.FolderBrowserDialog');
    expect(script).toContain("$dialog.Description = 'Choose a folder that contains landings'");
  });
});

describe('Windows output folder picker', () => {
  it('returns the selected folder', async () => {
    stubPickerRun({ stdout: 'C:\\Users\\roman\\Videos\\out\r\n' });
    await expect(selectOutputFolder()).resolves.toBe('C:\\Users\\roman\\Videos\\out');
    const script = lastSpawnCall().args[4];
    expect(script).toContain('System.Windows.Forms.FolderBrowserDialog');
    expect(script).toContain('$dialog.ShowNewFolderButton = $true');
  });

  it('returns null when the folder dialog is cancelled', async () => {
    stubPickerRun({ stdout: '' });
    await expect(selectOutputFolder()).resolves.toBeNull();
  });

  it('rejects with the folder failure message on a non-zero exit', async () => {
    stubPickerRun({ code: 1 });
    await expect(selectOutputFolder()).rejects.toThrow('NATIVE_PICKER_UNAVAILABLE');
  });
});
