import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { uiClasses } from './types';

export interface ShareBarProps {
  /** Everything here is in one unit; `scale` is the whole width. */
  scale: number;
  used: number;
  /** An even part of the whole: what goes beyond it is marked. */
  share?: number;
  /** What does not fit yet and would come after `used`. */
  waiting?: number;
  /** Where it stops. */
  limit?: number | null;
  /** Beside the end of the bar. */
  note?: ReactNode;
  tone?: 'plain' | 'over' | 'stopped' | 'quiet';
  size?: 'sm' | 'md' | 'lg';
  /** The limit being moved, on the bar itself. */
  editing?: {
    value: number;
    text: string;
    /** `moving`: still under the finger. Called once more when it is let go of. */
    onChange: (value: number, moving: boolean) => void;
    'aria-label': string;
  } | null;
  className?: string;
}

/**
 * How much of something one person takes, against an even part of it. Every edge moves by a
 * transform: nothing is laid out while the bars run to their new values.
 */
export function ShareBar({
  scale,
  used,
  share,
  waiting = 0,
  limit = null,
  note,
  tone = 'plain',
  size = 'md',
  editing = null,
  className
}: ShareBarProps) {
  // Let go of anywhere on the page: a slider does not hear it outside itself.
  const letGo = useRef<(() => void) | null>(null);
  const latest = useRef(editing);
  latest.current = editing;
  useEffect(() => () => letGo.current?.(), []);
  const press = () => {
    letGo.current?.();
    const off = () => {
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      letGo.current = null;
    };
    const up = () => {
      off();
      if (latest.current) latest.current.onChange(latest.current.value, false);
    };
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    letGo.current = off;
  };
  const at = (value: number) =>
    ({
      '--share-at': `${scale > 0 ? Math.max(0, Math.min(100, (value / scale) * 100)) : 0}%`
    }) as CSSProperties;
  const inside = share === undefined ? used : Math.min(used, share);
  return (
    <span
      className={uiClasses('share-bar', {
        className: `ui-share-bar-${size} ui-share-bar-tone-${tone}${className ? ` ${className}` : ''}`,
        states: { editing: editing !== null }
      })}
    >
      <span className="ui-share-bar-body">
        {share !== undefined && <i className="ui-share-bar-share" style={at(share)} />}
        {share !== undefined && (
          <i
            className={`ui-share-bar-waiting${waiting > 0 ? ' is-on' : ''}`}
            style={at(used + waiting)}
          />
        )}
        {share !== undefined && <i className="ui-share-bar-over" style={at(used)} />}
        <i className={`ui-share-bar-used${used > inside ? ' is-cut' : ''}`} style={at(inside)} />
      </span>
      {share !== undefined && (
        <span
          className={`ui-share-bar-carrier ui-share-bar-note${note && !editing ? ' is-on' : ''}`}
          style={at(Math.max(used, share) + waiting)}
        >
          <b>{note}</b>
        </span>
      )}
      {limit !== null && (
        <span
          className={`ui-share-bar-carrier ui-share-bar-limit${editing ? '' : ' is-on'}`}
          style={at(limit)}
        >
          <i />
        </span>
      )}
      {editing && (
        <>
          <span className="ui-share-bar-carrier ui-share-bar-grip" style={at(editing.value)}>
            <i>
              <span>{editing.text}</span>
            </i>
          </span>
          <input
            type="range"
            min={Math.min(10, scale)}
            max={scale}
            step={10}
            value={editing.value}
            aria-label={editing['aria-label']}
            aria-valuetext={editing.text}
            onPointerDown={press}
            onChange={event => editing.onChange(event.target.valueAsNumber, letGo.current !== null)}
          />
        </>
      )}
    </span>
  );
}
