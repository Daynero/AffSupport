// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { linkFace, updateSpeaks } from '../apps/web/src/components/SotyPill';
import type { ConnectionState } from '../apps/web/src/connection';
import { translate } from '../apps/web/src/i18n';
import { updateFace } from '../apps/web/src/updates/update-face';
import type { UpdateButtonState } from '../apps/web/src/updates/update-button';
import { translateUpdate } from '../apps/web/src/updates/update-words';

type Link = Parameters<typeof linkFace>[1];
const link = (state: ConnectionState, more: Partial<Link> = {}) =>
  linkFace(state, { version: '1.8.5', reason: null, trying: false, ...more }, (key, values) =>
    translate('uk', key, values)
  );
const update = (state: UpdateButtonState) =>
  updateFace(state, (key, values) => translateUpdate('uk', key, values));

describe('what the Soty pill says of the link', () => {
  it('is the version and a lit dot at rest, with the fact itself in the label', () => {
    const face = link('connected');
    expect(face).toMatchObject({ text: 'Soty 1.8.5', mark: { id: 'dot' } });
    expect(face.tone).toBeUndefined();
    expect(face.label).toContain('підключено');
  });

  it('keeps the version while it looks for the app, so the pill does not change its size', () => {
    for (const state of ['checking', 'connecting'] as const) {
      expect(link(state).text).toBe(link('connected').text);
      expect(link(state).mark.id).toBe('dot');
      expect(link(state, { version: null }).mark.id).toBe('spin');
    }
  });

  it('is loud only where a person is needed', () => {
    const tones = (
      [
        'not_installed_or_not_running',
        'pairing_required',
        'disconnected',
        'agent_update_required',
        'web_update_required',
        'entitlement_blocked',
        'connection_blocked'
      ] as const
    ).map(state => link(state).tone ?? 'calm');
    expect(tones).toEqual([
      'calm',
      'calm',
      'attention',
      'attention',
      'attention',
      'error',
      'error'
    ]);
  });

  it('offers the reconnect, and shows the attempt while one runs', () => {
    expect(link('disconnected').label).toContain(translate('uk', 'linkReconnect'));
    expect(link('disconnected', { trying: true })).toMatchObject({
      text: translate('uk', 'linkReconnecting'),
      mark: { id: 'spin' }
    });
  });

  it('calls an app that replaces itself an update, not a loss', () => {
    const face = link('disconnected', { reason: 'update_in_progress' });
    expect(face.tone).toBeUndefined();
    expect(face.mark.id).toBe('spin');
  });
});

describe('what the Soty pill says of the update', () => {
  const version = '1.8.6';
  const offer = { version, quitFirst: false, back: false } as const;
  const cases: [UpdateButtonState, text: string, mark: string, tone?: string][] = [
    [{ kind: 'latest', version }, 'Soty 1.8.6', 'dot'],
    [{ kind: 'unverified', version }, 'Soty 1.8.6', 'dot'],
    [{ kind: 'available', how: 'native', ...offer }, 'Оновити до 1.8.6', 'download', 'action'],
    [
      { kind: 'available', how: 'native', ...offer, version: null },
      'Оновити',
      'download',
      'action'
    ],
    [
      { kind: 'available', how: 'installer', ...offer, back: true },
      'Повернути 1.8.6',
      'back',
      'action'
    ],
    [{ kind: 'downloading', version, fraction: null }, 'Завантажується', 'spin'],
    [{ kind: 'downloading', version, fraction: 0.424 }, 'Завантажується 42%', 'ring'],
    [{ kind: 'installing', version, waiting: true, canDefer: true }, 'Завершує задачі', 'spin'],
    [{ kind: 'installing', version, waiting: false, canDefer: false }, 'Оновлюється', 'spin'],
    [{ kind: 'ready', how: 'native', ...offer }, 'Перезапустити', 'restart', 'action'],
    [{ kind: 'ready', how: 'installer', ...offer }, 'Встановити', 'install', 'action'],
    [
      { kind: 'failed', version, code: null, canRetry: true },
      'Не оновилось',
      'failed',
      'attention'
    ],
    [{ kind: 'offline', version }, 'Soty не запущено', 'offline']
  ];
  it.each(cases)('%o', (state, text, mark, tone) => {
    const face = update(state);
    expect([face.text, face.mark.id, face.tone]).toEqual([text, mark, tone]);
    expect(face.label).not.toBe('');
  });
});

describe('whose words the Soty pill says', () => {
  it('is the link where nothing works until it is settled', () => {
    for (const state of ['web_update_required', 'connection_blocked', 'pairing_required'] as const)
      expect(updateSpeaks('available', state, null)).toBe(false);
  });

  it('does not call a Soty that is too old a healthy one', () => {
    expect(updateSpeaks('unverified', 'agent_update_required', null)).toBe(false);
    expect(updateSpeaks('latest', 'agent_update_required', null)).toBe(false);
    expect(updateSpeaks('available', 'agent_update_required', null)).toBe(true);
    expect(updateSpeaks('ready', 'agent_update_required', null)).toBe(true);
  });

  it('tells an app that replaces itself from one that is not running', () => {
    expect(updateSpeaks('offline', 'disconnected', 'update_in_progress')).toBe(false);
    expect(updateSpeaks('offline', 'disconnected', null)).toBe(true);
  });

  it('names the act where the press leaves the page', () => {
    expect(link('connection_blocked').text).toBe(translate('uk', 'linkOpenInSoty'));
    expect(link('web_update_required').text).toBe(translate('uk', 'reloadPage'));
  });
});
