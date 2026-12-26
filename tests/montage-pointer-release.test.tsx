// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { usePointerRelease } from '../apps/web/src/studio/montage/usePointerRelease';

afterEach(cleanup);

it('waits for the button to be let go, and for nothing when none is down', async () => {
  const { result } = renderHook(() => usePointerRelease());
  await result.current();

  const ready = vi.fn();
  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  void result.current().then(ready);
  await new Promise(go => setTimeout(go, 5));
  expect(ready).not.toHaveBeenCalled();
  document.body.dispatchEvent(new Event('pointerup', { bubbles: true }));
  await vi.waitFor(() => expect(ready).toHaveBeenCalledOnce());
});
