/**
 * The montage editor's frame (087): the window the Studio becomes while a project is open.
 *
 * It is drawn into the body, not where the Studio sits, because a page above it may carry a
 * transform and a fixed layer inside a transformed parent is fixed to that parent. It stays
 * mounted while hidden: closing the editor must not throw away the players or the timeline's
 * scroll, and opening it again must not load them again.
 *
 * Focus, Tab and the page's scroll are the dialog rules every overlay of the product already
 * follows (`useDialogBehaviour`); the frame has no Escape of its own, because Escape belongs to
 * whatever is open inside it (a menu, a field being edited).
 */

import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { layerHost } from '../../lib/layerHost';
import { useDialogBehaviour } from '../../components/ui/index';

export interface MontageFrameProps {
  /** Names the window for a screen reader: the montage's name. */
  label: string;
  shown: boolean;
  bar: ReactNode;
  /** What is asked about files just let go, over the whole window: they come in anywhere. */
  question?: ReactNode;
  /** The tabs, then what the open tab holds (RecipePanel, ClipsPanel). */
  panel: ReactNode;
  stage: ReactNode;
  inspector: ReactNode;
  /**
   * The right column is there only while something is selected (a finished video: no captions
   * to list). The picture then takes the column's room, and what is selected stands over its
   * right edge, where the column would be: a selection moves nothing.
   */
  inspectorOnDemand?: boolean;
  /** Draws its own box (studio/timeline): the box carries the strip's scale and its states. */
  timeline: ReactNode;
}

export function MontageFrame({
  label,
  shown,
  bar,
  question,
  panel,
  stage,
  inspector,
  inspectorOnDemand = false,
  timeline
}: MontageFrameProps) {
  const surface = useRef<HTMLDivElement>(null);
  useDialogBehaviour({ surface, active: shown, closeOnEscape: false });
  // After the dialog rules have put focus on the first button: the window itself holds it
  // instead, so the first Tab still lands on the first button and nothing looks pressed.
  useEffect(() => {
    if (shown) surface.current?.focus({ preventScroll: true });
  }, [shown]);
  if (typeof document === 'undefined') return null;
  return createPortal(
    <div
      ref={surface}
      className="montage"
      role="dialog"
      aria-modal="true"
      aria-label={label}
      tabIndex={-1}
      hidden={!shown}
      data-inspector={inspectorOnDemand ? 'on-demand' : undefined}
    >
      {bar}
      <aside className="montage-panel">{panel}</aside>
      <main className="montage-stage">{stage}</main>
      {(!inspectorOnDemand || inspector) && (
        <aside className="montage-inspector">{inspector}</aside>
      )}
      {timeline}
      {question && <div className="montage-question">{question}</div>}
    </div>,
    layerHost()
  );
}
