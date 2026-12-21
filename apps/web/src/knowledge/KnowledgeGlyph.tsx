import './knowledge-glyph.css';

/**
 * 094 — the knowledge guide's mark, «Загнута чарунка» (marks/mark-01-folded-cell.svg): Soty's
 * honey cell, solid, its top right corner folded over like a page's, two lines of text inside.
 *
 * The one file to swap for another mark: keep the props and the class vocabulary
 * `knowledge-glyph.css` paints and moves —
 * - `kg-cell`: the body; `kg-line`: the two lines of text;
 * - `kg-fold`: the folded corner (`kg-fold-shadow` under `kg-fold-flap`), the part the «new»
 *   gesture turns about the fold's own point, given here in the view box's units.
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
      <path
        className="kg-cell"
        d="M18.08 3.4 L22.06 5.7 Q22.58 6 22.88 6.52 L28 15.38 Q28.3 15.9 28.3 16.5 L28.3 21.1 Q28.3 23.5 26.22 24.7 L18.08 29.4 Q16 30.6 13.92 29.4 L5.78 24.7 Q3.7 23.5 3.7 21.1 L3.7 11.7 Q3.7 9.3 5.78 8.1 L13.92 3.4 Q16 2.2 18.08 3.4Z"
      />
      <path className="kg-line" d="M8.6 15.4 L20 15.4 M8.6 20.4 L16 20.4" />
      <g className="kg-fold" style={{ transformOrigin: '25.44px 10.95px' }}>
        <path
          className="kg-fold-shadow"
          d="M22.88 6.52 L28 15.38 Q28.3 15.9 27.74 15.68 L22.67 13.72 Q21.46 13.25 21.66 11.97 L22.49 6.59 Q22.58 6 22.88 6.52Z"
        />
        <path
          className="kg-fold-flap"
          d="M22.88 6.52 L28 15.38 Q28.3 15.9 27.78 15.6 L23.53 13.15 Q22.58 12.6 22.58 11.5 L22.58 6.6 Q22.58 6 22.88 6.52Z"
        />
      </g>
    </svg>
  );
}
