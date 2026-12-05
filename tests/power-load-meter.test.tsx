// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { POWER_LIMIT_MAX, type PowerSample, type PowerState } from '../packages/shared/src/types';
import { PowerContextOverride, type PowerContextValue } from '../apps/web/src/lib/power';
import { PowerThrottle } from '../apps/web/src/components/PowerThrottle';
import { loadBands, loadHeat } from '../apps/web/src/components/PowerLoadMeter';
import { SOTY_LOAD_FRESH_MS, sotyLoadFrom } from '../apps/web/src/lib/soty-load';

/**
 * The header power button shows how much of the computer Soty itself is using — the agent
 * and everything it started — and never the whole machine's load: bands, a figure and a
 * shrunk bolt while Soty is working; the plain bolt while it is idle or no agent says.
 */

const NOW = Date.parse('2026-12-05T01:00:00.000Z');

const agent = vi.hoisted(() => ({
  value: null as null | { connection: string; capabilities: string[] }
}));

vi.mock('../apps/web/src/AgentContext', () => ({ useOptionalAgent: () => agent.value }));
vi.mock('../apps/web/src/analytics/service', () => ({
  analytics: { track: vi.fn(), setLocale: vi.fn() }
}));

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
  agent.value = { connection: 'connected', capabilities: ['event-stream'] };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const WARMING: PowerSample = {
  availability: 'warming-up',
  activity: 'idle',
  cpuCount: 8,
  sampledAt: new Date(NOW).toISOString()
};

function sotyUsing(share: number, at = NOW, graphics: number | null = null): PowerSample {
  return {
    availability: 'ok',
    systemSharePercent: share,
    graphicsSharePercent: graphics,
    activity: share > 0 ? 'active' : 'idle',
    cpuCount: 8,
    sampledAt: new Date(at).toISOString()
  };
}

function contextValue(sample: PowerSample, limitPercent = POWER_LIMIT_MAX): PowerContextValue {
  const state: PowerState = {
    limitPercent,
    mode: 'unrestricted',
    sample,
    throttlingSupported: true,
    holdingToLimit: false,
    activeChildren: 0,
    updatedAt: '2026-12-05T00:00:00.000Z'
  };
  return {
    state,
    status: 'ready',
    limitPercent,
    setLimit: vi.fn(),
    watch: vi.fn(() => () => {}),
    error: null,
    limitApplied: true,
    keepAwake: null,
    setKeepAwake: vi.fn(),
    keepAwakeFailed: false
  };
}

function renderButton(first: PowerSample, limitPercent = POWER_LIMIT_MAX) {
  let value = contextValue(first, limitPercent);
  const view = render(
    <PowerContextOverride value={value}>
      <PowerThrottle />
    </PowerContextOverride>
  );
  const button = () => screen.getByRole('button', { name: /power limit/i });
  const show = (sample: PowerSample) => {
    value = { ...value, state: { ...(value.state as PowerState), sample } };
    view.rerender(
      <PowerContextOverride value={value}>
        <PowerThrottle />
      </PowerContextOverride>
    );
  };
  return { button, show, watch: () => value.watch };
}

describe('load meter on the power button', () => {
  it('is the plain bolt while Soty is still measuring', () => {
    const { button } = renderButton(WARMING);
    expect(button().getAttribute('data-meter')).toBeNull();
    expect(button().getAttribute('title')).toMatch(/up to 100%/i);
  });

  it('is the plain bolt while Soty is idle, and the tooltip says it is Soty’s figure', () => {
    // The reported case: the computer at 59%, Soty at 1.5%. Only Soty's figure is shown.
    const { button } = renderButton(sotyUsing(1.5));
    expect(button().getAttribute('data-meter')).toBeNull();
    expect(button().getAttribute('title')).toBe(
      'Soty is using 1.5% of the processor · Power limit: 100%'
    );
  });

  it('shows Soty’s share once Soty is working', () => {
    const { button } = renderButton(sotyUsing(47.4));
    expect(button().getAttribute('data-meter')).toBe('on');
    expect(button().querySelector('.power-toggle__load')?.textContent).toBe('47%');
  });

  it('shows the busier of the two: the graphics at 76% over Soty’s 11.5% of the processor', () => {
    // Owner, 2026-12-05: «пиши тут найбільше ядро навантаження».
    const { button } = renderButton(sotyUsing(11.5, NOW, 76));
    expect(button().getAttribute('data-meter')).toBe('on');
    expect(button().querySelector('.power-toggle__load')?.textContent).toBe('76%');
    expect(button().getAttribute('title')).toBe(
      'Soty is using 11.5% of the processor · the computer’s graphics: 76% · Power limit: 100%'
    );
  });

  it('keeps the processor figure when it is the busier one', () => {
    const { button } = renderButton(sotyUsing(47.4, NOW, 20));
    expect(button().querySelector('.power-toggle__load')?.textContent).toBe('47%');
    expect(button().getAttribute('title')).toBe(
      'Soty is using 47.4% of the processor · Power limit: 100%'
    );
  });

  it('asks the local app for live samples while the header is on screen', () => {
    const { watch } = renderButton(WARMING);
    expect(watch()).toHaveBeenCalledTimes(1);
  });

  it('does not ask an older local app without the parking stream, and stays the bolt', () => {
    agent.value = { connection: 'connected', capabilities: [] };
    const { button, watch } = renderButton(sotyUsing(60));
    expect(watch()).not.toHaveBeenCalled();
    expect(button().getAttribute('data-meter')).toBeNull();
  });

  it('ignores a figure left over from an earlier measurement', () => {
    const { button } = renderButton(sotyUsing(60, NOW - SOTY_LOAD_FRESH_MS - 1));
    expect(button().getAttribute('data-meter')).toBeNull();
  });

  it('does not blink on and off at the edge of idle', () => {
    const { button, show } = renderButton(sotyUsing(6, NOW - 3));
    expect(button().getAttribute('data-meter')).toBe('on');
    show(sotyUsing(4, NOW - 2));
    expect(button().getAttribute('data-meter')).toBe('on');
    show(sotyUsing(2, NOW - 1));
    expect(button().getAttribute('data-meter')).toBeNull();
    show(sotyUsing(4, NOW));
    expect(button().getAttribute('data-meter')).toBeNull();
  });

  it('goes back to the bolt when the figure stops being available', () => {
    const { button, show } = renderButton(sotyUsing(55));
    show({ ...WARMING, availability: 'error' });
    expect(button().getAttribute('data-meter')).toBeNull();
  });

  it('never hides the figure from assistive technology behind the meter', () => {
    const { button } = renderButton(sotyUsing(47));
    expect(button().querySelector('.power-meter')?.getAttribute('aria-hidden')).toBe('true');
    expect(button().getAttribute('aria-label')).toMatch(/power limit/i);
  });
});

describe('Soty’s figure', () => {
  it('rounds for the button and keeps one decimal for the words', () => {
    expect(sotyLoadFrom(sotyUsing(12.46), NOW)).toEqual({
      percent: 12,
      graphicsPercent: null,
      sharePercent: 12.5,
      sampledAt: new Date(NOW).toISOString()
    });
  });

  it('is absent rather than zero when there is no current sample', () => {
    expect(sotyLoadFrom(WARMING, NOW)).toBeNull();
    expect(sotyLoadFrom(sotyUsing(0, NOW - SOTY_LOAD_FRESH_MS - 1), NOW)).toBeNull();
    expect(sotyLoadFrom({ ...sotyUsing(5), sampledAt: 'not a time' }, NOW)).toBeNull();
  });

  it('stays inside 0–100', () => {
    expect(sotyLoadFrom(sotyUsing(140), NOW)?.percent).toBe(100);
    expect(sotyLoadFrom(sotyUsing(-3), NOW)?.percent).toBe(0);
    expect(sotyLoadFrom(sotyUsing(3, NOW, 180), NOW)?.percent).toBe(100);
  });

  it('takes the graphics when they are busier, rounded', () => {
    expect(sotyLoadFrom(sotyUsing(11.5, NOW, 75.6), NOW)).toMatchObject({
      percent: 76,
      graphicsPercent: 76,
      sharePercent: 11.5
    });
    expect(sotyLoadFrom(sotyUsing(30, NOW, 12), NOW)?.percent).toBe(30);
  });
});

describe('bands', () => {
  it('average to the reading exactly, whatever order they are dealt in', () => {
    for (const beat of [0, 1, 2, 3, 7]) {
      const bands = loadBands(50, beat);
      const mean = bands.reduce((sum, band) => sum + band, 0) / bands.length;
      expect(mean).toBeCloseTo(0.5, 2);
    }
  });

  it('trade places from one reading to the next', () => {
    expect(loadBands(50, 0)).not.toEqual(loadBands(50, 1));
  });

  it('stay inside the button and never vanish while shown', () => {
    expect(Math.max(...loadBands(100, 0))).toBeLessThanOrEqual(1);
    expect(Math.min(...loadBands(5, 0))).toBeGreaterThan(0);
  });
});

describe('colour', () => {
  it('stays calm through ordinary work and warms toward the top', () => {
    expect(loadHeat(20)).toBe(0);
    expect(loadHeat(35)).toBe(0);
    expect(loadHeat(65)).toBeCloseTo(0.5, 2);
    expect(loadHeat(95)).toBe(1);
    expect(loadHeat(100)).toBe(1);
  });
});
