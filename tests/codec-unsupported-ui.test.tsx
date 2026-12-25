// @vitest-environment jsdom

import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { JobRow } from '../apps/web/src/components/JobRow';
import { translate, type Language, type Translate } from '../apps/web/src/i18n';
import type { CompressionJob } from '../packages/shared/src/types.js';
import { makeJob } from './helpers.js';

/*
 * A video whose codec the bundled FFmpeg cannot decode used to fail with nothing more than
 * "Error", and its estimate with "Estimate unavailable". Both now say which format it is, in
 * the estimate's place on the card, where it is read before Compress is pressed.
 */

const t =
  (language: Language): Translate =>
  (key, values) =>
    translate(language, key, values);

afterEach(cleanup);

function renderRow(job: CompressionJob, language: Language) {
  render(
    <JobRow
      job={job}
      selected={false}
      disabled={false}
      compressionRunning={false}
      language={language}
      onSelected={() => {}}
      action={() => {}}
      t={t(language)}
    />
  );
}

describe('a codec the bundled FFmpeg cannot decode', () => {
  it('is named on the card as soon as the estimate finds it', () => {
    renderRow(
      makeJob('av1-estimate', 'ready', {
        sourceCodec: 'av1',
        estimateStatus: 'unavailable',
        estimateErrorCode: 'UNSUPPORTED_CODEC'
      }),
      'uk'
    );
    expect(screen.getByText('Формат AV1 поки не підтримується')).toBeTruthy();
    expect(screen.queryByText('Оцінка недоступна')).toBeNull();
  });

  it('is named the same way when a compression is the one that finds it', () => {
    renderRow(
      makeJob('av1-failed', 'failed', {
        sourceCodec: 'av1',
        errorCode: 'UNSUPPORTED_CODEC',
        estimateStatus: 'unavailable',
        estimateErrorCode: 'ESTIMATE_SAMPLES_UNREADABLE'
      }),
      'en'
    );
    expect(screen.getByText('The AV1 format is not supported yet')).toBeTruthy();
  });

  it('says so without a name when the probe did not report one', () => {
    renderRow(
      makeJob('unnamed', 'ready', {
        sourceCodec: null,
        estimateStatus: 'unavailable',
        estimateErrorCode: 'UNSUPPORTED_CODEC'
      }),
      'uk'
    );
    expect(screen.getByText('Цей формат відео поки не підтримується')).toBeTruthy();
  });

  it('leaves every other unavailable estimate as it was', () => {
    renderRow(
      makeJob('other', 'ready', {
        sourceCodec: 'h264',
        estimateStatus: 'unavailable',
        estimateErrorCode: 'ESTIMATE_SAMPLES_UNREADABLE'
      }),
      'uk'
    );
    expect(screen.getByText('Оцінка недоступна')).toBeTruthy();
  });
});

describe('a video that may grow', () => {
  it.each([
    ['uk', 'Результат збережеться, навіть якщо вийде більшим за оригінал.'],
    ['en', 'The result is kept even if it comes out larger than the original.']
  ] as const)('is told the truth about its codec (%s)', (language, promise) => {
    renderRow(makeJob('hevc', 'ready', { growthRisk: 'codec' }), language);
    expect(screen.getByText(promise, { exact: false })).toBeTruthy();
  });

  it.each([
    ['uk', 'результат може бути більшим за оригінал'],
    ['en', 'the result may be larger than the original']
  ] as const)('is warned about its bitrate (%s)', (language, warning) => {
    renderRow(makeJob('bitrate', 'ready', { growthRisk: 'bitrate' }), language);
    expect(screen.getByText(warning, { exact: false })).toBeTruthy();
  });
});
