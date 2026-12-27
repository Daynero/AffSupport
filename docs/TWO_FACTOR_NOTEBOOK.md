# The 2FA code on the home page — operational notes

A key goes in, its six-digit code comes out. The key is typed, pasted, or read from
a picture of its QR code; it lives in one component's memory for at most five minutes
and is never stored, sent, logged or put in an event.

**There is no notebook any more.** Feature 016 kept keys behind `/2fa`; the page, its
client and its menu entry were removed in 2026-12, because nobody but test accounts had
anything saved. On the server `private.two_factor_entries`, its vault secrets and its
four functions are still there and nothing in the web app calls them: dropping them is
destructive, so it is a separate decision (`supabase/migrations/ROLLBACK.md`). A space's
accounts keep their own two-factor keys and are unrelated to that table.

| Piece                                              | Where                                                        |
| -------------------------------------------------- | ------------------------------------------------------------ |
| Algorithm (Base32, HMAC-SHA-1, TOTP, `otpauth://`) | `packages/shared/src/totp.ts`                                |
| The home page's line: a key in, a code out         | `apps/web/src/two-factor/QuickCodeStrip.tsx`                 |
| QR reader, loaded with the first picture           | `apps/web/src/two-factor/qr-decode.ts`, `read-qr.ts`         |
| One step counter for every code on screen          | `apps/web/src/two-factor/totp-clock.ts`                      |
| Clipboard helper, shared with a space's accounts   | `apps/web/src/two-factor/clipboard.ts`                       |
| Clock check                                        | `apps/web/src/two-factor/clock-skew.ts`                      |
| Left on the server, unused                         | `supabase/migrations/20260903100000_two_factor_notebook.sql` |

## The algorithm is hand-written, synchronous, and dependency-free

Not `crypto.subtle`, and not an npm package. Browsers gate a clipboard write on
user activation, and Safari refuses one issued after an intervening promise — so
a code computed asynchronously lands nowhere while the interface says "copied".
That bug passes casual local testing and fails for a real person on a Mac.

So `generateTotp` finishes inside the click handler, before `writeText` is called, and
`packages/shared` keeps its zero runtime dependencies. `tests/totp.test.ts` pins the
implementation to RFC 6238's own published vectors, including one past 2038 that catches
a step counter truncated to 32 bits.

## Proving it

```bash
npx vitest run tests/totp.test.ts tests/quick-code-strip.test.tsx \
  tests/two-factor-key.test.ts tests/two-factor-qr.test.ts
```
