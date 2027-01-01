import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DRIVE_OAUTH_MODES,
  GEO_CODES,
  LANGUAGE_CODES,
  MATERIAL_CATEGORIES,
  MATERIAL_CLASSIFIER_VERSION,
  ROLE_PERMISSIONS,
  TEAM_BASE_ROLES,
  TEAM_CONNECTION_STATES,
  TEAM_CONTRACT_SETTINGS,
  TEAM_ERROR_CODES,
  TEAM_ACCOUNT_ERROR_CODES,
  TEAM_PROCESS_ERROR_CODES,
  TEAM_RETIREMENT_ERROR_CODES,
  TEAM_COMMERCIAL_ERROR_CODES,
  TEAM_CATALOG_RELIABILITY_ERROR_CODES,
  TEAM_CATALOG_MANAGER_ERROR_CODES,
  TEAM_CATALOG_POLISH_ERROR_CODES,
  TEAM_CATALOG_LINK_ERROR_CODES,
  TEAM_CATALOG_MUTATION_ERROR_CODES,
  TEAM_CATALOG_PUBLICATION_ERROR_CODES,
  RESTITCH_RECOVERY_ERROR_CODES,
  CATALOG_IMAGE_ERROR_CODES,
  GLOBAL_CATALOG_IMAGE_ERROR_CODES,
  CATALOG_VIDEO_R2_ERROR_CODES,
  LAUNCH_CREATIVE_ERROR_CODES,
  TEAM_TRANSLATION_ERROR_CODES,
  TEAM_ASSISTANT_ERROR_CODES,
  TEAM_DRIVE_STORAGE_ERROR_CODES,
  TEAM_CATALOG_HANG_ERROR_CODES,
  TEAM_BACKEND_REACH_ERROR_CODES,
  TEAM_SEAT_ERROR_CODES,
  TEAM_POOL_ERROR_CODES,
  TEAM_TRIAL_ERROR_CODES,
  CATALOG_IMAGE_POOL_ERROR_CODES,
  TEAM_PEOPLE_ERROR_CODES,
  SPACE_STORAGE_ERROR_CODES,
  SPACE_LIMIT_ERROR_CODES,
  TEAM_INVITATION_DELIVERY_STATES,
  TEAM_INVITATION_STATES,
  TEAM_MATERIAL_LIFECYCLES,
  TEAM_OPERATION_KINDS,
  TEAM_OPERATION_STATES,
  TEAM_PERMISSION_FLAGS,
  TEAM_ROLES,
  TRANSCRIPT_EXTENSIONS,
  TRANSCRIPT_INGEST_STATES
} from '../packages/shared/dist/types.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const defaultOutput = resolve(root, 'supabase/migrations/20260801090000_team_contract_seed.sql');
const defaultExtensionOutput = resolve(
  root,
  'supabase/migrations/20261202143000_account_error_codes.sql'
);
const defaultProcessExtensionOutput = resolve(
  root,
  'supabase/migrations/20261206139000_process_error_codes.sql'
);
const defaultPublicationExtensionOutput = resolve(
  root,
  'supabase/migrations/20261207179000_catalog_publication_error_codes.sql'
);
const defaultImageExtensionOutput = resolve(
  root,
  'supabase/migrations/20261206153000_catalog_image_error_codes.sql'
);
const defaultVideoExtensionOutput = resolve(
  root,
  'supabase/migrations/20261207194000_catalog_video_r2_error_codes.sql'
);
/** @type {Set<string>} */
const extensionCodes = new Set([
  ...TEAM_ACCOUNT_ERROR_CODES,
  ...TEAM_PROCESS_ERROR_CODES,
  ...TEAM_RETIREMENT_ERROR_CODES,
  ...TEAM_COMMERCIAL_ERROR_CODES,
  ...TEAM_CATALOG_RELIABILITY_ERROR_CODES,
  ...TEAM_CATALOG_MANAGER_ERROR_CODES,
  ...TEAM_CATALOG_POLISH_ERROR_CODES,
  ...TEAM_CATALOG_LINK_ERROR_CODES,
  ...TEAM_CATALOG_MUTATION_ERROR_CODES,
  ...TEAM_CATALOG_PUBLICATION_ERROR_CODES,
  ...RESTITCH_RECOVERY_ERROR_CODES,
  ...CATALOG_IMAGE_ERROR_CODES,
  ...GLOBAL_CATALOG_IMAGE_ERROR_CODES,
  ...CATALOG_VIDEO_R2_ERROR_CODES,
  // 062: a hand-written additive batch, like the global image codes.
  ...LAUNCH_CREATIVE_ERROR_CODES,
  // 063: transcript translation, hand-written the same way.
  ...TEAM_TRANSLATION_ERROR_CODES,
  // 064: credits and the launch assistant, hand-written the same way.
  ...TEAM_ASSISTANT_ERROR_CODES,
  // 2026-11-24: a full Google storage, hand-written the same way.
  ...TEAM_DRIVE_STORAGE_ERROR_CODES,
  // 072: a catalog that would hang says why, hand-written the same way.
  ...TEAM_CATALOG_HANG_ERROR_CODES,
  // Soty's own server not reached; hand-written (20261226800000), never part of the base seed.
  ...TEAM_BACKEND_REACH_ERROR_CODES,
  // 057: Soty spaces on R2, hand-written the same way.
  ...SPACE_STORAGE_ERROR_CODES,
  // Spaces on Soty storage per owner; hand-written (20261229400000), never part of the base seed.
  ...SPACE_LIMIT_ERROR_CODES,
  // 099: places of a space; hand-written (20270225050000), never part of the base seed.
  ...TEAM_SEAT_ERROR_CODES,
  // The pool of a team; hand-written (20270331090000), never part of the base seed.
  ...TEAM_POOL_ERROR_CODES,
  // 101: a team's plan and the trial; hand-written (20270423120000), never part of the base seed.
  ...TEAM_TRIAL_ERROR_CODES,
  // An empty picture pool; hand-written (20270428090000), never part of the base seed.
  ...CATALOG_IMAGE_POOL_ERROR_CODES,
  // The people of a team's plan; hand-written (20270430090000), never part of the base seed.
  ...TEAM_PEOPLE_ERROR_CODES
]);
const baselineErrorCodes = TEAM_ERROR_CODES.filter(code => !extensionCodes.has(code));
if (
  new Set(TEAM_ERROR_CODES).size !== TEAM_ERROR_CODES.length ||
  new Set(TEAM_ACCOUNT_ERROR_CODES).size !== TEAM_ACCOUNT_ERROR_CODES.length ||
  new Set(TEAM_PROCESS_ERROR_CODES).size !== TEAM_PROCESS_ERROR_CODES.length ||
  new Set(CATALOG_IMAGE_ERROR_CODES).size !== CATALOG_IMAGE_ERROR_CODES.length ||
  new Set(CATALOG_VIDEO_R2_ERROR_CODES).size !== CATALOG_VIDEO_R2_ERROR_CODES.length ||
  extensionCodes.size !==
    TEAM_ACCOUNT_ERROR_CODES.length +
      TEAM_PROCESS_ERROR_CODES.length +
      TEAM_RETIREMENT_ERROR_CODES.length +
      TEAM_COMMERCIAL_ERROR_CODES.length +
      TEAM_CATALOG_RELIABILITY_ERROR_CODES.length +
      TEAM_CATALOG_MANAGER_ERROR_CODES.length +
      TEAM_CATALOG_POLISH_ERROR_CODES.length +
      TEAM_CATALOG_LINK_ERROR_CODES.length +
      TEAM_CATALOG_MUTATION_ERROR_CODES.length +
      TEAM_CATALOG_PUBLICATION_ERROR_CODES.length +
      RESTITCH_RECOVERY_ERROR_CODES.length +
      CATALOG_IMAGE_ERROR_CODES.length +
      GLOBAL_CATALOG_IMAGE_ERROR_CODES.length +
      CATALOG_VIDEO_R2_ERROR_CODES.length +
      LAUNCH_CREATIVE_ERROR_CODES.length +
      TEAM_TRANSLATION_ERROR_CODES.length +
      TEAM_ASSISTANT_ERROR_CODES.length +
      TEAM_DRIVE_STORAGE_ERROR_CODES.length +
      TEAM_CATALOG_HANG_ERROR_CODES.length +
      TEAM_BACKEND_REACH_ERROR_CODES.length +
      SPACE_STORAGE_ERROR_CODES.length +
      SPACE_LIMIT_ERROR_CODES.length +
      TEAM_SEAT_ERROR_CODES.length +
      TEAM_POOL_ERROR_CODES.length +
      TEAM_TRIAL_ERROR_CODES.length +
      CATALOG_IMAGE_POOL_ERROR_CODES.length +
      TEAM_PEOPLE_ERROR_CODES.length
)
  fail('Duplicate team error code');

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function sqlLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function jsonLiteral(value) {
  return `${sqlLiteral(JSON.stringify(value))}::jsonb`;
}

function values(rows) {
  return rows.map(row => `  (${row.join(', ')})`).join(',\n');
}

function generatedSql() {
  const settings = {
    ...TEAM_CONTRACT_SETTINGS,
    driveOAuthModes: DRIVE_OAUTH_MODES,
    invitationStates: TEAM_INVITATION_STATES,
    invitationDeliveryStates: TEAM_INVITATION_DELIVERY_STATES,
    connectionStates: TEAM_CONNECTION_STATES,
    operationStates: TEAM_OPERATION_STATES,
    operationKinds: TEAM_OPERATION_KINDS,
    materialCategories: MATERIAL_CATEGORIES,
    materialLifecycles: TEAM_MATERIAL_LIFECYCLES,
    transcriptExtensions: TRANSCRIPT_EXTENSIONS,
    transcriptIngestStates: TRANSCRIPT_INGEST_STATES,
    materialClassifierVersion: MATERIAL_CLASSIFIER_VERSION
  };
  const roleRows = TEAM_ROLES.flatMap(role =>
    TEAM_PERMISSION_FLAGS.map(permission => [
      sqlLiteral(role),
      sqlLiteral(permission),
      ROLE_PERMISSIONS[role][permission] ? 'true' : 'false'
    ])
  );
  const settingRows = Object.entries(settings).map(([key, value]) => [
    sqlLiteral(key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`)),
    jsonLiteral(value)
  ]);

  return `-- GENERATED by scripts/generate-team-contract-sql.mjs. DO NOT EDIT BY HAND.
-- Canonical source: packages/shared/src/team/*.ts

create table public.team_contract_settings (
  key text primary key,
  value jsonb not null
);

create table public.team_roles (
  role text primary key,
  is_base_role boolean not null,
  constraint team_roles_value_check check (role in (${TEAM_ROLES.map(sqlLiteral).join(', ')}))
);

create table public.team_permissions (
  permission text primary key,
  constraint team_permissions_value_check check (
    permission in (${TEAM_PERMISSION_FLAGS.map(sqlLiteral).join(', ')})
  )
);

create table public.role_permissions (
  role text not null references public.team_roles(role) on delete restrict,
  permission text not null references public.team_permissions(permission) on delete restrict,
  allowed boolean not null,
  primary key (role, permission)
);

create table public.team_error_codes (
  code text primary key
);

create table public.geo_options (
  code text primary key,
  constraint geo_options_iso_alpha2 check (code ~ '^[A-Z]{2}$')
);

create table public.language_options (
  code text primary key,
  constraint language_options_bcp47_shape check (
    code ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'
  )
);

insert into public.team_contract_settings (key, value) values
${values(settingRows)};

insert into public.team_roles (role, is_base_role) values
${values(TEAM_ROLES.map(role => [sqlLiteral(role), /** @type {readonly string[]} */ (TEAM_BASE_ROLES).includes(role) ? 'true' : 'false']))};

insert into public.team_permissions (permission) values
${values(TEAM_PERMISSION_FLAGS.map(permission => [sqlLiteral(permission)]))};

insert into public.role_permissions (role, permission, allowed) values
${values(roleRows)};

insert into public.team_error_codes (code) values
${values(baselineErrorCodes.map(code => [sqlLiteral(code)]))};

insert into public.geo_options (code) values
${values(GEO_CODES.map(code => [sqlLiteral(code)]))};

insert into public.language_options (code) values
${values(LANGUAGE_CODES.map(code => [sqlLiteral(code)]))};

alter table public.team_contract_settings enable row level security;
alter table public.team_contract_settings force row level security;
alter table public.team_roles enable row level security;
alter table public.team_roles force row level security;
alter table public.team_permissions enable row level security;
alter table public.team_permissions force row level security;
alter table public.role_permissions enable row level security;
alter table public.role_permissions force row level security;
alter table public.team_error_codes enable row level security;
alter table public.team_error_codes force row level security;
alter table public.geo_options enable row level security;
alter table public.geo_options force row level security;
alter table public.language_options enable row level security;
alter table public.language_options force row level security;

revoke all on table public.team_contract_settings from public, anon, authenticated;
revoke all on table public.team_roles from public, anon, authenticated;
revoke all on table public.team_permissions from public, anon, authenticated;
revoke all on table public.role_permissions from public, anon, authenticated;
revoke all on table public.team_error_codes from public, anon, authenticated;
revoke all on table public.geo_options from public, anon, authenticated;
revoke all on table public.language_options from public, anon, authenticated;

comment on table public.team_contract_settings is
  'Generated Soty team contract settings; regenerate from shared TypeScript.';
`;
}

function generatedExtensionSql() {
  return `-- GENERATED by scripts/generate-team-contract-sql.mjs. DO NOT EDIT BY HAND.
-- Additive 038 contract extension; the applied base seed remains immutable.
begin;
insert into public.team_error_codes (code) values
${values(TEAM_ACCOUNT_ERROR_CODES.map(code => [sqlLiteral(code)]))}
on conflict (code) do nothing;
commit;
`;
}

const args = process.argv.slice(2);
let check = false;
let output = defaultOutput;
let extensionOutput = defaultExtensionOutput;
let processExtensionOutput = defaultProcessExtensionOutput;
let imageExtensionOutput = defaultImageExtensionOutput;
let publicationExtensionOutput = defaultPublicationExtensionOutput;
let videoExtensionOutput = defaultVideoExtensionOutput;
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === '--check') check = true;
  else if (args[index] === '--output' && args[index + 1]) output = resolve(args[++index]);
  else if (args[index] === '--extension-output' && args[index + 1])
    extensionOutput = resolve(args[++index]);
  else if (args[index] === '--process-extension-output' && args[index + 1])
    processExtensionOutput = resolve(args[++index]);
  else if (args[index] === '--image-extension-output' && args[index + 1])
    imageExtensionOutput = resolve(args[++index]);
  else if (args[index] === '--publication-extension-output' && args[index + 1])
    publicationExtensionOutput = resolve(args[++index]);
  else if (args[index] === '--video-extension-output' && args[index + 1])
    videoExtensionOutput = resolve(args[++index]);
  else fail(`Unknown argument: ${args[index]}`);
}

function checkCurrent(path, expected) {
  let current = '';
  try {
    current = readFileSync(path, 'utf8');
  } catch {
    fail(`Generated team contract is out of date: ${path}`);
  }
  // CRLF checkouts are equivalent to canonical LF on all supported platforms.
  if (current.replaceAll('\r\n', '\n') !== expected)
    fail(`Generated team contract is out of date: ${path}`);
}

// This code is installed atomically with its feature fences. Check the narrow
// catalog insert without regenerating the cutover body or any applied seed.
const retirementPath = resolve(root, 'supabase/migrations/20261207090000_retire_translation.sql');
const retirementSql = readFileSync(retirementPath, 'utf8');
const retirementInsert =
  /insert into public\.team_error_codes\s*\(code\)\s+values\s+([\s\S]*?)on conflict/iu.exec(
    retirementSql
  )?.[1] ?? '';
const retirementCodes = [...retirementInsert.matchAll(/\('([^']+)'\)/gu)].map(match => match[1]);
if (JSON.stringify(retirementCodes) !== JSON.stringify([...TEAM_RETIREMENT_ERROR_CODES]))
  fail('Retirement error catalog is out of date: ' + retirementPath);

// 063: the translation codes are a hand-written additive batch; check it, never rewrite it.
const translationPath = resolve(
  root,
  'supabase/migrations/20261222112000_translation_error_codes.sql'
);
const translationInsert =
  /insert into public\.team_error_codes\s*\(code\)\s+values\s+([\s\S]*?)on conflict/iu.exec(
    readFileSync(translationPath, 'utf8')
  )?.[1] ?? '';
const translationCodes = [...translationInsert.matchAll(/\('([^']+)'\)/gu)].map(match => match[1]);
if (JSON.stringify(translationCodes) !== JSON.stringify([...TEAM_TRANSLATION_ERROR_CODES]))
  fail('Translation error catalog is out of date: ' + translationPath);

const commercialPath = resolve(
  root,
  'supabase/migrations/20261207110000_commercial_access_guards.sql'
);
const commercialSql = readFileSync(commercialPath, 'utf8');
const commercialInsert =
  /insert into public\.team_error_codes\s*\(code\)\s+values\s+([\s\S]*?)on conflict/iu.exec(
    commercialSql
  )?.[1] ?? '';
const commercialCodes = [...commercialInsert.matchAll(/\('([^']+)'\)/gu)].map(match => match[1]);
if (JSON.stringify(commercialCodes) !== JSON.stringify([...TEAM_COMMERCIAL_ERROR_CODES]))
  fail('Commercial error catalog is out of date: ' + commercialPath);

const catalogReliabilityPath = resolve(
  root,
  'supabase/migrations/20261207132000_catalog_reliability_error_codes.sql'
);
const catalogReliabilitySql = readFileSync(catalogReliabilityPath, 'utf8');
const catalogReliabilityInsert =
  /insert into public\.team_error_codes\s*\(code\)\s+values\s+([\s\S]*?)on conflict/iu.exec(
    catalogReliabilitySql
  )?.[1] ?? '';
const catalogReliabilityCodes = [...catalogReliabilityInsert.matchAll(/\('([^']+)'\)/gu)].map(
  match => match[1]
);
if (
  JSON.stringify(catalogReliabilityCodes) !==
  JSON.stringify([...TEAM_CATALOG_RELIABILITY_ERROR_CODES])
)
  fail('Catalog reliability error catalog is out of date: ' + catalogReliabilityPath);

const catalogManagerPath = resolve(
  root,
  'supabase/migrations/20261207138100_catalog_command_codes.sql'
);
const catalogManagerSql = readFileSync(catalogManagerPath, 'utf8');
const catalogManagerInsert =
  /insert into public\.team_error_codes\s*\(code\)\s+values\s+([\s\S]*?)on conflict/iu.exec(
    catalogManagerSql
  )?.[1] ?? '';
const catalogManagerCodes = [...catalogManagerInsert.matchAll(/\('([^']+)'\)/gu)].map(
  match => match[1]
);
if (JSON.stringify(catalogManagerCodes) !== JSON.stringify([...TEAM_CATALOG_MANAGER_ERROR_CODES]))
  fail('Catalog command error catalog is out of date: ' + catalogManagerPath);

const catalogPolishPath = resolve(
  root,
  'supabase/migrations/20261207139000_catalog_claim_quarantine.sql'
);
const catalogPolishSql = readFileSync(catalogPolishPath, 'utf8');
const catalogPolishInsert =
  /insert into public\.team_error_codes\s*\(code\)\s+values\s+([\s\S]*?)on conflict/iu.exec(
    catalogPolishSql
  )?.[1] ?? '';
const catalogPolishCodes = [...catalogPolishInsert.matchAll(/\('([^']+)'\)/gu)].map(
  match => match[1]
);
if (JSON.stringify(catalogPolishCodes) !== JSON.stringify([...TEAM_CATALOG_POLISH_ERROR_CODES]))
  fail('Catalog polish error catalog is out of date: ' + catalogPolishPath);

const linkPath = resolve(root, 'supabase/migrations/20261207140000_material_share_intents.sql');
const linkInsert =
  /insert into public\.team_error_codes\s*\(code\)\s+values\s+([\s\S]*?)on conflict/iu.exec(
    readFileSync(linkPath, 'utf8')
  )?.[1] ?? '';
const linkCodes = [...linkInsert.matchAll(/\('([^']+)'\)/gu)].map(match => match[1]);
if (JSON.stringify(linkCodes) !== JSON.stringify([...TEAM_CATALOG_LINK_ERROR_CODES]))
  fail('Material link error catalog is out of date: ' + linkPath);

// The applied actor-bound mutation batch is a fixed, single-code catalog.
const mutationPath = resolve(
  root,
  'supabase/migrations/20261207143000_catalog_actor_bound_mutations.sql'
);
const mutationInsert =
  /insert into public\.team_error_codes\s*\(code\)\s+values\s+([\s\S]*?)on conflict/iu.exec(
    readFileSync(mutationPath, 'utf8')
  )?.[1] ?? '';
const mutationCodes = [...mutationInsert.matchAll(/\('([^']+)'\)/gu)].map(match => match[1]);
if (JSON.stringify(mutationCodes) !== JSON.stringify([...TEAM_CATALOG_MUTATION_ERROR_CODES]))
  fail('Historical catalog mutation error catalog is out of date: ' + mutationPath);

const next = generatedSql();
const extension = generatedExtensionSql();
const processExtension = `-- GENERATED by scripts/generate-team-contract-sql.mjs. DO NOT EDIT BY HAND.
-- Additive 036 process recovery codes; applied contract migrations remain immutable.
begin;
insert into public.team_error_codes (code) values
${values(TEAM_PROCESS_ERROR_CODES.map(code => [sqlLiteral(code)]))}
on conflict (code) do nothing;
commit;
`;
const imageExtension = `-- GENERATED by scripts/generate-team-contract-sql.mjs. DO NOT EDIT BY HAND.
-- Additive 045 image codes; applied contract migrations remain immutable.
begin;
insert into public.team_error_codes (code) values
${values(CATALOG_IMAGE_ERROR_CODES.map(code => [sqlLiteral(code)]))}
on conflict (code) do nothing;
commit;
`;
const publicationExtension = `-- GENERATED by scripts/generate-team-contract-sql.mjs. DO NOT EDIT BY HAND.
-- Additive 047 publication codes; all previously applied contract batches remain immutable.
begin;
insert into public.team_error_codes (code) values
${values(TEAM_CATALOG_PUBLICATION_ERROR_CODES.map(code => [sqlLiteral(code)]))}
on conflict (code) do nothing;
commit;
`;
const videoExtension = `-- GENERATED by scripts/generate-team-contract-sql.mjs. DO NOT EDIT BY HAND.
-- Additive 050 catalog video R2 codes; all previously applied contract batches remain immutable.
begin;
insert into public.team_error_codes (code) values
${values(CATALOG_VIDEO_R2_ERROR_CODES.map(code => [sqlLiteral(code)]))}
on conflict (code) do nothing;
commit;
`;
if (check) {
  checkCurrent(output, next);
  checkCurrent(extensionOutput, extension);
  checkCurrent(processExtensionOutput, processExtension);
  checkCurrent(imageExtensionOutput, imageExtension);
  checkCurrent(publicationExtensionOutput, publicationExtension);
  checkCurrent(videoExtensionOutput, videoExtension);
  process.stdout.write(`Team contract is current: ${output} + ${extensionOutput}\n`);
} else {
  // Applied migration identity is immutable. An explicit temporary --output can
  // render the baseline for tooling/tests; normal generation never rewrites it.
  if (output === defaultOutput) checkCurrent(defaultOutput, next);
  else writeFileSync(output, next);
  if (extensionOutput === defaultExtensionOutput && existsSync(extensionOutput))
    checkCurrent(extensionOutput, extension);
  else writeFileSync(extensionOutput, extension);
  // Once created, this migration is a fixed batch too. Future codes need a new
  // additive migration rather than silently rewriting this applied catalog.
  if (
    processExtensionOutput === defaultProcessExtensionOutput &&
    existsSync(processExtensionOutput)
  )
    checkCurrent(processExtensionOutput, processExtension);
  else writeFileSync(processExtensionOutput, processExtension);
  if (imageExtensionOutput === defaultImageExtensionOutput && existsSync(imageExtensionOutput))
    checkCurrent(imageExtensionOutput, imageExtension);
  else writeFileSync(imageExtensionOutput, imageExtension);
  if (
    publicationExtensionOutput === defaultPublicationExtensionOutput &&
    existsSync(publicationExtensionOutput)
  )
    checkCurrent(publicationExtensionOutput, publicationExtension);
  else writeFileSync(publicationExtensionOutput, publicationExtension);
  if (videoExtensionOutput === defaultVideoExtensionOutput && existsSync(videoExtensionOutput))
    checkCurrent(videoExtensionOutput, videoExtension);
  else writeFileSync(videoExtensionOutput, videoExtension);
  process.stdout.write(
    `Team contract extensions: ${extensionOutput} + ${processExtensionOutput}\n`
  );
}
