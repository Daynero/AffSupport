// Which build the owned bundle is now, and whether its signature still holds.
import { execFileSync } from 'node:child_process';
import { app, release } from './_state.mjs';

let signature;
try {
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], { stdio: 'pipe' });
  signature = 'valid';
} catch (error) {
  signature = `invalid: ${String(/** @type {{stderr?: unknown}} */ (error).stderr).slice(0, 300)}`;
}
console.log(JSON.stringify({ bundleBuildId: release().buildId, signature }));
