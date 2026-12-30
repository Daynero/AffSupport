import { useCallback, useRef, useState } from 'react';
import { trackMaterialAction } from '../materials/materialActionAnalytics';
import { rememberVideoChoice, type UploadVideoChoice } from './uploadVideoChoice';

/**
 * The one question videos from the computer wait on, wherever in the space they are let go: the
 * folder, a montage of the Studio. The screen draws `question` with `UploadVideoQuestion`.
 */
export interface UploadVideoQuestion {
  /** Which drop is asking; a new one is a new question, not the old one changed. */
  id: number;
  /** The space asking: its last answer stands first. */
  teamId: string;
  videos: number;
  /**
   * `null` is Esc: the whole drop is called off, nothing goes up. `only`: there was nothing else
   * to answer (Soty is not there to cut), which says nothing of what the person wants next time.
   */
  settle: (choice: UploadVideoChoice | null, only?: boolean) => void;
}

/**
 * Asks every time (owner, 2026-12-30). No videos, or a person who may not process files here:
 * "original" is the only answer there can be, and no question.
 */
export function useUploadVideoQuestion(teamId: string, mayProcess: boolean) {
  const [question, setQuestion] = useState<UploadVideoQuestion | null>(null);
  /* A second drop while the first is still being asked about waits its turn, like the name
     collisions do: one question on screen, each answer for its own drop. */
  const turn = useRef<Promise<unknown>>(Promise.resolve());
  const count = useRef(0);
  const ask = useCallback(
    (videos: number): Promise<UploadVideoChoice | null> => {
      if (videos === 0 || !mayProcess) return Promise.resolve('original');
      const asked = turn.current.then(
        () =>
          new Promise<UploadVideoChoice | null>(resolve => {
            setQuestion({
              id: ++count.current,
              teamId,
              videos,
              settle: (choice, only) => {
                setQuestion(null);
                if (choice && !only) rememberVideoChoice(teamId, choice);
                if (choice)
                  trackMaterialAction({
                    action: choice === 'trim' ? 'upload_trim' : 'upload_original',
                    surface: 'inline',
                    count: videos,
                    teamId
                  });
                resolve(choice);
              }
            });
          })
      );
      turn.current = asked;
      return asked;
    },
    [mayProcess, teamId]
  );
  return { question, ask };
}
