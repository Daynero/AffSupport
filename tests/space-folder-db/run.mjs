// node tests/space-folder-db/run.mjs --env=<file from `supabase status -o env`>
//
// Every proof runs twice with one check: with the old rule put back (it must break) and with the rule of
// the migrations (it must hold). SPACE_FOLDER_SABOTAGE=all keeps the old rule in both runs, so a green
// result with it would mean that the checks see nothing. SPACE_FOLDER_ONLY=<group>,… runs only those.
import { appendFileSync } from 'node:fs';
import { closeAll, facts, results } from './lib.mjs';
import { channelProofs } from './channel.mjs';
import { epochProofs } from './epoch.mjs';
import { journalProofs } from './journal.mjs';
import { passProofs } from './passes.mjs';
import { priceProofs } from './price.mjs';
import { raceProofs } from './races.mjs';
import { rightsProofs } from './rights.mjs';
import { writerProofs } from './writers.mjs';

const groups = {
  journal: journalProofs,
  writers: writerProofs,
  channel: channelProofs,
  epoch: epochProofs,
  rights: rightsProofs,
  passes: passProofs,
  races: raceProofs,
  price: priceProofs
};
const only = process.env.SPACE_FOLDER_ONLY?.split(',');
for (const [name, group] of Object.entries(groups)) {
  if (only && !only.includes(name)) continue;
  console.log(`\n== ${name}`);
  await group();
}
await closeAll();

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
process.exit(failed.length ? 1 : 0);
