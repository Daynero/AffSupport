# Contract: ланцюжок підпису `scripts/sign-mac-app.sh`

## Виклик

```
zsh scripts/sign-mac-app.sh <App.app>
```

Підписує бандл на місці. Друкує один рядок JSON у stdout і виходить із 0; будь-яка відмова виходить ненульовим кодом із закритим кодом причини в stderr. Жодних часткових результатів: відмова після підпису, але до staple, лишає бандл підписаним, але без квитка, і це видно в коді відмови.

## Середовище

| Змінна                         | Значення                                                                                                        |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `SOTY_SIGNING_IDENTITY`        | ідентичність для `codesign --sign`; `-` типово, тобто ad-hoc                                                    |
| `SOTY_SIGNING_KEYCHAIN`        | шлях до keychain з ідентичністю; необов'язково                                                                  |
| `SOTY_SKIP_NOTARIZATION`       | `1` вимикає нотаризацію і staple; обов'язково для ad-hoc                                                        |
| `SOTY_NOTARY_KEYCHAIN_PROFILE` | ім'я профілю `xcrun notarytool store-credentials`; обов'язково, коли нотаризація не вимкнена                    |
| `SOTY_ENTITLEMENTS_DIR`        | каталог профілів; типово `packaging/macos/entitlements`                                                         |
| `SOTY_NOTARY_TIMEOUT`          | скільки чекати Apple у `notarytool --wait`; типово `30m`, у межах 45-хвилинного бюджету кроку пакування раннера |

Жодне значення не читається з трекнутих файлів.

## Порядок

1. Перевірити бандл: `Contents/Info.plist` із `CFBundleExecutable`, наявність усіх файлів профілів.
2. Знайти всі Mach-O за magic-байтами одним проходом; виключити головний виконуваний файл і вміст вкладених бандлів.
3. Для кожного вільного Mach-O: зняти чужий підпис, підписати за профілем з `--options runtime`.
4. Для кожного вкладеного бандла, глибший спочатку: `.appex` Finder-розширення з його sandbox-файлом; `SotyFolderProvider.appex` із профілем `folder-provider`; інший вкладений бандл зі збереженням його власних entitlements.
5. Підписати застосунок із профілем `launcher`; коли в ньому є папка простору — з `launcher-folder`.
6. Перевірити: `codesign --verify --deep --strict`; кожен Mach-O має прапорець `runtime`; з Developer ID кожен має `Timestamp=` і `Authority=Developer ID Application`, а його `TeamIdentifier=` збігається з застосунком (T017); ключі entitlements кожного Mach-O збігаються з профілем; заборонених немає.
7. Якщо нотаризація не вимкнена: zip через `ditto`, `notarytool submit --wait`, `stapler staple`, `stapler validate`, `spctl --assess --type execute`.

## Таблиця профілів

| Профіль            | Відбір                                             | Ключі                                                                                                          |
| ------------------ | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `launcher`         | головний виконуваний файл через підпис бандла      | жодного                                                                                                        |
| `node`             | `Contents/Resources/runtime/node`                  | `com.apple.security.cs.allow-jit`, `com.apple.security.cs.allow-unsigned-executable-memory`                    |
| `chromium`         | базове ім'я `chrome-headless-shell`                | ті самі два                                                                                                    |
| `hardened`         | решта вільних Mach-O: engines, dylib               | жодного                                                                                                        |
| `finder-extension` | `*.appex` з id `*.finder-extension`                | `com.apple.security.app-sandbox`, `com.apple.security.files.user-selected.read-only`                           |
| `launcher-folder`  | замість `launcher`, коли в пакеті є папка простору | `com.apple.security.application-groups`                                                                        |
| `folder-provider`  | `Contents/PlugIns/SotyFolderProvider.appex`        | `com.apple.security.app-sandbox`, `com.apple.security.application-groups`, `com.apple.security.network.client` |

`launcher-folder` і `folder-provider` діють лише в пакеті з папкою простору. Її додає `scripts/add-folder-provider.sh`, і лише коли пакувальник отримав `SOTY_FOLDER_TEAM_ID`; без неї пакет збирається й підписується рівно так, як до появи папки. Ознака — ключ `SotyFolderGroup` в Info.plist застосунку разом із `Contents/PlugIns/SotyFolderProvider.appex`; одне без другого зупиняє підпис (`SIGN_INPUT_INVALID`). Обидва файли профілів тримають групу-заповнювач, ланцюжок підставляє замість неї `<Team ID>.<bundle id>` у тимчасовій копії і після підпису звіряє ключі та саму групу. З Developer ID група мусить починатися з команди, яка підписала. Рядок застосунку в підсумку зберігає профіль `launcher`, а розширення рахується в `nestedBundles`.

Заборонені в усіх: `com.apple.security.cs.disable-library-validation`, `com.apple.security.cs.allow-dyld-environment-variables`, `com.apple.security.cs.disable-executable-page-protection`, `com.apple.security.get-task-allow`.

## Timestamp

`--timestamp` з іменованою ідентичністю, `--timestamp=none` з ad-hoc. Недоступний сервер часу зупиняє підпис; продовження без timestamp немає.

## Коди відмов

| Код                          | Коли                                                                   |
| ---------------------------- | ---------------------------------------------------------------------- |
| `SIGN_INPUT_INVALID`         | не бандл, нема Info.plist або головного виконуваного файла             |
| `SIGN_ENTITLEMENTS_MISSING`  | нема файла профілю                                                     |
| `SIGN_ADHOC_CANNOT_NOTARIZE` | ad-hoc без `SOTY_SKIP_NOTARIZATION=1`                                  |
| `NOTARY_PROFILE_REQUIRED`    | іменована ідентичність, нотаризація не вимкнена, профіль не заданий    |
| `SIGN_FAILED`                | `codesign` повернув помилку                                            |
| `SIGN_VERIFY_FAILED`         | перевірка після підпису: прапорець, timestamp, authority, entitlements |
| `NOTARIZE_FAILED`            | подання не `Accepted`; журнал Apple надруковано                        |
| `STAPLE_FAILED`              | staple або його валідація не вдалися                                   |
| `GATEKEEPER_REJECTED`        | `spctl` відхилив підписаний і степлений застосунок                     |

## Вивід

```json
{
  "app": "/path/Soty.app",
  "identity": "adhoc",
  "teamId": null,
  "machO": 8,
  "nestedBundles": 1,
  "profiles": { "node": 1, "chromium": 1, "hardened": 5 },
  "files": [
    {
      "path": "Contents/MacOS/SotyAgent",
      "profile": "launcher",
      "before": "<sha256>",
      "after": "<sha256>"
    },
    {
      "path": "Contents/Resources/runtime/node",
      "profile": "node",
      "before": "<sha256>",
      "after": "<sha256>"
    }
  ],
  "notarized": false,
  "stapled": false,
  "submissionId": null
}
```

`identity` є `adhoc` або `developer-id`. `machO` рахує вільні Mach-O разом із головним виконуваним файлом, тож дорівнює сумі профілів плюс один; бінарі вкладених бандлів входять у `nestedBundles`, не в `machO`. Гейт натомість рахує в `hardenedMachO` кожен Mach-O бандла, включно з бінарями вкладених, тому для Soty 1.3.2 ланцюжок дає 10, а гейт 11; раннер (T013) порівнює не кількості, а вид ідентичності й команду. Після T017 рядок також містить `"submissionId"`: UUID подання нотаризації або `null`, щоб журнал publish тримав квитанцію Apple без повторного звернення. Пакувальники зберігають цей рядок як `signing.json` поруч з артефактом (T008, T010); це «підсумок підпису» зі спеки.

`files` (після T009) — атестація кожного Mach-O, який ланцюжок підписав сам (рівно `machO` записів, відсортованих за шляхом): шлях відносно бандла, профіль (`launcher` для головного виконуваного файла, інакше з таблиці) і SHA-256 файла до зняття чужого підпису (`before`) та після підпису (`after`). Між цими двома дайджестами ланцюжок лише знімає і накладає підпис. Запис закриває єдиний гейт після підпису, який переподпис ламає: `scripts/verify-staged-dependencies.mjs <agent> [--static] --signing=<signing.json>` порівнює `executableSha256` з `browser-runtime.json` (дайджест завантаження Playwright, записаний стейджингом) з `before` відповідного запису профілю `chromium`, а поточні байти Chromium Headless Shell з `after`; без `--signing=` діє рівність байтів, як до 048. Аудит `audit-macos-signing.mjs` додатково перевіряє, що кожен `after` збігається з файлом у бандлі (`MACOS_SIGNING_SUMMARY_FILE_MISMATCH: <шлях>`). Підсумок без `files` (ланцюжок до T009) читається як порожня атестація; `files` з іншою кількістю, повторним шляхом, абсолютним шляхом, невідомим профілем чи не-SHA-256 відкидається (`SIGNING_SUMMARY_FILES_INVALID`).

## Гейт релізу

`scripts/verify-macos-release-trust.mjs <dmg> --arch=<arm64|x64>` під `developer-id` додатково до чинних перевірок вимагає прапорець `runtime` на кожному Mach-O застосунку, відсутність заборонених entitlements, після T017 також `TeamIdentifier=` очікуваної команди і `Timestamp=` на кожному Mach-O, і `stapler validate` на застосунку та на DMG. Коди: `MACOS_HARDENED_RUNTIME_MISSING: <шлях>`, `MACOS_ENTITLEMENT_FORBIDDEN: <шлях> <ключ>`, після T017 `MACOS_MACHO_SIGNER_MISMATCH: <шлях>`. Політика `adhoc-pre-048` не змінюється.

## Пакувальники і раннер

- `scripts/package-mac.sh` викликає ланцюжок після `release.json`, `runtime-inputs.json` та `AppIcon.icns` і до `ditto`, зберігає підсумок як `signing.json` у корені цілі (`release/`, `release/x64/`). З ідентичністю `-` він вимагає явного `SOTY_MACOS_TRUST_POLICY=adhoc-pre-048` або `SOTY_SKIP_NOTARIZATION=1`, інакше зупиняється з `SIGN_IDENTITY_REQUIRED`; неявного відкату до ad-hoc немає. `package-dev-mac.sh` і `package-beta-mac.sh` завжди підписують ad-hoc через ланцюжок і теж пишуть `signing.json`.
- Папку простору додають `package-mac.sh` за наявності `SOTY_FOLDER_TEAM_ID` і `package-beta-mac.sh --space-folder`; у dev її немає. Бета з цим прапорцем вимагає ще й `SOTY_SIGNING_IDENTITY` і підписується Developer ID без нотаризації, без прапорця лишається ad-hoc. `finish-mac-package.sh` звіряє групу хмарної збірки зі своєю `SOTY_FOLDER_TEAM_ID` (`FINISH_FOLDER_MISMATCH`), а `scripts/verify-folder-provider.sh` вимагає в готовому пакеті всю папку або жодної її частини.
- `scripts/package-dmg.sh` з іменованою ідентичністю підписує образ із timestamp, вимагає степлений застосунок усередині, подає образ у `notarytool --wait`, степлить, валідує і перевіряє `spctl --type open`; SHA-256 образу рахується лише після staple. З `-` ті самі умови явності, образ лишається непідписаним.
- `scripts/audit-macos-signing.mjs <App.app> --signing=<signing.json> [--team=<TEAMID>]` перевіряє hardened runtime і заборонені entitlements на кожному Mach-O та відповідність підсумку бандлу; `verify-beta-package.sh` і `record-macos-beta-proof.mjs` вбудовують результат у доказ бети як `codeSigning`, без якого `validateMacosBetaEvidence` відкидає доказ (`MACOS_BETA_SIGNING_UNPROVEN`).
- Раннер (`scripts/lib/release/step-adapter.mjs`): крок `macos_package` починається з preflight (`macos-trust-preflight.mjs`): під `developer-id` потрібні `SOTY_SIGNING_IDENTITY`, `MACOS_EXPECTED_TEAM_ID`, `SOTY_NOTARY_KEYCHAIN_PROFILE`; ідентичність має бути в списку `security find-identity -v`, OU її сертифіката дорівнює команді, сертифікат не прострочений, `notarytool history` відповідає. Коди: `MACOS_TRUST_INPUTS_MISSING`, `MACOS_TRUST_IDENTITY_MISSING`, `MACOS_TRUST_TEAM_MISMATCH`, `MACOS_TRUST_IDENTITY_EXPIRED`, `MACOS_TRUST_NOTARY_PROFILE_INVALID`. Крок `publish` читає запис гейта з його stdout і `signing.json` поруч з образом як `unknown` (`scripts/lib/macos-signing-summary.mjs`), вимагає їх згоди з політикою (`MACOS_SIGNING_SUMMARY_REQUIRED`, `MACOS_SIGNING_IDENTITY_ADHOC`, `MACOS_SIGNING_TEAM_MISMATCH`, `MACOS_SIGNING_NOT_NOTARIZED`, `MACOS_SIGNING_POLICY_CONFLICT`) і журналить події `macos_trust_preflight` та `macos_trust`; `manifest_beta_verify` переносить їх у `release/beta/platform-baseline.json` як `macos[target].trust` і `macos[target].signing`, а під `developer-id` без них зупиняється (`MACOS_TRUST_RECORD_MISSING`).
