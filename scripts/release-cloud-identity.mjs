#!/usr/bin/env node
/**
 * Picks one signing identity out of a keychain export.
 *
 *   release-cloud-identity.mjs <bundle.pem> <sha1> <certificate.pem> <key.pem>
 *
 * `security export` cannot export one identity: it writes every identity the
 * keychain holds. Only the Developer ID Application identity may leave this
 * machine, so the export is opened here and exactly one certificate -- the one
 * with the fingerprint `security find-identity` printed -- is written out with
 * the private key that belongs to it. The match is made on the key itself, not
 * on a label: the certificate's public key has to be the private key's.
 *
 * Part of scripts/release-cloud-secrets.sh, which the owner runs by hand. It
 * prints the certificate's name and expiry, and nothing that is secret.
 */
import { X509Certificate, createPrivateKey } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const [bundlePath, wanted, certificateOut, keyOut] = process.argv.slice(2);

async function main() {
  if (!bundlePath || !/^[A-F0-9]{40}$/u.test(wanted ?? '') || !certificateOut || !keyOut)
    throw new Error('CLOUD_IDENTITY_ARGUMENTS');
  const bundle = await readFile(bundlePath, 'utf8');
  const blocks = [...bundle.matchAll(/-----BEGIN ([A-Z ]+)-----[\s\S]+?-----END \1-----/gu)].map(
    match => ({ kind: match[1], pem: match[0] })
  );
  const certificates = blocks
    .filter(block => block.kind === 'CERTIFICATE')
    .map(block => ({ pem: block.pem, parsed: new X509Certificate(block.pem) }));
  const chosen = certificates.find(
    candidate => candidate.parsed.fingerprint.replaceAll(':', '') === wanted
  );
  if (!chosen) throw new Error('CLOUD_IDENTITY_CERTIFICATE_NOT_FOUND');
  if (!/CN=Developer ID Application: /u.test(chosen.parsed.subject))
    throw new Error('CLOUD_IDENTITY_NOT_DEVELOPER_ID');
  if (Date.parse(chosen.parsed.validTo) <= Date.now()) throw new Error('CLOUD_IDENTITY_EXPIRED');
  const key = blocks
    .filter(block => block.kind.endsWith('PRIVATE KEY'))
    .find(block => {
      try {
        return chosen.parsed.checkPrivateKey(createPrivateKey(block.pem));
      } catch {
        return false;
      }
    });
  if (!key) throw new Error('CLOUD_IDENTITY_KEY_NOT_FOUND');
  await writeFile(certificateOut, `${chosen.pem}\n`, { mode: 0o600, flag: 'wx' });
  await writeFile(keyOut, `${key.pem}\n`, { mode: 0o600, flag: 'wx' });
  const name = /CN=([^\n]+)/u.exec(chosen.parsed.subject)?.[1] ?? 'Developer ID Application';
  process.stdout.write(`${name}\n${new Date(chosen.parsed.validTo).toISOString().slice(0, 10)}\n`);
}

main().catch(error => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
