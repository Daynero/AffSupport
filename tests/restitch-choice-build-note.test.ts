import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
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

  it('is said by every function that hands out such a video', () => {
    const root = 'supabase/functions';
    const files = (file: string, seen = new Set<string>()): Set<string> => {
      if (seen.has(file)) return seen;
      seen.add(file);
      for (const [, path] of readFileSync(file, 'utf8').matchAll(/from\s+'(\.[^']+\.ts)'/gu))
        files(normalize(join(dirname(file), path!)), seen);
      return seen;
    };
    // Called, not only defined: catalog-updater bundles the module for another of its functions.
    const hands =
      /(?<!function )\b(?:claimRestitchJob|claimSpaceUpdaterSpareJob|claimSpaceRecoveryJob)\(/u;
    const say = readdirSync(root, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && !entry.name.startsWith('_'))
      .map(entry => entry.name)
      .filter(name => existsSync(join(root, name, 'index.ts')))
      .filter(name =>
        [...files(join(root, name, 'index.ts'))].some(file =>
          hands.test(readFileSync(file, 'utf8'))
        )
      );
    expect(say.sort()).toEqual(['drive-ops', 'space-storage', 'team-recovery']);
    for (const name of say) {
      const index = readFileSync(join(root, name, 'index.ts'), 'utf8');
      expect(index).toContain(`restitchChoiceBuildNote('${name}')`);
      expect(index).toContain('void noteBuild(');
    }
  });
});
