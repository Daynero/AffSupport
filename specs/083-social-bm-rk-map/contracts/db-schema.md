# Contract: схема бази 083

Ескіз DDL для міграцій інтеграції. Не застосовувати на беті й проді з цього документа: міграції пишуться в задачах [tasks.md](../tasks.md) зі свіжим timestamp після голови `supabase/migrations/`. Пояснення полів — [data-model.md](../data-model.md).

Стиль — як у `20261202138000_unified_accounts.sql`: `security definer`, `set search_path = ''`, повні імена, RLS увімкнено й примусово, `revoke all`.

## Міграція A — `<ts>_account_bm_structure.sql`

```sql
begin;

-- Соц: стан «на селфі» (R7)
alter table public.team_accounts
  add column access_state text not null default 'working'
    check (access_state in ('working','selfie')),
  add column access_state_changed_at timestamptz,
  add column access_state_changed_by uuid references auth.users on delete set null,
  add column access_state_version bigint not null default 0;

-- БМ (R2)
create table public.team_account_bms (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams on delete cascade,
  display_account_id uuid not null,
  -- ID БМ — головне поле (рішення власника 09.12); назва другорядна
  external_id text not null check (char_length(external_id) between 1 and 64 and external_id !~ '\s'),
  name text check (name is null or (char_length(btrim(name)) between 1 and 120 and name = btrim(name))),
  note text check (note is null or char_length(note) between 1 and 500),
  sort_rank integer not null default 0,
  version bigint not null default 1 check (version > 0),
  created_by uuid not null references auth.users on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, team_id),
  foreign key (display_account_id, team_id)
    references public.team_accounts (id, team_id) on delete restrict
);
create index team_account_bms_display_idx on public.team_account_bms (team_id, display_account_id, sort_rank, id);
-- Один ID БМ на простір без регістру; порушення → BM_ID_TAKEN у функціях create/update
create unique index team_account_bms_external_id_key on public.team_account_bms (team_id, lower(external_id));

-- Доступ соца до БМ (R3)
create table public.team_account_bm_access (
  team_id uuid not null references public.teams on delete cascade,
  bm_id uuid not null,
  account_id uuid not null,
  added_by uuid not null references auth.users on delete restrict,
  added_at timestamptz not null default clock_timestamp(),
  primary key (bm_id, account_id),
  foreign key (bm_id, team_id) references public.team_account_bms (id, team_id) on delete cascade,
  foreign key (account_id, team_id) references public.team_accounts (id, team_id) on delete cascade
);
create index team_account_bm_access_account_idx on public.team_account_bm_access (team_id, account_id);

-- I-1: соц показу завжди серед доступів
alter table public.team_account_bms
  add constraint team_account_bms_display_has_access
  foreign key (id, display_account_id)
  references public.team_account_bm_access (bm_id, account_id)
  deferrable initially deferred;

-- РК: БМ і позначка (R4, R8)
alter table public.team_account_agents
  add column bm_id uuid,
  add column mark text check (mark is null or mark in ('disabled','inactive')),
  add column mark_reason text check (mark_reason is null or mark_reason in ('ban','restricted','stopped','other')),
  add column mark_note text check (mark_note is null or char_length(mark_note) between 1 and 120),
  add column mark_version bigint not null default 0,
  add column marked_at timestamptz,
  add column marked_by uuid references auth.users on delete set null,
  add constraint team_account_agents_mark_detail
    check (mark is not null or (mark_reason is null and mark_note is null)),
  add constraint team_account_agents_bm_fk
    foreign key (bm_id, team_id) references public.team_account_bms (id, team_id) on delete restrict;
create index team_account_agents_bm_idx on public.team_account_agents (bm_id) where bm_id is not null;

-- I-2: РК у БМ лежить у соці показу БМ
create function private.team_bm_social_invariant() returns trigger
language plpgsql security definer set search_path = '' as $$ ... $$;
create constraint trigger team_account_agents_bm_social
  after insert or update of bm_id, account_id on public.team_account_agents
  deferrable initially deferred for each row execute function private.team_bm_social_invariant();
create constraint trigger team_account_bms_agents_social
  after update of display_account_id on public.team_account_bms
  deferrable initially deferred for each row execute function private.team_bm_social_invariant();

-- Журнал позначок (R8)
create table public.team_account_agent_mark_events (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams on delete cascade,
  agent_row_id uuid not null,
  from_mark text, to_mark text,
  reason text, note text,
  actor_id uuid references auth.users on delete set null,
  occurred_at timestamptz not null default clock_timestamp(),
  request_id uuid not null,
  foreign key (agent_row_id, team_id) references public.team_account_agents (id, team_id) on delete cascade
);
create index team_account_agent_mark_events_idx on public.team_account_agent_mark_events (team_id, agent_row_id, occurred_at, id);
create index team_account_agent_mark_ban_idx on public.team_account_agent_mark_events (team_id, agent_row_id, occurred_at)
  where to_mark = 'disabled' and reason = 'ban';

-- Історія структури (R9)
create table public.team_account_structure_events (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams on delete cascade,
  kind text not null check (kind in ('bm_created','bm_renamed','bm_deleted','agent_moved','access_added',
    'access_removed','display_moved','bm_transferred','selfie_set','selfie_cleared')),
  bm_id uuid, agent_row_id uuid, account_id uuid,
  from_account_id uuid, to_account_id uuid, from_bm_id uuid, to_bm_id uuid,
  actor_id uuid references auth.users on delete set null,
  occurred_at timestamptz not null default clock_timestamp(),
  request_id uuid not null
);
create index team_account_structure_events_bm_idx on public.team_account_structure_events (team_id, bm_id, occurred_at) where bm_id is not null;
create index team_account_structure_events_agent_idx on public.team_account_structure_events (team_id, agent_row_id, occurred_at) where agent_row_id is not null;
create index team_account_structure_events_account_idx on public.team_account_structure_events (team_id, account_id, occurred_at) where account_id is not null;

-- Розширення 038 (R16, R18)
alter table public.team_account_order_scopes drop constraint team_account_order_scopes_scope_check,
  add constraint team_account_order_scopes_scope_check check (scope in ('socials','agents','bms','bm_agents'));
alter table public.team_account_content_revisions drop constraint team_account_content_revisions_entity_kind_check,
  add constraint team_account_content_revisions_entity_kind_check check (entity_kind in ('social','agent','bm'));

-- Права (усі нові таблиці)
-- enable + force RLS; revoke all from public, anon, authenticated; читання лише через RPC.

-- Прибирання вкладень (R14): тригер на кожній новій team_* таблиці
create trigger task_cleanup_reference_fence before insert or update on public.team_account_bms
  for each row execute function private.guard_task_cleanup_reference();
-- … те саме для team_account_bm_access, team_account_agent_mark_events, team_account_structure_events

-- SC-001: кількість РК, запусків, placements, фінансових значень до й після — assert у do-блоці
commit;
```

Імена check-обмежень 038 перевірити по базі перед `drop constraint` (`pg_constraint`): у `20261202138000` вони inline і мають автоімена.

## Міграція B — `<ts>_account_purchases.sql`

```sql
begin;

create table public.team_account_shops (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60 and name = btrim(name)),
  site text check (site is null or (char_length(site) <= 200 and site ~ '^https://')),
  note text check (note is null or char_length(note) between 1 and 500),
  created_by uuid not null references auth.users on delete restrict,
  created_at timestamptz not null default now(),
  unique (id, team_id)
);
create unique index team_account_shops_name_idx on public.team_account_shops (team_id, lower(name));

create table public.team_account_purchase_types (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60 and name = btrim(name)),
  created_by uuid not null references auth.users on delete restrict,
  created_at timestamptz not null default now(),
  unique (id, team_id)
);
create unique index team_account_purchase_types_name_idx on public.team_account_purchase_types (team_id, lower(name));

create table public.team_account_purchases (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams on delete cascade,
  shop_id uuid,
  purchase_type_id uuid,
  price_cents bigint check (price_cents is null or price_cents between 0 and 99999999999),
  currency text check (currency is null or currency ~ '^[A-Z]{3}$'),
  purchased_on date,
  -- «Замовлення»: номер або посилання, одне поле (рішення власника 09.12)
  order_ref text check (order_ref is null or (char_length(btrim(order_ref)) between 1 and 500 and order_ref = btrim(order_ref) and order_ref !~ '[\r\n]')),
  warranty_days integer check (warranty_days is null or warranty_days between 0 and 365),
  source text not null default 'manual' check (source in ('manual','scanner')),
  version bigint not null default 1 check (version > 0),
  created_by uuid not null references auth.users on delete restrict,
  created_at timestamptz not null default now(),
  updated_by uuid references auth.users on delete set null,
  updated_at timestamptz not null default now(),
  check (price_cents is null or currency is not null),
  unique (id, team_id),
  -- Postgres 15+: обнуляємо лише посилання, team_id лишається
  foreign key (shop_id, team_id) references public.team_account_shops (id, team_id) on delete set null (shop_id),
  foreign key (purchase_type_id, team_id) references public.team_account_purchase_types (id, team_id) on delete set null (purchase_type_id)
);

create table public.team_account_purchase_items (
  team_id uuid not null references public.teams on delete cascade,
  purchase_id uuid not null,
  account_id uuid, bm_id uuid, agent_row_id uuid,
  check (num_nonnulls(account_id, bm_id, agent_row_id) = 1),
  foreign key (purchase_id, team_id) references public.team_account_purchases (id, team_id) on delete cascade,
  foreign key (account_id, team_id) references public.team_accounts (id, team_id) on delete cascade,
  foreign key (bm_id, team_id) references public.team_account_bms (id, team_id) on delete cascade,
  foreign key (agent_row_id, team_id) references public.team_account_agents (id, team_id) on delete cascade
);
create unique index team_account_purchase_items_account on public.team_account_purchase_items (account_id) where account_id is not null;
create unique index team_account_purchase_items_bm on public.team_account_purchase_items (bm_id) where bm_id is not null;
create unique index team_account_purchase_items_agent on public.team_account_purchase_items (agent_row_id) where agent_row_id is not null;
create index team_account_purchase_items_purchase on public.team_account_purchase_items (purchase_id);

-- Покупка без елементів зникає: тригер after delete на items видаляє осиротілу покупку.
-- RLS + revoke all + task_cleanup_reference_fence на всіх чотирьох таблицях.
commit;
```

**Увага до гейту.** Прямого `select` на `team_account_purchases` нема ні для кого: ціна читається лише через RPC з гейтом фінансів (R15).

### Дані від продавця (R21) — у тій самій міграції B

```sql
create table public.team_account_purchase_seller_data (
  purchase_id uuid primary key,
  team_id uuid not null references public.teams on delete cascade,
  -- AES-256-GCM, шифрує Edge Function account-seller-data; відкритого тексту в базі нема
  ciphertext bytea not null check (octet_length(ciphertext) between 29 and 131072),
  key_version smallint not null check (key_version > 0),
  text_length integer not null check (text_length between 1 and 20000),
  version bigint not null default 1 check (version > 0),
  updated_by uuid references auth.users on delete set null,
  updated_at timestamptz not null default now(),
  foreign key (purchase_id, team_id) references public.team_account_purchases (id, team_id) on delete cascade
);

create table public.team_account_seller_data_reads (
  id bigint generated always as identity primary key,
  purchase_id uuid not null,
  team_id uuid not null references public.teams on delete cascade,
  user_id uuid references auth.users on delete set null,
  read_at timestamptz not null default now(),
  foreign key (purchase_id, team_id) references public.team_account_purchases (id, team_id) on delete cascade
);
create index team_account_seller_data_reads_purchase_idx on public.team_account_seller_data_reads (team_id, purchase_id, read_at desc);

alter table public.team_account_purchase_seller_data enable row level security;
alter table public.team_account_purchase_seller_data force row level security;
alter table public.team_account_seller_data_reads enable row level security;
alter table public.team_account_seller_data_reads force row level security;
revoke all on public.team_account_purchase_seller_data, public.team_account_seller_data_reads from public, anon, authenticated;
-- Жодної RPC для authenticated, що віддає ciphertext. Пише й читає лише service_role з функції account-seller-data.
-- Ретенція журналу: cron soty-seller-data-reads-retention, 180 днів.
```

## Міграція C — `<ts>_account_bm_functions.sql`

Функції з [rpc.md](rpc.md). Окремо від схеми, щоб відкат функцій не чіпав даних.

## Міграція D — `<ts>_account_bm_lifecycle.sql`

Заміна в місці (сигнатури й гранти без змін) функцій 038, що мусять знати про БМ:

| Функція 038 | Що додається |
|---|---|
| `get_team_account_archive_preflight` | БМ, показані тут, ціль переїзду, чужі БМ, що втратять доступ |
| `set_team_account_archived` (соц) | переїзд показу БМ із резервом, `moved_bms` у квитанції; restore повертає показ |
| `move_team_account_agent` | `bm_id = null` при переносі між соцами, якщо не вказано цільовий БМ; запис `agent_moved` |
| `add_team_account_agent` | необов'язковий `p_bm_id` (новий параметр через нову перевантажену сигнатуру; стара — обгортка з `null`) |
| `reorder_team_accounts` | області `'bms'`, `'bm_agents'` |
| `get_team_accounts_overview` | БМ, доступи, `bm_id`/позначки РК, стан соца (додаткові поля, `schemaVersion` не міняється — парсер ігнорує невідомі поля) |
| видалення соца/РК (`20261207093000`) | кроки з [data-model.md](../data-model.md#видалення-соца-назавжди-наявне-accounts_destructive_delete-038) |

## Фінанси 038 — схема без змін (R24)

`team_agent_finance_values.amount_cents` уже `bigint` без `not null`. Нова перевірка «`null` лише в `balance`» (`check (metric = 'balance' or amount_cents is not null)`) **не додається**:
- 038 пише `null` і в `topup`: «Очистити поповнення» (`clear_team_agent_finance_values`) лишає рядок з `null`, а `undo_team_agent_finance_clear` повертає суму в цей самий рядок за версією;
- `set_team_agent_finance_value` з `p_value = null` так само очищає `spend`;
- перевірка зламала б обидві дії й не пройшла б на наявних рядках.

Значення `null` розрізняються за метрикою на читанні (data-model, «Розширення 038»): `balance` з `null` — «з цього дня невідомо», `topup`/`spend` з `null` — значення нема. Рядок без суми не є «нулем» ні для якої метрики.

`get_team_account_insight_facts` (міграція C) рахує `balanceAtBanCents` так:

```sql
-- останній запис balance на день бану або раніше, разом із записами без суми
select v.amount_cents                     -- null → «невідомо»
from public.team_agent_finance_values v
where v.team_id = p_team and v.agent_row_id = a.id
  and v.metric = 'balance' and v.entry_date <= first_ban_on
order by v.entry_date desc
limit 1
```

Фільтра `amount_cents is not null` тут нема навмисно: він повернув би попередню суму замість «невідомо».

## SQL-тести (`supabase/tests/database/`)

- `account-bm-structure.test.sql` — I-1, I-2 на кожен мутатор; FK; унікальності, зокрема ID БМ у просторі без регістру (`'BM1'` і `'bm1'` у різних соцах → `BM_ID_TAKEN`; той самий ID в іншому просторі — можна); назва `null` дозволена; RLS для не учасника й `view`.
- `account-bm-display.test.sql` — показ: один `display_moved`, нуль `team_agent_transfer_events`, суми не змінились, фінанси v2 групують за новим соцом, `AGENT_ID_CONFLICT` нічого не пише.
- `account-bm-archive.test.sql` — архів із резервом і без; undo повертає показ; конфлікт після зміни БМ.
- `account-bm-locking.test.sql` — порядок блокувань, конкурентні переноси (перший виграє, другий — `VERSION_CONFLICT`).
- `account-purchases.test.sql` — гейт ціни, партія (сума часток = ціна), каскад, осиротіла покупка; «Замовлення» до 500 символів.
- `account-seller-data.test.sql` — `authenticated` не читає й не пише обидві таблиці напряму; гейт `check_team_account_seller_data_access` (view → ні; edit без `finance` → ні; edit з `finance` → так; не учасник → ні); каскад з покупкою й останнім елементом; у `analytics_events` і `team_account_structure_events` нема тексту; ретенція журналу.
- `account-insight-facts.test.sql` — баланс на день бану: сума 900 → очищено в день бану → `null`; очищено до бану, нова сума в день бану → сума; очищено після бану → сума на день бану; `topup`/`spend` з `null` не дають 0 у сумах; гейт фінансів.
- `account-bm-migration.test.sql` — SC-001, `task_cleanup_coverage_verified()` = true.
