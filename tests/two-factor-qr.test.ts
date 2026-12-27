import { describe, expect, it } from 'vitest';
import QRCode from 'qrcode';
import { decodeQr, type QrPixels } from '../apps/web/src/two-factor/qr-decode';

/**
 * The reader is checked against codes drawn by another implementation (the
 * `qrcode` package), so a misreading of the standard cannot agree with itself.
 */

const LINK = 'otpauth://totp/Example:me@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Example';

type Level = 'L' | 'M' | 'Q' | 'H';

function draw(
  text: string,
  {
    scale = 4,
    quiet = 4,
    level = 'M' as Level,
    version = undefined as number | undefined,
    dark = 0,
    light = 255,
    angle = 0,
    lean = 0,
    canvas = 0,
    blot = 0
  } = {}
): QrPixels {
  const { modules } = QRCode.create(text, { errorCorrectionLevel: level, version });
  const side = Math.max(canvas, Math.ceil((modules.size + quiet * 2) * scale * (angle ? 1.45 : 1)));
  const data = new Uint8ClampedArray(side * side * 4).fill(255);
  const middle = side / 2;
  for (let y = 0; y < side; y += 1)
    for (let x = 0; x < side; x += 1) {
      const depth = 1 + (lean * (y - middle)) / side;
      const dx = (x + 0.5 - middle) * depth;
      const dy = (y + 0.5 - middle) * depth;
      const u = Math.floor(
        (dx * Math.cos(angle) + dy * Math.sin(angle)) / scale + modules.size / 2
      );
      const v = Math.floor(
        (-dx * Math.sin(angle) + dy * Math.cos(angle)) / scale + modules.size / 2
      );
      const inside = u >= 0 && v >= 0 && u < modules.size && v < modules.size;
      let ink = inside && modules.get(v, u) ? dark : light;
      if (blot && Math.abs(u - modules.size / 2) < blot && Math.abs(v - modules.size / 2) < blot)
        ink = light;
      data.set([ink, ink, ink, 255], (y * side + x) * 4);
    }
  return { data, width: side, height: side };
}

describe('reading a QR code from a picture', () => {
  it.each(['L', 'M', 'Q', 'H'] as const)('reads a link at level %s', level => {
    expect(decodeQr(draw(LINK, { level }))).toBe(LINK);
  });

  it.each([1, 2, 6, 7, 10, 14, 21, 27, 32, 40])('reads version %i', version => {
    const text = version === 1 ? 'otpauth:' : 'otpauth://totp/a?secret=A';
    expect(decodeQr(draw(text, { version, scale: 3 }))).toBe(text);
  });

  it('reads every block of a long export link', () => {
    const long = `otpauth-migration://offline?data=${'Ab3%2F'.repeat(120)}`;
    expect(decodeQr(draw(long, { level: 'L' }))).toBe(long);
    expect(decodeQr(draw(long, { level: 'Q' }))).toBe(long);
  });

  it('reads digits, capitals and text outside Latin', () => {
    for (const text of ['0123456789', 'HTTPS://EXAMPLE.COM/A-1', 'otpauth://totp/Рекла́ма?secret=A'])
      expect(decodeQr(draw(text))).toBe(text);
  });

  it('reads a small code on a large screenshot', () => {
    expect(decodeQr(draw(LINK, { scale: 3, canvas: 1200 }))).toBe(LINK);
  });

  it('reads a light code on a dark page, and a pale one', () => {
    expect(decodeQr(draw(LINK, { dark: 235, light: 20 }))).toBe(LINK);
    expect(decodeQr(draw(LINK, { dark: 120, light: 200 }))).toBe(LINK);
  });

  it.each([0.1, -0.3, Math.PI / 4, Math.PI / 2, Math.PI, 2.6])('reads one turned by %f', angle => {
    expect(decodeQr(draw(LINK, { angle, scale: 6 }))).toBe(LINK);
  });

  it('reads a photo taken at an angle', () => {
    expect(decodeQr(draw(LINK, { angle: 0.15, scale: 8, lean: 0.25 }))).toBe(LINK);
  });

  it('reads through a logo in the middle', () => {
    expect(decodeQr(draw(LINK, { level: 'H', blot: 4 }))).toBe(LINK);
  });

  it('says nothing about a picture without one', () => {
    const side = 300;
    const noise = new Uint8ClampedArray(side * side * 4);
    let seed = 7;
    for (let at = 0; at < noise.length; at += 1) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      noise[at] = at % 4 === 3 ? 255 : seed >> 16;
    }
    expect(decodeQr({ data: noise, width: side, height: side })).toBeNull();
    expect(
      decodeQr({ data: new Uint8ClampedArray(40_000).fill(255), width: 100, height: 100 })
    ).toBeNull();
  });
});
