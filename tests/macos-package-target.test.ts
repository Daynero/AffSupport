import { removeTemporaryDirectory } from './support/temp-dir.js';
import { describeRequiring, requirePlatform } from './support/requires.js';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MACOS_PAYLOAD_FLOOR,
  validateMachOInspection,
  verifyMacosPayload
} from '../scripts/lib/macos-payload.mjs';

const valid = {
  platforms: ['1'],
  slices: ['x86_64'],
  minimums: ['13.0'],
  dependencies: ['/usr/lib/libSystem.B.dylib'],
  rpaths: []
};
describe('recursive macOS payload compatibility', () => {
  it('accepts requested slices and older deployment targets', () => {
    expect(() => validateMachOInspection({ ...valid, minimums: ['11.0'] }, 'x64')).not.toThrow();
    expect(() =>
      validateMachOInspection({ ...valid, slices: ['arm64', 'x86_64'] }, 'x64')
    ).not.toThrow();
  });
  it('refuses a foreign Apple platform despite a matching CPU and deployment number', () => {
    expect(() => validateMachOInspection({ ...valid, platforms: ['7'] }, 'x64')).toThrow(
      'PLATFORM'
    );
    expect(() => validateMachOInspection({ ...valid, platforms: [] }, 'x64')).toThrow('PLATFORM');
  });
  it('rejects a browser/helper or engine from the build host', () => {
    expect(() => validateMachOInspection({ ...valid, slices: ['arm64'] }, 'x64')).toThrow('ARCH');
  });
  it('rejects absent or too new deployment evidence', () => {
    expect(() => validateMachOInspection({ ...valid, minimums: ['14.0'] }, 'x64')).toThrow('OS');
    expect(() => validateMachOInspection({ ...valid, minimums: [] }, 'x64')).toThrow('OS');
    expect(() =>
      validateMachOInspection({ ...valid, slices: ['arm64'], minimums: [] }, 'arm64')
    ).toThrow('OS');
  });
  it('holds Apple silicon to the floor of its package, 13.5', () => {
    // Node asks for 13.5; the engines of macos-inputs-2 for 13.0.
    expect(MACOS_PAYLOAD_FLOOR).toEqual({ x64: '13.0', arm64: '13.5' });
    const arm64 = (minimums: string[]) =>
      validateMachOInspection({ ...valid, slices: ['arm64'], minimums }, 'arm64');
    for (const fits of [['13.0'], ['13.5'], ['12.0', '13.5'], ['11']])
      expect(() => arm64(fits)).not.toThrow();
    // The engines of macos-inputs-1 asked for 15.5: a pin taken back to that set raises
    // the floor of the package, and the update descriptor would follow it without a word.
    expect(() => arm64(['13.5', '15.5'])).toThrow(
      'MACOS_PAYLOAD_OS_UNSUPPORTED: asks for macOS 15.5, the floor is 13.5'
    );
    expect(() => arm64(['13.5.1'])).toThrow('the floor is 13.5');
    expect(() => arm64(['14.0'])).toThrow('the floor is 13.5');
    // Intel keeps its own: 13.0, not the arm64 one.
    expect(() => validateMachOInspection({ ...valid, minimums: ['13.5'] }, 'x64')).toThrow(
      'asks for macOS 13.5, the floor is 13.0'
    );
    expect(() => validateMachOInspection({ ...valid, minimums: ['13.0.1'] }, 'x64')).toThrow(
      'the floor is 13.0'
    );
  });
  it('refuses nonportable dependencies and unsafe runtime search paths', () => {
    expect(() =>
      validateMachOInspection({ ...valid, dependencies: ['/usr/local/lib/libfoo.dylib'] }, 'x64')
    ).toThrow('DEPENDENCY');
    expect(() =>
      validateMachOInspection(
        { ...valid, dependencies: ['/usr/lib/../../opt/homebrew/libfoo.dylib'] },
        'x64'
      )
    ).toThrow('DEPENDENCY');
    expect(() =>
      validateMachOInspection({ ...valid, rpaths: ['/System/Library/../../opt/local'] }, 'x64')
    ).toThrow('RPATH');
    expect(() =>
      validateMachOInspection({ ...valid, rpaths: ['/opt/homebrew/lib'] }, 'x64')
    ).toThrow('RPATH');
  });
});

// Real cross-compiled Mach-O fixtures prove the load-command parser, not just its validator.
describeRequiring(requirePlatform('darwin'), 'native payload inspection fixtures', () => {
  it('inspects actual target slices and deployment load commands without executing them', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'soty-macho-'));
    try {
      const source = path.join(directory, 'fixture.c');
      const library = path.join(directory, 'fixture.dylib');
      await writeFile(source, 'int fixture(void) { return 0; }\n');
      const sdk = execFileSync('xcrun', ['--sdk', 'macosx', '--show-sdk-path'], {
        encoding: 'utf8'
      }).trim();
      execFileSync('xcrun', [
        'clang',
        '-target',
        'x86_64-apple-macos13.0',
        '-isysroot',
        sdk,
        '-dynamiclib',
        source,
        '-o',
        library
      ]);
      expect(await verifyMacosPayload(directory, 'x64')).toMatchObject({
        target: 'macos-x64',
        nativeFileCount: 1,
        staticOnly: true
      });
      const foreignAddon = path.join(directory, 'foreign.node');
      await writeFile(foreignAddon, Buffer.from([0x7f, 0x45, 0x4c, 0x46]));
      await expect(verifyMacosPayload(directory, 'x64')).rejects.toThrow('NATIVE_MODULE_INVALID');
      await rm(foreignAddon);
      await expect(verifyMacosPayload(directory, 'arm64')).rejects.toThrow();
      execFileSync('xcrun', [
        'clang',
        '-target',
        'x86_64-apple-macos13.0',
        '-isysroot',
        sdk,
        '-dynamiclib',
        source,
        '-Wl,-rpath,@loader_path/../../outside',
        '-o',
        library
      ]);
      await expect(verifyMacosPayload(directory, 'x64')).rejects.toThrow('RPATH_EXTERNAL');
      execFileSync('xcrun', [
        'clang',
        '-target',
        'x86_64-apple-macos14.0',
        '-isysroot',
        sdk,
        '-dynamiclib',
        source,
        '-o',
        library
      ]);
      await expect(verifyMacosPayload(directory, 'x64')).rejects.toThrow('OS_UNSUPPORTED');
      // Apple silicon: the floor itself passes; a binary above it fails the build and is
      // named, as the engines of macos-inputs-1 (15.5) would be.
      for (const [deployment, fits] of [
        ['13.5', true],
        ['15.5', false]
      ] as const) {
        execFileSync('xcrun', [
          'clang',
          '-target',
          `arm64-apple-macos${deployment}`,
          '-isysroot',
          sdk,
          '-dynamiclib',
          source,
          '-o',
          library
        ]);
        if (fits)
          expect(await verifyMacosPayload(directory, 'arm64')).toMatchObject({
            target: 'macos-arm64',
            nativeFileCount: 1
          });
        else
          await expect(verifyMacosPayload(directory, 'arm64')).rejects.toThrow(
            'MACOS_PAYLOAD_OS_UNSUPPORTED: asks for macOS 15.5, the floor is 13.5: fixture.dylib'
          );
      }
    } finally {
      await removeTemporaryDirectory(directory);
    }
  });
});
