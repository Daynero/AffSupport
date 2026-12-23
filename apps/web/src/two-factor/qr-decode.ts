/**
 * Reads one QR code out of a picture (the 2FA line on the home page).
 *
 * Written here rather than installed, for the reason `totp.ts` is: what passes
 * through is the key to somebody's account. The browser's own `BarcodeDetector`
 * is not an answer — Firefox, Safari and Chrome on Windows do not have it.
 *
 * Built for what people actually have: a screenshot, or a photo of a screen
 * taken at a slight angle. It is reached only through `import()`, so nobody
 * downloads it before they give Soty a picture. No DOM and no network here.
 */

export interface QrPixels {
  /** RGBA, four bytes a pixel. */
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

interface Point {
  x: number;
  y: number;
}

interface Finder extends Point {
  /** Modules are this many pixels wide, as this pattern saw it. */
  size: number;
  seen: number;
}

/** One bit a pixel: 1 is dark. */
interface Bitmap {
  bits: Uint8Array;
  width: number;
  height: number;
}

/** The text in the picture's QR code, or `null` when none can be read. */
export function decodeQr(pixels: QrPixels): string | null {
  const luminance = toLuminance(pixels);
  for (const bitmap of [
    adaptiveBitmap(luminance, pixels.width, pixels.height),
    globalBitmap(luminance, pixels.width, pixels.height)
  ]) {
    // A dark theme prints the code light on dark; the same bits, inverted.
    for (const inverted of [false, true]) {
      if (inverted) for (let at = 0; at < bitmap.bits.length; at += 1) bitmap.bits[at]! ^= 1;
      const text = readBitmap(bitmap);
      if (text !== null) return text;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Pixels to bits
// ---------------------------------------------------------------------------

function toLuminance({ data, width, height }: QrPixels): Uint8Array {
  const out = new Uint8Array(width * height);
  for (let at = 0, from = 0; at < out.length; at += 1, from += 4) {
    const grey = (data[from]! * 77 + data[from + 1]! * 151 + data[from + 2]! * 28) >> 8;
    const alpha = data[from + 3]!;
    // A transparent PNG is seen on white, which is how it is shown everywhere.
    out[at] = alpha === 255 ? grey : 255 - ((255 - grey) * alpha) / 255;
  }
  return out;
}

function globalBitmap(luminance: Uint8Array, width: number, height: number): Bitmap {
  let low = 255;
  let high = 0;
  for (const value of luminance) {
    if (value < low) low = value;
    if (value > high) high = value;
  }
  const threshold = (low + high) / 2;
  const bits = new Uint8Array(luminance.length);
  for (let at = 0; at < bits.length; at += 1) bits[at] = luminance[at]! < threshold ? 1 : 0;
  return { bits, width, height };
}

/** Each pixel against the mean of its surroundings, so a shadow is not read as ink. */
function adaptiveBitmap(luminance: Uint8Array, width: number, height: number): Bitmap {
  const stride = width + 1;
  const sums = new Float64Array(stride * (height + 1));
  for (let y = 0; y < height; y += 1) {
    let row = 0;
    for (let x = 0; x < width; x += 1) {
      row += luminance[y * width + x]!;
      sums[(y + 1) * stride + x + 1] = sums[y * stride + x + 1]! + row;
    }
  }
  const reach = Math.max(12, Math.round(Math.max(width, height) / 16));
  const bits = new Uint8Array(luminance.length);
  for (let y = 0; y < height; y += 1) {
    const top = Math.max(0, y - reach);
    const bottom = Math.min(height, y + reach + 1);
    for (let x = 0; x < width; x += 1) {
      const left = Math.max(0, x - reach);
      const right = Math.min(width, x + reach + 1);
      const sum =
        sums[bottom * stride + right]! -
        sums[top * stride + right]! -
        sums[bottom * stride + left]! +
        sums[top * stride + left]!;
      const mean = sum / ((bottom - top) * (right - left));
      // A flat area is paper: only something clearly darker than its surroundings is ink.
      bits[y * width + x] = luminance[y * width + x]! < mean - 8 ? 1 : 0;
    }
  }
  // Inside a dark block larger than the window the mean is dark too; a truly
  // black pixel is ink whatever surrounds it.
  for (let at = 0; at < bits.length; at += 1) if (luminance[at]! < 40) bits[at] = 1;
  return { bits, width, height };
}

// ---------------------------------------------------------------------------
// Finding the three corners
// ---------------------------------------------------------------------------

function readBitmap(bitmap: Bitmap): string | null {
  const finders = findFinders(bitmap);
  for (const corners of cornerTriples(finders)) {
    const text = readCorners(bitmap, corners);
    if (text !== null) return text;
  }
  return null;
}

/** Whether five runs are 1:1:3:1:1, and how wide one module of them is. */
function finderModule(runs: readonly number[]): number {
  const total = runs[0]! + runs[1]! + runs[2]! + runs[3]! + runs[4]!;
  if (total < 7) return 0;
  const unit = total / 7;
  const slack = Math.max(unit / 2, 0.75);
  const fits =
    Math.abs(runs[0]! - unit) <= slack &&
    Math.abs(runs[1]! - unit) <= slack &&
    Math.abs(runs[2]! - 3 * unit) <= 3 * slack &&
    Math.abs(runs[3]! - unit) <= slack &&
    Math.abs(runs[4]! - unit) <= slack;
  return fits ? unit : 0;
}

/** Walks the pattern through `x, y` along one axis; its centre on that axis, and module size. */
function crossCheck(
  { bits, width, height }: Bitmap,
  x: number,
  y: number,
  vertical: boolean
): { centre: number; unit: number } | null {
  const length = vertical ? height : width;
  const start = vertical ? y : x;
  const dark = (at: number) => bits[vertical ? at * width + x : y * width + at] === 1;
  if (!dark(start)) return null;
  const runs = [0, 0, 0, 0, 0];
  let from = start;
  while (from >= 0 && dark(from)) from -= 1;
  let to = start;
  while (to < length && dark(to)) to += 1;
  runs[2] = to - from - 1;
  let left = from;
  while (left >= 0 && !dark(left)) left -= 1;
  runs[1] = from - left;
  let edge = left;
  while (edge >= 0 && dark(edge)) edge -= 1;
  runs[0] = left - edge;
  let right = to;
  while (right < length && !dark(right)) right += 1;
  runs[3] = right - to;
  edge = right;
  while (edge < length && dark(edge)) edge += 1;
  runs[4] = edge - right;
  const unit = finderModule(runs);
  return unit === 0 ? null : { centre: (from + to) / 2, unit };
}

function findFinders(bitmap: Bitmap): Finder[] {
  const { bits, width, height } = bitmap;
  const found: Finder[] = [];
  const consider = (row: number, centre: number) => {
    const down = crossCheck(bitmap, Math.round(centre), row, true);
    if (!down) return;
    const across = crossCheck(bitmap, Math.round(centre), Math.round(down.centre), false);
    if (!across || Math.max(across.unit, down.unit) > 1.6 * Math.min(across.unit, down.unit))
      return;
    const size = (across.unit + down.unit) / 2;
    const known = found.find(
      other => Math.hypot(other.x - across.centre, other.y - down.centre) < 3 * other.size
    );
    if (known) {
      known.x = (known.x * known.seen + across.centre) / (known.seen + 1);
      known.y = (known.y * known.seen + down.centre) / (known.seen + 1);
      known.size = (known.size * known.seen + size) / (known.seen + 1);
      known.seen += 1;
    } else found.push({ x: across.centre, y: down.centre, size, seen: 1 });
  };

  for (let y = 0; y < height; y += 1) {
    const runs = [0, 0, 0, 0, 0];
    let ink = false;
    for (let x = 0; x <= width; x += 1) {
      const dark = x < width && bits[y * width + x] === 1;
      if (x < width && dark === ink) {
        runs[4]! += 1;
        continue;
      }
      // A dark run just ended: the last five runs may be a finder.
      if (ink && finderModule(runs) > 0) consider(y, x - runs[4]! - runs[3]! - (runs[2]! + 1) / 2);
      runs.shift();
      runs.push(1);
      ink = dark;
    }
  }
  return found
    .filter(finder => finder.seen > 1 || finder.size < 2)
    .sort((a, b) => b.seen - a.seen)
    .slice(0, 12);
}

interface Corners {
  topLeft: Finder;
  topRight: Finder;
  bottomLeft: Finder;
}

/** Sets of three that could be one code's corners, the most square first. */
function cornerTriples(finders: readonly Finder[]): Corners[] {
  const ranked: Array<{ corners: Corners; skew: number }> = [];
  for (let a = 0; a < finders.length; a += 1)
    for (let b = a + 1; b < finders.length; b += 1)
      for (let c = b + 1; c < finders.length; c += 1) {
        const three = [finders[a]!, finders[b]!, finders[c]!] as const;
        const sizes = three.map(finder => finder.size);
        if (Math.max(...sizes) > 1.6 * Math.min(...sizes)) continue;
        // The corner is opposite the longest side.
        const sides = [
          Math.hypot(three[1].x - three[2].x, three[1].y - three[2].y),
          Math.hypot(three[0].x - three[2].x, three[0].y - three[2].y),
          Math.hypot(three[0].x - three[1].x, three[0].y - three[1].y)
        ];
        const corner = sides.indexOf(Math.max(...sides));
        const topLeft = three[corner]!;
        let topRight = three[(corner + 1) % 3]!;
        let bottomLeft = three[(corner + 2) % 3]!;
        const turn =
          (topRight.x - topLeft.x) * (bottomLeft.y - topLeft.y) -
          (topRight.y - topLeft.y) * (bottomLeft.x - topLeft.x);
        if (turn < 0) [topRight, bottomLeft] = [bottomLeft, topRight];
        const across = Math.hypot(topRight.x - topLeft.x, topRight.y - topLeft.y);
        const down = Math.hypot(bottomLeft.x - topLeft.x, bottomLeft.y - topLeft.y);
        if (Math.min(across, down) < 10 * Math.min(...sizes)) continue;
        const skew =
          Math.abs(1 - across / down) + Math.abs(1 - sides[corner]! / Math.hypot(across, down));
        if (skew < 0.6) ranked.push({ corners: { topLeft, topRight, bottomLeft }, skew });
      }
  return ranked
    .sort((a, b) => a.skew - b.skew)
    .slice(0, 12)
    .map(item => item.corners);
}

// ---------------------------------------------------------------------------
// The grid
// ---------------------------------------------------------------------------

function readCorners(bitmap: Bitmap, corners: Corners): string | null {
  const { topLeft, topRight, bottomLeft } = corners;
  const across = Math.hypot(topRight.x - topLeft.x, topRight.y - topLeft.y);
  const down = Math.hypot(bottomLeft.x - topLeft.x, bottomLeft.y - topLeft.y);
  // Runs along a row are wider than the module when the code is turned, by the turn's cosine.
  const turn = Math.atan2(topRight.y - topLeft.y, topRight.x - topLeft.x);
  const cosine = Math.max(Math.abs(Math.cos(turn)), Math.abs(Math.sin(turn)));
  const unit = ((topLeft.size + topRight.size + bottomLeft.size) / 3) * cosine;
  const guess = Math.round(((across + down) / 2 / unit + 7 - 17) / 4);
  for (const step of [0, 1, -1, 2, -2]) {
    const version = guess + step;
    if (version < 1 || version > 40) continue;
    const size = version * 4 + 17;
    const far = findFarCorner(bitmap, corners, version, size);
    for (const corner of far) {
      const modules = sample(bitmap, corners, corner, size);
      const text = modules && readModules(modules, size, version);
      if (text) return text;
    }
  }
  return null;
}

type Projection = (column: number, row: number) => Point;

/** Where a module of the grid is in the picture, from three corners and a fourth point. */
function project(
  { topLeft, topRight, bottomLeft }: Corners,
  fourth: Point & { module: number },
  size: number
): Projection {
  const near = 3.5;
  const far = size - 3.5;
  const from = [
    [near, near, topLeft],
    [far, near, topRight],
    [near, far, bottomLeft],
    [fourth.module, fourth.module, fourth]
  ] as const;
  // Eight unknowns of a plane-to-plane projection, by elimination.
  const rows: number[][] = [];
  for (const [u, v, point] of from) {
    rows.push([u, v, 1, 0, 0, 0, -u * point.x, -v * point.x, point.x]);
    rows.push([0, 0, 0, u, v, 1, -u * point.y, -v * point.y, point.y]);
  }
  for (let column = 0; column < 8; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < 8; row += 1)
      if (Math.abs(rows[row]![column]!) > Math.abs(rows[pivot]![column]!)) pivot = row;
    [rows[column], rows[pivot]] = [rows[pivot]!, rows[column]!];
    const lead = rows[column]![column]!;
    for (let row = 0; row < 8; row += 1) {
      if (row === column) continue;
      const factor = rows[row]![column]! / lead;
      for (let at = column; at < 9; at += 1) rows[row]![at]! -= factor * rows[column]![at]!;
    }
  }
  const h = rows.map((row, at) => row[8]! / row[at]!);
  return (column, row) => {
    const depth = h[6]! * column + h[7]! * row + 1;
    return {
      x: (h[0]! * column + h[1]! * row + h[2]!) / depth,
      y: (h[3]! * column + h[4]! * row + h[5]!) / depth
    };
  };
}

/**
 * The fourth point of the grid. Version 1 has nothing there, so the corner is
 * completed as a parallelogram; from version 2 a small alignment square marks
 * it, and it is looked for around the place that parallelogram predicts.
 */
function findFarCorner(
  bitmap: Bitmap,
  corners: Corners,
  version: number,
  size: number
): Array<Point & { module: number }> {
  const { topLeft, topRight, bottomLeft } = corners;
  const flat = {
    x: topRight.x + bottomLeft.x - topLeft.x,
    y: topRight.y + bottomLeft.y - topLeft.y,
    module: size - 3.5
  };
  if (version === 1) return [flat];
  const module = size - 6.5;
  const grid = project(corners, flat, size);
  const expected = grid(module, module);
  const right = grid(module + 1, module);
  const below = grid(module, module + 1);
  const ux = { x: right.x - expected.x, y: right.y - expected.y };
  const uy = { x: below.x - expected.x, y: below.y - expected.y };
  let best = { x: expected.x, y: expected.y, score: 0, off: 0 };
  const reach = Math.min(8, 3 + version / 4);
  for (let dv = -reach; dv <= reach; dv += 0.25)
    for (let du = -reach; du <= reach; du += 0.25) {
      const x = expected.x + du * ux.x + dv * uy.x;
      const y = expected.y + du * ux.y + dv * uy.y;
      let score = 0;
      for (let row = -2; row <= 2; row += 1)
        for (let column = -2; column <= 2; column += 1) {
          const ring = Math.max(Math.abs(row), Math.abs(column));
          const dark = at(bitmap, x + column * ux.x + row * uy.x, y + column * ux.y + row * uy.y);
          if (dark === (ring === 1 ? 0 : 1)) score += 1;
        }
      const off = Math.hypot(du, dv);
      if (score > best.score || (score === best.score && off < best.off))
        best = { x, y, score, off };
    }
  if (best.score < 22) return [flat];
  // Every offset that scores the same is the same square; its middle is the centre.
  let count = 0;
  const sum = { x: 0, y: 0 };
  for (let dv = -0.75; dv <= 0.75; dv += 0.125)
    for (let du = -0.75; du <= 0.75; du += 0.125) {
      const x = best.x + du * ux.x + dv * uy.x;
      const y = best.y + du * ux.y + dv * uy.y;
      let whole = true;
      for (let row = -1; whole && row <= 1; row += 1)
        for (let column = -1; whole && column <= 1; column += 1) {
          const ring = Math.max(Math.abs(row), Math.abs(column));
          const dark = at(bitmap, x + column * ux.x + row * uy.x, y + column * ux.y + row * uy.y);
          whole = dark === (ring === 1 ? 0 : 1);
        }
      if (!whole) continue;
      count += 1;
      sum.x += x;
      sum.y += y;
    }
  const centre = count > 0 ? { x: sum.x / count, y: sum.y / count } : best;
  return [{ x: centre.x, y: centre.y, module }, flat];
}

function at({ bits, width, height }: Bitmap, x: number, y: number): number {
  const column = Math.floor(x + 0.5);
  const row = Math.floor(y + 0.5);
  if (column < 0 || row < 0 || column >= width || row >= height) return -1;
  return bits[row * width + column]!;
}

function sample(
  bitmap: Bitmap,
  corners: Corners,
  far: Point & { module: number },
  size: number
): Uint8Array | null {
  const grid = project(corners, far, size);
  const modules = new Uint8Array(size * size);
  let outside = 0;
  for (let row = 0; row < size; row += 1)
    for (let column = 0; column < size; column += 1) {
      const point = grid(column + 0.5, row + 0.5);
      const dark = at(bitmap, point.x, point.y);
      if (dark < 0) outside += 1;
      modules[row * size + column] = dark === 1 ? 1 : 0;
    }
  return outside > size ? null : modules;
}

// ---------------------------------------------------------------------------
// Modules to text (ISO/IEC 18004)
// ---------------------------------------------------------------------------

/** Error-correction bytes per block, and blocks, for L M Q H by version (from 1). */
const EC_PER_BLOCK = [
  '7 10 15 20 26 18 20 24 30 18 20 24 26 30 22 24 28 30 28 28 28 28 30 30 26 28 30 30 30 30 30 30 30 30 30 30 30 30 30 30',
  '10 16 26 18 24 16 18 22 22 26 30 22 22 24 24 28 28 26 26 26 26 28 28 28 28 28 28 28 28 28 28 28 28 28 28 28 28 28 28 28',
  '13 22 18 26 18 24 18 22 20 24 28 26 24 20 30 24 28 28 26 30 28 30 30 30 30 28 30 30 30 30 30 30 30 30 30 30 30 30 30 30',
  '17 28 22 16 22 28 26 26 24 28 24 28 22 24 24 30 28 28 26 28 30 24 30 30 30 30 30 30 30 30 30 30 30 30 30 30 30 30 30 30'
].map(row => row.split(' ').map(Number));
const BLOCKS = [
  '1 1 1 1 1 2 2 2 2 4 4 4 4 4 6 6 6 6 7 8 8 9 9 10 12 12 12 13 14 15 16 17 18 19 19 20 21 22 24 25',
  '1 1 1 2 2 4 4 4 5 5 5 8 9 9 10 10 11 13 14 16 17 17 18 20 21 23 25 26 28 29 31 33 35 37 38 40 43 45 47 49',
  '1 1 2 2 4 4 6 6 8 8 8 10 12 16 12 17 16 18 21 20 23 23 25 27 29 34 34 35 38 40 43 45 48 51 53 56 59 62 65 68',
  '1 1 2 4 4 4 5 6 8 8 11 11 16 16 18 16 19 21 25 25 25 34 30 32 35 37 40 42 45 48 51 54 57 60 63 66 70 74 77 81'
].map(row => row.split(' ').map(Number));
/** The two format bits, 01 00 11 10, as an index into the tables above. */
const LEVEL_OF_BITS = [1, 0, 3, 2] as const;

function readModules(modules: Uint8Array, size: number, version: number): string | null {
  const get = (column: number, row: number) => modules[row * size + column]!;
  const format = readFormat(get, size);
  if (format === null) return null;
  const level = LEVEL_OF_BITS[format >> 3]!;
  const mask = format & 7;
  const reserved = functionModules(size, version);

  const raw: number[] = [];
  let byte = 0;
  let filled = 0;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right = 5; // The vertical timing line takes a whole column.
    for (let step = 0; step < size; step += 1) {
      const upward = ((right + 1) & 2) === 0;
      const row = upward ? size - 1 - step : step;
      for (const column of [right, right - 1]) {
        if (reserved[row * size + column]) continue;
        byte = (byte << 1) | (get(column, row) ^ (masked(mask, column, row) ? 1 : 0));
        filled += 1;
        if (filled === 8) {
          raw.push(byte);
          byte = 0;
          filled = 0;
        }
      }
    }
  }
  const data = correct(raw, EC_PER_BLOCK[level]![version - 1]!, BLOCKS[level]![version - 1]!);
  return data && readSegments(data, version);
}

function masked(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0:
      return (x + y) % 2 === 0;
    case 1:
      return y % 2 === 0;
    case 2:
      return x % 3 === 0;
    case 3:
      return (x + y) % 3 === 0;
    case 4:
      return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5:
      return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6:
      return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    default:
      return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
  }
}

/** The five format bits, from whichever of the two copies is closer to a real value. */
function readFormat(get: (column: number, row: number) => number, size: number): number | null {
  const first: Array<[number, number]> = [];
  for (let at = 0; at <= 5; at += 1) first.push([8, at]);
  first.push([8, 7], [8, 8], [7, 8]);
  for (let at = 9; at < 15; at += 1) first.push([14 - at, 8]);
  const second: Array<[number, number]> = [];
  for (let at = 0; at < 8; at += 1) second.push([size - 1 - at, 8]);
  for (let at = 8; at < 15; at += 1) second.push([8, size - 15 + at]);

  let best = { value: 0, distance: 15 };
  for (const places of [first, second]) {
    let read = 0;
    places.forEach(([column, row], bit) => (read |= get(column, row) << bit));
    for (let value = 0; value < 32; value += 1) {
      let rest = value;
      for (let round = 0; round < 10; round += 1) rest = (rest << 1) ^ ((rest >> 9) * 0x537);
      let differs = ((value << 10) | rest) ^ 0x5412 ^ read;
      let distance = 0;
      for (; differs > 0; differs &= differs - 1) distance += 1;
      if (distance < best.distance) best = { value, distance };
    }
  }
  return best.distance <= 3 ? best.value : null;
}

/** Where the alignment squares stand along each axis. */
export function alignmentPositions(version: number): number[] {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  const size = version * 4 + 17;
  const step = Math.floor((version * 8 + count * 3 + 5) / (count * 4 - 4)) * 2;
  const places = [6];
  for (let place = size - 7; places.length < count; place -= step) places.splice(1, 0, place);
  return places;
}

/** Modules that draw the code itself and carry none of its data. */
function functionModules(size: number, version: number): Uint8Array {
  const taken = new Uint8Array(size * size);
  const fill = (left: number, top: number, width: number, height: number) => {
    for (let row = top; row < top + height; row += 1)
      taken.fill(1, row * size + left, row * size + left + width);
  };
  fill(0, 0, 9, 9);
  fill(size - 8, 0, 8, 9);
  fill(0, size - 8, 9, 8);
  fill(6, 0, 1, size);
  fill(0, 6, size, 1);
  const places = alignmentPositions(version);
  const last = places.length - 1;
  places.forEach((row, i) =>
    places.forEach((column, j) => {
      const corner = (i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0);
      if (!corner) fill(column - 2, row - 2, 5, 5);
    })
  );
  if (version >= 7) {
    fill(size - 11, 0, 3, 6);
    fill(0, size - 11, 6, 3);
  }
  return taken;
}

// --- Reed–Solomon over GF(256), the code's own error correction --------------

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let power = 0, value = 1; power < 255; power += 1) {
  EXP[power] = value;
  EXP[power + 255] = value;
  LOG[value] = power;
  value <<= 1;
  if (value > 255) value ^= 0x11d;
}
const times = (a: number, b: number) => (a === 0 || b === 0 ? 0 : EXP[LOG[a]! + LOG[b]!]!);
const over = (a: number, b: number) => (a === 0 ? 0 : EXP[LOG[a]! + 255 - LOG[b]!]!);

/** Undoes the interleaving, repairs every block, and returns the data bytes in order. */
function correct(raw: readonly number[], ecLength: number, blockCount: number): number[] | null {
  const shortLength = Math.floor(raw.length / blockCount);
  const shortBlocks = blockCount - (raw.length % blockCount);
  const shortData = shortLength - ecLength;
  const blocks: number[][] = Array.from({ length: blockCount }, () => []);
  let from = 0;
  for (let at = 0; at <= shortData; at += 1)
    for (let block = 0; block < blockCount; block += 1)
      if (at < shortData || block >= shortBlocks) blocks[block]!.push(raw[from++]!);
  for (let at = 0; at < ecLength; at += 1) for (const block of blocks) block.push(raw[from++]!);
  const data: number[] = [];
  for (const block of blocks) {
    if (!repair(block, ecLength)) return null;
    for (let at = 0; at < block.length - ecLength; at += 1) data.push(block[at]!);
  }
  return data;
}

/** Repairs one block in place (Berlekamp–Massey, Chien, Forney); false when past saving. */
function repair(block: number[], ecLength: number): boolean {
  const syndromes = syndromesOf(block, ecLength);
  if (syndromes.every(value => value === 0)) return true;

  let locator = [1];
  let previous = [1];
  let errors = 0;
  let gap = 1;
  let scale = 1;
  for (let round = 0; round < ecLength; round += 1) {
    let delta = syndromes[round]!;
    for (let at = 1; at <= errors; at += 1)
      delta ^= times(locator[at] ?? 0, syndromes[round - at]!);
    if (delta === 0) {
      gap += 1;
      continue;
    }
    const before = locator.slice();
    const factor = over(delta, scale);
    previous.forEach((value, at) => {
      locator[at + gap] = (locator[at + gap] ?? 0) ^ times(factor, value);
    });
    locator = Array.from(locator, value => value ?? 0);
    if (2 * errors <= round) {
      errors = round + 1 - errors;
      previous = before;
      scale = delta;
      gap = 1;
    } else gap += 1;
  }
  if (errors * 2 > ecLength) return false;

  const evaluator = Array.from({ length: ecLength }, (_, degree) => {
    let sum = 0;
    for (let at = 0; at <= degree; at += 1) sum ^= times(locator[at] ?? 0, syndromes[degree - at]!);
    return sum;
  });
  const valueAt = (terms: readonly number[], x: number) =>
    terms.reduceRight((sum, term) => times(sum, x) ^ term, 0);

  let repaired = 0;
  for (let place = 0; place < block.length; place += 1) {
    const inverse = EXP[(255 - place) % 255]!;
    if (valueAt(locator, inverse) !== 0) continue;
    let slope = 0;
    for (let at = 1; at < locator.length; at += 2)
      slope ^= times(locator[at]!, EXP[(LOG[inverse]! * (at - 1)) % 255]!);
    if (slope === 0) return false;
    block[block.length - 1 - place]! ^= times(
      EXP[place]!,
      over(valueAt(evaluator, inverse), slope)
    );
    repaired += 1;
  }
  return repaired === errors && syndromesOf(block, ecLength).every(value => value === 0);
}

function syndromesOf(block: readonly number[], count: number): number[] {
  return Array.from({ length: count }, (_, power) =>
    block.reduce((sum, value) => times(sum, EXP[power]!) ^ value, 0)
  );
}

// --- The message -------------------------------------------------------------

const ALPHANUMERIC = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

function readSegments(data: readonly number[], version: number): string | null {
  let position = 0;
  const left = () => data.length * 8 - position;
  const take = (count: number): number => {
    let value = 0;
    for (let at = 0; at < count; at += 1, position += 1)
      value = (value << 1) | (((data[position >> 3] ?? 0) >> (7 - (position & 7))) & 1);
    return value;
  };
  const wide = version < 10 ? 0 : version < 27 ? 1 : 2;
  const bytes: number[] = [];
  const write = (text: string) => {
    for (const character of text) bytes.push(character.charCodeAt(0));
  };

  while (left() >= 4) {
    const mode = take(4);
    if (mode === 0) break;
    if (mode === 1) {
      let count = take([10, 12, 14][wide]!);
      for (; count > 0; count -= 3) {
        const digits = Math.min(3, count);
        write(String(take([0, 4, 7, 10][digits]!)).padStart(digits, '0'));
      }
    } else if (mode === 2) {
      let count = take([9, 11, 13][wide]!);
      for (; count > 1; count -= 2) {
        const pair = take(11);
        write((ALPHANUMERIC[Math.floor(pair / 45)] ?? '') + ALPHANUMERIC[pair % 45]!);
      }
      if (count === 1) write(ALPHANUMERIC[take(6)] ?? '');
    } else if (mode === 4) {
      const count = take([8, 16, 16][wide]!);
      if (count * 8 > left()) return null;
      for (let at = 0; at < count; at += 1) bytes.push(take(8));
    } else if (mode === 7) {
      // The character set's number. Links are ASCII, so it is read past.
      // One, two or three bytes long, by its leading bits: 0, 10 or 110.
      take(take(1) === 0 ? 7 : take(1) === 0 ? 14 : 21);
    } else return null; // Kanji and the rest never carry a key.
  }
  return bytes.length === 0 ? null : new TextDecoder().decode(new Uint8Array(bytes));
}
