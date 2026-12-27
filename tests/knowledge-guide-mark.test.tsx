// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  state: vi.fn(),
  mark: vi.fn(),
  setEnabled: vi.fn()
}));
vi.mock('../apps/web/src/api/knowledge', () => ({
  readKnowledgeState: api.state,
  parseKnowledgeState: (value: unknown) => value
}));
vi.mock('../apps/web/src/api/knowledge-writes', () => ({
  knowledgeWrites: { mark: api.mark, setEnabled: api.setEnabled }
}));
vi.mock('../apps/web/src/analytics/service', () => ({
  analytics: { track: vi.fn(), setLocale: vi.fn() }
}));

import { Modal as LegacyModal } from '../apps/web/src/components/Modal';
import { Modal, Popover } from '../apps/web/src/components/ui';
import { loadLanguage } from '../apps/web/src/i18n';
import { GuideMark, formatVideoLength } from '../apps/web/src/knowledge/GuideMark';
import { GLYPH_VARIANT, KnowledgeGlyph } from '../apps/web/src/knowledge/KnowledgeGlyph';
import {
  KnowledgeLayer,
  findPinSpots,
  isClear,
  resetKnowledgeLayerForTests
} from '../apps/web/src/knowledge/KnowledgeLayer';
import { useKnowledgeAnchor } from '../apps/web/src/knowledge/useKnowledgePlace';
import {
  ensureKnowledgeLoaded,
  knowledgeSnapshot,
  resetKnowledgeStore
} from '../apps/web/src/knowledge/knowledge-store';

const READY = {
  enabled: true,
  videos: [
    { place: 'catalogs', youtubeId: 'M7lc1UVf-VE', durationSeconds: 60, version: 1 },
    { place: 'launches', youtubeId: 'aaaaaaaaaaa', durationSeconds: 45, version: 1 }
  ],
  progress: []
};

/* jsdom lays nothing out: every element is 100×20 at the origin, so "on screen" holds. */
const realRect = Element.prototype.getBoundingClientRect;
beforeAll(async () => {
  // The dictionaries arrive on demand; the names asserted here are Ukrainian.
  await loadLanguage('uk');
  Element.prototype.getBoundingClientRect = function () {
    return {
      x: 10,
      y: 40,
      left: 10,
      top: 40,
      right: 110,
      bottom: 60,
      width: 100,
      height: 20,
      toJSON() {}
    } as DOMRect;
  };
});
afterAll(() => {
  Element.prototype.getBoundingClientRect = realRect;
});

async function seed(state = READY) {
  api.state.mockResolvedValue(structuredClone(state));
  ensureKnowledgeLoaded('user-1', { immediate: true });
  await waitFor(() => expect(knowledgeSnapshot().status).toBe('ready'));
}

beforeEach(() => {
  window.localStorage.setItem('language', 'uk');
  window.localStorage.removeItem('soty.knowledge.pin-offsets.v1');
  api.state.mockReset();
  api.mark.mockReset().mockResolvedValue(undefined);
  resetKnowledgeStore();
  resetKnowledgeLayerForTests();
});
afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  window.history.replaceState(null, '', '/');
});

describe('GuideMark', () => {
  it('is named «Відеопідказка: {place}» and wears its state', () => {
    render(<GuideMark placeLabel="Каталоги" state="new" onPress={() => {}} />);
    const button = screen.getByRole('button', { name: 'Відеопідказка: Каталоги' });
    expect(button.querySelector('svg.kg-glyph.is-new')).not.toBeNull();
    expect(button.getAttribute('aria-haspopup')).toBe('dialog');
    cleanup();
    render(<GuideMark placeLabel="Каталоги" state="seen" onPress={() => {}} />);
    expect(document.querySelector('svg.kg-glyph.is-seen')).not.toBeNull();
  });

  it('says «Нове тут · 0:45» on a new video and only the length on an opened one', () => {
    render(<GuideMark placeLabel="Запуски" state="new" length="0:45" onPress={() => {}} />);
    expect(document.querySelector('.kg-pin-caption')?.textContent).toBe('Нове тут · 0:45');
    expect(document.querySelector('.kg-pin-dot')).not.toBeNull();
    cleanup();
    render(<GuideMark placeLabel="Запуски" state="seen" length="0:45" onPress={() => {}} />);
    expect(document.querySelector('.kg-pin-caption')?.textContent).toBe('0:45');
    expect(document.querySelector('.kg-pin-dot')).toBeNull();
  });
});

describe('KnowledgeGlyph', () => {
  it('draws the question mark by the one switch, the lines only when asked', () => {
    expect(GLYPH_VARIANT).toBe('question');
    const { container, rerender } = render(<KnowledgeGlyph size={24} />);
    expect(container.querySelector('.kg-line--question')).not.toBeNull();
    expect(container.querySelector('.kg-fold')).not.toBeNull();
    rerender(<KnowledgeGlyph size={24} variant="lines" />);
    expect(container.querySelector('.kg-line--question')).toBeNull();
    expect(container.querySelector('path.kg-line')).not.toBeNull();
    expect(container.querySelector('.kg-fold')).not.toBeNull();
  });
});

describe('formatVideoLength', () => {
  it('writes minutes and two-digit seconds', () => {
    expect(formatVideoLength(45)).toBe('0:45');
    expect(formatVideoLength(125)).toBe('2:05');
    expect(formatVideoLength(null)).toBeNull();
  });
});

describe('where the pins stand', () => {
  function shell(extra = '') {
    document.body.innerHTML = `
      <div class="team-space-shell-chrome">
        <nav class="team-space-tabs">
          <a class="ui-tab" href="/team/s1">Провідник</a>
          <a class="ui-tab is-selected" aria-current="page" href="/team/s1/launches">Запуски</a>
        </nav>
      </div>${extra}`;
  }
  const all = () => true;

  it('draws no section pin while something of the space is open over it', () => {
    shell();
    expect(findPinSpots(document, '/team/s1/launches?settings=1', all)).toHaveLength(0);
    expect(findPinSpots(document, '/team/s1/launches?knowledge=1', all)).toHaveLength(0);
    shell('<div role="dialog" aria-modal="true"></div>');
    expect(findPinSpots(document, '/team/s1/launches', all)).toHaveLength(0);
  });

  it('draws no pin for a place without a video or a dismissed one', () => {
    shell();
    expect(findPinSpots(document, '/team/s1/launches', () => false)).toHaveLength(0);
  });

  it('stands a window\u2019s pin by its anchor, inside that window', () => {
    shell(
      '<div role="dialog" aria-modal="true"><h2 data-knowledge-place="catalogs">Каталоги</h2></div>'
    );
    const spots = findPinSpots(document, '/team/s1/launches?updater=1', all);
    expect(spots).toHaveLength(1);
    expect(spots[0]).toMatchObject({ place: 'catalogs', kind: 'surface', side: 'end' });
    expect(spots[0]!.dialog?.getAttribute('role')).toBe('dialog');
  });
});

describe('the section pin: one place in the tab row (1440: tabs 64–611 in a frame to 1376)', () => {
  /* Boxes as measured on the beta at 1440×800; every other element is 0×0. */
  function layout(
    active: 'explorer' | 'launches' | 'members',
    { frameRight = 1376, more = '' }: { frameRight?: number; more?: string } = {}
  ) {
    const current = (section: string) => (section === active ? 'aria-current="page"' : '');
    document.body.innerHTML = `
      <div class="team-space-shell-chrome" data-rect="43,96,1397,193">
        <h1 class="team-space-shell-title" data-rect="64,109,209,145"><button type="button" data-rect="56,109,209,145">R2 bc тест</button></h1>
        <button type="button" aria-label="Налаштування простору" data-rect="213,110,247,144"></button>
        <div class="team-space-tabs-frame ${more}" data-rect="64,153,${frameRight},192">
          <nav class="team-space-tabs" data-rect="64,153,${frameRight},192">
            <a href="/team/s1" data-rect="64,153,165,193" ${current('explorer')}>Провідник</a>
            <a href="/team/s1/tasks" data-rect="169,153,262,193">Завдання</a>
            <a href="/team/s1/launches" data-rect="266,153,350,193" ${current('launches')}>Запуски</a>
            <a href="/team/s1/members" data-rect="517,153,611,193" ${current('members')}>Учасники</a>
          </nav>
        </div>
      </div>`;
  }
  let real: typeof Element.prototype.getBoundingClientRect;
  beforeEach(() => {
    real = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const [left, top, right, bottom] = (this.getAttribute('data-rect') ?? '0,0,0,0')
        .split(',')
        .map(Number) as [number, number, number, number];
      const width = right - left;
      const height = bottom - top;
      return { x: left, y: top, left, top, right, bottom, width, height, toJSON() {} } as DOMRect;
    };
  });
  afterEach(() => {
    Element.prototype.getBoundingClientRect = real;
  });
  const all = () => true;

  it('stands 12 px past the last tab, centred on the row, the same for every section', () => {
    layout('explorer');
    const [explorer] = findPinSpots(document, '/team/s1', all);
    layout('launches');
    const [launches] = findPinSpots(document, '/team/s1/launches', all);
    expect(explorer).toMatchObject({ place: 'explorer', kind: 'section', side: 'row', x: 623 });
    expect(launches).toMatchObject({ place: 'launches', side: 'row', x: 623 });
    expect(launches!.y).toBe(explorer!.y);
    expect(explorer!.y + 17).toBeCloseTo((153 + 192) / 2);
    // The title row stays free.
    expect(explorer!.y).toBeGreaterThan(145);
  });

  it('is not drawn when the tabs need «more» or the row has no room left', () => {
    // The tabs run past the frame's edge (on the right: «ще», on the left: «раніше»).
    layout('explorer', { frameRight: 580 });
    expect(findPinSpots(document, '/team/s1', all)).toEqual([]);
    layout('explorer');
    document.querySelector('nav a')!.setAttribute('data-rect', '20,153,165,193');
    expect(findPinSpots(document, '/team/s1', all)).toEqual([]);
    // Where the tabs stand decides, not the frame's class: one left over from a narrower
    // moment does not keep the pin away; where nothing is laid out, the class does.
    layout('explorer', { more: 'has-more' });
    expect(findPinSpots(document, '/team/s1', all)).toHaveLength(1);
    layout('explorer', { more: 'has-before', frameRight: 64 });
    document.querySelector('.team-space-tabs-frame')!.setAttribute('data-rect', '64,153,64,153');
    expect(findPinSpots(document, '/team/s1', all)).toEqual([]);
    layout('explorer', { frameRight: 611 + 45 });
    expect(findPinSpots(document, '/team/s1', all)).toEqual([]);
    layout('explorer', { frameRight: 611 + 46 });
    expect(findPinSpots(document, '/team/s1', all)).toHaveLength(1);
  });

  it('as a safeguard, is not drawn over a control', () => {
    layout('explorer');
    const extra = document.createElement('button');
    extra.setAttribute('data-rect', '620,150,700,195');
    document.querySelector('.team-space-shell-chrome')!.append(extra);
    expect(findPinSpots(document, '/team/s1', all)).toEqual([]);
    const chrome = document.querySelector('.team-space-shell-chrome')!;
    expect(isClear(chrome, { x: 151, y: 109 }, 28)).toBe(false);
  });
});

describe('the window pin, live in a modal', () => {
  it('is portalled into the window, reachable by Tab, and Esc closes its popover before the window', async () => {
    await seed();
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <>
        <Modal onClose={onClose} title={<span data-knowledge-place="catalogs">Каталоги</span>}>
          <button type="button">Усередині</button>
        </Modal>
        <KnowledgeLayer />
      </>
    );
    const pin = await screen.findByRole('button', { name: 'Відеопідказка: Каталоги' });
    const dialog = screen.getByRole('dialog');
    expect(dialog.contains(pin)).toBe(true);

    // Tab walks the window and reaches the pin.
    let reached = false;
    for (let step = 0; step < 6 && !reached; step++) {
      await user.tab();
      reached = document.activeElement === pin;
    }
    expect(reached).toBe(true);

    // A press opens the popover and does not close the window.
    await user.click(pin);
    expect(onClose).not.toHaveBeenCalled();
    await screen.findByRole('checkbox', { name: 'Більше не показувати' });
    expect(api.mark).toHaveBeenCalledWith('catalogs', 1, 'opened');

    // Esc: the popover first, focus back on the pin; the window stays.
    await user.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole('checkbox', { name: 'Більше не показувати' })).toBeNull()
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(pin);
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('draws nothing for a dismissed place', async () => {
    await seed({
      ...READY,
      progress: [
        { place: 'catalogs', videoVersion: 1, opened: true, completed: false, dismissed: true }
      ]
    } as typeof READY);
    render(
      <>
        <Modal onClose={() => {}} title={<span data-knowledge-place="catalogs">Каталоги</span>}>
          <p>…</p>
        </Modal>
        <KnowledgeLayer />
      </>
    );
    await act(async () => {
      await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
    });
    expect(screen.queryByRole('button', { name: /Відеопідказка/ })).toBeNull();
  });
});

describe('a window that names its place (components/Modal.tsx)', () => {
  function Settings({ open }: { open: boolean }) {
    return open ? (
      <LegacyModal labelledBy="t" onClose={() => {}} knowledgePlace="catalogs">
        <h2 id="t">Каталоги</h2>
      </LegacyModal>
    ) : null;
  }

  it('marks its heading and says it came and went; without the prop it says nothing', () => {
    const heard: Array<{ place: string; open: boolean; element: HTMLElement }> = [];
    const listen = (event: Event) => heard.push((event as CustomEvent).detail);
    window.addEventListener('soty:knowledge-place', listen);
    const { rerender } = render(<Settings open />);
    const heading = screen.getByRole('heading', { name: 'Каталоги' });
    expect(heading.getAttribute('data-knowledge-place')).toBe('catalogs');
    expect(heard).toEqual([{ place: 'catalogs', open: true, element: heading }]);
    rerender(<Settings open={false} />);
    expect(heard.at(-1)).toMatchObject({ place: 'catalogs', open: false });
    cleanup();
    heard.length = 0;
    render(
      <LegacyModal labelledBy="u" onClose={() => {}}>
        <h2 id="u">Інше</h2>
      </LegacyModal>
    );
    expect(heard).toEqual([]);
    expect(document.querySelector('[data-knowledge-place]')).toBeNull();
    window.removeEventListener('soty:knowledge-place', listen);
  });

  it('passes over a visually hidden heading for the next visible one', () => {
    const { heard, stop } = hear();
    const tiny = (element: HTMLElement | null) => {
      if (element)
        element.getBoundingClientRect = () =>
          ({ x: 0, y: 0, left: 0, top: 0, right: 1, bottom: 1, width: 1, height: 1 }) as DOMRect;
    };
    render(
      <LegacyModal labelledBy="h" onClose={() => {}} knowledgePlace="catalogs">
        <h2 id="h" ref={tiny}>
          Каталоги
        </h2>
        <h3 style={{ clipPath: 'inset(50%)' }}>Прихований</h3>
        <h3>Видимий</h3>
      </LegacyModal>
    );
    const visible = screen.getByRole('heading', { name: 'Видимий' });
    expect(visible.getAttribute('data-knowledge-place')).toBe('catalogs');
    expect(
      screen.getByRole('heading', { name: 'Каталоги' }).hasAttribute('data-knowledge-place')
    ).toBe(false);
    expect(heard.at(-1)).toMatchObject({ place: 'catalogs', open: true, element: visible });
    stop();
  });

  it('moves the place onto a heading that arrives after the window opens', async () => {
    await seed();
    let showHeading: () => void = () => {};
    function LateContent() {
      const [ready, setReady] = React.useState(false);
      showHeading = () => setReady(true);
      return ready ? <h2 id="late">Каталоги</h2> : <p>…</p>;
    }
    const heard: Array<{ place: string; open: boolean; element: HTMLElement }> = [];
    const listen = (event: Event) => heard.push((event as CustomEvent).detail);
    window.addEventListener('soty:knowledge-place', listen);
    render(
      <>
        <LegacyModal labelledBy="late" onClose={() => {}} knowledgePlace="catalogs">
          <LateContent />
        </LegacyModal>
        <KnowledgeLayer />
      </>
    );
    const surface = heard[0]!.element;
    expect(surface.getAttribute('data-knowledge-place')).toBe('catalogs');
    await screen.findByRole('button', { name: 'Відеопідказка: Каталоги' });

    act(() => showHeading());
    const heading = await screen.findByRole('heading', { name: 'Каталоги' });
    await waitFor(() => expect(heading.getAttribute('data-knowledge-place')).toBe('catalogs'));
    expect(surface.hasAttribute('data-knowledge-place')).toBe(false);
    expect(heard.at(-1)).toEqual({ place: 'catalogs', open: true, element: heading });

    // One pin, now at the heading.
    await act(async () => {
      await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
    });
    expect(screen.getAllByRole('button', { name: 'Відеопідказка: Каталоги' })).toHaveLength(1);
    const spots = findPinSpots(document, '/', () => true);
    expect(spots).toHaveLength(1);
    expect(spots[0]!.anchor).toBe(heading);

    // Found: the watch is off — another heading changes nothing.
    const count = heard.length;
    const extra = document.createElement('h3');
    heading.parentElement!.append(extra);
    await act(async () => {
      await Promise.resolve();
    });
    expect(heard).toHaveLength(count);
    expect(extra.hasAttribute('data-knowledge-place')).toBe(false);
    window.removeEventListener('soty:knowledge-place', listen);
  });

  it('brings a pin when it opens after the layer, and takes it when it closes', async () => {
    await seed();
    const { rerender } = render(
      <>
        <Settings open={false} />
        <KnowledgeLayer />
      </>
    );
    expect(screen.queryByRole('button', { name: /Відеопідказка/ })).toBeNull();
    rerender(
      <>
        <Settings open />
        <KnowledgeLayer />
      </>
    );
    const pin = await screen.findByRole('button', { name: 'Відеопідказка: Каталоги' });
    expect(screen.getByRole('dialog').contains(pin)).toBe(true);
    rerender(
      <>
        <Settings open={false} />
        <KnowledgeLayer />
      </>
    );
    await waitFor(() => expect(screen.queryByRole('button', { name: /Відеопідказка/ })).toBeNull());
  });
});

type Heard = { place: string; open: boolean; element: HTMLElement };
function hear() {
  const heard: Heard[] = [];
  const listen = (event: Event) => heard.push((event as CustomEvent<Heard>).detail);
  window.addEventListener('soty:knowledge-place', listen);
  return { heard, stop: () => window.removeEventListener('soty:knowledge-place', listen) };
}
async function frame() {
  await act(async () => {
    await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
  });
}

describe('windows over windows: one pin, the top one', () => {
  const BOTH = {
    ...READY,
    videos: [
      ...READY.videos,
      { place: 'catalog-swap', youtubeId: 'bbbbbbbbbbb', durationSeconds: 30, version: 1 }
    ]
  };
  function Stack({ swap }: { swap: boolean }) {
    return (
      <>
        <LegacyModal labelledBy="c" onClose={() => {}} knowledgePlace="catalogs">
          <h2 id="c">Каталоги</h2>
        </LegacyModal>
        {swap && (
          <LegacyModal labelledBy="s" nested onClose={() => {}} knowledgePlace="catalog-swap">
            <h2 id="s">Підмінити відео</h2>
          </LegacyModal>
        )}
        <KnowledgeLayer />
      </>
    );
  }

  it('Підмінити відео over Каталоги: only its pin; closing it brings the lower pin back', async () => {
    await seed(BOTH as typeof READY);
    const { rerender } = render(<Stack swap={false} />);
    await screen.findByRole('button', { name: 'Відеопідказка: Каталоги' });

    rerender(<Stack swap />);
    const swapPin = await screen.findByRole('button', { name: 'Відеопідказка: Підмінити відео' });
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Відеопідказка: Каталоги' })).toBeNull()
    );
    expect(screen.getAllByRole('button', { name: /Відеопідказка/ })).toHaveLength(1);
    const swapDialog = screen
      .getByRole('heading', { name: 'Підмінити відео' })
      .closest('[role="dialog"]');
    expect(swapDialog?.contains(swapPin)).toBe(true);

    rerender(<Stack swap={false} />);
    await screen.findByRole('button', { name: 'Відеопідказка: Каталоги' });
    expect(screen.getAllByRole('button', { name: /Відеопідказка/ })).toHaveLength(1);
  });

  it('a top window without a video hides the lower pin all the same', async () => {
    await seed();
    const { rerender } = render(<Stack swap={false} />);
    await screen.findByRole('button', { name: 'Відеопідказка: Каталоги' });
    rerender(<Stack swap />);
    await waitFor(() => expect(screen.queryByRole('button', { name: /Відеопідказка/ })).toBeNull());
  });

  it('findPinSpots keeps the latest said surface, then the last unsaid one in the document', () => {
    document.body.innerHTML = `
      <div role="dialog" aria-modal="true"><h2 data-knowledge-place="catalogs">К</h2></div>
      <div role="dialog" aria-modal="true"><h2 data-knowledge-place="catalog-swap">П</h2></div>`;
    const all = () => true;
    expect(findPinSpots(document, '/', all).map(spot => spot.place)).toEqual(['catalog-swap']);
    expect(
      findPinSpots(document, '/', all, ['catalog-swap', 'catalogs']).map(s => s.place)
    ).toEqual(['catalogs']);
    expect(findPinSpots(document, '/', place => place !== 'catalog-swap')).toEqual([]);
  });
});

describe('an anchor that is not a window (useKnowledgeAnchor)', () => {
  function ExportPanel({ open }: { open: boolean }) {
    const trigger = React.useRef<HTMLButtonElement>(null);
    const anchor = useKnowledgeAnchor('studio-export');
    return (
      <>
        <button ref={trigger} type="button">
          Експорт
        </button>
        <Popover open={open} onClose={() => {}} anchor={trigger} label="Експорт">
          <p ref={anchor}>Варіації</p>
        </Popover>
      </>
    );
  }

  it('marks the element and says it came and went', () => {
    const { heard, stop } = hear();
    const { rerender } = render(<ExportPanel open />);
    const element = screen.getByText('Варіації');
    expect(element.getAttribute('data-knowledge-place')).toBe('studio-export');
    expect(heard).toEqual([{ place: 'studio-export', open: true, element }]);
    rerender(<ExportPanel open={false} />);
    expect(heard.at(-1)).toEqual({ place: 'studio-export', open: false, element });
    expect(element.hasAttribute('data-knowledge-place')).toBe(false);
    stop();
  });

  it('stands its pin inside the popover, so a press on it is not a press outside', async () => {
    await seed({
      ...READY,
      videos: [
        { place: 'studio-export', youtubeId: 'ccccccccccc', durationSeconds: 30, version: 1 }
      ]
    } as typeof READY);
    render(
      <>
        <ExportPanel open />
        <KnowledgeLayer />
      </>
    );
    const pin = await screen.findByRole('button', { name: 'Відеопідказка: Експорт' });
    const popover = screen.getByRole('dialog', { name: 'Експорт' });
    expect(popover.contains(pin)).toBe(true);
    await frame();
    expect(findPinSpots(document, '/', () => true)[0]!.dialog).toBe(popover);
  });

  it('finds a popover without a role as its host too', () => {
    document.body.innerHTML =
      '<div class="ui-popover"><p data-knowledge-place="studio-export">Варіації</p></div>';
    const spots = findPinSpots(document, '/', () => true);
    expect(spots[0]!.dialog?.classList.contains('ui-popover')).toBe(true);
  });
});

describe('a window that moves after it opened: the pin follows its title', () => {
  const rect = (top: number) =>
    ({
      x: titleLeft,
      y: top,
      left: titleLeft,
      top,
      right: titleLeft + 100,
      bottom: top + 20,
      width: 100,
      height: 20,
      toJSON() {}
    }) as DOMRect;
  let titleTop = 362;
  let titleLeft = 300;
  function Window() {
    return (
      <LegacyModal labelledBy="moving" onClose={() => {}} knowledgePlace="catalogs">
        <h2
          id="moving"
          ref={element => {
            if (element) element.getBoundingClientRect = () => rect(titleTop);
          }}
        >
          Каталоги
        </h2>
      </LegacyModal>
    );
  }
  const pinY = () =>
    Number(
      /translate\([-\d.]+px, ([-\d.]+)px\)/u.exec(
        document.querySelector<HTMLElement>('[data-knowledge-pin="catalogs"]')?.style.transform ??
          ''
      )?.[1]
    );
  const realObserver = globalThis.ResizeObserver;
  afterEach(() => {
    globalThis.ResizeObserver = realObserver;
    titleTop = 362;
    titleLeft = 300;
    delete (HTMLElement.prototype as { getAnimations?: unknown }).getAnimations;
  });

  it('reads again when the window itself resizes (it grows from the centre)', async () => {
    const observers: Array<{ fire: () => void; watched: Set<Element> }> = [];
    globalThis.ResizeObserver = class {
      watched = new Set<Element>();
      constructor(private readonly callback: ResizeObserverCallback) {
        observers.push({ fire: () => this.callback([], this as never), watched: this.watched });
      }
      observe(target: Element) {
        this.watched.add(target);
      }
      unobserve() {}
      disconnect() {
        this.watched.clear();
      }
    } as unknown as typeof ResizeObserver;
    await seed();
    render(
      <>
        <Window />
        <KnowledgeLayer />
      </>
    );
    await screen.findByRole('button', { name: 'Відеопідказка: Каталоги' });
    const before = pinY();
    const dialog = screen.getByRole('dialog');
    const watching = observers.filter(observer => observer.watched.has(dialog));
    expect(watching.length).toBeGreaterThan(0);

    titleTop = 158;
    act(() => watching.forEach(observer => observer.fire()));
    await waitFor(() => expect(pinY()).toBe(before - (362 - 158)));
  });

  it('reads again after the window opened even when no event says it moved (an animation that ended before anyone listened)', async () => {
    await seed();
    // The layer is there first; then the window opens and says so.
    const { rerender } = render(
      <>
        <KnowledgeLayer />
        {null}
      </>
    );
    rerender(
      <>
        <KnowledgeLayer />
        <Window />
      </>
    );
    await screen.findByRole('button', { name: 'Відеопідказка: Каталоги' });
    const before = pinY();
    // No observer (jsdom has none), no animation: only the watch after opening sees it.
    titleTop = 158;
    await waitFor(() => expect(pinY()).toBe(before - (362 - 158)));
  });

  it('moves the pin when its window moves though the title stays put on screen', async () => {
    await seed();
    render(
      <>
        <Window />
        <KnowledgeLayer />
      </>
    );
    await screen.findByRole('button', { name: 'Відеопідказка: Каталоги' });
    const before = pinY();
    // The pins' layer (with its window) moves 200 px up; the title is read where it was.
    const moved = (top: number) => () =>
      ({
        x: 10,
        y: top,
        left: 10,
        top,
        right: 110,
        bottom: top + 20,
        width: 100,
        height: 20,
        toJSON() {}
      }) as DOMRect;
    screen.getByRole('dialog').getBoundingClientRect = moved(-160);
    document.querySelector<HTMLElement>('.kg-layer')!.getBoundingClientRect = moved(-160);
    window.dispatchEvent(new Event('resize'));
    await waitFor(() => expect(pinY()).toBe(before + 200));
  });

  it('keeps a pin read off its window unseen until a reading puts it back', async () => {
    // The window is 10–110 × 40–60 (every box here); a title above it is a reading mid-move.
    titleLeft = 10;
    titleTop = 0;
    await seed();
    // The layer is there first; then the window opens and says so.
    const { rerender } = render(
      <>
        <KnowledgeLayer />
        {null}
      </>
    );
    rerender(
      <>
        <KnowledgeLayer />
        <Window />
      </>
    );
    const pin = () => document.querySelector('[data-knowledge-pin="catalogs"]');
    await waitFor(() => expect(pin()?.classList.contains('is-outside')).toBe(true));
    // The next reading (here the window's resize) finds the title in the window.
    titleTop = 40;
    window.dispatchEvent(new Event('resize'));
    await waitFor(() => expect(pin()?.classList.contains('is-outside')).toBe(false));
  });

  it('follows the title while something holding the window animates (a spinner inside it aside)', async () => {
    const running = (endTime: number, target: Element) => ({
      playState: 'running',
      effect: { target, getComputedTiming: () => ({ endTime }) }
    });
    const doc = document as { getAnimations?: unknown };
    const own = HTMLElement.prototype as { getAnimations?: unknown };
    // The overlay's opening, on an ancestor of the window: only the document lists it.
    doc.getAnimations = () => [running(300, document.body)];
    // Inside the window, a spinner that never ends.
    own.getAnimations = function (this: HTMLElement) {
      return [running(Infinity, this)];
    };
    try {
      await seed();
      render(
        <>
          <Window />
          <KnowledgeLayer />
        </>
      );
      await screen.findByRole('button', { name: 'Відеопідказка: Каталоги' });
      const before = pinY();

      // While the overlay opens, every frame reads again: the pin follows.
      titleTop = 158;
      await waitFor(() => expect(pinY()).toBe(before - (362 - 158)));
    } finally {
      delete doc.getAnimations;
    }
  });
});
