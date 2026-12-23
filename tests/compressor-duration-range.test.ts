import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  draftImageEmbedding,
  estimatedFinalImageDurationSeconds,
  jobConfigurationKey,
  type AgentSettings,
  type AgentSettingsPatch,
  type ImageAsset,
  type ImageEmbeddingSettings
} from '../packages/shared/src/index.js';
import { parseSettingsPatch } from '../apps/agent/src/compressor/settings-validation.js';
import { freezeImageEmbedding } from '../apps/agent/src/images/embedding.js';
import { loadState } from '../apps/agent/src/queue/store.js';
import { screensFromEmbedding } from '../apps/agent/src/stitcher/plan.js';
import {
  createTeamProcessDelegates,
  type TeamProcessDelegateInput,
  type TeamProcessPipelines
} from '../apps/agent/src/team-bridge/process.js';
import { makeEmbeddingSettings, makeJob, optimalSettings } from './helpers.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

const picture: ImageAsset = {
  id: 'pic',
  fileName: 'p.png',
  width: 10,
  height: 10,
  size: 10,
  mimeType: 'image/png',
  extension: '.png'
};
const RANGE = [120, 180] as const;
const settings = (patch: Partial<ImageEmbeddingSettings> = {}) =>
  makeEmbeddingSettings({
    enabled: true,
    endImages: [picture],
    finalDurationMode: 'random-centered',
    customFinalDurationSeconds: 1800,
    finalDurationRangeSeconds: RANGE,
    ...patch
  });
const patched = (patch: AgentSettingsPatch['imageEmbedding'], current = settings()) =>
  parseSettingsPatch({ imageEmbedding: patch }, current);
const rangeAfter = (patch: AgentSettingsPatch['imageEmbedding'], current = settings()) => {
  const result = patched(patch, current);
  if (!result.ok) throw new Error(result.error);
  return result.patch.imageEmbedding?.finalDurationRangeSeconds;
};

describe('the range in settings', () => {
  it('takes whole minutes from 1 to 60, equal ends included', () => {
    for (const range of [[60, 60], [60, 3600], RANGE] as const) {
      expect(rangeAfter({ finalDurationRangeSeconds: range })).toEqual(range);
    }
  });

  it('refuses anything else', () => {
    for (const range of [[0, 60], [60, 3660], [180, 120], [90, 180], [60], 'x', [60, '120']]) {
      expect(patched({ finalDurationRangeSeconds: range as never })).toEqual({
        ok: false,
        error: 'INVALID_CUSTOM_IMAGE_DURATION'
      });
    }
  });

  it('drops the key on null and on another mode, and keeps it otherwise', () => {
    expect(rangeAfter({ finalDurationRangeSeconds: null })).toBeUndefined();
    expect(rangeAfter({ finalDurationMode: 'custom' })).toBeUndefined();
    expect(rangeAfter({ finalDurationMode: 'random-40-50' })).toBeUndefined();
    expect(rangeAfter({ fitMode: 'contain' })).toEqual(RANGE);
    const other = settings({ finalDurationMode: 'custom', finalDurationRangeSeconds: undefined });
    expect(rangeAfter({ finalDurationRangeSeconds: RANGE }, other)).toBeUndefined();
  });
});

describe('a job with a range', () => {
  it('draws a second inside it, both ends included, for a picture and a video', () => {
    for (const current of [settings(), settings({ endKind: 'video', endImages: [] })]) {
      expect(freezeImageEmbedding(current, () => 0)?.finalDurationSeconds).toBe(120);
      expect(freezeImageEmbedding(current, () => 1)?.finalDurationSeconds).toBe(180);
      expect(freezeImageEmbedding(current, () => 0.5)?.finalDurationRangeSeconds).toEqual(RANGE);
    }
  });

  it('is the ±5 minute window without one, with the snapshot as it was', () => {
    const current = settings({ finalDurationRangeSeconds: null });
    expect(freezeImageEmbedding(current, () => 0)?.finalDurationSeconds).toBe(1500);
    expect(draftImageEmbedding(current)).not.toHaveProperty('finalDurationRangeSeconds');
  });

  it('estimates and keys by the range', () => {
    const draft = draftImageEmbedding(settings());
    expect(estimatedFinalImageDurationSeconds(draft)).toBe(150);
    const wider = draftImageEmbedding(settings({ finalDurationRangeSeconds: [120, 240] }));
    expect(jobConfigurationKey(optimalSettings, draft)).not.toBe(
      jobConfigurationKey(optimalSettings, wider)
    );
  });

  it('gives the stitcher the preset range unless it chose its own', () => {
    expect(screensFromEmbedding(settings(), {}, () => 0).endDurationSeconds).toBe(120);
    const own = { final: { finalDurationRangeSeconds: [600, 600] as const } };
    expect(screensFromEmbedding(settings(), own, () => 0).endDurationSeconds).toBe(600);
  });
});

describe('a team task on a computer whose member chose a range', () => {
  const taskSettings = async (imageEmbedding: AgentSettingsPatch['imageEmbedding']) => {
    const own = settings();
    const addTeamUploaded = vi.fn(
      async (_file: string, _name: string, _key: string, _settings: AgentSettings) => ['stop here']
    );
    const compressor = {
      state: () => ({ settings: { ...optimalSettings, imageEmbedding: own } }),
      addTeamUploaded,
      teamJob: () => undefined
    };
    const delegates = createTeamProcessDelegates({ compressor } as unknown as TeamProcessPipelines);
    const input = { operationId: 'op', sourceFile: 'a.mp4', options: { imageEmbedding } };
    await expect(
      delegates.imageEmbedding!(input as unknown as TeamProcessDelegateInput)
    ).rejects.toThrow('UNSUPPORTED_MEDIA');
    expect(own.finalDurationRangeSeconds).toEqual(RANGE);
    return addTeamUploaded.mock.calls[0]![3].imageEmbedding;
  };

  it('does not take the range into the task', async () => {
    expect(await taskSettings({ fitMode: 'contain' })).not.toHaveProperty(
      'finalDurationRangeSeconds'
    );
  });

  it('keeps the range the task brings', async () => {
    const brought = await taskSettings({ finalDurationRangeSeconds: [600, 660] });
    expect(brought.finalDurationRangeSeconds).toEqual([600, 660]);
  });
});

describe('after a restart', () => {
  const directories: string[] = [];
  afterAll(async () => {
    for (const directory of directories) await removeTemporaryDirectory(directory);
  });
  const reload = async (embedding: ImageEmbeddingSettings) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'range-'));
    directories.push(directory);
    const inputPath = path.join(directory, 'a.mov');
    const file = path.join(directory, 'state.json');
    await writeFile(inputPath, 'x');
    const job = makeJob('a', 'ready', {
      inputPath,
      imageEmbedding: draftImageEmbedding(embedding)
    });
    await writeFile(file, JSON.stringify({ settings: { imageEmbedding: embedding }, jobs: [job] }));
    return loadState(file);
  };

  it('keeps the range of the settings and of the job', async () => {
    const state = await reload(settings());
    expect(state.settings.imageEmbedding.finalDurationRangeSeconds).toEqual(RANGE);
    expect(state.jobs[0]?.imageEmbedding?.finalDurationRangeSeconds).toEqual(RANGE);
  });

  it('adds no key to a file saved without one', async () => {
    const state = await reload(settings({ finalDurationRangeSeconds: undefined }));
    expect(state.settings.imageEmbedding).not.toHaveProperty('finalDurationRangeSeconds');
    expect(state.jobs[0]?.imageEmbedding).not.toHaveProperty('finalDurationRangeSeconds');
  });
});
