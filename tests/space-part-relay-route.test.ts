import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  registerTeamBridgeRoutes,
  type TeamBridgeRoutesDeps
} from '../apps/agent/src/team-bridge/routes.js';
import { spacePartRelayUrl } from '../apps/agent/src/team-bridge/space-part-relay.js';

/**
 * 2026-12-07: a part of the page's own R2 upload that the browser could not send (a VPN, a
 * blocker, Safari) is carried by this computer's Soty — the same bytes, to the same URL the
 * server signed for the member's session, with the same Content-MD5 — and R2's answer comes back.
 * Only a signed part URL of the R2 S3 endpoint is accepted: the route is not a way to anywhere.
 */

const PART_URL =
  'https://acct.r2.cloudflarestorage.com/soty-spaces/space/x?partNumber=2&uploadId=abc&X-Amz-Signature=deadbeef';
const MD5 = 'AAECAwQFBgcICQoLDA0ODw==';

function form(fields: Record<string, string>, bytes = 'part-bytes') {
  return [
    ...Object.entries(fields).flatMap(([name, value]) => [
      '--soty-test',
      `Content-Disposition: form-data; name="${name}"`,
      '',
      value
    ]),
    '--soty-test',
    'Content-Disposition: form-data; name="part"; filename="part"',
    'Content-Type: application/octet-stream',
    '',
    bytes,
    '--soty-test--',
    ''
  ].join('\r\n');
}

const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map(app => app.close()));
});

async function relay(spacePartFetch: typeof fetch) {
  const app = Fastify();
  apps.push(app);
  await app.register(multipart);
  registerTeamBridgeRoutes(app, {
    spacePartFetch,
    events: { handler: vi.fn() },
    acceptingNewTasks: () => true
  } as unknown as TeamBridgeRoutesDeps);
  return (payload: string) =>
    app.inject({
      method: 'POST',
      url: '/api/team/space/part',
      headers: { 'content-type': 'multipart/form-data; boundary=soty-test' },
      payload
    });
}

describe('the space part relay', () => {
  it('sends the part to the signed URL with its Content-MD5 and answers what R2 said', async () => {
    const fetchImpl = vi.fn(
      async () => new Response(null, { status: 200, headers: { ETag: '"00010203"' } })
    );
    const post = await relay(fetchImpl as unknown as typeof fetch);
    const response = await post(form({ url: PART_URL, contentMd5: MD5 }));
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 200, etag: '"00010203"' });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe(PART_URL);
    expect(init.method).toBe('PUT');
    expect(init.headers).toMatchObject({ 'content-md5': MD5, 'content-length': '10' });
    expect(Buffer.from(init.body as Buffer).toString()).toBe('part-bytes');
  });

  it('passes a refusal through as R2 gave it', async () => {
    const post = await relay(
      (async () => new Response('<Error/>', { status: 403 })) as unknown as typeof fetch
    );
    const response = await post(form({ url: PART_URL, contentMd5: MD5 }));
    expect(response.json()).toEqual({ status: 403, etag: null });
  });

  it('says so when R2 never answered this computer either', async () => {
    const post = await relay((async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch);
    const response = await post(form({ url: PART_URL, contentMd5: MD5 }));
    expect(response.statusCode).toBe(502);
    expect(response.json()).toEqual({ error: 'STORAGE_UNREACHABLE' });
  });

  it('refuses any address but a signed R2 part URL, before sending a byte', async () => {
    const fetchImpl = vi.fn();
    const post = await relay(fetchImpl as unknown as typeof fetch);
    for (const url of [
      'https://example.com/x?partNumber=1&uploadId=a&X-Amz-Signature=b',
      'http://acct.r2.cloudflarestorage.com/b/x?partNumber=1&uploadId=a&X-Amz-Signature=b',
      'https://acct.r2.cloudflarestorage.com/b/x?partNumber=1&uploadId=a',
      'https://127.0.0.1/x'
    ]) {
      const response = await post(form({ url, contentMd5: MD5 }));
      expect(response.statusCode).toBe(400);
    }
    const response = await post(form({ url: PART_URL, contentMd5: 'not-an-md5' }));
    expect(response.statusCode).toBe(400);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('knows a signed part URL', () => {
    expect(spacePartRelayUrl(PART_URL)?.hostname).toBe('acct.r2.cloudflarestorage.com');
    expect(spacePartRelayUrl('https://acct.r2.cloudflarestorage.com.evil.example/x')).toBeNull();
  });
});
