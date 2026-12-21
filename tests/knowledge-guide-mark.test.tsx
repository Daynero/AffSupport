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

  it('stands the section\u2019s pin by the active tab, found by its ARIA state', () => {
    shell();
    const spots = findPinSpots(document, '/team/s1/launches', all);
    expect(spots).toHaveLength(1);
    expect(spots[0]).toMatchObject({
      place: 'launches',
      kind: 'section',
      side: 'above',
      dialog: null
    });
    expect(spots[0]!.anchor.getAttribute('aria-current')).toBe('page');
  });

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

describe('the section pin covers nothing (1440: title 64–209 × 109–145, tabs from y 153)', () => {
  /* Boxes as measured on the beta at 1440×800; every other element is 0×0. */
  function layout(active: 'explorer' | 'launches' | 'members') {
    document.body.innerHTML = `
      <div class="team-space-shell-chrome" data-rect="43,96,1397,193">
        <h1 class="team-space-shell-title" data-rect="64,109,209,145"><button type="button" data-rect="56,109,209,145">R2 bc тест</button></h1>
        <button type="button" aria-label="Налаштування простору" data-rect="213,110,247,144"></button>
        <button type="button" data-rect="652,111,778,143">Усе працює</button>
        <div class="team-space-tabs-frame" data-rect="64,153,1376,192">
          <nav class="team-space-tabs" data-rect="64,153,1376,192">
            <a href="/team/s1" data-rect="64,153,165,193" ${active === 'explorer' ? 'aria-current="page"' : ''}>Провідник</a>
            <a href="/team/s1/tasks" data-rect="169,153,262,193">Завдання</a>
            <a href="/team/s1/launches" data-rect="266,153,350,193" ${active === 'launches' ? 'aria-current="page"' : ''}>Запуски</a>
            <a href="/team/s1/members" data-rect="517,153,611,193" ${active === 'members' ? 'aria-current="page"' : ''}>Учасники</a>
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

  it('stands over the tab’s right edge where the title row is empty', () => {
    layout('launches');
    const [spot] = findPinSpots(document, '/team/s1/launches', all);
    expect(spot).toMatchObject({ place: 'launches', kind: 'section', side: 'above' });
    expect(spot!.y + 38).toBeLessThanOrEqual(153);
  });

  it('never over the space’s name: beside the tab if that is empty, else no pin', () => {
    layout('explorer');
    // Over Провідник is the title, beside it is Завдання: no room, no pin.
    expect(findPinSpots(document, '/team/s1', all)).toEqual([]);
    // The corner over Провідник is on the title.
    const chrome = document.querySelector('.team-space-shell-chrome')!;
    expect(isClear(chrome, { x: 151, y: 109 })).toBe(false);
    expect(isClear(chrome, { x: 300, y: 109 })).toBe(true);
  });

  it('the last tab, its corner taken, stands beside it in the empty strip', () => {
    layout('members');
    document
      .querySelector('[aria-label="Налаштування простору"]')!
      .setAttribute('data-rect', '560,105,640,150');
    const [spot] = findPinSpots(document, '/team/s1/members', all);
    expect(spot).toMatchObject({ place: 'members', side: 'end' });
    expect(spot!.x).toBeGreaterThan(611);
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
