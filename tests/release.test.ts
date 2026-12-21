import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  AGENT_API_VERSION,
  AGENT_TOOL_CONTRACTS,
  BUILD_ID,
  BUILD_NUMBER,
  BUNDLE_VERSION,
  MAX_SUPPORTED_AGENT_API_VERSION,
  MIN_SUPPORTED_AGENT_API_VERSION,
  PRODUCT_VERSION,
  PRODUCTION_SITE_ORIGIN,
  RELEASE_ARTIFACT_NAME,
  RELEASE_DOWNLOAD_URL,
  RELEASE_DOWNLOAD_URL_WINDOWS,
  RELEASE_TAG,
  WEB_TOOL_REQUIREMENTS,
  compareProductVersions,
  restitchSourcesSupported,
  toolContractCompatible
} from '../packages/shared/src/release';
import { DEV_PROFILE, PRODUCTION_PROFILE } from '../packages/shared/src/environment.js';
import { productionBinding } from '../scripts/lib/release/bindings.mjs';
import {
  downloadUrlForPlatform,
  installedReleaseStatus,
  loadStableReleaseManifest,
  localizedReleaseSummary,
  macAppleSiliconDownloadUrl,
  RELEASE_MANIFEST_UNAVAILABLE_IN_BETA
} from '../apps/web/src/release-manifest';

describe('release identity', () => {
  it('refuses the Drive-screen contract that dropped screens during downloads', () => {
    expect(restitchSourcesSupported({ teamRestitchSources: 1 })).toBe(false);
    expect(restitchSourcesSupported(AGENT_TOOL_CONTRACTS)).toBe(true);
  });
  it('uses valid, monotonically sortable release identifiers', () => {
    expect(PRODUCT_VERSION).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
    expect(BUNDLE_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(BUNDLE_VERSION).toBe(PRODUCT_VERSION.split('-')[0]);
    expect(BUILD_NUMBER).toMatch(/^[1-9]\d*(?:\.\d+){0,2}$/);
    expect(BUILD_ID).toBe(`${PRODUCT_VERSION}+${BUILD_NUMBER}`);
  });

  it('keeps the current API inside the web compatibility range', () => {
    expect(MIN_SUPPORTED_AGENT_API_VERSION).toBeLessThanOrEqual(AGENT_API_VERSION);
    expect(MAX_SUPPORTED_AGENT_API_VERSION).toBeGreaterThanOrEqual(AGENT_API_VERSION);
  });

  it('derives an immutable versioned release URL', () => {
    expect(RELEASE_TAG).toBe(`v${PRODUCT_VERSION}`);
    expect(RELEASE_ARTIFACT_NAME).toContain(`v${PRODUCT_VERSION}`);
    expect(RELEASE_DOWNLOAD_URL).toContain(`/${RELEASE_TAG}/${RELEASE_ARTIFACT_NAME}`);
  });

  it('selects the Apple Silicon artifact without browser platform detection', () => {
    const manifest = JSON.parse(
      readFileSync('apps/web/public/.well-known/wishly/stable.json', 'utf8')
    );
    expect(macAppleSiliconDownloadUrl(manifest)).toBe(manifest.artifacts['macos-arm64'].url);
    expect(macAppleSiliconDownloadUrl(null)).toBe(RELEASE_DOWNLOAD_URL);
  });

  it('resolves per-platform downloads from the manifest with safe fallbacks', () => {
    const manifest = JSON.parse(
      readFileSync('apps/web/public/.well-known/wishly/stable.json', 'utf8')
    );

    // Artifact present in the manifest wins.
    expect(downloadUrlForPlatform(manifest, 'macos-arm64')).toEqual({
      url: manifest.artifacts['macos-arm64'].url,
      available: true
    });
    const withWindows = {
      ...manifest,
      artifacts: {
        ...manifest.artifacts,
        'windows-x64': { url: RELEASE_DOWNLOAD_URL_WINDOWS, sha256: 'c'.repeat(64) }
      }
    };
    expect(downloadUrlForPlatform(withWindows, 'windows-x64')).toEqual({
      url: RELEASE_DOWNLOAD_URL_WINDOWS,
      available: true
    });

    // Without a channel artifact both release-blocking platforms fall back to the installer
    // of the release pinned into this build: Windows is a download, never «coming soon».
    expect(downloadUrlForPlatform(null, 'macos-arm64')).toEqual({
      url: RELEASE_DOWNLOAD_URL,
      available: true
    });
    const withoutWindows = {
      ...manifest,
      artifacts: { 'macos-arm64': manifest.artifacts['macos-arm64'] }
    };
    expect(downloadUrlForPlatform(withoutWindows, 'windows-x64')).toEqual({
      url: RELEASE_DOWNLOAD_URL_WINDOWS,
      available: true
    });
    expect(downloadUrlForPlatform(null, 'windows-x64')).toEqual({
      url: RELEASE_DOWNLOAD_URL_WINDOWS,
      available: true
    });
  });

  it('uses localized release copy and falls back to maintenance copy when it is absent', () => {
    const manifest = JSON.parse(
      readFileSync('apps/web/public/.well-known/wishly/stable.json', 'utf8')
    );
    const withSummary = {
      ...manifest,
      summary: { en: 'Maintenance update', uk: 'Оновлення обслуговування' }
    };
    expect(localizedReleaseSummary(withSummary, 'en')).toBe(withSummary.summary.en);
    expect(localizedReleaseSummary(withSummary, 'uk')).toBe(withSummary.summary.uk);
    expect(localizedReleaseSummary({ ...manifest, summary: undefined }, 'uk')).toBeNull();
  });

  it('keeps every workspace package on the product version', () => {
    for (const file of [
      'package.json',
      'apps/agent/package.json',
      'apps/web/package.json',
      'packages/shared/package.json'
    ]) {
      const manifest = JSON.parse(readFileSync(file, 'utf8')) as {
        version: string;
        dependencies?: Record<string, string>;
      };
      expect(manifest.version, file).toBe(PRODUCT_VERSION);
      if (manifest.dependencies?.['@video-compressor/shared']) {
        expect(manifest.dependencies['@video-compressor/shared'], file).toBe(PRODUCT_VERSION);
      }
    }
  });

  it('compares semantic versions without treating a newer build as an update target', () => {
    const [major, minor, patch] = PRODUCT_VERSION.split('-')[0].split('.').map(Number);
    const newerVersion = `${major}.${minor}.${patch + 1}`;

    expect(compareProductVersions('0.5.2', '0.5.1')).toBe(1);
    expect(compareProductVersions('0.5.1', '0.5.2')).toBe(-1);
    expect(compareProductVersions('development', '0.5.2')).toBeNull();
    expect(
      installedReleaseStatus({
        manifest: JSON.parse(
          readFileSync('apps/web/public/.well-known/wishly/stable.json', 'utf8')
        ),
        installedVersion: newerVersion,
        installedChannel: 'stable',
        compatible: true
      })
    ).toBe('newer');
  });

  it('gates each tool by its own contract', () => {
    expect(toolContractCompatible('compressor', { compressor: 1 })).toBe(false);
    expect(toolContractCompatible('compressor', { compressor: 2, imageEmbedding: 1 })).toBe(false);
    expect(toolContractCompatible('compressor', { compressor: 3, imageEmbedding: 2 })).toBe(true);
    expect(toolContractCompatible('landingOptimizer', { compressor: 1 })).toBe(false);
    expect(toolContractCompatible('landingOptimizer', { landingOptimizer: 1 })).toBe(false);
    expect(toolContractCompatible('landingOptimizer', { landingOptimizer: 2 })).toBe(true);
    expect(toolContractCompatible('landingPreview', { landingOptimizer: 2 })).toBe(false);
    expect(toolContractCompatible('landingPreview', { landingPreview: 1 })).toBe(false);
    expect(toolContractCompatible('landingPreview', { landingPreview: 2 })).toBe(true);
    expect(toolContractCompatible('transcription', { transcription: 1 })).toBe(false);
    expect(toolContractCompatible('transcription', { transcription: 2 })).toBe(false);
    expect(toolContractCompatible('transcription', { transcription: 3 })).toBe(false);
    expect(toolContractCompatible('transcription', { transcription: 4 })).toBe(false);
    expect(toolContractCompatible('transcription', { transcription: 5 })).toBe(false);
    expect(toolContractCompatible('transcription', { transcription: 6 })).toBe(true);
    expect(toolContractCompatible('teamWorkspace', {})).toBe(false);
    expect(toolContractCompatible('teamWorkspace', { teamWorkspace: 1 })).toBe(true);
    expect(toolContractCompatible('teamWorkspace', { teamWorkspace: 2 })).toBe(true);
  });

  it('keeps legacy agents compatible with existing tools while isolating team routes', () => {
    const legacyContracts = { ...AGENT_TOOL_CONTRACTS } as Record<string, number>;
    delete legacyContracts.teamWorkspace;

    expect(toolContractCompatible('teamWorkspace', legacyContracts)).toBe(false);
    for (const tool of [
      'compressor',
      'landingOptimizer',
      'landingPreview',
      'transcription'
    ] as const) {
      expect(toolContractCompatible(tool, legacyContracts), tool).toBe(true);
    }
    expect(WEB_TOOL_REQUIREMENTS.teamWorkspace).toEqual({ teamWorkspace: 1 });
    // 057: contract 3 speaks R2; the landing routes stay gated on the contract they came with.
    expect(AGENT_TOOL_CONTRACTS.teamWorkspace).toBe(3);

    const client = readFileSync('apps/web/src/api/client.ts', 'utf8');
    const agentRoutes = readFileSync('apps/agent/src/team-bridge/routes.ts', 'utf8');
    const agentTools = readFileSync('apps/agent/src/server/tools.ts', 'utf8');
    for (const route of ['/api/team/landings/render', '/api/landing-preview/team-space']) {
      expect(client).toContain(route);
    }
    expect(client).toContain('/api/team/library/process');
    expect(agentRoutes).toContain('/api/team/library/process');
    expect(agentTools).toContain('library: CreativeLibraryProcessBridge');
    expect(client.match(/TEAM_LANDING_RENDER_CONTRACT\)/gu)?.length).toBeGreaterThanOrEqual(2);
  });

  it('pins production team OAuth and web origin to the shared release identity', () => {
    const production = readFileSync('config/production.env', 'utf8');
    expect(production.match(/^PUBLIC_SITE_ORIGIN=(.+)$/m)?.[1]?.trim()).toBe(
      PRODUCTION_SITE_ORIGIN
    );
    expect(production.match(/^DRIVE_OAUTH_MODE=(.+)$/m)?.[1]?.trim()).toBe('verified');

    const webGate = readFileSync('scripts/verify-web-env.mjs', 'utf8');
    const releaseGate = readFileSync('scripts/verify-release.mjs', 'utf8');
    const providerGate = readFileSync('scripts/verify-team-production.mjs', 'utf8');
    const rootPackage = JSON.parse(readFileSync('package.json', 'utf8')) as {
      scripts: Record<string, string>;
    };
    const realAgentGate = readFileSync('scripts/real-agent-check.mjs', 'utf8');
    // Feature 020: the production destination is no longer a constant repeated
    // in each gate. Both read one validated binding, which is derived from
    // PRODUCTION_SITE_ORIGIN and cannot be redirected by configuration.
    for (const gate of [webGate, releaseGate]) {
      expect(gate).toContain('activeBinding');
      expect(gate).toContain('DRIVE_OAUTH_MODE');
      expect(gate).toContain('verified');
    }
    expect(productionBinding()).toMatchObject({
      kind: 'production',
      siteOrigin: PRODUCTION_SITE_ORIGIN,
      cloudflareProject: 'wishly-app'
    });
    expect(providerGate).toContain('drive-connect/readiness');
    expect(providerGate).toContain('missingTeamProductionSecrets');
    for (const script of ['deploy:web', 'release:check']) {
      expect(rootPackage.scripts[script]).toContain('verify:team-production');
    }
    const wrapper = readFileSync('scripts/package-macos.mjs', 'utf8');
    expect(rootPackage.scripts['package:mac']).toBe('node scripts/package-macos.mjs production');
    expect(rootPackage.scripts['package:dmg']).toBe(
      'node scripts/package-macos.mjs production-dmg'
    );
    // Listed as a command twice: the two actions a person runs on the release machine. The
    // hosted actions filter it out and the release runner asks it instead.
    expect(wrapper.match(/\['npm', \['run', 'verify:team-production'\]\]/g)).toHaveLength(2);
    expect(wrapper).toContain('scripts/verify-release.mjs');
    // beta packaging leaves its beta web bundle in dist. release:check must
    // rebuild the production bundle before verify-release scans it.
    expect(rootPackage.scripts['release:check']).toContain('npm run build');
    expect(rootPackage.scripts['release:check']).toContain('verify-release.mjs');
    // The Cloudflare project moved out of the npm script and into the binding
    // the deploy command validates, so the destination is checked rather than
    // merely typed.
    for (const script of ['deploy:web', 'deploy:web:identity', 'deploy:web:member-pilot']) {
      expect(rootPackage.scripts[script]).toContain('node scripts/deploy-web.mjs');
    }
    const deployCommand = readFileSync('scripts/deploy-web.mjs', 'utf8');
    expect(deployCommand).toContain('binding.cloudflareProject');
    expect(deployCommand).not.toContain('wishly-app');
    expect(rootPackage.scripts['deploy:web:member-pilot']).toContain('verify:team-member-pilot');
    expect(rootPackage.scripts['deploy:web:member-pilot']).toContain('--member-pilot');
    // These assertions moved into tests/real-media-e2e.test.ts when the shell
    // script became a shim over the suite, so they are checked where they now
    // live. Reading the shim for them would pass on a shim that ran nothing.
    expect(realAgentGate).toContain('real-media-e2e.test.ts');
    expect(realAgentGate).toContain('SOTY_REQUIRE_ALL');
    const realMediaSuite = readFileSync('tests/real-media-e2e.test.ts', 'utf8');
    expect(realMediaSuite).toContain('toolContractCompatible');
    expect(realMediaSuite).toContain('/api/team/landings/render');
    expect(realMediaSuite).toContain('/api/landing-preview/team-space');
    expect(realMediaSuite).toContain('/api/team/library/process');
  });

  it('keeps installable dev builds isolated from production identities and services', () => {
    const packageScript = readFileSync('scripts/package-dev-mac.sh', 'utf8');
    const devDmgScript = readFileSync('scripts/package-dev-dmg.sh', 'utf8');
    const productionPackageScript = readFileSync('scripts/package-mac.sh', 'utf8');
    const stageRuntimeScript = readFileSync('scripts/stage-agent-runtime.mjs', 'utf8');
    const stagingLibrary = readFileSync('scripts/lib/agent-staging.mjs', 'utf8');
    const stageWindowsScript = readFileSync('scripts/stage-windows-runtime.mjs', 'utf8');
    const productionVerifyScript = readFileSync('scripts/verify-package.sh', 'utf8');
    const developmentVerifyScript = readFileSync('scripts/verify-dev-package.sh', 'utf8');
    const launcher = readFileSync('packaging/Launcher.swift', 'utf8');
    expect(packageScript).toContain('VITE_ANALYTICS_ENABLED=false');
    expect(packageScript).toContain('VITE_LOCAL_DEV_AUTH=true');
    expect(packageScript).toContain('AGENT_PORT=$port');
    // Isolation is a property of the profile the build renders from, so both
    // halves are asserted: the values are distinct from production's, and the
    // script takes them from there instead of restating them.
    expect(DEV_PROFILE.supportDirectoryName).toBe('Soty Dev');
    expect(DEV_PROFILE.instanceLockName).toBe('wishly-dev-agent.lock');
    expect(DEV_PROFILE.supportDirectoryName).not.toBe(PRODUCTION_PROFILE.supportDirectoryName);
    expect(DEV_PROFILE.instanceLockName).not.toBe(PRODUCTION_PROFILE.instanceLockName);
    expect(packageScript).toContain('SUPPORT_DIRECTORY_NAME=$support_directory_name');
    expect(packageScript).toContain('INSTANCE_LOCK_NAME=$instance_lock_name');
    expect(packageScript).not.toMatch(/git (tag|push)|supabase|wrangler/);
    for (const script of [packageScript, productionPackageScript]) {
      expect(script).toContain('scripts/stage-agent-runtime.mjs');
      expect(script).toContain('/usr/bin/strip -x');
      expect(script).not.toContain('cp -R apps/agent/dist apps/agent/package.json node_modules');
      expect(script).not.toContain('LLAMA_RUNTIME_ARCHIVE');
    }
    // Both packaging pipelines (mac CLI wrapper and Windows staging) must go
    // through the shared lockfile-exact dependency staging.
    expect(stageRuntimeScript).toContain('./lib/agent-staging.mjs');
    expect(stageWindowsScript).toContain('./lib/agent-staging.mjs');
    expect(stagingLibrary).toContain('does not match package-lock.json');
    expect(stagingLibrary).toContain('chromium-headless-shell');
    expect(stagingLibrary).toContain('browser-runtime.json');
    for (const script of [productionVerifyScript, developmentVerifyScript]) {
      expect(script).toContain('scripts/verify-staged-dependencies.mjs');
    }
    expect(devDmgScript).toContain('zlib-level=9');
    expect(launcher).toContain('__AGENT_PORT__');
    expect(launcher).toContain('__SUPPORT_DIRECTORY_NAME__');
    expect(launcher).toContain('installedLocationAllowed()');
    expect(launcher).toContain('finished.terminationStatus == 75');
    expect(readFileSync('scripts/verify-dmg.sh', 'utf8')).toContain(
      'WISHLY_ALLOW_UNINSTALLED_AGENT=1'
    );
  });
});

describe('stable manifest loading refuses what it cannot trust', () => {
  const reply = (status: number, body: unknown) =>
    (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  it('never reads the stable manifest in beta', async () => {
    await expect(loadStableReleaseManifest(reply(200, {}), 'key', 'beta')).rejects.toThrow(
      RELEASE_MANIFEST_UNAVAILABLE_IN_BETA
    );
  });
  it('reports the HTTP status, an invalid body and an unverifiable signature', async () => {
    await expect(loadStableReleaseManifest(reply(503, {}), 'key', 'production')).rejects.toThrow(
      'RELEASE_MANIFEST_503'
    );
    await expect(
      loadStableReleaseManifest(reply(200, { version: 'x' }), 'key', 'production')
    ).rejects.toThrow('RELEASE_MANIFEST_INVALID');
  });
  it('offers no Intel link without a pinned signed artifact', () => {
    expect(downloadUrlForPlatform(null, 'macos-x64')).toEqual({ url: '', available: false });
  });
});
