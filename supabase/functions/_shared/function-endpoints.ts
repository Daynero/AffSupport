const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]', '::1'];
const GATEWAY = '/functions/v1/';

/** The project's own `SUPABASE_URL`, where the runtime exposes it; absent under Node tests. */
function runtimeSupabaseUrl(): string | undefined {
  try {
    return Reflect.has(globalThis, 'Deno') ? Deno.env.get('SUPABASE_URL') : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The configured project address, when it is one an agent can reach: HTTPS on a public host.
 *
 * Hosted, `SUPABASE_URL` is `https://<ref>.supabase.co`, the origin every agent signs in to.
 * The local stack sets it to the internal `http://kong:8000`, which nothing outside the
 * containers can reach, so it is not used there and the request's own loopback address is.
 */
function configuredGateway(value: string | null | undefined): URL | null {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.protocol !== 'https:' ||
    LOOPBACK_HOSTS.includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return null;
  url.pathname = url.pathname.replace(/\/+$/u, '') + GATEWAY;
  return url;
}

/**
 * Addresses advertised to desktop clients must name the gateway, never the Edge runtime.
 *
 * **Hosted, the configured project URL wins.** Production 2026-12-10: the hosted runtime sees
 * `http://<ref>.supabase.co/<function>` with `x-forwarded-proto: https` and no
 * `x-forwarded-host`. The forwarded scheme was read only together with a forwarded host, so
 * every screen ticket of an R2 background re-stitch named an `http:` address. The agent refuses
 * that before sending anything (`INVALID_INPUT`, reported as RESTITCH_SCREEN_FETCH_FAILED), so
 * a picture that was not already on the Mac could never be fetched. The address now comes from
 * `SUPABASE_URL` whenever that is a public HTTPS origin. The request's headers are ignored then,
 * so they cannot redirect a URL that carries a grant ticket.
 *
 * Elsewhere (the local stack) the request's own address is repaired from the gateway's
 * `x-forwarded-*` headers as before. A forwarded scheme now counts without a forwarded host
 * too, and plain `http:` stays only on loopback, the one place an agent accepts it.
 */
export function publicFunctionEndpoint(
  request: Request,
  functionPath: string,
  configuredUrl: string | null | undefined = runtimeSupabaseUrl()
): string {
  const path = functionPath.replace(/^\/+|\/+$/gu, '');
  const configured = configuredGateway(configuredUrl);
  if (configured) {
    configured.pathname += path;
    return configured.toString();
  }
  const url = new URL(request.url);
  // Same gateway headers as the upload relay: the runtime URL is often an internal :8081.
  const host = request.headers.get('x-forwarded-host')?.trim();
  // A chain of proxies may list several schemes; the first is the one the caller used.
  const forwardedProtocol = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  if (host) {
    const protocol = forwardedProtocol || url.protocol.slice(0, -1);
    if (protocol !== 'http' && protocol !== 'https') throw new Error('INVALID_RESPONSE');
    const origin = new URL(`${protocol}://${host}`);
    if (
      origin.username ||
      origin.password ||
      origin.pathname !== '/' ||
      origin.search ||
      origin.hash
    )
      throw new Error('INVALID_RESPONSE');
    const port = request.headers.get('x-forwarded-port')?.trim();
    if (!/:\d+$/u.test(host) && port && /^\d{1,5}$/u.test(port)) origin.port = port;
    url.protocol = origin.protocol;
    url.hostname = origin.hostname;
    url.port = origin.port;
  } else if (forwardedProtocol === 'https') {
    url.protocol = 'https:';
  }
  // An agent accepts plain HTTP from loopback only; anywhere else the gateway speaks HTTPS.
  if (url.protocol === 'http:' && !LOOPBACK_HOSTS.includes(url.hostname)) url.protocol = 'https:';
  const index = url.pathname.indexOf(GATEWAY);
  // Local Edge strips /functions/v1 before forwarding; restore it for callers.
  const prefix = index < 0 ? GATEWAY : url.pathname.slice(0, index) + GATEWAY;
  url.pathname = prefix + path;
  url.search = '';
  url.hash = '';
  return url.toString();
}
