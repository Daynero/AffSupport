import { describe, expect, it } from 'vitest';
import { publicFunctionEndpoint } from '../supabase/functions/_shared/function-endpoints.js';

const range = (url: string, headers?: HeadersInit, configured?: string) =>
  publicFunctionEndpoint(new Request(url, { headers }), 'drive-transfer/range', configured);
const source = (url: string, headers?: HeadersInit, configured?: string) =>
  publicFunctionEndpoint(new Request(url, { headers }), 'space-storage/agent/source', configured);
/** What the hosted gateway hands the runtime (prod edge logs, 2026-12-10). */
const HOSTED_HEADERS = {
  host: 'yvvvignywfmbdgkcxtfk.supabase.co',
  'x-forwarded-proto': 'https'
};
const HOSTED_URL = 'http://yvvvignywfmbdgkcxtfk.supabase.co/team-recovery/claim';
const HOSTED_ORIGIN = 'https://yvvvignywfmbdgkcxtfk.supabase.co';

describe('public function endpoints', () => {
  it('advertises the local gateway and restores the prefix stripped by Edge', () => {
    expect(
      range('http://127.0.0.1:8081/drive-ops?ticket=private', {
        'x-forwarded-host': '127.0.0.1',
        'x-forwarded-port': '54321',
        'x-forwarded-proto': 'http'
      })
    ).toBe('http://127.0.0.1:54321/functions/v1/drive-transfer/range');
  });
  it('preserves a forwarded host port instead of the runtime or forwarded port', () => {
    expect(
      range('http://kong:8000/drive-ops/restitch/claim', {
        'x-forwarded-host': 'localhost:54321',
        'x-forwarded-port': '8000',
        'x-forwarded-proto': 'http'
      })
    ).toBe('http://localhost:54321/functions/v1/drive-transfer/range');
  });
  it('uses the externally terminated HTTPS origin in production', () => {
    expect(
      range('http://edge-runtime:8081/drive-ops', {
        'x-forwarded-host': 'project.supabase.co',
        'x-forwarded-proto': 'https'
      })
    ).toBe('https://project.supabase.co/functions/v1/drive-transfer/range');
  });
  it('keeps the existing gateway prefix exactly once and drops operation query parameters', () => {
    expect(
      range('https://project.supabase.co/functions/v1/drive-ops?ticket=private#fragment')
    ).toBe('https://project.supabase.co/functions/v1/drive-transfer/range');
  });
  it('preserves a gateway mount prefix for directly reached installations', () => {
    expect(range('https://example.test/soty/functions/v1/drive-ops')).toBe(
      'https://example.test/soty/functions/v1/drive-transfer/range'
    );
  });

  describe('hosted runtime (http request URL, x-forwarded-proto only)', () => {
    it('names the configured project over HTTPS, as the agent requires', () => {
      expect(source(HOSTED_URL, HOSTED_HEADERS, HOSTED_ORIGIN)).toBe(
        `${HOSTED_ORIGIN}/functions/v1/space-storage/agent/source`
      );
      expect(range(HOSTED_URL, HOSTED_HEADERS, `${HOSTED_ORIGIN}/`)).toBe(
        `${HOSTED_ORIGIN}/functions/v1/drive-transfer/range`
      );
    });
    it('ignores forwarded headers that would point a ticket somewhere else', () => {
      expect(
        source(
          'http://edge-runtime:8081/team-recovery/claim',
          { 'x-forwarded-host': 'attacker.example', 'x-forwarded-proto': 'http' },
          HOSTED_ORIGIN
        )
      ).toBe(`${HOSTED_ORIGIN}/functions/v1/space-storage/agent/source`);
    });
    it('without a configured URL, honours x-forwarded-proto even with no forwarded host', () => {
      expect(source(HOSTED_URL, HOSTED_HEADERS)).toBe(
        `${HOSTED_ORIGIN}/functions/v1/space-storage/agent/source`
      );
    });
    it('without any forwarded header, never advertises plain HTTP off loopback', () => {
      expect(source(HOSTED_URL)).toBe(`${HOSTED_ORIGIN}/functions/v1/space-storage/agent/source`);
      expect(source(HOSTED_URL, { 'x-forwarded-proto': 'https,http' })).toBe(
        `${HOSTED_ORIGIN}/functions/v1/space-storage/agent/source`
      );
    });
  });
  describe('local stack (SUPABASE_URL is the internal Kong address)', () => {
    it('keeps the loopback gateway the request came through', () => {
      expect(
        source(
          'http://127.0.0.1:8081/team-recovery/claim',
          {
            'x-forwarded-host': '127.0.0.1',
            'x-forwarded-port': '54321',
            'x-forwarded-proto': 'http'
          },
          'http://kong:8000'
        )
      ).toBe('http://127.0.0.1:54321/functions/v1/space-storage/agent/source');
    });
    it('does not take a loopback or non-HTTPS configured URL for the public one', () => {
      expect(
        source(
          'http://kong:8000/team-recovery/claim',
          { 'x-forwarded-host': 'localhost:54321', 'x-forwarded-proto': 'http' },
          'https://127.0.0.1:54321'
        )
      ).toBe('http://localhost:54321/functions/v1/space-storage/agent/source');
    });
  });
});
