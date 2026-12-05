import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { isRecord } from '@video-compressor/shared';
import { applicationSupportRoot } from '../files/support-dir.js';
import { recoveryCredential, RECOVERY_SECRET_LOST } from './platform.js';
export { RECOVERY_SECRET_LOST };
export interface RecoverySecrets {
  refresh: string;
  expiresAt: string;
  rotationId: string;
  claim: string | null;
  claimExpiresAt: string | null;
  active: Record<string, unknown> | null;
}
export interface RecoverySecretStore {
  read(account: string): Promise<RecoverySecrets | null>;
  write(account: string, value: RecoverySecrets): Promise<void>;
  delete(account: string): Promise<void>;
}

/**
 * Where the stored handle is kept: the Keychain on macOS, a DPAPI file on Windows.
 * `recoveryCredential` in production; a stand-in in tests.
 */
export type RecoveryCredentialStore = (
  action: 'read' | 'write' | 'delete',
  account: string,
  value?: string
) => Promise<string | null>;

/*
 * The job a computer holds is not kept in the credential itself (production 2026-12-05 03:27).
 * The macOS credential is written through `security -i`, whose input line is bounded: an R2
 * updater's spare carried the space's whole re-stitch settings, the line was cut, the credential
 * read back as lost (RECOVERY_SECRET_LOST), and the delegation was retired and set up again every
 * two minutes. The job holds tokens (its operation credential, its lease, its grants), so it is
 * not written in the clear either: it is sealed with AES-256-GCM in a file of its own, and the
 * credential keeps only the file's name and its key, a short line whatever the job's size.
 *
 * A new file is written in full before the credential names it, and the earlier one removed only
 * after: a computer that stops between the two still reads the job the credential names.
 */
const SEAL_ID = /^[a-f0-9]{32}$/u;
const SEAL_KEY = /^[A-Za-z0-9_-]{43}$/u;
const sealPrefix = (account: string) => `${account}.claim-`;

interface StoredRecord {
  refresh: string;
  expiresAt: string;
  rotationId: string;
  claim: string | null;
  claimExpiresAt: string | null;
  /** Kept inline only by agents before the sealed file; read, never written. */
  active: Record<string, unknown> | null;
  activeSeal?: { id: string; key: string } | null;
}

function lost(): never {
  throw new Error(RECOVERY_SECRET_LOST);
}

function parseRecord(raw: string): StoredRecord {
  // What the store hands back is no longer a handle: it is lost, the same as one that no
  // longer decrypts (a retry reads the same bytes again, so it is never transient).
  let value: unknown;
  try {
    if (!/^[A-Za-z0-9_-]+$/u.test(raw)) lost();
    value = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    lost();
  }
  if (
    !isRecord(value) ||
    typeof value.refresh !== 'string' ||
    !/^[A-Za-z0-9_-]{43}$/u.test(value.refresh) ||
    typeof value.expiresAt !== 'string' ||
    !Number.isFinite(Date.parse(value.expiresAt)) ||
    typeof value.rotationId !== 'string' ||
    !/^[0-9a-f-]{36}$/iu.test(value.rotationId) ||
    (value.claim !== null &&
      (typeof value.claim !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(value.claim))) ||
    (value.claimExpiresAt !== null &&
      (typeof value.claimExpiresAt !== 'string' ||
        !Number.isFinite(Date.parse(value.claimExpiresAt)))) ||
    (value.active !== null && value.active !== undefined && !isRecord(value.active)) ||
    (value.activeSeal !== undefined &&
      value.activeSeal !== null &&
      (!isRecord(value.activeSeal) ||
        typeof value.activeSeal.id !== 'string' ||
        !SEAL_ID.test(value.activeSeal.id) ||
        typeof value.activeSeal.key !== 'string' ||
        !SEAL_KEY.test(value.activeSeal.key)))
  )
    lost();
  return {
    refresh: value.refresh,
    expiresAt: value.expiresAt,
    rotationId: value.rotationId,
    claim: value.claim as string | null,
    claimExpiresAt: value.claimExpiresAt as string | null,
    active: (value.active as Record<string, unknown> | null | undefined) ?? null,
    activeSeal: (value.activeSeal as StoredRecord['activeSeal']) ?? null
  };
}

function seal(active: Record<string, unknown>, key: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(active), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

function unseal(bytes: Buffer, key: Buffer): Record<string, unknown> {
  if (bytes.length < 29) lost();
  let value: unknown;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    const text = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
    value = JSON.parse(text.toString('utf8'));
  } catch {
    lost();
  }
  if (!isRecord(value)) lost();
  return value;
}

/** Writes the whole file and flushes it before it takes its name. */
async function writeDurably(file: string, bytes: Buffer): Promise<void> {
  const temp = `${file}.${randomBytes(8).toString('hex')}.tmp`;
  const handle = await open(temp, 'wx', 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/** Removes this account's sealed jobs, all but `keep`. Only files this store names. */
async function sweep(directory: string, account: string, keep: string | null): Promise<void> {
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return;
  }
  const prefix = sealPrefix(account);
  await Promise.all(
    names
      .filter(name => name.startsWith(prefix) && name !== keep)
      .filter(name => SEAL_ID.test(name.slice(prefix.length).split('.')[0] ?? ''))
      .map(name => rm(path.join(directory, name), { force: true }).catch(() => undefined))
  );
}

export function sealedRecoverySecrets(options: {
  credential: RecoveryCredentialStore;
  directory: () => string;
}): RecoverySecretStore {
  const { credential } = options;
  return {
    async read(account) {
      const raw = await credential('read', account);
      if (raw === null) return null;
      const record = parseRecord(raw);
      let active = record.active;
      if (record.activeSeal) {
        const file = path.join(options.directory(), sealPrefix(account) + record.activeSeal.id);
        let bytes: Buffer;
        try {
          bytes = await readFile(file);
        } catch (error) {
          // A file the credential names and nobody can find is a lost job, as a credential
          // that no longer decrypts is; a disk that is merely busy is not.
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') lost();
          throw new Error('AGENT_REQUIRED', { cause: error });
        }
        active = unseal(bytes, Buffer.from(record.activeSeal.key, 'base64url'));
      }
      return {
        refresh: record.refresh,
        expiresAt: record.expiresAt,
        rotationId: record.rotationId,
        claim: record.claim,
        claimExpiresAt: record.claimExpiresAt,
        active
      };
    },
    async write(account, value) {
      const directory = options.directory();
      let activeSeal: StoredRecord['activeSeal'] = null;
      let written: string | null = null;
      if (value.active) {
        const id = randomBytes(16).toString('hex');
        const key = randomBytes(32);
        await mkdir(directory, { recursive: true, mode: 0o700 });
        written = sealPrefix(account) + id;
        await writeDurably(path.join(directory, written), seal(value.active, key));
        activeSeal = { id, key: key.toString('base64url') };
      }
      const record: StoredRecord = {
        refresh: value.refresh,
        expiresAt: value.expiresAt,
        rotationId: value.rotationId,
        claim: value.claim,
        claimExpiresAt: value.claimExpiresAt,
        active: null,
        activeSeal
      };
      // A write that fails may still have reached the store (only its read-back failed), so
      // the new file stays: the next write or delete removes whichever file is nobody's.
      await credential('write', account, Buffer.from(JSON.stringify(record)).toString('base64url'));
      await sweep(directory, account, written);
    },
    async delete(account) {
      await credential('delete', account);
      await sweep(options.directory(), account, null);
    }
  };
}

export const platformRecoverySecrets: RecoverySecretStore = sealedRecoverySecrets({
  credential: recoveryCredential,
  directory: () => path.join(applicationSupportRoot(), 'Recovery', 'claims')
});
