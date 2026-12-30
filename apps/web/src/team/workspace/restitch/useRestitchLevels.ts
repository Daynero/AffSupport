/**
 * The levels of a space's re-stitch files, as its settings work with them (102): what stands, the
 * shared files one by one with their pictures, and the two things a person changes about them: what
 * goes in beside their own, and single files they want none of. Each is kept at once.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RestitchSlot } from '@video-compressor/shared';
import { analytics } from '../../../analytics/service';
import {
  chooseRestitchPool,
  readRestitchPoolFiles,
  switchRestitchFiles,
  type RestitchLevel,
  type RestitchPoolFile,
  type RestitchPoolMode,
  type RestitchPools
} from '../../../api/team-restitch-pools';
import type { SpaceMedia } from '../../../studio/montage/types';
import { ownLevel, restitchPoolsStore, useRestitchPools } from '../../restitch/restitchPools';

export interface SharedFiles {
  /** All there are; the server names a thousand. */
  total: number;
  files: RestitchPoolFile[];
}
export interface RestitchLevels {
  pools: RestitchPools;
  /** undefined while they are being read. */
  sharedFiles: (slot: RestitchSlot, level: RestitchLevel) => SharedFiles | undefined;
  tile: (file: RestitchPoolFile) => string | null;
  url: (file: RestitchPoolFile) => string | null;
  choose: (slot: RestitchSlot, mode: RestitchPoolMode) => void;
  switchFile: (file: RestitchPoolFile, off: boolean) => void;
}

const SLOTS = ['start', 'end'] as const;
const NOTHING: ReadonlyMap<string, SharedFiles> = new Map();

export function useRestitchLevels(
  teamId: string,
  onFailed: (error: unknown) => void
): { levels: RestitchLevels | null | undefined; failed: boolean } {
  const answer = useRestitchPools(teamId);
  const pools = answer.value;
  const [files, setFiles] = useState(NOTHING);
  /** What was pressed and is not answered yet: by the content of a file, and by the end. */
  const [offs, setOffs] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [modes, setModes] = useState<Partial<Record<RestitchSlot, RestitchPoolMode>>>({});
  const failedRef = useRef(onFailed);
  useEffect(() => {
    failedRef.current = onFailed;
  });

  // The files are read again when a level has other numbers, not on every word of the space.
  const wanted = pools
    ? SLOTS.flatMap(slot =>
        pools[slot].groups
          .filter(group => group.level !== ownLevel(pools) && group.images + group.videos > 0)
          .map(group => `${slot}:${group.level}:${group.images}:${group.videos}`)
      ).join()
    : '';
  useEffect(() => {
    let live = true;
    for (const key of wanted ? wanted.split(',') : []) {
      const [slot, level] = key.split(':') as [RestitchSlot, RestitchLevel];
      void readRestitchPoolFiles(teamId, level, slot).then(
        found => live && setFiles(known => new Map(known).set(`${slot}:${level}`, found)),
        error => live && failedRef.current(error)
      );
    }
    return () => {
      live = false;
    };
  }, [teamId, wanted]);

  const [media, setMedia] = useState<SpaceMedia | null>(null);
  const [drawn, setDrawn] = useState(0);
  const looks = wanted !== '';
  useEffect(() => {
    if (!looks) return;
    let live = true;
    let leave = () => {};
    // Loaded where there is a shared file to show: the space itself opens without the Studio's code.
    void import('../../../studio/media/teamLibrary').then(
      ({ createTeamMedia }) => {
        if (!live) return;
        const library = createTeamMedia(teamId);
        const stop = library.subscribe(() => setDrawn(value => value + 1));
        setMedia(library);
        leave = () => {
          stop();
          library.dispose();
          setMedia(null);
        };
      },
      () => undefined // the files keep their names and their switches, without pictures
    );
    return () => {
      live = false;
      leave();
    };
  }, [teamId, looks]);
  useEffect(() => {
    media?.remember(
      [...files.values()].flatMap(group =>
        group.files.map(file => ({
          key: file.id,
          contentId: file.contentId || null,
          name: file.name,
          folder: '',
          durationMs: file.durationMs ?? 0,
          width: file.width,
          height: file.height,
          space: file.teamId,
          ...(file.spriteSpanMs ? { spriteSpanMs: file.spriteSpanMs } : {})
        }))
      )
    );
    setDrawn(value => value + 1);
  }, [media, files]);

  // One change after another: an earlier answer must not come over a later one.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const change = useCallback(
    (make: () => Promise<RestitchPools>, settle: (done: boolean) => void) => {
      queue.current = queue.current.then(async () => {
        try {
          const next = await make();
          settle(true);
          restitchPoolsStore.accept(teamId, next);
        } catch (error) {
          settle(false);
          failedRef.current(error);
        }
      });
    },
    [teamId]
  );
  const choose = useCallback(
    (slot: RestitchSlot, mode: RestitchPoolMode) => {
      setModes(now => ({ ...now, [slot]: mode }));
      change(
        () => chooseRestitchPool(teamId, slot, mode),
        done => {
          if (done)
            analytics.track('setting_changed', {
              setting_name: 'restitch_pool_choice',
              setting_value: `${slot}_${mode}`
            });
          setModes(now => (now[slot] === mode ? { ...now, [slot]: undefined } : now));
        }
      );
    },
    [change, teamId]
  );
  const switchFile = useCallback(
    ({ content }: RestitchPoolFile, off: boolean) => {
      setOffs(now => new Map(now).set(content, off));
      change(
        () => switchRestitchFiles(teamId, [content], off),
        done => {
          if (done)
            analytics.track('setting_changed', {
              setting_name: 'restitch_pool_file',
              setting_value: off ? 'off' : 'on'
            });
          if (done)
            setFiles(
              known =>
                new Map(
                  [...known].map(([key, group]) => [
                    key,
                    {
                      ...group,
                      files: group.files.map(file =>
                        file.content === content ? { ...file, off } : file
                      )
                    }
                  ])
                )
            );
          setOffs(now => {
            if (now.get(content) !== off) return now;
            const rest = new Map(now);
            rest.delete(content);
            return rest;
          });
        }
      );
    },
    [change, teamId]
  );

  const levels = useMemo<RestitchLevels | null | undefined>(() => {
    if (!pools) return pools;
    void drawn; // a picture has come: its address is asked for again
    const withMode = (slot: RestitchSlot) => ({
      ...pools[slot],
      mode: modes[slot] ?? pools[slot].mode
    });
    return {
      pools: { ...pools, start: withMode('start'), end: withMode('end') },
      sharedFiles: (slot, level) => {
        const group = files.get(`${slot}:${level}`);
        return (
          group && {
            ...group,
            files: group.files.map(file => ({ ...file, off: offs.get(file.content) ?? file.off }))
          }
        );
      },
      tile: file => media?.tile(file.id) ?? null,
      url: file => media?.url(file.id) ?? null,
      choose,
      switchFile
    };
  }, [pools, modes, files, offs, media, drawn, choose, switchFile]);
  return { levels, failed: pools === undefined && answer.error !== null };
}
