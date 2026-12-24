import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  AGENT_PRODUCT_NAME,
  PRODUCT_NAME,
  PRODUCTION_SITE_ORIGIN,
  RELEASE_ARTIFACT_NAME,
  RELEASE_DOWNLOAD_URL
} from '../packages/shared/src/release';
import { PRODUCTION_PROFILE } from '../packages/shared/src/environment';
import { translate } from '../apps/web/src/i18n';
import { translationKeys } from './support/translation-keys';

const OLD_BRAND = /Local Video Compressor/;

describe('Soty brand identity', () => {
  it('names the product and local application Soty', () => {
    expect(PRODUCT_NAME).toBe('Soty');
    expect(AGENT_PRODUCT_NAME).toBe('Soty');
    expect(translate('en', 'appName')).toBe('Soty');
    expect(translate('uk', 'appName')).toBe('Soty');
  });

  it('uses Soty in connection and install strings in both languages', () => {
    expect(translate('en', 'agentConnected')).toBe('Soty connected');
    expect(translate('uk', 'agentConnected')).toBe('Soty підключено');
    // Not "не запущено": this page cannot tell a missing Agent apart from a
    // browser that refuses to look at loopback, and claiming the app is off
    // sends people to reinstall one they already have.
    expect(translate('uk', 'agentNotRunning')).toBe('Soty не підключено');
    expect(translate('en', 'agentNotRunning')).toBe('Soty not connected');
    expect(translate('uk', 'agentUpdateRequired')).toBe('Потрібне оновлення Soty');
    expect(translate('uk', 'downloadAgent')).toBe('Встановити Soty');
    expect(translate('en', 'downloadAgent')).toBe('Install Soty');
  });

  it('leaves no old brand names in either dictionary', () => {
    const text = translationKeys
      .flatMap(key => [translate('en', key), translate('uk', key)])
      .join(' ');
    expect(text).not.toMatch(OLD_BRAND);
  });

  it('publishes release artifacts under the Soty name', () => {
    expect(RELEASE_ARTIFACT_NAME).toMatch(/^Soty-v.+-macOS-arm64\.dmg$/);
    expect(RELEASE_DOWNLOAD_URL).toContain(RELEASE_ARTIFACT_NAME);
  });

  it('serves the hosted page from the canonical custom origin configured in one place', () => {
    expect(PRODUCTION_SITE_ORIGIN).toBe('https://soty.pp.ua');
    const env = readFileSync('config/production.env', 'utf8');
    expect(env.match(/^PUBLIC_SITE_ORIGIN=(.+)$/m)?.[1]?.trim()).toBe(PRODUCTION_SITE_ORIGIN);
  });

  it('brands the web document metadata', () => {
    const html = readFileSync('apps/web/index.html', 'utf8');
    expect(html).toContain('<title>Soty — безкоштовні інструменти для медіабаєрів</title>');
    expect(html).toContain('content="Безкоштовні інструменти для медіабаєрів."');
    // The script that turns the head English before the app runs says the app's own words.
    expect(html).toContain(`document.title = '${translate('en', 'pageTitleHome')}'`);
    expect(html).toContain(`'content', '${translate('en', 'publicHomeTitle')}'`);
    expect(html).toContain('href="/icon-192.png"');
    expect(html).toContain('rel="apple-touch-icon"');
    expect(html).toContain('rel="manifest"');
    expect(html).toMatch(
      /property="og:title" content="Soty — безкоштовні інструменти для медіабаєрів"/
    );
    expect(html).toContain('content="%SITE_ORIGIN%/soty-share-preview-v2.png"');
    expect(html).toContain('property="og:image:width" content="1200"');
    expect(html).toContain('property="og:image:height" content="630"');
    expect(html).toContain('name="twitter:image"');
    // Dark only (092): the browser's bar and the installed app's splash are the app's own dark.
    expect(html).toMatch(/name="theme-color" content="#120e1f"/);
    // The production origin is injected at build time from shared config.
    expect(html).toContain('%SITE_ORIGIN%');
    expect(html).not.toMatch(OLD_BRAND);

    const manifest = JSON.parse(readFileSync('apps/web/public/manifest.webmanifest', 'utf8'));
    expect(manifest.name).toBe('Soty');
    expect(manifest.theme_color).toBe('#120e1f');
    expect(manifest.background_color).toBe('#120e1f');
  });

  it('keeps every compatibility and social image on the approved Soty assets', () => {
    expect(existsSync('apps/web/public/icon-512.png')).toBe(true);
    expect(existsSync('apps/web/public/soty-app-icon.png')).toBe(false);
    expect(existsSync('apps/web/public/soty-share-preview-v2.png')).toBe(true);
    expect(existsSync('apps/web/public/soty-share-preview.png')).toBe(false);
    expect(existsSync('apps/web/public/og-image.png')).toBe(false);
    expect(existsSync('apps/web/public/soty-logo.png')).toBe(false);
    expect(readFileSync('packaging/DmgBackground.swift', 'utf8')).not.toContain(
      'favicon.svg W path'
    );
  });

  it('keeps the public OAuth home page crawlable', () => {
    const headers = readFileSync('apps/web/public/_headers', 'utf8');
    expect(headers).toMatch(/\/[\s\S]*X-Robots-Tag: index, follow/);
  });

  it('keeps the packaged agent branded as Soty without touching its bundle id', () => {
    const plist = readFileSync('packaging/Info.plist', 'utf8');
    expect(plist).toContain('<string>Soty</string>');
    expect(plist).toContain('<string>local.video.compressor.test</string>');
    expect(plist).not.toContain('Local Video Compressor');

    const launcher = readFileSync('packaging/Launcher.swift', 'utf8');
    expect(launcher).toContain('__APP_NAME__');
    // The name is passed through from the shared profile, so assert both ends:
    // the profile carries the brand, and packaging wires that slot rather than
    // spelling it out a second time.
    expect(PRODUCTION_PROFILE.appName).toBe('Soty');
    expect(readFileSync('scripts/package-mac.sh', 'utf8')).toContain('APP_NAME=$app_name');
    // The health handshake identifier is a compatibility constant, not a brand.
    expect(launcher).toContain('local-video-compressor-agent');
    expect(launcher).not.toMatch(/"[^"]*Local Video Compressor[^"]*"/);
  });
});

describe('Soty design system', () => {
  const css = readFileSync('apps/web/src/styles.css', 'utf8');
  /* Every value moved here in 021; the screen stylesheet only names them. */
  const tokens = readFileSync('apps/web/src/styles/tokens.css', 'utf8');

  it('builds the palette and motion system on shared tokens', () => {
    for (const token of [
      '--purple-500: #7c59e0',
      '--color-accent: var(--color-secondary-solid)',
      '--color-secondary-solid: var(--purple-600)',
      '--gradient-progress',
      '--ease-standard: var(--ease-out-curve)',
      '--dur-control',
      '--dur-section'
    ]) {
      expect(tokens).toContain(token);
    }
    // The previous blue accent must be gone, from both files.
    expect(`${tokens}${css}`).not.toMatch(/#3559c7|#2949ad|#edf2ff/i);
  });

  it('keeps semantic colors non-purple', () => {
    expect(tokens).toContain('--color-success-solid: #18794e');
    expect(tokens).toContain('--color-warning-solid: #9a6700');
    expect(tokens).toContain('--color-error-solid: #b42318');
    // And each role's alias points at its own solid rather than at a value.
    for (const role of ['success', 'warning', 'error']) {
      expect(tokens).toContain(`--color-${role}: var(--color-${role}-solid)`);
    }
  });

  it('disables decorative loops under prefers-reduced-motion', () => {
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(reduced).toContain('.soty-skeleton');
    expect(reduced).toContain('animation: none !important');
    // The flowing bar is the inventory's since the shim went (070 T065); its
    // pause lives with it, in components.css.
    const components = readFileSync(
      new URL('../apps/web/src/styles/components.css', import.meta.url),
      'utf8'
    );
    const inventoryReduced = components.slice(
      components.indexOf(
        '@media (prefers-reduced-motion: reduce)',
        components.indexOf('.ui-progress')
      )
    );
    expect(inventoryReduced).toMatch(
      /\.ui-progress\.is-flowing \.ui-progress-fill \{\s*animation: none;/u
    );
  });

  it('keeps every full-page header on shared geometry tokens', () => {
    for (const token of [
      '--app-header-height: 62px',
      '--app-header-padding-inline: 16px',
      '--app-header-logo-height: 55.2px',
      '--app-header-control-icon-size: 23px'
    ]) {
      expect(css).toContain(token);
    }
    expect(css).toMatch(/\.app-shell\s*{[\s\S]*?--topbar-h: var\(--app-header-height\)/);
    expect(css).toMatch(
      /\.login-topbar,\s*\.legal-topbar\s*{[\s\S]*?min-height: var\(--app-header-height\);[\s\S]*?padding: 0 var\(--app-header-padding-inline\)/
    );
    // The shell gutter is the header padding until the shell stops filling the viewport.
    expect(css).toMatch(/--shell-gutter: max\(var\(--app-header-padding-inline\)/);
  });

  it('reserves tabular numbers for timers, progress and metrics', () => {
    // The free tools' queue has its own sheet: the run line, the outcome and a file's sizes.
    const bench = readFileSync('apps/web/src/styles/tool-bench.css', 'utf8');
    for (const [sheet, selector] of [
      [css, '.job-timer {'],
      [bench, '.batch-outcome {'],
      [bench, '.file-row-sizes {']
    ] as const) {
      expect(sheet).toContain(selector);
      const block = sheet.slice(sheet.indexOf(selector));
      expect(block.slice(0, block.indexOf('}'))).toContain('font-variant-numeric: tabular-nums');
    }
  });
});
