import { PRODUCT_VERSION } from '@video-compressor/shared';

/**
 * The release these news belong to. Null while it is being made: its number is the build's own.
 * The release that ships them writes its number here, or the first hotfix, which brings no news,
 * would show them as its own.
 */
const RELEASE: string | null = '1.8.8';
export const newsVersion = () => RELEASE ?? PRODUCT_VERSION;
