#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Writes the browser origin's response headers, including the content policy.
 *
 * The origin this protects stores the local app's session token in browser
 * storage next to the account session, so any script injected into that page
 * reads the token and gains file access on every paired machine. The policy is
 * the cheapest high-impact change in the feature (FR-025/SC-008).
 *
 * Hashes for the two inline scripts are computed here rather than written by
 * hand, so editing a block without regenerating its hash fails the build
 * instead of shipping a page that silently refuses to run its own scripts.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INDEX = path.join(root, 'apps/web/index.html');
const HEADERS = path.join(root, 'apps/web/public/_headers');

/**
 * Supabase endpoints the page is allowed to talk to.
 *
 * Keep this generated, committed policy independent of the build machine's
 * environment. The exact project URL is already covered by these host
 * wildcards; adding it when VITE_SUPABASE_URL happens to be exported makes the
 * same source tree generate different bytes locally and in CI.
 */
const SUPABASE_ORIGINS = 'https://*.supabase.co wss://*.supabase.co';

/** Every inline `<script>` body in the document, in order. */
function inlineScripts(html) {
  return [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gu)].map(
    match => match[1]
  );
}

function sha256(source) {
  return `'sha256-${createHash('sha256').update(source, 'utf8').digest('base64')}'`;
}

// Git checks the file out with CRLF on Windows. Hash the canonical document
// bytes so a single source revision produces the same committed policy on
// every runner; Vite emits the normalized text during the production build.
const html = readFileSync(INDEX, 'utf8').replaceAll('\r\n', '\n');
const scriptHashes = inlineScripts(html).map(sha256);
if (scriptHashes.length === 0) {
  process.stderr.write('csp: no inline scripts found; the policy would be wrong.\n');
  process.exit(1);
}

/**
 * The local app, across ports.
 *
 * Production, beta and development bind different ports, and a policy naming
 * one literal port would break the other two. `http://127.0.0.1:*` covers the
 * loopback host without widening to anything reachable from outside the
 * machine.
 */
const LOCAL_APP = 'http://127.0.0.1:* http://localhost:*';

/**
 * Google's own folder chooser (feature 011). The page loads the Picker loader
 * from apis.google.com and the chooser itself renders inside a docs.google.com
 * frame; the loader talks back to its own origin. This is site-wide because a
 * single-page application keeps the policy of the document it first loaded,
 * so a route-scoped rule would break the moment someone navigated to the
 * connect screen from anywhere else. Nothing here is 'unsafe-*'.
 */
const PICKER_SCRIPT = 'https://apis.google.com';
const PICKER_FRAME = 'https://docs.google.com';

// Public deployment identifiers, never credentials. Keep these exact and
// independent of build-time secrets: granting every R2 account would also
// permit uploads to an unrelated tenant. Catalog previews use the public
// media origin; uploads use the private bucket's presigned S3 endpoint.
const CATALOG_UPLOAD_ORIGIN = 'https://d7c5658154bdbb4fb78abc8f624d0dc1.r2.cloudflarestorage.com';
const CATALOG_MEDIA_ORIGIN = 'https://catalog-images.soty.pp.ua';
// 057: private files of an R2 space, read through the space-read Worker with a grant. Pictures
// (`<img>`), video by Range (`<video>`) and the sign-out `/clear-site-data` call (fetch).
const SPACE_FILES_ORIGIN = 'https://files.soty.pp.ua';
// 094: the knowledge guide's videos. The player is YouTube's privacy-enhanced embed, created
// only after a press on the poster; the poster is the video's frame from YouTube's image host.
const YOUTUBE_FRAME = 'https://www.youtube-nocookie.com';
const YOUTUBE_POSTERS = 'https://i.ytimg.com';

// 099: Paddle's checkout window, opened over an invoice's page. The hosts are read from its script
// (Paddle publishes no list); the test pair is there for a check before real cards.
const PADDLE_FILES = 'https://cdn.paddle.com https://sandbox-cdn.paddle.com';
const PADDLE_FRAMES = 'https://buy.paddle.com https://sandbox-buy.paddle.com';

const policy = [
  "default-src 'self'",
  `script-src 'self' ${scriptHashes.join(' ')} ${PICKER_SCRIPT} https://cdn.paddle.com`,
  // The stylesheet is a file; inline styles assigned through `element.style`
  // are CSSOM writes and are not covered by this directive.
  `style-src 'self' 'unsafe-inline' ${PADDLE_FILES}`,
  `connect-src 'self' ${SUPABASE_ORIGINS} ${LOCAL_APP} ${PICKER_SCRIPT} ${CATALOG_UPLOAD_ORIGIN} ${SPACE_FILES_ORIGIN}`,
  // `data:` for an inline SVG in the stylesheet, `blob:` for a generated
  // download preview, and the avatar host for signed-in users. Ticketed
  // Google Drive image previews are served by the Supabase transfer endpoint,
  // while Agent previews come from loopback, so both origins are required for
  // the browser's `<img>` fetch rather than only for fetch/XHR.
  `img-src 'self' data: blob: https://lh3.googleusercontent.com https://*.supabase.co ${LOCAL_APP} ${CATALOG_MEDIA_ORIGIN} ${SPACE_FILES_ORIGIN} ${YOUTUBE_POSTERS} ${PADDLE_FILES}`,
  // Video previews play straight from the Supabase transfer endpoint, a
  // ticketed `Range` stream (`drive-transfer/range`). `<video>` is governed by
  // media-src, not connect-src, so without the Supabase origin here the
  // browser refused every team video preview while the same URL fetched fine.
  `media-src 'self' blob: https://*.supabase.co ${LOCAL_APP} ${SPACE_FILES_ORIGIN}`,
  `frame-src ${LOCAL_APP} ${PICKER_FRAME} ${YOUTUBE_FRAME} ${PADDLE_FRAMES}`,
  "frame-ancestors 'none'",
  "base-uri 'none'",
  // Sign-in is a redirect, not a form post. Widen to 'self' if a real form
  // target ever appears.
  "form-action 'none'",
  "object-src 'none'"
].join('; ');

/**
 * The knowledge guide's player starts by itself after the person pressed our poster (094).
 *
 * `allow="autoplay"` on the frame only passes on what the page itself holds, so with `autoplay=()`
 * the press on the poster loaded a player that stood still and asked to be pressed again. Both
 * members are needed: without `self` the page has nothing to pass on, and Chrome keeps the frame
 * still. No other origin is named, and the browser's own autoplay rules still apply.
 */
const AUTOPLAY = 'autoplay=(self "https://www.youtube-nocookie.com")';

const headers = `# Generated by scripts/generate-csp-headers.mjs — do not edit by hand.
#
# The hashes below cover the inline scripts in apps/web/index.html. Editing one
# without regenerating this file means the browser refuses to run it, so the
# generation is a build step rather than a checklist item.

/*
  Content-Security-Policy: ${policy}
  Strict-Transport-Security: max-age=31536000; includeSubDomains
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: accelerometer=(), ${AUTOPLAY}, camera=(), display-capture=(), encrypted-media=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), midi=(), payment=(), usb=(), xr-spatial-tracking=()
  Cross-Origin-Opener-Policy: same-origin
  X-Frame-Options: DENY

/
  Cache-Control: no-cache, no-store, must-revalidate
  X-Robots-Tag: index, follow

/index.html
  Cache-Control: no-cache, no-store, must-revalidate

/privacy
  Cache-Control: no-cache, no-store, must-revalidate
  X-Robots-Tag: index, follow

/terms
  Cache-Control: no-cache, no-store, must-revalidate
  X-Robots-Tag: index, follow

/data-deletion
  Cache-Control: no-cache, no-store, must-revalidate
  X-Robots-Tag: index, follow

/pricing
  Cache-Control: no-cache, no-store, must-revalidate
  X-Robots-Tag: index, follow

/install
  Cache-Control: no-cache, no-store, must-revalidate
  X-Robots-Tag: index, follow

/assets/*
  Cache-Control: public, max-age=0, must-revalidate
`;

if (process.argv.includes('--check')) {
  const current = readFileSync(HEADERS, 'utf8');
  if (current.replaceAll('\r\n', '\n') !== headers) {
    process.stderr.write(
      'csp: apps/web/public/_headers is stale. Run `npm run generate:csp` and commit the result.\n'
    );
    process.exit(1);
  }
  process.stdout.write('csp: headers are current.\n');
} else {
  writeFileSync(HEADERS, headers);
  process.stdout.write(`csp: wrote ${scriptHashes.length} script hash(es).\n`);
}
