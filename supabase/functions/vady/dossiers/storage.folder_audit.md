# storage.folder_audit

Рівень 2 · storage · міграція 20270320150000

## Що означає

Простір R2 можна мати текою на комп'ютері. Комп'ютери читають не самі матеріали, а журнал
`private.space_folder_entries`, який ведуть тригери. Клас каже, що журналу або сигналам не можна вірити.
Причини:

- `trigger_off` (суб'єкт `trigger:<назва>`): один із семи тригерів теки вимкнено (`state: off`) або його немає
  (`absent`). Відтоді журнал бреше в усіх просторах із текою, а з `space_folder_*_rights` — ще й
  втрачене право не закриває теку.
- `journal_differs` (суб'єкт `space:<id>`): нічна звірка знайшла рядки, що не збігаються з
  `team_materials`. `missing` — є в Soty, немає в теці; `extra` — навпаки; `differs` — інша назва, тека,
  стан чи вміст, або рядок без номера. `sample` — до п'яти id матеріалів.
- `audit_late` (суб'єкт `space:<id>`): повного проходу не було понад 3 дні. Мовчання про розбіжності
  тоді нічого не доводить. Причина — у попередженнях Postgres `space folder audit of <id>`.
- `signal_missed` (суб'єкт `space:<id>`): за добу комп'ютер знайшов зміни, про які не прийшов сигнал
  Realtime. Дані цілі: їх наздогнала рідка звірка (`/check`). Поодинокі — норма, ріст — канал ненадійний.

Норма — 0. Звірка лише записує розбіжності, сама нічого не лагодить. Кількості — смугами (`1+`, `10+`…).

## code_locations

- `supabase/migrations/20270320150000_space_folder_audit.sql` — `space_folder_compare`, `space_folder_audit`, `private.vady_check_storage_folder_audit`
- `supabase/migrations/20270320100000_space_folder_journal.sql` — журнал, тригери `space_folder_track_*`, `space_folder_commit_due`, `space_folder_open`, `space_folder_retire`
- `supabase/migrations/20270320110000_space_folder_access.sql` — під'єднання, тригери прав, лічильник `missed_signals`
- `supabase/functions/space-folder/handler.ts` — запити комп'ютерів
- `supabase/migrations/ROLLBACK.md` — розділ «a space as a folder»: вимкнення й відкат

## Відомі причини

- `alter table … disable trigger all` під час ручної роботи; `TRUNCATE`; вставка з
  `session_replication_role = replica` (відновлення з копії). Тригери цього не бачать.
- Нова міграція, що перестворила таблицю або тригер.

## Безпечно

- Прочитати `private.space_folder_drift` і `private.space_folder_audits` за `team_id`.
- Перевірити `tgenabled` у `pg_trigger` для семи тригерів.
- Порівняти рядок `space_folder_entries` з `team_materials` за id зі `sample`.

## Не робити

- Не правити `space_folder_entries` руками: без номера штампа комп'ютери про зміну не почують.
- Не вмикати тригер і не вважати справу закритою: зроблене без нього лишається в журналі хибним.
- Журнал будують наново лише зі слова власника, бо це від'єднує всі комп'ютери простору: вимкнути теку
  (`service_space_folder_enable(<id>, false)`), `select private.space_folder_retire('<id>')` до відповіді
  `retired`, увімкнути знову; люди під'єднують теку самі.
- Не копіювати в звіт назви файлів і просторів.
