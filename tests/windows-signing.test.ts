import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  codeSignToolArguments,
  codeSignToolFailed,
  ESIGNER_CREDENTIAL_VARIABLES,
  hasEmbeddedSignature,
  ISCC_SIGN_TOOL_NAME,
  isccSignToolDefinition,
  isSignedBy,
  peSecurityDirectory,
  redactedCodeSignToolArguments,
  resolveWindowsSigning,
  selectFilesToSign,
  signatureProblems,
  totpWindowWait,
  WindowsSigningConfigError
} from '../scripts/lib/windows-signing.mjs';

const credentials = {
  ES_USERNAME: 'signer@example.test',
  ES_PASSWORD: 'pa ss=word',
  ES_CREDENTIAL_ID: 'cred-1',
  ES_TOTP_SECRET: 'totp-seed'
};
const enabled = {
  SOTY_WINDOWS_SIGNING: 'sslcom-esigner',
  SOTY_WINDOWS_SIGNING_PUBLISHER: 'Example Publisher',
  ...credentials
};

/**
 * Minimal PE image with an optional header of the given magic and a certificate
 * table entry (data directory 4) of the given size.
 */
function fakePe({
  magic = 0x20b,
  securitySize = 0,
  directories = 16
}: { magic?: number; securitySize?: number; directories?: number } = {}): Buffer {
  const peOffset = 0x80;
  const optionalHeader = peOffset + 24;
  const countOffset = optionalHeader + (magic === 0x20b ? 108 : 92);
  const buffer = Buffer.alloc(countOffset + 4 + 16 * 8);
  buffer.write('MZ', 0, 'ascii');
  buffer.writeUInt32LE(peOffset, 0x3c);
  buffer.write('PE\0\0', peOffset, 'ascii');
  buffer.writeUInt16LE(0x8664, peOffset + 4);
  buffer.writeUInt16LE(magic, optionalHeader);
  buffer.writeUInt32LE(directories, countOffset);
  if (securitySize > 0) {
    buffer.writeUInt32LE(0x4000, countOffset + 4 + 4 * 8);
    buffer.writeUInt32LE(securitySize, countOffset + 4 + 4 * 8 + 4);
  }
  return buffer;
}

describe('the signing configuration', () => {
  it('is off when nothing is set, and needs nothing else then', () => {
    expect(resolveWindowsSigning({})).toEqual({ mode: 'off' });
    expect(resolveWindowsSigning({ SOTY_WINDOWS_SIGNING: ' ' })).toEqual({ mode: 'off' });
    expect(resolveWindowsSigning({ SOTY_WINDOWS_SIGNING: 'off', ES_PASSWORD: 'x' })).toEqual({
      mode: 'off'
    });
  });

  it('refuses a provider it does not know', () => {
    expect(() => resolveWindowsSigning({ SOTY_WINDOWS_SIGNING: 'azure' })).toThrow(
      WindowsSigningConfigError
    );
  });

  it('defaults to the installer scope and carries the credentials', () => {
    const signing = resolveWindowsSigning(enabled);
    expect(signing).toMatchObject({
      mode: 'sslcom-esigner',
      scope: 'installer',
      expectedPublisher: 'Example Publisher',
      credentials: {
        username: 'signer@example.test',
        password: 'pa ss=word',
        credentialId: 'cred-1',
        totpSecret: 'totp-seed'
      }
    });
    expect(resolveWindowsSigning({ ...enabled, SOTY_WINDOWS_SIGNING_SCOPE: 'full' }).scope).toBe(
      'full'
    );
    expect(() => resolveWindowsSigning({ ...enabled, SOTY_WINDOWS_SIGNING_SCOPE: 'all' })).toThrow(
      /SCOPE/u
    );
  });

  it.each(ESIGNER_CREDENTIAL_VARIABLES)(
    'refuses to go on unsigned when %s is missing, rather than ship unsigned bytes',
    name => {
      expect(() => resolveWindowsSigning({ ...enabled, [name]: '' })).toThrow(name);
    }
  );

  it('needs the publisher it will check signatures against, on one line', () => {
    expect(() => resolveWindowsSigning({ ...enabled, SOTY_WINDOWS_SIGNING_PUBLISHER: '' })).toThrow(
      /PUBLISHER/u
    );
    expect(() =>
      resolveWindowsSigning({ ...enabled, SOTY_WINDOWS_SIGNING_PUBLISHER: 'A\nSOTY_X=1' })
    ).toThrow(/control character/u);
  });
});

describe('finding an embedded signature', () => {
  it('reads the certificate table of a PE32+ and a PE32 image', () => {
    expect(peSecurityDirectory(fakePe({ securitySize: 0x2a0 }))).toEqual({
      ok: true,
      value: { offset: 0x4000, size: 0x2a0 }
    });
    expect(hasEmbeddedSignature(fakePe({ magic: 0x10b, securitySize: 8 }))).toBe(true);
  });

  it('reports an unsigned image as unsigned', () => {
    expect(hasEmbeddedSignature(fakePe())).toBe(false);
    expect(hasEmbeddedSignature(fakePe({ directories: 4 }))).toBe(false);
  });

  it('never calls a non-executable or a truncated file signed', () => {
    expect(hasEmbeddedSignature(Buffer.from('not an executable at all, just some text....'))).toBe(
      false
    );
    expect(peSecurityDirectory(fakePe().subarray(0, 0x90)).ok).toBe(false);
    const wrongMagic = fakePe();
    wrongMagic.writeUInt16LE(0x107, 0x80 + 24);
    expect(peSecurityDirectory(wrongMagic)).toMatchObject({ ok: false });
  });
});

describe('what gets signed', () => {
  const hostFiles = [{ path: 'SotyAgentHost.exe', signed: false }];
  const stageFiles = [
    { path: 'runtime/node.exe', signed: true },
    { path: 'runtime/bin/ffmpeg.exe', signed: false },
    { path: 'runtime/bin/ffprobe.exe', signed: false },
    { path: 'runtime/bin/whisper.dll', signed: false },
    { path: 'runtime/bin/vcruntime140.dll', signed: true },
    { path: 'runtime/models/ggml-silero-v5.1.2.bin', signed: false }
  ];

  it('signs only the tray host in the installer scope', () => {
    expect(selectFilesToSign({ scope: 'installer', stageFiles, hostFiles })).toEqual([
      { root: 'host', path: 'SotyAgentHost.exe' }
    ]);
  });

  it('adds the unsigned runtime binaries in the full scope, never re-signing a third party', () => {
    expect(selectFilesToSign({ scope: 'full', stageFiles, hostFiles })).toEqual([
      { root: 'host', path: 'SotyAgentHost.exe' },
      { root: 'stage', path: 'runtime/bin/ffmpeg.exe' },
      { root: 'stage', path: 'runtime/bin/ffprobe.exe' },
      { root: 'stage', path: 'runtime/bin/whisper.dll' }
    ]);
  });

  it('does not sign a host twice, and refuses a missing host', () => {
    expect(
      selectFilesToSign({
        scope: 'installer',
        stageFiles,
        hostFiles: [{ path: 'SotyAgentHost.exe', signed: true }]
      })
    ).toEqual([]);
    expect(() => selectFilesToSign({ scope: 'installer', stageFiles, hostFiles: [] })).toThrow(
      /SotyAgentHost/u
    );
  });
});

describe('the CodeSignTool command', () => {
  const signing = resolveWindowsSigning(enabled);
  const argumentsList = codeSignToolArguments({
    jarPath: 'C:\\tool\\jar\\code_sign_tool-1.3.2.jar',
    file: 'C:\\work\\SotyAgentHost.exe',
    credentials: signing.credentials
  });

  it('signs in place, one file', () => {
    expect(argumentsList.slice(0, 3)).toEqual([
      '-jar',
      'C:\\tool\\jar\\code_sign_tool-1.3.2.jar',
      'sign'
    ]);
    expect(argumentsList).toContain('-input_file_path=C:\\work\\SotyAgentHost.exe');
    expect(argumentsList).toContain('-override=true');
    expect(argumentsList).toContain('-password=pa ss=word');
  });

  it('is printed without a single credential', () => {
    const printed = redactedCodeSignToolArguments(argumentsList).join(' ');
    for (const secret of Object.values(credentials)) expect(printed).not.toContain(secret);
    expect(printed).toContain('-password=***');
    expect(printed).toContain('-input_file_path=C:\\work\\SotyAgentHost.exe');
  });

  it('is judged by its output as well as its exit code', () => {
    expect(codeSignToolFailed({ status: 0, output: 'Code signed successfully: x.exe' })).toBe(
      false
    );
    expect(codeSignToolFailed({ status: 0, output: 'Error: invalid credentials' })).toBe(true);
    expect(codeSignToolFailed({ status: 1, output: '' })).toBe(true);
  });

  it('gives ISCC a command that calls back into the same script for each file', () => {
    expect(
      isccSignToolDefinition({
        nodePath: 'node',
        scriptPath: 'D:\\a\\scripts\\sign-windows-files.mjs'
      })
    ).toBe(`/S${ISCC_SIGN_TOOL_NAME}=$qnode$q $qD:\\a\\scripts\\sign-windows-files.mjs$q --one $f`);
  });
});

describe('one-time codes', () => {
  it('waits for the next window when the current one was already used', () => {
    const now = 30_000 * 100 + 12_000;
    expect(totpWindowWait(now, null)).toBe(0);
    expect(totpWindowWait(now, 99)).toBe(0);
    expect(totpWindowWait(now, 100)).toBe(18_000 + 1_000);
    expect(totpWindowWait(now, Number.NaN)).toBe(0);
  });
});

describe('a good signature', () => {
  const good = {
    path: 'Soty-v1.9.0-Windows-x64.exe',
    status: 'Valid',
    signer: 'CN=Example Publisher, O=Example Publisher, L=Kyiv, C=UA',
    timestamper: 'CN=SSL.com Timestamping Unit 2025 E1, O=SSL Corp'
  };

  it('is Valid, ours and timestamped', () => {
    expect(signatureProblems([good], 'Example Publisher')).toEqual([]);
    expect(isSignedBy(good, 'example publisher')).toBe(true);
  });

  it('is refused when made by another certificate', () => {
    expect(
      signatureProblems([{ ...good, signer: 'CN=Example Publisher Ltd, O=X' }], 'Example Publisher')
    ).toEqual([expect.stringContaining('expected CN=Example Publisher')]);
  });

  it('is refused without a timestamp, which would die with the certificate', () => {
    expect(signatureProblems([{ ...good, timestamper: null }], 'Example Publisher')).toEqual([
      expect.stringContaining('no timestamp')
    ]);
  });

  it('is refused when Windows does not call it Valid', () => {
    expect(
      signatureProblems([{ ...good, status: 'NotSigned', signer: null }], 'Example Publisher')
    ).toEqual(['Soty-v1.9.0-Windows-x64.exe: signature status is NotSigned']);
  });
});

describe('the pinned signing tool', () => {
  const pin = JSON.parse(readFileSync('packaging/windows/signing.json', 'utf8')).codeSignTool;

  it('is pinned by size and sha256 to an immutable release asset', () => {
    expect(pin.url).toMatch(
      /^https:\/\/github\.com\/SSLcom\/CodeSignTool\/releases\/download\/v[\d.]+\//u
    );
    expect(pin.url).toContain(`v${pin.version}`);
    expect(pin.sha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(pin.sizeBytes).toBeGreaterThan(1_000_000);
    expect(pin.jar).toBe(`jar/code_sign_tool-${pin.version}.jar`);
  });
});
