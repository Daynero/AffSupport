import { useId, type CSSProperties } from 'react';

/**
 * The «Обідок» hexagon (Finder widget): the mark the menu-bar icon, the Finder menu and the activity
 * widget all draw work with. A rounded hexagon rim, a honey arc round it for progress, a
 * glyph inside for the kind of work, and a red dot in the corner when something failed.
 *
 * Ported from the approved drawing (fleur/finder-transcribe/icons/src/v2p.js,
 * `renderVector`) as SVG rather than canvas, so it scales, takes its colours from the token
 * layer through CSS, and lets the arc grow on a transition between two readings. The
 * geometry is the original's, in its 18-unit space; only the paint moved to
 * `styles/hex-glyph.css`.
 *
 * Not a lucide icon on purpose: this is the product's own mark for its own work, drawn the
 * same in every place it appears, and lucide has nothing that carries progress.
 */

export type HexGlyphName = 'transcription' | 'compress' | 'conversion' | 'catalog' | 'idle';

/**
 * How loud the glyph is.
 * - `active`: work in flight — ink glyph, honey arc.
 * - `done`: finished — muted glyph, a quiet full rim.
 * - `quiet`: waiting or failed — muted glyph on the faint rim, no arc.
 */
export type HexGlyphTone = 'active' | 'done' | 'quiet';

export interface HexGlyphProps {
  glyph: HexGlyphName;
  tone?: HexGlyphTone;
  /** 0…100. The arc starts at the top corner and runs clockwise; omitted, there is no arc. */
  progress?: number | null;
  /** The red dot: this piece of work failed. */
  alert?: boolean;
  /** Pale, for work that will not run (cancelled). */
  faded?: boolean;
  /** The accessible name; without it the glyph is decoration. */
  label?: string;
  className?: string;
}

/* ---- Geometry, in the original's 18-unit space ---------------------------- */
const CX = 9;
const CY = 9;
const R = 7.05;
const CORNER = 1.35;
/** The glyph's 16-unit box, centred on the hexagon and scaled into it. */
const GLYPH_SPACE = 'translate(9 9) scale(0.83) translate(-8 -8)';
/** The error dot and the gap cut round it. */
const DOT = { x: 14.9, y: 3.45, r: 2.45, gap: 1.05 };
/** The shortest arc drawn, so 1 % still reads as started. */
const MIN_ARC = 2.5;

type Point = [number, number];
const fmt = (value: number) => Number(value.toFixed(3));
const at = ([x, y]: Point) => `${fmt(x)} ${fmt(y)}`;
const lerp = (a: Point, b: Point, u: number): Point => [
  a[0] + (b[0] - a[0]) * u,
  a[1] + (b[1] - a[1]) * u
];

/**
 * The rounded hexagon, pointy top, as one closed path that starts at the top corner's
 * midpoint and runs clockwise — so a dash of length p out of a path length of 100 is p %
 * of the rim, measured from 12 o'clock. Each corner is the quadratic the original sampled;
 * the top one is split in half so the path can start in its middle.
 */
function hexagonPath(): string {
  const vertices: Point[] = [];
  for (let i = 0; i < 6; i++) {
    const angle = -Math.PI / 2 + (i * Math.PI) / 3;
    vertices.push([CX + R * Math.cos(angle), CY + R * Math.sin(angle)]);
  }
  // Tangent distance for a 120° corner.
  const reach = CORNER / Math.tan(Math.PI / 3);
  const corners = vertices.map((p, i) => {
    const prev = vertices[(i + 5) % 6]!;
    const next = vertices[(i + 1) % 6]!;
    const side = Math.hypot(next[0] - p[0], next[1] - p[1]);
    return { a: lerp(p, prev, reach / side), p, b: lerp(p, next, reach / side) };
  });
  const top = corners[0]!;
  const firstHalf = lerp(top.a, top.p, 0.5);
  const secondHalf = lerp(top.p, top.b, 0.5);
  const middle = lerp(firstHalf, secondHalf, 0.5);
  let d = `M${at(middle)} Q${at(secondHalf)} ${at(top.b)}`;
  for (const corner of corners.slice(1)) d += ` L${at(corner.a)} Q${at(corner.p)} ${at(corner.b)}`;
  d += ` L${at(top.a)} Q${at(firstHalf)} ${at(middle)} Z`;
  return d;
}

/*
 * Worked out on first draw, not at import: the inventory's index re-exports this component,
 * and a computation at module level is code no bundler may drop, so every site page that
 * imports any component would carry it.
 */
let hexagon: string | undefined;
const hexagonD = () => (hexagon ??= hexagonPath());

/** The glyphs, in the 16-unit box. Stroked unless marked filled. */
function GlyphShape({ glyph }: { glyph: HexGlyphName }) {
  switch (glyph) {
    case 'transcription':
      // ≡ : lines of text, the last one short.
      return (
        <path
          className="hex-glyph-stroke"
          strokeWidth={1.7}
          d="M5.4 5.3H10.6M5.4 8H10.6M5.4 10.7H8.2"
        />
      );
    case 'conversion':
      // ⇄ : the format changes.
      return (
        <path
          className="hex-glyph-stroke"
          strokeWidth={1.45}
          d="M4.9 5.9H11M9 3.9L11 5.9L9 7.9M11.1 10.1H5M7 8.1L5 10.1L7 12.1"
        />
      );
    case 'compress':
      // ▶|◀ : two wedges pressing towards the middle.
      return (
        <>
          <path
            className="hex-glyph-fill"
            strokeWidth={0.8}
            d="M4 5.1L6.6 8L4 10.9Z M12 5.1L9.4 8L12 10.9Z"
          />
          <path className="hex-glyph-stroke" strokeWidth={1.25} d="M8 4.6V11.4" />
        </>
      );
    case 'catalog':
      return (
        <g className="hex-glyph-solid">
          {[
            [4.9, 4.9],
            [8.7, 4.9],
            [8.7, 8.7],
            [4.9, 8.7]
          ].map(([x, y]) => (
            <rect key={`${x}-${y}`} x={x} y={y} width={2.4} height={2.4} rx={0.55} />
          ))}
        </g>
      );
    case 'idle':
      // The S of Soty: the mark at rest.
      return (
        <path
          className="hex-glyph-stroke"
          strokeWidth={2}
          d="M10.55 5H6.6A1.5 1.5 0 0 0 5.1 6.5A1.5 1.5 0 0 0 6.6 8H9.4A1.5 1.5 0 0 1 10.9 9.5A1.5 1.5 0 0 1 9.4 11H5.45"
        />
      );
  }
}

export function HexGlyph({
  glyph,
  tone = 'active',
  progress = null,
  alert = false,
  faded = false,
  label,
  className
}: HexGlyphProps) {
  const maskId = `hex-glyph-${useId().replace(/[^A-Za-z0-9_-]/gu, '')}`;
  const showArc = progress !== null && tone !== 'quiet';
  const arc = showArc
    ? Math.min(100, Math.max(MIN_ARC, Number.isFinite(progress) ? progress : 0))
    : 0;
  // The idle mark draws its rim in full ink: nothing is in flight, the rim is the mark.
  const solidRim = glyph === 'idle';
  const classes = [
    'hex-glyph',
    `is-${tone}`,
    faded ? 'is-faded' : '',
    alert ? 'has-alert' : '',
    className ?? ''
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <svg
      className={classes}
      viewBox="0 0 18 18"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
    >
      {alert && (
        <defs>
          <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="18" height="18">
            <rect width="18" height="18" fill="white" />
            <circle cx={DOT.x} cy={DOT.y} r={DOT.r + DOT.gap} fill="black" />
          </mask>
        </defs>
      )}
      <g mask={alert ? `url(#${maskId})` : undefined}>
        <path
          className={solidRim ? 'hex-glyph-rim is-solid' : 'hex-glyph-rim'}
          d={hexagonD()}
          strokeWidth={1.4}
        />
        {showArc && (
          <path
            className="hex-glyph-arc"
            d={hexagonD()}
            pathLength={100}
            strokeWidth={1.9}
            style={{ '--hex-arc': arc } as CSSProperties}
          />
        )}
        <g transform={GLYPH_SPACE}>
          <GlyphShape glyph={glyph} />
        </g>
      </g>
      {alert && <circle className="hex-glyph-dot" cx={DOT.x} cy={DOT.y} r={DOT.r} />}
    </svg>
  );
}
