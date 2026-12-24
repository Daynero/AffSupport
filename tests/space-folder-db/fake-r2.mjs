// R2 as far as an upload sees it: the parts of an upload by their numbers, and nothing at the key until
// they are put together. A part is its size and its MD5; the bytes themselves decide nothing here.
export class FakeR2 {
  /** `failure(code)` makes the error that the real client of R2 throws. */
  constructor(failure) {
    this.failure = failure;
    this.uploads = new Map();
    this.objects = new Map();
    this.made = 0;
    /** How many parts have really been sent. */
    this.sent = 0;
  }
  upload(key, id) {
    const upload = this.uploads.get(id);
    if (upload?.key !== key) throw this.failure('NOT_FOUND');
    return upload;
  }
  async createMultipart(key) {
    this.made += 1;
    const id = `multipart-${this.made}`;
    this.uploads.set(id, { key, parts: new Map() });
    return id;
  }
  async signPart(key, id, partNumber, md5) {
    const url = new URL(`https://r2.test/${key}`);
    url.search = new URLSearchParams({ uploadId: id, partNumber, md5 }).toString();
    return { partNumber, url: url.toString(), contentMd5: md5, expiresAt: '' };
  }
  /** What the computer does with the address: 200, or the status of a refusal. */
  put(address, { md5, bytes }) {
    const { pathname, searchParams } = new URL(address);
    const upload = this.uploads.get(searchParams.get('uploadId'));
    if (upload?.key !== pathname.slice(1)) return 404;
    if (searchParams.get('md5') !== md5) return 400;
    upload.parts.set(Number(searchParams.get('partNumber')), { etag: md5, bytes });
    this.sent += 1;
    return 200;
  }
  async listParts(key, id) {
    const parts = [...this.upload(key, id).parts].sort(([a], [b]) => a - b);
    return parts.map(([partNumber, part]) => ({ partNumber, ...part }));
  }
  async completeMultipart(key, id, parts) {
    const { parts: have } = this.upload(key, id);
    if (parts.some(({ partNumber, etag }) => have.get(partNumber)?.etag !== etag))
      throw this.failure('STORAGE_UNAVAILABLE');
    const bytes = parts.reduce((sum, { partNumber }) => sum + have.get(partNumber).bytes, 0);
    this.objects.set(key, { bytes, etag: `whole-${parts.length}`, contentType: null });
    this.uploads.delete(id);
    return { etag: `whole-${parts.length}` };
  }
  async abortMultipart(key, id) {
    if (this.uploads.get(id)?.key === key) this.uploads.delete(id);
  }
  async head(key) {
    return this.objects.get(key) ?? null;
  }
}
