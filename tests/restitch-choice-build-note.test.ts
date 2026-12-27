import { describe, expect, it, vi } from 'vitest';
import { restitchChoiceBuildNote } from '../supabase/functions/_shared/restitch-choice-build';

describe('the word of a build that knows the choice', () => {
  it('is said once in the life of a process', async () => {
    const call = vi.fn(async () => null);
    const note = restitchChoiceBuildNote('drive-ops');
    await Promise.all([note(call), note(call)]);
    await note(call);
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith('service_note_restitch_choice_build', {
      p_function: 'drive-ops'
    });
  });

  it('is said again a minute after it was not heard, and never disturbs the request', async () => {
    let now = 1_000;
    const call = vi
      .fn<(fn: string, args: Record<string, unknown>) => Promise<unknown>>()
      .mockRejectedValueOnce(new Error('no such function'))
      .mockResolvedValueOnce({ error: { code: 'PGRST202' } })
      .mockResolvedValue({ error: null });
    const note = restitchChoiceBuildNote('space-storage', () => now);
    await expect(note(call)).resolves.toBeUndefined();
    await note(call);
    expect(call).toHaveBeenCalledTimes(1);
    now += 60_000;
    await note(call);
    now += 60_000;
    await note(call);
    now += 60_000;
    await note(call);
    expect(call).toHaveBeenCalledTimes(3);
  });
});
