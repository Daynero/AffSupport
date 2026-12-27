// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Modal } from '../apps/web/src/components/ui';

/** 094 — the inventory window names its place: components/ui Modal `knowledgePlace`. */

type Heard = { place: string; open: boolean; element: HTMLElement };
function hear() {
  const heard: Heard[] = [];
  const listen = (event: Event) => heard.push((event as CustomEvent<Heard>).detail);
  window.addEventListener('soty:knowledge-place', listen);
  return { heard, stop: () => window.removeEventListener('soty:knowledge-place', listen) };
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('the inventory window names its place (components/ui Modal)', () => {
  it('marks its title only while open, and says it came and went', () => {
    const { heard, stop } = hear();
    const { rerender } = render(
      <Modal open={false} onClose={() => {}} title="Підмінити відео" knowledgePlace="catalog-swap">
        <p>…</p>
      </Modal>
    );
    expect(heard).toEqual([]);
    rerender(
      <Modal onClose={() => {}} title="Підмінити відео" knowledgePlace="catalog-swap">
        <p>…</p>
      </Modal>
    );
    const title = screen.getByRole('heading', { name: 'Підмінити відео' });
    expect(title.getAttribute('data-knowledge-place')).toBe('catalog-swap');
    expect(heard).toEqual([{ place: 'catalog-swap', open: true, element: title }]);
    rerender(
      <Modal open={false} onClose={() => {}} title="Підмінити відео" knowledgePlace="catalog-swap">
        <p>…</p>
      </Modal>
    );
    expect(heard.at(-1)).toMatchObject({ place: 'catalog-swap', open: false });
    stop();
  });

  it('without the prop draws and says nothing', () => {
    const { heard, stop } = hear();
    render(
      <Modal onClose={() => {}} title="Інше">
        <p>…</p>
      </Modal>
    );
    expect(heard).toEqual([]);
    expect(document.querySelector('[data-knowledge-place]')).toBeNull();
    stop();
  });
});
