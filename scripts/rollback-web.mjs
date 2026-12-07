#!/usr/bin/env node
import { pathToFileURL } from 'node:url';

/**
 * Feature 051: the command people reach for under pressure goes to the one
 * rollback that knows where production came from: production -- site and the
 * signed agent channel together -- returns to the previous promoted build. The
 * direct rollback that used to live here uploaded to production and recorded
 * nothing in the channel; it was removed after 1.8.1 (one writer of web bytes).
 */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { main } = await import('./release-channel.mjs');
  process.exitCode = await main([
    'rollback',
    ...process.argv.slice(2).filter(arg => arg === '--confirm' || arg === '--json')
  ]);
}
