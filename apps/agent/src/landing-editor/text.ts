/** Text files of somebody else's landing: which encoding they are in, and their move to UTF-8. */

export interface DecodedText {
  /** A UTF-8 byte order mark stays as the first character: the file is written back with it. */
  text: string;
  /** False when the bytes are something else, and the file has to become UTF-8 to be changed. */
  utf8: boolean;
}

const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const BROKEN_UTF8 = new TextDecoder('utf-8', { ignoreBOM: true });

/** Four good characters to a broken one: text in another encoding comes nowhere near that. */
function mostlyUtf8(text: string): boolean {
  let good = 0;
  let broken = 0;
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    if (code === 0xfffd) broken += 1;
    else if (code > 0x7f) good += 1;
  }
  return good >= broken * 4;
}

function declaredEncoding(bytes: Uint8Array): string | null {
  const head = Buffer.from(bytes.subarray(0, 4_096)).toString('latin1');
  return (
    /^@charset\s+"([\w-]+)"/iu.exec(head)?.[1] ??
    /<meta\b[^>]*?\bcharset\s*=\s*["']?\s*([\w-]+)/iu.exec(head)?.[1] ??
    null
  );
}

function decodeAs(label: string, bytes: Uint8Array): string | null {
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * UTF-8 first, whatever the file says of itself: other text almost never happens to be valid
 * UTF-8, while a page saved again in a new editor often keeps the old `meta`. A letter cut in half
 * does not make the rest another encoding: it is shown broken, as a browser shows it.
 *
 * `page` is the encoding the landing's pages are in: a script or a stylesheet that says nothing of
 * itself is read in it, as a browser reads it.
 */
export function decodeText(bytes: Uint8Array, page?: string | null): DecodedText {
  if (bytes[0] === 0xff && bytes[1] === 0xfe)
    return { text: decodeAs('utf-16le', bytes) ?? '', utf8: false };
  if (bytes[0] === 0xfe && bytes[1] === 0xff)
    return { text: decodeAs('utf-16be', bytes) ?? '', utf8: false };
  try {
    return { text: UTF8.decode(bytes), utf8: true };
  } catch {
    const declared = declaredEncoding(bytes);
    const text = BROKEN_UTF8.decode(bytes);
    if ((declared && /^utf-?8$/iu.test(declared)) || mostlyUtf8(text)) return { text, utf8: true };
    const said = declared && !/^utf-?(?:8|16)/iu.test(declared) ? declared : page;
    const other = said ? decodeAs(said, bytes) : null;
    return {
      text: other ?? decodeAs('windows-1251', bytes) ?? Buffer.from(bytes).toString('latin1'),
      utf8: false
    };
  }
}

export function cssToUtf8(css: string): string {
  return css.replace(/^(\uFEFF?@charset\s+")[\w-]+(")/iu, '$1utf-8$2');
}
