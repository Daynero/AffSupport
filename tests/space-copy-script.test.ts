import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  spaceContentId,
  spacePartBytes,
  spacePartCount
} from '../packages/shared/src/team/space-storage';
import {
  contentId,
  hashFile,
  multipartObjectEtag,
  normalizePartEtag,
  partBytes,
  partCount,
  partRange
} from '../scripts/lib/space-copy/content-id.mjs';
import { createDriveTokens, createRpc, RpcError } from '../scripts/lib/space-copy/io.mjs';
import {
  classification,
  compareCounts,
  DOMAIN_PREREQUISITES,
  DOMAINS_AFTER_FILES,
  DOMAINS_BEFORE_FILES,
  domainsToRun,
  failureCode,
  fileDecision,
  listedPartsMatch,
  renderVerifyMarkdown,
  summarizeFiles,
  uploadKey,
  verifyProblems
} from '../scripts/lib/space-copy/plan.mjs';
import { createR2, readR2Config, signRequest } from '../scripts/lib/space-copy/r2.mjs';

/**
 * 080: the pure parts of scripts/space-copy.mjs. The SQL side (plan, domains, remapping inside
 * jsonb, bind) is proven in supabase/tests/database/space-copy-r2.test.sql.
 */

const MIB = 1024 * 1024;
const md5 = (data: Buffer) => createHash('md5').update(data).digest('hex');
const RUN = '08000000-0000-4000-8000-000000000099';
const OLD = '08000000-0000-4000-8000-000000000102';

describe('content identity, the same arithmetic as the shared package', () => {
  it.each([0, 1, 5 * MIB, 16 * MIB, 16 * MIB + 1, 3 * 16 * MIB + 7, 50 * 1024 * MIB + 1])(
    'part size and count of %i bytes',
    bytes => {
      expect(partBytes(bytes)).toBe(spacePartBytes(bytes));
      expect(partCount(bytes)).toBe(spacePartCount(bytes));
    }
  );

  it('computes the content id the server recomputes from R2 part ETags', async () => {
    const bytes = 2 * 16 * MIB + 3;
    const etags = [md5(Buffer.from('a')), md5(Buffer.from('b')), md5(Buffer.from('c'))];
    const shared = await spaceContentId(bytes, etags);
    expect(shared.ok).toBe(true);
    expect(contentId(bytes, etags)).toBe(shared.ok ? shared.contentId : null);
  });

  it('refuses a wrong part count or a malformed MD5', () => {
    expect(() => contentId(16 * MIB + 1, [md5(Buffer.from('x'))])).toThrow(RangeError);
    expect(() => contentId(1, ['ABC'])).toThrow(TypeError);
  });

  it('gives a multipart object the ETag R2 reports: MD5 of the binary part MD5s, then -N', () => {
    const parts = [md5(Buffer.from('one')), md5(Buffer.from('two'))];
    const joined = Buffer.concat(parts.map(part => Buffer.from(part, 'hex')));
    expect(multipartObjectEtag(parts)).toBe(`${md5(joined)}-2`);
  });

  it('reads part ETags quoted or bare, and nothing else', () => {
    const value = md5(Buffer.from('z'));
    expect(normalizePartEtag(`"${value.toUpperCase()}"`)).toBe(value);
    expect(normalizePartEtag(value)).toBe(value);
    expect(normalizePartEtag(`${value}-2`)).toBeNull();
    expect(normalizePartEtag(42)).toBeNull();
  });

  it('splits a file into canonical parts', () => {
    const bytes = 16 * MIB + 10;
    expect(partRange(bytes, 1)).toEqual({ start: 0, end: 16 * MIB, bytes: 16 * MIB });
    expect(partRange(bytes, 2)).toEqual({ start: 16 * MIB, end: bytes, bytes: 10 });
    expect(partRange(0, 1)).toEqual({ start: 0, end: 0, bytes: 0 });
    expect(() => partRange(bytes, 3)).toThrow(RangeError);
  });

  const dir = mkdtempSync(path.join(tmpdir(), 'space-copy-test-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('hashes a file once: part MD5s, whole MD5 (Drive md5Checksum), SHA-256, content id', async () => {
    const data = Buffer.alloc(16 * MIB + 5, 7);
    data.write('soty', 16 * MIB);
    const file = path.join(dir, 'two-parts.bin');
    writeFileSync(file, data);
    const hashed = await hashFile(file, data.length);
    const parts = [md5(data.subarray(0, 16 * MIB)), md5(data.subarray(16 * MIB))];
    expect(hashed.partMd5s).toEqual(parts);
    expect(hashed.md5).toBe(md5(data));
    expect(hashed.sha256).toBe(createHash('sha256').update(data).digest('hex'));
    expect(hashed.contentId).toBe(contentId(data.length, parts));
  });

  it('hashes an empty file as one empty part, and refuses a length that differs', async () => {
    const empty = path.join(dir, 'empty.bin');
    writeFileSync(empty, Buffer.alloc(0));
    expect((await hashFile(empty, 0)).partMd5s).toEqual([md5(Buffer.alloc(0))]);
    const short = path.join(dir, 'short.bin');
    writeFileSync(short, Buffer.from('abc'));
    await expect(hashFile(short, 4)).rejects.toThrow();
    await expect(hashFile(short, 2)).rejects.toThrow();
  });
});

describe('domains', () => {
  it('holds the same prerequisites as private.space_copy_prerequisites', () => {
    const sql = readFileSync('supabase/migrations/20261226860000_space_copy_r2.sql', 'utf8');
    const body =
      /create function private\.space_copy_prerequisites[\s\S]*?\$\$;/u.exec(sql)?.[0] ?? '';
    const fromSql: Record<string, string[]> = {};
    for (const match of body.matchAll(
      /when '([a-z_]+)' then (?:'\{\}'::text\[\]|array\[([^\]]*)\])/gu
    ))
      fromSql[match[1]!] = match[2]
        ? [...match[2].matchAll(/'([a-z_]+)'/gu)].map(item => item[1]!)
        : [];
    expect(fromSql).toEqual(DOMAIN_PREREQUISITES);
    expect([...DOMAINS_BEFORE_FILES, ...DOMAINS_AFTER_FILES].sort()).toEqual(
      Object.keys(DOMAIN_PREREQUISITES).sort()
    );
  });

  it('runs what needs no file first and waits for the files', () => {
    const first = domainsToRun([]);
    expect(first.runnable).toEqual([
      'members',
      'labels',
      'folders',
      'accounts',
      'tasks',
      'launch_setup'
    ]);
    expect(first.blocked.map(item => item.domain)).toEqual([
      'attachments',
      'launches',
      'ranks',
      'restitch',
      'finalize'
    ]);
    expect(first.blocked[0]?.missing).toEqual(['files']);
  });

  it('runs the rest once the files are done, in order', () => {
    const after = domainsToRun([...DOMAINS_BEFORE_FILES, 'files']);
    expect(after.runnable).toEqual(['attachments', 'launches', 'ranks', 'restitch', 'finalize']);
    expect(after.blocked).toEqual([]);
    expect(
      domainsToRun([...DOMAINS_BEFORE_FILES, 'files', ...DOMAINS_AFTER_FILES]).runnable
    ).toEqual([]);
  });

  it('a dry run only tries what is runnable from what is already done', () => {
    const dry = domainsToRun([], { dryRun: true });
    expect(dry.runnable).toEqual(['members', 'labels', 'folders', 'launch_setup']);
    expect(dry.blocked.find(item => item.domain === 'accounts')?.missing).toEqual(['labels']);
  });

  it('runs one domain when asked, and refuses an unknown one', () => {
    expect(domainsToRun([], { only: 'labels' }).runnable).toEqual(['labels']);
    expect(domainsToRun([], { only: 'tasks' }).blocked[0]?.missing).toEqual([
      'members',
      'labels',
      'accounts'
    ]);
    expect(() => domainsToRun([], { only: 'catalogs' })).toThrow();
  });
});

describe('files: resume and checks', () => {
  it('names each attempt with a key the admit function accepts', () => {
    const key = uploadKey(RUN, OLD, 2);
    expect(key).toBe(`space-copy:${RUN}:${OLD}:2`);
    expect(key).toMatch(/^[A-Za-z0-9_:-]{16,200}$/u);
    expect(uploadKey(RUN, OLD, 3)).not.toBe(key);
  });

  it('resumes an interrupted file and retries a failed one only when asked', () => {
    expect(fileDecision({ state: 'copied' })).toBe('done');
    expect(fileDecision({ state: null })).toBe('copy');
    expect(fileDecision({ state: 'copying' })).toBe('copy');
    expect(fileDecision({ state: 'failed' })).toBe('failed');
    expect(fileDecision({ state: 'failed' }, { retryFailed: true })).toBe('copy');
    expect(
      summarizeFiles([
        { state: 'copied', bytes: '10' },
        { state: null, bytes: '5' },
        { state: 'copying', bytes: '6' },
        { state: 'failed', bytes: '7' }
      ])
    ).toEqual({ total: 4, done: 1, copy: 2, failed: 1, copyBytes: 11 });
  });

  it('commits only when R2 lists exactly the parts that were sent', () => {
    const bytes = 16 * MIB + 3;
    const parts = [md5(Buffer.from('p1')), md5(Buffer.from('p2'))];
    const listed = [
      { partNumber: 1, etag: parts[0]!, bytes: 16 * MIB },
      { partNumber: 2, etag: parts[1]!, bytes: 3 }
    ];
    expect(listedPartsMatch(listed, parts, bytes)).toBe(true);
    expect(listedPartsMatch(listed.slice(0, 1), parts, bytes)).toBe(false);
    expect(listedPartsMatch([listed[0]!, { ...listed[1]!, etag: parts[0]! }], parts, bytes)).toBe(
      false
    );
    expect(listedPartsMatch([listed[0]!, { ...listed[1]!, bytes: 4 }], parts, bytes)).toBe(false);
    expect(listedPartsMatch([listed[1]!, listed[0]!], parts, bytes)).toBe(false);
  });

  it('keeps the old category, else takes one from the MIME type', () => {
    expect(
      classification({ category: 'transcript', contentType: 'text/plain', fileExtension: 'srt' })
    ).toEqual({
      category: 'transcript',
      classificationSource: 'mime',
      fileExtension: 'srt'
    });
    expect(
      classification({ category: null, contentType: 'video/quicktime', fileExtension: 'MOV' })
    ).toEqual({
      category: 'video',
      classificationSource: 'mime',
      fileExtension: null
    });
    expect(classification({ category: 'nonsense', contentType: 'application/pdf' }).category).toBe(
      'other'
    );
  });

  it('turns a failure into a code, never a message', () => {
    expect(failureCode(new RpcError('service_admit_space_upload', 409, 'UPLOAD_EXPIRED'))).toBe(
      'UPLOAD_EXPIRED'
    );
    expect(failureCode(Object.assign(new Error('x'), { code: 'CHECKSUM_MISMATCH' }))).toBe(
      'CHECKSUM_MISMATCH'
    );
    expect(failureCode(new Error('https://secret.example/?token=abc'))).toBe('COPY_FAILED');
  });
});

describe('R2', () => {
  const account = 'a'.repeat(32);

  it('uses the space keys, else the catalog-video keys, never a mix, and only a space bucket', () => {
    expect(
      readR2Config({
        R2_CATALOG_ACCOUNT_ID: account,
        R2_CATALOG_VIDEO_ACCESS_KEY_ID: 'id',
        R2_CATALOG_VIDEO_SECRET_ACCESS_KEY: 'secret',
        R2_SPACE_BUCKET: 'soty-spaces-production'
      })
    ).toEqual({
      accountId: account,
      accessKeyId: 'id',
      secretAccessKey: 'secret',
      bucket: 'soty-spaces-production'
    });
    expect(() =>
      readR2Config({
        R2_SPACE_ACCOUNT_ID: account,
        R2_CATALOG_VIDEO_ACCESS_KEY_ID: 'id',
        R2_CATALOG_VIDEO_SECRET_ACCESS_KEY: 'secret',
        R2_SPACE_BUCKET: 'soty-spaces-production'
      })
    ).toThrow();
    expect(() =>
      readR2Config({
        R2_CATALOG_ACCOUNT_ID: account,
        R2_CATALOG_VIDEO_ACCESS_KEY_ID: 'id',
        R2_CATALOG_VIDEO_SECRET_ACCESS_KEY: 'secret',
        R2_SPACE_BUCKET: 'soty-catalog-videos'
      })
    ).toThrow();
  });

  it('signs every header it sends, in the R2 scope', () => {
    const signed = signRequest({
      method: 'PUT',
      host: `${account}.r2.cloudflarestorage.com`,
      path: '/soty-spaces-beta/t/x/o/y',
      query: { uploadId: 'u 1', partNumber: '2' },
      headers: { 'Content-MD5': 'abc==' },
      payloadHash: 'e'.repeat(64),
      accessKeyId: 'KEY',
      secretAccessKey: 'SECRET',
      now: new Date('2026-12-03T10:00:00.000Z')
    });
    expect(signed.query).toBe('partNumber=2&uploadId=u%201');
    expect(signed.headers['x-amz-date']).toBe('20261203T100000Z');
    expect(signed.headers.authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=KEY\/20261203\/auto\/s3\/aws4_request, SignedHeaders=content-md5;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/u
    );
  });

  it('writes nowhere but an original key of a space', async () => {
    const fetchImpl = vi.fn();
    const r2 = createR2(
      {
        accountId: account,
        accessKeyId: 'id',
        secretAccessKey: 'secret',
        bucket: 'soty-spaces-beta'
      },
      fetchImpl as unknown as typeof fetch
    );
    await expect(r2.createMultipart('feeds/x.csv', 'text/csv')).rejects.toThrow(/Refusing/u);
    await expect(
      r2.createMultipart(`t/${RUN}/d/${'c'.repeat(64)}/1/tile`, 'image/webp')
    ).rejects.toThrow(/Refusing/u);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('network clients', () => {
  it('sends the service key as apikey, and as bearer only when it is a JWT', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"ok":1}', { status: 200 }));
    await createRpc({ url: 'https://db.test/', key: 'aaa.bbb.ccc', fetchImpl }).call(
      'service_space_copy_status',
      { p_run: RUN }
    );
    await createRpc({ url: 'https://db.test', key: 'sb_secret_xyz', fetchImpl }).call(
      'service_space_copy_status',
      { p_run: RUN }
    );
    const calls = fetchImpl.mock.calls as unknown as [string, RequestInit][];
    expect(calls[0]?.[0]).toBe('https://db.test/rest/v1/rpc/service_space_copy_status');
    expect((calls[0]?.[1].headers as Record<string, string>).authorization).toBe(
      'Bearer aaa.bbb.ccc'
    );
    expect((calls[1]?.[1].headers as Record<string, string>).authorization).toBeUndefined();
    expect((calls[1]?.[1].headers as Record<string, string>).apikey).toBe('sb_secret_xyz');
  });

  it('reads the code a database function raised', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ code: '55000', message: 'WRONG_STATE' }), { status: 400 })
    );
    const rpc = createRpc({ url: 'https://db.test', key: 'k', fetchImpl });
    await expect(rpc.call('service_space_copy_domain', {})).rejects.toMatchObject({
      code: 'WRONG_STATE',
      status: 400
    });
    const denied = createRpc({
      url: 'https://db.test',
      key: 'k',
      fetchImpl: vi.fn(
        async () =>
          new Response(
            JSON.stringify({ code: '42501', message: 'permission denied for function x' }),
            { status: 401 }
          )
      )
    });
    await expect(denied.call('service_space_copy_domain', {})).rejects.toMatchObject({
      code: '42501'
    });
  });

  it('keeps a Drive token until a minute before it lapses', async () => {
    let now = 0;
    let served = 0;
    const fetchImpl = vi.fn(async () => {
      served += 1;
      return new Response(
        JSON.stringify({ ok: true, value: { accessToken: `token-${served}`, expiresIn: 3600 } })
      );
    });
    const tokens = createDriveTokens({
      url: 'https://db.test',
      key: 'k',
      runId: RUN,
      fetchImpl,
      now: () => now
    });
    expect(await tokens.get()).toBe('token-1');
    now = 3_000_000;
    expect(await tokens.get()).toBe('token-1');
    now = 3_541_000;
    expect(await tokens.get()).toBe('token-2');
    expect(await tokens.get(true)).toBe('token-3');
    const [endpoint, init] = (fetchImpl.mock.calls as unknown as [string, RequestInit][])[0]!;
    expect(endpoint).toBe('https://db.test/functions/v1/space-copy/drive-token');
    expect(JSON.parse(String(init.body))).toEqual({ runId: RUN });
  });
});

describe('verify', () => {
  const counts = (overrides: Record<string, number> = {}) => ({
    team_members_all: 2,
    team_members_active: 2,
    team_tasks: 5,
    team_task_attachments: 4,
    team_launch_generations: 3,
    team_launch_generations_finished: 2,
    team_creative_ranks: 2,
    files_active: 10,
    ...overrides
  });
  const verify = (source: Record<string, number>, target: Record<string, number>) => ({
    run: {
      runId: RUN,
      sourceTeamId: 's',
      targetTeamId: 't',
      targetName: 'Goor | R2',
      domainsDone: ['members']
    },
    source,
    target,
    domains: { attachments: { attachments_not_copied: 1 } },
    files: {
      planned: 9,
      copied: 9,
      failed: 0,
      notStarted: 0,
      plannedBytes: '90',
      copiedBytes: '90',
      md5Mismatches: [],
      sizeMismatches: [],
      failures: []
    },
    storage: {
      objects: 9,
      objectBytes: '90',
      usageBytes: '90',
      capacityBytes: '1000',
      usage: {},
      derivativeJobs: {}
    },
    launchesNamingUncopiedMaterials: 0,
    membersNotPilots: [],
    sourceUntouched: { storageBackend: 'drive', status: 'active' }
  });

  it('passes a copy whose counts are what they should be', () => {
    const value = verify(
      counts(),
      counts({
        team_task_attachments: 3,
        team_launch_generations: 2,
        team_creative_ranks: 1,
        files_active: 9
      })
    );
    const rows = compareCounts(value);
    expect(rows.filter(row => !row.ok)).toEqual([]);
    expect(verifyProblems(value, rows)).toEqual([]);
  });

  it('names what is off', () => {
    const value = verify(
      counts(),
      counts({
        team_tasks: 4,
        team_creative_ranks: 3,
        files_active: 9,
        team_task_attachments: 3,
        team_launch_generations: 2
      })
    );
    value.files.failed = 1;
    value.sourceUntouched.storageBackend = 'r2';
    const rows = compareCounts(value);
    expect(rows.filter(row => !row.ok).map(row => row.table)).toEqual([
      'team_tasks',
      'team_creative_ranks'
    ]);
    const problems = verifyProblems(value, rows);
    expect(problems).toContain('1 file(s) failed');
    expect(problems).toContain('the old space is no longer a Drive space');
    const markdown = renderVerifyMarkdown(value, rows, problems, '2026-12-03T00:00:00.000Z');
    expect(markdown).toContain('**4 problem(s)**');
    expect(markdown).toContain('| team_tasks | 5 | 4 | = | **no** |');
    expect(markdown).toContain('Goor \\| R2');
  });
});
