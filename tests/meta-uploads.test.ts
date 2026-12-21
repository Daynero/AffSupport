import { describe, it, expect, vi } from 'vitest';
import { connectByLink, upload, type Rpc } from '../supabase/functions/meta-uploads/handler';
const team = crypto.randomUUID(),
  social = crypto.randomUUID(),
  material = crypto.randomUUID();
const token = 'test-token-only-0123456789';
const input = { team, social, material, business: '123', action: 'create' };
const list = { data: [{ id: '123', name: 'First' }] };
const feed = 'https://catalog-videos.soty.pp.ua/feeds/one.csv';
function setup(...responses: unknown[]) {
  const send = vi.fn<typeof fetch>(async () => {
    const value = responses.shift();
    if (value instanceof Error) throw value;
    return Response.json(value, {
      status: value && typeof value === 'object' && 'error' in value ? 400 : 200
    });
  });
  const rpc = vi.fn<Rpc>(async p => {
    if (p.p_action === 'token') return { token, identified: true };
    if (p.p_action === 'claim') return { claimed: true, name: 'Shop', url: feed };
    if (p.p_action === 'feed') return { stage: 'linked', catalog: '456', feed: p.p_value };
    return {};
  });
  return { send, rpc };
}
describe('Meta catalog pilot', () => {
  it('reads every BM from the selected token, without following a provider URL', async () => {
    const { send, rpc } = setup(
      { ...list, paging: { next: 'https://bad.invalid', cursors: { after: 'cursor' } } },
      { data: [{ id: '456', name: 'Two', secret: token }] }
    );
    const result = await upload({ ...input, action: 'connect', token }, rpc, send);
    expect(result).toEqual({ businesses: [...list.data, { id: '456', name: 'Two' }] });
    expect(String(send.mock.calls[1]?.[0])).toMatch(
      /^https:\/\/graph.facebook.com\/v26.0\/me\/businesses\?.*after=cursor/
    );
    expect(rpc.mock.calls.at(-1)?.[0].p_action).toBe('connect');
  });
  it('creates a catalog then attaches its Soty CSV, checkpointing both remote IDs', async () => {
    const { send, rpc } = setup(list, { id: '456' }, { id: '789' }, { data: [] }, { id: 'u1' });
    expect(await upload(input, rpc, send)).toEqual({
      stage: 'linked',
      catalog: '456',
      feed: '789'
    });
    expect(send.mock.calls.map(([u, init]) => init?.method + new URL(String(u)).pathname)).toEqual([
      'GET/v26.0/me/businesses',
      'POST/v26.0/123/owned_product_catalogs',
      'POST/v26.0/456/product_feeds',
      'GET/v26.0/789/uploads',
      'POST/v26.0/789/uploads'
    ]);
    expect((send.mock.calls[4]?.[1]?.body as URLSearchParams).get('url')).toBe(feed);
    expect(rpc.mock.calls.map(([p]) => p.p_action)).toEqual(['token', 'claim', 'catalog', 'feed']);
    const body = send.mock.calls[2]?.[1]?.body as URLSearchParams;
    expect(JSON.parse(body.get('schedule')!)).toEqual({ interval: 'HOURLY', url: feed });
    expect(String(body)).not.toContain(token);
  });
  it('refuses a forged BM before reserving or writing', async () => {
    const { send, rpc } = setup(list);
    await expect(upload({ ...input, business: '999' }, rpc, send)).rejects.toMatchObject({
      code: 'permissions'
    });
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it('refuses malformed writes and does not expose provider errors', async () => {
    const { send, rpc } = setup(list, { error: { code: 100, message: token } });
    const result = await upload(input, rpc, send);
    expect(result).toMatchObject({ stage: 'rejected', reason: 'rejected' });
    expect(JSON.stringify(result)).not.toContain(token);
    await expect(upload({ ...input, business: '../me' }, rpc, send)).rejects.toMatchObject({
      code: 'invalid'
    });
  });
  it('passes on what Meta tells the person, without anything shaped like a credential', async () => {
    const { send, rpc } = setup(list, {
      error: {
        code: 100,
        message: token,
        error_user_title: 'Catalog terms',
        error_user_msg: 'Accept the terms first ' + token + ' ' + 'x'.repeat(48)
      }
    });
    const result = await upload(input, rpc, send);
    expect(result).toMatchObject({
      stage: 'rejected',
      detail: 'Catalog terms. Accept the terms first'
    });
    expect(JSON.stringify(result)).not.toContain(token);
  });
  it('never replays a POST after uncertain transport', async () => {
    const { send, rpc } = setup(list, { id: '456' }, new Error(token));
    expect(await upload(input, rpc, send)).toEqual({
      stage: 'unknown',
      catalog: '456',
      reason: 'unknown'
    });
    expect(rpc.mock.calls.at(-1)?.[0].p_action).toBe('unknown');
  });
  it('resumes a rejected feed without recreating the catalog', async () => {
    const { send, rpc } = setup(list, { id: '789' });
    rpc.mockResolvedValueOnce({ token, identified: true }).mockResolvedValueOnce({
      claimed: true,
      catalog: '456',
      name: 'Shop',
      url: 'https://docs.google.com/spreadsheets/d/abc/edit'
    });
    await upload(input, rpc, send);
    expect(send.mock.calls.filter(([u]) => String(u).includes('owned_product_catalogs'))).toEqual(
      []
    );
    expect(String(send.mock.calls[1]?.[0])).toContain('/456/product_feeds');
    expect(decodeURIComponent(String(send.mock.calls[1]?.[1]?.body))).toContain(
      '/abc/export?format=csv'
    );
  });
  it.each([0, 3])('reports observed product count %i on re-open', async count => {
    const { send, rpc } = setup(list, { id: '789', product_count: count });
    rpc
      .mockResolvedValueOnce({ token, identified: true })
      .mockResolvedValueOnce({ stage: 'linked', catalog: '456', feed: '789' });
    expect(await upload({ ...input, action: 'status' }, rpc, send)).toMatchObject({
      stage: count ? 'ready' : 'linked',
      count
    });
    expect(send.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true);
  });
  it('asks Meta to read an empty feed once, using the schedule it already holds', async () => {
    const { send, rpc } = setup(
      list,
      { id: '789', product_count: 0 },
      { data: [] },
      { schedule: { url: feed } },
      { id: 'u1' }
    );
    rpc
      .mockResolvedValueOnce({ token, identified: true })
      .mockResolvedValueOnce({ stage: 'linked', catalog: '456', feed: '789' });
    await upload({ ...input, action: 'status' }, rpc, send);
    const post = send.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(post.map(([u]) => new URL(String(u)).pathname)).toEqual(['/v26.0/789/uploads']);
    expect((post[0]?.[1]?.body as URLSearchParams).get('url')).toBe(feed);
  });
  it('leaves a feed alone once Meta has an upload session for it', async () => {
    const { send, rpc } = setup(list, { id: '789', product_count: 0 }, { data: [{ id: 'u1' }] });
    rpc
      .mockResolvedValueOnce({ token, identified: true })
      .mockResolvedValueOnce({ stage: 'linked', catalog: '456', feed: '789' });
    await upload({ ...input, action: 'status' }, rpc, send);
    expect(send.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true);
  });
  it('a social connected by hand learns its Meta account on first use', async () => {
    const { send, rpc } = setup({ id: '42', name: 'Profile' }, list);
    rpc.mockResolvedValueOnce({ token, identified: false });
    await upload({ team, social, action: 'businesses' }, rpc, send);
    expect(rpc.mock.calls.map(([p]) => [p.p_action, p.p_value])).toEqual([
      ['token', undefined],
      ['identify', '42']
    ]);
  });
});

describe('Meta connection link', () => {
  const code = 'a'.repeat(64);
  const login = { app: '1', config: '2' };
  it('checks the link before handing out the login configuration', async () => {
    const rpc = vi.fn<Rpc>(async () => ({}));
    expect(await connectByLink({ action: 'begin', code }, rpc, login)).toEqual(login);
    expect(rpc).toHaveBeenCalledWith({ p_code: code, p_action: 'check' });
    await expect(connectByLink({ action: 'begin', code: 'x' }, rpc, login)).rejects.toMatchObject({
      code: 'expired'
    });
    await expect(connectByLink({ action: 'begin', code }, rpc, null)).rejects.toMatchObject({
      code: 'unavailable'
    });
  });
  it('attaches the signed-in Meta account and returns only the social name', async () => {
    const { send } = setup({ id: '42', name: 'Profile' }, list);
    const rpc = vi.fn<Rpc>(async p => (p.p_action === 'connect' ? { name: 'Profile' } : {}));
    const result = await connectByLink({ action: 'redeem', code, token }, rpc, login, send);
    expect(result).toEqual({ name: 'Profile' });
    expect(JSON.stringify(result)).not.toContain(token);
    expect(rpc.mock.calls.at(-1)?.[0]).toEqual({
      p_code: code,
      p_action: 'connect',
      p_meta_user: '42',
      p_name: 'Profile',
      p_token: token
    });
  });
  it('stores nothing for an account without a BM or a dead link', async () => {
    const { send } = setup({ id: '42', name: 'Profile' }, { data: [] });
    const rpc = vi.fn<Rpc>(async () => ({}));
    await expect(
      connectByLink({ action: 'redeem', code, token }, rpc, login, send)
    ).rejects.toMatchObject({ code: 'permissions' });
    expect(rpc.mock.calls.map(([p]) => p.p_action)).toEqual(['check']);
    const dead = vi.fn<Rpc>(async () => {
      throw new Error('expired');
    });
    await expect(
      connectByLink({ action: 'redeem', code, token }, dead, login, send)
    ).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(2);
  });
});
