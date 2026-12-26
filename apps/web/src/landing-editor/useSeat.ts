import { useCallback, useLayoutEffect, useRef } from 'react';

const TOOLS = '.landing-editor-tools';
const BUTTONS = ':is(button, input)';

/**
 * A page that opens anew takes the buttons with it, the one in use too: the same button of the
 * same picture takes the focus in the frame that has come in its place (097).
 */
export function useSeat() {
  const stages = useRef<HTMLDivElement>(null);
  const focused = useRef<{ media: string; at: number } | 'stage' | null>(null);
  /** Remembers what is in use, before the frames change places. */
  const seat = useCallback(() => {
    const button = document.activeElement?.closest(`${TOOLS} ${BUTTONS}`);
    const group = button?.closest<HTMLElement>(TOOLS);
    if (document.activeElement?.matches('.landing-editor-stage')) focused.current = 'stage';
    else
      focused.current =
        button && group?.dataset.media
          ? { media: group.dataset.media, at: [...group.querySelectorAll(BUTTONS)].indexOf(button) }
          : null;
  }, []);
  useLayoutEffect(() => {
    const was = focused.current;
    if (!was) return;
    focused.current = null;
    if (was === 'stage')
      return stages.current
        ?.querySelector<HTMLElement>('.landing-editor-stage:not([aria-hidden])')
        ?.focus({ preventScroll: true });
    const buttons = stages.current?.querySelectorAll<HTMLElement>(
      `.landing-editor-stage:not([aria-hidden]) ${TOOLS}[data-media="${was.media}"] ${BUTTONS}`
    );
    buttons?.[was.at]?.focus({ preventScroll: true });
  });
  return { stages, seat };
}
