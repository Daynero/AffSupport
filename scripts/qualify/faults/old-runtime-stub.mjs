import { existsSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { AGENT_PORT, release, state, trace } from './_state.mjs';

const log = trace('old-runtime-stub.ndjson');
const stopFile = path.join(state, '.stop-stub');
const old = release();
const body = JSON.stringify({
  ok: true,
  environment: 'beta',
  channel: 'beta',
  buildId: old.buildId,
  sourceRevision: old.sourceRevision,
  stub: 'old-runtime'
});
const started = Date.now();
const over = () => existsSync(stopFile) || Date.now() - started > 8 * 60_000;
const server = http.createServer((request, response) => {
  const url = request.url ?? '';
  log({ event: 'request', method: request.method, path: url.split('?')[0] });
  const health = url.startsWith('/health') || url.startsWith('/api/health');
  response.writeHead(health ? 200 : 503, { 'content-type': 'application/json' });
  response.end(body);
});
let bound = false;
const listen = () => {
  if (over()) {
    log({ event: 'gave-up-or-stopped', bound });
    process.exit(0);
  }
  server.once('error', () => setTimeout(listen, 20));
  server.listen(AGENT_PORT, '127.0.0.1', () => {
    bound = true;
    log({ event: 'bound', asBuild: old.buildId });
  });
};
log({ event: 'waiting-for-port', asBuild: old.buildId });
listen();
setInterval(() => {
  if (!over()) return;
  log({ event: 'stopping', bound });
  server.close();
  process.exit(0);
}, 500);
