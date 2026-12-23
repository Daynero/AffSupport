import '@video-compressor/shared';

declare module '@video-compressor/shared' {
  interface TeamAccountSummary {
    /** Whether the account has a 2FA key. The key itself is never part of the list. */
    hasTwoFactor?: boolean;
  }
}
