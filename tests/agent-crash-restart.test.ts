import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planCrashResume, settleCrashResume } from '../apps/agent/src/queue/crash-resume.js';
import { describeRequiring, requirePlatform } from './support/requires.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'soty-crash-'));
});
afterEach(async () => {
  await removeTemporaryDirectory(root);
});

const file = (name: string) => path.join(root, `${name}.json`);
const save = (name: string, jobs: unknown[]) => writeFile(file(name), JSON.stringify({ jobs }));
const plan = (restarted = true) =>
  planCrashResume({
    restarted,
    states: {
      compression: file('compression'),
      transcription: file('transcription'),
      stitcher: file('stitcher')
    },
    memoryFile: file('memory')
  });

describe('work goes on after the agent stopped by itself', () => {
  it('starts the running job first, then the waiting ones, and nothing else', async () => {
    await save('compression', [
      { id: 'done', status: 'completed' },
      { id: 'waits', status: 'queued' },
      { id: 'ran', status: 'processing' },
      { id: 'not-started', status: 'ready' }
    ]);
    await save('stitcher', [{ id: 'stitch', status: 'running' }]);
    expect(await plan()).toEqual({
      compression: ['ran', 'waits'],
      transcription: [],
      stitcher: ['stitch']
    });
  });

  it('starts nothing when a person opened Soty', async () => {
    await save('compression', [{ id: 'ran', status: 'processing' }]);
    expect((await plan(false)).compression).toEqual([]);
  });

  it('gives a file that was running when the agent died one more try, not a loop', async () => {
    const jobs = [
      { id: 'poison', status: 'processing' },
      { id: 'waits', status: 'queued' }
    ];
    await save('compression', jobs);
    expect((await plan()).compression).toEqual(['poison', 'waits']);
    await settleCrashResume(file('memory'));
    expect((await plan()).compression).toEqual(['waits']);
  });

  it('keeps the plan when the agent dies again before carrying it out', async () => {
    await save('compression', [{ id: 'ran', status: 'processing' }]);
    await plan();
    await save('compression', [{ id: 'ran', status: 'interrupted' }]);
    expect((await plan()).compression).toEqual(['ran']);
  });

  it('leaves a queue the person paused where it stands', async () => {
    await save('transcription', [
      { id: 'ran', status: 'processing', paused: true },
      { id: 'waits', status: 'queued' }
    ]);
    expect((await plan()).transcription).toEqual([]);
  });

  it('survives missing and damaged files', async () => {
    await writeFile(file('compression'), '{"jobs":[');
    await writeFile(file('memory'), 'nonsense');
    expect(await plan()).toEqual({ compression: [], transcription: [], stitcher: [] });
  });
});

describe('both hosts bring the agent back by the same rules', () => {
  it('names the same pauses', async () => {
    const swift = await readFile('packaging/MenuBar/AgentRestart.swift', 'utf8');
    const windows = await readFile('packaging/windows/SotyAgentHost/AgentRestart.cs', 'utf8');
    const numbers = (text: string) => [...text.matchAll(/\d+/gu)].map(match => Number(match[0]));
    const swiftPauses = /pauses[^=\n]*=\s*\[([^\]]+)\]/u.exec(swift)?.[1] ?? '';
    expect(numbers(swiftPauses)).toEqual([1, 5, 30, 120, 300]);
    const windowsPauses = /Pauses\s*=[^[{]*[[{]([^\]}]+)[\]}]/u.exec(windows)?.[1] ?? '';
    expect(numbers(windowsPauses)).toEqual([1, 5, 30, 120, 300]);
  });
});

describeRequiring(requirePlatform('darwin'), 'the macOS restart rules, with a real kill -9', () => {
  it('paces the restarts and sweeps what a killed agent left running', () => {
    const binary = path.join(root, 'restart');
    execFileSync('nice', [
      ...['-n', '15', 'swiftc', '-j', '1'],
      'packaging/MenuBar/AgentRestart.swift',
      'packaging/MenuBar/Tests/AgentRestart/main.swift',
      ...['-o', binary]
    ]);
    expect(execFileSync(binary, { encoding: 'utf8', timeout: 60_000 }).trim()).toBe('ok');
  }, 240_000);
});
