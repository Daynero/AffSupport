// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it } from 'vitest';
import { ROLE_PERMISSIONS } from '@video-compressor/shared';
import { ToastProvider } from '../apps/web/src/components/toast';
import { RightsNarrowedNotice } from '../apps/web/src/team/TeamSpace';
import { TeamContextOverride, type TeamContextValue } from '../apps/web/src/team/TeamContext';

const words = /Your rights in this space changed/;
const tree = (role: 'editor' | 'viewer') => (
  <TeamContextOverride
    value={{ activeTeam: { id: 'one', permissions: ROLE_PERMISSIONS[role] } } as TeamContextValue}
  >
    <ToastProvider>
      <RightsNarrowedNotice />
    </ToastProvider>
  </TeamContextOverride>
);

describe('rights narrowed while the person is in the space', () => {
  it('says so, and says nothing when they are widened', async () => {
    const view = render(tree('viewer'));
    view.rerender(tree('editor'));
    expect(screen.queryByText(words)).toBeNull();
    view.rerender(tree('viewer'));
    expect(await screen.findByText(words)).toBeTruthy();
  });
});
