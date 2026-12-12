import { describe, expect, it } from 'vitest';
import { hostOsRelease } from '../apps/agent/src/platform/platform.js';
import { isSafeDiagnosticValue } from '../apps/agent/src/server/diagnostics-log.js';

/**
 * The boot record names the operating system's version so «which macOS do our
 * users run» has an answer. The journal refuses a whole record over one unsafe
 * value, so what this returns must always pass the journal's own fence.
 */
describe('hostOsRelease', () => {
  it('keeps the version a system reports', () => {
    expect(hostOsRelease('24.5.0')).toBe('24.5.0');
    expect(hostOsRelease('10.0.26100')).toBe('10.0.26100');
  });

  it('drops a distribution suffix and refuses what is not a version', () => {
    expect(hostOsRelease('6.8.0-1017-azure')).toBe('6.8.0');
    expect(hostOsRelease('rolling')).toBeUndefined();
    expect(hostOsRelease('')).toBeUndefined();
  });

  it('never returns a value the journal would refuse the boot record for', () => {
    for (const release of ['25.6.0', '10.0.26100', '6.8.0-1017-azure', '5.15.0-generic.x86_64'])
      expect(isSafeDiagnosticValue(hostOsRelease(release))).toBe(true);
    expect(isSafeDiagnosticValue(hostOsRelease())).toBe(true);
  });

  it('leaves the boot record a value the journal accepts when there is no version to keep', () => {
    // What the boot record writes then: undefined would cost the whole record.
    expect(isSafeDiagnosticValue(hostOsRelease('rolling'))).toBe(false);
    expect(isSafeDiagnosticValue(hostOsRelease('rolling') ?? 'unknown')).toBe(true);
  });
});
