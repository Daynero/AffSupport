// The studio asks where to save the finished MP4 with a native save dialog.
// The dialog cannot be driven headlessly, so these stub the spawn and prove
// what is asked for and what comes back: the one chosen path, unchanged, and
// a cancel as no path at all.
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const processMock = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn() }));

vi.mock('node:child_process', () => ({
  spawn: processMock.spawn,
  execFile: processMock.execFile
}));

import { pickStudioMovie } from '../apps/agent/src/files/picker.js';

const realPlatform = process.platform;

interface FakeChild extends EventEmitter {
  stdout: EventEmitter;
  stderr: EventEmitter;
  kill: () => void;
}

function stubRun({ stdout = '', stderr = '', code = 0 } = {}) {
  const child = new EventEmitter() as FakeChild;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => undefined;
  processMock.spawn.mockReturnValueOnce(child);
  queueMicrotask(() => {
    if (stdout) child.stdout.emit('data', Buffer.from(stdout, 'utf8'));
    if (stderr) child.stderr.emit('data', Buffer.from(stderr, 'utf8'));
    child.emit('close', code);
  });
  return child;
}

function lastScript(): string {
  const call = processMock.spawn.mock.calls.at(-1);
  if (!call) throw new Error('spawn was not called');
  const args = call[1] as string[];
  return args.at(-1) ?? '';
}

beforeEach(() => {
  processMock.spawn.mockReset();
});

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform });
});

describe('studio movie destination on Windows', () => {
  beforeEach(() => Object.defineProperty(process, 'platform', { value: 'win32' }));

  it('asks with an MP4 save dialog and returns the one chosen file', async () => {
    stubRun({ stdout: 'C:\\Users\\Ada\\Відео\\Soty final.mp4\r\n' });
    await expect(pickStudioMovie(new AbortController().signal)).resolves.toBe(
      'C:\\Users\\Ada\\Відео\\Soty final.mp4'
    );
    const script = lastScript();
    expect(script).toContain('System.Windows.Forms.SaveFileDialog');
    expect(script).toContain("$dialog.Filter = 'MP4 video|*.mp4'");
    expect(script).toContain("$dialog.FileName = 'Soty.mp4'");
  });

  it('reads a cancel as no destination', async () => {
    stubRun();
    await expect(pickStudioMovie(new AbortController().signal)).resolves.toBeNull();
  });
});

describe('studio movie destination on macOS', () => {
  beforeEach(() => Object.defineProperty(process, 'platform', { value: 'darwin' }));

  it('asks for a file name and returns the path as chosen', async () => {
    stubRun({ stdout: '/Users/ada/Movies/Soty final.mp4\n' });
    await expect(pickStudioMovie(new AbortController().signal)).resolves.toBe(
      '/Users/ada/Movies/Soty final.mp4'
    );
    expect(lastScript()).toContain('choose file name');
    expect(lastScript()).toContain('default name "Soty.mp4"');
  });

  it('reads a cancel in any language as no destination', async () => {
    stubRun({ stderr: 'execution error: Користувач скасував. (-128)', code: 1 });
    await expect(pickStudioMovie(new AbortController().signal)).resolves.toBeNull();
  });

  it('asks nothing once the studio has given up waiting', async () => {
    const stop = new AbortController();
    stop.abort();
    await expect(pickStudioMovie(stop.signal)).resolves.toBeNull();
    expect(processMock.spawn).not.toHaveBeenCalled();
  });
});
