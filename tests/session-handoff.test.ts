// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const site = { current: 'https://soty.pp.ua' };
const agent = { current: 'http://127.0.0.1:43120' };

vi.mock('../apps/web/src/lib/config', () => ({
  configuredSiteUrl: () => site.current,
  configuredAgentOrigin: () => agent.current,
  servedByAgent: (origin: string = location.origin) => origin === agent.current
}));

const {
  allowedHandoffReturn,
  asksForOwnSession,
  asksToChooseAccount,
  claimHandoffAttempt,
  declineHandoff,
  HANDOFF_PATH,
  handoffDeclined,
  handoffDeliveryUrl,
  handoffRequestUrl,
  handoffSearchAfterChoice,
  handoffTicketUrl,
  leaveForWebsite,
  releaseHandoffAttempts,
  safeNext,
  sessionHandoffOrigin,
  takeDeliveredSession
} = await import('../apps/web/src/auth/session-handoff');

/** jsdom cannot change origin, so tests state which origin they are speaking as. */
function speakingAsTheAgentCopy() {
  agent.current = location.origin;
}

function speakingAsTheWebsite() {
  agent.current = 'http://127.0.0.1:43120';
}

describe('carrying one sign-in from the website into the Agent copy', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    history.replaceState(null, '', '/');
    site.current = 'https://soty.pp.ua';
    speakingAsTheWebsite();
  });

  it('asks the website only from the Agent copy, and only when it is elsewhere', () => {
    expect(sessionHandoffOrigin()).toBe(null);

    speakingAsTheAgentCopy();
    expect(sessionHandoffOrigin()).toBe('https://soty.pp.ua');

    // A beta package serves the site and the Agent from one origin: there is no
    // second storage area to fetch a session from, and asking would be a
    // redirect to ourselves.
    site.current = location.origin;
    expect(sessionHandoffOrigin()).toBe(null);
    expect(handoffRequestUrl('/compressor')).toBe(null);
  });

  it('names itself and where it wants to land when it asks', () => {
    speakingAsTheAgentCopy();

    const url = new URL(handoffRequestUrl('/compressor')!);

    expect(url.origin).toBe('https://soty.pp.ua');
    expect(url.pathname).toBe(HANDOFF_PATH);
    expect(url.searchParams.get('returnTo')).toBe(location.origin);
    expect(url.searchParams.get('next')).toBe('/compressor');
  });

  it('hands a session to this installation Agent and to nothing else', () => {
    expect(allowedHandoffReturn('http://127.0.0.1:43120')).toBe('http://127.0.0.1:43120');
    expect(allowedHandoffReturn('http://127.0.0.1:43120/pair')).toBe('http://127.0.0.1:43120');

    // Everything below would be a live session delivered to someone else.
    expect(allowedHandoffReturn('https://evil.example')).toBe(null);
    expect(allowedHandoffReturn('http://evil.example')).toBe(null);
    expect(allowedHandoffReturn('http://127.0.0.1:8080')).toBe(null);
    expect(allowedHandoffReturn('http://127.0.0.1.evil.example')).toBe(null);
    expect(allowedHandoffReturn('javascript:alert(1)')).toBe(null);
    expect(allowedHandoffReturn('//127.0.0.1:43120')).toBe(null);
    expect(allowedHandoffReturn('')).toBe(null);
    expect(allowedHandoffReturn(null)).toBe(null);
  });

  it('sends the session in the fragment, which never reaches a server', () => {
    const url = new URL(
      handoffDeliveryUrl(
        'http://127.0.0.1:43120',
        { access_token: 'access-value', refresh_token: 'refresh-value' },
        '/account'
      )
    );

    expect(url.search).toBe('');
    const fragment = new URLSearchParams(url.hash.slice(1));
    expect(fragment.get('access_token')).toBe('access-value');
    expect(fragment.get('refresh_token')).toBe('refresh-value');
    expect(fragment.get('next')).toBe('/account');
  });

  it('takes the delivered session and leaves no trace in the address bar', () => {
    history.replaceState(null, '', `${HANDOFF_PATH}#access_token=a&refresh_token=r&next=/account`);

    const delivered = takeDeliveredSession();

    expect(delivered).toEqual({ accessToken: 'a', refreshToken: 'r', next: '/account' });
    expect(location.hash).toBe('');
    expect(location.pathname).toBe(HANDOFF_PATH);
  });

  it('asks for a session of its own, in a word an older website ignores', () => {
    speakingAsTheAgentCopy();

    const url = new URL(handoffRequestUrl('/compressor')!);

    expect(asksForOwnSession(url.searchParams)).toBe(true);
    // An installed app older than the ticket sends no such word.
    expect(asksForOwnSession(new URLSearchParams('returnTo=x&next=%2F'))).toBe(false);
    expect(asksForOwnSession(new URLSearchParams('session=shared'))).toBe(false);
  });

  it('asks the website to let the person pick the account only after a sign-out here', () => {
    speakingAsTheAgentCopy();

    expect(asksToChooseAccount(new URL(handoffRequestUrl('/')!).searchParams)).toBe(false);
    expect(handoffDeclined()).toBe(false);

    declineHandoff();
    expect(handoffDeclined()).toBe(true);
    const url = new URL(handoffRequestUrl('/', { chooseAccount: handoffDeclined() })!);
    expect(asksToChooseAccount(url.searchParams)).toBe(true);
    // Everything else about the request is unchanged.
    expect(asksForOwnSession(url.searchParams)).toBe(true);
    expect(url.searchParams.get('returnTo')).toBe(location.origin);

    releaseHandoffAttempts();
    expect(handoffDeclined()).toBe(false);
  });

  it('drops the question, and nothing else, once the account is being chosen', () => {
    expect(
      handoffSearchAfterChoice(
        '?returnTo=http%3A%2F%2F127.0.0.1%3A43120&next=%2Fa&session=own&account=choose'
      )
    ).toBe('?returnTo=http%3A%2F%2F127.0.0.1%3A43120&next=%2Fa&session=own');
    expect(handoffSearchAfterChoice('?returnTo=x')).toBe('?returnTo=x');
    expect(handoffSearchAfterChoice('')).toBe('');
  });

  it('delivers a ticket in the fragment and reads it back once', () => {
    const ticket = 'c'.repeat(56);
    const url = new URL(handoffTicketUrl('http://127.0.0.1:43120', ticket, '/account'));
    expect(url.origin).toBe('http://127.0.0.1:43120');
    expect(url.pathname).toBe(HANDOFF_PATH);
    expect(url.search).toBe('');

    history.replaceState(null, '', `${HANDOFF_PATH}${url.hash}`);
    expect(takeDeliveredSession()).toEqual({ ticket, next: '/account' });
    expect(location.hash).toBe('');
    expect(takeDeliveredSession()).toBe(null);
  });

  it('takes nothing that only claims to be a ticket', () => {
    history.replaceState(
      null,
      '',
      `${HANDOFF_PATH}#ticket=${encodeURIComponent('not a ticket')}&access_token=a&refresh_token=r`
    );

    // Not the pair either: a delivery is one thing or the other.
    expect(takeDeliveredSession()).toBe(null);
    expect(location.hash).toBe('');
  });

  it('reports no session rather than half of one', () => {
    history.replaceState(null, '', `${HANDOFF_PATH}#access_token=a`);

    expect(takeDeliveredSession()).toBe(null);
    expect(location.hash).toBe('');
  });

  it('will not be talked into landing anywhere but inside the app', () => {
    // `next` comes back from another origin, so treating it as a URL would make
    // the app a redirector for whoever set it.
    expect(safeNext('/compressor')).toBe('/compressor');
    expect(safeNext('https://evil.example')).toBe('/');
    expect(safeNext('//evil.example')).toBe('/');
    expect(safeNext(null)).toBe('/');
    // And never back into the exchange itself, which would loop.
    expect(safeNext(HANDOFF_PATH)).toBe('/');
    expect(safeNext('/auth/callback?code=1')).toBe('/');
  });

  it('asks twice on its own, then hands the decision to the user', () => {
    expect(claimHandoffAttempt()).toBe(true);
    expect(claimHandoffAttempt()).toBe(true);
    expect(claimHandoffAttempt()).toBe(false);

    releaseHandoffAttempts();
    expect(claimHandoffAttempt()).toBe(true);
  });

  it('comes back from the website at the sign-in screen, not frozen mid-ask', () => {
    // jsdom cannot navigate; the leave is only observed through what it leaves behind.
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    leaveForWebsite('https://soty.pp.ua/auth/handoff');
    // An ordinary show (the page loading again) is not a return from the cache.
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false }));
    expect(claimHandoffAttempt()).toBe(true);
    releaseHandoffAttempts();

    leaveForWebsite('https://soty.pp.ua/auth/handoff');
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    // Back is the person saying no: the restarted page does not leave again on its own.
    expect(claimHandoffAttempt()).toBe(false);
    quiet.mockRestore();
  });

  it('stops asking once the user has signed out, until they ask to sign in', () => {
    // Otherwise signing out in the app would be undone immediately: the next ask
    // finds the website session still live and signs the user back in.
    declineHandoff();

    expect(claimHandoffAttempt()).toBe(false);
    // Durable, because "Open Soty" opens a new tab every time.
    expect(sessionStorage.length).toBe(0);
    expect(localStorage.getItem('wishly.auth.handoff-declined.v1')).toBe('1');

    releaseHandoffAttempts();
    expect(claimHandoffAttempt()).toBe(true);
  });
});
