import { describe, expect, it } from 'vitest';
import { AGENT_TOOL_CONTRACTS } from '@video-compressor/shared';
import { APP_ABILITIES, abilitiesGained } from '../apps/web/src/updates/app-abilities';
import {
  DEFAULT_UPDATE_POLICY,
  localDay,
  outdatedSince,
  parseUpdatePolicy,
  reminderDue,
  updateLevel
} from '../apps/web/src/updates/update-reminder';
import { newsVersion } from '../apps/web/src/updates/whats-new/news-version';

const NOW = new Date(2026, 11, 23, 12).getTime();
const ids = (list: readonly { id: string }[]) => list.map(item => item.id);

// What the published apps announced, read from their release tags.
const V172 = { teamWorkspace: 2, teamCleanDelivery: 1 };
const V182 = {
  teamWorkspace: 3,
  teamCleanDelivery: 1,
  teamFolderDelivery: 1,
  teamUploadTrim: 1,
  teamRestitchParallel: 1
};

describe('what an update brings (098)', () => {
  it('names what 1.7.2 cannot do and 1.8.5 can, the biggest loss first', () => {
    const app = { platform: 'macos', capabilities: [], toolContracts: V172 };
    expect(ids(abilitiesGained(app, '1.8.5'))).toEqual([
      'space-storage',
      'upload-trim',
      'folder-delivery',
      'restitch-parallel',
      'finder-actions'
    ]);
  });

  it('does not tell Windows about Finder', () => {
    const app = { platform: 'windows', capabilities: [], toolContracts: V182 };
    expect(abilitiesGained(app, '1.8.5')).toEqual([]);
    expect(ids(abilitiesGained({ ...app, platform: 'macos' }, '1.8.5'))).toEqual([
      'finder-actions'
    ]);
  });

  it('never promises what the offered version lacks', () => {
    const app = { platform: 'macos', capabilities: [], toolContracts: V172 };
    expect(ids(abilitiesGained(app, '1.8.0'))).not.toContain('restitch-parallel');
    expect(ids(abilitiesGained(app, '1.8.5'))).not.toContain('reinsert');
    expect(ids(abilitiesGained(app, newsVersion()))).toEqual(
      expect.arrayContaining(['reinsert', 'inserts-export', 'end-video'])
    );
  });

  it('does not promise a folder in Finder: the server gives it to some spaces only', () => {
    const app = { platform: 'macos', capabilities: [], toolContracts: {} };
    expect(abilitiesGained(app, '99.0.0').map(ability => ability.id)).not.toContain('space-folder');
  });

  it('says nothing about an app that has not announced itself', () => {
    const app = { platform: null, capabilities: [], toolContracts: null };
    expect(abilitiesGained(app, '1.8.5')).toEqual([]);
  });

  it('asks only for contracts the current app really announces', () => {
    for (const { needs } of APP_ABILITIES)
      if ('contract' in needs)
        expect(AGENT_TOOL_CONTRACTS[needs.contract]).toBeGreaterThanOrEqual(needs.min);
  });
});

describe('how loudly (098)', () => {
  const base = {
    status: 'update_available' as const,
    installedVersion: '1.8.2',
    since: NOW - 3 * 86_400_000,
    missesCore: false,
    policy: DEFAULT_UPDATE_POLICY,
    now: NOW
  };

  it('keeps a fresh ordinary release to the button', () => {
    expect(updateLevel(base)).toBe('quiet');
    expect(updateLevel({ ...base, status: 'latest' })).toBe('none');
    expect(updateLevel({ ...base, status: 'newer' })).toBe('none');
    expect(updateLevel({ ...base, status: 'unknown' })).toBe('none');
  });

  it('turns daily for a lost everyday ability, an old version or a long wait', () => {
    expect(updateLevel({ ...base, missesCore: true })).toBe('daily');
    expect(updateLevel({ ...base, status: 'update_required' })).toBe('daily');
    const below = (remindBelow: string) =>
      updateLevel({ ...base, policy: { ...DEFAULT_UPDATE_POLICY, remindBelow } });
    expect(below('1.8.5')).toBe('daily');
    expect(below('1.8.2')).toBe('quiet');
    const since = NOW - 14 * 86_400_000;
    expect(updateLevel({ ...base, since })).toBe('daily');
    expect(updateLevel({ ...base, since, policy: { remindBelow: null, remindAfterDays: 0 } })).toBe(
      'quiet'
    );
  });

  it('counts from the first release this app was behind, not from the newest one', () => {
    const day = (ago: number) => new Date(NOW - ago * 86_400_000).toISOString();
    const first = outdatedSince(null, '1.7.2', day(10), NOW - 5 * 86_400_000);
    expect(first).toEqual({ version: '1.7.2', since: NOW - 10 * 86_400_000 });
    // The next release resets nothing; the installed update does.
    expect(outdatedSince(first, '1.7.2', day(0), NOW)).toEqual(first);
    expect(outdatedSince(first, '1.8.2', day(0), NOW).since).toBe(NOW);
  });

  it('does not invent an age for a release without a date', () => {
    expect(updateLevel({ ...base, since: null })).toBe('quiet');
    expect(outdatedSince(null, '1.8.2', null, NOW).since).toBe(NOW);
    expect(outdatedSince(null, '1.8.2', 'soon', NOW).since).toBe(NOW);
  });

  it('reads a malformed policy as the default, field by field', () => {
    expect(parseUpdatePolicy(null)).toEqual(DEFAULT_UPDATE_POLICY);
    expect(parseUpdatePolicy({ remindBelow: 'latest', remindAfterDays: -1 })).toEqual(
      DEFAULT_UPDATE_POLICY
    );
    expect(parseUpdatePolicy({ remindBelow: '1.8.0', remindAfterDays: 0 })).toEqual({
      remindBelow: '1.8.0',
      remindAfterDays: 0
    });
  });
});

describe('once a day (098)', () => {
  const base = { level: 'daily' as const, shownOn: null, busy: false, underway: false, now: NOW };

  it('comes back the next calendar day after «Пізніше»', () => {
    const lateEvening = new Date(2026, 11, 23, 23, 50).getTime();
    const nextMorning = new Date(2026, 11, 24, 0, 10).getTime();
    expect(reminderDue(base)).toBe(true);
    expect(reminderDue({ ...base, shownOn: localDay(NOW), now: lateEvening })).toBe(false);
    expect(reminderDue({ ...base, shownOn: localDay(NOW), now: nextMorning })).toBe(true);
  });

  it('waits while the person or the update is in the middle of something', () => {
    expect(reminderDue({ ...base, busy: true })).toBe(false);
    expect(reminderDue({ ...base, underway: true })).toBe(false);
    expect(reminderDue({ ...base, level: 'quiet' })).toBe(false);
  });
});
