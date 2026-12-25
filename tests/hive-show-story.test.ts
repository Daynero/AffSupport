// @vitest-environment jsdom
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { morph } from '../apps/web/src/hive/show/opener';
import { SPACE_VIEWS } from '../apps/web/src/hive/show/SpaceShows';
import { showWords, type ShowWord } from '../apps/web/src/hive/show/show-words';
import {
  NOWHERE,
  SPACE_SHOWS,
  STORIES,
  TOOL_SHOWS,
  type Parts,
  type Places,
  type ShowId
} from '../apps/web/src/hive/show/stories';
import { TOOL_VIEWS } from '../apps/web/src/hive/show/ToolShows';

/** Four key words of the eight, laid along the track the way a browser would. */
const PLACES: Places = {
  flights: Array.from({ length: 4 }, () => [-100, -50, 0.5] as const),
  words: Array.from({ length: 8 }, (_, index) => [index / 8, (index + 1) / 8] as const),
  length: 800
};

function scene(id: ShowId, language: 'uk' | 'en' = 'uk') {
  const words = showWords[language];
  const body = document.createElement('div');
  const tool = TOOL_SHOWS.find(name => name === id);
  const view = tool
    ? createElement(TOOL_VIEWS[tool].View, { words })
    : createElement(SPACE_VIEWS[id as (typeof SPACE_SHOWS)[number]].View, { words, calm: false });
  body.innerHTML = renderToStaticMarkup(view);
  const parts: Record<string, HTMLElement[]> = {};
  for (const part of body.querySelectorAll<HTMLElement>('[data-part]'))
    (parts[part.dataset.part!] ??= []).push(part);
  const playing = new Set<HTMLElement>();
  const at = (t: number) => {
    STORIES[id].draw({
      parts: parts as Parts,
      t,
      words,
      places: STORIES[id].measure ? PLACES : NOWHERE,
      play: (holder, on) => (on ? playing.add(holder) : playing.delete(holder))
    });
    // A class taken off leaves an empty attribute behind, which is the same picture.
    return body.innerHTML.replaceAll(' class=""', '');
  };
  return { at, parts, playing };
}

const opacity = (elements: HTMLElement[]) => elements.map(element => element.style.opacity);
const text = (elements: HTMLElement[]) => elements.map(element => element.textContent);

describe.each([...TOOL_SHOWS, ...SPACE_SHOWS])('the show of %s', id => {
  it('is the same picture at the same moment, whatever came before', () => {
    const moments = [0, 0.13, 0.37, STORIES[id].rest, 0.96, 0.9999];
    const wandering = scene(id);
    for (const t of [0.5, 0.9, 0.2]) wandering.at(t);
    for (const t of moments) {
      const fresh = scene(id);
      // The order of the declarations in a style attribute follows the first write.
      fresh.at(0.5);
      expect(wandering.at(t)).toBe(fresh.at(t));
    }
  });

  it('moves, and never writes a number that is not one', () => {
    const { at } = scene(id);
    const pictures = new Set<string>();
    for (let step = 0; step <= 100; step++) {
      const picture = at(step / 100);
      expect(picture).not.toMatch(/NaN|undefined|Infinity/);
      pictures.add(picture);
    }
    expect(pictures.size).toBeGreaterThan(20);
  });
});

describe('the moments a story is told by', () => {
  it.each(['compress', 'cover', 'transcribe', 'landopt'] as const)(
    'works through the queue of %s one file after another',
    id => {
      const { at, parts } = scene(id);
      at(0);
      expect(text(parts.ready!)).toEqual(['0']);
      expect(opacity(parts.queued!)).toEqual(['1', '1', '1', '1']);
      at(0.17);
      expect(opacity(parts.working!)).toEqual(['1', '0', '0', '0']);
      at(0.9);
      expect(text(parts.ready!)).toEqual(['4']);
      expect(text(parts.percent!)).toEqual(['100 %']);
      expect(opacity(parts.done!)).toEqual(['1', '1', '1', '1']);
      at(0.9999);
      expect(opacity(parts.queued!)).toEqual(['1', '1', '1', '1']);
      expect(text(parts.ready!)).toEqual(['0']);
    }
  );

  it('types a transcript only once its sound was heard', () => {
    const { at, parts } = scene('transcribe');
    at(0.2);
    expect(text(parts.line!)).toEqual(['', '', '', '']);
    at(0.92);
    expect(text(parts.line!)).toEqual(parts.line!.map(line => line.dataset.text));
  });

  it('shows the landings on a computer, then on a phone', () => {
    const { at, parts } = scene('landview');
    at(0.5);
    expect(new Set(opacity(parts.desk!))).toEqual(new Set(['1']));
    expect(new Set(opacity(parts.phone!))).toEqual(new Set(['0']));
    at(0.8);
    expect(new Set(opacity(parts.desk!))).toEqual(new Set(['0']));
    expect(new Set(opacity(parts.phone!))).toEqual(new Set(['1']));
  });

  it('plays at most the one clip whose word is said', () => {
    const { at, parts, playing } = scene('studio');
    const played = new Set<HTMLElement>();
    for (let step = 0; step <= 500; step++) {
      at(step / 500);
      expect(playing.size).toBeLessThanOrEqual(1);
      for (const shot of playing) played.add(shot);
    }
    expect(played).toEqual(new Set(parts.shot));
    at(0);
    expect(playing.size).toBe(0);
  });

  it('picks three videos and ends a launch with a link', () => {
    const { at, parts } = scene('launches');
    at(0);
    expect(opacity(parts.link!)).toEqual(['0']);
    at(STORIES.launches.rest);
    expect(opacity(parts.ring!)).toEqual(['0', '1', '1', '0', '1']);
    expect(parts.dot!.every(dot => dot.classList.contains('is-done'))).toBe(true);
    expect(opacity(parts.link!)).toEqual(['1']);
  });

  it('starts the catalogs at nine', () => {
    const { at, parts } = scene('catalogs');
    at(0);
    expect(text(parts.clock!)).toEqual(['08:56']);
    expect(new Set(opacity(parts.product!))).toEqual(new Set(['0']));
    at(STORIES.catalogs.rest);
    expect(text(parts.clock!)).toEqual(['09:00']);
    expect(new Set(opacity(parts.product!))).toEqual(new Set(['1']));
  });

  it.each(['uk', 'en'] as const)('types the new name of the landing in %s', language => {
    const { at, parts } = scene('landings', language);
    at(0);
    expect(text(parts.typed!)).toEqual(['']);
    at(STORIES.landings.rest);
    expect(text(parts.typed!)).toEqual([showWords[language].newName]);
    expect(opacity(parts.newName!)).toEqual(['1']);
    at(0.85);
    expect(opacity(parts.layer!)).toEqual(['0', '1']);
  });

  it('brings a task to done with its result', () => {
    const { at, parts } = scene('files');
    const state = () => parts.state!.findIndex(element => element.classList.contains('is-on'));
    at(0);
    expect(state()).toBe(0);
    at(0.5);
    expect(state()).toBe(1);
    at(STORIES.files.rest);
    expect(state()).toBe(2);
    expect(opacity(parts.ok!)).toEqual(['1']);
  });
});

describe('the outline a panel opens by', () => {
  it('starts as the cell and ends as the panel, always with as many points', () => {
    const cell = morph(1000, 600, 170, 0);
    const half = morph(1000, 600, 170, 0.5);
    const panel = morph(1000, 600, 170, 1);
    expect(cell).toHaveLength(panel.length);
    expect(half).toHaveLength(panel.length);
    for (const [x, y] of cell) expect(Math.hypot(x - 500, y - 300)).toBeCloseTo(170);
    expect(Math.min(...panel.map(([x]) => x))).toBeCloseTo(0);
    expect(Math.max(...panel.map(([x]) => x))).toBeCloseTo(1000);
    expect(Math.max(...panel.map(([, y]) => y))).toBeCloseTo(600);
  });
});

describe('the words of the shows', () => {
  it('has every one in both languages', () => {
    expect(Object.keys(showWords.en)).toEqual(Object.keys(showWords.uk));
    for (const words of Object.values(showWords))
      for (const key of Object.keys(words) as ShowWord[])
        expect(words[key].trim(), key).not.toBe('');
  });
});
