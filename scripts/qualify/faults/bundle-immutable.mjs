// Makes the owned bundle unreplaceable without an authorization prompt.
import { execFileSync } from 'node:child_process';
import { app } from './_state.mjs';

execFileSync('/usr/bin/chflags', ['uchg', app]);
console.log(
  execFileSync('/bin/ls', ['-ldO', app], { encoding: 'utf8' })
    .trim()
    .replace(/\/Users\/[^/]+/u, '~')
);
