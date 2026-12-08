/**
 * The hosted halves of a qualification, by file name.
 *
 * Both are dispatched by name, so both must be on the default branch -- what the
 * release preflight checks before it promises a qualification. This file imports
 * nothing, so that asking for the names costs nothing and starts nothing.
 */
export const QUALIFY_WORKFLOWS = Object.freeze({
  builds: 'qualify-fixture-builds.yml',
  scenarios: 'qualify-macos-updates.yml'
});
