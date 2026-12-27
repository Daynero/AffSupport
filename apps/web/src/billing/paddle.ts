/**
 * Paddle's own window over our page (099). Its checkout address is the invoice's page with
 * `_ptxn`, and the window is opened by Paddle's script, loaded only for such an invoice.
 */

const SCRIPT = 'https://cdn.paddle.com/paddle/v2/paddle.js';
const LOAD_MS = 15_000;

interface Paddle {
  Environment: { set: (name: 'sandbox') => void };
  Initialize: (options: {
    token: string;
    eventCallback: (event: { name?: string }) => void;
  }) => void;
  Checkout: {
    open: (options: { transactionId: string; settings: { theme: 'dark' } }) => void;
  };
}
declare global {
  interface Window {
    Paddle?: Paddle;
  }
}

/** The transaction of an invoice's own checkout; one from a link alone is never opened. */
export function ownTransaction(checkoutUrl: string | null, asked: string | null): string | null {
  if (!checkoutUrl || !asked) return null;
  try {
    return new URL(checkoutUrl).searchParams.get('_ptxn') === asked ? asked : null;
  } catch {
    return null;
  }
}

let ready: Promise<Paddle> | null = null;
let completed: () => void = () => undefined;

function script(): Promise<Paddle> {
  if (window.Paddle) return Promise.resolve(window.Paddle);
  return new Promise((resolve, reject) => {
    const element = document.createElement('script');
    const lost = () => {
      element.remove();
      reject(new Error('PADDLE_UNAVAILABLE'));
    };
    const timer = window.setTimeout(lost, LOAD_MS);
    element.src = SCRIPT;
    element.async = true;
    element.onload = () => {
      window.clearTimeout(timer);
      if (window.Paddle) resolve(window.Paddle);
      else lost();
    };
    element.onerror = () => {
      window.clearTimeout(timer);
      lost();
    };
    document.head.appendChild(element);
  });
}

/** `Initialize` may be called once a page; a load that failed is tried again. */
function start(token: string): Promise<Paddle> {
  ready ??= script().then(
    paddle => {
      if (token.startsWith('test_')) paddle.Environment.set('sandbox');
      paddle.Initialize({
        token,
        eventCallback: event => {
          if (event.name === 'checkout.completed') completed();
        }
      });
      return paddle;
    },
    (cause: unknown) => {
      ready = null;
      throw cause;
    }
  );
  return ready;
}

export async function openPaddle(
  transactionId: string,
  onCompleted: () => void,
  token = import.meta.env.VITE_PADDLE_CLIENT_TOKEN?.trim()
): Promise<void> {
  if (!token) throw new Error('PADDLE_UNAVAILABLE');
  completed = onCompleted;
  const paddle = await start(token);
  paddle.Checkout.open({ transactionId, settings: { theme: 'dark' } });
}
