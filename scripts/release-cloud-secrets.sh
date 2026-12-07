#!/bin/zsh
# One-time setup of the hosted Mac build. Run by the owner, by hand, on the
# release machine -- never by an agent and never in CI.
#
# A release needs only step 3 of this (`--only=inputs`). The hosted build is
# asked for the app alone and is given no secret: the Developer ID signature,
# the notarization and the disk image are made on the release machine
# (scripts/finish-mac-package.sh). Steps 1 and 2 are for a hosted build that
# signs on GitHub instead (`trust=developer-id`) -- a path the runner does not
# ask for and no run has proved, kept for the day the owner decides the
# identity may live in GitHub.
#
#   zsh scripts/release-cloud-secrets.sh            everything, with one question before any change
#   zsh scripts/release-cloud-secrets.sh --dry-run  say what would be done and stop
#
# What it does, in this order, and nothing else:
#
#   1. GitHub Environment `release`, admitting only the branches named here
#      (`main`, plus each `--allow-branch NAME`). The signing secrets live in
#      that environment, so only a workflow run on one of those branches can
#      read them.
#   2. Secrets, into that environment:
#        the Developer ID Application certificate with its key, as a .p12
#        made for this purpose with a fresh random password;
#        the notary's credentials -- an App Store Connect API key, or an Apple
#        ID with an app-specific password. They are checked against Apple
#        before they are stored.
#   3. The approved runtime inputs of both Mac targets, as assets of the
#      release named in packaging/macos/cloud-inputs.json, after proving they
#      are the pinned bytes.
#
# What it never does: print a secret, write one into the repository, hand one
# to GitHub or to openssl as a command-line argument, or keep one on disk after
# it returns. Everything secret lives in a private temporary directory that is
# removed on exit, whatever happened. (`security` accepts a password only as an
# argument; the ones it is given here are random, used once on this machine and
# stored nowhere -- the password that goes to GitHub is not among them. An
# Apple ID's app-specific password is the one exception: `notarytool` takes it
# only as an argument or from a terminal, so the check against Apple shows it
# to this machine's process list for the second the check lasts. An API key
# is checked from its file and has no such moment; prefer it.)
# The release-manifest key and the updater seed are not touched and
# do not go to GitHub at all: the hosted build does not need them, and with
# them here a leaked environment cannot sign what installed copies trust.
#
# Options:
#   --dry-run              show the plan, change nothing
#   --only=environment     only step 1
#   --only=secrets         only steps 1 and 2
#   --only=inputs          only step 3
#   --allow-branch NAME    also admit this branch (repeatable); for a test branch
#   --p12 FILE             use this .p12 (exported from Keychain Access) instead
#                          of exporting from the login keychain
#   --inputs-root DIR      the checkout that holds release/inputs* (default: here)
#   --notary-key FILE      the App Store Connect API key (.p8) for notarization,
#   --notary-key-id ID     with its Key ID and Issuer ID: all three or none.
#   --notary-issuer UUID   Given, the notary is not asked about. (A profile saved
#                          by `notarytool store-credentials` cannot be given
#                          instead: its keychain item is in a private format that
#                          has changed between Xcode versions, and Apple's advice
#                          for a build machine is an API key.)
#   --yes                  do not ask "continue?" before starting. Accepted when
#                          nothing is left to ask: with --only=inputs, with
#                          --only=environment, or when the notary key is given by
#                          the three options above and the identity comes from
#                          the keychain. macOS still asks for the keychain
#                          password before it exports a private key; that
#                          question is not this script's to skip.
set -euo pipefail
umask 077

ENVIRONMENT=release
SIGNING_SECRETS=(MACOS_CERTIFICATE_P12 MACOS_CERTIFICATE_PASSWORD)
NOTARY_API_KEY_SECRETS=(MACOS_NOTARY_KEY_P8 MACOS_NOTARY_KEY_ID MACOS_NOTARY_ISSUER_ID)
NOTARY_APPLE_ID_SECRETS=(MACOS_NOTARY_APPLE_ID MACOS_NOTARY_TEAM_ID MACOS_NOTARY_PASSWORD)

fail() { print -u2 -- "$1"; exit 1; }
say() { print -- "$1"; }

[[ "${GITHUB_ACTIONS:-}" != true ]] || fail "Цей скрипт запускає власник на своєму Mac, не CI."
cd "${0:A:h}/.."

dry_run=0; only=all; p12_file=; inputs_root="$PWD"; branches=(main); assume_yes=0
notary_key=; notary_key_id=; notary_issuer=
while (( $# )); do
  case "$1" in
    --dry-run) dry_run=1 ;;
    --yes) assume_yes=1 ;;
    --only=environment|--only=secrets|--only=inputs) only=${1#--only=} ;;
    --allow-branch) shift; [[ -n "${1:-}" ]] || fail "--allow-branch потребує назви гілки."; branches+=("$1") ;;
    --p12) shift; [[ -f "${1:-}" ]] || fail "--p12: файл не знайдено."; p12_file=${1:A} ;;
    --inputs-root) shift; [[ -d "${1:-}" ]] || fail "--inputs-root: теку не знайдено."; inputs_root=${1:A} ;;
    --notary-key) shift; [[ -f "${1:-}" ]] || fail "--notary-key: файл .p8 не знайдено."; notary_key=${1:A} ;;
    --notary-key-id) shift; notary_key_id=${1:-} ;;
    --notary-issuer) shift; notary_issuer=${1:-} ;;
    *) fail "Невідомий параметр: $1" ;;
  esac
  shift
done
for branch in "${branches[@]}"; do
  [[ "$branch" =~ '^[A-Za-z0-9._/-]{1,100}$' ]] || fail "Назва гілки має недопустимі символи: $branch"
done

notary_given=0
if [[ -n "$notary_key$notary_key_id$notary_issuer" ]]; then
  [[ -n "$notary_key" && -n "$notary_key_id" && -n "$notary_issuer" ]] \
    || fail "Ключ нотаризації задається трьома параметрами разом: --notary-key, --notary-key-id, --notary-issuer."
  [[ "$notary_key_id" =~ '^[A-Za-z0-9]{8,20}$' ]] || fail "--notary-key-id: очікується Key ID (зазвичай 10 літер і цифр)."
  [[ "$notary_issuer" =~ '^[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$' ]] || fail "--notary-issuer: очікується Issuer ID у форматі UUID."
  notary_given=1
fi

for tool in gh node security xcrun /usr/bin/openssl base64; do
  command -v "$tool" >/dev/null || fail "Не знайдено $tool."
done
gh auth status >/dev/null 2>&1 || fail "gh не авторизований. Виконай: gh auth login"
repo=$(gh repo view --json nameWithOwner --jq .nameWithOwner)
[[ "$repo" == */* ]] || fail "Не вдалося визначити репозиторій."

# Questions are asked on the terminal when there is one. Without one -- the
# script was started from somewhere that cannot type back -- a system dialog is
# used instead, so a password is never read from a pipe or echoed into a log.
#
# What a dialog shows travels to it as arguments. It used to travel in an
# environment variable read with `system attribute`, which hands AppleScript the
# bytes in the system's legacy encoding: a question in Ukrainian arrived as
# unreadable characters, and the owner was asked "1 or 2" in a line nobody could
# read. Arguments arrive as the UTF-8 they are.
DIALOG_TITLE='Soty: хмарна збірка'
ask() { # ask <prompt> [secret]
  local prompt=$1 secret=${2:-} answer
  if [[ -t 0 ]]; then
    if [[ -n "$secret" ]]; then read -rs "answer?$prompt: "; print -u2; else read -r "answer?$prompt: "; fi
  else
    answer=$(osascript -e 'on run argv' \
      -e "text returned of (display dialog (item 1 of argv) default answer \"\" ${secret:+with hidden answer} with title (item 2 of argv))" \
      -e 'end run' -- "$prompt" "$DIALOG_TITLE") \
      || fail "Скасовано."
  fi
  # A pasted answer brings its line ending with it, and often a space.
  answer=${answer//$'\r'/}; answer=${answer//$'\n'/}
  if [[ -z "$secret" ]]; then
    while [[ "$answer" == [[:space:]]* ]]; do answer=${answer#?}; done
    while [[ "$answer" == *[[:space:]] ]]; do answer=${answer%?}; done
  fi
  print -r -- "$answer"
}
confirm() { # confirm <question>
  local answer
  if [[ -t 0 ]]; then read -r "answer?$1 [y/N]: "; [[ "$answer" == [yY] ]]
  else
    answer=$(osascript -e 'on run argv' \
      -e 'button returned of (display dialog (item 1 of argv) buttons {item 3 of argv, item 4 of argv} default button 1 with title (item 2 of argv))' \
      -e 'end run' -- "$1" "$DIALOG_TITLE" "Ні" "Так" 2>/dev/null) || return 1
    [[ "$answer" == "Так" ]]
  fi
}

do_environment=0; do_secrets=0; do_inputs=0
case "$only" in
  all) do_environment=1; do_secrets=1; do_inputs=1 ;;
  environment) do_environment=1 ;;
  secrets) do_environment=1; do_secrets=1 ;;
  inputs) do_inputs=1 ;;
esac

say "Репозиторій: $repo"
say "План:"
(( do_environment )) && say "  1. Environment «$ENVIRONMENT»: дозволені гілки — ${(j:, :)branches}."
(( do_secrets )) && say "  2. Секрети в Environment «$ENVIRONMENT»: ${(j:, :)SIGNING_SECRETS} і один набір нотаризації$( (( notary_given )) && print -n -- " (ключ App Store Connect $notary_key_id, заданий параметрами)")."
(( do_inputs )) && say "  3. Входи Mac (arm64, x64) → асети релізу з packaging/macos/cloud-inputs.json."
say "Ключ маніфесту і seed оновлювача НЕ передаються."
# `--yes` is for a run that has nothing left to ask. One that will still ask for
# a password or a choice has somebody in front of it, and asks them this too.
if (( assume_yes && do_secrets )); then
  (( notary_given )) || fail "--yes із секретами потребує ключа нотаризації в параметрах: --notary-key, --notary-key-id, --notary-issuer."
  [[ -z "$p12_file" ]] || fail "--yes несумісний із --p12: пароль файлу однаково треба ввести."
fi
if (( dry_run )); then say "--dry-run: нічого не змінено."; exit 0; fi
(( assume_yes )) || confirm "Продовжити?" || fail "Скасовано. Нічого не змінено."

work=$(mktemp -d "${TMPDIR:-/tmp}/soty-cloud-setup.XXXXXX")
check_keychain="$work/check.keychain-db"
cleanup() {
  security delete-keychain "$check_keychain" 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT
# An interrupt ends the script (and so runs the cleanup); it does not carry on.
trap 'exit 130' INT TERM

# A value goes to GitHub on standard input: never as an argument, which any
# process on this machine could read while the command runs.
set_secret() { # set_secret <NAME> < value
  gh secret set "$1" --env "$ENVIRONMENT" --repo "$repo" >/dev/null || fail "Не вдалося записати секрет $1."
  say "  записано: $1"
}

if (( do_environment )); then
  say "→ Environment «$ENVIRONMENT»"
  print -r -- '{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}' \
    | gh api --method PUT "repos/$repo/environments/$ENVIRONMENT" --input - >/dev/null \
    || fail "Не вдалося створити Environment."
  existing=(${(f)"$(gh api "repos/$repo/environments/$ENVIRONMENT/deployment-branch-policies" --jq '.branch_policies[].name')"})
  for branch in "${branches[@]}"; do
    if (( ${existing[(Ie)$branch]} )); then say "  гілка вже дозволена: $branch"; continue; fi
    print -r -- "{\"name\":\"$branch\",\"type\":\"branch\"}" \
      | gh api --method POST "repos/$repo/environments/$ENVIRONMENT/deployment-branch-policies" --input - >/dev/null \
      || fail "Не вдалося дозволити гілку $branch."
    say "  дозволено гілку: $branch"
  done
  for branch in "${existing[@]}"; do
    (( ${branches[(Ie)$branch]} )) || say "  УВАГА: дозволена ще й гілка «$branch». Якщо вона більше не потрібна — прибери її в Settings → Environments → $ENVIRONMENT."
  done
fi

if (( do_secrets )); then
  say "→ Сертифікат Developer ID"
  p12_password=$(/usr/bin/openssl rand -hex 24)
  if [[ -n "$p12_file" ]]; then
    source_password=$(ask "Пароль файлу .p12" secret)
    SOTY_IN="$source_password" /usr/bin/openssl pkcs12 -in "$p12_file" -passin env:SOTY_IN -nodes -out "$work/bundle.pem" 2>/dev/null \
      || fail "Не вдалося відкрити .p12: перевір пароль."
    unset source_password
    identity_hash=$(/usr/bin/openssl x509 -in "$work/bundle.pem" -noout -fingerprint -sha1 2>/dev/null | sed -e 's/^.*=//' -e 's/://g')
  else
    found=(${(f)"$(security find-identity -v -p codesigning | grep '"Developer ID Application: ' || true)"})
    (( ${#found} == 1 )) || fail "У keychain має бути рівно один дійсний сертифікат «Developer ID Application», знайдено ${#found}. Експортуй потрібний у Keychain Access і передай --p12 ФАЙЛ."
    identity_hash=$(print -r -- "${found[1]}" | awk '{print $2}')
    say "  macOS зараз попросить пароль keychain для експорту ключа (можливо, кілька разів)."
    export_password=$(/usr/bin/openssl rand -hex 24)
    security export -k "$HOME/Library/Keychains/login.keychain-db" -t identities -f pkcs12 -P "$export_password" -o "$work/all.p12" \
      || fail "Експорт із keychain не вдався або скасований."
    SOTY_IN="$export_password" /usr/bin/openssl pkcs12 -in "$work/all.p12" -passin env:SOTY_IN -nodes -out "$work/bundle.pem" 2>/dev/null \
      || fail "Не вдалося прочитати експорт keychain."
    rm -f "$work/all.p12"; unset export_password
  fi
  # Exactly one certificate and the key that is its own: nothing else the
  # keychain holds leaves this machine.
  described=(${(f)"$(node scripts/release-cloud-identity.mjs "$work/bundle.pem" "$identity_hash" "$work/certificate.pem" "$work/key.pem")"}) \
    || fail "У експорті немає сертифіката Developer ID Application з його ключем."
  rm -f "$work/bundle.pem"
  # Two archives of the same pair: one to store, under the password that goes
  # to GitHub, and one to try out here under a password that is thrown away.
  # `security` reads a password only from its arguments, and the stored one is
  # never given to it.
  check_password=$(/usr/bin/openssl rand -hex 24)
  for made in "identity:$p12_password" "check:$check_password"; do
    SOTY_OUT="${made#*:}" /usr/bin/openssl pkcs12 -export -inkey "$work/key.pem" -in "$work/certificate.pem" \
      -name "${described[1]}" -passout env:SOTY_OUT -out "$work/${made%%:*}.p12" 2>/dev/null \
      || fail "Не вдалося зібрати .p12."
  done
  rm -f "$work/key.pem" "$work/certificate.pem"
  # The same question the hosted runner will ask: does this pair, alone, give
  # a keychain one valid Developer ID Application identity?
  security create-keychain -p "$check_password" "$check_keychain"
  security unlock-keychain -p "$check_password" "$check_keychain"
  security import "$work/check.p12" -k "$check_keychain" -f pkcs12 -P "$check_password" -T /usr/bin/codesign >/dev/null \
    || fail "Зібраний .p12 не імпортується."
  [[ "$(security find-identity -v -p codesigning "$check_keychain" | grep -c '"Developer ID Application: ' || true)" == 1 ]] \
    || fail "Зібраний .p12 не дає дійсної ідентичності Developer ID."
  security delete-keychain "$check_keychain"; rm -f "$work/check.p12"; unset check_password
  say "  сертифікат: ${described[1]} (дійсний до ${described[2]})"

  say "→ Доступ до нотаризації"
  if (( notary_given )); then
    notary_mode=1
  else
    # One question, with both choices in it: a dialog shows nothing but its own text.
    notary_mode=$(ask "Доступ до нотаризації. Введи 1 або 2:
1 — ключ App Store Connect (.p8, Key ID, Issuer ID)
2 — Apple ID з app-specific паролем")
  fi
  case "$notary_mode" in
    1)
      if (( notary_given )); then
        p8_file=$notary_key; key_id=$notary_key_id; issuer_id=$notary_issuer
      else
        p8_file=$(ask "Шлях до файлу .p8")
        p8_file=${p8_file/#\~/$HOME}; [[ -f "$p8_file" ]] || fail "Файл .p8 не знайдено."
        key_id=$(ask "Key ID")
        issuer_id=$(ask "Issuer ID")
      fi
      xcrun notarytool history --key "$p8_file" --key-id "$key_id" --issuer "$issuer_id" >/dev/null 2>&1 \
        || fail "Apple не прийняв ключ App Store Connect."
      ;;
    2)
      apple_id=$(ask "Apple ID (e-mail)")
      team_id=$(ask "Team ID")
      app_password=$(ask "App-specific пароль" secret)
      # As an argument, because notarytool reads this password from nowhere else
      # but a terminal: it has no `@env:` of its own. See the note at the top.
      xcrun notarytool history --apple-id "$apple_id" --team-id "$team_id" --password "$app_password" >/dev/null 2>&1 \
        || fail "Apple не прийняв Apple ID або пароль."
      ;;
    *) fail "Очікувалось 1 або 2, отримано інше." ;;
  esac
  say "  Apple прийняв доступ."

  say "→ Запис секретів"
  base64 -i "$work/identity.p12" | set_secret MACOS_CERTIFICATE_P12
  print -rn -- "$p12_password" | set_secret MACOS_CERTIFICATE_PASSWORD
  rm -f "$work/identity.p12"; unset p12_password
  if [[ "$notary_mode" == 1 ]]; then
    base64 -i "$p8_file" | set_secret MACOS_NOTARY_KEY_P8
    print -rn -- "$key_id" | set_secret MACOS_NOTARY_KEY_ID
    print -rn -- "$issuer_id" | set_secret MACOS_NOTARY_ISSUER_ID
  else
    print -rn -- "$apple_id" | set_secret MACOS_NOTARY_APPLE_ID
    print -rn -- "$team_id" | set_secret MACOS_NOTARY_TEAM_ID
    print -rn -- "$app_password" | set_secret MACOS_NOTARY_PASSWORD
    unset app_password
  fi
fi

if (( do_inputs )); then
  say "→ Входи Mac"
  pins=packaging/macos/cloud-inputs.json
  release_tag=$(node -e 'process.stdout.write(JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).release)' "$pins")
  if ! gh release view "$release_tag" --repo "$repo" >/dev/null 2>&1; then
    # Never "latest", and marked as a prerelease: this is not something anybody
    # installs, and nothing that asks GitHub for the newest release may be
    # handed it.
    gh release create "$release_tag" --repo "$repo" --prerelease --latest=false \
      --title "macOS build inputs (internal, not for installation)" \
      --notes "Internal build inputs of the hosted Mac build: the third-party runtimes a Soty package bundles (Node.js, FFmpeg, whisper.cpp, the voice-activity model) with their licences and source archives. This is not an application release and there is nothing here to install. Each asset is verified against the content digest pinned in packaging/macos/cloud-inputs.json before a build reads it." >/dev/null \
      || fail "Не вдалося створити реліз $release_tag."
    say "  створено реліз: $release_tag"
  fi
  published=(${(f)"$(gh release view "$release_tag" --repo "$repo" --json assets --jq '.assets[].name')"})
  for arch in arm64 x64; do
    asset=$(node -e 'const p = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).targets[process.argv[2]]; process.stdout.write(p.asset + "\n" + p.source)' "$pins" "$arch")
    name=${asset%%$'\n'*}; source_dir="$inputs_root/${asset#*$'\n'}"
    if (( ${published[(Ie)$name]} )); then say "  уже завантажено: $name"; continue; fi
    [[ -d "$source_dir" ]] || fail "Не знайдено $source_dir. Передай --inputs-root з текою, де лежить release/."
    # `pack` refuses a set that is not the pinned one, and opens the archive
    # once more before it is uploaded.
    node scripts/macos-cloud-inputs.mjs pack --arch="$arch" --source="$source_dir" --out="$work/$name" >/dev/null \
      || fail "Входи $arch не збігаються із закріпленим дайджестом."
    gh release upload "$release_tag" "$work/$name" --repo "$repo" >/dev/null || fail "Не вдалося завантажити $name."
    rm -f "$work/$name"
    say "  завантажено: $name"
  done
fi

say "Готово."
(( do_secrets )) && say "Секрети в Environment «$ENVIRONMENT»: $(gh secret list --env "$ENVIRONMENT" --repo "$repo" --json name --jq '[.[].name] | join(", ")')"
exit 0
