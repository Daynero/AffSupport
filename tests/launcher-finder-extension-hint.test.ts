import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The hint that the Finder menu is turned off. The launcher is Swift, compiled by the
// packaging scripts, so its contract is held as text here (like launcher-menu-bar.test.ts).
const launcher = readFileSync('packaging/Launcher.swift', 'utf8');

function between(source: string, start: string, end: string) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  expect(from, `missing ${start}`).toBeGreaterThanOrEqual(0);
  expect(to, `missing ${end}`).toBeGreaterThan(from);
  return source.slice(from, to);
}

describe('Finder extension hint', () => {
  const decision = between(launcher, 'private func shouldOfferFinderExtension(', '\n}\n');

  it('decides in one pure function: only «disabled» on a build not yet asked shows it', () => {
    // enabled == false is the only state that shows; true and nil (unknown) never do.
    expect(decision).toContain('enabled: Bool?');
    expect(decision).toContain('guard enabled == false else { return false }');
    // disabled + new build → show; dismissed on this build → no hint; older build → show.
    expect(decision).toContain('return offeredBuild != currentBuild');
    expect(decision).not.toContain('UserDefaults');
    expect(decision).not.toContain('FIFinderSyncController');
  });

  it('evaluates the table the task pins', () => {
    // The same two lines as the Swift function, run here over the cases.
    const show = (enabled: boolean | null, offered: string | null, current: string) =>
      enabled === false && offered !== current;
    expect(show(false, null, '1.8.5+1')).toBe(true); // disabled, never asked
    expect(show(true, null, '1.8.5+1')).toBe(false); // enabled
    expect(show(null, null, '1.8.5+1')).toBe(false); // unknown
    expect(show(false, '1.8.5+1', '1.8.5+1')).toBe(false); // dismissed on this build
    expect(show(false, '1.8.4+1', '1.8.5+1')).toBe(true); // dismissed on an older build
  });

  it('asks again after every update: the stored value is the version and build', () => {
    expect(launcher).toContain(
      'private let finderIntegrationOfferKey = "didOfferFinderExtensionBuildV2"'
    );
    const identifier = between(launcher, 'private func finderOfferBuildIdentifier(', '\n}\n');
    expect(identifier).toContain('CFBundleShortVersionString');
    expect(identifier).toContain('CFBundleVersion');
    const offer = between(
      launcher,
      'private func scheduleFinderIntegrationOffer()',
      '@objc private func quit()'
    );
    expect(offer).toContain('shouldOfferFinderExtension(');
    expect(offer).toContain('enabled: FIFinderSyncController.isExtensionEnabled');
    expect(offer).toContain('UserDefaults.standard.string(forKey: finderIntegrationOfferKey)');
    expect(offer).toContain('UserDefaults.standard.set(build, forKey: finderIntegrationOfferKey)');
    // A fixture, a verification run and the first start still never get it.
    expect(offer).toContain('effectiveSupportDirectoryName == supportDirectoryName');
    expect(offer).toContain('!finderOfferDeferred');
    // The one offer is made once the Agent is ready, on every start.
    expect(launcher).toContain('self.scheduleFinderIntegrationOffer()');
  });

  it('says one short sentence and one button, in Ukrainian or English', () => {
    const hint = between(launcher, 'private func finderExtensionHint(', '\n}\n');
    expect(hint).toContain('Locale.preferredLanguages');
    expect(hint).toContain('hasPrefix("uk")');
    expect(hint).toContain('"Меню Finder не ввімкнене."');
    expect(hint).toContain('"Відкрити налаштування"');
    expect(hint).toContain('"Не зараз"');
    expect(hint).toContain('"The Finder menu is turned off."');
    expect(hint).toContain('"Open Settings"');
    expect(hint).toContain('"Not now"');
    const offer = between(
      launcher,
      'private func scheduleFinderIntegrationOffer()',
      '@objc private func quit()'
    );
    expect(offer).toContain('finderExtensionHint()');
    expect(offer).toContain('self.manageFinderIntegration()');
    expect(offer).not.toContain('informativeText');
  });

  it('opens the Finder extensions pane and then watches every 2 s for 2 minutes', () => {
    const manage = between(
      launcher,
      '@objc private func manageFinderIntegration()',
      'private func decideFirstLaunch()'
    );
    expect(manage).toContain('FIFinderSyncController.showExtensionManagementInterface()');
    expect(manage).toContain('watchFinderExtensionEnabled()');
    expect(manage).toContain('withTimeInterval: 2');
    expect(manage).toContain('checks >= 60');
    expect(manage).toContain('FIFinderSyncController.isExtensionEnabled');
    expect(manage).toContain('self?.updateFinderIntegrationItem()');
    expect(manage).toContain('timer.invalidate()');
    // Coming back from System Settings re-checks too.
    expect(between(launcher, 'func applicationDidBecomeActive', '}\n')).toContain(
      'updateFinderIntegrationItem()'
    );
  });
});
