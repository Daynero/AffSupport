import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { removeTemporaryDirectory } from './support/temp-dir.js';
import {
  sealedRecoverySecrets,
  type RecoveryCredentialStore,
  type RecoverySecrets
} from '../apps/agent/src/platform/recovery-credentials';

/*
 * Production 2026-12-05 03:27: the macOS agent kept the job it held inside its Keychain
 * credential, written through `security -i`, whose input line is bounded. An R2 updater's spare
 * carried the space's whole re-stitch settings; the line was cut, and the credential read back as
 * lost every two minutes. The job now lives in a sealed file; the credential stays short.
 */

const ACCOUNT = 'soty-recovery-synthetic-sealed';
const LINE = 4_096;
let directory: string;
let stored: Map<string, string>;
let writes: string[];

/** The Keychain as `security -i` meets it: a line longer than it reads is cut. */
const keychain: RecoveryCredentialStore = async (action, account, value) => {
  if (action === 'read') return stored.get(account) ?? null;
  if (action === 'delete') {
    stored.delete(account);
    return null;
  }
  writes.push(value!);
  stored.set(account, value!.slice(0, LINE));
  if (stored.get(account) !== value) throw new Error('AGENT_REQUIRED');
  return null;
};

const secrets = (active: Record<string, unknown> | null): RecoverySecrets => ({
  refresh: 'r'.repeat(43),
  expiresAt: '2026-12-06T00:00:00.000Z',
  rotationId: '00000000-0000-4000-8000-000000000001',
  claim: 'c'.repeat(43),
  claimExpiresAt: '2026-12-06T00:00:00.000Z',
  active
});

/** A spare's claim: the space's re-stitch settings make it far longer than one line. */
const spare = () => ({
  operationCredential: 'o'.repeat(43),
  job: {
    jobId: '00000000-0000-4000-8000-000000000002',
    leaseToken: 'l'.repeat(43),
    options: { defaults: { screens: Array.from({ length: 400 }, (_, i) => `screen-${i}`) } }
  }
});

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'sealed-claims-'));
  stored = new Map();
  writes = [];
});
afterEach(async () => {
  await removeTemporaryDirectory(directory);
});

const store = () => sealedRecoverySecrets({ credential: keychain, directory: () => directory });

it('keeps a job far larger than the Keychain line, and reads it back whole', async () => {
  const job = spare();
  expect(JSON.stringify(job).length).toBeGreaterThan(LINE);
  await store().write(ACCOUNT, secrets(job));
  expect(writes.every(value => value.length < 1_000)).toBe(true);
  await expect(store().read(ACCOUNT)).resolves.toEqual(secrets(job));
});

it('never writes the job’s tokens in the clear, in the credential or on disk', async () => {
  await store().write(ACCOUNT, secrets(spare()));
  const credential = Buffer.from(stored.get(ACCOUNT)!, 'base64url').toString('utf8');
  expect(credential).not.toContain('o'.repeat(43));
  const [file] = await readdir(directory);
  const bytes = await readFile(path.join(directory, file!));
  expect(bytes.toString('latin1')).not.toContain('o'.repeat(43));
  expect(bytes.toString('latin1')).not.toContain('screen-1');
});

it('keeps one file for the job held, and none once it is settled or the credential goes', async () => {
  await store().write(ACCOUNT, secrets(spare()));
  await store().write(ACCOUNT, secrets({ ...spare(), failureCode: 'X' }));
  expect(await readdir(directory)).toHaveLength(1);
  await store().write(ACCOUNT, secrets(null));
  expect(await readdir(directory)).toEqual([]);
  await store().write(ACCOUNT, secrets(spare()));
  await store().delete(ACCOUNT);
  expect(await readdir(directory)).toEqual([]);
  await expect(store().read(ACCOUNT)).resolves.toBeNull();
});

it('leaves another account’s job and files it does not name alone', async () => {
  await writeFile(path.join(directory, 'soty-recovery-other.claim-' + 'a'.repeat(32)), 'x');
  await writeFile(path.join(directory, `${ACCOUNT}.bin`), 'x');
  await store().write(ACCOUNT, secrets(spare()));
  await store().write(ACCOUNT, secrets(null));
  expect((await readdir(directory)).sort()).toEqual(
    [`${ACCOUNT}.bin`, 'soty-recovery-other.claim-' + 'a'.repeat(32)].sort()
  );
});

it('reads a credential an earlier agent wrote with the job inside it', async () => {
  const job = { operationCredential: 'o'.repeat(43), job: { jobId: 'x' } };
  stored.set(ACCOUNT, Buffer.from(JSON.stringify(secrets(job))).toString('base64url'));
  await expect(store().read(ACCOUNT)).resolves.toEqual(secrets(job));
});

it('reads a job whose file is gone, or was changed, as lost', async () => {
  await store().write(ACCOUNT, secrets(spare()));
  const [file] = await readdir(directory);
  const bytes = await readFile(path.join(directory, file!));
  bytes[bytes.length - 1] ^= 1;
  await writeFile(path.join(directory, file!), bytes);
  await expect(store().read(ACCOUNT)).rejects.toThrow('RECOVERY_SECRET_LOST');
  await rm(path.join(directory, file!));
  await expect(store().read(ACCOUNT)).rejects.toThrow('RECOVERY_SECRET_LOST');
});

it('a write the credential refused keeps the job the credential still names', async () => {
  const first = spare();
  await store().write(ACCOUNT, secrets(first));
  const failing = sealedRecoverySecrets({
    credential: async action => {
      if (action === 'write') throw new Error('AGENT_REQUIRED');
      return keychain(action, ACCOUNT);
    },
    directory: () => directory
  });
  await expect(failing.write(ACCOUNT, secrets({ ...first, failureCode: 'X' }))).rejects.toThrow(
    'AGENT_REQUIRED'
  );
  await expect(store().read(ACCOUNT)).resolves.toEqual(secrets(first));
});
