// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React, { useRef, useState } from 'react';
import { UNSAFE_PortalProvider } from 'react-aria/PortalProvider';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ToastProvider, useToasts } from '../apps/web/src/components/toast';
import { DropdownMenu, Modal, Popover } from '../apps/web/src/components/ui';
import { popupHost } from '../apps/web/src/lib/layerHost';

/*
 * On the full screen the browser draws one element and what is inside it. A menu put beside that
 * element is open, holds the focus and is not seen: «Перегляд лендінгів» lost its menus this way.
 */
let full: Element | null = null;
const fullScreen = (element: Element | null) =>
  act(() => {
    full = element;
    document.dispatchEvent(new Event('fullscreenchange'));
  });

beforeEach(() => {
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => full });
});
afterEach(() => {
  cleanup();
  full = null;
  document.dispatchEvent(new Event('fullscreenchange'));
  Reflect.deleteProperty(document, 'fullscreenElement');
});

function Viewer({ inDialog = false }: { inDialog?: boolean }) {
  const [open, setOpen] = useState<'menu' | 'panel' | 'dialog' | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const toast = useToasts();
  const viewer = (
    <div data-testid="viewer">
      <button ref={button} onClick={() => setOpen('menu')}>
        More
      </button>
      <button onClick={() => setOpen('panel')}>Panel</button>
      <button onClick={() => setOpen('dialog')}>Rename</button>
      <button onClick={() => toast.push({ tone: 'success', text: 'Saved' })}>Save</button>
      <DropdownMenu
        open={open === 'menu'}
        onClose={() => setOpen(null)}
        anchor={button}
        label="More"
        items={[{ id: 'a', label: 'Refresh', onSelect: () => {} }]}
      />
      <Popover
        open={open === 'panel'}
        onClose={() => setOpen(null)}
        anchor={button}
        label="Settings"
      >
        text
      </Popover>
      {open === 'dialog' && (
        <Modal onClose={() => setOpen(null)} title="Name">
          <input aria-label="name" />
        </Modal>
      )}
    </div>
  );
  return inDialog ? (
    <Modal onClose={() => {}} title="Transcript">
      <input aria-label="draft" />
      {viewer}
    </Modal>
  ) : (
    viewer
  );
}
const show = (inDialog?: boolean) =>
  render(
    <UNSAFE_PortalProvider getContainer={popupHost}>
      <ToastProvider>
        <Viewer inDialog={inDialog} />
      </ToastProvider>
    </UNSAFE_PortalProvider>
  );
const viewer = () => screen.getByTestId('viewer');

describe('layers over an element on the full screen', () => {
  it.each([
    ['a menu', 'More', () => screen.getByRole('menu')],
    ['a panel', 'Panel', () => screen.getByRole('dialog', { name: 'Settings' })],
    ['a dialog', 'Rename', () => screen.getByRole('dialog', { name: 'Name' })],
    ['a toast', 'Save', () => screen.getByText('Saved')]
  ])('opens %s inside it, and beside the page without it', async (_, name, layer) => {
    const user = userEvent.setup();
    show();
    fullScreen(viewer());
    await user.click(screen.getByRole('button', { name }));
    expect(viewer().contains(layer())).toBe(true);
    fullScreen(null);
    expect(viewer().contains(layer())).toBe(false);
    expect(document.body.contains(layer())).toBe(true);
  });

  it('carries an open dialog in and out without losing what was typed', async () => {
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole('button', { name: 'Rename' }));
    const field = screen.getByRole('textbox', { name: 'name' });
    await user.type(field, 'draft');
    fullScreen(viewer());
    expect(viewer().contains(field)).toBe(true);
    expect((field as HTMLInputElement).value).toBe('draft');
    expect(document.activeElement).toBe(field);
    fullScreen(null);
    expect(screen.getByRole('textbox', { name: 'name' })).toBe(field);
  });

  it('puts the menus of a player into the player, and leaves the dialog around it', async () => {
    const user = userEvent.setup();
    show(true);
    const dialog = screen.getByRole('dialog', { name: 'Transcript' });
    await user.type(screen.getByRole('textbox', { name: 'draft' }), 'kept');
    fullScreen(viewer());
    await user.click(screen.getByRole('button', { name: 'More' }));
    expect(viewer().contains(screen.getByRole('menu'))).toBe(true);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(viewer().contains(screen.getByText('Saved'))).toBe(true);
    fullScreen(null);
    expect(screen.getByRole('dialog', { name: 'Transcript' })).toBe(dialog);
    expect((screen.getByRole('textbox', { name: 'draft' }) as HTMLInputElement).value).toBe('kept');
  });

  it('stays on the page when a bare video or the whole document is on the full screen', () => {
    const video = document.body.appendChild(document.createElement('video'));
    fullScreen(video);
    expect(popupHost().parentElement).toBe(document.body);
    fullScreen(document.documentElement);
    expect(popupHost().parentElement).toBe(document.body);
    video.remove();
  });
});
