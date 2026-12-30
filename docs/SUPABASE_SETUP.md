# Налаштування Supabase і Google Login для Soty

Цей файл розрахований на перше налаштування без попереднього досвіду. У коді вже є авторизація, таблиці, RLS, аналітика, адмінка й видалення акаунта. Реальні ключі в репозиторій додавати не потрібно.

> Ніколи не вставляйте Google Client Secret, Supabase secret key або `service_role` у `.env`, GitHub, Cloudflare Pages чи чат. Google Client Secret вводиться тільки в Supabase Dashboard.

## Адреси цієї реалізації

| Призначення         | Development                           | Production                         |
| ------------------- | ------------------------------------- | ---------------------------------- |
| Soty origin         | `http://127.0.0.1:5173`               | `https://soty.pp.ua`               |
| Soty OAuth callback | `http://127.0.0.1:5173/auth/callback` | `https://soty.pp.ua/auth/callback` |
| Privacy Policy      | `http://127.0.0.1:5173/privacy`       | `https://soty.pp.ua/privacy`       |
| Terms of Use        | `http://127.0.0.1:5173/terms`         | `https://soty.pp.ua/terms`         |

Якщо production-домен зміниться, спочатку оновіть єдине джерело адреси в `packages/shared/src/release.ts`, синхронний `PUBLIC_SITE_ORIGIN` у `config/production.env`, а потім усі production-адреси в Supabase, Google Cloud і хостингу.

## 1. Скопіюйте дані проєкту із Supabase

1. Відкрийте [Supabase Dashboard](https://supabase.com/dashboard) і виберіть створений проєкт.
2. Натисніть **Connect** у верхній частині сторінки. Якщо кнопки немає, відкрийте **Project Settings → API Keys**.
3. Скопіюйте **Project URL**. Він має вигляд `https://PROJECT_REF.supabase.co`.
4. Скопіюйте **Publishable key**, який починається з `sb_publishable_`. Якщо Dashboard показує лише старий `anon` key, він також працює, але не використовуйте `service_role` або secret key.
5. У корені репозиторію скопіюйте `.env.example` у `.env`.
6. Заповніть тільки значення:

```dotenv
VITE_SUPABASE_URL=https://PROJECT_REF.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_REPLACE_ME
VITE_SITE_URL=http://127.0.0.1:5173
VITE_ADMIN_EMAIL=
VITE_PRODUCT_OPERATOR=ІМʼЯ_АБО_НАЗВА_ОПЕРАТОРА
VITE_LEGAL_CONTACT_EMAIL=CONTACT_EMAIL
VITE_DELETE_ACCOUNT_ENABLED=false
VITE_AGENT_URL=http://127.0.0.1:43120
```

`.env` уже виключений з Git. `VITE_ADMIN_EMAIL` — лише необов’язкова підказка для розробки й не надає прав адміністратора.

## 2. Застосуйте SQL migrations

Найпростіший відтворюваний спосіб — Supabase CLI:

```bash
npx supabase login
npx supabase link --project-ref YOUR_PROJECT_REF
npx supabase db push --dry-run
npx supabase db push
```

`YOUR_PROJECT_REF` — частина Project URL перед `.supabase.co`; це не ключ і не пароль. Під час `supabase login` відкриється браузер.

Якщо CLI використати неможливо:

1. У Supabase відкрийте **SQL Editor → New query**.
2. По черзі відкрийте та виконайте вміст цих файлів:
   1. `supabase/migrations/20260718210000_profiles_and_admin.sql`;
   2. `supabase/migrations/20260718211000_analytics.sql`;
   3. `supabase/migrations/20260718212000_admin_functions.sql`.
3. Не змінюйте порядок.

Перевірка після migration:

1. Відкрийте **Table Editor**.
2. Переконайтеся, що є `profiles`, `admin_users` і `analytics_events`.
3. Для кожної таблиці у властивостях має бути ввімкнено RLS.
4. До першого входу `profiles` і `analytics_events` будуть порожніми — це нормально.

Rollback-пояснення є в `supabase/migrations/ROLLBACK.md`. Для production спочатку робіть backup; rollback видаляє дані.

## 3. Налаштуйте адреси в Supabase Auth

1. У Supabase відкрийте **Authentication → URL Configuration**.
2. У **Site URL** для поточного production-проєкту введіть:

```text
https://soty.pp.ua
```

3. У **Redirect URLs** додайте обидві точні адреси:

```text
http://127.0.0.1:5173/auth/callback
https://soty.pp.ua/auth/callback
```

4. Не використовуйте широкий wildcard для production, якщо він не потрібен. Preview-домен додавайте окремим точним callback URL.

Site URL — fallback Supabase. Код Soty завжди передає конкретний `<VITE_SITE_URL>/auth/callback` і приймає return path лише з внутрішнього allowlist.

## 4. Створіть Google OAuth client

1. Відкрийте [Google Cloud Console](https://console.cloud.google.com/) і створіть або виберіть project для Soty.
2. Відкрийте **Google Auth Platform → Branding**.
3. Вкажіть назву **Soty**, support email і developer contact email. Назва, логотип і посилання мають точно збігатися з публічною homepage `https://soty.pp.ua`.
4. Для production додайте:
   - Homepage: `https://soty.pp.ua`;
   - Privacy Policy: `https://soty.pp.ua/privacy`;
   - Terms of Use: `https://soty.pp.ua/terms`.
5. Не вигадуйте юридичну особу. Перед публічним запуском заповніть `VITE_PRODUCT_OPERATOR` і `VITE_LEGAL_CONTACT_EMAIL` реальними даними та перевірте legal-тексти.
6. Відкрийте **Audience**:
   - для звичайних Google-акаунтів виберіть **External**;
   - під час тестування залиште статус **Testing** і додайте email тестувальників у **Test users**;
   - якщо проєкт належить Google Workspace і Soty потрібен лише всередині організації, можна вибрати **Internal**.
     У режимі Testing увійти можуть лише додані test users (до 100). Google показує їм тестове попередження, а дозвіл може закінчуватися через 7 днів, тому повторний consent під час тестування є нормальним.
7. Відкрийте **Data Access** і залиште тільки базові scopes:
   - `openid`;
   - `.../auth/userinfo.email`;
   - `.../auth/userinfo.profile`.
8. Не додавайте Drive, Gmail, Calendar, Contacts або інші Google API scopes.
9. Відкрийте **Clients → Create client → Web application**.
10. У **Authorized JavaScript origins** додайте:

```text
http://127.0.0.1:5173
https://soty.pp.ua
```

11. Тепер у сусідній вкладці відкрийте Supabase **Authentication → Sign In / Providers → Google**.
12. Скопіюйте звідти точний **Callback URL (for OAuth)**. Він зазвичай має форму:

```text
https://PROJECT_REF.supabase.co/auth/v1/callback
```

13. Поверніться в Google client і вставте цю адресу в **Authorized redirect URIs**. Не вставляйте сюди `/auth/callback` Soty: Google спочатку повертає користувача в Supabase.
14. Створіть client і одразу скопіюйте **Client ID** та **Client Secret**. Google може показати secret лише один раз.

Для публічної Google Branding verification використовуйте власний підтверджений домен `soty.pp.ua` і актуальні адреси з checklist у `PRODUCTION.md`. Повний порядок подання й окремі вимоги для ще неактивного Google Drive описані в `docs/GOOGLE_OAUTH_VERIFICATION.md`.

Документація: [Supabase Google Login](https://supabase.com/docs/guides/auth/social-login/auth-google), [Google OAuth Clients](https://support.google.com/cloud/answer/15549257).

## 5. Увімкніть Google provider у Supabase

1. У Supabase відкрийте **Authentication → Sign In / Providers → Google**.
2. Увімкніть provider.
3. Вставте **Google Client ID**.
4. Вставте **Google Client Secret**.
5. Натисніть **Save**.

Client Secret залишається в Supabase. Не копіюйте його в `.env`, frontend, Cloudflare Pages або репозиторій.

## 6. Запустіть Soty і перевірте перший вхід

```bash
npm install
npm run dev
```

1. Відкрийте `http://127.0.0.1:5173`.
2. Натисніть **Продовжити з Google**.
3. Після входу має відкритися Soty, а не залишитися `/auth/callback`.
4. Оновіть сторінку: сесія має зберегтися.
5. Відкрийте напряму `http://127.0.0.1:5173/compressor`: маршрут має працювати.
6. У Supabase відкрийте **Authentication → Users** — там зʼявиться користувач.
7. У **Table Editor → profiles** перевірте автоматично створений профіль.
8. Відкрийте компресор або іншу сторінку, а потім **Table Editor → analytics_events**. Там будуть тільки агреговані продуктні події без назв файлів і локальних шляхів.

Якщо Google показує `redirect_uri_mismatch`, порівняйте Google Authorized redirect URI з callback, який показує Supabase Google provider, символ у символ.

## 7. Додайте першого адміністратора

Email або `VITE_ADMIN_EMAIL` не надає адмін-доступ. Потрібен UUID із Supabase:

1. Спочатку увійдіть у Soty через Google.
2. У Supabase відкрийте **Authentication → Users**.
3. Відкрийте свій рядок і скопіюйте **User UID**.
4. Відкрийте **SQL Editor → New query**.
5. Вставте команду, замінивши лише placeholder власним UUID:

```sql
insert into public.admin_users (user_id)
values ('PASTE-YOUR-USER-UUID-HERE')
on conflict (user_id) do nothing;
```

6. Виконайте query, перезавантажте Soty і відкрийте `/admin`.

Звичайні користувачі не можуть читати `admin_users`, додавати себе або викликати admin aggregates: це перевіряється RLS і database functions.

## 8. Розгорніть безпечне видалення акаунта

До deployment функції кнопка видалення навмисно вимкнена.

```bash
npx supabase secrets set SOTY_SITE_URL=https://soty.pp.ua --project-ref YOUR_PROJECT_REF
npx supabase functions deploy delete-account --project-ref YOUR_PROJECT_REF --use-api
```

Supabase автоматично надає функції її server-side project credentials. Не створюйте `VITE_SERVICE_ROLE_KEY` і не додавайте service role у frontend.

Після успішного deploy:

1. Додайте на хостингу `VITE_DELETE_ACCOUNT_ENABLED=true`.
2. Зробіть новий web build/deploy.
3. Увійдіть тестовим користувачем, підтвердьте видалення й перевірте, що:
   - current user зник з **Authentication → Users**;
   - його profile видалено каскадно;
   - його analytics events стали анонімними (`user_id`, `installation_id` і `session_id` = `null`; останні два nullить тригер з міграції `20261120100000_analytics_retention.sql`, див. розділ 12);
   - Soty повернувся на `/login`.

Функція приймає поточний Supabase JWT, перевіряє його на сервері й видаляє тільки цього користувача. JWT не передається Soty Agent і не логуються.

## 9. Розгорніть Drive/Team Edge Functions і каталог-синк

Командний простір і Creative Library працюють через набір Edge Functions. **Поки вони не
задеплоєні, підключення Drive та рекурсивний аналіз папки не працюють — підключена папка
показує порожньо.**

Задеплойте всі командні функції:

```bash
for fn in team-invitations drive-connect drive-oauth-callback catalog-sync drive-transfer drive-ops library-ops tariff-notices team-recovery transcript-translate mcp; do
  npx supabase functions deploy "$fn" --project-ref YOUR_PROJECT_REF --use-api
done
```

### Доступ для агента людини (MCP)

Функція `mcp` розгортається з `verify_jwt = false` (так записано в `supabase/config.toml`): людину
впізнають за її ключем доступу, а не за JWT. Спершу міграція `20270426100000_agent_access.sql`, тоді
функція. Нових секретів немає: вона бере сховище й посилання на файли з тих самих змінних, що
`space-storage`.

### Переклад транскриптів (063)

Функція `transcript-translate` викликає Claude API ключем із **Claude Console** (не логіном
підписки Claude — його умови Anthropic забороняють використовувати в продуктах). Без ключа
функція відповідає `TRANSLATION_UNAVAILABLE` і нічого не списує з ліміту.

```bash
npx supabase secrets set ANTHROPIC_API_KEY=sk-ant-... --project-ref YOUR_PROJECT_REF
```

Ліміт — 9 000 знаків (10 хв) на людину на київський день, рядок у
`private.ai_feature_allowances`. Витрати й збої: `npm run analytics -- ai-usage --json`.
На беті без ключа `SOTY_TRANSLATION_PROVIDER=fake` (`fake-refuse`, `fake-down`) у локальному
оточенні функцій підставляє детермінований переклад.

### Оплата тарифів (099, вимкнена)

Дві функції: `billing` (людина починає оплату) і `billing-webhook/<провайдер>` (провайдер каже про
гроші; перевірка — підпис над сирим тілом). Обидві нічого не продають, доки в базі
`private.billing_settings.enabled = false`. Ту саму відповідь дає вебу `billing_open()` — і без входу,
тому право на неї має `anon`; поки оплату закрито, вона каже лише `enabled: false`.

Адаптери: `paddle` (картка) і `nowpayments` (крипта) — без ключів вимкнені; підставні `sandbox` і
`sandbox_crypto` працюють лише при `SOTY_ENVIRONMENT=beta` і `BILLING_SANDBOX_SECRET` від 32 знаків.
Хто з них продає — рядок у `private.billing_providers`. Міграції — `20270225050000`–`20270225300000`.
Порядок увімкнення й перевірки — `specs/099-payments/quickstart.md`.

### Каталог-синк (рекурсивний аналіз Drive)

Рекурсивний обхід підключеної папки виконує обмежений воркер, який **кожні 10 секунд** запускає
глобальний `pg_cron` через `private.invoke_catalog_sync_worker()`. Ця функція викликає Edge
Function `catalog-sync` за HTTP і **свідомо нічого не робить (safe no-op)**, якщо не задані два
Vault-секрети. Без них `public.team_materials` лишається порожньою, і каталог та Library
показують порожньо, хоча в Drive є вміст.

Без готових задач HTTP-виклик пропускається. Одночасно допускається до трьох
воркерів; кожен бере одну задачу та читає сторінки в межах бюджету (типово 8 секунд).
Кожна сторінка зберігає прогрес без звільнення lease; наприкінці проходу воркер
явно повертає задачу в чергу. Відхилений checkpoint зупиняє прохід. Звичайна
перевірка змін після завершення індексації залишається раз на хвилину.

1. Секрет воркера (той самий рядок використаєте нижче), ≥32 символи:

```bash
SECRET=$(openssl rand -hex 32)
npx supabase secrets set CATALOG_SYNC_SECRET="$SECRET" --project-ref YOUR_PROJECT_REF
echo "$SECRET"
```

2. Два named Vault-секрети в БД (SQL editor проєкту) — endpoint і той самий секрет:

```sql
select vault.create_secret(
  'https://YOUR_PROJECT_REF.supabase.co/functions/v1/catalog-sync',
  'wishly_catalog_sync_url', 'catalog sync worker endpoint');
select vault.create_secret(
  'PASTE_THE_SAME_SECRET',
  'wishly_catalog_sync_secret', 'catalog sync worker secret');
```

`wishly_catalog_sync_secret` MUST точно збігатися з `CATALOG_SYNC_SECRET`; відсутність або
неповний (`< 32` символи) будь-який із двох секретів робить синк тихим no-op.

3. Перевірка:

```sql
select private.invoke_catalog_sync_worker();          -- має повернути request_id, не null
-- зачекайте ≤1 хв (cron або цей ручний виклик), тоді:
select state, phase, attempts, last_error_code
  from private.catalog_sync_jobs order by created_at desc limit 5;
select count(*) from public.team_materials;           -- має зростати після підключення папки
```

## 10. Production variables

Для production build задайте:

```text
VITE_SUPABASE_URL=https://PROJECT_REF.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_REPLACE_ME
VITE_SITE_URL=https://soty.pp.ua
VITE_ADMIN_EMAIL=
VITE_PRODUCT_OPERATOR=REAL_OPERATOR_NAME
VITE_LEGAL_CONTACT_EMAIL=REAL_CONTACT_EMAIL
VITE_DELETE_ACCOUNT_ENABLED=true
VITE_AGENT_URL=http://127.0.0.1:43120
```

`VITE_*` значення потрапляють у браузерний bundle. Тому там дозволені publishable key та публічні налаштування, але заборонені Google Client Secret, Supabase secret/service role key і будь-які приватні токени.

Поточний Cloudflare Pages workflow використовує Direct Upload уже зібраної `dist`. Створіть незакомічений кореневий `.env.production` з production-значеннями або задайте їх у CI перед `npm run deploy:web`; одні лише Dashboard variables не змінять уже готовий Vite bundle. Перед deployment скрипт окремо перевіряє, що production URL не є localhost і ключ не є privileged.

Для preview deployment задайте його реальний origin у `VITE_SITE_URL` та додайте точний `<preview-origin>/auth/callback` у Supabase Redirect URLs і origin у Google client. Не використовуйте production `VITE_SITE_URL` для preview, інакше OAuth поверне на production.

Повний production checklist є в [PRODUCTION.md](./PRODUCTION.md).

## 11. Database types і RLS tests

Після зміни schema згенеруйте TypeScript types і порівняйте їх з `apps/web/src/lib/database.types.ts`:

```bash
npx supabase gen types typescript --linked --schema public
```

Для локальних SQL/RLS tests потрібен запущений Docker:

```bash
npx supabase start
npx supabase db reset
npx supabase test db
npx supabase stop
```

Тести лежать у `supabase/tests/database/rls.test.sql`. Вони перевіряють ізоляцію профілів, заборону зміни plan/status, ownership analytics, admin membership і доступ до aggregates. `supabase/tests/database/analytics-retention.test.sql` перевіряє retention з розділу 12: матеріалізацію одного дня, purge старіших за 90 днів, читання агрегатів ролью `wishly_analytics_ro` та анонімізацію після видалення акаунта.

## 12. Retention аналітики: 30 днів подій, агрегати безстроково

Міграція `supabase/migrations/20261120100000_analytics_retention.sql` реалізує FR-057 (feature 031). Детальні рядки `public.analytics_events` живуть 30 днів (рішення власника 21.12.2026, міграція `20270128500000`; раніше 90); щоденні агрегати живуть безстроково.

### Що створює міграція

| Обʼєкт                                           | Призначення                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `public.analytics_daily_events`                  | На кожен UTC-день і `event_name`: `count` та `users` (distinct `user_id`).                                                                                                                                                                                                                                                 |
| `public.analytics_daily_tool_outcomes`           | На кожен UTC-день, `tool`, `local_app_version`, `platform`: `starts` (`*_started`), `completions` (`*_completed`), `failures` (`*_failed`), `cancellations` (`operation_cancelled`) та `users`. Події `operation_stage_*` не рахуються; рядки без `tool` сюди не потрапляють; порожні version/platform стають `'unknown'`. |
| `private.analytics_daily_materialized`           | Реєстр днів, які вже є остаточними. Записаний день більше не перераховується, тому його події можна видаляти.                                                                                                                                                                                                              |
| `private.materialize_analytics_daily(date)`      | Upsert обох таблиць за один UTC-день `created_at`. Минулий день записує в реєстр; сьогоднішній залишає відкритим; записаний день пропускає.                                                                                                                                                                                |
| `private.purge_analytics_events(integer)`        | Матеріалізує всі повні дні, старші за `keep_days` (типово 30; за один виклик не більше 10 днів і 20 000 подій) і ще не записані, потім видаляє події записаних днів. Повертає JSON із `materialized_days` і `deleted_events`.                                                                                              |
| Тригер `analytics_events_anonymise_on_user_null` | Коли FK `on delete set null` обнуляє `user_id` під час видалення акаунта, той самий запис обнуляє `installation_id` і `session_id`.                                                                                                                                                                                        |

Обидві публічні таблиці мають RLS, `revoke all`, `grant select` лише для `wishly_analytics_ro` (policy `using (true)`) і для адміністраторів через `public.is_admin()`. Браузерні ролі не можуть викликати жодну з функцій. `public.ingest_analytics_events` не змінюється.

Retention рахується цілими UTC-днями: рядок видаляється на першому запуску після того, як день його `created_at` став старшим за 30 днів, тобто рядок живе щонайбільше 31 день. Видалення відбувається лише для днів, агрегати яких уже записані; якщо матеріалізація впаде, транзакція відкотиться і нічого не буде втрачено.

### Розклад

Якщо на момент застосування міграції в проєкті є розширення `pg_cron` (на hosted Supabase воно є; його вже використовує каталог-синк із розділу 9), міграція сама створює щоденну задачу `analytics-retention` о 03:15 UTC:

```sql
select jobname, schedule, command, active
  from cron.job where jobname = 'analytics-retention';
-- */5 0-2 * * *  select private.purge_analytics_events(30)   (щоночі 02:00–04:55 Київ, порціями; о 03:10 UTC окремо vacuum)

select start_time, status, return_message
  from cron.job_run_details
  where jobid = (select jobid from cron.job where jobname = 'analytics-retention')
  order by start_time desc limit 5;
```

Якщо `pg_cron` увімкнули пізніше за міграцію, створіть задачу тим самим викликом (повторний виклик із тим самим імʼям лише оновлює її):

```sql
select cron.schedule('analytics-retention', '15 3 * * *',
  $$select private.purge_analytics_events(30)$$);
```

Fallback без `pg_cron` (локальний stack, PGlite, інший хостинг): блок із розкладом у міграції пропускається, таблиці й функції створюються як завжди. Функцію тоді викликають вручну з SQL Editor або `psql` під роллю `postgres` — хоча б раз на тиждень; вона ідемпотентна; за один виклик опрацьовує до 10 днів і 20 000 подій, тож на великому відставанні викликати її кілька разів:

```sql
select private.purge_analytics_events(30);
-- {"keep_days": 30, "cutoff": "...", "materialized_days": 7, "deleted_events": 12345}
```

Окремий день (наприклад, учорашній, щоб агрегати були свіжими раніше за purge) матеріалізують вручну; записаний день функція пропустить із `"skipped": true`:

```sql
select private.materialize_analytics_daily(current_date - 1);
```

### Перевірка

```sql
select min(created_at) from public.analytics_events;              -- не старше ~91 дня після першого запуску
select count(*), min(day), max(day) from private.analytics_daily_materialized;
select * from public.analytics_daily_tool_outcomes
  order by day desc, starts desc limit 20;
```

Журнал агента (`public.agent_journal_records`, міграція `20261124100000_agent_journal.sql`, feature 033) прибирає та сама щоденна задача: `private.purge_analytics_events` видаляє записи з `recorded_at` старшим за 30 днів незалежно від `keep_days` і повертає їх кількість у `deleted_journal_records`. Агрегатів журнал не має.

Rollback описаний у `supabase/migrations/ROLLBACK.md`: видалені purge-ом події не відновлюються, залишаються лише агрегати. Перед першим запуском у production зробіть backup.

## 13. Що Soty навмисно не робить

- не має власних паролів;
- не зберігає Google access/refresh tokens;
- не передає Supabase JWT або Google tokens локальному Agent;
- не завантажує відео, thumbnails, вибрані зображення, filenames або локальні paths у Supabase;
- не вважає Google Login маркетинговою згодою;
- не використовує Google Analytics, Meta Pixel, fingerprinting або сторонні trackers.
