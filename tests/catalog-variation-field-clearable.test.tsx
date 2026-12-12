// @vitest-environment jsdom
import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { LaunchCatalogConfig } from '@video-compressor/shared';
import {
  CatalogCreationVideoFields,
  type CatalogCreationVideoDraft
} from '../apps/web/src/team/product-catalog/CatalogCreationVideoFields';
import { LaunchCatalogVideoFields } from '../apps/web/src/team/launches/LaunchCatalogVideoFields';
afterEach(cleanup);
function Host({ copies }: { copies?: readonly number[] }) {
  const [value, setValue] = useState<CatalogCreationVideoDraft>({
    variationCount: '1',
    delayed: false,
    date: '',
    time: '12:00',
    zone: 'Europe/Kyiv'
  });
  return (
    <CatalogCreationVideoFields
      value={value}
      onChange={setValue}
      restitch
      productCount={100}
      disabled={false}
      part="variations"
      creativeCopies={copies}
    />
  );
}
const field = () => screen.getByRole('textbox', { name: /^Video variations/ }) as HTMLInputElement;
it('lets the field be emptied, then typed over, and fills 1 on blur when left empty', () => {
  render(<Host />);
  fireEvent.change(field(), { target: { value: '' } });
  expect(field().value).toBe('');
  fireEvent.change(field(), { target: { value: '3' } });
  expect(field().value).toBe('3');
  fireEvent.change(field(), { target: { value: '' } });
  fireEvent.blur(field());
  expect(field().value).toBe('1');
});
it('fills one per video on blur when a launch has several videos', () => {
  render(<Host copies={[1, 1, 1]} />);
  fireEvent.change(field(), { target: { value: '' } });
  expect(field().value).toBe('');
  fireEvent.blur(field());
  expect(field().value).toBe('3');
});
it('keeps the launch field empty while typing and stores 1 after blur', () => {
  function Launch() {
    const [config, setConfig] = useState({
      restitchEnabled: true,
      productCount: 100,
      videoVariationCount: 1
    } as LaunchCatalogConfig);
    return (
      <LaunchCatalogVideoFields
        part="variations"
        value={config}
        onChange={setConfig}
        disabled={false}
      />
    );
  }
  render(<Launch />);
  fireEvent.change(field(), { target: { value: '' } });
  expect(field().value).toBe('');
  fireEvent.change(field(), { target: { value: '3' } });
  expect(field().value).toBe('3');
  fireEvent.change(field(), { target: { value: '' } });
  fireEvent.blur(field());
  expect(field().value).toBe('1');
});
