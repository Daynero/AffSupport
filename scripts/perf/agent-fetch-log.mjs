/**
 * Preloaded into the beta agent by beta-apps.mjs: one line per object transfer, so a run can
 * count how often a source was downloaded. The query string is never written — it is a signature.
 */
import { appendFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';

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
          bytes: Number(response.headers.get('content-length')) || null,
          sent: method === 'PUT' ? (init?.body?.byteLength ?? init?.body?.size ?? null) : null
        })}\n`
      );
    }
    // Which parts of an output the server copied inside the bucket: counts and flags only.
    const step = /\/space-storage(\/process\/output\/(?:start|copy))$/u.exec(url.pathname)?.[1];
    if (step) {
      const body = await response
        .clone()
        .json()
        .catch(() => null);
      // The answer is wrapped; take the first object that carries the fields, whatever the wrapper.
      const find = value =>
        !value || typeof value !== 'object'
          ? null
          : 'partCount' in value || 'parts' in value
            ? value
            : (Object.values(value).map(find).find(Boolean) ?? null);
      const data = find(body) ?? {};
      appendFileSync(
        file,
        `${JSON.stringify({
          at: Date.now(),
          method: 'EDGE',
          path: step,
          status: response.status,
          partCount: data.partCount ?? null,
          partCopy: data.partCopy ?? null,
          parts: data.parts?.map(part => [part.partNumber, part.copied]) ?? null
        })}\n`
      );
    }
    return response;
  };
}

// Source ranges are read with `http(s).get`, not `fetch` (see fetchSourceRange).
if (file) {
  for (const library of [http, https]) {
    const get = library.get;
    library.get = (...args) => {
      const request = get.apply(library, args);
      const address = args[0] instanceof URL ? args[0] : null;
      const range = args[1]?.headers?.range ?? null;
      if (address && range)
        request.once('response', response =>
          appendFileSync(
            file,
            `${JSON.stringify({
              at: Date.now(),
              method: 'GET',
              path: address.pathname,
              range,
              status: response.statusCode,
              bytes: Number(response.headers['content-length']) || null
            })}\n`
          )
        );
      return request;
    };
  }
  syncBuiltinESMExports();
}
