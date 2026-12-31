// @vitest-environment jsdom
import React from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InsertPlacement, InsertTimingSettings } from '@video-compressor/shared';
import { RecipeFoot, RecipePanel, recipeFoot } from '../apps/web/src/inserts/RecipePanel';
import {
  ToastContextOverride,
  ToastProvider,
  type ToastContextValue
} from '../apps/web/src/components/toast';
import { INITIAL_SETUP } from '../apps/web/src/inserts/job';
import { useExportNotice } from '../apps/web/src/studio/export/useExportNotice';
import type {
  FindModel,
  PlanModel,
  ReadingModel,
  RecipeModel,
  SightsModel
} from '../apps/web/src/inserts/model';
import { ExportPopover } from '../apps/web/src/studio/export/ExportPopover';
import type { ExportModel, ExportResult } from '../apps/web/src/studio/export/types';
import { ClipsPanel, clipMatches } from '../apps/web/src/studio/montage/ClipsPanel';
import { createClipDrag } from '../apps/web/src/studio/montage/clipDrag';
import { Inspector, inspectorShows } from '../apps/web/src/studio/montage/Inspector';
import { MontageFrame } from '../apps/web/src/studio/montage/MontageFrame';
import type { MontageContext } from '../apps/web/src/studio/montage/document';
import type { ClipFacts, MediaLibrary, MontageDoc } from '../apps/web/src/studio/montage/types';
import { MontageBar } from '../apps/web/src/studio/montage/MontageBar';
import { primeCellsVisible } from '../apps/web/src/credits/access';

const motion = vi.hoisted(() => ({ leaveCopy: vi.fn(), crossfadePart: vi.fn() }));
/** What the space answers about its re-stitch: the settings themselves have tests of their own. */
const stitchPlan = vi.hoisted(() => ({ ready: 'ready' as 'ready' | 'off' }));
vi.mock('../apps/web/src/studio/stitch/StitchPlan', async () => {
  const { useEffect } = await import('react');
  return {
    StitchPlan: ({
      onReady,
      settings,
      onSettings
    }: {
      onReady(ready: string): void;
      settings: boolean;
      onSettings(open: boolean): void;
    }) => {
      useEffect(() => onReady(stitchPlan.ready), [onReady]);
      return (
        <>
          <p>{settings ? 'settings open' : 'strip'}</p>
          {settings && <button onClick={() => onSettings(false)}>close settings</button>}
        </>
      );
    }
  };
});
vi.mock('../apps/web/src/lib/auto-crossfade', async original => ({
  ...(await original<object>()),
  ...motion
}));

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
  hold: () => undefined,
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
    library: { clips: [], hooks: [], music: [], truncated: false, unreadable: 0 },
    ...over
  }) as ReadingModel;
const plan = (over: Partial<PlanModel> = {}) =>
  ({
    state: 'ready',
    problem: null,
    unmatched: null,
    price: 4,
    adding: 0,
    missing: 0,
    error: null,
    places: [],
    ...over
  }) as PlanModel;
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

// A person with a paid space, who is shown чарунки.
beforeEach(() => primeCellsVisible(true));

describe('recipeFoot', () => {
  it('says one wait in one line while the search and the reading fetch the same video', () => {
    const finding = (over: Partial<FindModel>) =>
      ({
        state: 'running',
        stage: 'downloading',
        fraction: null,
        needsAgent: false,
        ...over
      }) as FindModel;
    const fetching = reading({ voice: 'running', step: 'downloading', fraction: 0.4 });
    const at = (find: FindModel, read: ReadingModel) =>
      recipeFoot({ recipe: recipe(), reading: read, plan: plan(), made: false, finding: find })
        ?.body;
    expect(at(finding({}), fetching)).toEqual({
      kind: 'reading',
      step: 'montageLoading',
      fraction: 0.4,
      search: true
    });
    expect(at(finding({ stage: 'looking', fraction: 0.2 }), fetching)).toEqual({
      kind: 'reading',
      step: 'reinsertFinding',
      fraction: 0.2,
      search: true
    });
  });

  it('has nothing to offer while the plan waits for something to compose from', () => {
    expect(foot({ plan: plan({ state: 'waiting' }) })).toBeNull();
    expect(foot({ reading: reading({ voice: 'idle', clips: 'idle' }) })).toBeNull();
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
    expect(foot({})?.body).toEqual({
      kind: 'compose',
      price: 4,
      missing: 0,
      again: false,
      adding: 0
    });
    expect(foot({ made: true })?.body).toMatchObject({ kind: 'compose', again: true });
  });

  it('reports how many cells are missing', () => {
    expect(foot({ plan: plan({ missing: 3 }) })?.body).toMatchObject({ missing: 3 });
  });

  it('says why nothing can be made of what was read, instead of offering to pay for it', () => {
    const said = (problem: PlanModel['problem']) =>
      foot({ plan: plan({ state: 'waiting', problem }) })?.body;
    expect(said('short-clips')).toEqual({ kind: 'problem', text: 'insertsClipsShort' });
    expect(said('no-room')).toEqual({ kind: 'problem', text: 'insertsNoRoom' });
  });

  it('says that nothing matched, with the button to compose again or without it', () => {
    const none = { unmatched: 'words' as const };
    expect(foot({ plan: plan({ state: 'fresh', ...none }) })).toMatchObject({
      body: null,
      ...none
    });
    expect(foot({ made: true, plan: plan(none) })).toMatchObject({
      body: { kind: 'compose' },
      ...none
    });
    // Not while it is being found out anew.
    expect(foot({ plan: plan({ state: 'running', ...none }) })?.unmatched).toBe(null);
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
      retry: false,
      unmatched: null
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

/** The recognised words and the clock the inspector's list of caption lines reads. */
const spoken = [
  { text: 'hello', startMs: 0, endMs: 300 },
  { text: 'world', startMs: 400, endMs: 700 },
  { text: 'second', startMs: 3000, endMs: 3400 },
  { text: 'line', startMs: 3500, endMs: 3900 }
];
function clockAt(ms: number) {
  const seek = vi.fn();
  const pause = vi.fn();
  return {
    seek,
    pause,
    clock: {
      now: () => ms,
      playing: () => false,
      subscribe: () => () => undefined,
      seek,
      play: vi.fn(),
      pause
    }
  };
}
function captionProps(over: Record<string, unknown> = {}) {
  return {
    words: spoken,
    clock: clockAt(0).clock,
    captionFocus: null,
    onCaptionText: vi.fn(),
    onRemove: vi.fn(),
    ...over
  };
}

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
        onListenAgain={null}
        onReplace={vi.fn()}
        onReroll={vi.fn()}
        {...captionProps()}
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
        onListenAgain={vi.fn()}
        onReplace={vi.fn()}
        onReroll={vi.fn()}
        {...captionProps()}
      />
    );
    expect(screen.getAllByRole('radio')).toHaveLength(4);
    expect((screen.getByRole('radio', { name: 'Karaoke' }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByLabelText('Size')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Recognize again' })).toBeTruthy();
  });

  it('offers no captions to choose when they are burned into the video', () => {
    render(
      <Inspector
        doc={doc}
        selection={null}
        context={context}
        library={library}
        edit={vi.fn()}
        settle={vi.fn()}
        onListenAgain={vi.fn()}
        onReplace={vi.fn()}
        onReroll={vi.fn()}
        finished
        {...captionProps()}
      />
    );
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(screen.queryByLabelText('Size')).toBeNull();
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
        onListenAgain={null}
        onReplace={vi.fn()}
        onReroll={vi.fn()}
        {...captionProps()}
      />
    );
    expect(screen.queryByLabelText('Size')).toBeNull();
  });
});

describe('the right column', () => {
  it('has something to show: the selected item, or the captions of a video that has its own', () => {
    expect(inspectorShows(doc, null, false)).toBe(true);
    expect(inspectorShows(doc, null, true)).toBe(false);
    expect(inspectorShows(doc, 3, true)).toBe(true);
    // A selection the document no longer has falls back to the captions, as the column does.
    expect(inspectorShows(doc, 99, true)).toBe(false);
    expect(inspectorShows(doc, 99, false)).toBe(true);
  });

  const frame = (inspector: React.ReactNode, inspectorOnDemand?: boolean) =>
    render(
      <MontageFrame
        label="Montage"
        shown
        bar={null}
        panel="panel"
        stage="stage"
        inspector={inspector}
        {...(inspectorOnDemand === undefined ? {} : { inspectorOnDemand })}
        timeline={null}
      />
    );

  it('is always there in the usual layout, even before it has anything', () => {
    frame(null);
    const window = screen.getByRole('dialog', { name: 'Montage' });
    expect(window.querySelector('.montage-inspector')).toBeTruthy();
    expect(window.hasAttribute('data-inspector')).toBe(false);
  });

  it('is not there with nothing to show when it comes on demand, and is when something is selected', () => {
    const { rerender } = frame(null, true);
    const window = screen.getByRole('dialog', { name: 'Montage' });
    expect(window.getAttribute('data-inspector')).toBe('on-demand');
    expect(window.querySelector('.montage-inspector')).toBeNull();
    rerender(
      <MontageFrame
        label="Montage"
        shown
        bar={null}
        panel="panel"
        stage="stage"
        inspector={<p>insert</p>}
        inspectorOnDemand
        timeline={null}
      />
    );
    expect(window.querySelector('.montage-inspector')?.textContent).toBe('insert');
  });
});

describe('the list of caption lines', () => {
  const show = (over: Record<string, unknown> = {}, docOver: Partial<MontageDoc> = {}) =>
    render(
      <Inspector
        doc={{ ...doc, ...docOver }}
        selection={null}
        context={context}
        library={library}
        edit={vi.fn()}
        settle={vi.fn()}
        onListenAgain={null}
        onReplace={vi.fn()}
        onReroll={vi.fn()}
        {...captionProps(over)}
      />
    );

  it('lists every recognised line with its time', () => {
    show();
    expect(screen.getByText('hello world')).toBeTruthy();
    expect(screen.getByText('second line')).toBeTruthy();
    expect(screen.getByText('0:03.0')).toBeTruthy();
  });

  it('goes to a line on a click and writes over it on the second one', async () => {
    const { seek, pause, clock } = clockAt(0);
    const onCaptionText = vi.fn();
    show({ clock, onCaptionText });
    const user = userEvent.setup();
    await user.click(screen.getByText('second line'));
    expect(seek).toHaveBeenCalledWith(3000);
    expect(screen.queryByRole('textbox')).toBeNull();

    await user.click(screen.getByText('second line'));
    expect(pause).toHaveBeenCalled();
    const field = screen.getByRole('textbox', { name: 'Text' });
    await user.clear(field);
    await user.type(field, 'Second lines');
    await user.keyboard('{Enter}');
    expect(onCaptionText).toHaveBeenCalledTimes(1);
    expect(onCaptionText).toHaveBeenCalledWith(3000, 3900, 'Second lines');
  });

  it('keeps nothing on Escape, and nothing when the text did not change', async () => {
    const onCaptionText = vi.fn();
    show({ onCaptionText });
    const user = userEvent.setup();
    await user.dblClick(screen.getByText('hello world'));
    await user.keyboard('{Control>}a{/Control}x{Escape}');
    expect(onCaptionText).not.toHaveBeenCalled();
    await user.dblClick(screen.getByText('hello world'));
    await user.keyboard('{Enter}');
    expect(onCaptionText).not.toHaveBeenCalled();
  });

  it('goes on to the next line after Enter', async () => {
    const onCaptionText = vi.fn();
    show({ onCaptionText });
    const user = userEvent.setup();
    await user.dblClick(screen.getByText('hello world'));
    await user.keyboard('{Enter}');
    expect((screen.getByRole('textbox', { name: 'Text' }) as HTMLTextAreaElement).value).toBe(
      'second line'
    );
  });

  it("shows the person's line, and gives the recognised one back", async () => {
    const onCaptionText = vi.fn();
    show({ onCaptionText }, { captionFixes: [{ startMs: 3000, endMs: 3900, text: 'Segundo' }] });
    expect(screen.getByText('Segundo')).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Restore' }));
    expect(onCaptionText).toHaveBeenCalledWith(3000, 3900, null);
  });

  it('has no list when the captions are off', () => {
    show({}, { captions: 'none' });
    expect(screen.queryByText('hello world')).toBeNull();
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
        drag={createClipDrag()}
        onPick={vi.fn()}
        onFiles={vi.fn()}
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

  it('says on a clip too short for an insert from how long one is taken', () => {
    panel({
      clips: [
        { ...clips[0]!, durationMs: 2_900 },
        { ...clips[1]!, durationMs: 3_000 }
      ]
    });
    const short = screen.getByRole('button', { name: 'Red pills.mp4, from 3 s' });
    expect(short.className).toContain('is-short');
    expect(within(short).getByText('from 3 s')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Blue pills.mp4' }).className).not.toContain(
      'is-short'
    );
  });

  it('puts a clip into another theme from the menu of its tile', () => {
    const move = vi.fn();
    const themes = [
      { id: 't1', name: 'Capsules', family: 'Medicine' },
      { id: 't2', name: 'Sea', family: 'Sea' }
    ];
    panel({ themes: key => (key === 'a' ? { themes, theme: 't1', move } : null) });
    // A clip of a folder without themes has no menu.
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Mountain.mp4' }));
    expect(screen.queryByText('Sea')).toBeNull();
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Red pills.mp4' }));
    expect(screen.getByText('Medicine / Capsules')).toBeTruthy();
    fireEvent.click(screen.getByText('Sea'));
    expect(move).toHaveBeenCalledWith('t2');
  });
});

// ---------------------------------------------------------------- the export

const renderExport = (ui: React.ReactElement) => render(<ToastProvider>{ui}</ToastProvider>);

const inLine = (variation: number) => ({ key: `w${variation}`, variation, stitching: false });

const exportModel = (over: Partial<ExportModel> = {}): ExportModel => ({
  target: 'space',
  setTarget: vi.fn(),
  destination: null,
  setDestination: vi.fn(),
  folder: null,
  chooseFolder: vi.fn(),
  start: vi.fn(),
  running: null,
  waiting: [],
  drop: vi.fn(),
  stitching: { on: false, ask: { duration: null }, setOn: vi.fn(), setAsk: vi.fn() },
  stitch: vi.fn(),
  results: [],
  ...over
});

describe('ExportPopover', () => {
  it('starts every ticked variation, in order', async () => {
    const start = vi.fn();
    const model = exportModel({ start });
    renderExport(
      <ExportPopover
        teamId="space"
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

  it('closes when the montage is left, and is not open on return', async () => {
    const view = (shown: boolean) => (
      <ExportPopover
        model={exportModel({})}
        variations={1}
        current={0}
        teamId="space"
        library={library}
        disabled={false}
        onPickFolder={vi.fn()}
        shown={shown}
      />
    );
    const { rerender } = renderExport(view(true));
    const button = () => screen.getAllByRole('button', { name: 'Export', hidden: true })[0]!;
    await userEvent.setup().click(button());
    expect(button().getAttribute('aria-expanded')).toBe('true');
    rerender(<ToastProvider>{view(false)}</ToastProvider>);
    expect(button().getAttribute('aria-expanded')).toBe('false');
    rerender(<ToastProvider>{view(true)}</ToastProvider>);
    expect(button().getAttribute('aria-expanded')).toBe('false');
  });

  it('exports just the one on screen by default', async () => {
    const start = vi.fn();
    const model = exportModel({ target: 'local', start });
    renderExport(
      <ExportPopover
        teamId="space"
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
    const model = exportModel({
      running: {
        variation: 0,
        target: 'space',
        label: 'Render',
        percent: 34,
        leftSeconds: 28,
        stopping: false,
        cancel: null
      }
    });
    // The montage has nothing to export any more, and what is being made is still led to.
    const { container } = renderExport(
      <ExportPopover
        teamId="space"
        model={model}
        variations={1}
        current={0}
        library={library}
        disabled
        onPickFolder={vi.fn()}
      />
    );
    expect(container.querySelector('.montage-stable-text')?.textContent).toBe('Export · 34%');
    expect(container.querySelector('button')!.disabled).toBe(false);
    expect(container.querySelector('.montage-stable-ghost')?.textContent).toBe('Export · 100%');
  });

  it('names the folder of this computer, and each waiting video has its own way out', async () => {
    const [drop, chooseFolder, show] = [vi.fn(), vi.fn(), vi.fn()];
    const popover = (over: Partial<ExportModel>) => (
      <ExportPopover
        teamId="space"
        model={exportModel({ target: 'local', drop, chooseFolder, ...over })}
        variations={3}
        current={0}
        library={library}
        disabled={false}
        onPickFolder={vi.fn()}
      />
    );
    const { unmount } = renderExport(popover({}));
    const user = userEvent.setup();
    const open = () => user.click(screen.getByRole('button', { name: 'Export' }));
    await open();
    // Nobody chose one: the app's own, by the name a person finds it under.
    await user.click(screen.getByRole('button', { name: 'Downloads/Soty', hidden: true }));
    expect(chooseFolder).toHaveBeenCalledTimes(1);
    unmount();
    const done: ExportResult = {
      ...{ id: 'a', variation: 0, target: 'local', state: 'done', text: 'a.mp4', at: 1 },
      ...{ materialId: null, href: null, show, from: null, stitch: null }
    };
    renderExport(
      popover({ folder: '/Users/ada/Ролики', waiting: [inLine(1), inLine(2)], results: [done] })
    );
    await user.click(screen.getByRole('button', { name: /^Export/ }));
    expect(screen.getByRole('button', { name: 'Ролики', hidden: true })).toBeTruthy();
    const out = screen.getAllByRole('button', { name: 'Cancel', hidden: true });
    expect(out).toHaveLength(2);
    await user.click(out[1]!);
    expect(drop).toHaveBeenCalledWith('w2');
    await user.click(screen.getByRole('button', { name: 'Show in folder', hidden: true }));
    expect(show).toHaveBeenCalledTimes(1);
  });
});

describe('ExportPopover with stitching', () => {
  const stitching = (on: boolean, setOn = vi.fn()) => ({
    on,
    setOn,
    ask: { duration: null },
    setAsk: vi.fn()
  });
  const show = (over: Partial<ExportModel>, stitchAgent: React.ReactNode = null) =>
    renderExport(
      <ExportPopover
        teamId="space"
        model={exportModel(over)}
        variations={1}
        current={0}
        library={library}
        disabled={false}
        stitchAgent={stitchAgent}
        onPickFolder={vi.fn()}
      />
    );
  const open = () => userEvent.click(screen.getByRole('button', { name: /^Export/ }));

  it('is switched in the window', async () => {
    const setOn = vi.fn();
    show({ stitching: stitching(false, setOn) });
    await open();
    await userEvent.click(screen.getByRole('switch', { name: 'Stitching', hidden: true }));
    expect(setOn).toHaveBeenCalledWith(true);
    expect(screen.queryByText('strip')).toBeNull();
  });

  it('asks for a newer app only where that app is the one to stitch', async () => {
    const cases = [
      ['local', true, true],
      ['local', false, false],
      ['space', true, false]
    ] as const;
    for (const [target, on, asked] of cases) {
      const { unmount } = show({ target, stitching: stitching(on) }, <p>old app</p>);
      await open();
      expect(Boolean(screen.queryByText('old app'))).toBe(asked);
      // The button in the window; the one that opens it is there always.
      expect(screen.getAllByRole('button', { name: 'Export', hidden: true })).toHaveLength(
        asked ? 1 : 2
      );
      unmount();
    }
  });

  it('leads to the settings when the space has none, and exports nothing', async () => {
    stitchPlan.ready = 'off';
    const start = vi.fn();
    show({ start, stitching: stitching(true) });
    await open();
    await userEvent.click(
      await screen.findByRole('button', { name: 'Set up stitching', hidden: true })
    );
    expect(await screen.findByText('settings open')).toBeTruthy();
    expect(start).not.toHaveBeenCalled();
    // It lies above every dialog, so it steps aside for the settings and comes back after them.
    const shell = () => document.querySelector('.montage-export')!.classList.contains('is-aside');
    expect(shell()).toBe(true);
    // A press beside them is not a press beside this window: it is still there, and still aside.
    fireEvent.mouseDown(document.body);
    expect(shell()).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'close settings', hidden: true }));
    expect(shell()).toBe(false);
    expect(screen.getByText('strip')).toBeTruthy();
    stitchPlan.ready = 'ready';
  });

  it('offers to stitch a clean video, and to repeat a stitch that failed', async () => {
    const [stitch, again] = [vi.fn(), vi.fn()];
    const base = { variation: 0, target: 'space', at: 1, href: null, show: null } as const;
    show({
      results: [
        { ...base, id: 'a', state: 'done', text: 'a.mp4', materialId: 'm1', from: null, stitch },
        {
          ...base,
          ...{ id: 'b', state: 'failed', text: 'No', materialId: null, from: 'm2', stitch: again }
        }
      ] as ExportResult[]
    });
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Stitch', hidden: true }));
    expect(stitch).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Repeat', hidden: true }));
    expect(again).toHaveBeenCalledTimes(1);
  });
});

describe('ExportPopover when the montage is not made yet', () => {
  const model = exportModel();
  const button = (quiet: boolean) => {
    cleanup();
    renderExport(
      <ExportPopover
        teamId="space"
        model={model}
        variations={1}
        current={0}
        library={library}
        disabled={false}
        quiet={quiet}
        onPickFolder={vi.fn()}
      />
    );
    return screen.getByRole('button', { name: 'Export' });
  };

  it('is a quiet button while another button is the one to press, and the main one otherwise', () => {
    expect(button(true).className).toContain('ui-button--soft');
    expect(button(true).className).not.toContain('ui-color-primary');
    expect(button(false).className).toContain('ui-button--solid');
    expect(button(false).className).toContain('ui-color-primary');
  });

  it('puts the app’s note where the export button stands when a video cannot be made here', async () => {
    renderExport(
      <ExportPopover
        teamId="space"
        model={model}
        variations={1}
        current={0}
        library={library}
        disabled={false}
        agent={<p>Install the app</p>}
        onPickFolder={vi.fn()}
      />
    );
    await userEvent.setup().click(screen.getByRole('button', { name: 'Export' }));
    expect(screen.getByText('Install the app')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Export', hidden: true })).toHaveLength(1);
  });
});

// ---------------------------------------------------------------- the news of a finished export

describe('useExportNotice', () => {
  const result = (id: string, state: ExportResult['state'], over: Partial<ExportResult> = {}) =>
    ({
      id,
      variation: 0,
      target: 'space',
      state,
      text: state === 'failed' ? 'The disk is full' : `${id}.mp4`,
      at: 1,
      materialId: null,
      href: null,
      ...over
    }) as ExportResult;
  const quietModel = (over: Partial<ExportModel> = {}): ExportModel =>
    ({ running: null, waiting: [], results: [], ...over }) as ExportModel;
  const run = { variation: 0 } as ExportModel['running'];

  function watch(initial: ExportModel, looking = false) {
    const push = vi.fn(() => 1);
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <ToastContextOverride value={{ push } as unknown as ToastContextValue}>
        {children}
      </ToastContextOverride>
    );
    const view = renderHook(
      (props: { model: ExportModel; looking: boolean }) =>
        useExportNotice(props.model, props.looking),
      { wrapper, initialProps: { model: initial, looking } }
    );
    return { push, ...view };
  }

  it('says once that a video is ready, with a way to its folder', () => {
    const { push, rerender } = watch(quietModel({ running: run }));
    rerender({
      model: quietModel({ results: [result('a', 'done', { href: '/team/1/folder' })] }),
      looking: false
    });
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith(
      expect.objectContaining({
        tone: 'success',
        text: 'The video is ready',
        action: expect.objectContaining({ label: 'Show in folder' })
      })
    );
  });

  it('tells a whole queue as one piece of news, when its last video ends', () => {
    const { push, rerender } = watch(quietModel({ running: run, waiting: [inLine(1)] }));
    // The first one ended and the second is running: nothing yet.
    rerender({
      model: quietModel({ running: run, results: [result('a', 'done')] }),
      looking: false
    });
    expect(push).not.toHaveBeenCalled();
    rerender({
      model: quietModel({ results: [result('b', 'done'), result('a', 'done')] }),
      looking: false
    });
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith(expect.objectContaining({ text: '2 videos are ready' }));
  });

  it('counts a video and its stitched one as one video', () => {
    const { push, rerender } = watch(quietModel({ running: run }));
    rerender({
      model: quietModel({
        results: [
          result('s', 'done', { materialId: 's1', from: 'm1' }),
          result('a', 'done', { materialId: 'm1' })
        ]
      }),
      looking: false
    });
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith(expect.objectContaining({ text: 'The video is ready' }));
  });

  it('says nothing while the export window is open: the person is looking at it', () => {
    const { push, rerender } = watch(quietModel({ running: run }), true);
    rerender({ model: quietModel({ results: [result('a', 'done')] }), looking: true });
    expect(push).not.toHaveBeenCalled();
    // Closing the window afterwards does not bring the old news back.
    rerender({ model: quietModel({ results: [result('a', 'done')] }), looking: false });
    expect(push).not.toHaveBeenCalled();
  });

  it('says nothing for a canceled video, and nothing for results the project opened with', () => {
    const { push, rerender } = watch(quietModel({ results: [result('old', 'done')] }));
    expect(push).not.toHaveBeenCalled();
    rerender({
      model: quietModel({ results: [result('c', 'canceled'), result('old', 'done')] }),
      looking: false
    });
    expect(push).not.toHaveBeenCalled();
  });

  it('says why a video failed, in the words the export gave', () => {
    const { push, rerender } = watch(quietModel({ running: run }));
    rerender({ model: quietModel({ results: [result('f', 'failed')] }), looking: false });
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith({ tone: 'error', text: 'The disk is full' });
  });

  it('uses a sentence of its own when the failure came with no words', () => {
    const { push, rerender } = watch(quietModel({ running: run }));
    rerender({
      model: quietModel({ results: [result('u', 'failed', { text: '' })] }),
      looking: false
    });
    expect(push).toHaveBeenCalledWith({ tone: 'error', text: 'Export failed' });
  });

  it('does not tell the same result twice when the screen is drawn again', () => {
    const { push, rerender } = watch(quietModel({ running: run }));
    const done = quietModel({ results: [result('a', 'done')] });
    rerender({ model: done, looking: false });
    rerender({ model: { ...done }, looking: false });
    act(() => undefined);
    expect(push).toHaveBeenCalledTimes(1);
  });
});

const NO_SIGHTS: SightsModel = {
  waiting: 0,
  today: 0,
  unsorted: false,
  begun: false,
  price: 0,
  missing: 0,
  rest: null,
  auto: null,
  turnsOn: false,
  autoPrice: 0,
  progress: null,
  error: null,
  look: () => undefined,
  stop: () => undefined,
  setAuto: () => undefined,
  move: () => undefined
};

// ---------------------------------------------------------------- the recipe

describe('RecipePanel', () => {
  const model = (over: Record<string, unknown> = {}) => {
    const change = vi.fn();
    return {
      change,
      recipe: {
        setup: {
          ...INITIAL_SETUP,
          voice: { id: 'v', name: 'voice.mp4' },
          folders: [
            {
              id: 'f',
              name: 'Inserts',
              capped: false,
              groups: [{ id: 'f', path: ['Inserts'], clips: 7, description: '', off: false }]
            }
          ],
          ...over
        },
        change,
        found: {},
        tooMany: null,
        error: null,
        removeFolder: vi.fn(),
        setGroup: vi.fn(),
        setAllGroups: vi.fn(),
        addFolder: vi.fn()
      } as unknown as RecipeModel
    };
  };
  const panelOf = (
    recipeModel: RecipeModel,
    over: Partial<React.ComponentProps<typeof RecipePanel>> = {}
  ) => (
    <RecipePanel
      recipe={recipeModel}
      reading={reading()}
      plan={plan()}
      made={false}
      agent={<p>Install the app</p>}
      library={library}
      sights={NO_SIGHTS}
      onPick={vi.fn()}
      assisted
      laid={1}
      onLay={null}
      wished={{ shares: [], apart: false, undone: '' }}
      onInserts={vi.fn()}
      onWished={vi.fn()}
      {...over}
    />
  );
  const panel = (...input: Parameters<typeof panelOf>) => render(panelOf(...input));

  it('shows nothing that leads only to the AI to a person known to have no bought space', () => {
    primeCellsVisible(false);
    const onLay = vi.fn();
    const clip = { key: 'a', folder: 'Inserts' } as ClipFacts;
    const finding = {
      state: 'ready',
      stage: null,
      count: 0,
      price: 3,
      missing: 0,
      fraction: null,
      needsAgent: false,
      captionsUnsure: false,
      error: null,
      run: vi.fn(),
      confirm: vi.fn(),
      cancel: vi.fn()
    } as FindModel;
    const library = { clips: [clip], hooks: [], music: [], truncated: false, unreadable: 0 };
    const { container } = panel(model().recipe, {
      mode: 'reinsert',
      finding,
      reading: reading({ library }),
      assisted: false,
      onLay
    });
    expect(screen.queryByRole('textbox')).toBeNull();
    for (const word of ['Variations', 'Rhythm']) expect(screen.queryByText(word)).toBeNull();
    for (const name of [/^Find inserts/u, /^Description/u, /^Match to the words/u, /^Compose/u])
      expect(screen.queryByRole('button', { name })).toBeNull();
    // No section stands empty where the search was.
    for (const section of container.querySelectorAll('.montage-section'))
      expect(section.childElementCount).toBeGreaterThan(0);
    expect(screen.getByText('Motion')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Place clips' }));
    expect(onLay).toHaveBeenCalledTimes(1);
  });

  it('offers to sort the clips with the price, then counts them, and can be stopped', () => {
    primeCellsVisible(true);
    const look = vi.fn();
    const stop = vi.fn();
    const sights = { ...NO_SIGHTS, waiting: 82, today: 82, price: 28, turnsOn: true, look, stop };
    const { unmount } = panel(model().recipe, { sights });
    expect(screen.getByText(/^After this, new clips .* up to 9 a day/u)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Sort clips into themes · 28/u }));
    expect(look).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/^Clips left/u)).toBeNull();
    unmount();
    panel(model().recipe, {
      sights: { ...sights, begun: true, progress: { done: 18, total: 82, sorting: false } }
    });
    expect(screen.getByText('AI is looking at clips: 18 of 82')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Sort clips/u })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('prices the automatic look with the right word after «up to»', () => {
    primeCellsVisible(true);
    panel(model().recipe, { sights: { ...NO_SIGHTS, begun: true, auto: true, autoPrice: 3 } });
    expect(screen.getByRole('switch', { name: /up to 3 credits a day/u })).toBeTruthy();
  });

  it('says how many clips are left when the work stopped before the end', () => {
    primeCellsVisible(true);
    panel(model().recipe, {
      sights: { ...NO_SIGHTS, begun: true, waiting: 40, today: 40, price: 14 }
    });
    expect(screen.getByText('Clips left to look at: 40')).toBeTruthy();
  });

  it('says nothing of the themes to a person without a bought space', () => {
    primeCellsVisible(false);
    const { container } = panel(model().recipe, {
      sights: { ...NO_SIGHTS, begun: true, waiting: 40, price: 14, error: 'No' }
    });
    expect(container.querySelector('.montage-sights')).toBeNull();
    expect(screen.queryByText(/themes|Clips left/u)).toBeNull();
  });

  it('still leads to the variations that were made once the space is no longer bought', () => {
    primeCellsVisible(false);
    const { recipe, change } = model({ variations: 1 });
    panel(recipe, { laid: 3 });
    fireEvent.click(screen.getByRole('button', { name: 'More variations' }));
    expect(change).toHaveBeenCalledWith({ variations: 2 });
    cleanup();
    // No more than there are: the next one would have to be composed.
    panel(model({ variations: 3 }).recipe, { laid: 3 });
    const more = screen.getByRole('button', { name: 'More variations' }) as HTMLButtonElement;
    expect(more.disabled).toBe(true);
  });

  it('names the video with its length cut to whole seconds, and offers to replace it', () => {
    const onPick = vi.fn();
    const facts = { key: 'v', durationMs: 83_900 } as ClipFacts;
    panel(model().recipe, {
      onPick,
      library: { ...library, facts: key => (key === 'v' ? facts : null) }
    });
    const source = screen.getByRole('button', { name: 'Replace the video: voice.mp4' });
    expect(source.textContent).toContain('1:23');
    fireEvent.click(source);
    expect(onPick).toHaveBeenCalledWith('video');
  });

  it('asks for a video when there is none, without a length', () => {
    const onPick = vi.fn();
    panel(model({ voice: null }).recipe, { onPick });
    fireEvent.click(screen.getByRole('button', { name: 'Choose a video' }));
    expect(onPick).toHaveBeenCalledWith('video');
  });

  it('keeps the wish and the memory of earlier jobs in the recipe as the person types', async () => {
    const { recipe, change } = model();
    panel(recipe);
    const user = userEvent.setup();
    await user.type(screen.getByRole('textbox', { name: /show more/iu }), 'a');
    expect(change).toHaveBeenLastCalledWith({ wish: 'a' });
    // What is set once stands behind one row, which says what is on.
    const more = screen.getByRole('button', { name: /^More: .*No repeats/u });
    expect(screen.queryByText('Repeats')).toBeNull();
    await user.click(more);
    await user.click(screen.getByRole('button', { name: 'Repeats: Avoid' }));
    await user.click(await screen.findByText('Take clips from earlier jobs too'));
    expect(change).toHaveBeenLastCalledWith({ rememberAcrossJobs: false });
    window.localStorage.clear();
  });

  it('asks for no rhythm that would blink: the fields stay inside what can be seen', async () => {
    const timing = { mode: 'fixed' as const, everySeconds: 6, leadInSeconds: 3 };
    const { recipe, change } = model({ timing });
    panel(recipe);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^Rhythm/u }));
    await user.click(screen.getByRole('radio', { name: 'No pauses' }));
    expect(change).toHaveBeenLastCalledWith({ timing: { ...timing, mode: 'full' } });
    const ask = async (field: string, keys: string) => {
      await user.clear(screen.getByLabelText(field));
      await user.type(screen.getByLabelText(field), `${keys}{Enter}`);
      return change.mock.lastCall?.[0].timing;
    };
    expect(await ask('New insert every, to', '1')).toEqual({
      ...timing,
      everySeconds: 4,
      untilSeconds: 6
    });
    expect(await ask('First insert after', '2')).toEqual(timing);
    expect(await ask('First insert after', '0')).toEqual({ ...timing, leadInSeconds: 0 });
  });

  it('takes a range from two fields, in order whichever is typed first', async () => {
    const Live = () => {
      const [timing, setTiming] = React.useState<InsertTimingSettings>({
        mode: 'fixed',
        everySeconds: 6,
        leadInSeconds: 3
      });
      const { recipe } = model({ timing });
      const change: RecipeModel['change'] = next => next.timing && setTiming(next.timing);
      return panelOf({ ...recipe, change });
    };
    render(<Live />);
    const user = userEvent.setup();
    const row = () => screen.getByRole('button', { name: /^Rhythm/u }).textContent;
    const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
    const type = async (name: string, keys: string) => {
      await user.clear(field(name));
      await user.type(field(name), keys);
      await user.tab();
    };
    const from = 'New insert every, from';
    const to = 'New insert every, to';
    expect(row()).toBe('Every 6 s');
    await user.click(screen.getByRole('button', { name: /^Rhythm/u }));
    expect([field(from).value, field(to).value]).toEqual(['6', '6']);
    await type(from, '3');
    expect(row()).toBe('Every 3–6 s');
    await type(from, '9');
    expect([field(from).value, field(to).value]).toEqual(['6', '9']);
    expect(row()).toBe('Every 6–9 s');
    await type(to, '6');
    expect(row()).toBe('Every 6 s');

    await user.click(screen.getByRole('radio', { name: 'Auto' }));
    expect(row()).toBe('Auto, from 3 s');
    expect(screen.queryByLabelText(from)).toBeNull();
    expect(field('First insert after').value).toBe('3');
    await type('At most once every', '8');
    expect(row()).toBe('Auto, from 8 s');
    await user.click(screen.getByRole('radio', { name: 'With pauses' }));
    expect(row()).toBe('Every 6 s');
  });

  it('puts the foot under the scroll: the compose button with its price, and the app’s note', () => {
    const onRun = vi.fn();
    panel(model().recipe, { plan: plan({ run: onRun } as Partial<PlanModel>) });
    fireEvent.click(screen.getByRole('button', { name: /^Compose/u }));
    expect(onRun).toHaveBeenCalledTimes(1);
    cleanup();
    panel(model().recipe, { reading: reading({ needsAgent: true, voice: 'idle' }) });
    expect(screen.getByText('Install the app')).toBeTruthy();
  });
});

describe('RecipeFoot', () => {
  const draw = (over: Parameters<typeof foot>[0], agent: React.ReactNode = null) =>
    render(
      <RecipeFoot
        agent={agent}
        recipe={over.recipe ?? recipe()}
        reading={over.reading ?? reading()}
        plan={over.plan ?? plan()}
        made={over.made ?? false}
      />
    );

  it('draws nothing when there is nothing to compose', () => {
    const { container } = draw({ plan: plan({ state: 'fresh' }) });
    expect(container.firstChild).toBeNull();
  });

  it('turns the button into «compose again» once there is a montage, and keeps it off while short', () => {
    draw({ made: true, plan: plan({ missing: 2 }) });
    const button = screen.getByRole('button', { name: /^Compose again/u }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText('Short by · 2')).toBeTruthy();
  });

  it('names the variations a press adds, and what they cost', () => {
    draw({ made: true, plan: plan({ adding: 1, price: 1 }) });
    expect(screen.getByRole('button', { name: /^Add a variation · 1/u })).toBeTruthy();
    cleanup();
    draw({ made: true, plan: plan({ adding: 3, price: 3 }) });
    expect(screen.getByRole('button', { name: /^Add 3 variations · 3/u })).toBeTruthy();
  });

  it('offers no AI to a person known to have no bought space', () => {
    primeCellsVisible(false);
    const { container } = draw({});
    expect(container.firstChild).toBeNull();
    cleanup();
    // What keeps the montage from being composed is not said to a person who lays it by hand.
    expect(draw({ plan: plan({ problem: 'no-room' }) }).container.firstChild).toBeNull();
    cleanup();
    // One composed before has a rhythm still, and is told why it is empty.
    draw({ plan: plan({ state: 'fresh', unmatched: 'words' }) });
    expect(screen.getByText(/names nothing the folders have/u)).toBeTruthy();
    cleanup();
    draw({ plan: plan({ state: 'fresh', unmatched: 'wish' }) });
    expect(screen.getByText(/The wish leaves no clips to show/u)).toBeTruthy();
    cleanup();
    // Not known yet: the step is there, without a price.
    primeCellsVisible(null);
    draw({});
    expect(screen.getByRole('button', { name: 'Compose' })).toBeTruthy();
  });

  it('dissolves a new price in place, and leaves a copy when nothing is left to say', () => {
    const at = (over: Partial<PlanModel>) => (
      <RecipeFoot
        agent={null}
        recipe={recipe()}
        reading={reading()}
        plan={plan(over)}
        made={false}
      />
    );
    motion.leaveCopy.mockClear();
    motion.crossfadePart.mockClear();
    const { container, rerender } = render(at({ price: 4 }));
    const box = container.firstChild;
    rerender(at({ price: 4 }));
    expect(motion.crossfadePart).not.toHaveBeenCalled();
    rerender(at({ price: 5 }));
    expect(motion.crossfadePart.mock.calls.map(([node]) => node)).toEqual([box]);
    expect(motion.leaveCopy).not.toHaveBeenCalled();
    rerender(at({ state: 'fresh' }));
    expect(motion.leaveCopy.mock.calls).toEqual([[box, 'is-leaving']]);
    expect(container.firstChild).toBeNull();
  });

  it('lets the reading be tried again from its error, and stopped while it runs', () => {
    const retry = vi.fn();
    const cancel = vi.fn();
    draw({ reading: reading({ error: 'No clips', clips: 'failed', retry, cancel } as never) });
    fireEvent.click(screen.getByRole('button', { name: 'Repeat' }));
    expect(retry).toHaveBeenCalledTimes(1);
    cleanup();
    draw({ reading: reading({ voice: 'running', step: 'clips', fraction: 0.4, cancel } as never) });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});

describe('MontageBar', () => {
  it('leaves a copy of the variation that goes, and of them all when one is left', () => {
    const at = (variations: number) => (
      <MontageBar
        name="Montage"
        onRename={vi.fn()}
        onBack={vi.fn()}
        variations={variations}
        index={0}
        onVariation={vi.fn()}
        unsaved={false}
        onSave={vi.fn()}
        exportSlot={null}
      />
    );
    motion.leaveCopy.mockClear();
    const { container, rerender } = render(at(3));
    const tabs = container.querySelector('.montage-bar-tabs')!;
    const last = tabs.querySelector('.ui-segmented')!.lastElementChild;
    rerender(at(2));
    expect(motion.leaveCopy.mock.calls).toEqual([[last, 'is-leaving']]);
    expect(container.querySelector('.montage-bar-tabs')).toBe(tabs);
    rerender(at(1));
    expect(motion.leaveCopy).toHaveBeenLastCalledWith(tabs, 'is-leaving');
    // Words give way to numbers: the row changes whole, not letter by letter.
    rerender(at(4));
    const words = container.querySelector('.montage-bar-tabs');
    rerender(at(5));
    expect(motion.leaveCopy).toHaveBeenLastCalledWith(words, 'is-leaving');
  });
});
