// @vitest-environment jsdom

import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UploadConflictDialog } from '../apps/web/src/team/explorer/UploadConflictDialog';

/*
 * Soty storage keeps no versions of a file yet (owner, 2026-12-04, found clicking through
 * next): "Replace" was offered there and then refused. Without it, keep both is the primary.
 */

afterEach(cleanup);

const request = { fileName: 'clip.mp4', existingMaterialId: 'm1', remaining: 0 };

describe('a file that is already here', () => {
  it('offers replacing where the space keeps versions', () => {
    render(<UploadConflictDialog request={request} onChoose={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Replace' })).toBeTruthy();
  });

  it('offers only keep both or skip in Soty storage, keep both as the primary', () => {
    const onChoose = vi.fn();
    render(<UploadConflictDialog request={request} onChoose={onChoose} canReplace={false} />);
    expect(screen.queryByRole('button', { name: 'Replace' })).toBeNull();
    const keep = screen.getByRole('button', { name: 'Keep both' });
    expect(keep.className).toContain('ui-color-primary');
    fireEvent.click(keep);
    expect(onChoose).toHaveBeenCalledWith('keep_both', false);
  });
});
