/** A picture somebody gave us, to the text of the QR code in it. Loaded on demand. */

import { decodeQr } from './qr-decode';

/** Large enough for a 4K screenshot whole; a photo past it is scaled down to fit. */
const LONGEST_SIDE = 3840;

export type QrReading =
  { ok: true; text: string } | { ok: false; reason: 'NO_QR' | 'UNREADABLE_PICTURE' };

export async function readQrFrom(picture: Blob): Promise<QrReading> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(picture);
  } catch {
    return { ok: false, reason: 'UNREADABLE_PICTURE' };
  }
  try {
    const longest = Math.max(bitmap.width, bitmap.height);
    // Scaled down first where there is room: it is faster, and a photo's grain
    // goes with it. The full size is for a small code on a large screen.
    const sides = [...new Set([1280, LONGEST_SIDE].map(side => Math.min(side, longest)))];
    for (const side of sides) {
      const pixels = drawn(bitmap, side / longest);
      const text = pixels && decodeQr(pixels);
      if (text) return { ok: true, text };
    }
    return { ok: false, reason: 'NO_QR' };
  } finally {
    bitmap.close();
  }
}

function drawn(bitmap: ImageBitmap, scale: number): ImageData | null {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return context.getImageData(0, 0, canvas.width, canvas.height);
}
