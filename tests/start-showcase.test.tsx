// @vitest-environment jsdom
import React from 'react';
import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Showcase from '../apps/web/src/start/Showcase';
import { showWords } from '../apps/web/src/start/showcase-words';
import { copyOf } from '../apps/web/src/start/stage-clock';
import { uk } from '../apps/web/src/locales/uk';

const words = showWords.uk;
const file = { types: ['Files'], files: [new File(['x'], 'mine.mp4')] };
let calm = true;

beforeEach(() => {
  calm = true;
  localStorage.setItem('language', 'uk');
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: calm && query.includes('reduce'),
    addEventListener() {},
    removeEventListener() {}
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (tool: Parameters<typeof Showcase>[0]['tool']) => render(<Showcase tool={tool} />);
const said = () => screen.getByRole('status').textContent;

describe('the tools at work on the start page', () => {
  it('stands finished with reduced motion', () => {
    const { container } = show('compressor');
    expect(container.querySelectorAll('.show-row')).toHaveLength(4);
    expect(container.querySelectorAll('.show-row.is-done')).toHaveLength(4);
  });

  it('answers a repeat with reduced motion, where the picture stays the same', () => {
    show('compressor');
    fireEvent.click(screen.getAllByRole('button', { name: new RegExp(`^${uk.retry}: `, 'u') })[0]!);
    expect(said()).toBe(uk.statusCompleted);
  });

  it('says that a person’s own file is not taken, on the zone and beside it', () => {
    const { container } = show('compressor');
    fireEvent.drop(container.querySelector('.show-drop')!, { dataTransfer: file });
    expect(said()).toBe(words.ownFile);
    expect(container.querySelectorAll('.show-row')).toHaveLength(4);
    cleanup();
    const again = show('compressor').container;
    fireEvent.drop(again.querySelector('.show-list')!, { dataTransfer: file });
    expect(said()).toBe(words.ownFile);
  });

  it('keeps a file from opening instead of the page and leaves dragged text alone', () => {
    const { container } = show('compressor');
    const drop = (types: string[]) => {
      const event = createEvent.drop(container, { dataTransfer: { types } });
      fireEvent(container, event);
      return event.defaultPrevented;
    };
    expect(drop(['Files'])).toBe(true);
    expect(drop(['text/plain'])).toBe(false);
  });

  it('does not pretend to draw a person’s own folder of landings', () => {
    const { container } = show('preview');
    fireEvent.click(screen.getByRole('button', { name: uk.landingGalleryChooseAnother }));
    fireEvent.drop(container.querySelector('.show-drop')!, { dataTransfer: file });
    expect(said()).toBe(words.ownFile);
    expect(container.querySelector('.show-drop')).not.toBeNull();
  });

  it('says that nothing is found in either view, and clears the search', () => {
    show('preview');
    for (const view of [uk.landingGalleryViewSingle, uk.landingGalleryViewGrid]) {
      fireEvent.click(screen.getByRole('button', { name: view }));
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } });
      expect(screen.getByText(uk.landingGallerySearchEmpty)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: uk.catalogUpdaterClearSearch }));
      expect(screen.queryByText(uk.landingGallerySearchEmpty)).toBeNull();
    }
  });

  it('spells the word one way on the whole tab', () => {
    const { container } = show('landing');
    expect(container.textContent).toContain('лендінг');
    expect(container.textContent).not.toMatch(/лендинг/iu);
  });
});

describe('the copy a stage leaves when it goes', () => {
  it('keeps its scroll and leaves out what was already fading', () => {
    const pane = document.createElement('div');
    pane.innerHTML =
      '<div class="show-ghosts"><p>old</p></div><ul class="show-list"><li>row</li></ul><p class="is-leaving">gone</p>';
    const into = document.createElement('div');
    document.body.append(pane, into);
    pane.querySelector('ul')!.scrollTop = 40;
    const copy = copyOf(pane, into);
    expect(copy.querySelector('ul')!.scrollTop).toBe(40);
    expect(copy.textContent).toBe('row');
    expect(copy.inert).toBe(true);
  });
});
