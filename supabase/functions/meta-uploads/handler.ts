import { readBoundedBody } from '../_shared/http-body.ts';

const decimal = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{1,32}$/.test(value);
const uuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value);
type Business = { id: string; name: string };
type Receipt = { stage: string; catalog?: string; feed?: string };
type Claim = { claimed: true; catalog?: string; name: string; url: string };
type GraphResponse = {
  id?: string;
  name?: string;
  data?: Business[];
  paging?: { next?: string; cursors?: { after?: string } };
  error?: {
    code?: number;
    error_subcode?: number;
    is_transient?: boolean;
    message?: string;
    error_user_title?: string;
    error_user_msg?: string;
  };
  product_count?: number;
  schedule?: { url?: unknown };
};
export class UploadError extends Error {
  constructor(
    readonly code:
      | 'token'
      | 'permissions'
      | 'rejected'
      | 'unavailable'
      | 'invalid'
      | 'forbidden'
      | 'notReady'
      | 'expired'
      | 'unknown',
    readonly definite = false,
    /** Meta's own words for the person, when it gave any. */
    readonly detail?: string
  ) {
    super(code);
  }
}
/** Meta's text for people, with anything shaped like a credential removed. */
function said(error: GraphResponse['error'], token: string) {
  const text = [error?.error_user_title, error?.error_user_msg]
    .filter((v): v is string => typeof v === 'string' && v.trim() !== '')
    .join('. ')
    .split(token)
    .join('')
    .replace(/[A-Za-z0-9_-]{40,}/g, '')
    .slice(0, 500)
    .trim();
  return text || undefined;
}

export class Meta {
  constructor(
    private readonly token: string,
    private readonly send: typeof fetch = fetch
  ) {}
  private async graph(path: string, query: Record<string, string>, form?: Record<string, string>) {
    const url = new URL('https://graph.facebook.com/v26.0/' + path);
    url.search = new URLSearchParams(query).toString();
    const response = await this.send(url, {
      method: form ? 'POST' : 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
      headers: { Authorization: 'Bearer ' + this.token },
      body: form ? new URLSearchParams(form) : undefined
    });
    const result: GraphResponse = JSON.parse(
      new TextDecoder().decode(await readBoundedBody(response.body, 512 * 1024))
    );
    if (!response.ok || result.error) {
      const code = result.error?.code;
      console.error(
        'meta-uploads graph',
        JSON.stringify({
          path: path.replace(/\d{6,}/g, 'N'),
          status: response.status,
          code,
          subcode: result.error?.error_subcode,
          message: (result.error?.message ?? '').split(this.token).join('').slice(0, 300)
        })
      );
      const detail = said(result.error, this.token);
      if (
        response.status >= 400 &&
        response.status < 500 &&
        !result.error?.is_transient &&
        code !== undefined
      ) {
        if (code === 190) throw new UploadError('token', true, detail);
        if (code === 10 || code === 200) throw new UploadError('permissions', true, detail);
        if (code === 100) throw new UploadError('rejected', true, detail);
      }
      throw new UploadError('unavailable');
    }
    return result;
  }
  async businesses() {
    const list = new Map<string, Business>();
    const cursors = new Set<string>();
    let after = '';
    for (let page = 0; page < 100; page++) {
      // Never follow provider-supplied URLs, which may contain access tokens.
      const result = await this.graph('me/businesses', {
        fields: 'id,name',
        limit: '100',
        ...(after ? { after } : {})
      });
      if (!Array.isArray(result.data)) throw new UploadError('unavailable');
      for (const b of result.data) {
        if (!decimal(b.id) || typeof b.name !== 'string') throw new UploadError('unavailable');
        list.set(b.id, { id: b.id, name: b.name });
      }
      if (!result.paging?.next) return [...list.values()];
      after = result.paging.cursors?.after ?? '';
      if (!after || cursors.has(after)) break;
      cursors.add(after);
    }
    throw new UploadError('unavailable');
  }
  async me() {
    const { id, name } = await this.graph('me', { fields: 'id,name' });
    if (!decimal(id)) throw new UploadError('unavailable');
    return { id, name: typeof name === 'string' ? name : '' };
  }
  async create(path: string, form: Record<string, string>) {
    const { id } = await this.graph(path, {}, form);
    if (!decimal(id)) throw new UploadError('unknown');
    return id;
  }
  /**
   * A scheduled feed waits up to an hour for its first fetch. Ask Meta to read the
   * file now, once: a feed that already has an upload session is left alone.
   */
  async fetchOnce(feed: string, known?: string) {
    try {
      const { data } = await this.graph(feed + '/uploads', { fields: 'id', limit: '1' });
      if (Array.isArray(data) && data.length) return;
      const url = known ?? (await this.graph(feed, { fields: 'schedule' })).schedule?.url;
      if (typeof url !== 'string' || !url.startsWith('https://')) return;
      await this.graph(feed + '/uploads', {}, { url });
    } catch {
      /* The hourly schedule still fetches it. */
    }
  }
  async count(feed: string) {
    const result = await this.graph(feed, { fields: 'id,product_count' });
    const count = result.product_count;
    if (
      result.id !== feed ||
      typeof count !== 'number' ||
      !Number.isSafeInteger(count) ||
      count < 0
    )
      throw new UploadError('unavailable');
    return count;
  }
}

const feedUrl = (url: string) =>
  url.replace(/^(https:\/\/docs\.google\.com\/spreadsheets\/d\/[\w-]+).*$/, '$1/export?format=csv');

type Params = Record<string, string>;
export type Rpc = (params: Params) => Promise<unknown>;
export async function upload(input: Record<string, unknown>, rpc: Rpc, send: typeof fetch = fetch) {
  const { action, team, social, material, business, token } = input;
  if (!uuid(team)) throw new UploadError('invalid');
  const args: Params = { p_team: team };
  const db = (name: string, value?: string) =>
    rpc({ ...args, p_action: name, ...(value ? { p_value: value } : {}) });
  if (action === 'enabled') return { enabled: await db('enabled') };
  if (action === 'options') return await db('options');
  if (action === 'link') return await db('link');
  if (!uuid(social)) throw new UploadError('invalid');
  args.p_social = social;
  if (action === 'disconnect') return await db('disconnect');
  if (action === 'connect') {
    if (typeof token !== 'string' || !/^\S{16,4096}$/.test(token)) throw new UploadError('token');
    await db('options');
    const businesses = await new Meta(token, send).businesses();
    if (!businesses.length) throw new UploadError('permissions');
    await db('connect', token);
    return { businesses };
  }
  const stored = (await db('token')) as { token?: unknown; identified?: unknown } | null;
  const secret = stored?.token;
  if (typeof secret !== 'string' || !secret) throw new UploadError('token');
  const meta = new Meta(secret, send);
  if (action === 'businesses') {
    if (stored?.identified === false) await db('identify', (await meta.me()).id);
    return { businesses: await meta.businesses() };
  }
  if (!uuid(material) || !decimal(business) || (action !== 'create' && action !== 'status'))
    throw new UploadError('invalid');
  args.p_material = material;
  args.p_business = business;
  args.p_attempt = crypto.randomUUID();
  if (!(await meta.businesses()).some(b => b.id === business)) throw new UploadError('permissions');
  const current = (await db(action === 'create' ? 'claim' : 'status')) as Claim | Receipt;
  if (!('claimed' in current)) {
    if (current.stage === 'linked' && current.feed) {
      const count = await meta.count(current.feed);
      if (count === 0) await meta.fetchOnce(current.feed);
      return { ...current, stage: count > 0 ? 'ready' : 'linked', count };
    }
    return current;
  }
  let catalog = current.catalog;
  try {
    if (!catalog) {
      catalog = await meta.create(business + '/owned_product_catalogs', {
        name: current.name,
        vertical: 'commerce'
      });
      await db('catalog', catalog);
    }
    const url = feedUrl(current.url);
    const feed = await meta.create(catalog + '/product_feeds', {
      name: current.name,
      schedule: JSON.stringify({ interval: 'HOURLY', url })
    });
    const receipt = await db('feed', feed);
    await meta.fetchOnce(feed, url);
    return receipt;
  } catch (error) {
    const rejected = error instanceof UploadError && error.definite;
    await db(rejected ? 'rejected' : 'unknown');
    return {
      stage: rejected ? 'rejected' : 'unknown',
      catalog,
      reason: rejected ? error.code : 'unknown',
      ...(rejected && error.detail ? { detail: error.detail } : {})
    };
  }
}

export type ConnectRpc = (params: Params) => Promise<unknown>;
export type LoginConfig = { app: string; config: string };
/**
 * The page behind a connection link. It has no Soty session: the link's code is
 * its only authority, and it can only attach the Meta account that signed in.
 */
export async function connectByLink(
  input: Record<string, unknown>,
  rpc: ConnectRpc,
  login: LoginConfig | null,
  send: typeof fetch = fetch
) {
  const { action, code, token } = input;
  if (typeof code !== 'string' || !/^[\da-f]{64}$/.test(code)) throw new UploadError('expired');
  if (action === 'begin') {
    if (!login) throw new UploadError('unavailable');
    await rpc({ p_code: code, p_action: 'check' });
    return login;
  }
  if (action !== 'redeem') throw new UploadError('invalid');
  if (typeof token !== 'string' || !/^\S{16,4096}$/.test(token)) throw new UploadError('token');
  await rpc({ p_code: code, p_action: 'check' });
  const meta = new Meta(token, send);
  const me = await meta.me();
  if (!(await meta.businesses()).length) throw new UploadError('permissions');
  const result = (await rpc({
    p_code: code,
    p_action: 'connect',
    p_meta_user: me.id,
    p_name: me.name,
    p_token: token
  })) as { name?: unknown } | null;
  return { name: typeof result?.name === 'string' ? result.name : '' };
}
