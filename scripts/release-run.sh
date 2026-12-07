#!/bin/zsh
# Starts or drives a release from this checkout, with the release machine's environment.
#
# Usage: scripts/release-run.sh start|status|report|resume|cancel|preflight ... (as `npm run release --`)
#
# This replaces the per-release copies of release/automation/run-release.sh, each of
# which hard-coded a checkout, a backend plan and a niceness, and one of which (1.8.1)
# existed only to `cd` into a worktree whose dependencies matched. The runner finds
# such a worktree itself now; what is left is the environment:
#   - release/automation/release-runner.env and the signing env, from the main checkout;
#   - SOTY_RELEASE_BACKEND_PLAN, if the caller set it (or --backend-plan <file> first);
#   - BETA_BRANCH, origin/beta unless set;
#   - priority. A release in exclusive (night) mode -- the default -- runs unniced and
#     the worker lowers itself to nice 5 (SOTY_RELEASE_NICE), so the Mac stays usable
#     but the release gets the machine. SOTY_RELEASE_EXCLUSIVE=0 restores nice 15.
set -e
here=${0:A:h:h}
cd "$here"
main=$(git rev-parse --path-format=absolute --git-common-dir)
main=${main:h}
if [[ "${1:-}" == "--backend-plan" ]]; then
  export SOTY_RELEASE_BACKEND_PLAN="${2:A}"
  shift 2
fi
set -a
. "$main/release/automation/release-runner.env"
set +a
signing="$HOME/Library/Application Support/Soty/signing/release-signing.env"
[[ -r "$signing" ]] && . "$signing"
export BETA_BRANCH="${BETA_BRANCH:-origin/beta}"
# Run state stays in one place whichever checkout starts the run.
export SOTY_RELEASE_RUNNER_DIR="${SOTY_RELEASE_RUNNER_DIR:-$main/release/automation}"
if [[ "${SOTY_RELEASE_EXCLUSIVE:-1}" == "0" ]]; then
  exec nice -n 15 npm run --silent release -- "$@"
fi
exec npm run --silent release -- "$@"
