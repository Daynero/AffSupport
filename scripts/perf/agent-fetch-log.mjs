/**
 * Preloaded into the beta agent by beta-apps.mjs: one line per object transfer, so a run can
 * count how often a source was downloaded. The query string is never written — it is a signature.
 */
import { appendFileSync } from 'node:fs';

const file = process.env.BENCH_FETCH_LOG;
const original = globalThis.fetch;
if (file && original) {
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const response = await original(input, init);
    if (url.hostname.endsWith('.r2.cloudflarestorage.com')) {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : {}));
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      appendFileSync(
        file,
        `${JSON.stringify({
          at: Date.now(),
          method,
          path: url.pathname,
          range: headers.get('range'),
          status: response.status,
          bytes: Number(response.headers.get('content-length')) || null
        })}\n`
      );
    }
    return response;
  };
}
