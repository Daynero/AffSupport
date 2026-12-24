# 099 — увімкнення й перевірка

Усе вимкнено після міграцій. На проді не вмикати без слова власника.

## Бета, підставні провайдери

1. Міграції `20270225050000`, `20270225100000`, `20270225200000`, `20270225300000`. Без `db reset`.
2. Edge-функції `billing` і `billing-webhook`; секрет `BILLING_SANDBOX_SECRET` (від 32 знаків),
   `SOTY_ENVIRONMENT=beta`.
3. Увімкнути:

   ```sql
   update private.billing_providers set enabled = true where sandbox;
   update private.billing_settings set enabled = true;
   ```

4. Підставна сторінка оплати (лише loopback, порт 5199):
   `node --env-file=supabase/functions/.env.local scripts/billing-sandbox.mjs`. Кнопка «Оплатити»
   на `/billing` веде туди; там же — пізній сигнал, половина суми, відмова, повтор і повернення.
   Без неї — кроки 5–6 руками.
5. Рахунок: `POST /functions/v1/billing` від імені людини —
   `{requestId, expectedCents, dueCents, seen, teamId, kind, plan, period, method}`; `method` — `card`
   або `crypto`; `seen` і суми — з відповіді `billing_quote`, інакше буде `PRICE_CHANGED`.
6. Подія: `POST /functions/v1/billing-webhook/sandbox` (для крипти — `/sandbox_crypto`) з підписом
   `signWebhook` із `supabase/functions/_shared/billing-provider.ts`; формат тіла — `readSandboxBody` там само.
7. Дивитись: `npm run -s analytics -- billing --period 7d --json` з `ANALYTICS_DATABASE_URL` бази бети та
   `ANALYTICS_DB_NO_SSL=1` (без них команда читає не бету; `24h` вона не знає), далі
   `billing <invoice-id> --json`.

Адміністраторові: `admin_list_billing_invoices` (чекають людину), `admin_list_billing_orphans` (гроші
без рахунку), `admin_retry_billing_invoice`, `admin_mark_billing_refunded(рахунок[, платіж])`,
`admin_close_billing_attention`, `admin_close_billing_orphan`.

Перевірити руками: та сама подія двічі; дві різні події одночасно (на локальному стенді одне
з'єднання, гонку він не показує); повернення; оплату другого простору; скасований рахунок, гроші
за який усе ж прийшли.

## Повернути базу назад

`supabase/rollback/20270225_billing.sql` — лише поки нема рахунків, оплат і журналу (файл відмовиться сам).
На беті після проходу спершу прибрати тестові дані. Порядок — `supabase/migrations/ROLLBACK.md`, розділ 099.

## Вимкнути

`update private.billing_settings set enabled = false;` — нових рахунків нема, гроші за наявні
обробляються. Підставний провайдер зупиняється разом зі своїм рядком.

## Справжній провайдер

1. Адаптер у `billing-provider.ts`: `openCheckout` і `readEvent` (підпис над сирим тілом, сума в
   центах, слово події з шести).
2. Рядок у `private.billing_providers`: `kind`, `min_cents` — справжній мінімум провайдера.
3. Спершу вимкнути підставний рядок того ж `kind`: увімкнений може бути лише один.
4. Крипта: доступ видавати за сумою, а не за статусом; звіряти рахунки, чий час вийшов, — деякі
   шлюзи після цього мовчать.
