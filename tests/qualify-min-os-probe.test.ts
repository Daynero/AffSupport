import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import {
  RELEASE_ARTIFACT_ORIGIN,
  RELEASE_ARTIFACT_PATH_PREFIX
} from '../packages/shared/src/release.js';
import {
  artifactPrefix,
  compareVersions,
  declaredMinimums,
  highestMinimum,
  verdict
} from '../scripts/qualify/min-os-probe.mjs';

/**
 * The probe answers «does this package run on this macOS» for the release
 * machinery, so its three-valued verdict is the contract: a refusal is a
 * failure, an unobserved start is neither, and only a full observation passes.
 */

const LOAD_COMMANDS = `
Load command 9
      cmd LC_BUILD_VERSION
  cmdsize 32
 platform 1
    minos 15.5
      sdk 15.5
   ntools 1
Load command 10
      cmd LC_SOURCE_VERSION
  cmdsize 16
  version 0.0
`;

const LEGACY_LOAD_COMMANDS = `
Load command 8
      cmd LC_VERSION_MIN_MACOSX
  cmdsize 16
  version 10.15
      sdk 11.1
Load command 9
      cmd LC_SOURCE_VERSION
  cmdsize 16
  version 0.0
`;

const binary = (name: string, minimum: string, starts: boolean | null, timedOut = false) => ({
  name,
  minimum,
  starts,
  timedOut
});
const passing = [{ name: 'encode', required: true, ok: true }];
const answered = { ok: true, skipped: null };

describe('min-os probe', () => {
  it('compares dotted versions numerically, not as text', () => {
    expect(compareVersions('14.7.1', '15.5')).toBe(-1);
    expect(compareVersions('15.5', '15.5.0')).toBe(0);
    expect(compareVersions('15.10', '15.9')).toBe(1);
    expect(compareVersions('26.6.2', '15.5')).toBe(1);
  });

  it('reads the minimum a slice declares and not the source version beside it', () => {
    expect(declaredMinimums(LOAD_COMMANDS)).toEqual(['15.5']);
    expect(declaredMinimums(LEGACY_LOAD_COMMANDS)).toEqual(['10.15']);
    expect(highestMinimum(['13.0', '15.5', '13.5'])).toBe('15.5');
    expect(highestMinimum([])).toBeNull();
  });

  it('takes the download prefix from the shared release authority', async () => {
    const source = await readFile(
      new URL('../packages/shared/src/release.ts', import.meta.url),
      'utf8'
    );
    expect(artifactPrefix(source)).toBe(RELEASE_ARTIFACT_ORIGIN + RELEASE_ARTIFACT_PATH_PREFIX);
    expect(() => artifactPrefix('export const NOTHING = 1;')).toThrow(
      'MIN_OS_PROBE_RELEASE_AUTHORITY_UNREADABLE'
    );
  });

  it('calls a package usable only when everything was observed to work', () => {
    const result = verdict({
      osVersion: '14.7.1',
      binaries: [binary('node', '13.5', true), binary('ffmpeg', '15.5', true)],
      functional: passing,
      app: answered
    });
    expect(result).toMatchObject({
      declaredMinimum: '15.5',
      osBelowDeclaredMinimum: true,
      everyBinaryStarts: true,
      usable: true
    });
  });

  it('calls a refused binary a failure and names it', () => {
    const result = verdict({
      osVersion: '14.7.1',
      binaries: [binary('node', '13.5', true), binary('ffmpeg', '15.5', false)],
      functional: passing,
      app: answered
    });
    expect(result.usable).toBe(false);
    expect(result.binariesThatDoNotStart).toEqual(['ffmpeg']);
  });

  it('keeps an unobserved start and an unstarted app out of both answers', () => {
    const slow = verdict({
      osVersion: '26.6.2',
      binaries: [binary('ffmpeg', '15.5', null, true)],
      functional: passing,
      app: answered
    });
    expect(slow.usable).toBeNull();
    expect(slow.binariesNotObserved).toEqual(['ffmpeg']);
    expect(slow.binariesThatDoNotStart).toEqual([]);

    const busyPort = verdict({
      osVersion: '26.6.2',
      binaries: [binary('ffmpeg', '15.5', true)],
      functional: passing,
      app: { ok: false, skipped: 'port-in-use' }
    });
    expect(busyPort.appAnswers).toBeNull();
    expect(busyPort.usable).toBeNull();
  });

  it('fails on an app that was started and never answered, and on a required check', () => {
    expect(
      verdict({
        osVersion: '14.7.1',
        binaries: [binary('ffmpeg', '15.5', true)],
        functional: passing,
        app: { ok: false, skipped: null }
      }).usable
    ).toBe(false);
    const broken = verdict({
      osVersion: '14.7.1',
      binaries: [binary('ffmpeg', '15.5', true)],
      functional: [
        { name: 'encode', required: true, ok: false },
        { name: 'hardware', required: false, ok: false }
      ],
      app: answered
    });
    expect(broken.usable).toBe(false);
    expect(broken.requiredChecksFailed).toEqual(['encode']);
  });
});
