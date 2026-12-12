// Undoes support-ro.mjs.
import { chmodSync, statSync } from 'node:fs';
import { support } from './_state.mjs';

chmodSync(support, 0o700);
console.log(
  JSON.stringify({ support: 'restored', mode: (statSync(support).mode & 0o777).toString(8) })
);
