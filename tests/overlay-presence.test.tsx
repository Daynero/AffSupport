// @vitest-environment jsdom
import React, { lazy, StrictMode, Suspense, useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Modal as BareModal } from '../apps/web/src/components/Modal';
import { Modal } from '../apps/web/src/components/ui/Overlay';

function Harness({ initiallyOpen = true }: { initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <>
      <button onClick={() => setOpen(value => !value)}>toggle</button>
      {open && (
        <Modal title="Rename" onClose={() => setOpen(false)}>
          <input aria-label="Name" defaultValue="" />
        </Modal>
      )}
    </>
  );
}

/** The copy goes up in a microtask, once the surface has really left. */
async function press(name: string) {
  fireEvent.click(screen.getByText(name));
  await act(async () => Promise.resolve());
}

beforeEach(() => {
  vi.useFakeTimers();
  // jsdom has no Web Animations; a real browser does, and only there is the
  // leaving copy made.
  Object.defineProperty(document, 'getAnimations', { configurable: true, value: () => [] });
});

afterEach(async () => {
  cleanup();
  // A window still open at the end of a test leaves its copy a microtask later.
  await Promise.resolve();
  Reflect.deleteProperty(document, 'getAnimations');
  document.body.querySelectorAll('.is-closing').forEach(node => node.remove());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('leaving overlays (058, FR-019)', () => {
  it('leaves an inert copy in a closed dialog’s place that plays out and removes itself', async () => {
    render(<Harness />);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Draft' } });
    await press('toggle');

    expect(screen.queryByRole('dialog')).toBeNull();
    const ghost = document.body.querySelector<HTMLElement>('.ui-overlay.is-closing');
    expect(ghost).not.toBeNull();
    expect(ghost!.getAttribute('aria-hidden')).toBe('true');
    expect(ghost!.hasAttribute('inert')).toBe(true);
    // The copy keeps what was typed, so the content does not change as it fades.
    expect(ghost!.querySelector('input')!.value).toBe('Draft');
    // No ids survive to clash with the next dialog's, and nothing in it is a dialog.
    expect(ghost!.querySelector('[id]')).toBeNull();
    expect(ghost!.querySelector('[role]')).toBeNull();

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(document.body.querySelector('.ui-overlay.is-closing')).toBeNull();
  });

  it('removes the copy as soon as its own animation ends', async () => {
    render(<Harness />);
    await press('toggle');
    const ghost = document.body.querySelector<HTMLElement>('.ui-overlay.is-closing')!;
    fireEvent.animationEnd(ghost);
    expect(document.body.querySelector('.ui-overlay.is-closing')).toBeNull();
  });

  it('lays no closing copy over a window that is only opening', async () => {
    // StrictMode, which the beta runs, detaches every ref once right after mounting.
    render(
      <StrictMode>
        <Harness initiallyOpen={false} />
      </StrictMode>
    );
    await press('toggle');
    expect(screen.queryByRole('dialog')).not.toBeNull();
    expect(document.body.querySelector('.is-closing')).toBeNull();
    await press('toggle');
    expect(document.body.querySelectorAll('.ui-overlay.is-closing')).toHaveLength(1);
  });

  it('leaves at once under reduced motion', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    );
    render(<Harness />);
    await press('toggle');
    expect(document.body.querySelector('.is-closing')).toBeNull();
  });

  it('makes no copy in an engine that cannot animate it', async () => {
    Reflect.deleteProperty(document, 'getAnimations');
    render(<Harness />);
    await press('toggle');
    expect(document.body.querySelector('.is-closing')).toBeNull();
  });

  describe('a loading frame giving way to its window', () => {
    const motions = new Map<Element, { startTime: number | null; finish: () => void }>();
    let began: number | null | undefined;

    beforeEach(() => {
      motions.clear();
      // The frame's own entrance started at `began`, or is over; the window's is not painted yet.
      Object.defineProperty(Element.prototype, 'getAnimations', {
        configurable: true,
        value(this: Element) {
          if (this.textContent?.includes('Loading'))
            return began === undefined ? [] : [{ startTime: began }];
          const motion = motions.get(this) ?? { startTime: null, finish: vi.fn() };
          motions.set(this, motion);
          return [motion];
        }
      });
    });
    afterEach(() => {
      Reflect.deleteProperty(Element.prototype, 'getAnimations');
    });

    function Lazy({ title = 'Replace' }: { title?: string }) {
      const [ready, setReady] = useState(false);
      return (
        <>
          <button onClick={() => setReady(true)}>land</button>
          {ready ? (
            <Modal key="window" title={title} onClose={() => undefined}>
              Content
            </Modal>
          ) : (
            <Modal key="frame" title="Replace" onClose={() => undefined}>
              Loading
            </Modal>
          )}
        </>
      );
    }

    it('stands solid at once, and only the frame fades over it', async () => {
      began = undefined;
      render(<Lazy />);
      await press('land');
      const dialog = screen.getByRole('dialog');
      expect(motions.get(dialog)!.finish).toHaveBeenCalled();
      expect(motions.get(dialog.parentElement!)!.finish).toHaveBeenCalled();
      expect(document.body.querySelectorAll('.is-closing.is-handover')).toHaveLength(1);
    });

    it('goes on from where the frame’s entrance was, with nothing to fade', async () => {
      began = 80;
      render(<Lazy />);
      await press('land');
      expect(motions.get(screen.getByRole('dialog'))!.startTime).toBe(80);
      expect(document.body.querySelector('.is-closing')).toBeNull();
    });

    it('comes in as usual when nothing of the frame was painted', async () => {
      began = null;
      render(<Lazy />);
      await press('land');
      const motion = motions.get(screen.getByRole('dialog'))!;
      expect(motion.startTime).toBeNull();
      expect(motion.finish).not.toHaveBeenCalled();
      expect(document.body.querySelector('.is-closing')).toBeNull();
    });

    it('is the same for a chunk that lands, in a window with a surface of its own', async () => {
      began = undefined;
      const frame = (body: string) => (
        <BareModal bare backdropClassName="own-backdrop" labelledBy="title">
          <h2 id="title">Catalogs</h2>
          {body}
        </BareModal>
      );
      let land = (_: { default: () => React.JSX.Element }) => {};
      const Window = lazy(() => new Promise<Parameters<typeof land>[0]>(done => (land = done)));
      render(
        <StrictMode>
          <Suspense fallback={frame('Loading')}>
            <Window />
          </Suspense>
        </StrictMode>
      );
      await act(async () => {
        land({ default: () => frame('Content') });
        await vi.advanceTimersByTimeAsync(400);
      });
      expect(screen.getByRole('dialog').textContent).toContain('Content');
      expect(motions.get(screen.getByRole('dialog'))!.finish).toHaveBeenCalled();
    });

    it('is not taken for a window of another name', async () => {
      began = undefined;
      render(<Lazy title="History" />);
      await press('land');
      expect(motions.size).toBe(0);
      expect(document.body.querySelectorAll('.is-closing:not(.is-handover)')).toHaveLength(1);
    });
  });

  it('does not copy a surface that holds media', async () => {
    function WithVideo() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <button onClick={() => setOpen(false)}>close</button>
          {open && (
            <Modal title="Preview" onClose={() => setOpen(false)}>
              <video />
            </Modal>
          )}
        </>
      );
    }
    render(<WithVideo />);
    await press('close');
    expect(document.body.querySelector('.is-closing')).toBeNull();
  });
});
