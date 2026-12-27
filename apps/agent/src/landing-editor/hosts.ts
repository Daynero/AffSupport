/**
 * The other sites a landing shows pictures, videos, fonts and styles from. The preview may ask these
 * and nobody else: an address made up by a script would carry out whatever the script has read.
 */

const MAX_HOSTS = 100;
/** Sites whose pictures only count visitors; nobody would see that one is missing. */
const COUNTERS =
  /(?:^|\.)(?:facebook\.(?:com|net)|google-analytics\.com|googletagmanager\.com|googleadservices\.com|doubleclick\.net|mc\.yandex\.(?:ru|com)|top-fwz1\.mail\.ru|counter\.yadro\.ru|bat\.bing\.com|analytics\.tiktok\.com|ct\.pinterest\.com|px\.ads\.linkedin\.com|t\.co|analytics\.twitter\.com|tr\.snapchat\.com|hotjar\.com|clarity\.ms|scorecardresearch\.com|quantserve\.com)$/u;
/** Names of this computer and of the network around it: never a landing's business. */
const NEARBY = /(?:^|\.)(?:localhost|local|localdomain|internal|intranet|lan|home|corp|arpa)$/u;

/** Sources for the policy, `https://cdn.example`; `http:` lets the same host in over `https:` too. */
export function landingHosts(addresses: Iterable<string>): string[] {
  const hosts = new Set<string>();
  for (const address of addresses) {
    let url: URL;
    try {
      url = new URL(address.trim(), 'http://landing.invalid');
    } catch {
      continue;
    }
    const { protocol, hostname, host } = url;
    if (protocol !== 'http:' && protocol !== 'https:') continue;
    // A name with a dot and letters at its end: no numbers of a network, no bare names.
    if (!/^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*\.[a-z][a-z0-9-]*$/u.test(hostname)) continue;
    if (hostname === 'landing.invalid' || NEARBY.test(hostname) || COUNTERS.test(hostname))
      continue;
    hosts.add(`${protocol}//${host}`);
    // Its stylesheets hold nothing but addresses of the fonts themselves.
    if (hostname === 'fonts.googleapis.com') hosts.add('https://fonts.gstatic.com');
    if (hosts.size >= MAX_HOSTS) break;
  }
  return [...hosts].slice(0, MAX_HOSTS);
}
