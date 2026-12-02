// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { agentActionKind, agentLocked, agentMode } from '../apps/web/src/lib/agent-mode';
import { agentInstallableOn } from '../apps/web/src/lib/platform';
import { agentTone } from '../apps/web/src/team/workspace/useSpaceHealth';

/**
 * 077 — Soty without the local app is a way of working, not a fault.
 *
 * The connection has ten states; a person has three things to understand. These are the
 * rules that keep a space opened without Soty from being drawn as a broken one.
 */
describe('agent mode', () => {
  it('says nothing either way while the first check is in flight', () => {
    for (const connection of ['checking', 'connecting'] as const) {
      expect(agentMode({ connection, connectedOnce: false, availability: 'disconnected' })).toBe(
        'pending'
      );
    }
  });

  it('is `none` for a page that never had Soty, and `lost` for one that did', () => {
    const base = {
      connection: 'not_installed_or_not_running',
      availability: 'disconnected'
    } as const;
    expect(agentMode({ ...base, connectedOnce: false })).toBe('none');
    expect(agentMode({ ...base, connectedOnce: true })).toBe('lost');
    expect(
      agentMode({ connection: 'disconnected', connectedOnce: true, availability: 'disconnected' })
    ).toBe('lost');
  });

  it('is `action` when Soty is here and something stands in the way', () => {
    for (const connection of [
      'connection_blocked',
      'entitlement_blocked',
      'agent_update_required',
      'web_update_required',
      'pairing_required'
    ] as const) {
      expect(agentMode({ connection, connectedOnce: false, availability: 'disconnected' })).toBe(
        'action'
      );
    }
    expect(
      agentMode({ connection: 'connected', connectedOnce: true, availability: 'too_old' })
    ).toBe('action');
  });

  it('is `ready` only for a connected, compatible Soty', () => {
    expect(agentMode({ connection: 'connected', connectedOnce: true, availability: 'ready' })).toBe(
      'ready'
    );
  });

  it('locks the computer`s work in every mode but `ready`', () => {
    expect(agentLocked('ready')).toBe(false);
    for (const mode of ['pending', 'none', 'lost', 'action'] as const)
      expect(agentLocked(mode)).toBe(true);
  });

  it('names what stands in the way', () => {
    expect(agentActionKind({ connection: 'connection_blocked', availability: 'blocked' })).toBe(
      'blocked'
    );
    expect(agentActionKind({ connection: 'entitlement_blocked', availability: 'account' })).toBe(
      'account'
    );
    expect(agentActionKind({ connection: 'connected', availability: 'too_old' })).toBe('update');
    expect(
      agentActionKind({ connection: 'agent_update_required', availability: 'disconnected' })
    ).toBe('update');
    expect(agentActionKind({ connection: 'pairing_required', availability: 'disconnected' })).toBe(
      'connect'
    );
  });
});

describe('the space`s health does not count a missing Soty as a problem', () => {
  const agent = {
    connection: 'not_installed_or_not_running',
    availability: 'disconnected'
  } as const;
  it('is quiet without Soty and through the first check', () => {
    expect(agentTone({ ...agent, mode: 'none' })).toBe('idle');
    expect(agentTone({ ...agent, mode: 'pending' })).toBe('idle');
    expect(agentTone(null)).toBe('idle');
  });
  it('still reports a dropped link and a Soty that cannot work', () => {
    expect(agentTone({ ...agent, mode: 'lost' })).toBe('attention');
    expect(agentTone({ ...agent, mode: 'action' })).toBe('attention');
    expect(agentTone({ connection: 'connected', availability: 'ready', mode: 'ready' })).toBe('ok');
  });
});

describe('where Soty can be installed', () => {
  const mac =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15';
  it('is a computer', () => {
    expect(agentInstallableOn({ platform: 'MacIntel', userAgent: mac, maxTouchPoints: 0 })).toBe(
      true
    );
    expect(
      agentInstallableOn({
        platform: 'Win32',
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0',
        maxTouchPoints: 0
      })
    ).toBe(true);
  });
  it('is not a phone, and not an iPad that calls itself a Mac', () => {
    expect(
      agentInstallableOn({
        platform: 'iPhone',
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148',
        maxTouchPoints: 5
      })
    ).toBe(false);
    expect(
      agentInstallableOn({
        platform: 'Linux armv81',
        userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/130.0 Mobile',
        maxTouchPoints: 5
      })
    ).toBe(false);
    expect(agentInstallableOn({ platform: 'MacIntel', userAgent: mac, maxTouchPoints: 5 })).toBe(
      false
    );
  });
  it('keeps the offer on a desktop it cannot name', () => {
    expect(
      agentInstallableOn({
        platform: 'Linux x86_64',
        userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0',
        maxTouchPoints: 0
      })
    ).toBe(true);
    expect(agentInstallableOn({ platform: '', userAgent: '', maxTouchPoints: 0 })).toBe(true);
  });
});
