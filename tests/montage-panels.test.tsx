// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InsertPlacement } from '@video-compressor/shared';
import { recipeFoot } from '../apps/web/src/inserts/RecipePanel';
import type { PlanModel, ReadingModel, RecipeModel } from '../apps/web/src/inserts/model';
import { ExportPopover } from '../apps/web/src/studio/export/ExportPopover';
import type { ExportModel } from '../apps/web/src/studio/export/types';
import { ClipsPanel, clipMatches } from '../apps/web/src/studio/montage/ClipsPanel';
import { Inspector } from '../apps/web/src/studio/montage/Inspector';
import type { MontageContext } from '../apps/web/src/studio/montage/document';
import type { ClipFacts, MediaLibrary, MontageDoc } from '../apps/web/src/studio/montage/types';

/*
 * The editor's panels (087): what the foot of the recipe says in each state, that one gesture
 * in the inspector is one step of the history, that the clips' tab finds by words and puts the
 * selected insert's folder first, and that the export popover hands over every ticked variation.
 */

beforeEach(() => {
  localStorage.setItem('language', 'en');
});
afterEach(cleanup);

const library: MediaLibrary = {
  facts: () => null,
  url: () => null,
  tile: () => null,
  sprite: () => null,
  peaks: async () => null,
  renew: async () => undefined,
  subscribe: () => () => undefined
};

// ---------------------------------------------------------------- the foot

const recipe = (over: Record<string, unknown> = {}) =>
  ({
    setup: { voice: { id: 'v', name: 'voice.mp4' }, folders: [{ id: 'f', name: 'Inserts' }] },
    error: null,
    ...over
  }) as unknown as RecipeModel;
const reading = (over: Partial<ReadingModel> = {}) =>
  ({
    voice: 'ready',
    clips: 'ready',
    step: null,
    fraction: null,
    needsAgent: false,
    error: null,
    ...over
  }) as ReadingModel;
const plan = (over: Partial<PlanModel> = {}) =>
  ({ state: 'ready', price: 4, short: 0, error: null, slots: [{}], ...over }) as PlanModel;
const foot = (over: {
  recipe?: RecipeModel;
  reading?: ReadingModel;
  plan?: PlanModel;
  made?: boolean;
}) =>
  recipeFoot({
    recipe: over.recipe ?? recipe(),
    reading: over.reading ?? reading(),
    plan: over.plan ?? plan(),
    made: over.made ?? false
  });

describe('recipeFoot', () => {
  it('has nothing to say without a video or a folder', () => {
    expect(foot({ recipe: recipe({ setup: { voice: null, folders: [{}] } }) })).toBeNull();
    expect(foot({ recipe: recipe({ setup: { voice: { id: 'v' }, folders: [] } }) })).toBeNull();
  });

  it('asks to connect the app when listening needs it', () => {
    expect(foot({ reading: reading({ needsAgent: true, voice: 'idle' }) })?.body).toEqual({
      kind: 'agent'
    });
  });

  it('offers to go on with a reading the person stopped', () => {
    expect(foot({ reading: reading({ stopped: true, voice: 'idle' }) })?.body).toEqual({
      kind: 'stopped'
    });
  });

  it('names the step being read and how far it is', () => {
    const steps = [
      ['downloading', 'montageLoading'],
      ['listening', 'montageListening'],
      ['clips', 'montageReading']
    ] as const;
    for (const [step, key] of steps)
      expect(foot({ reading: reading({ voice: 'running', step, fraction: 0.5 }) })?.body).toEqual({
        kind: 'reading',
        step: key,
        fraction: 0.5
      });
  });

  it('shows the composing while the paid step runs', () => {
    expect(foot({ plan: plan({ state: 'running' }) })?.body).toEqual({ kind: 'composing' });
  });

  it('offers the paid step with its price, again once there is a montage', () => {
    expect(foot({})?.body).toEqual({ kind: 'compose', price: 4, short: 0, again: false });
    expect(foot({ made: true })?.body).toMatchObject({ kind: 'compose', again: true });
  });

  it('reports how many cells are missing', () => {
    expect(foot({ plan: plan({ short: 3 }) })?.body).toMatchObject({ short: 3 });
  });

  it('says there is no room once the reading is done and no slot was found', () => {
    expect(foot({ plan: plan({ state: 'waiting', slots: [] }) })?.body).toEqual({
      kind: 'no-room'
    });
  });

  it('has no foot when the montage on screen is made from this very recipe', () => {
    expect(foot({ plan: plan({ state: 'fresh' }) })).toBeNull();
  });

  it('puts the first error over the foot, and lets only the reading be tried again', () => {
    expect(foot({ plan: plan({ error: 'plan' }) })).toMatchObject({ error: 'plan', retry: false });
    expect(foot({ reading: reading({ error: 'read', clips: 'failed' }) })).toMatchObject({
      error: 'read',
      retry: true
    });
    expect(
      foot({ recipe: recipe({ error: 'recipe' }), reading: reading({ error: 'read' }) })
    ).toMatchObject({ error: 'recipe', retry: false });
    expect(foot({ plan: plan({ state: 'fresh', error: 'late' }) })).toEqual({
      body: null,
      error: 'late',
      retry: false
    });
  });
});

// ---------------------------------------------------------------- the inspector

function placement(over: Partial<InsertPlacement> = {}): InsertPlacement {
  return {
    slotIndex: 3,
    startMs: 5_000,
    endMs: 8_000,
    folder: 'f',
    kind: 'theme',
    clipKey: 'c1',
    clipOffsetMs: 0,
    loop: false,
    reused: false,
    zoom: 'combo',
    ...over
  };
}

const doc: MontageDoc = {
  placements: [placement()],
  hook: null,
  hookText: '',
  music: null,
  voiceVolume: 1,
  musicVolume: 1,
  captions: 'karaoke',
  captionLayout: { y: null, scale: 1 },
  tracks: { voiceMuted: false, insertsMuted: false, musicMuted: false, insertsHidden: false }
};

const context: MontageContext = {
  totalMs: 60_000,
  facts: key => ({
    key,
    contentId: key,
    name: `${key}.mp4`,
    folder: 'f',
    durationMs: 20_000,
    width: null,
    height: null
  }),
  clips: [],
  hooks: [],
  hookGapMs: 500
};

describe('Inspector', () => {
  it('makes one change of a length one step, through the document operation', async () => {
    const edit = vi.fn();
    render(
      <Inspector
        doc={doc}
        selection={3}
        context={context}
        library={library}
        edit={edit}
        settle={vi.fn()}
        canListenAgain={false}
        onListenAgain={vi.fn()}
        onReplace={vi.fn()}
        onReroll={vi.fn()}
      />
    );
    const field = screen.getByLabelText('Length');
    const user = userEvent.setup();
    await user.clear(field);
    await user.type(field, '4');
    await user.keyboard('{Enter}');

    expect(edit).toHaveBeenCalledTimes(1);
    const [change, live] = edit.mock.calls[0]!;
    expect(live).toBeUndefined();
    const next = (change as (doc: MontageDoc) => MontageDoc)(doc);
    expect(next.placements[0]).toMatchObject({ startMs: 5_000, endMs: 9_000 });
  });

  it('shows the captions, with their size and height, when nothing is selected', () => {
    render(
      <Inspector
        doc={doc}
        selection={null}
        context={context}
        library={library}
        edit={vi.fn()}
        settle={vi.fn()}
        canListenAgain
        onListenAgain={vi.fn()}
        onReplace={vi.fn()}
        onReroll={vi.fn()}
      />
    );
    expect(screen.getAllByRole('radio')).toHaveLength(4);
    expect(screen.getByRole('radio', { name: 'Karaoke' }).getAttribute('aria-checked')).toBe(
      'true'
    );
    expect(screen.getByLabelText('Size')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Recognize again' })).toBeTruthy();
  });

  it('hides the size and height of captions that are off', () => {
    render(
      <Inspector
        doc={{ ...doc, captions: 'none' }}
        selection={null}
        context={context}
        library={library}
        edit={vi.fn()}
        settle={vi.fn()}
        canListenAgain={false}
        onListenAgain={vi.fn()}
        onReplace={vi.fn()}
        onReroll={vi.fn()}
      />
    );
    expect(screen.queryByLabelText('Size')).toBeNull();
  });
});

// ---------------------------------------------------------------- the clips' tab

const clip = (key: string, name: string, folder: string): ClipFacts => ({
  key,
  contentId: key,
  name,
  folder,
  durationMs: 4_000,
  width: null,
  height: null
});

describe('ClipsPanel', () => {
  const clips = [
    clip('a', 'Red pills.mp4', 'Medicine'),
    clip('b', 'Blue pills.mp4', 'Medicine'),
    clip('c', 'Mountain.mp4', 'Nature / Hills'),
    clip('d', 'Pills in hand.mp4', 'Nature / Hills')
  ];
  const panel = (over: Partial<React.ComponentProps<typeof ClipsPanel>> = {}) =>
    render(
      <ClipsPanel
        clips={clips}
        used={new Set(['a'])}
        current={null}
        first={null}
        library={library}
        loading={false}
        onPick={vi.fn()}
        {...over}
      />
    );
  // The clips' tiles only: the search field has a button of its own.
  const names = () =>
    screen
      .getAllByRole('button')
      .map(button => button.getAttribute('aria-label'))
      .filter(name => name?.endsWith('.mp4'));

  it('matches every word of the search in the name or the folder, in any case', () => {
    expect(clipMatches(clips[0]!, 'PILLS med')).toBe(true);
    expect(clipMatches(clips[0]!, 'pills nature')).toBe(false);
    expect(clipMatches(clips[2]!, 'hills')).toBe(true);
  });

  it('puts the folder of the selected insert first', () => {
    panel({ first: 'Nature / Hills' });
    expect(screen.getAllByRole('heading').map(heading => heading.textContent)).toEqual([
      'Nature / Hills',
      'Medicine'
    ]);
    expect(names().slice(0, 2)).toEqual(['Mountain.mp4', 'Pills in hand.mp4']);
  });

  it('has no heading when every clip is from one folder', () => {
    panel({ clips: clips.slice(0, 2) });
    expect(screen.queryAllByRole('heading')).toHaveLength(0);
  });

  it('finds by words and says so when nothing matches', async () => {
    panel();
    const search = screen.getByRole('searchbox');
    const user = userEvent.setup();
    await user.type(search, 'pills nat');
    expect(names()).toEqual(['Pills in hand.mp4']);
    await user.clear(search);
    await user.type(search, 'zzz');
    expect(screen.getByText('No matching results')).toBeTruthy();
  });

  it('marks the clips already on the timeline and presses a clip into place', () => {
    const onPick = vi.fn();
    panel({ onPick });
    fireEvent.click(screen.getByRole('button', { name: 'Mountain.mp4' }));
    expect(onPick).toHaveBeenCalledWith('c');
    expect(screen.getByRole('button', { name: 'Red pills.mp4' }).className).toContain('is-used');
  });
});

// ---------------------------------------------------------------- the export

describe('ExportPopover', () => {
  it('starts every ticked variation, in order', async () => {
    const start = vi.fn();
    const model: ExportModel = {
      target: 'space',
      setTarget: vi.fn(),
      destination: null,
      setDestination: vi.fn(),
      start,
      running: null,
      waiting: [],
      results: []
    };
    render(
      <ExportPopover
        model={model}
        variations={2}
        current={1}
        library={library}
        disabled={false}
        onPickFolder={vi.fn()}
      />
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Export' }));
    // The variation on screen is ticked at first; ticking the other makes it two.
    await user.click(screen.getByRole('checkbox', { name: 'Variation 1', hidden: true }));
    await user.click(screen.getByRole('button', { name: 'Export 2 videos', hidden: true }));
    expect(start).toHaveBeenCalledWith([0, 1]);
  });

  it('exports just the one on screen by default', async () => {
    const start = vi.fn();
    const model = {
      target: 'local',
      setTarget: vi.fn(),
      destination: null,
      setDestination: vi.fn(),
      start,
      running: null,
      waiting: [],
      results: []
    } as ExportModel;
    render(
      <ExportPopover
        model={model}
        variations={3}
        current={2}
        library={library}
        disabled={false}
        onPickFolder={vi.fn()}
      />
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Export' }));
    const buttons = screen.getAllByRole('button', { name: 'Export', hidden: true });
    await user.click(buttons[buttons.length - 1]!);
    expect(start).toHaveBeenCalledWith([2]);
  });

  it('keeps the button as wide while it counts the percent', () => {
    const model = {
      target: 'space',
      setTarget: vi.fn(),
      destination: null,
      setDestination: vi.fn(),
      start: vi.fn(),
      running: {
        variation: 0,
        target: 'space',
        label: 'Render',
        percent: 34,
        leftSeconds: 28,
        stopping: false,
        cancel: null
      },
      waiting: [],
      results: []
    } as ExportModel;
    const { container } = render(
      <ExportPopover
        model={model}
        variations={1}
        current={0}
        library={library}
        disabled={false}
        onPickFolder={vi.fn()}
      />
    );
    expect(container.querySelector('.montage-stable-text')?.textContent).toBe('Export · 34%');
    expect(container.querySelector('.montage-stable-ghost')?.textContent).toBe('Export · 100%');
  });
});
