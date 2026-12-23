// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentMode } from '../apps/web/src/lib/agent-mode';
import { useAgentMarkState } from '../apps/web/src/team/workspace/AgentMark';

/** The space's mark for Soty: three states, and no blink when the link comes back at once. */

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const start = (mode: AgentMode, asked = false) =>
  renderHook((at: { mode: AgentMode; asked: boolean }) => useAgentMarkState(at.mode, at.asked), {
    initialProps: { mode, asked }
  });
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe('AgentMark state', () => {
  it('says on, not installed and first check as they are', () => {
    expect(start('ready').result.current).toBe('on');
    expect(start('none').result.current).toBe('off');
    expect(start('pending').result.current).toBe('again');
  });

  it('does not show a drop shorter than two seconds', () => {
    const { result, rerender } = start('ready');
    rerender({ mode: 'lost', asked: false });
    wait(1_500);
    expect(result.current).toBe('on');
    rerender({ mode: 'ready', asked: false });
    wait(5_000);
    expect(result.current).toBe('on');
  });

  it('is reconnecting for a while, then off, and again when the person asks', () => {
    const { result, rerender } = start('ready');
    rerender({ mode: 'lost', asked: false });
    wait(2_100);
    expect(result.current).toBe('again');
    wait(10_000);
    expect(result.current).toBe('off');
    rerender({ mode: 'lost', asked: true });
    expect(result.current).toBe('again');
    rerender({ mode: 'ready', asked: false });
    expect(result.current).toBe('on');
  });
});
