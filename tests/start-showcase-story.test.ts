import { describe, expect, it } from 'vitest';
import {
  MOST,
  WORK,
  addExample,
  advance,
  finish,
  isBusy,
  newStory,
  overall
} from '../apps/web/src/start/showcase-story';

describe('the queue shown on the start page', () => {
  it.each(['compressor', 'stitcher', 'transcription', 'landing', 'preview'] as const)(
    'finishes the whole queue of %s in the time the story gives it',
    tool => {
      const story = newStory(tool);
      expect(overall(story)).toBe(0);
      advance(story.rows, WORK / 2);
      expect(overall(story)).toBeGreaterThan(0);
      expect(overall(story)).toBeLessThan(100);
      advance(story.rows, WORK / 2 + 0.01);
      expect(story.rows.some(isBusy)).toBe(false);
      expect(overall(story)).toBe(100);
    }
  );

  it('works on one row at a time', () => {
    const { rows } = newStory('compressor');
    for (let second = 0; second < WORK; second += 0.25) {
      advance(rows, 0.25);
      expect(rows.filter(({ phase }) => phase === 'run').length).toBeLessThanOrEqual(1);
    }
  });

  it('shows the finished work at once to a person who asked for less motion', () => {
    const story = newStory('landing');
    finish(story);
    expect(story.rows.every(({ phase }) => phase === 'done')).toBe(true);
    expect(story.shown).toBe(100);
  });

  it('adds examples under new names until the list is full', () => {
    const story = newStory('stitcher');
    while (addExample('stitcher', story)) expect(story.rows.length).toBeLessThanOrEqual(MOST);
    expect(story.rows).toHaveLength(MOST);
    expect(new Set(story.rows.map(({ name }) => name)).size).toBe(MOST);
  });
});
