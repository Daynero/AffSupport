// @vitest-environment jsdom
import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
vi.mock('../apps/web/src/team/preview/MaterialPreview', () => ({ MaterialPreview: () => null }));
vi.mock('../apps/web/src/team/explorer/useThumbnailSession', () => ({
  useThumbnailSession: () => null
}));
vi.mock('../apps/web/src/api/team', () => ({ teamApi: { ensureTaskDropFolder: vi.fn() } }));
vi.mock('../apps/web/src/team/catalog/material-actions-client', () => ({
  uploadTeamFile: vi.fn()
}));
// The real picker's dialog is portalled to the body but stays a React child of the drop zone.
vi.mock('../apps/web/src/team/tasks/TaskAttachmentPicker', () => ({
  TaskAttachmentPicker: ({ trigger }: { trigger: (open: () => void) => React.ReactNode }) => {
    const [open, setOpen] = useState(false);
    return (
      <>
        {trigger(() => setOpen(true))}
        {open &&
          createPortal(
            <div role="dialog" aria-label="picker">
              <h2>Picker title</h2>
            </div>,
            document.body
          )}
      </>
    );
  }
}));
import { LaunchCreativePicker } from '../apps/web/src/team/launches/LaunchCreativePicker';

afterEach(cleanup);

it('does not reopen the source menu when the picker dialog is clicked inside', async () => {
  render(<LaunchCreativePicker teamId="team" config={{}} disabled={false} onChange={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: /Choose|Обрати/ }));
  fireEvent.click(await screen.findByRole('menuitem', { name: /workspace|простору/i }));
  await screen.findByRole('dialog', { name: 'picker' });
  expect(screen.queryByRole('menu')).toBeNull();
  fireEvent.pointerDown(screen.getByText('Picker title'));
  fireEvent.click(screen.getByText('Picker title'));
  expect(screen.queryByRole('menu')).toBeNull();
});
