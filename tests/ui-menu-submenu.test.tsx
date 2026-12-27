// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DropdownMenu, type MenuEntry } from '../apps/web/src/components/ui/index';

/**
 * Submenus and row shortcuts of the shared menu (090, FR-003..FR-005): one level of nesting,
 * the key drawn and announced, and a menu that passes neither field left exactly as it was.
 */

vi.setConfig({ testTimeout: 30000 });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function setup(items: ReadonlyArray<MenuEntry>, onClose = vi.fn()) {
  const anchor = { current: document.createElement('button') };
  document.body.append(anchor.current);
  render(<DropdownMenu open onClose={onClose} anchor={anchor} label="File" items={items} />);
  return { onClose };
}

function build() {
  const download = vi.fn();
  const withMeta = vi.fn();
  const restitched = vi.fn();
  const items: MenuEntry[] = [
    { id: 'open', label: 'Open', shortcut: '↵', onSelect: () => {} },
    {
      id: 'download',
      label: 'Download',
      submenu: [
        { id: 'download-file', label: 'Download file', onSelect: download },
        { id: 'download-meta', label: 'With metadata', onSelect: withMeta },
        { id: 'download-sew', label: 'Restitched', disabled: true, onSelect: restitched }
      ]
    }
  ];
  return { items, download, withMeta, restitched };
}

describe('menu submenu', () => {
  it('opens with the right arrow and closes only itself with the left arrow', async () => {
    const user = userEvent.setup();
    setup(build().items);
    const row = screen.getByRole('menuitem', { name: 'Download' });
    expect(row.getAttribute('aria-haspopup')).toBe('menu');
    // The menu opens onto its first row; one arrow down is the submenu's row.
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(row);
    await user.keyboard('{ArrowRight}');
    expect(await screen.findByRole('menuitem', { name: 'With metadata' })).toBeTruthy();
    await user.keyboard('{ArrowLeft}');
    expect(screen.queryByRole('menuitem', { name: 'With metadata' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Open' })).toBeTruthy();
  });

  it('opens with the mouse', async () => {
    const user = userEvent.setup();
    setup(build().items);
    await user.click(screen.getByRole('menuitem', { name: 'Download' }));
    expect(await screen.findByRole('menuitem', { name: 'With metadata' })).toBeTruthy();
  });

  it('runs a submenu choice and closes the whole menu', async () => {
    const user = userEvent.setup();
    const { items, withMeta } = build();
    const { onClose } = setup(items);
    await user.click(screen.getByRole('menuitem', { name: 'Download' }));
    await user.click(await screen.findByRole('menuitem', { name: 'With metadata' }));
    expect(withMeta).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalled();
  });

  it('does not run a disabled submenu row', async () => {
    const user = userEvent.setup();
    const { items, restitched } = build();
    setup(items);
    await user.click(screen.getByRole('menuitem', { name: 'Download' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Restitched' }));
    expect(restitched).not.toHaveBeenCalled();
  });
});

describe('menu row shortcut', () => {
  it('draws the key and announces it', () => {
    setup(build().items);
    const row = screen.getByRole('menuitem', { name: /Open/ });
    const key = within(row).getByText('↵');
    expect(key.getAttribute('aria-keyshortcuts')).toBe('↵');
  });

  it('leaves a plain row as it was: no chevron, no shortcut attribute', () => {
    setup([{ id: 'open', label: 'Open', onSelect: () => {} }]);
    const row = screen.getByRole('menuitem', { name: 'Open' });
    expect(row.querySelector('[aria-keyshortcuts]')).toBeNull();
    expect(row.hasAttribute('aria-haspopup')).toBe(false);
    expect(row.querySelector('.ui-menu-chevron, .ui-menu-shortcut, .ui-menu-trailing')).toBeNull();
  });
});
