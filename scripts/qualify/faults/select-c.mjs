// Makes the fixture serve its second descriptor (C) from now on.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { state } from './_state.mjs';

writeFileSync(path.join(state, '.select'), '1\n');
console.log(JSON.stringify({ fixtureNowServes: 'index 1 (C)' }));
