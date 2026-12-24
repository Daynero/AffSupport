import { describe, expect, it } from 'vitest';
import {
  MATERIAL_ACTIONS,
  isAgentLock,
  type ActionContext,
  type MaterialActionId,
  type MaterialRef
} from '../apps/web/src/team/materials/actions';
import {
  DIRECT_CLEAN_MAX_BYTES,
  DRIVE_BROWSER_MAX_BYTES,
  browserDownloadVerdict
} from '../apps/web/src/team/materials/download-material';
import { materialUnavailableMessage } from '../apps/web/src/team/errors';
import { translate } from '../apps/web/src/i18n';

/**
 * 077 — what the computer does is locked before the press, and nothing else is.
 *
 * Without Soty the registry used to offer a download that would end in "open Soty", a
 * landing picture nobody could render, and — on the selection bar, which was told the app
 * was always there — every act the app performs. Each failed after the press.
 */

const permissions = {
  view: true,
  download: true,
  upload: true,
  edit: true,
  delete: true,
  process: true,
  manage_members: true,
  manage_metadata: true
};

function context(over: Partial<ActionContext> = {}): ActionContext {
  return {
    host: 'explorer-row',
    permissions,
    isOwner: true,
    agentAvailability: 'disconnected',
    storageBackend: 'r2',
    storageConnected: true,
    restitchConfigured: true,
    catalogSettingsReady: true,
    ...over
  };
}

const MIB = 1024 * 1024;
const file = (over: Partial<MaterialRef>): MaterialRef => ({
  id: 'm1',
  teamId: 't1',
  name: 'clip.mp4',
  kind: 'file',
  category: 'video',
  sizeBytes: 10 * MIB,
  availability: 'ready',
  ...over
});
const video = file({});
const landing = file({ name: 'site.zip', category: 'landing' });
const folder = file({ name: 'Creatives', kind: 'folder', category: null, sizeBytes: null });

/** The acts that apply to these three and are locked for the one reason: Soty is not here. */
function lockedIds(context_: ActionContext): MaterialActionId[] {
  const locked = new Set<MaterialActionId>();
  for (const material of [video, landing, folder]) {
    for (const action of MATERIAL_ACTIONS) {
      if (!action.applies(material, context_)) continue;
      if (isAgentLock(action.available(material, context_))) locked.add(action.id);
    }
  }
  return [...locked].sort();
}

describe('what Soty on a computer does', () => {
  it('is exactly these acts, on a small file in an R2 space', () => {
    expect(lockedIds(context())).toEqual(
      [
        // «Стиснути» is no longer an act of its own: it lives inside «Обробити» (45775b70).
        // A folder: the browser saves files one at a time.
        'download',
        'downloadRestitched',
        'process',
        'processInside',
        'regeneratePreview',
        // «Replace inserts» reads the video with Soty (088); so does «Auto inserts» (087).
        'reinsert',
        'studioInserts',
        'transcribe'
      ].sort()
    );
  });

  it('is nothing at all once Soty is here', () => {
    expect(lockedIds(context({ agentAvailability: 'ready' }))).toEqual([]);
  });

  it('never locks what the server or the browser does', () => {
    const free: MaterialActionId[] = [
      'open',
      'detail',
      'copyLink',
      'share',
      'closeLink',
      'rename',
      'move',
      'trash',
      'createTask',
      'addToTask',
      'tags',
      'note'
    ];
    const locked = new Set(lockedIds(context()));
    for (const id of free) expect(locked.has(id), id).toBe(false);
  });

  it('says "update" of a Soty that is here and too old, not "install"', () => {
    const transcribe = MATERIAL_ACTIONS.find(action => action.id === 'transcribe')!;
    const availability = transcribe.available(video, context({ agentAvailability: 'too_old' }));
    expect(availability).toEqual({ ok: false, reason: 'AGENT_UPDATE_REQUIRED' });
    expect(isAgentLock(availability)).toBe(true);
  });

  it('is not what a missing permission is', () => {
    const transcribe = MATERIAL_ACTIONS.find(action => action.id === 'transcribe')!;
    const availability = transcribe.available(
      video,
      context({ permissions: { ...permissions, process: false } })
    );
    expect(availability).toEqual({ ok: false, reason: 'NO_PERMISSION' });
    expect(isAgentLock(availability)).toBe(false);
  });

  it('has a sentence for every lock, in both languages', () => {
    for (const reason of [
      'AGENT_REQUIRED',
      'AGENT_UPDATE_REQUIRED',
      'AGENT_REQUIRED_FOR_SIZE',
      'AGENT_REQUIRED_TO_CLEAN'
    ] as const) {
      for (const language of ['uk', 'en'] as const) {
        const text = materialUnavailableMessage(reason, key => translate(language, key));
        expect(text.length, `${reason} ${language}`).toBeGreaterThan(8);
        expect(text).toContain('Soty');
      }
    }
  });
});

describe('a download, before the press', () => {
  const download = MATERIAL_ACTIONS.find(action => action.id === 'download')!;
  const original = MATERIAL_ACTIONS.find(action => action.id === 'downloadWithMetadata')!;

  it('Drive: the browser takes up to 32 MB, Soty the rest', () => {
    const drive = context({ storageBackend: 'drive' });
    expect(download.available(video, drive)).toEqual({ ok: true });
    const large = file({ sizeBytes: DRIVE_BROWSER_MAX_BYTES + 1 });
    expect(download.available(large, drive)).toEqual({
      ok: false,
      reason: 'AGENT_REQUIRED_FOR_SIZE'
    });
    expect(original.available(large, drive)).toEqual({
      ok: false,
      reason: 'AGENT_REQUIRED_FOR_SIZE'
    });
  });

  it('R2: the original is the browser`s at any size', () => {
    const huge = file({ sizeBytes: 4 * 1024 * MIB });
    expect(original.available(huge, context())).toEqual({ ok: true });
  });

  it('R2: the clean copy of a large video is Soty`s', () => {
    expect(download.available(file({ sizeBytes: DIRECT_CLEAN_MAX_BYTES }), context())).toEqual({
      ok: true
    });
    expect(download.available(file({ sizeBytes: DIRECT_CLEAN_MAX_BYTES + 1 }), context())).toEqual({
      ok: false,
      reason: 'AGENT_REQUIRED_TO_CLEAN'
    });
  });

  it('a container the browser does not walk is cleaned by Soty', () => {
    const webm = file({ name: 'clip.webm' });
    expect(download.available(webm, context())).toEqual({
      ok: false,
      reason: 'AGENT_REQUIRED_TO_CLEAN'
    });
    expect(original.available(webm, context())).toEqual({ ok: true });
  });

  it('a document is nobody`s business but the browser`s', () => {
    const pdf = file({ name: 'brief.pdf', category: 'other', sizeBytes: 900 * MIB });
    expect(download.available(pdf, context())).toEqual({ ok: true });
  });

  it('a size nobody knows is tried, not locked', () => {
    expect(
      browserDownloadVerdict({
        backend: 'drive',
        sizeBytes: null,
        fileName: 'clip.mp4',
        metadata: 'clean'
      })
    ).toEqual({ ok: true });
  });

  it('with Soty here nothing about a download is locked', () => {
    const ready = context({ agentAvailability: 'ready', storageBackend: 'drive' });
    const large = file({ sizeBytes: 900 * MIB, name: 'clip.webm' });
    expect(download.available(large, ready)).toEqual({ ok: true });
    expect(download.available(folder, ready)).toEqual({ ok: true });
  });
});
