/**
 * Incremental MD5, for comparing a copied video with Drive's `md5Checksum`.
 *
 * WebCrypto has no MD5 and the edge runtime bundles no Node `crypto`. The
 * digest is not used for security here, only to prove that the bytes written
 * to R2 are the frozen source bytes (FR-004), including resumed verification.
 */
export interface Md5Snapshot {
  version: 1;
  state: number[];
  bytes: number;
  tail: number[];
}

export class Md5 {
  #state = new Uint32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476]);
  #buffer = new Uint8Array(64);
  #buffered = 0;
  #length = 0;

  /** Bounded, JSON-safe state. The byte count must match the durable verified prefix. */
  snapshot(): Md5Snapshot {
    return {
      version: 1,
      state: Array.from(this.#state),
      bytes: this.#length,
      tail: Array.from(this.#buffer.subarray(0, this.#buffered))
    };
  }

  static restore(raw: unknown, expectedBytes: number): Md5 {
    const value = raw as Partial<Md5Snapshot> | null;
    if (
      !value ||
      value.version !== 1 ||
      !Number.isSafeInteger(expectedBytes) ||
      expectedBytes < 0 ||
      expectedBytes > Number.MAX_SAFE_INTEGER / 8 ||
      value.bytes !== expectedBytes ||
      !Array.isArray(value.state) ||
      value.state.length !== 4 ||
      value.state.some(word => !Number.isInteger(word) || word < 0 || word > 0xffffffff) ||
      !Array.isArray(value.tail) ||
      value.tail.length !== expectedBytes % 64 ||
      value.tail.some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)
    )
      throw new Error('INVALID_MD5_SNAPSHOT');
    const result = new Md5();
    result.#state.set(value.state);
    result.#buffer.set(value.tail);
    result.#buffered = value.tail.length;
    result.#length = expectedBytes;
    return result;
  }

  update(bytes: Uint8Array): this {
    let offset = 0;
    this.#length += bytes.byteLength;
    if (this.#buffered > 0) {
      const take = Math.min(64 - this.#buffered, bytes.byteLength);
      this.#buffer.set(bytes.subarray(0, take), this.#buffered);
      this.#buffered += take;
      offset = take;
      if (this.#buffered === 64) {
        this.#block(this.#buffer, 0);
        this.#buffered = 0;
      }
    }
    while (offset + 64 <= bytes.byteLength) {
      this.#block(bytes, offset);
      offset += 64;
    }
    if (offset < bytes.byteLength) {
      this.#buffer.set(bytes.subarray(offset), 0);
      this.#buffered = bytes.byteLength - offset;
    }
    return this;
  }

  /** Digest a clone: callers may persist or continue the same prefix afterwards. */
  digest(): string {
    return Md5.restore(this.snapshot(), this.#length).#finish();
  }

  #finish(): string {
    const bits = this.#length * 8;
    const tail = new Uint8Array(this.#buffered <= 55 ? 64 : 128);
    tail.set(this.#buffer.subarray(0, this.#buffered), 0);
    tail[this.#buffered] = 0x80;
    const view = new DataView(tail.buffer);
    view.setUint32(tail.byteLength - 8, bits >>> 0, true);
    view.setUint32(tail.byteLength - 4, Math.floor(bits / 2 ** 32) >>> 0, true);
    this.#block(tail, 0);
    if (tail.byteLength === 128) this.#block(tail, 64);
    let hex = '';
    for (const word of this.#state) {
      for (let i = 0; i < 4; i += 1)
        hex += ((word >>> (8 * i)) & 0xff).toString(16).padStart(2, '0');
    }
    return hex;
  }

  #block(bytes: Uint8Array, offset: number) {
    md5Block(this.#state, bytes, offset);
  }
}

/**
 * perf/catalog-big: one MD5 block, unrolled over locals. The generic loop (branches, an index
 * table and array reads per step) cost ~375 ms of CPU per 16 MiB part, and the Edge runtime
 * stops a worker at 2 s of CPU (beta and prod), so three parts in flight killed the copy.
 */
function md5Block(state: Uint32Array, x: Uint8Array, o: number): void {
  const w0 = x[o + 0]! | (x[o + 1]! << 8) | (x[o + 2]! << 16) | (x[o + 3]! << 24);
  const w1 = x[o + 4]! | (x[o + 5]! << 8) | (x[o + 6]! << 16) | (x[o + 7]! << 24);
  const w2 = x[o + 8]! | (x[o + 9]! << 8) | (x[o + 10]! << 16) | (x[o + 11]! << 24);
  const w3 = x[o + 12]! | (x[o + 13]! << 8) | (x[o + 14]! << 16) | (x[o + 15]! << 24);
  const w4 = x[o + 16]! | (x[o + 17]! << 8) | (x[o + 18]! << 16) | (x[o + 19]! << 24);
  const w5 = x[o + 20]! | (x[o + 21]! << 8) | (x[o + 22]! << 16) | (x[o + 23]! << 24);
  const w6 = x[o + 24]! | (x[o + 25]! << 8) | (x[o + 26]! << 16) | (x[o + 27]! << 24);
  const w7 = x[o + 28]! | (x[o + 29]! << 8) | (x[o + 30]! << 16) | (x[o + 31]! << 24);
  const w8 = x[o + 32]! | (x[o + 33]! << 8) | (x[o + 34]! << 16) | (x[o + 35]! << 24);
  const w9 = x[o + 36]! | (x[o + 37]! << 8) | (x[o + 38]! << 16) | (x[o + 39]! << 24);
  const w10 = x[o + 40]! | (x[o + 41]! << 8) | (x[o + 42]! << 16) | (x[o + 43]! << 24);
  const w11 = x[o + 44]! | (x[o + 45]! << 8) | (x[o + 46]! << 16) | (x[o + 47]! << 24);
  const w12 = x[o + 48]! | (x[o + 49]! << 8) | (x[o + 50]! << 16) | (x[o + 51]! << 24);
  const w13 = x[o + 52]! | (x[o + 53]! << 8) | (x[o + 54]! << 16) | (x[o + 55]! << 24);
  const w14 = x[o + 56]! | (x[o + 57]! << 8) | (x[o + 58]! << 16) | (x[o + 59]! << 24);
  const w15 = x[o + 60]! | (x[o + 61]! << 8) | (x[o + 62]! << 16) | (x[o + 63]! << 24);
  let a = state[0]!;
  let b = state[1]!;
  let c = state[2]!;
  let d = state[3]!;
  a = (a + ((b & c) | (~b & d)) + w0 + 0xd76aa478) | 0;
  a = (((a << 7) | (a >>> 25)) + b) | 0;
  d = (d + ((a & b) | (~a & c)) + w1 + 0xe8c7b756) | 0;
  d = (((d << 12) | (d >>> 20)) + a) | 0;
  c = (c + ((d & a) | (~d & b)) + w2 + 0x242070db) | 0;
  c = (((c << 17) | (c >>> 15)) + d) | 0;
  b = (b + ((c & d) | (~c & a)) + w3 + 0xc1bdceee) | 0;
  b = (((b << 22) | (b >>> 10)) + c) | 0;
  a = (a + ((b & c) | (~b & d)) + w4 + 0xf57c0faf) | 0;
  a = (((a << 7) | (a >>> 25)) + b) | 0;
  d = (d + ((a & b) | (~a & c)) + w5 + 0x4787c62a) | 0;
  d = (((d << 12) | (d >>> 20)) + a) | 0;
  c = (c + ((d & a) | (~d & b)) + w6 + 0xa8304613) | 0;
  c = (((c << 17) | (c >>> 15)) + d) | 0;
  b = (b + ((c & d) | (~c & a)) + w7 + 0xfd469501) | 0;
  b = (((b << 22) | (b >>> 10)) + c) | 0;
  a = (a + ((b & c) | (~b & d)) + w8 + 0x698098d8) | 0;
  a = (((a << 7) | (a >>> 25)) + b) | 0;
  d = (d + ((a & b) | (~a & c)) + w9 + 0x8b44f7af) | 0;
  d = (((d << 12) | (d >>> 20)) + a) | 0;
  c = (c + ((d & a) | (~d & b)) + w10 + 0xffff5bb1) | 0;
  c = (((c << 17) | (c >>> 15)) + d) | 0;
  b = (b + ((c & d) | (~c & a)) + w11 + 0x895cd7be) | 0;
  b = (((b << 22) | (b >>> 10)) + c) | 0;
  a = (a + ((b & c) | (~b & d)) + w12 + 0x6b901122) | 0;
  a = (((a << 7) | (a >>> 25)) + b) | 0;
  d = (d + ((a & b) | (~a & c)) + w13 + 0xfd987193) | 0;
  d = (((d << 12) | (d >>> 20)) + a) | 0;
  c = (c + ((d & a) | (~d & b)) + w14 + 0xa679438e) | 0;
  c = (((c << 17) | (c >>> 15)) + d) | 0;
  b = (b + ((c & d) | (~c & a)) + w15 + 0x49b40821) | 0;
  b = (((b << 22) | (b >>> 10)) + c) | 0;
  a = (a + ((d & b) | (~d & c)) + w1 + 0xf61e2562) | 0;
  a = (((a << 5) | (a >>> 27)) + b) | 0;
  d = (d + ((c & a) | (~c & b)) + w6 + 0xc040b340) | 0;
  d = (((d << 9) | (d >>> 23)) + a) | 0;
  c = (c + ((b & d) | (~b & a)) + w11 + 0x265e5a51) | 0;
  c = (((c << 14) | (c >>> 18)) + d) | 0;
  b = (b + ((a & c) | (~a & d)) + w0 + 0xe9b6c7aa) | 0;
  b = (((b << 20) | (b >>> 12)) + c) | 0;
  a = (a + ((d & b) | (~d & c)) + w5 + 0xd62f105d) | 0;
  a = (((a << 5) | (a >>> 27)) + b) | 0;
  d = (d + ((c & a) | (~c & b)) + w10 + 0x2441453) | 0;
  d = (((d << 9) | (d >>> 23)) + a) | 0;
  c = (c + ((b & d) | (~b & a)) + w15 + 0xd8a1e681) | 0;
  c = (((c << 14) | (c >>> 18)) + d) | 0;
  b = (b + ((a & c) | (~a & d)) + w4 + 0xe7d3fbc8) | 0;
  b = (((b << 20) | (b >>> 12)) + c) | 0;
  a = (a + ((d & b) | (~d & c)) + w9 + 0x21e1cde6) | 0;
  a = (((a << 5) | (a >>> 27)) + b) | 0;
  d = (d + ((c & a) | (~c & b)) + w14 + 0xc33707d6) | 0;
  d = (((d << 9) | (d >>> 23)) + a) | 0;
  c = (c + ((b & d) | (~b & a)) + w3 + 0xf4d50d87) | 0;
  c = (((c << 14) | (c >>> 18)) + d) | 0;
  b = (b + ((a & c) | (~a & d)) + w8 + 0x455a14ed) | 0;
  b = (((b << 20) | (b >>> 12)) + c) | 0;
  a = (a + ((d & b) | (~d & c)) + w13 + 0xa9e3e905) | 0;
  a = (((a << 5) | (a >>> 27)) + b) | 0;
  d = (d + ((c & a) | (~c & b)) + w2 + 0xfcefa3f8) | 0;
  d = (((d << 9) | (d >>> 23)) + a) | 0;
  c = (c + ((b & d) | (~b & a)) + w7 + 0x676f02d9) | 0;
  c = (((c << 14) | (c >>> 18)) + d) | 0;
  b = (b + ((a & c) | (~a & d)) + w12 + 0x8d2a4c8a) | 0;
  b = (((b << 20) | (b >>> 12)) + c) | 0;
  a = (a + (b ^ c ^ d) + w5 + 0xfffa3942) | 0;
  a = (((a << 4) | (a >>> 28)) + b) | 0;
  d = (d + (a ^ b ^ c) + w8 + 0x8771f681) | 0;
  d = (((d << 11) | (d >>> 21)) + a) | 0;
  c = (c + (d ^ a ^ b) + w11 + 0x6d9d6122) | 0;
  c = (((c << 16) | (c >>> 16)) + d) | 0;
  b = (b + (c ^ d ^ a) + w14 + 0xfde5380c) | 0;
  b = (((b << 23) | (b >>> 9)) + c) | 0;
  a = (a + (b ^ c ^ d) + w1 + 0xa4beea44) | 0;
  a = (((a << 4) | (a >>> 28)) + b) | 0;
  d = (d + (a ^ b ^ c) + w4 + 0x4bdecfa9) | 0;
  d = (((d << 11) | (d >>> 21)) + a) | 0;
  c = (c + (d ^ a ^ b) + w7 + 0xf6bb4b60) | 0;
  c = (((c << 16) | (c >>> 16)) + d) | 0;
  b = (b + (c ^ d ^ a) + w10 + 0xbebfbc70) | 0;
  b = (((b << 23) | (b >>> 9)) + c) | 0;
  a = (a + (b ^ c ^ d) + w13 + 0x289b7ec6) | 0;
  a = (((a << 4) | (a >>> 28)) + b) | 0;
  d = (d + (a ^ b ^ c) + w0 + 0xeaa127fa) | 0;
  d = (((d << 11) | (d >>> 21)) + a) | 0;
  c = (c + (d ^ a ^ b) + w3 + 0xd4ef3085) | 0;
  c = (((c << 16) | (c >>> 16)) + d) | 0;
  b = (b + (c ^ d ^ a) + w6 + 0x4881d05) | 0;
  b = (((b << 23) | (b >>> 9)) + c) | 0;
  a = (a + (b ^ c ^ d) + w9 + 0xd9d4d039) | 0;
  a = (((a << 4) | (a >>> 28)) + b) | 0;
  d = (d + (a ^ b ^ c) + w12 + 0xe6db99e5) | 0;
  d = (((d << 11) | (d >>> 21)) + a) | 0;
  c = (c + (d ^ a ^ b) + w15 + 0x1fa27cf8) | 0;
  c = (((c << 16) | (c >>> 16)) + d) | 0;
  b = (b + (c ^ d ^ a) + w2 + 0xc4ac5665) | 0;
  b = (((b << 23) | (b >>> 9)) + c) | 0;
  a = (a + (c ^ (b | ~d)) + w0 + 0xf4292244) | 0;
  a = (((a << 6) | (a >>> 26)) + b) | 0;
  d = (d + (b ^ (a | ~c)) + w7 + 0x432aff97) | 0;
  d = (((d << 10) | (d >>> 22)) + a) | 0;
  c = (c + (a ^ (d | ~b)) + w14 + 0xab9423a7) | 0;
  c = (((c << 15) | (c >>> 17)) + d) | 0;
  b = (b + (d ^ (c | ~a)) + w5 + 0xfc93a039) | 0;
  b = (((b << 21) | (b >>> 11)) + c) | 0;
  a = (a + (c ^ (b | ~d)) + w12 + 0x655b59c3) | 0;
  a = (((a << 6) | (a >>> 26)) + b) | 0;
  d = (d + (b ^ (a | ~c)) + w3 + 0x8f0ccc92) | 0;
  d = (((d << 10) | (d >>> 22)) + a) | 0;
  c = (c + (a ^ (d | ~b)) + w10 + 0xffeff47d) | 0;
  c = (((c << 15) | (c >>> 17)) + d) | 0;
  b = (b + (d ^ (c | ~a)) + w1 + 0x85845dd1) | 0;
  b = (((b << 21) | (b >>> 11)) + c) | 0;
  a = (a + (c ^ (b | ~d)) + w8 + 0x6fa87e4f) | 0;
  a = (((a << 6) | (a >>> 26)) + b) | 0;
  d = (d + (b ^ (a | ~c)) + w15 + 0xfe2ce6e0) | 0;
  d = (((d << 10) | (d >>> 22)) + a) | 0;
  c = (c + (a ^ (d | ~b)) + w6 + 0xa3014314) | 0;
  c = (((c << 15) | (c >>> 17)) + d) | 0;
  b = (b + (d ^ (c | ~a)) + w13 + 0x4e0811a1) | 0;
  b = (((b << 21) | (b >>> 11)) + c) | 0;
  a = (a + (c ^ (b | ~d)) + w4 + 0xf7537e82) | 0;
  a = (((a << 6) | (a >>> 26)) + b) | 0;
  d = (d + (b ^ (a | ~c)) + w11 + 0xbd3af235) | 0;
  d = (((d << 10) | (d >>> 22)) + a) | 0;
  c = (c + (a ^ (d | ~b)) + w2 + 0x2ad7d2bb) | 0;
  c = (((c << 15) | (c >>> 17)) + d) | 0;
  b = (b + (d ^ (c | ~a)) + w9 + 0xeb86d391) | 0;
  b = (((b << 21) | (b >>> 11)) + c) | 0;
  state[0] = (state[0]! + a) | 0;
  state[1] = (state[1]! + b) | 0;
  state[2] = (state[2]! + c) | 0;
  state[3] = (state[3]! + d) | 0;
}

export function md5Hex(bytes: Uint8Array): string {
  return new Md5().update(bytes).digest();
}
