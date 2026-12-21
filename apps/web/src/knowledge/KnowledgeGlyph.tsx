import { useId } from 'react';
import './knowledge-glyph.css';

/**
 * 094 — the knowledge guide's mark, «Бурштинова бджола» (marks/mark-08-amber-bee.svg): a bee
 * seen from above, built of three amber crystals — head and thorax are honeycomb cubes, the
 * abdomen a prism cut by two V-shaped slots — with two glass wings.
 *
 * The one file to swap for another mark (marks/mark-NN-*.svg): keep the props and the class
 * vocabulary `guide-mark.css` paints and moves —
 * - `kg-face-light` / `kg-face-mid` / `kg-face-dark`: the three faces (--honey-300/500/800);
 * - `kg-feeler`: a --honey-800 stroke; `kg-glass` / `kg-glass-soft`: currentColor, translucent;
 * - `kg-flap-l` / `kg-flap-r`: the parts the «new» gesture turns, about the origin given here
 *   in the view box's units.
 *
 * The product's own mark, so not a lucide icon (the exception docs/DESIGN.md makes for
 * `HexGlyph`). No colour is written here; the sheet names the tokens.
 */
export function KnowledgeGlyph({
  size,
  state = 'new',
  className
}: {
  /** 16 in lists and heads, ~28 in the pin. */
  size: number;
  state?: 'new' | 'seen';
  className?: string;
}) {
  const id = useId().replace(/[^A-Za-z0-9_-]/gu, '');
  const clip = (part: string) => `url(#kg-${part}-${id})`;
  return (
    <svg
      className={['kg-glyph', `is-${state}`, className].filter(Boolean).join(' ')}
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <clipPath id={`kg-head-${id}`}>
          <path d="M15.31 5.2 Q16 4.8 16.69 5.2 L17.47 5.65 Q18.17 6.05 18.17 6.85 L18.17 7.75 Q18.17 8.55 17.47 8.95 L16.69 9.4 Q16 9.8 15.31 9.4 L14.53 8.95 Q13.83 8.55 13.83 7.75 L13.83 6.85 Q13.83 6.05 14.53 5.65Z" />
        </clipPath>
        <clipPath id={`kg-thorax-${id}`}>
          <path d="M15.22 10.35 Q16 9.9 16.78 10.35 L18.17 11.15 Q18.94 11.6 18.94 12.5 L18.94 14.1 Q18.94 15 18.17 15.45 L16.78 16.25 Q16 16.7 15.22 16.25 L13.83 15.45 Q13.06 15 13.06 14.1 L13.06 12.5 Q13.06 11.6 13.83 11.15Z" />
        </clipPath>
        <clipPath id={`kg-abdomen-${id}`}>
          <path d="M15.03 18.02 Q16 17.5 16.97 18.02 L20.83 20.08 Q21.8 20.6 21.66 21.69 L21.34 24.31 Q21.2 25.4 20.41 26.16 L16.79 29.64 Q16 30.4 15.21 29.64 L11.59 26.16 Q10.8 25.4 10.66 24.31 L10.34 21.69 Q10.2 20.6 11.17 20.08Z" />
        </clipPath>
        <clipPath id={`kg-slabs-${id}`}>
          <path d="M0 0 L16 0 L32 0 L32 18.2 L16 23.85 L0 18.2Z M0 19.3 L16 24.95 L32 19.3 L32 20.9 L16 26.55 L0 20.9Z M0 22 L16 27.65 L32 22 L32 32 L16 32 L0 32Z" />
        </clipPath>
      </defs>
      <g className="kg-flap-l" style={{ transformOrigin: '14.4px 12.6px' }}>
        <path className="kg-glass" d="M14.4 12.6 L8.4 5.2 L4.2 8.2Z" />
        <path className="kg-glass-soft" d="M14.4 12.6 L4.2 8.2 L7.4 12.8Z" />
      </g>
      <g className="kg-flap-r" style={{ transformOrigin: '17.6px 12.6px' }}>
        <path className="kg-glass" d="M17.6 12.6 L23.6 5.2 L27.8 8.2Z" />
        <path className="kg-glass-soft" d="M17.6 12.6 L27.8 8.2 L24.6 12.8Z" />
      </g>
      <path className="kg-feeler" d="M15.1 5.6 L13.3 2.9 M16.9 5.6 L18.7 2.9" />
      <g clipPath={clip('head')}>
        <path className="kg-face-light" d="M16 4.8 L18.17 6.05 L16 7.3 L13.83 6.05Z" />
        <path className="kg-face-mid" d="M13.83 6.05 L16 7.3 L16 9.8 L13.83 8.55Z" />
        <path className="kg-face-dark" d="M16 7.3 L18.17 6.05 L18.17 8.55 L16 9.8Z" />
      </g>
      <g clipPath={clip('thorax')}>
        <path className="kg-face-light" d="M16 9.9 L18.94 11.6 L16 13.3 L13.06 11.6Z" />
        <path className="kg-face-mid" d="M13.06 11.6 L16 13.3 L16 16.7 L13.06 15Z" />
        <path className="kg-face-dark" d="M16 13.3 L18.94 11.6 L18.94 15 L16 16.7Z" />
      </g>
      <g clipPath={clip('slabs')}>
        <g clipPath={clip('abdomen')}>
          <path className="kg-face-light" d="M16 17.5 L21.8 20.6 L16 22.4 L10.2 20.6Z" />
          <path className="kg-face-mid" d="M10.2 20.6 L16 22.4 L16 30.4 L10.8 25.4Z" />
          <path className="kg-face-dark" d="M16 22.4 L21.8 20.6 L21.2 25.4 L16 30.4Z" />
        </g>
      </g>
    </svg>
  );
}
