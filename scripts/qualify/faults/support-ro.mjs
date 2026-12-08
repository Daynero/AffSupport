// The agent can no longer write its state: the flush before an install must fail.
import { chmodSync, statSync } from 'node:fs';
import { support } from './_state.mjs';

chmodSync(support, 0o500);
console.log(
  JSON.stringify({ support: 'read-only', mode: (statSync(support).mode & 0o777).toString(8) })
);
