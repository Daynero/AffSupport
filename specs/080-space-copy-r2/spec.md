# 080 — Копія Drive-простору в новий R2-простір (інструмент оператора)

Гілка `080-space-copy-r2` від `079-universal-launches` (`fde8e615`). Статус: реалізовано, на прод не
запускалось.

## Навіщо

Власник хоче працювати у своєму просторі «Goor» на next так, як на проді, але вже на R2.
«Goor» живе на Google Drive: ~2 124 файли, 85 папок, 31 ГБ, 157 Google-документів, найбільший
файл 174 МБ.

Слова власника: «Каталоги не копіюєш… Головне перенести всі файли зі структурою і тасками і тд
правильно залінкованим всим оцим.»

## Рішення власника

1. Інтерфейсу немає. Копію запускає оператор вручну, для одного простору за раз.
2. Порядок: оцінка (чи влазить) → копія → перевірка.
3. Старий простір лишається назавжди. Ним далі користуються. Копія його ніколи не змінює.
4. Каталоги не копіюються взагалі.
5. Копія — це новий R2-простір з новими id. Люди ті самі (ті самі `auth.users`).

## Як це працює

- Скрипт `scripts/space-copy.mjs` з ключем service role.
- Метадані копіюють SQL-функції `service_space_copy_*` (міграція
  `20261226860000_space_copy_r2.sql`). Кожен домен — одна транзакція. Домен виконується один раз.
- Старі id → нові id лежать у `private.space_copy_map`. Через неї перекладаються і id всередині
  jsonb (`private.space_copy_remap`): кожен рядок-uuid, який копія знає, стає новим. Id людей і
  id того, що не копіюється, лишаються як були.
- Файли скрипт читає з Drive і пише в R2 звичайним шляхом завантаження:
  `service_admit_space_upload` → multipart у R2 → `service_mark_space_upload_completing` →
  `service_complete_space_upload`. Тому об'єкт, посилання, облік місця, резерв і завдання на
  мініатюру агентом з'являються так само, як при будь-якому завантаженні. Потім
  `service_space_copy_bind_file` прив'язує новий файл до старого рядка: назва, теги, час,
  транскрипт.
- Токен Drive видає нова edge-функція `space-copy` (`POST /space-copy/drive-token {runId}`).
  Refresh-токен лишається у Vault, `GOOGLE_CLIENT_*` — у секретах функцій. Назовні йде лише
  короткий access-токен.

## Що копіюється, а що ні

Таблиці звірено з актуальними визначеннями (міграції до `20261226850000`, схема бети на тій
самій версії).

### Копіюється

| Домен | Таблиці | Примітки |
|---|---|---|
| простір | `teams` (новий через `service_create_r2_space`) | власник має бути R2-пілотом; переноситься `task_progress_max_default` |
| members | `team_members`, `team_share_preferences`, `team_launch_member_preferences` | разом із вибулими (`removed`); роль і `permission_overrides` ті самі |
| labels | `team_labels` | обидві області: завдання і РК |
| folders | `team_materials` (папки) | ієрархія та назви; корінь підключення Drive = корінь R2 |
| accounts | `team_accounts`, `team_account_agents`, `team_agent_placements`, `team_account_parent_history`, `team_account_lifecycle_events`, `team_agent_finance_values`, `team_agent_finance_events`, `team_agent_transfer_events`, `team_agent_finance_legacy`, `team_account_preferences`, `team_agent_labels`, `private.team_account_two_factor` | 2FA: новий секрет Vault з тим самим seed, щоб видалення в одному просторі не забрало seed в іншому |
| tasks | `team_tasks`, `team_task_label_links`, `team_task_agents`, `team_agent_runs` | тег РК зберігає свою назву акаунта |
| launch_setup | `team_launch_offers`, `team_launch_buyers`, `team_launch_defaults`, `team_launch_offer_defaults`, `private.launch_name_templates` | |
| files | `team_materials` (файли) через шлях завантаження | назви, теги, `created_at/updated_at/modified_at`, нотатки, geo/мова/офер, транскрипт |
| attachments | `team_task_attachments`; `companion_of` транскриптів | |
| launches | `team_launches`, `team_launch_revisions`, `team_launch_campaigns`, `team_launch_generations` (лише завершені), `team_launch_generation_steps`, `private.launch_name_template_snapshots`, `private.team_launch_assignments`, `private.team_launch_assignment_events`, `team_task_launches`, `private.launch_copy_marks` | id у `draft_config`, `config`, `sources` тощо перекладено |
| ranks | `team_creative_ranks`, `team_creative_launch_events` | як є, без повторного нарахування |
| restitch | `team_restitch_defaults`, `team_restitch_sources`, `team_member_restitch_preferences` | картинки — скопійовані файли; те, що не скопійовано, випадає зі списку |
| finalize | архівування РК і соцакаунтів | у кінці, бо під архівним батьком не можна додати дитину |

### Не копіюється

| Що | Чому |
|---|---|
| каталоги: `team_product_catalog*`, `team_catalog_*`, `team_launch_revision_catalogs`, `private.catalog_*`, `private.launch_catalog_*`, `private.space_catalog_*`, `private.quick_catalog_*`, `private.product_catalog_draws` | рішення власника |
| `launch_creative_images/_uses` | кеш картинок каталогів |
| `team_launch_generations` у роботі (не `succeeded/failed/canceled`) | у копії їх підхопив би воркер |
| `team_operations`, `team_launch_requests`, `team_account_mutation_receipts`, `team_agent_finance_requests`, `private.team_task_copy_receipts`, `private.launch_batch*`, `private.launch_canceled_requests`, `private.launch_restitch_preparations`, `private.team_operation_intents` | черги, квитанції ідемпотентності |
| `team_account_order_scopes`, `team_account_content_revisions`, `team_*_signals`, `team_launch_signals` | лічильники; тригери будують їх самі |
| `team_audit_events`, `team_contribution_records`, `analytics_*`, журнали, `team_catalog_events` | логи й аналітика |
| `team_drive_connections`, `team_drive_selections`, `team_workspace_folders`, `private.drive_*`, `private.team_transfer_grants`, `team_upload_batch*`, `private.team_restitched_folders`, `private.team_library_folders` | усе про Drive; у R2 цього немає |
| `private.team_recovery_*`, `private.workspace_*` | фонова робота й відновлення прив'язані до простору й агента |
| `ai_*`, `assistant_*`, `private.transcript_translations` | помічник і чарунки; переклад прив'язаний до списань (див. «Відкрите») |
| `team_material_links`, `private.team_material_share_*` | публічні посилання |
| `team_invitations` | запрошення |
| `team_library_requirements/results`, `private.team_library_attempts`, `team_landing_renders`, `team_material_restitch_prep`, `private.team_material_enrichments` | похідне; агенти зроблять заново |
| `private.task_owned_uploads`, `task_upload_intents`, `task_attachment_cleanup`, `team_bulk_trash_*` | черга прибирання; у копії вкладення — звичайні файли провідника, їх ніхто не прибере автоматично |
| `space_tariffs`, `space_tariff_events` | R2-пілотний простір не потребує тарифу |
| `private.team_pilot_enrollments`, `private.restitch_*` (пули, вибір кадрів) | стан процесів на Drive |
| `private.two_factor_entries` | належать людині, а не простору |

### Файли, які пропускаються

- кошик (`trashed`) і зниклі (`missing`), а також усе під пропущеною папкою;
- ярлики (`shortcut`);
- Google-документи (`application/vnd.google-apps.*`) — у R2 немає їхніх байтів;
- аркуші каталогів (`companion_kind = product_catalog`);
- «Soty Cache». Виняток: файл із «Soty Cache», який використовує завдання або налаштування
  перезшивки. Він копіюється в папку «Task attachments» у корені (наявну або нову).
- рядки інших (старих) підключень Drive.

Усі пропуски з причинами є в `estimate` і у звіті.

## Фази

1. `estimate` — лише читання. Кількість і байти за класами, найбільший файл, пропущене, чи
   влазить у `storage_r2_pilots.max_space_bytes` власника, хто з учасників не R2-пілот.
2. `create-target` — новий R2-простір і запуск копії (`private.space_copy_runs`).
3. `copy-metadata` — домени до файлів: members, labels, folders, accounts, tasks, launch_setup.
4. `copy-files` — файли, 4 паралельно, частини по 16 МіБ, MD5 кожної частини.
5. `copy-metadata` ще раз — домени після файлів: attachments, launches, ranks, restitch, finalize.
6. `verify` — таблиці «старий vs новий», байти, MD5, облік місця. Звіт JSON + MD у
   `specs/080-space-copy-r2/evidence/`.

## Правила безпеки

- Старий простір лише читається. Тест порівнює відбиток старого простору до і після копії.
- Функції — лише для `service_role`. Edge-функцію перевіряє сам грант бази: ключ виклику йде
  в базу, і лише service role може виконати `service_space_copy_drive_credential`.
- R2-джерело заборонене (`STORAGE_BACKEND_MISMATCH`).
- Ідемпотентно: той самий ключ дає той самий простір; домен виконується один раз; файл має
  стан у мапі й ключ завантаження `space-copy:{run}:{old}:{attempt}`; повтор продовжує.
- `--dry-run` для кожної команди, що пише: метадані виконуються й відкочуються (разом із
  перевіркою відкладених обмежень), файли лише перелічуються. Без `--dry-run` потрібен `--yes`.
- Тригери не вимикаються. `session_replication_role` не чіпається. Нові перемикачі — лише
  транзакційний `soty.space_copy` (зберігає `updated_at` скопійованого рядка); також
  використано наявні `soty.finance_historical_correction` і `soty.task_tags_follow`.
- Обидві нові таблиці мають `task_cleanup_reference_fence`.
- MD5 кожного файлу звіряється з `md5Checksum` Drive. R2 приймає частину лише з правильним
  `Content-MD5`. Перед комітом список частин R2 звіряється з нашими MD5.
- Ключі й токени не друкуються і не пишуться у файли.

## Як запускати (прод)

```sh
export SUPABASE_URL=https://<ref>.supabase.co
export SUPABASE_SERVICE_ROLE_KEY=...            # або --env-file <файл поза репозиторієм>
export R2_SPACE_BUCKET=soty-spaces-production    # лише для copy-files
export R2_CATALOG_ACCOUNT_ID=... R2_CATALOG_VIDEO_ACCESS_KEY_ID=... R2_CATALOG_VIDEO_SECRET_ACCESS_KEY=...
#   (або R2_SPACE_ACCOUNT_ID / R2_SPACE_ACCESS_KEY_ID / R2_SPACE_SECRET_ACCESS_KEY)

node scripts/space-copy.mjs estimate --source <goor-team-id>
node scripts/space-copy.mjs create-target --source <goor-team-id> --name "Goor (R2)" --dry-run
node scripts/space-copy.mjs create-target --source <goor-team-id> --name "Goor (R2)" --yes
node scripts/space-copy.mjs copy-metadata --run <run-id> --dry-run
node scripts/space-copy.mjs copy-metadata --run <run-id> --yes
node scripts/space-copy.mjs copy-files --run <run-id> --yes          # повторювати до 0 збоїв
node scripts/space-copy.mjs copy-metadata --run <run-id> --yes
node scripts/space-copy.mjs verify --run <run-id>
```

Перед цим на прод мають потрапити міграція `20261226860000_space_copy_r2.sql` і функція
`space-copy` (звичайний `release:backend-plan`).

## Відкрите

- Учасники, які не є R2-пілотами, не відкриють новий простір. `estimate` їх називає. Додати їх
  у пілот — рішення власника.
- Переклади транскриптів (063) не копіюються: вони прив'язані до списань чарунок. Сам текст
  транскрипту копіюється.
- Нова робота в старому просторі після копії домену в копію не потрапляє. Копіювати в тиху
  годину; `verify` покаже різницю.
- Запуски, що називають нескопійований файл (Google-документ, каталог), лишаються зі старим id
  у jsonb. `verify` рахує такі запуски.
- SQL-тест `supabase/tests/database/space-copy-r2.test.sql` (49 перевірок) написано, але ще не
  запускався: одноразову базу в цій сесії піднімати не дозволено. Запускати через `npm run test:db`
  (або на беті). Міграцію в жодну базу ще не накатано, тож синтаксис SQL перевірено лише
  читанням. На реальному Drive і R2 копія ще не запускалась.
