// node tests/space-folder-db/run.mjs --env=<file from `supabase status -o env`>
//
// Every proof runs twice with one check: with the old rule put back (it must break) and with the rule of
// the migrations (it must hold). SPACE_FOLDER_SABOTAGE=all keeps the old rule in both runs, so a green
// result with it would mean that the checks see nothing. SPACE_FOLDER_ONLY=<group>,… runs only those;
// SPACE_FOLDER_RESULT=<file> writes down which groups ran, for verdict.mjs. `landing` lays the migrations of
// the folder by itself and needs a database without them, so it never runs beside the others.
import { appendFileSync, writeFileSync } from 'node:fs';
import { closeAll, facts, results } from './lib.mjs';
import { auditProofs } from './audit.mjs';
import { channelProofs } from './channel.mjs';
import { epochProofs } from './epoch.mjs';
import { httpProofs } from './http.mjs';
import { itemProofs } from './items.mjs';
import { journalProofs } from './journal.mjs';
import { landingProofs } from './landing.mjs';
import { listProofs } from './list.mjs';
import { passProofs } from './passes.mjs';
import { priceProofs } from './price.mjs';
import { raceProofs } from './races.mjs';
import { renewalProofs } from './renewal.mjs';
import { rightsProofs } from './rights.mjs';
import { switchProofs } from './switch.mjs';
import { trashProofs } from './trash.mjs';
import { upkeepProofs } from './upkeep.mjs';
import { uploadProofs } from './uploads.mjs';
import { writerProofs } from './writers.mjs';

const groups = {
  landing: landingProofs,
  journal: journalProofs,
  writers: writerProofs,
  channel: channelProofs,
  epoch: epochProofs,
  rights: rightsProofs,
  passes: passProofs,
  list: listProofs,
  renewal: renewalProofs,
  upkeep: upkeepProofs,
  items: itemProofs,
  uploads: uploadProofs,
  trash: trashProofs,
  switch: switchProofs,
  audit: auditProofs,
  races: raceProofs,
  price: priceProofs,
  http: httpProofs
};
// A name with a mistake in it, or an empty choice, would be a green run that proved nothing.
const only = process.env.SPACE_FOLDER_ONLY?.split(',') ?? Object.keys(groups);
const unknown = only.filter(name => !Object.hasOwn(groups, name));
if (unknown.length) {
  console.error(
    `SPACE_FOLDER_ONLY: no group "${unknown.join('", "')}"; there are ${Object.keys(groups).join(', ')}`
  );
  process.exit(2);
}
const ran = [];
for (const [name, group] of Object.entries(groups)) {
  if (!only.includes(name)) continue;
  console.log(`\n== ${name}`);
  const before = results.length;
  await group();
  ran.push({ name, claims: results.slice(before).map(result => result.id) });
}
await closeAll();
const empty = ran.filter(group => !group.claims.length).map(group => group.name);
if (!ran.length || empty.length) {
  console.error(`No claim was judged${empty.length ? ` in ${empty.join(', ')}` : ''}`);
  process.exit(2);
}

const failed = results.filter(result => !result.ok);
console.log(`\n${results.length - failed.length} of ${results.length} claims hold`);
if (failed.length) console.log(`red: ${failed.map(result => result.id).join(', ')}`);
if (process.env.GITHUB_STEP_SUMMARY) {
  const cell = text =>
    String(text ?? '')
      .split('\n')[0]
      .replaceAll('|', '\\|')
      .slice(0, 400);
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    [
      '| | claim | with the old rule | with the new rule |',
      '| --- | --- | --- | --- |',
      ...results.map(
        result =>
          `| ${result.ok ? 'PASS' : 'FAIL'} ${result.id} | ${cell(result.claim)} | ${cell(result.old ?? '—')} | ${cell(result.error ?? result.new ?? 'holds')} |`
      ),
      '',
      ...facts.map(
        ({ name, value }) =>
          `- ${name}: ${cell(typeof value === 'string' ? value : JSON.stringify(value))}`
      )
    ].join('\n') + '\n'
  );
}
if (process.env.SPACE_FOLDER_RESULT) {
  writeFileSync(
    process.env.SPACE_FOLDER_RESULT,
    JSON.stringify({ groups: Object.keys(groups), ran, red: failed.map(result => result.id) })
  );
}
process.exit(failed.length ? 1 : 0);
