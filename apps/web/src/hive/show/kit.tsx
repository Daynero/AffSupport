import type { CSSProperties, ReactNode } from 'react';
import { useI18n } from '../../i18n';
import type { ShowId } from './stories';
import { showWords, type ShowWords } from './show-words';

export function useShowWords(): ShowWords {
  return showWords[useI18n().language];
}

/** Custom properties as an inline style: a picture's own values, not Soty's palette. */
export const vars = (values: Record<`--${string}`, string>) => values as CSSProperties;

/** Joins the class names that are there. */
export const cx = (...names: Array<string | false | undefined>) => names.filter(Boolean).join(' ');

/** A picture the page has: `clips/` are the frames of the live clips, the rest are the wall's. */
export type PictureName = `clips/${string}` | `stills/${string}`;

/**
 * A picture that fills its box. The address waits in a custom property and becomes a background
 * only inside `.is-near`, so a section far below asks for no files.
 */
export function Picture({
  name,
  part,
  className,
  children
}: {
  name: PictureName;
  part?: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <span
      className={cx('hs-picture', className)}
      data-part={part}
      style={vars({ '--hive-picture': `url("/home/${name}.webp")` })}
    >
      {children}
    </span>
  );
}

export function Bar({ part }: { part: string }) {
  return (
    <span className="hs-bar">
      <i data-part={part} />
    </span>
  );
}

/** The three states of a piece of work, one over another; the story shows the one that is true. */
export function Badges({
  queued,
  working,
  done
}: {
  queued: string;
  working: string;
  done: string;
}) {
  return (
    <span className="hs-badges">
      <span className="hs-badge is-queued" data-part="queued">
        {queued}
      </span>
      <span className="hs-badge is-working" data-part="working">
        {working}
      </span>
      <span className="hs-badge is-done" data-part="done">
        {done}
      </span>
    </span>
  );
}

/**
 * The panel a cell of the wall opens into: the glow behind it, the cell's own picture that melts
 * away, the show, and the light rim. A reader is told what the picture shows; its inside only
 * looks like controls.
 */
export function ShowPanel({
  id,
  seed,
  alt,
  children
}: {
  id: ShowId;
  seed: PictureName;
  alt: string;
  children: ReactNode;
}) {
  return (
    <>
      <div className="hs-glow" />
      <div className="hs-panel" data-show={id} role="img" aria-label={alt}>
        <Picture name={seed} className="hs-seed" />
        <div className="hs-body" aria-hidden="true">
          {children}
        </div>
      </div>
      <svg className="hs-rim" aria-hidden="true">
        <path />
      </svg>
    </>
  );
}

/** A tool's or a section's own light, from the token layer. */
export const glowOf = (id: ShowId) => vars({ '--hive-glow': `var(--hive-glow-${id})` });
