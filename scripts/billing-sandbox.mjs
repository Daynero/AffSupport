#!/usr/bin/env node
// The stand-in payment page (099, beta only). It moves no money: a button on it sends the same
// signed event a real provider would, so the whole way of a payment can be walked by hand.
//
//   node --env-file=supabase/functions/.env.local scripts/billing-sandbox.mjs
//
// The secret is BILLING_SANDBOX_SECRET, the one the beta functions have. Loopback only.

import { createHmac, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

export const SANDBOX_PORT = 5199;
const WEBHOOK = 'http://127.0.0.1:54321/functions/v1/billing-webhook';
const PROVIDERS = ['sandbox', 'sandbox_crypto'];
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
/** How late «пізніше» is: long enough to see the page that waits. */
const LATE_MS = 8_000;

const ACTIONS = {
  pay: 'Заплатити',
  late: 'Заплатити, сигнал пізніше',
  pending: 'Гроші в дорозі',
  less: 'Заплатити половину',
  fail: 'Відмова',
  repeat: 'Повторити останній сигнал',
  refund: 'Повернути гроші'
};
/** After these the person goes back to Soty, as from a real page. */
const LEAVES = new Set(['pay', 'late', 'pending', 'less', 'fail']);

/** `ts=<unix seconds>;h1=<hex>` over `<ts>:<body>`: what `verifyWebhook` accepts. */
export function sign(secret, body, nowMs) {
  const seconds = Math.floor(nowMs / 1000);
  return `ts=${seconds};h1=${createHmac('sha256', secret).update(`${seconds}:`).update(body).digest('hex')}`;
}

/** What the page was opened for, or null: only addresses of this computer and whole sums. */
export function readCheckout(query) {
  const provider = query.get('provider') ?? '';
  const invoice = query.get('invoice') ?? '';
  const cents = Number(query.get('cents'));
  let back;
  try {
    back = new URL(query.get('back') ?? '');
  } catch {
    return null;
  }
  if (
    !PROVIDERS.includes(provider) ||
    !UUID.test(invoice) ||
    !Number.isSafeInteger(cents) ||
    cents <= 0 ||
    back.protocol !== 'http:' ||
    !LOOPBACK.has(back.hostname)
  )
    return null;
  return { provider, invoice: invoice.toLowerCase(), cents, back: back.toString() };
}

export function createSandbox({
  secret,
  webhook = WEBHOOK,
  fetcher = fetch,
  now = () => Date.now(),
  later = (run, ms) => setTimeout(run, ms)
}) {
  /** invoice → its one payment and what was said of it. */
  const known = new Map();
  const stateOf = checkout => {
    const key = `${checkout.provider}:${checkout.invoice}`;
    if (!known.has(key)) known.set(key, { payment: `pay_${randomUUID()}`, last: null, log: [] });
    return known.get(key);
  };

  async function send(checkout, state, body) {
    const line = { type: JSON.parse(body).type, answer: '…' };
    state.log.push(line);
    try {
      const reply = await fetcher(`${webhook}/${checkout.provider}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-soty-sandbox-signature': sign(secret, body, now())
        },
        body
      });
      const said = await reply.json().catch(() => null);
      line.answer = `${reply.status} ${said?.outcome ?? ''}`.trim();
    } catch {
      line.answer = 'немає відповіді';
    }
    return line.answer;
  }

  async function act(checkout, action) {
    const state = stateOf(checkout);
    if (action === 'repeat') return state.last ? send(checkout, state, state.last) : 'нема чого';
    const [type, amountCents] = {
      pay: ['paid', checkout.cents],
      late: ['paid', checkout.cents],
      pending: ['pending', null],
      less: ['paid', Math.ceil(checkout.cents / 2)],
      fail: ['failed', null],
      refund: ['refunded', null]
    }[action];
    const body = JSON.stringify({
      id: `evt_${randomUUID()}`,
      type,
      invoiceId: checkout.invoice,
      paymentId: state.payment,
      amountCents,
      currency: 'USD',
      occurredAt: new Date(now()).toISOString()
    });
    state.last = body;
    if (action !== 'late') return send(checkout, state, body);
    later(() => void send(checkout, state, body), LATE_MS);
    return `за ${LATE_MS / 1000} с`;
  }

  return { act, stateOf };
}

const escape = text =>
  String(text).replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);

function page(checkout, state) {
  const crypto = checkout.provider === 'sandbox_crypto';
  const log = state.log.map(line => `<li>${escape(line.type)} → ${escape(line.answer)}</li>`);
  return `<!doctype html><html lang="uk"><meta charset="utf-8">
<meta name="viewport" content="width=device-width"><title>Підставна оплата</title>
<style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#101114;color:#eee;
    font:16px/1.5 system-ui}
  main{width:min(360px,calc(100vw - 32px));display:grid;gap:12px}
  h1{margin:0;font-size:20px} strong{font-size:40px} p,ol{margin:0;color:#9aa}
  form{display:grid;gap:8px}
  button{font:inherit;padding:10px;border-radius:10px;border:1px solid #444;background:none;
    color:inherit;cursor:pointer}
  button:first-child{background:#eee;color:#111}
</style>
<main><h1>Підставна оплата: ${crypto ? 'крипта' : 'картка'}</h1>
<strong>$${(checkout.cents / 100).toFixed(2)}</strong>
<p>Грошей тут немає.</p>
<form method="post">${Object.entries(ACTIONS)
    .map(([action, name]) => `<button name="action" value="${action}">${name}</button>`)
    .join('')}</form>
<ol>${log.join('')}</ol><p><a style="color:inherit" href="${escape(checkout.back)}">До Soty</a></p>
</main></html>`;
}

async function readForm(request) {
  let text = '';
  for await (const chunk of request) {
    text += chunk;
    if (text.length > 1000) return new URLSearchParams();
  }
  return new URLSearchParams(text);
}

export function createSandboxServer(options) {
  const sandbox = createSandbox(options);
  return createServer(async (request, response) => {
    const host = request.headers.host ?? '';
    const answer = (status, body = '') => {
      response.writeHead(status, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store'
      });
      response.end(body);
    };
    // Another site open in the same browser must not press these buttons.
    if (!LOOPBACK.has(host.replace(/:\d+$/, ''))) return answer(403);
    if (request.method === 'POST' && request.headers.origin !== `http://${host}`)
      return answer(403);
    const address = new URL(request.url ?? '/', `http://${host}`);
    const checkout = address.pathname === '/' ? readCheckout(address.searchParams) : null;
    if (!checkout) return answer(404, 'Відкрийте цю сторінку з рахунку Soty.');
    if (request.method === 'POST') {
      const action = (await readForm(request)).get('action') ?? '';
      if (!Object.hasOwn(ACTIONS, action)) return answer(400);
      await sandbox.act(checkout, action);
      response.writeHead(303, { location: LEAVES.has(action) ? checkout.back : request.url });
      return response.end();
    }
    return answer(200, page(checkout, sandbox.stateOf(checkout)));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const secret = process.env.BILLING_SANDBOX_SECRET ?? '';
  const webhook = process.argv.find(value => value.startsWith('--webhook='))?.slice(10) || WEBHOOK;
  if (secret.length < 32 || !LOOPBACK.has(new URL(webhook).hostname)) {
    console.error('BILLING_SANDBOX_SECRET of 32 characters and a loopback --webhook are needed.');
    process.exit(1);
  }
  createSandboxServer({ secret, webhook }).listen(SANDBOX_PORT, '127.0.0.1', () =>
    console.log(`http://127.0.0.1:${SANDBOX_PORT}`)
  );
}
