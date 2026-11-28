// @vitest-environment jsdom
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ToastProvider } from '../apps/web/src/components/toast';
import {
  SpaceStatePanel,
  spaceFilesBrowsable
} from '../apps/web/src/team/workspace/SpaceStatePanel';
import { makeTeam } from './team-space-fixtures';

/**
 * 057 beta acceptance 2026-11-28: a fresh R2 space opened on «The space is still being set up —
 * its folder was not connected yet», because the shell asked only the Drive connection
 * (`connection_state` is `none` for a space on Soty storage: it never has one).
 */
afterEach(cleanup);

describe('a space on Soty storage', () => {
  it('is browsable the moment it exists, whatever its (absent) Drive connection says', () => {
    expect(spaceFilesBrowsable(makeTeam({ storageBackend: 'r2', connectionState: 'none' }))).toBe(
      true
    );
  });

  it('never shows the Drive connection panel', () => {
    const { container } = render(
      <ToastProvider>
        <SpaceStatePanel
          space={makeTeam({ storageBackend: 'r2', connectionState: 'none' })}
          canManageDrive
        />
      </ToastProvider>
    );
    expect(container.textContent).toBe('');
  });
});

describe('a Drive space', () => {
  it('is browsable exactly in the states it was', () => {
    for (const [state, browsable] of [
      ['connected', true],
      ['needs_reauth', true],
      ['root_missing', true],
      ['none', false],
      ['detached', false],
      ['pending', false],
      ['unavailable', false]
    ] as const)
      expect(spaceFilesBrowsable(makeTeam({ connectionState: state })), state).toBe(browsable);
    expect(spaceFilesBrowsable(null)).toBe(false);
  });
});
